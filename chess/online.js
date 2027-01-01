// Online rooms over Supabase Realtime (broadcast + presence). No tables needed.
//
// One member of each room is the "host": they hold the game state, check every
// move for legality and send the result to everyone. The creator starts as
// host; if they leave, the longest-present member takes over.
import { Chess } from "./vendor/chess.js";

const CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const PREFIX = "firebox-chess-room-";
const LOBBY = "firebox-chess-lobby";

export const newCode = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(6)), (n) => CODE_CHARS[n % CODE_CHARS.length]).join("");

export const cleanCode = (text) =>
  String(text || "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 6);

// ---------------- Identity ----------------
// Each browser tab has a signing key (a refresh keeps it). A player's id is the
// fingerprint of their public key, so nobody can send messages as someone else.
const ALG = { name: "ECDSA", namedCurve: "P-256" };
const SIGN = { name: "ECDSA", hash: "SHA-256" };
const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
const unb64 = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
const utf8 = (text) => new TextEncoder().encode(text);
const fingerprint = async (raw) =>
  Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", raw)).slice(0, 16), (n) => n.toString(16).padStart(2, "0")).join("");

let identityPromise = null;
export function identity() {
  return (identityPromise ||= (async () => {
    let saved = null;
    try { saved = JSON.parse(sessionStorage.getItem("fireBox.chess.key")); } catch { /* make a new one */ }
    if (!saved) {
      const pair = await crypto.subtle.generateKey(ALG, true, ["sign", "verify"]);
      saved = {
        jwk: await crypto.subtle.exportKey("jwk", pair.privateKey),
        pub: b64(await crypto.subtle.exportKey("raw", pair.publicKey)),
      };
      sessionStorage.setItem("fireBox.chess.key", JSON.stringify(saved));
    }
    const key = await crypto.subtle.importKey("jwk", saved.jwk, ALG, false, ["sign"]);
    return { key, pub: saved.pub, id: await fingerprint(unb64(saved.pub)) };
  })());
}

export async function seal(message) {
  const me = await identity();
  const body = JSON.stringify(message);
  return { body, pub: me.pub, sig: b64(await crypto.subtle.sign(SIGN, me.key, utf8(body))) };
}

const publicKeys = new Map();
export async function unseal(envelope) {
  try {
    const { body, pub, sig } = envelope;
    let known = publicKeys.get(pub);
    if (!known) {
      const raw = unb64(pub);
      known = { key: await crypto.subtle.importKey("raw", raw, ALG, false, ["verify"]), id: await fingerprint(raw) };
      if (publicKeys.size > 200) publicKeys.clear();
      publicKeys.set(pub, known);
    }
    if (!(await crypto.subtle.verify(SIGN, known.key, unb64(sig), utf8(body)))) return null;
    return { from: known.id, message: JSON.parse(body) };
  } catch {
    return null;
  }
}

let clientPromise = null;
const client = () => (clientPromise ||= import("../auth.js?v=1").then((m) => m.supabase));

async function openChannel(name, { onMessage, onPresence }) {
  const supabase = await client();
  const { id } = await identity();
  const channel = supabase.channel(name, { config: { presence: { key: id } } });
  if (onMessage) channel.on("broadcast", { event: "msg" }, ({ payload }) => onMessage(payload));
  channel.on("presence", { event: "sync" }, () =>
    onPresence(Object.values(channel.presenceState()).map((metas) => metas[metas.length - 1])));
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Could not reach the game server.")), 10000);
    channel.subscribe((status) => {
      if (status === "SUBSCRIBED") { clearTimeout(timer); resolve(); }
    });
  });
  return {
    send: (payload) => channel.send({ type: "broadcast", event: "msg", payload }),
    track: (meta) => channel.track(meta),
    untrack: () => channel.untrack(),
    close: () => supabase.removeChannel(channel),
  };
}

// ---------------- Public lobby ----------------
let lobby = null;
const lobbyListeners = new Set();
let lobbyList = [];

function openLobby() {
  return (lobby ||= openChannel(LOBBY, {
    onPresence: (list) => {
      lobbyList = list.filter((g) => g && g.code);
      lobbyListeners.forEach((fn) => fn(lobbyList));
    },
  }).catch((err) => { lobby = null; throw err; }));
}

export async function watchLobby(fn) {
  lobbyListeners.add(fn);
  await openLobby();
  fn(lobbyList);
  return () => lobbyListeners.delete(fn);
}

// ---------------- Room ----------------
const freshGame = (minutes, increment, gameNo = 1) => ({
  gameNo,
  moves: [],
  status: "waiting", // waiting | playing | over
  result: "",
  drawOffer: null,
  rematch: null,
  minutes,
  increment,
  clock: minutes ? { w: minutes * 60000, b: minutes * 60000 } : null,
});

export const CLAIM_AFTER = 30; // seconds an opponent must be gone before a win can be claimed

export function buildGame(moves) {
  const game = new Chess();
  for (const m of moves) game.move(m);
  return game;
}

export function outcome(game) {
  if (game.isCheckmate()) return `${game.turn() === "w" ? "Black" : "White"} wins by checkmate`;
  if (game.isStalemate()) return "Draw by stalemate";
  if (game.isInsufficientMaterial()) return "Draw: not enough material";
  if (game.isThreefoldRepetition()) return "Draw by repetition";
  if (game.isDraw()) return "Draw by the fifty-move rule";
  return "";
}

export class Room {
  constructor({ code, name, create, minutes = 10, increment = 0, isPublic = true }, onChange) {
    this.code = code;
    this.me = { id: "", name, joinedAt: Date.now() };
    this.creating = create;
    this.onChange = onChange;
    this.members = [];
    this.state = null;
    this.clockAt = Date.now();
    this.closed = false;
    this.options = { minutes, increment, isPublic };
    this.inbox = Promise.resolve();
    this.outbox = Promise.resolve();
    this.seen = new Set();   // action ids the host has already handled
    this.pending = new Map(); // my actions the host has not confirmed yet
    this.awaySince = new Map();
  }

  get isHost() { return this.state?.hostId === this.me.id; }
  get myColor() {
    const s = this.state?.seats;
    return s?.w?.id === this.me.id ? "w" : s?.b?.id === this.me.id ? "b" : null;
  }
  online(id) { return this.members.some((m) => m.id === id); }

  async open() {
    this.me.id = (await identity()).id;
    if (this.creating) {
      const { minutes, increment, isPublic } = this.options;
      this.state = {
        v: 1, code: this.code, isPublic, hostId: this.me.id,
        seats: { w: { id: this.me.id, name: this.me.name }, b: null },
        chat: [], acks: [],
        ...freshGame(minutes, increment),
      };
    }
    this.channel = await openChannel(PREFIX + this.code, {
      // Verify one at a time so messages keep their order.
      onMessage: (envelope) => {
        this.inbox = this.inbox.then(async () => {
          const opened = await unseal(envelope);
          if (opened && !this.closed) this.receive(opened.message, opened.from);
        }).catch((err) => console.warn(err));
      },
      onPresence: (list) => this.presence(list),
    });
    if (this.closed) return this.channel.close();
    await this.channel.track(this.me);
    if (!this.creating) {
      // Ask for the current game; retry because the host may still be connecting.
      let tries = 0;
      const ask = () => {
        if (this.closed || this.state) return;
        // A host who refreshed while alone gets their own saved game back.
        if (++tries > 3 && this.restore()) return;
        if (tries > 6) return this.onChange({ missing: true });
        this.send({ t: "hello" });
        this.timer = setTimeout(ask, 1000);
      };
      ask();
    }
    this.ticker = setInterval(() => { this.checkFlag(); this.resend(); }, 250);
    this.publish();
    this.onChange();
  }

  restore() {
    let saved = null;
    try { saved = JSON.parse(sessionStorage.getItem(PREFIX + this.code)); } catch { /* ignore */ }
    if (!saved || saved.hostId !== this.me.id) return false;
    this.state = saved;
    this.clockAt = Date.now();
    this.sentPly = -1;
    this.commit();
    this.onChange();
    return true;
  }

  close() {
    this.closed = true;
    clearTimeout(this.timer);
    clearInterval(this.ticker);
    if (this.isHost) lobby?.then((l) => l.untrack()).catch(() => {});
    this.channel?.close();
  }

  send(message) {
    const sealed = seal({ ...message, room: this.code });
    this.outbox = this.outbox.then(async () => this.channel?.send(await sealed)).catch((err) => console.warn(err));
    return sealed;
  }

  presence(list) {
    const was = this.members;
    this.members = list.filter((m) => m && m.id);
    for (const m of was) if (!this.online(m.id)) this.awaySince.set(m.id, Date.now());
    for (const m of this.members) this.awaySince.delete(m.id);
    if (this.candidate && this.state && !this.online(this.state.hostId)) {
      const [next, from] = this.candidate;
      this.candidate = null;
      this.accept(next, from);
    }
    const s = this.state;
    if (s && this.members.length && !this.online(s.hostId)) {
      // Seated players take over first, then whoever has been here longest.
      const seated = (m) => (s.seats.w?.id === m.id || s.seats.b?.id === m.id ? 0 : 1);
      const next = [...this.members].sort((a, b) => seated(a) - seated(b) || a.joinedAt - b.joinedAt || (a.id < b.id ? -1 : 1))[0];
      if (next.id === this.me.id) {
        if (s.clock) { s.clock = this.clocks(); this.sentPly = -1; }
        s.hostId = this.me.id;
        this.commit();
      }
    } else if (this.isHost) this.commit();
    this.onChange();
  }

  // `from` is proven by the message signature.
  receive(msg, from) {
    if (!msg || typeof msg !== "object" || msg.room !== this.code) return;
    if (msg.t === "state") return this.accept(msg.state, from);
    if (!this.isHost) return;
    if (msg.t === "hello") this.commit();
    else if (msg.t === "action" && !this.seen.has(msg.nonce)) {
      // A newcomer's action can arrive before we see them in the room. Leave it
      // unhandled so their automatic retry is accepted.
      if (!this.members.some((m) => m.id === from)) return;
      this.seen.add(msg.nonce);
      this.apply(from, msg.action, msg.nonce);
    } else if (msg.t === "action") this.commit(); // a retry: send the state again
  }

  // Only the current host may change the game. A new host may take over only
  // once the old one has gone, and may not rewrite what already happened.
  accept(s, from) {
    const cur = this.state;
    if (!s || s.code !== this.code || s.hostId !== from || !s.seats || !Array.isArray(s.moves) || !Array.isArray(s.chat)) return;
    if (cur) {
      if (s.v <= cur.v) return;
      if (from !== cur.hostId) {
        const kept = (x) => JSON.stringify([x.gameNo, x.moves, x.seats, x.result]);
        if (kept(s) !== kept(cur)) return;
        // We may hear from the new host before we see the old one leave.
        if (this.online(cur.hostId)) { this.candidate = [s, from]; return; }
      }
    }
    try { buildGame(s.moves); } catch { return; }
    const chatGrew = (s.chat.at(-1)?.n ?? 0) > (cur?.chat.at(-1)?.n ?? 0);
    this.state = s;
    this.clockAt = Date.now();
    for (const nonce of s.acks || []) this.pending.delete(nonce);
    this.onChange({ chat: chatGrew });
  }

  act(action) {
    if (!this.state) return;
    const nonce = crypto.randomUUID();
    const full = { ...action, gameNo: this.state.gameNo };
    if (this.isHost) return this.apply(this.me.id, full, nonce);
    const message = { t: "action", nonce, action: full };
    this.pending.set(nonce, { message, at: Date.now(), tries: 0 });
    this.send(message);
  }

  // A sleeping or reconnecting host can miss a message, so repeat it a few times.
  resend() {
    for (const [nonce, p] of this.pending) {
      if (Date.now() - p.at < 2000) continue;
      if (++p.tries > 4) { this.pending.delete(nonce); this.onChange({ lost: true }); continue; }
      p.at = Date.now();
      this.send(p.message);
    }
  }

  // Seconds since the opponent dropped out, or 0 while they are here.
  opponentAway() {
    const color = this.myColor;
    const other = color && this.state.seats[color === "w" ? "b" : "w"];
    if (!other || this.online(other.id)) return 0;
    if (!this.awaySince.has(other.id)) this.awaySince.set(other.id, Date.now());
    return Math.max(1, Math.floor((Date.now() - this.awaySince.get(other.id)) / 1000));
  }

  uniqueName(name, id) {
    const mine = this.members.find((m) => m.id === id)?.joinedAt ?? Infinity;
    const others = [this.state.seats.w, this.state.seats.b, ...this.members.filter((m) => m.joinedAt < mine)];
    const taken = new Set(others.filter((m) => m && m.id !== id).map((m) => String(m.name).toLowerCase()));
    let out = name, n = 2;
    while (taken.has(out.toLowerCase())) out = `${name.slice(0, 17)} ${n++}`;
    return out;
  }

  // Host only.
  apply(from, action, nonce) {
    const s = this.state;
    const found = from === this.me.id ? this.me : this.members.find((m) => m.id === from);
    if (!found || !action || action.gameNo !== s.gameNo) return;
    const member = { ...found, name: this.uniqueName(String(found.name || "Player").slice(0, 20), from) };
    s.acks = [...(s.acks || []), nonce].slice(-30);
    const color = s.seats.w?.id === from ? "w" : s.seats.b?.id === from ? "b" : null;

    if (action.type === "chat") {
      const text = String(action.text || "").trim().slice(0, 200);
      if (!text) return;
      s.chat.push({ n: (s.chat.at(-1)?.n ?? 0) + 1, name: member.name, color, text });
      s.chat = s.chat.slice(-60);
    } else if (action.type === "sit") {
      const seat = action.color === "w" ? "w" : "b";
      const taken = s.seats[seat];
      // An empty seat is free; a seat whose owner left can be taken over.
      if (color || (taken && this.online(taken.id))) return this.commit();
      s.seats[seat] = { id: from, name: member.name };
    } else if (!color) {
      return; // Spectators can only chat or take a free seat.
    } else if (action.type === "abort" && s.status !== "over" && s.moves.length < 2) {
      this.finish("Game aborted");
    } else if (action.type === "claim" && s.status === "playing") {
      const other = s.seats[color === "w" ? "b" : "w"];
      const since = other && this.awaySince.get(other.id);
      if (!since || this.online(other.id) || Date.now() - since < CLAIM_AFTER * 1000) return;
      this.finish(`${color === "w" ? "White" : "Black"} wins: opponent left`);
    } else if (action.type === "decline" && s.drawOffer && s.drawOffer !== color) {
      s.drawOffer = null;
    } else if (action.type === "move") {
      const game = buildGame(s.moves);
      if (s.status === "over" || game.turn() !== color || action.ply !== s.moves.length) return;
      if (!s.seats.w || !s.seats.b) return;
      let move;
      try { move = game.move({ from: action.from, to: action.to, promotion: action.promotion }); } catch { return; }
      if (s.clock) {
        const now = this.clocks();
        if (now[color] <= 0) return this.checkFlag();
        if (s.status === "playing") now[color] += s.increment * 1000;
        s.clock = now;
      }
      s.moves.push(move.san);
      s.status = "playing";
      s.drawOffer = null;
      const result = outcome(game);
      if (result) { s.status = "over"; s.result = result; }
    } else if (action.type === "resign" && s.status === "playing") {
      this.finish(`${color === "w" ? "Black" : "White"} wins by resignation`);
    } else if (action.type === "draw" && s.status === "playing") {
      if (s.drawOffer && s.drawOffer !== color) this.finish("Draw by agreement");
      else s.drawOffer = color;
    } else if (action.type === "rematch" && s.status === "over") {
      if (s.rematch && s.rematch !== color) {
        const { w, b } = s.seats;
        Object.assign(s, freshGame(s.minutes, s.increment, s.gameNo + 1), { seats: { w: b, b: w } });
      } else s.rematch = color;
    } else return;
    this.commit();
    this.onChange({ chat: action.type === "chat" });
  }

  finish(result) {
    const s = this.state;
    if (s.clock) s.clock = this.clocks();
    s.status = "over";
    s.result = result;
    s.drawOffer = null;
  }

  // Time left right now; only the side to move is ticking.
  clocks() {
    const s = this.state;
    if (!s?.clock) return null;
    const out = { ...s.clock };
    if (s.status === "playing") {
      const turn = s.moves.length % 2 ? "b" : "w";
      out[turn] = Math.max(0, out[turn] - (Date.now() - this.clockAt));
    }
    return out;
  }

  checkFlag() {
    const s = this.state;
    if (!this.isHost || !s.clock || s.status !== "playing") return;
    const now = this.clocks();
    const flagged = now.w <= 0 ? "w" : now.b <= 0 ? "b" : null;
    if (!flagged) return;
    // No win on time for a side that has nothing left to mate with.
    const winner = flagged === "w" ? "b" : "w";
    const left = buildGame(s.moves).board().flat().filter((p) => p && p.color === winner && p.type !== "k");
    const canMate = left.length > 1 || left.some((p) => "qrp".includes(p.type));
    this.finish(canMate ? `${winner === "w" ? "White" : "Black"} wins on time` : "Draw: time ran out, not enough material to mate");
    this.commit();
    this.onChange();
  }

  // Host only: bump the version and broadcast. The clock sent is the time left now.
  commit() {
    const s = this.state;
    if (s.clock) {
      // After a move, apply() has already stored the new times.
      if (s.moves.length !== this.sentPly) this.clockAt = Date.now();
      else if (s.status === "playing") s.clock = this.clocks(), (this.clockAt = Date.now());
      this.sentPly = s.moves.length;
    }
    s.v++;
    sessionStorage.setItem(PREFIX + s.code, JSON.stringify(s));
    this.send({ t: "state", state: s });
    this.publish();
  }

  async publish() {
    const s = this.state;
    if (!this.isHost || !s.isPublic) return;
    try {
      const l = await openLobby();
      if (this.closed) return;
      const meta = {
        code: s.code, host: this.me.name, w: s.seats.w?.name || "", b: s.seats.b?.name || "",
        status: s.status, moves: s.moves.length,
      };
      const key = JSON.stringify(meta);
      if (key !== this.published) { this.published = key; await l.track(meta); }
    } catch { /* the lobby is optional */ }
  }
}
