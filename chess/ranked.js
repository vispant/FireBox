// Ranked online chess: usernames, a 60-second turn clock and a global leaderboard.
// The "chess" Edge Function is the referee; this file only shows what it says.
import { Board } from "./board.js";
import { sound, playMoveSound, playEndSound } from "./sound.js";
import { startSession, endSession } from "./sessions.js?v=2";
import { SUPABASE_URL, SUPABASE_ANON_KEY } from "../config.js?v=1";

const REASONS = { checkmate: "checkmate", timeout: "time ran out", resigned: "resignation" };
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const START = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

let screen = null; // what ranked mode currently has open; null when closed

// True while a ranked game is being played, so pop-ups stay out of the way.
export const rankedBusy = () => screen?.game?.status === "playing";

export function stopRanked() {
  if (!screen) return;
  const s = screen;
  screen = null;
  s.timers.forEach(clearInterval);
  s.channel?.unsubscribe();
  s.stopList?.();
  s.wakeLock?.release().catch(() => {});
  // Leaving the waiting screen withdraws the game.
  if (isMyWaiting(s)) withdraw(s);
}

// Open challenges and friend invites need the challenger to stay on screen.
const live = (g) => !!(g?.open || g?.invitee);

const isMyWaiting = (s) => s.game?.status === "waiting" && s.game.creator === s.user;

// keepalive lets this reach the server even while the page is closing.
function withdraw(s) {
  s.withdrawn = true;
  fetch(`${SUPABASE_URL}/functions/v1/chess`, {
    method: "POST",
    keepalive: true,
    headers: { apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${s.token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ action: "cancel", id: s.game.id }),
  }).catch(() => {});
}

// An open challenge only stands while its screen is showing. Invite-code games
// survive switching apps, so the link can be sent to a friend.
window.addEventListener("pagehide", () => { if (screen && isMyWaiting(screen)) withdraw(screen); });
document.addEventListener("visibilitychange", () => {
  if (document.hidden && live(screen?.game) && isMyWaiting(screen)) withdraw(screen);
});

// Keeps a list of open challenges current. Returns a function that stops it.
export function watchChallenges(list) {
  let stopped = false, channel = null, timer = null;
  (async () => {
    const supabase = await client();
    const { data: auth } = await supabase.auth.getSession();
    const me = auth.session?.user?.id;
    let shown = "";
    const load = async () => {
      if (stopped || document.hidden) return;
      const { data, error } = await supabase.rpc("chess_open_challenges");
      if (stopped) return;
      const html = error ? `<li class="muted">Challenges are unavailable right now.</li>`
        : data.filter((c) => c.creator !== me).map((c) => `<li><span><strong>${esc(c.username)}</strong> <span class="muted">· ${c.points} points · you play ${c.creator_color === "w" ? "Black" : "White"}</span></span>
            <button type="button" class="primary" data-act="ranked-accept" data-code="${esc(c.code)}">Accept</button></li>`).join("")
          || `<li class="muted">No open challenges right now. Post one!</li>`;
      if (html !== shown) list.innerHTML = shown = html; // don't replace a button being tapped
    };
    if (stopped) return;
    channel = supabase.channel(`challenges-${crypto.randomUUID()}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "chess_games" }, load).subscribe();
    timer = setInterval(load, 3000);
    load();
  })().catch(() => { list.innerHTML = `<li class="muted">Challenges are unavailable right now.</li>`; });
  return () => { stopped = true; clearInterval(timer); channel?.unsubscribe(); };
}

const client = async () => (await import("../auth.js?v=1")).supabase;

async function call(action, body = {}) {
  const supabase = await client();
  const { data, error } = await supabase.functions.invoke("chess", { body: { action, ...body } });
  if (!error) return data;
  const detail = await error.context?.json?.().catch(() => null);
  throw new Error(detail?.error || "Couldn't reach the server. Check your connection.");
}

// Moves the pill to the chosen tab and shows its panel.
function showTab(s, name) {
  if (!name) return;
  const tabs = s.view.querySelector(".fb-tabs");
  const visible = [...tabs.querySelectorAll("[data-tab]:not([hidden])")];
  tabs.style.setProperty("--n", visible.length);
  tabs.style.setProperty("--i", visible.findIndex((b) => b.dataset.tab === name));
  visible.forEach((b) => b.setAttribute("aria-selected", String(b.dataset.tab === name)));
  s.view.querySelectorAll("[data-panel]").forEach((p) => (p.hidden = p.dataset.panel !== name));
}

// ---------------- Lobby: sign-in, username, leaderboard ----------------
export async function showRanked(view, { toast, code = "", challenge = false, tab = "play" }) {
  stopRanked();
  document.body.classList.remove("in-game");
  const s = (screen = { view, toast, timers: [], user: null, me: null, game: null, offset: 0 });
  const skeleton = window.fireBoxUI.skeleton;
  view.innerHTML = `<div class="ranked stack"><h1>🏆 Ranked chess</h1>
    <div class="fb-tabs" role="tablist" style="--n:2;--i:0"><i></i>
      <button type="button" role="tab" data-tab="play" aria-selected="true">Play</button>
      <button type="button" role="tab" data-tab="friends" aria-selected="false" hidden>Friends</button>
      <button type="button" role="tab" data-tab="rank" aria-selected="false">Ranking</button></div>
    <div class="stack" data-panel="play"><div class="card" id="rk">${skeleton(2, "div")}</div>
    <section class="card lobby"><h2>⚔️ Open challenges</h2><ul id="challenges">${skeleton(2)}</ul></section></div>
    <div class="stack" data-panel="friends" hidden><section class="card lobby" id="friends" hidden><h2>👥 Friends</h2>
      <form class="row"><input maxlength="16" placeholder="Friend's username" list="names" autocapitalize="none" autocomplete="off" /><datalist id="names"></datalist><button>Add friend</button></form>
      <ul>${skeleton(2)}</ul></section></div>
    <div class="stack" data-panel="rank" hidden><section class="card"><h2>Global ranking</h2><p class="muted">Win +3 · Draw +1 · Loss 0 · Not moving in 60 seconds −1</p><ol id="board-list" class="leaders">${skeleton(3)}</ol></section></div></div>`;
  view.querySelector(".fb-tabs").addEventListener("click", (e) => showTab(s, e.target.closest("[data-tab]")?.dataset.tab));
  window.scrollTo(0, 0);
  const panel = view.querySelector("#rk");
  try {
    const supabase = await client();
    const { data } = await supabase.auth.getSession();
    if (screen !== s) return;
    s.user = data.session?.user?.id ?? null;
    leaderboard(s);
    s.token = data.session?.access_token;
    s.stopList = watchChallenges(view.querySelector("#challenges"));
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
    view.querySelector("#friends").hidden = false;
    view.querySelector('[data-tab="friends"]').hidden = false;
    showTab(s, tab);
    friends(s);
    if (challenge && !mine.active) {
      const { game } = await call("create", { open: true });
      if (screen === s) openGame(s, game.code);
      return;
    }
    panel.innerHTML = `<p class="who-am-i"><strong>${esc(s.me.username)}</strong> · ${s.me.points} points · ${s.me.wins} won, ${s.me.draws} drawn, ${s.me.losses} lost</p>
      ${mine.active ? `<button type="button" class="primary" id="rejoin">Return to your game now</button>` : `<button type="button" class="primary" id="challenge">⚔️ Challenge anyone</button>
      <button type="button" id="make">🔗 Play by link</button>
      <form class="row" id="joinForm"><input id="rcode" maxlength="6" placeholder="Friend's ranked code" autocapitalize="characters" /><button>Join / watch</button></form>`}
      <p class="muted">Each turn has 60 seconds. Only the first 3 games a day against the same player count.</p>`;
    panel.querySelector("#rejoin")?.addEventListener("click", () => openGame(s, mine.active.code));
    const create = (open) => async (e) => {
      const done = window.fireBoxUI.busy(e.currentTarget);
      try { const { game } = await call("create", { open }); if (screen === s) openGame(s, game.code); }
      catch (err) { done(); toast(err.message); }
    };
    panel.querySelector("#make")?.addEventListener("click", create(false));
    panel.querySelector("#challenge")?.addEventListener("click", create(true));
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

// ---------------- Friends ----------------
async function friends(s) {
  const section = s.view.querySelector("#friends"), list = section.querySelector("ul");
  const input = section.querySelector("input"), options = section.querySelector("datalist");
  const supabase = await client();
  let shown = "", people = [];
  const load = async () => {
    if (screen !== s || !list.isConnected || document.hidden) return;
    const { data, error } = await supabase.rpc("chess_friend_list");
    if (screen !== s) return;
    people = data || [];
    const button = (act, id, label, primary) => `<button type="button" ${primary ? 'class="primary"' : ""} ${act === "remove" ? 'data-hold="Remove this friend?"' : ""} data-fr="${act}" data-id="${id}">${label}</button>`;
    const html = error ? `<li class="muted">Friends are unavailable right now.</li>` : people.map((f) => {
      const name = `<strong>${esc(f.username)}</strong>`;
      if (!f.accepted && f.incoming) return `<li><span>${name} wants to be friends</span><span class="row">${button("yes", f.user_id, "Accept", true)}${button("no", f.user_id, "Decline")}</span></li>`;
      if (!f.accepted) return `<li><span>${name} <span class="muted">· request sent</span></span>${button("no", f.user_id, "Cancel")}</li>`;
      return `<li><span>${f.online ? "🟢" : "⚪"} ${name} <span class="muted">· ${f.online ? "online" : "offline"} · ${f.points} points</span></span>
        <span class="row">${f.online ? button("invite", f.user_id, "Invite", true) : ""}${button("remove", f.user_id, "Hold to remove")}</span></li>`;
    }).join("") || `<li class="muted">No friends yet. Add one by username.</li>`;
    if (html !== shown) list.innerHTML = shown = html;
    const waiting = people.filter((f) => !f.accepted && f.incoming).length;
    s.view.querySelector('[data-tab="friends"]').innerHTML = `Friends${waiting ? `<span class="fb-badge">${waiting}</span>` : ""}`;
  };
  list.addEventListener("click", async (e) => {
    const b = e.target.closest("[data-fr]");
    if (!b) return;
    const { fr, id } = b.dataset;
    const done = window.fireBoxUI.busy(b);
    try {
      if (fr === "invite") {
        const { game } = await call("create", { invite: id });
        if (screen === s) openGame(s, game.code);
        return;
      }
      const { error } = await supabase.rpc("chess_friend_respond", { p_user: id, p_accept: fr === "yes" });
      if (error) throw new Error("That didn't work. Try again.");
    } catch (err) { s.toast(err.message); done(); }
    shown = "";
    load();
  });
  section.querySelector("form").addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!input.value.trim()) return;
    const { data, error } = await supabase.rpc("chess_friend_request", { p_username: input.value });
    s.toast(error ? "That didn't work. Try again." : data);
    if (/sent|friends/.test(data || "")) input.value = "";
    load();
  });
  // Suggest usernames as you type.
  input.addEventListener("input", async () => {
    const typed = input.value.trim().replace(/[%_\\]/g, "\\$&");
    if (typed.length < 2) return;
    const { data } = await supabase.from("chess_players").select("username").ilike("username", `${typed}%`).neq("user_id", s.user).limit(8);
    options.innerHTML = (data || []).map((p) => `<option value="${esc(p.username)}"></option>`).join("");
  });
  s.timers.push(setInterval(load, 5000));
  load();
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
  s.stopList?.();
  s.actionsHtml = "";
  document.body.classList.add("in-game");
  s.view.innerHTML = `<div class="game"><div class="boardcol"><div class="turnbar" id="rturn" aria-live="polite"></div><div class="player" id="rtop"></div><div class="boardwrap"><div id="rboard"></div></div><div class="player" id="rbottom"></div></div>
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
  const ping = async () => {
    if (!isMyWaiting(s) || s.withdrawn || document.hidden) return;
    s.token = (await supabase.auth.getSession()).data.session?.access_token;
    call("ping", { id: s.game.id }).catch(() => {});
  };
  // Stop the phone screen from locking, which would withdraw the challenge.
  if (isMyWaiting(s)) navigator.wakeLock?.request("screen").then((lock) => (screen === s ? (s.wakeLock = lock) : lock.release())).catch(() => {});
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
  if (before?.status === "waiting" && game.status === "playing") {
    playEndSound(true); // tells the waiting player the clock has started
    sound.enabled && navigator.vibrate?.([200, 100, 200]);
    s.wakeLock?.release().catch(() => {});
  }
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
  if (name === "again") return showRanked(s.view, { toast: s.toast, challenge: true });
  if (name === "copy") {
    const link = `${location.origin}${location.pathname}?ranked=${s.game.code}`;
    return navigator.clipboard?.writeText(link).then(() => s.toast("Invite link copied"), () => s.toast(link));
  }
  if (name === "retry") { s.joinError = ""; return join(s); }
  if (name === "resign") {
    try { const r = await call("resign", { id: s.game.id }); if (screen === s) update(s, r.game, r.now); }
    catch (err) { s.toast(err.message); }
  }
}

const secondsLeft = (s) => Math.max(0, Math.ceil((Date.parse(s.game.turn_deadline) - (Date.now() + s.offset)) / 1000));

// Whose turn it is, and how long is left, above the board.
function turnBanner(s) {
  const bar = s.view.querySelector("#rturn");
  if (!bar) return;
  const g = s.game, me = myColor(s), turn = turnOf(g), left = g.status === "playing" ? secondsLeft(s) : 0;
  const mover = (turn === "w" ? g.white_name : g.black_name) || "Opponent";
  const text = g.status !== "playing" ? s.view.querySelector("#rstatus").textContent
    : `${me === turn ? "🟢 Your turn" : `⏳ ${mover}'s turn`} · ${left}s`;
  if (bar.textContent !== text) bar.textContent = text;
  bar.classList.toggle("mine", g.status === "playing" && me === turn);
  bar.classList.toggle("low", g.status === "playing" && left <= 10);
}

function tick(s) {
  if (!s.game) return;
  turnBanner(s);
  if (s.game.status !== "playing") return;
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
    g.status === "waiting" ? (g.creator !== s.user ? s.joinError || "Joining…" : g.open ? "Challenge posted. Waiting for someone to accept…" : g.invitee ? "Invite sent. Waiting for your friend…" : `Waiting for your friend. Code: ${g.code}`)
    : g.status === "playing" ? (me ? (me === turn ? "Your turn: move within 60 seconds" : "Opponent's turn") : "You're watching")
    : g.status === "cancelled" ? (g.reason === "declined" ? "Your friend declined the invite." : live(g) && g.creator === s.user ? "Your invite or challenge was withdrawn because you left the screen." : "This game was closed.") : "Game over";
  const button = (id, label) => `<button type="button" data-rk="${id}" ${id === "resign" ? 'data-hold="Resign this game?"' : ""}>${label}</button>`;
  const actionsHtml = [
    g.status === "waiting" && g.creator === s.user ? (live(g) ? `<span class="muted">Keep this screen open. Leaving it or switching apps withdraws it.</span>`
      : button("copy", "🔗 Copy invite link") + `<span class="muted">Keep this screen open. Leaving it withdraws the game.</span>`) : "",
    g.status === "cancelled" && g.open && g.creator === s.user ? button("again", "⚔️ Post again") : "",
    s.joinError && g.status === "waiting" ? button("retry", "Try again") : "",
    g.status === "playing" && me ? button("resign", "🏳 Hold to resign") : "",
    button("back", g.status === "waiting" && g.creator === s.user ? "Cancel" : "Ranked home"),
  ].join("");
  // Only redraw on change, so a button being held is not swapped out.
  if (s.actionsHtml !== actionsHtml || !$("#ractions").children.length) $("#ractions").innerHTML = s.actionsHtml = actionsHtml;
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
