import { Chess } from "./vendor/chess.js";
import { Board } from "./board.js";
import { installGradients, pieceSvg } from "./pieces.js";
import { sound, playMoveSound, playEndSound, playChatSound } from "./sound.js";
import { GRADES, review, reasons, openingTip, openingName, san, uci } from "./coach.js";
import { startSession, endSession } from "./sessions.js?v=2";
import { showRanked, stopRanked, watchChallenges, rankedBusy } from "./ranked.js?v=6";
import { startNotifier } from "./notify.js?v=1";
import { Room, newCode, cleanCode, watchLobby, buildGame, outcome, CLAIM_AFTER } from "./online.js";

const BOTS = [
  { id: "pip", icon: "🐣", name: "Pip", note: "Beginner: often misses things", depth: 1, timeMs: 200, blunder: 0.35, spread: 200 },
  { id: "rook", icon: "🐢", name: "Rocco", note: "Casual: solid, but slips", depth: 2, timeMs: 400, blunder: 0.15, spread: 100 },
  { id: "fox", icon: "🦊", name: "Vixen", note: "Club player: likes tactics", depth: 3, timeMs: 800, blunder: 0.04, spread: 50 },
  { id: "owl", icon: "🦉", name: "Athena", note: "Strong: rarely gives anything away", depth: 4, timeMs: 1500, blunder: 0, spread: 15 },
  { id: "dragon", icon: "🐉", name: "Ignis", note: "Toughest: thinks up to 3 seconds", depth: 7, timeMs: 3000, blunder: 0, spread: 0 },
];
const ANALYSIS = { depth: 4, timeMs: 1200 };
const $ = (sel) => view.querySelector(sel);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const store = (k, v) => (v === undefined ? localStorage.getItem("fireBox.chess." + k) : localStorage.setItem("fireBox.chess." + k, v));

const view = document.getElementById("view");
let session = null; // the game on screen
let leaveLobby = null;
let leaveChallenges = null;
let setup = { bot: store("bot") || "rook", color: "w", coach: store("coach") !== "off" };

// ---------------- Engine workers ----------------
function makeEngine() {
  let worker = null, seq = 0;
  const waiting = new Map();
  return {
    run(fen, options) {
      if (!worker) {
        worker = new Worker(new URL("./worker.js", import.meta.url), { type: "module" });
        worker.onmessage = (e) => { waiting.get(e.data.id)?.(e.data.result); waiting.delete(e.data.id); };
      }
      return new Promise((resolve) => { waiting.set(++seq, resolve); worker.postMessage({ id: seq, fen, options }); });
    },
    stop() { worker?.terminate(); worker = null; waiting.clear(); },
  };
}
const botEngine = makeEngine();
const coachEngine = makeEngine();

function toast(text) {
  const el = document.getElementById("toast");
  el.textContent = text;
  el.classList.add("show");
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => el.classList.remove("show"), 2200);
}

// ---------------- Home ----------------
function leave() {
  clearBubble();
  offer.hidden = true;
  document.body.classList.remove("in-game");
  leaveChallenges?.();
  leaveChallenges = null;
  stopRanked();
  endSession();
  session?.room?.close();
  clearInterval(session?.ticker);
  session = null;
  botEngine.stop();
  coachEngine.stop();
  leaveLobby?.();
  leaveLobby = null;
}

function home(message = "") {
  leave();
  history.replaceState(null, "", location.pathname);
  view.innerHTML = `
    <div class="hero"><h1>Your move.</h1><p>Play the AI, learn with a coach, or invite friends to play and watch.</p></div>
    ${message ? `<p class="error">${esc(message)}</p>` : ""}
    ${saved() ? `<section class="card resume"><span>You have an unfinished game.</span><button type="button" class="primary" data-act="resume">Resume game</button></section>` : ""}
    <section class="card ranked-cta"><div><h2>🏆 Ranked chess</h2><p class="muted">60 seconds a move. Earn points and climb the global ranking.</p></div>
      <button type="button" class="primary" data-act="ranked">Play ranked</button></section>
    <section class="card lobby challenges"><div class="row"><h2>⚔️ Open challenges</h2><button type="button" class="primary" data-act="ranked-challenge">⚔️ Challenge anyone</button></div>
      <ul id="challenges">${window.fireBoxUI.skeleton(2)}</ul></section>
    <div class="cards">
      <section class="card stack">
        <div><h2>🤖 Play the AI</h2><p class="muted">Pick an opponent.</p></div>
        <div class="bots">${BOTS.map((b) => `<button type="button" class="bot ${b.id === setup.bot ? "on" : ""}" data-act="bot" data-id="${b.id}">
          <i>${b.icon}</i><span><strong>${b.name}</strong><small>${b.note}</small></span></button>`).join("")}</div>
        <div class="row">
          <label>Play as <select id="color"><option value="w">White</option><option value="b">Black</option><option value="r">Random</option></select></label>
          <label><input type="checkbox" role="switch" id="coachOn" ${setup.coach ? "checked" : ""}/> AI coach</label>
        </div>
        <button type="button" class="primary" data-act="start-bot">Start game</button>
      </section>
      <section class="card stack">
        <div><h2>🌐 Play online</h2><p class="muted">Each game gets its own code, so games never mix.</p></div>
        <input id="name" maxlength="20" placeholder="Your username" value="${esc(store("name") || "")}" />
        <div class="row">
          <label>Clock <select id="time">
            <option value="3+2">3 min + 2s</option><option value="5+0">5 min</option>
            <option value="10+0" selected>10 min</option><option value="15+10">15 min + 10s</option>
            <option value="0+0">No clock</option>
          </select></label>
          <label><input type="checkbox" role="switch" id="public" checked /> List publicly</label>
        </div>
        <button type="button" class="primary" data-act="create">Create game</button>
        <div class="row"><input id="code" maxlength="6" placeholder="Friend's code" autocapitalize="characters" />
          <button type="button" data-act="join">Join / watch</button></div>
      </section>
      <section class="card stack">
        <div><h2>👥 Same screen</h2><p class="muted">Two players, one device. The board turns after each move.</p></div>
        <button type="button" data-act="local">Start local game</button>
      </section>
    </div>
    <section class="card lobby">
      <div class="row"><h2>📺 Public games</h2><input id="search" placeholder="Search by username or code" /></div>
      <ul id="games">${window.fireBoxUI.skeleton(2)}</ul>
    </section>`;

  leaveChallenges = watchChallenges($("#challenges"));

  let games = [];
  const list = () => {
    const q = $("#search").value.trim().toLowerCase();
    const shown = games.filter((g) => !q || [g.code, g.host, g.w, g.b].some((v) => String(v).toLowerCase().includes(q)));
    $("#games").innerHTML = shown.map((g) => `<li><span><strong>${esc(g.w || "open seat")}</strong> vs <strong>${esc(g.b || "open seat")}</strong>
      <span class="muted">· ${esc(g.code)} · ${g.status === "over" ? "finished" : `${Number(g.moves) || 0} moves`}</span></span>
      <button type="button" data-act="open" data-code="${esc(cleanCode(g.code))}">${g.w && g.b ? "Watch" : "Join"}</button></li>`).join("")
      || `<li class="muted">No public games right now. Create one!</li>`;
  };
  $("#search").addEventListener("input", list);
  const page = $("#games");
  watchLobby((g) => { games = g; if (page.isConnected) list(); })
    .then((off) => (page.isConnected ? (leaveLobby = off) : off()))
    .catch(() => { if (page.isConnected) page.innerHTML = `<li class="muted">Online play is unreachable right now. AI and local games still work.</li>`; });
}

// ---------------- Saved game (AI and same-screen only) ----------------
const saved = () => { try { return JSON.parse(store("saved") || "null"); } catch { return null; } };

function save() {
  const s = session;
  if (s.kind === "online" || !s.game.history().length) return;
  const done = s.resigned || s.game.isGameOver();
  store("saved", done ? "null" : JSON.stringify({
    kind: s.kind, moves: s.game.history(), bot: s.bot?.id, color: s.color, coach: s.coach,
  }));
}

function resume() {
  const data = saved();
  if (!data) return home();
  const bot = BOTS.find((b) => b.id === data.bot) || BOTS[1];
  gameScreen(data.kind === "bot" ? { kind: "bot", bot, color: data.color, coach: data.coach } : { kind: "local" });
  try { for (const m of data.moves) session.game.move(m); } catch { store("saved", "null"); return home(); }
  session.flipped = session.kind === "bot" ? data.color === "b" : session.game.turn() === "b";
  startSession(data.kind === "bot" ? "ai" : "local");
  render();
  prepare();
}

// ---------------- Game screen ----------------
function gameScreen(s) {
  leave();
  session = s;
  Object.assign(s, { game: new Chess(), view: null, flipped: false, arrows: [], feedback: null, grades: {}, thinking: false, hint: 0, analysis: null, evalCp: 0, queued: null, evals: null, celebrated: false });
  view.innerHTML = `
    <div class="game">
      <div class="boardcol">
        <div class="turnbar" id="turnbar" aria-live="polite"></div>
        <div class="player" id="top"></div>
        <div class="boardwrap"><div class="evalbar" id="eval" hidden><i></i></div><div id="board"></div></div>
        <div class="player" id="bottom"></div>
      </div>
      <aside class="side">
        <div id="invite" class="panel" hidden></div>
        <div id="result" class="panel result" hidden></div>
        <div id="coach" class="panel coach" hidden></div>
        <div class="panel stack">
          <div class="status" id="status" aria-live="polite"></div>
          <div class="muted" id="opening"></div>
          <div class="moves" id="moves"></div>
          <div class="row" id="actions"></div>
        </div>
        <div id="chat" class="panel chat" hidden>
          <h3 id="watchers">Chat</h3>
          <div class="log" id="log" aria-live="polite"></div>
          <div class="row">${["👍", "👏", "😮", "😂", "🔥", "GG"].map((e) => `<button type="button" data-act="react" data-text="${e}">${e}</button>`).join("")}</div>
          <form class="row" id="chatForm"><input id="chatText" maxlength="200" placeholder="Say something" autocomplete="off" /><button>Send</button></form>
        </div>
      </aside>
    </div>`;
  s.board = new Board($("#board"), makeMove);
  document.body.classList.add("in-game");
  // Phones keep the menu's scroll position otherwise, hiding the top of the board.
  window.scrollTo(0, 0);
  $("#chatForm").addEventListener("submit", (e) => {
    e.preventDefault();
    const input = $("#chatText");
    s.room?.act({ type: "chat", text: input.value });
    input.value = "";
  });
}

function startBot() {
  const color = setup.color === "r" ? (Math.random() < 0.5 ? "w" : "b") : setup.color;
  gameScreen({ kind: "bot", bot: BOTS.find((b) => b.id === setup.bot), color, coach: setup.coach });
  session.flipped = color === "b";
  startSession("ai");
  render();
  prepare();
}

function startLocal() {
  gameScreen({ kind: "local" });
  startSession("local");
  render();
}

async function startOnline(code, create) {
  const typed = $("#name")?.value.trim() || store("name") || "";
  const name = typed.slice(0, 20) || `Player-${newCode().slice(0, 4)}`;
  store("name", name);
  const [minutes, increment] = ($("#time")?.value || "10+0").split("+").map(Number);
  const isPublic = $("#public")?.checked ?? true;
  gameScreen({ kind: "online" });
  const s = session;
  $("#status").textContent = "Connecting…";
  const room = new Room({ code, name, create, minutes, increment, isPublic }, (info = {}) => {
    if (session !== s) return;
    if (info.lost) return toast("That didn't reach the other player. Try again.");
    if (info.missing) return home(`No game found for code ${code}. Check the code, or ask your friend to keep their game open.`);
    syncOnline(info);
  });
  s.room = room;
  s.autoSat = create;
  if (!create) $("#turnbar").textContent = "Connecting… ask your friend to keep the game open";
  history.replaceState(null, "", `${location.pathname}?room=${code}`);
  let lastAway = 0;
  s.ticker = setInterval(() => {
    renderPlayers();
    const away = s.room.state?.status === "playing" ? Math.min(CLAIM_AFTER, s.room.opponentAway()) : 0;
    if (away !== lastAway) { lastAway = away; render(); }
  }, 250);
  try {
    await room.open();
  } catch (err) {
    if (session === s) home(err.message || "Online play is unreachable right now.");
  }
}

// Copy the room's state into the local game, animating and sounding new moves.
function syncOnline(info) {
  const s = session, st = s.room.state;
  if (!st) return;
  // One entry per game, including each rematch.
  if (s.logged !== st.gameNo) { s.logged = st.gameNo; startSession("online"); }
  const before = s.game.history();
  const same = before.length === st.moves.length && before.every((m, i) => m === st.moves[i]);
  if (!same) {
    try { s.game = buildGame(st.moves); } catch { return; }
    s.view = null;
    s.analysis = null;
    s.grades = {};
    if (st.moves.length === before.length + 1) playMoveSound(st.moves.at(-1));
  }
  if (st.gameNo !== s.gameNo) Object.assign(s, { gameNo: st.gameNo, feedback: null, queued: null, evals: null, celebrated: false, lastStatus: null });
  if (st.status === "over" && s.lastStatus === "playing") playEndSound();
  s.lastStatus = st.status;
  const color = s.room.myColor;
  if (color !== s.color) { s.color = color; s.flipped = color === "b"; }
  if (!s.autoSat) {
    s.autoSat = true; // only on arrival, so a watcher never grabs a seat later
    const free = ["w", "b"].find((c) => !st.seats[c]);
    if (!color && free) s.room.act({ type: "sit", color: free });
  }
  if (st.status === "over") s.queued = null;
  else if (!same) setTimeout(playPremove);
  render();
  if (info.chat && st.chat.at(-1)?.name !== s.room.me.name) newChat(st.chat.at(-1));
}

// ---------------- Pop-ups: offers and chat, so phone players don't miss them ----------------
const popups = document.createElement("div");
popups.id = "popups";
popups.innerHTML = `<button type="button" id="chatBubble" data-act="open-chat" hidden></button><div id="offer" role="alert" hidden></div>`;
document.body.append(popups);
const bubble = popups.querySelector("#chatBubble"), offer = popups.querySelector("#offer");
let unread = 0;

const chatInView = () => {
  const r = $("#log")?.getBoundingClientRect();
  return !!r && r.top < innerHeight - 40 && r.bottom > 0;
};
const clearBubble = () => { unread = 0; bubble.hidden = true; };
addEventListener("scroll", () => { if (!bubble.hidden && chatInView()) clearBubble(); }, { passive: true });

function newChat(message) {
  playChatSound();
  navigator.userActivation?.hasBeenActive && navigator.vibrate?.(80);
  if (chatInView()) return;
  unread++;
  bubble.textContent = `💬 ${message.name}: ${message.text.slice(0, 60)}${unread > 1 ? ` (+${unread - 1})` : ""}`;
  bubble.hidden = false;
}

function renderOffer(st) {
  const s = session, me = s.room.myColor;
  let key = "", title = "", yes, no = ["dismiss-offer", "Not now"];
  const them = st.seats[me === "w" ? "b" : "w"]?.name || "Your opponent";
  if (me && st.status === "over") {
    if (st.rematch && st.rematch !== me) [key, title, yes] = [`offer-${st.gameNo}`, `🔁 ${them} wants a rematch`, ["rematch", "Accept rematch"]];
    else if (!st.rematch) [key, title, yes, no] = [`over-${st.gameNo}`, `🏁 ${$("#result").textContent.replace("🏁", "").trim()}`, ["rematch", "Rematch"], ["dismiss-offer", "Close"]];
  } else if (me && st.status === "playing" && st.drawOffer && st.drawOffer !== me) {
    [key, title, yes, no] = [`draw-${st.gameNo}-${st.moves.length}`, `🤝 ${them} offers a draw`, ["draw", "Accept draw"], ["decline", "Decline"]];
  }
  if (!key || s.dismissed === key) { offer.hidden = true; return; }
  if (offer.dataset.key === key && !offer.hidden) return;
  offer.dataset.key = key;
  offer.innerHTML = `<p>${esc(title)}</p><div><button type="button" class="primary" data-act="${yes[0]}">${yes[1]}</button><button type="button" data-act="${no[0]}">${no[1]}</button></div>`;
  offer.hidden = false;
  navigator.userActivation?.hasBeenActive && navigator.vibrate?.([120, 60, 120]);
}

// ---------------- Moves ----------------
const isOver = () => (session.kind === "online" ? session.room.state?.status === "over" : !!session.resigned || session.game.isGameOver());

function makeMove(from, to, promotion, premove) {
  const s = session;
  if (from === null) { s.queued = null; return setTimeout(() => session === s && render()); }
  if (premove) { s.queued = { from, to, promotion }; return render(); }
  if (s.kind === "online") return s.room.act({ type: "move", from, to, promotion, ply: s.game.history().length });
  const fenBefore = s.game.fen();
  const move = s.game.move({ from, to, promotion });
  s.arrows = [];
  s.hint = 0;
  playMoveSound(move.san);
  if (s.kind === "local") s.flipped = s.game.turn() === "b";
  render();
  if (s.kind === "bot") afterMyMove(fenBefore, { from, to, promotion });
}

const pastFens = () => session.game.history({ verbose: true }).map((m) => m.before);

// Play the queued premove, if it is still legal.
function playPremove() {
  const s = session;
  if (!s?.queued || s.game.turn() !== s.color || isOver()) return;
  const { from, to, promotion } = s.queued;
  s.queued = null;
  if (s.game.moves({ square: from, verbose: true }).some((m) => m.to === to)) makeMove(from, to, promotion);
  else render();
}

// Analyse the current position once, so hints and grading are ready.
function prepare() {
  const s = session;
  if (s.kind !== "bot") return;
  if (s.game.turn() !== s.color) return botMove();
  if (s.coach && !s.game.isGameOver()) {
    const fen = s.game.fen();
    s.analysis = { fen, result: coachEngine.run(fen, { ...ANALYSIS, history: pastFens() }) };
    s.analysis.result.then((r) => {
      if (session !== s || s.game.fen() !== fen) return;
      s.evalCp = s.color === "w" ? r.score : -r.score;
      render();
    });
  }
}

async function afterMyMove(fenBefore, played) {
  const s = session;
  const fenAfter = s.game.fen(), ply = s.game.history().length;
  if (s.coach) {
    s.thinking = true;
    render();
    const before = s.analysis?.fen === fenBefore ? await s.analysis.result : await coachEngine.run(fenBefore, ANALYSIS);
    const over = s.game.isGameOver();
    const after = over ? null : await coachEngine.run(fenAfter, { depth: 3, timeMs: 600 });
    if (session !== s || s.game.fen() !== fenAfter || s.resigned) return; // undone or resigned
    s.feedback = review(fenBefore, fenAfter, played, before, after);
    s.grades[ply] = s.feedback;
    if (after) s.evalCp = s.color === "w" ? -after.score : after.score;
  }
  if (!s.game.isGameOver()) await botMove();
  else { s.thinking = false; playEndSound(); render(); }
}

async function botMove() {
  if (session.resigned) return;
  const s = session, fen = s.game.fen(), bot = s.bot;
  s.thinking = true;
  render();
  const started = Date.now();
  const r = await botEngine.run(fen, { depth: bot.depth, timeMs: bot.timeMs, history: pastFens(), exact: !!(bot.spread || bot.blunder) });
  await new Promise((done) => setTimeout(done, Math.max(0, 450 - (Date.now() - started))));
  if (session !== s || s.game.fen() !== fen || s.resigned) return;
  // Weaker bots sometimes pick a random move, otherwise one close to the best.
  const close = r.moves.filter((m) => m.score >= r.moves[0].score - bot.spread);
  const pool = Math.random() < bot.blunder ? r.moves : close;
  const pick = pool[Math.floor(Math.random() * pool.length)];
  const move = s.game.move(uci(pick));
  s.thinking = false;
  playMoveSound(move.san);
  if (s.game.isGameOver()) playEndSound();
  render();
  prepare();
  playPremove();
}

// ---------------- Coach actions ----------------
async function hint() {
  const s = session;
  if (s.thinking || s.game.turn() !== s.color || s.game.isGameOver()) return;
  const fen = s.game.fen();
  if (s.analysis?.fen !== fen) s.analysis = { fen, result: coachEngine.run(fen, ANALYSIS) };
  const best = (await s.analysis.result).moves[0];
  if (session !== s || s.game.fen() !== fen) return;
  s.hint++;
  const piece = { p: "pawn", n: "knight", b: "bishop", r: "rook", q: "queen", k: "king" }[s.game.get(best.from).type];
  if (s.hint === 1) s.feedback = { text: `Hint: look at your ${piece} on ${best.from}. Press Hint again to see the move.` };
  else {
    s.feedback = { text: `Play ${san(fen, best)}: ${reasons(fen, best).join(" and ")}.` };
    s.arrows = [{ ...best, kind: "hint" }];
  }
  render();
}

async function threats() {
  const s = session;
  if (s.thinking || s.game.turn() !== s.color || s.game.isGameOver()) return;
  if (s.game.inCheck()) { s.feedback = { text: "You are in check. Deal with that first." }; return render(); }
  // Let the opponent "move again" to see what they are planning.
  const parts = s.game.fen().split(" ");
  parts[1] = parts[1] === "w" ? "b" : "w";
  parts[3] = "-";
  const fen = parts.join(" ");
  const r = await coachEngine.run(fen, ANALYSIS);
  if (session !== s || !r.moves.length) return;
  s.feedback = { text: `If you did nothing, your opponent would play ${san(fen, r.moves[0])}.` };
  s.arrows = [{ ...r.moves[0], kind: "threat" }];
  render();
}

// Post-game: grade every move of one side (both for local/online spectators).
async function analyse() {
  const s = session, moves = s.game.history({ verbose: true });
  if (s.analysing) return;
  s.analysing = true;
  let next = null;
  const evals = [0];
  for (let i = 0; i < moves.length; i++) {
    const m = moves[i];
    const before = next || (await coachEngine.run(m.before, { depth: 3, timeMs: 500 }));
    const done = new Chess(m.after).isGameOver();
    next = done ? null : await coachEngine.run(m.after, { depth: 3, timeMs: 500 });
    if (session !== s) return;
    s.grades[i + 1] = review(m.before, m.after, m, before, next);
    const sign = m.color === "w" ? 1 : -1;
    evals.push(next ? -next.score * sign : done && s.game.isCheckmate() ? 30000 * sign : 0);
    s.feedback = { text: `Reviewing… move ${i + 1} of ${moves.length}` };
    render();
  }
  s.analysing = false;
  s.evals = evals;
  const side = (color) => {
    const list = moves.map((m, i) => ({ m, g: s.grades[i + 1] })).filter((x) => x.m.color === color && x.g);
    const acc = list.reduce((a, x) => a + x.g.accuracy, 0) / (list.length || 1);
    const count = (g) => list.filter((x) => x.g.grade === g).length;
    return `${color === "w" ? "White" : "Black"}: ${Math.round(acc)}% accuracy, ${count("inaccuracy")} inaccuracies, ${count("mistake")} mistakes, ${count("blunder")} blunders.`;
  };
  s.feedback = { text: `${side("w")} ${side("b")} Tap any move in the list to see the coach's note.` };
  render();
}

function undo() {
  const s = session;
  botEngine.stop();
  coachEngine.stop();
  const ply = () => s.game.history().length;
  s.game.undo();
  if (s.kind === "bot" && s.game.turn() !== s.color) s.game.undo();
  Object.keys(s.grades).forEach((k) => { if (+k > ply()) delete s.grades[k]; });
  Object.assign(s, { feedback: null, arrows: [], queued: null, evals: null, celebrated: false, hint: 0, thinking: false, view: null, resigned: false, analysis: null, analysing: false });
  if (s.kind === "local") s.flipped = s.game.turn() === "b";
  render();
  prepare();
}

// Go back to just before a mistake and try again.
function retry() {
  botEngine.stop();
  coachEngine.stop();
  session.thinking = false;
  const s = session, ply = s.view ?? s.game.history().length;
  while (s.game.history().length >= ply) s.game.undo();
  Object.keys(s.grades).forEach((k) => { if (+k >= ply) delete s.grades[k]; });
  Object.assign(s, { view: null, feedback: { text: "Your turn again. Can you find something better?" }, arrows: [], queued: null, evals: null, resigned: false, analysing: false, celebrated: false, hint: 0, analysis: null });
  render();
  prepare();
}

// A graph of who was better after each move. Click it to jump there.
function graph(evals, ply) {
  const y = (cp) => 50 - 48 * (2 / (1 + Math.exp(-0.004 * Math.max(-2000, Math.min(2000, cp)))) - 1);
  const x = (i) => (i * 200) / Math.max(1, evals.length - 1);
  const points = evals.map((cp, i) => `${x(i)},${y(cp)}`).join(" ");
  return `<svg class="graph" viewBox="0 0 200 100" preserveAspectRatio="none" role="img" aria-label="Advantage after each move">
    <polygon points="0,100 ${points} 200,100"/><line x1="0" y1="50" x2="200" y2="50"/><line class="at" x1="${x(ply)}" y1="0" x2="${x(ply)}" y2="100"/>
    ${evals.map((_, i) => (i ? `<rect data-act="goto" data-ply="${i}" x="${x(i) - 100 / evals.length}" y="0" width="${200 / evals.length}" height="100"/>` : "")).join("")}</svg>`;
}

function celebrate() {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const box = document.createElement("div");
  box.className = "confetti";
  box.innerHTML = Array.from({ length: 90 }, (_, i) =>
    `<i style="left:${Math.random() * 100}%;--d:${Math.random() * 0.6}s;--x:${Math.random() * 160 - 80}px;background:hsl(${(i * 47) % 360} 90% 62%)"></i>`).join("");
  document.body.append(box);
  setTimeout(() => box.remove(), 3200);
}

// ---------------- Rendering ----------------
const clockText = (ms) => {
  const t = Math.ceil(ms / 1000);
  return ms < 10000 ? (ms / 1000).toFixed(1) : `${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}`;
};

function shownPosition() {
  const s = session, moves = s.game.history({ verbose: true });
  const ply = s.view ?? moves.length;
  const fen = ply === 0 ? moves[0]?.before || s.game.fen() : moves[ply - 1].after;
  return { moves, ply, fen, last: moves[ply - 1] };
}

function renderPlayers() {
  const s = session;
  if (!s || !$("#top")) return;
  const { fen } = shownPosition();
  const values = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };
  const onBoard = { w: {}, b: {} };
  let score = 0;
  for (const p of new Chess(fen).board().flat()) {
    if (!p) continue;
    onBoard[p.color][p.type] = (onBoard[p.color][p.type] || 0) + 1;
    score += (p.color === "w" ? 1 : -1) * values[p.type];
  }
  const st = s.room?.state;
  const clocks = s.room?.clocks();
  const row = (color) => {
    const other = color === "w" ? "b" : "w";
    let name = color === "w" ? "White" : "Black", extra = "";
    if (s.kind === "bot") name = color === s.color ? "You" : `${s.bot.icon} ${s.bot.name}`;
    if (st) {
      const seat = st.seats[color];
      name = seat ? `${seat.name}${seat.id === s.room.me.id ? " (you)" : ""}${s.room.online(seat.id) ? "" : " · away"}` : "Open seat";
      if (!s.room.myColor && (!seat || !s.room.online(seat.id))) extra = `<button type="button" data-act="sit" data-color="${color}">Play ${color === "w" ? "White" : "Black"}</button>`;
    }
    const start = { p: 8, n: 2, b: 2, r: 2, q: 1 };
    const taken = Object.entries(start).map(([t, n]) => pieceSvg(other, t).repeat(Math.max(0, n - (onBoard[other][t] || 0)))).join("");
    const lead = (color === "w" ? score : -score);
    const running = st?.status === "playing" && (st.moves.length % 2 ? "b" : "w") === color;
    const clock = clocks ? `<span class="clock ${running ? "run" : ""} ${clocks[color] < 20000 ? "low" : ""}">${clockText(clocks[color])}</span>` : "";
    return `<span class="who">${esc(name)}</span><span class="caps">${taken}${lead > 0 ? `<b>+${lead}</b>` : ""}</span>${extra}${clock}`;
  };
  const set = (id, html) => { const el = $(id); if (el.dataset.html !== html) { el.dataset.html = html; el.innerHTML = html; } };
  set("#top", row(s.flipped ? "w" : "b"));
  set("#bottom", row(s.flipped ? "b" : "w"));
}

function render() {
  const s = session;
  if (!s || !$("#board")) return;
  const { moves, ply, fen, last } = shownPosition();
  const live = s.view === null;
  const st = s.room?.state;
  const over = isOver();

  let movable = null;
  if (live && !over) {
    if (s.kind === "local") movable = "both";
    else if (s.kind === "bot") movable = s.thinking ? null : s.color;
    else if (st?.seats.w && st?.seats.b) movable = s.room.myColor;
  }
  const mine = s.kind === "bot" ? s.color : st?.seats.w && st?.seats.b ? s.room.myColor : null;
  const grade = s.grades[ply]?.grade;
  const badge = grade && last && (s.kind === "bot" || over) ? { square: last.to, grade, icon: GRADES[grade].icon } : null;
  s.board.set({ fen, movable, premove: live && !over ? mine : null, queued: live ? s.queued : null, badge, flipped: s.flipped, lastMove: last, arrows: live ? s.arrows : [], animate: true });
  save();
  renderPlayers();

  let status = s.game.turn() === "w" ? "White to move" : "Black to move";
  if (s.game.inCheck()) status += " (check)";
  let result = s.resigned ? `${s.color === "w" ? "Black" : "White"} wins by resignation` : outcome(s.game);
  if (st) result = st.result;
  if (s.kind === "bot" && !over) status = s.thinking ? `${s.bot.name} is thinking…` : "Your turn" + (s.game.inCheck() ? ": you are in check" : "");
  if (st && !over) {
    if (!st.seats.w || !st.seats.b) status = "Waiting for an opponent…";
    else if (s.room.myColor) status = s.game.turn() === s.room.myColor ? "Your turn" : "Opponent's turn";
    if (st.drawOffer && st.drawOffer !== s.room.myColor) status += " · draw offered";
  }
  const opening = openingName(s.game.history().slice(0, ply));
  $("#status").textContent = over ? "Game over" : status;
  $("#opening").textContent = opening;
  if (st && s.room.myColor && st.status === "over" && st.rematch === s.room.myColor) $("#status").textContent = "Rematch requested. Waiting for your opponent…";
  // The same message above the board, where phone players can see it.
  $("#turnbar").textContent = $("#status").textContent;
  $("#turnbar").classList.toggle("mine", !over && (s.kind === "local" || s.game.turn() === (s.kind === "online" ? s.room.myColor : s.color)));
  const winner = /^(White|Black) wins/.exec(result)?.[1]?.[0].toLowerCase();
  if (over) endSession();
  if (over && !s.celebrated) {
    s.celebrated = true;
    const me = s.kind === "online" ? s.room.myColor : s.color;
    if (winner && (s.kind === "local" || winner === me)) celebrate();
  }
  $("#result").hidden = !over;
  $("#result").innerHTML = over ? `<h3>🏁 ${esc(result)}</h3>` : "";

  $("#moves").innerHTML = moves.map((m, i) => {
    const g = s.grades[i + 1];
    const mark = g && !["best", "good"].includes(g.grade) ? GRADES[g.grade].icon : "";
    return (i % 2 ? "" : `<span>${i / 2 + 1}.</span>`) + `<button type="button" class="${i + 1 === ply ? "on" : ""}" data-act="goto" data-ply="${i + 1}">${esc(m.san)} ${mark}</button>`;
  }).join("");
  if (live) $("#moves").scrollTop = $("#moves").scrollHeight;

  const button = (act, label, off = false) => `<button type="button" ${/^Accept/.test(label) ? 'class="primary"' : ""} data-act="${act}" ${off ? "disabled" : ""} ${act === "resign" ? 'data-hold="Resign this game?"' : ""}>${act === "resign" ? "🏳 Hold to resign" : label}</button>`;
  let actions = button("back", "◀", ply === 0) + button("forward", "▶", live) + button("flip", "Flip");
  if (s.kind === "bot") {
    if (s.coach && !over) actions += button("hint", "💡 Hint", s.thinking) + button("threats", "⚠ Threats", s.thinking);
    actions += button("undo", "Undo", !moves.some((m) => m.color === s.color)) + (over ? "" : button("resign", "Resign"));
  } else if (s.kind === "local") actions += button("undo", "Undo", !moves.length);
  else if (st && s.room.myColor) {
    const away = st.status === "playing" ? s.room.opponentAway() : 0;
    if (!over && moves.length < 2) actions += button("abort", "Abort game");
    if (away) actions += button("claim", away >= CLAIM_AFTER ? "Claim win" : `Claim win in ${CLAIM_AFTER - away}s`, away < CLAIM_AFTER);
    if (st.drawOffer && st.drawOffer !== s.room.myColor && !over) actions += button("decline", "Decline draw");
    if (st.status === "playing") actions += button("draw", st.drawOffer && st.drawOffer !== s.room.myColor ? "Accept draw" : "Offer draw", st.drawOffer === s.room.myColor) + button("resign", "Resign");
    if (over) actions += button("rematch", st.rematch && st.rematch !== s.room.myColor ? "Accept rematch" : "Rematch", st.rematch === s.room.myColor);
  }
  if (over && moves.length) actions += button("analyse", "🎓 Coach review", s.analysing);
  if (s.kind === "bot" && !live && ["inaccuracy", "mistake", "blunder"].includes(s.grades[ply]?.grade) && moves[ply - 1].color === s.color) actions += button("retry", "↺ Retry this move");
  if (moves.length) actions += button("pgn", "Copy PGN");
  setActions(actions);
  if (st) renderOffer(st);

  // Coaching is never shown during a live online game.
  const showCoach = (s.kind === "bot" && s.coach) || (over && (s.analysing || s.feedback));
  $("#coach").hidden = !showCoach;
  if (showCoach) {
    const note = !live && s.grades[ply] ? s.grades[ply] : s.feedback;
    const g = note?.grade && GRADES[note.grade];
    $("#coach").innerHTML = `<h3>🎓 AI coach</h3>${g ? `<span class="grade ${note.grade}">${g.icon} ${g.label}</span>` : ""}
      <p>${esc(note?.text || "Make your move and I'll tell you what I think.")}</p>
      ${over && s.evals ? graph(s.evals, ply) : ""}
      ${s.kind === "bot" && !over && s.game.turn() === s.color ? `<p class="muted">${esc(openingTip(s.game.fen()))}</p>` : ""}`;
  }
  $("#eval").hidden = !((s.kind === "bot" && s.coach) || (over && Object.keys(s.grades).length));
  $("#eval").classList.toggle("flip", s.flipped);
  $("#eval i").style.height = `${100 / (1 + Math.exp(-0.004 * Math.max(-2000, Math.min(2000, s.evalCp))))}%`;
  if (st) renderRoom(st);
}

// Only rebuild the buttons when they change, so clicks are never lost.
function setActions(html) {
  const el = $("#actions");
  if (el.dataset.html !== html) { el.dataset.html = html; el.innerHTML = html; }
}

function renderRoom(st) {
  const s = session, invite = $("#invite");
  invite.hidden = false;
  if (!invite.dataset.code) {
    invite.dataset.code = st.code;
    invite.innerHTML = `<h3>Invite friends to play or watch</h3>
      <div class="row"><span class="code">${esc(st.code)}</span>
      <button type="button" class="primary" data-act="copy-link">Copy invite link</button></div>`;
  }
  $("#chat").hidden = false;
  const seats = [st.seats.w?.id, st.seats.b?.id];
  const watching = s.room.members.filter((m) => !seats.includes(m.id));
  $("#watchers").textContent = `Chat · ${watching.length} watching${watching.length ? ": " + watching.map((m) => m.name).join(", ") : ""}`;
  const log = $("#log"), html = st.chat.map((c) => `<p class="${c.color ? "" : "spec"}"><b>${esc(c.name)}</b> ${esc(c.text)}</p>`).join("");
  if (log.dataset.html !== html) { log.dataset.html = html; log.innerHTML = html; log.scrollTop = log.scrollHeight; }
}

// ---------------- Events ----------------
async function copy(text, what) {
  try { await navigator.clipboard.writeText(text); toast(`${what} copied`); }
  catch { prompt(`Copy this ${what.toLowerCase()}:`, text); }
}

const actions = {
  home: () => home(),
  bot: (b) => { setup.bot = b.dataset.id; store("bot", setup.bot); view.querySelectorAll(".bot").forEach((el) => el.classList.toggle("on", el === b)); },
  "start-bot": () => { setup.color = $("#color").value; setup.coach = $("#coachOn").checked; store("coach", setup.coach ? "on" : "off"); startBot(); },
  local: startLocal,
  resume, retry,
  abort: () => session.room.act({ type: "abort" }),
  claim: () => session.room.act({ type: "claim" }),
  decline: () => session.room.act({ type: "decline" }),
  create: () => startOnline(newCode(), true),
  join: () => { const code = cleanCode($("#code").value); if (code.length === 6) startOnline(code, false); else toast("Codes have 6 characters"); },
  open: (b) => startOnline(b.dataset.code, false),
  goto: (b) => { const n = session.game.history().length; session.view = +b.dataset.ply >= n ? null : +b.dataset.ply; render(); },
  back: () => { const n = session.game.history().length; session.view = Math.max(0, (session.view ?? n) - 1); render(); },
  forward: () => { const n = session.game.history().length; const v = (session.view ?? n) + 1; session.view = v >= n ? null : v; render(); },
  flip: () => { session.flipped = !session.flipped; render(); },
  hint, threats, analyse, undo,
  resign: () => {
        if (session.kind === "online") return session.room.act({ type: "resign" });
    botEngine.stop();
    session.resigned = true;
    session.thinking = false;
    render();
  },
  draw: () => session.room.act({ type: "draw" }),
  rematch: () => { session.feedback = null; session.room.act({ type: "rematch" }); },
  "open-chat": () => { clearBubble(); $("#chat")?.scrollIntoView({ block: "center", behavior: "smooth" }); },
  "dismiss-offer": () => { session.dismissed = offer.dataset.key; offer.hidden = true; },
  "invite-join": () => {
    const name = $("#joinName").value.trim();
    if (!name) { $("#joinName").focus(); return toast("Enter your name first"); }
    store("name", name.slice(0, 20));
    startOnline(invited, false);
  },
  sit: (b) => session.room.act({ type: "sit", color: b.dataset.color }),
  react: (b) => session.room.act({ type: "chat", text: b.dataset.text }),
  "copy-link": () => copy(`${location.origin}${location.pathname}?room=${session.room.code}`, "Invite link"),
  pgn: () => copy(session.game.pgn(), "PGN"),
  ranked: (_b, code = "", tab) => { leave(); showRanked(view, { toast, code, tab }); },
  "ranked-accept": (b) => actions.ranked(b, b.dataset.code),
  "ranked-challenge": () => { leave(); showRanked(view, { toast, challenge: true }); },
};

document.addEventListener("click", (e) => {
  const b = e.target.closest("[data-act]");
  if (b && !b.disabled) actions[b.dataset.act]?.(b);
});

// ---------------- Start ----------------
const theme = document.getElementById("theme");
const soundBtn = document.getElementById("soundBtn");
theme.value = document.documentElement.dataset.theme = store("theme") || "ember";
theme.addEventListener("change", () => { document.documentElement.dataset.theme = theme.value; store("theme", theme.value); });
const soundLabel = () => {
  soundBtn.textContent = sound.enabled ? "🔊 Sound" : "🔇 Sound";
  soundBtn.setAttribute("role", "switch");
  soundBtn.setAttribute("aria-checked", String(sound.enabled));
};
soundBtn.addEventListener("click", () => { sound.enabled = !sound.enabled; store("sound", sound.enabled ? "on" : "off"); soundLabel(); });
soundLabel();
installGradients();

const ranked = cleanCode(new URLSearchParams(location.search).get("ranked"));
const wantsFriends = new URLSearchParams(location.search).has("friends"); // read before home() clears the address
const invited = cleanCode(new URLSearchParams(location.search).get("room"));
startNotifier({ canShow: () => !rankedBusy(), onAccept: (code) => actions.ranked(null, code), onRequests: () => actions.ranked(null, "", "friends") });
home();
if (ranked.length === 6) actions.ranked(null, ranked);
else if (wantsFriends) actions.ranked(null, "", "friends");
else if (invited.length === 6) {
  // Ask for a username first, then join.
  $("#code").value = invited;
  if (store("name")) startOnline(invited, false);
  else {
    // Put the way in at the top, where a phone shows it.
    view.insertAdjacentHTML("afterbegin", `<section class="card stack invite-join"><h2>♟ You're invited to a chess game</h2>
      <input id="joinName" maxlength="20" placeholder="Your name" autocomplete="nickname" />
      <button type="button" class="primary" data-act="invite-join">Join game</button></section>`);
  }
}
