// Ludo rules. Pure functions: every change returns a new state.
export const COLORS = ["red", "green", "yellow", "blue"];
export const START = { red: 0, green: 13, yellow: 26, blue: 39 };
export const SAFE = [0, 8, 13, 21, 26, 34, 39, 47]; // start squares and stars
export const HOME = 56; // 0..50 shared track, 51..55 home column, 56 home, -1 in base

export const seatsFor = (count) => (count === 2 ? ["red", "yellow"] : COLORS.slice(0, count));
export const square = (color, p) => (p < 0 || p > 50 ? null : (START[color] + p) % 52);

export function newGame(colors) {
  return { colors, tokens: Object.fromEntries(colors.map((c) => [c, [-1, -1, -1, -1]])), turn: colors[0], die: null, sixes: 0, winner: null, note: "" };
}

const nextTurn = (g, note) => ({ ...g, turn: g.colors[(g.colors.indexOf(g.turn) + 1) % g.colors.length], die: null, sixes: 0, note });

export function legalMoves(g) {
  if (g.winner || !g.die) return [];
  return g.tokens[g.turn].flatMap((p, i) => (p === -1 ? (g.die === 6 ? [i] : []) : p + g.die <= HOME ? [i] : []));
}

export function roll(g, value) {
  if (g.winner || g.die) return g;
  const sixes = value === 6 ? g.sixes + 1 : 0;
  if (sixes === 3) return nextTurn({ ...g, last: value }, `${g.turn} rolled three sixes and loses the turn`);
  const rolled = { ...g, die: value, last: value, sixes, note: "" };
  if (legalMoves(rolled).length) return rolled;
  const note = `${g.turn} rolled ${value}: no move`;
  return value === 6 ? { ...rolled, die: null, note } : nextTurn(rolled, note);
}

export function move(g, i) {
  if (!legalMoves(g).includes(i)) return g;
  const color = g.turn;
  const tokens = Object.fromEntries(Object.entries(g.tokens).map(([c, list]) => [c, [...list]]));
  const p = tokens[color][i] === -1 ? 0 : tokens[color][i] + g.die;
  tokens[color][i] = p;
  const at = square(color, p);
  let captured = 0;
  if (at !== null && !SAFE.includes(at)) {
    for (const other of g.colors.filter((c) => c !== color)) {
      tokens[other] = tokens[other].map((q) => (square(other, q) === at ? (captured++, -1) : q));
    }
  }
  const after = { ...g, tokens, die: null, note: captured ? `${color} captured a token!` : p === HOME ? `${color} reached home!` : "" };
  if (tokens[color].every((q) => q === HOME)) return { ...after, winner: color, note: `${color} wins!` };
  // A six, a capture or reaching home earns another roll.
  return g.die === 6 || captured || p === HOME ? after : nextTurn(after, after.note);
}

// The computer's choice among the legal moves.
export function choose(g) {
  const color = g.turn;
  const threats = (at) => g.colors.filter((c) => c !== color).reduce((n, c) => n + g.tokens[c].filter((q) => {
    const from = square(c, q);
    if (from === null) return false;
    const gap = (at - from + 52) % 52;
    return gap >= 1 && gap <= 6 && q + gap <= 50;
  }).length, 0);
  const score = (i) => {
    const p = g.tokens[color][i], to = p === -1 ? 0 : p + g.die, at = square(color, to);
    let s = to / 4;
    if (to === HOME) s += 100;
    if (p === -1) s += 40;
    if (at !== null && !SAFE.includes(at)) {
      if (g.colors.some((c) => c !== color && g.tokens[c].some((q) => square(c, q) === at))) s += 80;
      s -= 22 * threats(at);
    } else if (to > 0) s += 15;
    const here = square(color, p);
    if (here !== null && !SAFE.includes(here)) s += 18 * threats(here);
    return s;
  };
  return legalMoves(g).reduce((best, i) => (score(i) > score(best) ? i : best));
}
