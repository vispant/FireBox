// Online Ludo for friends. The player who creates the room runs the game and
// rolls the dice; everyone else sends what they want to do. No server referee,
// so there are no points or rankings.
const client = async () => (await import("../auth.js?v=1")).supabase;
export const newCode = () => Array.from(crypto.getRandomValues(new Uint8Array(6)), (n) => "ABCDEFGHJKMNPQRSTUVWXYZ23456789"[n % 31]).join("");

export function myId() {
  let id = sessionStorage.getItem("fireBox.ludo.id");
  if (!id) sessionStorage.setItem("fireBox.ludo.id", (id = crypto.randomUUID()));
  return id;
}

// handlers: state(s), action(from, action) [host only], people(ids), lost()
export async function openRoom(code, host, handlers) {
  const supabase = await client();
  const id = myId();
  const channel = supabase.channel(`firebox-ludo-${code}`, { config: { presence: { key: id }, broadcast: { self: false } } });
  const send = (payload) => channel.send({ type: "broadcast", event: "m", payload });
  let state = null, closed = false;
  const seen = new Set(), pending = new Map();
  channel.on("broadcast", { event: "m" }, ({ payload }) => {
    if (host && payload.t === "action" && !seen.has(payload.nonce)) {
      seen.add(payload.nonce);
      handlers.action(payload.from, payload.action);
    } else if (!host && payload.t === "state" && (!state || payload.state.version >= state.version)) {
      state = payload.state;
      for (const n of pending.keys()) if (state.handled?.includes(n)) pending.delete(n);
      handlers.state(state);
    }
  });
  channel.on("presence", { event: "sync" }, () => {
    handlers.people(Object.keys(channel.presenceState()));
    if (host && state) send({ t: "state", state });
  });
  await new Promise((resolve, reject) => channel.subscribe((status) => {
    if (status === "SUBSCRIBED") resolve();
    else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") reject(new Error("unreachable"));
  }));
  await channel.track({ at: Date.now(), host });
  // Messages can be lost, so repeat an action until the host confirms it.
  const retry = setInterval(() => {
    for (const [nonce, p] of pending) {
      if (++p.tries > 4) pending.delete(nonce);
      else send(p.message);
    }
    if (host && state) send({ t: "state", state });
  }, 2000);
  const finding = !host && setTimeout(() => !state && !closed && handlers.lost(), 8000);
  return {
    publish(next) { state = next; send({ t: "state", state }); },
    act(action) {
      const nonce = crypto.randomUUID();
      const message = { t: "action", from: id, action, nonce };
      pending.set(nonce, { message, tries: 0 });
      send(message);
    },
    close() { closed = true; clearInterval(retry); clearTimeout(finding); supabase.removeChannel(channel); },
  };
}
