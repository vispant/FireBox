// Records each chess game in the same game_sessions table the other FireBox
// games use: who played (account or guest), which mode, and for how long.
import { SUPABASE_URL, SUPABASE_ANON_KEY } from "../config.js?v=1";

const GUEST_ID_KEY = "fireBox.guestId.v1"; // shared with main.js
let current = null;

function guestId() {
  let id = localStorage.getItem(GUEST_ID_KEY);
  if (!id) localStorage.setItem(GUEST_ID_KEY, (id = crypto.randomUUID()));
  return id;
}

// mode: "ai" | "online" | "local". Logging must never get in the way of play.
export function startSession(mode, game = "firebox-chess") {
  endSession();
  const entry = (current = { startedAt: Date.now(), id: null });
  entry.ready = (async () => {
    const { supabase } = await import("../auth.js?v=1");
    const { data: auth } = await supabase.auth.getSession();
    const { data, error } = await supabase
      .from("game_sessions")
      .insert({
        user_id: auth?.session?.user?.id ?? null,
        guest_id: guestId(),
        game_id: `${game}-${mode}`,
        started_at: new Date(entry.startedAt).toISOString(),
      })
      .select("id")
      .single();
    if (error) throw error;
    entry.id = data.id;
  })().catch((err) => console.warn("Could not record game session start.", err));
}

export function endSession() {
  const entry = current;
  if (!entry) return;
  current = null;
  const body = JSON.stringify({
    ended_at: new Date().toISOString(),
    duration_seconds: Math.round((Date.now() - entry.startedAt) / 1000),
  });
  // keepalive lets the request finish even if the page is closing.
  const save = () => entry.id && fetch(`${SUPABASE_URL}/rest/v1/game_sessions?id=eq.${entry.id}`, {
    method: "PATCH",
    headers: {
      apikey: SUPABASE_ANON_KEY,
      Authorization: `Bearer ${SUPABASE_ANON_KEY}`,
      "Content-Type": "application/json",
      Prefer: "return=minimal",
    },
    body,
    keepalive: true,
  }).catch(() => {});
  if (entry.id) save();
  else entry.ready.then(save);
}

window.addEventListener("pagehide", endSession);
