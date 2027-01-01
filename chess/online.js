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

// One id per browser tab: a refresh keeps your seat, a second tab is a new person.
export function myId() {
  let id = sessionStorage.getItem("fireBox.chess.id");
  if (!id) sessionStorage.setItem("fireBox.chess.id", (id = crypto.randomUUID()));
  return id;
}

let clientPromise = null;
const client = () => (clientPromise ||= import("../auth.js?v=1").then((m) => m.supabase));

async function openChannel(name, { onMessage, onPresence }) {
  const supabase = await client();
  const channel = supabase.channel(name, { config: { presence: { key: myId() } } });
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
const freshGame = (minutes, increment) => ({
  moves: [],
  status: "waiting", // waiting | playing | over
  result: "",
  drawOffer: null,
  rematch: null,
  minutes,
  increment,
  clock: minutes ? { w: minutes * 60000, b: minutes * 60000 } : null,
});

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
    this.me = { id: myId(), name, joinedAt: Date.now() };
    this.creating = create;
    this.onChange = onChange;
    this.members = [];
    this.state = null;
    this.clockAt = Date.now();
    this.closed = false;
    if (create) {
      this.state = {
        v: 1, code, isPublic, hostId: this.me.id,
        seats: { w: { id: this.me.id, name }, b: null },
        chat: [],
        ...freshGame(minutes, increment),
      };
    }
  }

  get isHost() { return this.state?.hostId === this.me.id; }
  get myColor() {
    const s = this.state?.seats;
    return s?.w?.id === this.me.id ? "w" : s?.b?.id === this.me.id ? "b" : null;
  }
  online(id) { return this.members.some((m) => m.id === id); }

  async open() {
    this.channel = await openChannel(PREFIX + this.code, {
      onMessage: (msg) => this.receive(msg),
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
        this.channel.send({ t: "hello", from: this.me.id });
        this.timer = setTimeout(ask, 1000);
      };
      ask();
    }
    this.ticker = setInterval(() => this.checkFlag(), 250);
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

  presence(list) {
    this.members = list.filter((m) => m && m.id);
    const s = this.state;
    if (s && this.members.length && !this.online(s.hostId)) {
      const next = [...this.members].sort((a, b) => a.joinedAt - b.joinedAt || (a.id < b.id ? -1 : 1))[0];
      if (next.id === this.me.id) {
        if (s.clock) { s.clock = this.clocks(); this.sentPly = -1; }
        s.hostId = this.me.id;
        this.commit();
      }
    } else if (this.isHost) this.commit();
    this.onChange();
  }

  receive(msg) {
    if (!msg || typeof msg !== "object") return;
    if (msg.t === "state") {
      const s = msg.state;
      // Ignore stale copies; a newer host always carries a higher version.
      if (!s || s.code !== this.code || (this.state && s.v < this.state.v)) return;
      const chatGrew = (s.chat.at(-1)?.n ?? 0) > (this.state?.chat.at(-1)?.n ?? 0);
      this.state = s;
      this.clockAt = Date.now();
      this.onChange({ chat: chatGrew });
    } else if (this.isHost) {
      if (msg.t === "hello") this.commit();
      else if (msg.t === "action") this.apply(msg.from, msg.action);
    }
  }

  act(action) {
    if (!this.state) return;
    if (this.isHost) this.apply(this.me.id, action);
    else this.channel.send({ t: "action", from: this.me.id, action });
  }

  // Host only.
  apply(from, action) {
    const s = this.state;
    const member = from === this.me.id ? this.me : this.members.find((m) => m.id === from);
    if (!member || !action) return;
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
      if (color || (taken && this.online(taken.id))) return;
      s.seats[seat] = { id: from, name: member.name };
    } else if (!color) {
      return; // Spectators can only chat or take a free seat.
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
        Object.assign(s, freshGame(s.minutes, s.increment), { seats: { w: b, b: w } });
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
    this.finish(`${flagged === "w" ? "Black" : "White"} wins on time`);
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
    this.channel?.send({ t: "state", state: s });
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
