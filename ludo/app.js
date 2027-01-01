import { newGame, roll, move, legalMoves, choose, seatsFor } from "./rules.js?v=1";
import { createBoard, HEX } from "./board.js?v=1";
import { openRoom, newCode, myId } from "./online.js?v=1";
import { startSession, endSession } from "../chess/sessions.js?v=2";

const view = document.getElementById("view");
const $ = (s) => view.querySelector(s);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const NAMES = { red: "Red", green: "Green", yellow: "Yellow", blue: "Blue" };
const FACES = { 1: [4], 2: [0, 8], 3: [0, 4, 8], 4: [0, 2, 6, 8], 5: [0, 2, 4, 6, 8], 6: [0, 2, 3, 5, 6, 8] };
const die = (v) => Array.from({ length: 9 }, (_, i) => `<i class="${FACES[v]?.includes(i) ? "on" : ""}"></i>`).join("");
const dice = () => 1 + (crypto.getRandomValues(new Uint32Array(1))[0] % 6);
const toast = (text) => {
  const el = document.getElementById("toast");
  el.textContent = text;
  el.classList.add("show");
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => el.classList.remove("show"), 2400);
};

let s = null; // the game on screen: { mode, seats, game, room, host, code, ... }
let sound = null;
function beep(freq, length = 0.08) {
  try {
    sound ||= new AudioContext();
    const o = sound.createOscillator(), g = sound.createGain();
    o.frequency.value = freq;
    g.gain.setValueAtTime(0.07, sound.currentTime);
    g.gain.exponentialRampToValueAtTime(0.001, sound.currentTime + length);
    o.connect(g).connect(sound.destination);
    o.start();
    o.stop(sound.currentTime + length);
  } catch { /* no sound on this device */ }
}

function leave() {
  endSession();
  clearTimeout(s?.timer);
  s?.room?.close();
  s = null;
  document.body.classList.remove("in-game");
}

// ---------------- Home ----------------
function home(message = "") {
  leave();
  history.replaceState(null, "", location.pathname);
  view.innerHTML = `
    <div class="hero"><h1>🎲 Roll and race.</h1><p>Get all four tokens home first.</p></div>
    ${message ? `<p class="error">${esc(message)}</p>` : ""}
    <div class="cards">
      <section class="card stack"><h2>🤖 Play the computer</h2>
        <label>Players <select id="botCount"><option value="2">2 (you and 1 computer)</option><option value="3">3</option><option value="4" selected>4</option></select></label>
        <button type="button" class="primary" data-act="bots">Start game</button></section>
      <section class="card stack"><h2>👥 Same screen</h2>
        <label>Players <select id="localCount"><option>2</option><option>3</option><option selected>4</option></select></label>
        <button type="button" class="primary" data-act="local">Start game</button></section>
      <section class="card stack"><h2>🌐 Play with friends</h2>
        <input id="name" maxlength="16" placeholder="Your name" value="${esc(localStorage.getItem("fireBox.ludo.name") || "")}" />
        <label>Seats <select id="roomCount"><option>2</option><option>3</option><option selected>4</option></select></label>
        <button type="button" class="primary" data-act="create">Create room</button>
        <div class="row"><input id="code" maxlength="6" placeholder="Room code" autocapitalize="characters" /><button type="button" data-act="join">Join / watch</button></div></section>
    </div>
    <section class="card rules"><h2>How to play</h2><ul>
      <li>Roll a 6 to bring a token out. A 6 gives another roll; three 6s in a row loses the turn.</li>
      <li>Land on a rival to send it back. Star squares are safe.</li>
      <li>You need the exact number to reach home.</li></ul></section>`;
  window.scrollTo(0, 0);
}

// ---------------- Game screen ----------------
function screen() {
  document.body.classList.add("in-game");
  view.innerHTML = `<div class="game">
      <div class="turnbar" id="turn" aria-live="polite"></div>
      <div class="board" id="board"></div>
      <div class="controls"><button type="button" class="die" id="die" data-act="roll" aria-label="Roll the dice"></button><p id="note" class="muted"></p></div>
      <div class="panel"><ul id="seats"></ul><div class="row" id="actions"></div></div></div>`;
  s.draw = createBoard($("#board"), (i) => act({ type: "move", i }));
  window.scrollTo(0, 0);
}

function startOffline(mode, count) {
  leave();
  const colors = seatsFor(count);
  s = { mode, host: true, started: true, game: newGame(colors), seats: Object.fromEntries(colors.map((c, i) => [c, mode === "bots" && i > 0 ? { bot: true, name: "Computer" } : { name: mode === "bots" ? "You" : NAMES[c] }])) };
  startSession(mode === "bots" ? "ai" : "local", "firebox-ludo");
  screen();
  update();
}

const seatColor = () => s.game.colors.find((c) => s.seats[c]?.id === myId());
// May the person at this screen act for the colour to move?
const myTurn = () => {
  const seat = s.seats[s.game.turn];
  if (!s.started || s.game.winner || !seat || seat.bot) return false;
  return s.mode !== "online" || seat.id === myId();
};

// Applies a roll or move. Only the host (or an offline game) calls this.
function apply(action) {
  const before = s.game;
  s.game = action.type === "roll" ? roll(before, dice()) : move(before, action.i);
  if (s.game === before) return;
  s.stamp = (s.stamp || 0) + 1;
}

function act(action) {
  if (!myTurn()) return;
  if (s.host) { apply(action); update(); }
  else s.room.act(action);
}

// Host: computer seats, and friends who have dropped out, play by themselves.
function drive() {
  clearTimeout(s.timer);
  if (!s.host || !s.started || s.game.winner) return;
  const seat = s.seats[s.game.turn];
  const away = s.mode === "online" && seat.id && seat.id !== myId() && !s.people?.includes(seat.id);
  const moves = legalMoves(s.game);
  const auto = seat.bot || away || (s.game.die && (moves.length === 1 || new Set(moves.map((i) => s.game.tokens[s.game.turn][i])).size === 1));
  if (!auto) return;
  s.timer = setTimeout(() => {
    apply(s.game.die ? { type: "move", i: choose(s.game) } : { type: "roll" });
    update();
  }, away ? 6000 : s.game.die ? 550 : 750);
}

const snapshot = () => ({ version: (s.version = (s.version || 0) + 1), seats: s.seats, game: s.game, started: s.started, stamp: s.stamp, handled: s.handled?.slice(-30) });

function update() {
  if (s.mode === "online" && s.host) {
    s.room.publish(snapshot());
    sessionStorage.setItem("fireBox.ludo.host", JSON.stringify({ code: s.code, seats: s.seats, game: s.game, started: s.started, version: s.version }));
  }
  render();
  drive();
}

function render() {
  const g = s.game, turn = g.turn, seat = s.seats[turn], mine = myTurn();
  if (s.stamp !== s.heard) { s.heard = s.stamp; if (g.die || g.last) beep(g.note.includes("captured") ? 180 : g.winner ? 880 : 440); }
  s.draw(g, mine && g.die ? legalMoves(g) : []);
  const who = s.mode === "local" ? NAMES[turn] : mine ? "Your turn" : `${seat?.name || NAMES[turn]}'s turn`;
  const bar = $("#turn");
  bar.style.setProperty("--c", HEX[g.winner || turn]);
  bar.textContent = g.winner ? `🏆 ${s.seats[g.winner].name === NAMES[g.winner] ? NAMES[g.winner] : `${s.seats[g.winner].name} (${NAMES[g.winner]})`} wins!`
    : !s.started ? `Room ${s.code}: waiting to start`
    : `${who}${s.mode === "local" ? "'s turn" : ""} · ${mine ? (g.die ? "tap a glowing token" : "roll the dice") : g.die ? "moving…" : "rolling…"}`;
  const button = $("#die");
  const shown = g.die || g.last || 6;
  if (button.dataset.stamp !== String(s.stamp)) {
    button.dataset.stamp = String(s.stamp);
    button.classList.remove("rolling");
    void button.offsetWidth;
    if (s.stamp) button.classList.add("rolling");
  }
  button.innerHTML = die(shown);
  button.style.setProperty("--c", HEX[turn]);
  button.disabled = !mine || !!g.die;
  $("#note").textContent = g.note ? g.note[0].toUpperCase() + g.note.slice(1) : g.die ? `${mine && s.mode !== "local" ? "You" : seat?.name || NAMES[turn]} rolled ${g.die}` : "";
  $("#seats").innerHTML = g.colors.map((c) => `<li class="${c === turn && s.started ? "on" : ""}"><b style="background:${HEX[c]}"></b>
    <span>${esc(s.seats[c]?.name || "Open seat")}${s.mode === "online" && seatColor() === c ? " (you)" : ""}</span>
    <small>${g.tokens[c].filter((p) => p === 56).length}/4 home</small>
    ${s.mode === "online" && !s.seats[c] && !seatColor() && !s.started ? `<button type="button" data-act="sit" data-color="${c}">Sit here</button>` : ""}</li>`).join("");
  const actions = [];
  if (s.mode === "online" && !s.started) {
    actions.push(`<button type="button" data-act="copy">🔗 Copy invite link</button>`);
    if (s.host) actions.push(`<button type="button" class="primary" data-act="start">Start game</button><span class="muted">Empty seats are played by the computer.</span>`);
    else actions.push(`<span class="muted">The host starts the game.</span>`);
  }
  actions.push(`<button type="button" data-act="home">${g.winner ? "New game" : "Leave"}</button>`);
  const html = actions.join("");
  if (s.actions !== html) $("#actions").innerHTML = s.actions = html;
  if (g.winner) endSession();
}

// ---------------- Online ----------------
const myName = () => {
  const name = ($("#name")?.value.trim() || localStorage.getItem("fireBox.ludo.name") || `Player ${newCode().slice(0, 3)}`).slice(0, 16);
  localStorage.setItem("fireBox.ludo.name", name);
  return name;
};

async function online(code, create, count = 4) {
  const name = myName();
  const saved = JSON.parse(sessionStorage.getItem("fireBox.ludo.host") || "null");
  const restore = saved?.code === code ? saved : null; // the host refreshed the page
  const host = create || !!restore;
  leave();
  const colors = restore?.game.colors || seatsFor(count);
  s = { mode: "online", code, host, people: [], handled: [], started: restore?.started || false, version: restore?.version, game: restore?.game || newGame(colors), seats: restore?.seats || { [colors[0]]: { id: myId(), name } } };
  if (!host) s.seats = {};
  screen();
  const me = s;
  history.replaceState(null, "", `?room=${code}`);
  $("#turn").textContent = "Connecting…";
  try {
    const room = await openRoom(code, host, {
      state(state) {
        if (s !== me) return;
        const started = state.started && !s.started;
        Object.assign(s, { seats: state.seats, game: state.game, started: state.started, stamp: state.stamp });
        if (started && seatColor()) startSession("online", "firebox-ludo");
        render();
        // Take the first free seat on arrival.
        const free = s.game.colors.find((c) => !s.seats[c]);
        if (!s.asked && !s.started && free && !seatColor()) { s.asked = true; s.room.act({ type: "sit", color: free, name }); }
      },
      action(from, a) {
        if (s !== me) return;
        const color = s.game.colors.find((c) => s.seats[c]?.id === from);
        if (a.type === "sit") {
          if (!s.started && !color && s.game.colors.includes(a.color) && !s.seats[a.color]) s.seats[a.color] = { id: from, name: String(a.name || "Friend").slice(0, 16) };
        } else if (s.started && color === s.game.turn && (a.type === "roll" || a.type === "move")) apply(a);
        update();
      },
      people(ids) { if (s === me) { s.people = ids; if (s.host && s.room) drive(); } },
      lost() { if (s === me) home(`No room found for code ${code}. Ask your friend to keep their game open.`); },
    });
    if (s !== me) return room.close();
    s.room = room;
    if (host) update();
  } catch {
    if (s === me) home("Online play is unreachable right now. Computer and same-screen games still work.");
  }
}

// ---------------- Buttons ----------------
const actions = {
  home: () => home(),
  bots: () => startOffline("bots", Number($("#botCount").value)),
  local: () => startOffline("local", Number($("#localCount").value)),
  create: () => online(newCode(), true, Number($("#roomCount").value)),
  join: () => {
    const code = $("#code").value.trim().toUpperCase();
    if (code.length === 6) online(code, false);
    else toast("A room code has 6 characters");
  },
  roll: () => act({ type: "roll" }),
  sit: (b) => s.room.act({ type: "sit", color: b.dataset.color, name: localStorage.getItem("fireBox.ludo.name") }),
  start: () => {
    for (const c of s.game.colors) s.seats[c] ||= { bot: true, name: "Computer" };
    s.started = true;
    startSession("online", "firebox-ludo");
    update();
  },
  copy: () => {
    const link = `${location.origin}${location.pathname}?room=${s.code}`;
    navigator.clipboard?.writeText(link).then(() => toast("Invite link copied"), () => toast(link));
  },
};
document.addEventListener("click", (e) => {
  const b = e.target.closest("[data-act]");
  if (b && !b.disabled) actions[b.dataset.act]?.(b);
});

const invited = new URLSearchParams(location.search).get("room")?.toUpperCase() || "";
home();
if (invited.length === 6) {
  $("#code").value = invited;
  if (localStorage.getItem("fireBox.ludo.name") || sessionStorage.getItem("fireBox.ludo.host")) online(invited, false);
  else { $("#name").focus(); toast("Enter your name, then press Join"); }
}
