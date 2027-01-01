// Ranked online chess: usernames, a 60-second turn clock and a global leaderboard.
// The "chess" Edge Function is the referee; this file only shows what it says.
import { Board } from "./board.js";
import { sound, playMoveSound, playEndSound } from "./sound.js";
import { startSession, endSession } from "./sessions.js";

const REASONS = { checkmate: "checkmate", timeout: "time ran out", resigned: "resignation" };
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const START = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

let screen = null; // what ranked mode currently has open; null when closed

export function stopRanked() {
  if (!screen) return;
  const s = screen;
  screen = null;
  s.timers.forEach(clearInterval);
  s.channel?.unsubscribe();
  // Leaving the waiting screen withdraws the game.
  if (s.game?.status === "waiting" && s.game.creator === s.user) call("cancel", { id: s.game.id }).catch(() => {});
}

const client = async () => (await import("../auth.js?v=1")).supabase;

async function call(action, body = {}) {
  const supabase = await client();
  const { data, error } = await supabase.functions.invoke("chess", { body: { action, ...body } });
  if (!error) return data;
  const detail = await error.context?.json?.().catch(() => null);
  throw new Error(detail?.error || "Couldn't reach the server. Check your connection.");
}

// ---------------- Lobby: sign-in, username, leaderboard ----------------
export async function showRanked(view, { toast, code = "" }) {
  stopRanked();
  const s = (screen = { view, toast, timers: [], user: null, me: null, game: null, offset: 0 });
  view.innerHTML = `<div class="ranked stack"><h1>🏆 Ranked chess</h1><div class="card" id="rk">Loading…</div>
    <section class="card"><h2>Global ranking</h2><p class="muted">Win +3 · Draw +1 · Loss 0 · Not moving in 60 seconds −1</p><ol id="board-list" class="leaders"><li class="muted">Loading…</li></ol></section></div>`;
  window.scrollTo(0, 0);
  const panel = view.querySelector("#rk");
  try {
    const supabase = await client();
    const { data } = await supabase.auth.getSession();
    if (screen !== s) return;
    s.user = data.session?.user?.id ?? null;
    leaderboard(s);
    if (code) history.replaceState(null, "", `?ranked=${code}`);
    if (!s.user) {
      panel.innerHTML = `<p>Sign in to play ranked games and collect points.</p><a class="button primary" href="../" target="_top">Sign in on the FireBox home page</a>
        <p class="muted">${code ? "Then open your invite link again." : "Guests can still play the AI and casual online games."}</p>`;
      return;
    }
    const mine = await call("me");
    if (screen !== s) return;
    s.me = mine.player;
    if (!s.me) return usernameForm(s, panel, code, data.session.user.user_metadata?.name || "");
    if (code) return openGame(s, code);
    panel.innerHTML = `<p class="who-am-i"><strong>${esc(s.me.username)}</strong> · ${s.me.points} points · ${s.me.wins} won, ${s.me.draws} drawn, ${s.me.losses} lost</p>
      ${mine.active ? `<button type="button" class="primary" id="rejoin">Return to your game now</button>` : `<button type="button" class="primary" id="make">Create ranked game</button>
      <form class="row" id="joinForm"><input id="rcode" maxlength="6" placeholder="Friend's ranked code" autocapitalize="characters" /><button>Join / watch</button></form>`}
      <p class="muted">Each turn has 60 seconds. Only the first 3 games a day against the same player count.</p>`;
    panel.querySelector("#rejoin")?.addEventListener("click", () => openGame(s, mine.active.code));
    panel.querySelector("#make")?.addEventListener("click", async (e) => {
      e.target.disabled = true;
      try { const { game } = await call("create"); if (screen === s) openGame(s, game.code); }
      catch (err) { e.target.disabled = false; toast(err.message); }
    });
    panel.querySelector("#joinForm")?.addEventListener("submit", (e) => {
      e.preventDefault();
      const value = panel.querySelector("#rcode").value.trim().toUpperCase();
      if (value.length === 6) openGame(s, value); else toast("A code has 6 characters");
    });
  } catch (err) {
    if (screen === s) panel.innerHTML = `<p class="error">${esc(err.message)}</p>`;
  }
}

function usernameForm(s, panel, code, suggestion) {
  panel.innerHTML = `<form class="stack" id="nameForm"><p>Choose your chess username. Others see it on the ranking, and it can't be changed later.</p>
    <input id="uname" maxlength="16" value="${esc(suggestion.replace(/[^A-Za-z0-9_]/g, "").slice(0, 16))}" placeholder="3 to 16 letters or numbers" />
    <button class="primary">Save username</button></form>`;
  panel.querySelector("form").addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      await call("set_username", { username: panel.querySelector("#uname").value });
      if (screen === s) showRanked(s.view, { toast: s.toast, code });
    } catch (err) { s.toast(err.message); }
  });
}

async function leaderboard(s) {
  const supabase = await client();
  const { data, error } = await supabase.from("chess_players").select("user_id,username,points,wins,draws,losses")
    .or("wins.gt.0,draws.gt.0,losses.gt.0").order("points", { ascending: false }).order("wins", { ascending: false }).limit(50);
  const list = s.view.querySelector("#board-list");
  if (screen !== s || !list) return;
  list.innerHTML = error ? `<li class="muted">The ranking is unavailable right now.</li>`
    : data.map((p, i) => `<li class="${p.user_id === s.user ? "me" : ""}"><b>${i + 1}</b><span>${esc(p.username)}</span><small>${p.wins}W ${p.draws}D ${p.losses}L</small><strong>${p.points}</strong></li>`).join("")
      || `<li class="muted">No ranked games yet. Be the first!</li>`;
}

// ---------------- Game ----------------
async function openGame(s, code) {
  const supabase = await client();
  const { data: game } = await supabase.from("chess_games").select().eq("code", code).maybeSingle();
  if (screen !== s) return;
  if (!game || game.status === "cancelled") {
    await showRanked(s.view, { toast: s.toast });
    history.replaceState(null, "", location.pathname);
    return s.toast("That game isn't open. Ask your friend for a new code.");
  }
  history.replaceState(null, "", `?ranked=${code}`);
  s.view.innerHTML = `<div class="game"><div class="boardcol"><div class="player" id="rtop"></div><div class="boardwrap"><div id="rboard"></div></div><div class="player" id="rbottom"></div></div>
    <aside class="side"><div class="panel result" id="rresult" hidden></div><div class="panel stack"><div class="status" id="rstatus" aria-live="polite"></div><div class="row" id="ractions"></div></div></aside></div>`;
  window.scrollTo(0, 0);
  s.board = new Board(s.view.querySelector("#rboard"), (from, to, promotion) => move(s, from, to, promotion));
  s.view.querySelector("#ractions").addEventListener("click", (e) => act(s, e.target.closest("[data-rk]")?.dataset.rk));
  update(s, game);
  if (game.status === "waiting" && game.creator !== s.user && game.white !== s.user && game.black !== s.user) join(s);

  s.channel = supabase.channel(`ranked-${game.id}`)
    .on("postgres_changes", { event: "UPDATE", schema: "public", table: "chess_games", filter: `id=eq.${game.id}` }, (e) => screen === s && update(s, e.new))
    .subscribe();
  // Polling backs up the live channel; the ping shows the creator is still waiting.
  const refresh = async () => {
    if (s.game.status === "over") return;
    const { data } = await supabase.from("chess_games").select().eq("id", s.game.id).maybeSingle();
    if (screen === s && data) update(s, data);
  };
  const ping = () => {
    if (s.game.status === "waiting" && s.game.creator === s.user && !document.hidden) call("ping", { id: s.game.id }).catch(() => {});
  };
  ping();
  s.timers.push(setInterval(refresh, 3000), setInterval(ping, 5000), setInterval(() => tick(s), 250));
}

async function join(s) {
  try { const r = await call("join", { id: s.game.id }); if (screen === s) update(s, r.game, r.now); }
  catch (err) { if (screen === s) { s.joinError = err.message; render(s); } }
}

const myColor = (s) => (s.game.white === s.user ? "w" : s.game.black === s.user ? "b" : null);
const turnOf = (g) => g.fen.split(" ")[1];

function update(s, game, serverNow) {
  if (serverNow) s.offset = serverNow - Date.now();
  if (s.game && game.version < s.game.version) return; // an older copy arriving late
  const before = s.game;
  s.game = game;
  if (before && game.moves.length > before.moves.length) playMoveSound(game.last_move.san);
  if (before?.status === "waiting" && game.status === "playing") sound.enabled && navigator.vibrate?.(150);
  if (game.status === "playing" && !s.logged) { s.logged = true; startSession("ranked"); }
  if (game.status === "over" && before?.status === "playing") {
    endSession();
    const me = myColor(s);
    playEndSound(!!me && game.winner === me);
  }
  render(s, !!before && game.moves.length > before.moves.length);
}

async function move(s, from, to, promotion) {
  if (!from || s.sending) return;
  s.sending = true;
  render(s);
  try { const r = await call("move", { id: s.game.id, from, to, promotion }); if (screen === s) { s.sending = false; update(s, r.game, r.now); } }
  catch (err) { if (screen === s) s.toast(err.message); }
  if (screen === s) { s.sending = false; render(s); }
}

async function act(s, name) {
  if (name === "back") return showRanked(s.view, { toast: s.toast }).then(() => history.replaceState(null, "", location.pathname));
  if (name === "copy") {
    const link = `${location.origin}${location.pathname}?ranked=${s.game.code}`;
    return navigator.clipboard?.writeText(link).then(() => s.toast("Invite link copied"), () => s.toast(link));
  }
  if (name === "retry") { s.joinError = ""; return join(s); }
  if (name === "resign" && confirm("Resign this game?")) {
    try { const r = await call("resign", { id: s.game.id }); if (screen === s) update(s, r.game, r.now); }
    catch (err) { s.toast(err.message); }
  }
}

const secondsLeft = (s) => Math.max(0, Math.ceil((Date.parse(s.game.turn_deadline) - (Date.now() + s.offset)) / 1000));

function tick(s) {
  if (s.game?.status !== "playing") return;
  const left = secondsLeft(s), clock = s.view.querySelector("#rclock");
  if (clock) { clock.textContent = left >= 60 ? "1:00" : `0:${String(left).padStart(2, "0")}`; clock.classList.toggle("low", left <= 10); }
  if (left === 0 && !s.claiming && s.user) {
    s.claiming = true; // one request per second at most
    setTimeout(async () => {
      try { if (myColor(s)) { const r = await call("claim_timeout", { id: s.game.id }); if (screen === s) update(s, r.game, r.now); } } catch {}
      s.claiming = false;
    }, 1000);
  }
}

function render(s, animate = false) {
  const g = s.game, me = myColor(s), turn = turnOf(g), flipped = me === "b";
  const $ = (id) => s.view.querySelector(id);
  s.board.set({
    fen: g.fen || START, flipped, animate, lastMove: g.last_move,
    movable: g.status === "playing" && me === turn && !s.sending ? me : null,
  });
  const name = (c) => (c === "w" ? g.white_name : g.black_name) || "Waiting…";
  const bar = (c) => `<span class="who">${c === "w" ? "⚪" : "⚫"} ${esc(name(c))}${c === me ? " (you)" : ""}</span><span class="caps"></span>
    ${g.status === "playing" && turn === c ? `<span class="clock run" id="rclock">1:00</span>` : ""}`;
  $("#rtop").innerHTML = bar(flipped ? "w" : "b");
  $("#rbottom").innerHTML = bar(flipped ? "b" : "w");
  $("#rstatus").textContent =
    g.status === "waiting" ? (g.creator === s.user ? `Waiting for your friend. Code: ${g.code}` : s.joinError || "Joining…")
    : g.status === "playing" ? (me ? (me === turn ? "Your turn: move within 60 seconds" : "Opponent's turn") : "You're watching")
    : g.status === "cancelled" ? "This game was closed." : "Game over";
  const button = (id, label) => `<button type="button" data-rk="${id}">${label}</button>`;
  $("#ractions").innerHTML = [
    g.status === "waiting" && g.creator === s.user ? button("copy", "🔗 Copy invite link") + `<span class="muted">Keep this screen open. Leaving it withdraws the game.</span>` : "",
    s.joinError && g.status === "waiting" ? button("retry", "Try again") : "",
    g.status === "playing" && me ? button("resign", "🏳 Resign") : "",
    button("back", g.status === "waiting" && g.creator === s.user ? "Cancel game" : "Ranked home"),
  ].join("");
  const result = $("#rresult");
  result.hidden = g.status !== "over";
  if (g.status === "over") {
    const points = me === "w" ? g.points_w : g.points_b;
    const title = !g.winner ? "Draw" : me ? (g.winner === me ? "You win!" : "You lose") : `${name(g.winner)} wins`;
    result.innerHTML = `<h2>${esc(title)}</h2><p>By ${esc(REASONS[g.reason] || g.reason)}.</p>
      ${me ? `<p><strong>${g.counted ? `${points > 0 ? "+" : ""}${points} points` : "No points: you've already played 3 counted games today."}</strong></p>` : ""}`;
  }
  tick(s);
}
