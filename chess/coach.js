// Turns engine scores into plain-language coaching. Runs entirely in the browser.
import { Chess } from "./vendor/chess.js";

const NAME = { p: "pawn", n: "knight", b: "bishop", r: "rook", q: "queen", k: "king" };
const VAL = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 100 };
export const GRADES = {
  best: { label: "Best move", icon: "★" },
  good: { label: "Good move", icon: "✓" },
  inaccuracy: { label: "Inaccuracy", icon: "?!" },
  mistake: { label: "Mistake", icon: "?" },
  blunder: { label: "Blunder", icon: "??" },
};

export const uci = (m) => ({ from: m.from, to: m.to, promotion: m.promotion });
const clamp = (s) => Math.max(-1500, Math.min(1500, s));
const winChance = (cp) => 100 / (1 + Math.exp(-0.004 * clamp(cp)));

function gradeFor(loss, isBest) {
  if (isBest) return "best";
  if (loss <= 7) return "good";
  if (loss <= 14) return "inaccuracy";
  if (loss <= 25) return "mistake";
  return "blunder";
}

export function san(fen, move) {
  try { return new Chess(fen).move(uci(move)).san; } catch { return ""; }
}

// Short reasons a move is worth playing.
export function reasons(fen, move) {
  const game = new Chess(fen);
  const m = game.move(uci(move));
  const out = [];
  if (game.isCheckmate()) return ["it is checkmate"];
  if (m.captured) out.push(`it captures the ${NAME[m.captured]} on ${m.to}`);
  if (m.san.startsWith("O-O")) out.push("it castles, tucking your king away and activating a rook");
  if (m.promotion) out.push(`it promotes to a ${NAME[m.promotion]}`);
  if (game.inCheck()) out.push("it gives check");
  const threats = game.board().flat().filter((p) =>
    p && p.color === game.turn() && VAL[p.type] > VAL[m.piece] && p.type !== "k" &&
    game.attackers(p.square, m.color).includes(m.to));
  if (threats.length) out.push(`it attacks the ${NAME[threats[0].type]} on ${threats[0].square}`);
  const ply = +fen.split(" ")[5];
  if (!out.length && ply <= 10) {
    if ((m.piece === "n" || m.piece === "b") && /[18]$/.test(m.from)) out.push("it develops a piece");
    else if (m.piece === "p" && /^[de][45]$/.test(m.to)) out.push("it takes space in the center");
  }
  if (!out.length) out.push("it improves your position the most");
  return out;
}

function danger(fenAfter, reply) {
  if (!reply) return "";
  const game = new Chess(fenAfter);
  const m = game.move(uci(reply));
  if (game.isCheckmate()) return `It allows ${m.san}, which is checkmate.`;
  if (m.captured) {
    const defended = game.attackers(m.to, game.turn()).length > 0;
    return `Your opponent can play ${m.san} and take your ${NAME[m.captured]}${defended ? "" : ", which is undefended"}.`;
  }
  const hit = game.board().flat().filter((p) =>
    p && p.color === game.turn() && p.type !== "p" && game.attackers(p.square, m.color).includes(m.to));
  if (hit.length > 1) return `It allows ${m.san}, a fork on your ${NAME[hit[0].type]} and ${NAME[hit[1].type]}.`;
  return `The strongest answer is ${m.san}.`;
}

// before / after are engine results for the positions around the played move.
export function review(fenBefore, fenAfter, played, before, after) {
  const best = before.moves[0];
  const mine = before.moves.find((m) => m.from === played.from && m.to === played.to &&
    (m.promotion || "") === (played.promotion || "")) || best;
  const loss = winChance(best.score) - winChance(mine.score);
  const isBest = mine.from === best.from && mine.to === best.to;
  const grade = gradeFor(loss, isBest);
  const playedSan = san(fenBefore, played);
  let text;
  if (grade === "best" || grade === "good") {
    let why = reasons(fenBefore, played);
    if (!isBest && why[0] === "it improves your position the most") why = ["a reasonable move"];
    text = `${playedSan}: ${why.join(" and ")}.`;
    if (!isBest && grade === "good") text += ` ${san(fenBefore, best)} was slightly stronger.`;
  } else {
    text = `${playedSan} gives something away. ${grade === "inaccuracy" ? "" : danger(fenAfter, after?.moves[0])} ` +
      `Better was ${san(fenBefore, best)}, because ${reasons(fenBefore, best).join(" and ")}.`;
  }
  return { grade, text, best: uci(best), san: playedSan, accuracy: Math.max(0, 100 - loss * 2.5) };
}

export function openingTip(fen) {
  const game = new Chess(fen);
  const move = +fen.split(" ")[5], color = game.turn();
  if (move > 12) return "Before every move, ask: what is my opponent threatening, and which of my pieces are undefended?";
  const back = color === "w" ? "1" : "8";
  const sleeping = game.board().flat().filter((p) => p && p.color === color && /[nb]/.test(p.type) && p.square[1] === back);
  if (move <= 2) return "Opening plan: put a pawn in the center, develop knights and bishops, then castle.";
  if (sleeping.length >= 2) return `Develop your ${NAME[sleeping[0].type]} on ${sleeping[0].square} before moving the same piece twice.`;
  if (/[KQkq]/.test(fen.split(" ")[2].replace(color === "w" ? /[kq]/g : /[KQ]/g, ""))) return "Think about castling soon to keep your king safe.";
  return "Your pieces are out. Put your rooks on open files and look for targets.";
}

const OPENINGS = [
  ["e4 e5 Nf3 Nc6 Bb5", "Ruy Lopez"], ["e4 e5 Nf3 Nc6 Bc4", "Italian Game"], ["e4 e5 Nf3 Nc6 d4", "Scotch Game"],
  ["e4 e5 Nf3 Nf6", "Petrov Defence"], ["e4 e5 f4", "King's Gambit"], ["e4 e5 Nc3", "Vienna Game"],
  ["e4 c5", "Sicilian Defence"], ["e4 e6", "French Defence"], ["e4 c6", "Caro-Kann Defence"], ["e4 d5", "Scandinavian Defence"],
  ["e4 d6", "Pirc Defence"], ["e4 Nf6", "Alekhine Defence"], ["e4 e5", "Open Game"],
  ["d4 d5 c4 e6", "Queen's Gambit Declined"], ["d4 d5 c4 c6", "Slav Defence"], ["d4 d5 c4 dxc4", "Queen's Gambit Accepted"],
  ["d4 d5 c4", "Queen's Gambit"], ["d4 d5 Bf4", "London System"], ["d4 Nf6 c4 g6", "King's Indian Defence"],
  ["d4 Nf6 c4 e6 Nc3 Bb4", "Nimzo-Indian Defence"], ["d4 f5", "Dutch Defence"], ["c4", "English Opening"], ["Nf3", "Reti Opening"],
];

export function openingName(moves) {
  const line = moves.join(" ") + " ";
  let best = "", length = 0;
  for (const [start, name] of OPENINGS) {
    if (line.startsWith(start + " ") && start.length > length) { best = name; length = start.length; }
  }
  return best;
}
