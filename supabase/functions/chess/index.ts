// Referee for ranked FireBox Chess: checks moves and the 60-second turn clock.
import { createClient } from "npm:@supabase/supabase-js@2";
import { Chess } from "npm:chess.js@1.4.0";

const TURN_MS = 60_000;
const WAITING_MS = 20_000; // the creator must have been on the waiting screen this recently
const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info" };

class Refused extends Error {}
const refuse = (message: string): never => { throw new Refused(message); };
const must = <T>({ data, error }: { data: T; error: unknown }): T => { if (error) throw error; return data; };
const other = (c: string) => (c === "w" ? "b" : "w");
const newCode = () => Array.from(crypto.getRandomValues(new Uint8Array(6)), (n) => "ABCDEFGHJKMNPQRSTUVWXYZ23456789"[n % 31]).join("");

const game = async (id: string) => must(await db.from("chess_games").select().eq("id", id).maybeSingle()) ?? refuse("That game no longer exists.");
const player = async (id: string) => must(await db.from("chess_players").select().eq("user_id", id).maybeSingle());
const activeGame = async (id: string) =>
  must(await db.from("chess_games").select().eq("status", "playing").or(`white.eq.${id},black.eq.${id}`).limit(1))[0] ?? null;

// Saves only if nobody changed the game since we read it.
const change = async (g: any, values: object) =>
  must(await db.from("chess_games").update({ ...values, version: g.version + 1 }).eq("id", g.id).eq("version", g.version).eq("status", g.status).select())[0] ??
    refuse("The game changed just now. Try again.");

const finish = async (g: any, winner: string | null, reason: string, fen = g.fen, moves = g.moves, last = g.last_move) => {
  must(await db.rpc("chess_finish", { p_id: g.id, p_version: g.version, p_winner: winner, p_reason: reason, p_fen: fen, p_moves: moves, p_last: last }));
  return game(g.id);
};

const colorOf = (g: any, id: string) => (g.white === id ? "w" : g.black === id ? "b" : null);
const expired = (g: any) => g.status === "playing" && Date.now() > Date.parse(g.turn_deadline);
const timeOut = (g: any) => finish(g, other(g.fen.split(" ")[1]), "timeout");

async function handle(user: string, body: any) {
  const me = await player(user);
  if (body.action === "me") {
    let active = await activeGame(user);
    if (active && expired(active)) { await timeOut(active); active = null; }
    return { player: active ? me : await player(user), active };
  }
  if (body.action === "set_username") {
    const username = String(body.username ?? "").trim();
    if (me) refuse("You already have a username.");
    if (!/^[A-Za-z0-9_]{3,16}$/.test(username)) refuse("Use 3 to 16 letters, numbers or underscores.");
    const { data, error } = await db.from("chess_players").insert({ user_id: user, username }).select().single();
    if (error?.code === "23505") refuse("That username is taken.");
    return { player: must({ data, error }) };
  }
  if (!me) refuse("Choose a username first.");

  if (body.action === "create") {
    if (await activeGame(user)) refuse("Finish your current ranked game first.");
    must(await db.from("chess_games").update({ status: "cancelled" }).eq("creator", user).eq("status", "waiting"));
    const invitee = body.invite ? String(body.invite) : null;
    if (invitee) {
      if (!/^[0-9a-f-]{36}$/i.test(invitee)) refuse("You can only invite friends.");
      const friends = must(await db.from("chess_friends").select("accepted").eq("accepted", true)
        .or(`and(requester.eq.${user},addressee.eq.${invitee}),and(requester.eq.${invitee},addressee.eq.${user})`));
      if (!friends.length) refuse("You can only invite friends.");
      if (await activeGame(invitee)) refuse("Your friend is in a game right now.");
    }
    const white = crypto.getRandomValues(new Uint8Array(1))[0] % 2 === 0;
    return { game: must(await db.from("chess_games").insert({
      code: newCode(), creator: user, open: !invitee && body.open === true, invitee,
      ...(white ? { white: user, white_name: me!.username } : { black: user, black_name: me!.username }),
    }).select().single()) };
  }

  let g = await game(String(body.id ?? ""));
  const color = colorOf(g, user);

  if (body.action === "decline") {
    if (g.invitee !== user || g.status !== "waiting") return { game: g };
    return { game: await change(g, { status: "cancelled", reason: "declined" }) };
  }
  if (body.action === "join") {
    if (color) return { game: g };
    if (g.invitee && g.invitee !== user) refuse("That invite is for someone else.");
    if (g.status !== "waiting") refuse("That game has already started or was closed.");
    if (await activeGame(user)) refuse("Finish your current ranked game first.");
    if (Date.now() - Date.parse(g.creator_seen) > (g.open || g.invitee ? 12_000 : WAITING_MS))
      refuse(g.open ? "That challenger has left. Pick another challenge." : "Your opponent isn't on the waiting screen. Ask them to open it, then try again.");
    if (await activeGame(g.creator)) refuse("Your opponent is already in another game.");
    return { game: await change(g, {
      ...(g.white ? { black: user, black_name: me!.username } : { white: user, white_name: me!.username }),
      status: "playing", turn_deadline: new Date(Date.now() + TURN_MS).toISOString(),
    }) };
  }
  if (!color) refuse("You are only watching this game.");
  if (body.action === "ping" || body.action === "cancel") {
    if (g.status !== "waiting" || g.creator !== user) return { game: g };
    const values = body.action === "ping" ? { creator_seen: new Date().toISOString() } : { status: "cancelled" };
    // A ping does not bump the version: it must not get in the way of someone joining.
    must(await db.from("chess_games").update(values).eq("id", g.id).eq("status", "waiting"));
    return { game: await game(g.id) };
  }
  if (g.status !== "playing") return { game: g };
  if (expired(g)) return { game: await timeOut(g) };
  if (body.action === "claim_timeout") return { game: g };
  if (body.action === "resign") return { game: await finish(g, other(color!), "resigned") };
  if (body.action !== "move") refuse("Unknown action.");

  if (g.fen.split(" ")[1] !== color) refuse("It isn't your turn.");
  const chess = new Chess();
  for (const san of g.moves) chess.move(san); // replayed so repetition draws are seen
  let m: any;
  try { m = chess.move({ from: body.from, to: body.to, promotion: body.promotion }); } catch { refuse("That move isn't allowed."); }
  const moves = [...g.moves, m.san];
  const last = { from: m.from, to: m.to, san: m.san, captured: m.captured ?? null };
  if (chess.isCheckmate()) return { game: await finish(g, color, "checkmate", chess.fen(), moves, last) };
  if (chess.isDraw()) {
    const reason = chess.isStalemate() ? "stalemate" : chess.isInsufficientMaterial() ? "not enough pieces" : chess.isThreefoldRepetition() ? "repetition" : "50-move rule";
    return { game: await finish(g, null, reason, chess.fen(), moves, last) };
  }
  return { game: await change(g, { fen: chess.fen(), moves, last_move: last, turn_deadline: new Date(Date.now() + TURN_MS).toISOString() }) };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const reply = (body: object, status = 200) => Response.json({ ...body, now: Date.now() }, { status, headers: cors });
  try {
    const token = req.headers.get("Authorization")?.replace("Bearer ", "") ?? "";
    const { data } = await db.auth.getUser(token);
    if (!data?.user) return reply({ error: "Sign in to play ranked games." }, 401);
    return reply(await handle(data.user.id, await req.json()));
  } catch (err) {
    if (err instanceof Refused) return reply({ error: err.message }, 400);
    console.error(err);
    return reply({ error: "Something went wrong. Try again." }, 500);
  }
});
