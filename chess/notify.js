// Tells a signed-in player about game invites and friend requests, and marks
// them online. Used by the chess pages and the FireBox home menus.
const client = async () => (await import("../auth.js?v=1")).supabase;
const EVERY_MS = 5000;

// active: are we somewhere an invite can be answered? canShow: is now a good time?
export function startNotifier({ active = () => true, canShow = () => true, onAccept, onRequests }) {
  const box = document.createElement("div");
  box.setAttribute("role", "alert");
  box.style.cssText = "position:fixed;left:12px;right:12px;bottom:calc(12px + env(safe-area-inset-bottom));z-index:1000;max-width:440px;margin:0 auto;padding:14px;border-radius:16px;border:2px solid #ff8a3d;background:#fffdf8;color:#2b2233;font:15px/1.4 system-ui,sans-serif;box-shadow:0 12px 34px #0006;text-align:center";
  box.hidden = true;
  document.body.append(box);
  const dismissed = new Set();
  let busy = false, shown = "";

  const show = (key, text, yes, no) => {
    if (shown === key && !box.hidden) return;
    shown = key;
    box.innerHTML = `<p style="margin:0 0 10px;font-weight:700"></p>
      <div style="display:flex;gap:10px;justify-content:center"></div>`;
    box.querySelector("p").textContent = text;
    for (const [label, run, main] of [[...yes, true], [...no, false]]) {
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = label;
      b.style.cssText = `flex:1;min-height:44px;border-radius:12px;font:700 15px system-ui,sans-serif;cursor:pointer;color:#2b1300;border:1px solid #dcc7a2;background:${main ? "linear-gradient(135deg,#ff8a3d,#ffc247)" : "#fff"}`;
      b.onclick = () => { box.hidden = true; dismissed.add(key); run(); };
      box.querySelector("div").append(b);
    }
    box.hidden = false;
    if (key.startsWith("invite")) navigator.vibrate?.([150, 80, 150]);
  };

  async function beat() {
    if (busy || document.hidden || !active()) { if (!active()) box.hidden = true; return; }
    busy = true;
    try {
      const supabase = await client();
      const { data: auth } = await supabase.auth.getSession();
      const { data } = auth.session ? await supabase.rpc("chess_heartbeat") : { data: null };
      const invite = data?.invite, key = invite && `invite-${invite.id}`;
      if (!canShow()) box.hidden = true;
      else if (invite && !dismissed.has(key)) {
        show(key, `⚔️ ${invite.from} invites you to a ranked game (60 seconds a move)`,
          ["Accept", () => onAccept(invite.code)],
          ["Decline", () => supabase.functions.invoke("chess", { body: { action: "decline", id: invite.id } })]);
      } else if (data?.requests && onRequests && !dismissed.has(`requests-${data.requests}`)) {
        show(`requests-${data.requests}`, `👥 You have ${data.requests} friend request${data.requests > 1 ? "s" : ""}`, ["View", onRequests], ["Later", () => {}]);
      } else box.hidden = true;
    } catch {
      // Offline or signed out: try again on the next beat.
    } finally {
      busy = false;
    }
  }
  setInterval(beat, EVERY_MS);
  document.addEventListener("visibilitychange", beat);
  beat();
}
