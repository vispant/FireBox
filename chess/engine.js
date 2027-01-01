// Small alpha-beta chess engine on a 0x88 board. Rules in the UI come from
// vendor/chess.js; this exists because searching needs a much faster generator.
const P = 1, N = 2, B = 3, R = 4, Q = 5, K = 6, BLACK = 8;
export const VALUE = [0, 100, 320, 335, 500, 900, 0];
const MATE = 30000;
const DIRS = {
  [N]: [-33, -31, -18, -14, 14, 18, 31, 33],
  [B]: [-17, -15, 15, 17],
  [R]: [-16, -1, 1, 16],
  [Q]: [-17, -16, -15, -1, 1, 15, 16, 17],
  [K]: [-17, -16, -15, -1, 1, 15, 16, 17],
};
const CHARS = " pnbrqk";
export const sqName = (s) => "abcdefgh"[s & 7] + (8 - (s >> 4));

let seed = 2463534242;
const rand = () => { seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; return seed >>> 0; };
const Z = Array.from({ length: 16 }, () => Array.from({ length: 128 }, () => [rand(), rand()]));
const ZSIDE = [rand(), rand()];
const ZCASTLE = Array.from({ length: 16 }, () => [rand(), rand()]);
const ZEP = Array.from({ length: 128 }, () => [rand(), rand()]);

// Castling rights bits: 1=K 2=Q 4=k 8=q
const CASTLE_MASK = new Array(128).fill(15);
CASTLE_MASK[112] = 13; CASTLE_MASK[119] = 14; CASTLE_MASK[116] = 12;
CASTLE_MASK[0] = 7; CASTLE_MASK[7] = 11; CASTLE_MASK[4] = 3;

export class Position {
  constructor(fen) {
    const [placement, side, castle, ep, half] = fen.split(" ");
    this.b = new Array(128).fill(0);
    let s = 0;
    for (const c of placement) {
      if (c === "/") s = (s & ~15) + 16;
      else if (c >= "1" && c <= "8") s += +c;
      else {
        const color = c === c.toLowerCase() ? BLACK : 0;
        this.b[s++] = CHARS.indexOf(c.toLowerCase()) | color;
      }
    }
    this.side = side === "b" ? BLACK : 0;
    this.castle = ["K", "Q", "k", "q"].reduce((m, c, i) => (castle.includes(c) ? m | (1 << i) : m), 0);
    this.ep = ep && ep !== "-" ? (8 - +ep[1]) * 16 + "abcdefgh".indexOf(ep[0]) : -1;
    this.half = +half || 0;
    this.kings = { 0: this.b.indexOf(K), [BLACK]: this.b.indexOf(K | BLACK) };
    this.h1 = 0; this.h2 = 0;
    for (let i = 0; i < 128; i++) if (this.b[i]) this.xor(Z[this.b[i]][i]);
    if (this.side) this.xor(ZSIDE);
    this.xor(ZCASTLE[this.castle]);
    if (this.ep >= 0) this.xor(ZEP[this.ep]);
  }
  xor(z) { this.h1 = (this.h1 ^ z[0]) >>> 0; this.h2 = (this.h2 ^ z[1]) >>> 0; }
  key() { return this.h1 * 2097152 + (this.h2 >>> 11); }

  attacked(sq, by) {
    const b = this.b;
    const pd = by ? [-15, -17] : [15, 17];
    for (const d of pd) if (!((sq + d) & 0x88) && b[sq + d] === (P | by)) return true;
    for (const d of DIRS[N]) if (!((sq + d) & 0x88) && b[sq + d] === (N | by)) return true;
    for (const d of DIRS[K]) {
      const diag = d === -17 || d === -15 || d === 15 || d === 17;
      for (let t = sq + d, n = 1; !(t & 0x88); t += d, n++) {
        const p = b[t];
        if (!p) continue;
        if ((p & BLACK) === by) {
          const type = p & 7;
          if (type === Q || type === (diag ? B : R) || (n === 1 && type === K)) return true;
        }
        break;
      }
    }
    return false;
  }
  inCheck() { return this.attacked(this.kings[this.side], this.side ^ BLACK); }

  // Pseudo-legal moves; make() rejects those that leave the king in check.
  moves(capturesOnly = false) {
    const out = [], b = this.b, us = this.side;
    const add = (from, to, flag = 0, promo = 0) =>
      out.push({ from, to, piece: b[from], captured: flag === "ep" ? P | (us ^ BLACK) : b[to], flag, promo });
    const pawn = (from, to, flag) => {
      const rank = to >> 4;
      if (rank === 0 || rank === 7) for (const pr of [Q, R, B, N]) add(from, to, flag, pr);
      else add(from, to, flag);
    };
    for (let s = 0; s < 128; s++) {
      if (s & 0x88) { s += 7; continue; }
      const p = b[s];
      if (!p || (p & BLACK) !== us) continue;
      const type = p & 7;
      if (type === P) {
        const f = us ? 16 : -16, one = s + f;
        if (!b[one] && (!capturesOnly || (one >> 4) === 0 || (one >> 4) === 7)) {
          pawn(s, one, 0);
          if ((s >> 4) === (us ? 1 : 6) && !b[one + f] && !capturesOnly) add(s, one + f, "double");
        }
        for (const d of [f - 1, f + 1]) {
          const t = s + d;
          if (t & 0x88) continue;
          if (b[t] && (b[t] & BLACK) !== us) pawn(s, t, 0);
          else if (t === this.ep) add(s, t, "ep");
        }
        continue;
      }
      const slider = type === B || type === R || type === Q;
      for (const d of DIRS[type]) {
        for (let t = s + d; !(t & 0x88); t += d) {
          if (!b[t]) { if (!capturesOnly) add(s, t); }
          else { if ((b[t] & BLACK) !== us) add(s, t); break; }
          if (!slider) break;
        }
      }
    }
    if (!capturesOnly) {
      const home = us ? 4 : 116, them = us ^ BLACK;
      const ks = us ? 4 : 1, qs = us ? 8 : 2;
      if ((this.castle & (ks | qs)) && b[home] === (K | us) && !this.attacked(home, them)) {
        if ((this.castle & ks) && b[home + 3] === (R | us) && !b[home + 1] && !b[home + 2] &&
            !this.attacked(home + 1, them)) add(home, home + 2, "castle");
        if ((this.castle & qs) && b[home - 4] === (R | us) && !b[home - 1] && !b[home - 2] && !b[home - 3] &&
            !this.attacked(home - 1, them)) add(home, home - 2, "castle");
      }
    }
    return out;
  }

  make(m) {
    const b = this.b, us = this.side;
    const undo = { castle: this.castle, ep: this.ep, half: this.half, h1: this.h1, h2: this.h2 };
    this.half = (m.piece & 7) === P || m.captured ? 0 : this.half + 1;
    if (this.ep >= 0) this.xor(ZEP[this.ep]);
    this.ep = -1;
    this.xor(Z[m.piece][m.from]);
    if (m.flag === "ep") {
      const c = m.to + (us ? -16 : 16);
      this.xor(Z[b[c]][c]); b[c] = 0;
    } else if (b[m.to]) this.xor(Z[b[m.to]][m.to]);
    const placed = m.promo ? m.promo | us : m.piece;
    b[m.to] = placed; b[m.from] = 0;
    this.xor(Z[placed][m.to]);
    if ((m.piece & 7) === K) this.kings[us] = m.to;
    if (m.flag === "castle") {
      const rf = m.to > m.from ? m.from + 3 : m.from - 4, rt = (m.from + m.to) >> 1;
      b[rt] = b[rf]; b[rf] = 0;
      this.xor(Z[b[rt]][rf]); this.xor(Z[b[rt]][rt]);
    }
    if (m.flag === "double") { this.ep = (m.from + m.to) >> 1; this.xor(ZEP[this.ep]); }
    this.xor(ZCASTLE[this.castle]);
    this.castle &= CASTLE_MASK[m.from] & CASTLE_MASK[m.to];
    this.xor(ZCASTLE[this.castle]);
    this.side ^= BLACK; this.xor(ZSIDE);
    if (this.attacked(this.kings[us], this.side)) { this.unmake(m, undo); return null; }
    return undo;
  }

  unmake(m, u) {
    const b = this.b;
    this.side ^= BLACK;
    const us = this.side;
    b[m.from] = m.piece;
    b[m.to] = m.flag === "ep" ? 0 : m.captured;
    if (m.flag === "ep") b[m.to + (us ? -16 : 16)] = m.captured;
    if ((m.piece & 7) === K) this.kings[us] = m.from;
    if (m.flag === "castle") {
      const rf = m.to > m.from ? m.from + 3 : m.from - 4, rt = (m.from + m.to) >> 1;
      b[rf] = b[rt]; b[rt] = 0;
    }
    this.castle = u.castle; this.ep = u.ep; this.half = u.half; this.h1 = u.h1; this.h2 = u.h2;
  }

  perft(depth) {
    if (!depth) return 1;
    let n = 0;
    for (const m of this.moves()) {
      const u = this.make(m);
      if (u) { n += this.perft(depth - 1); this.unmake(m, u); }
    }
    return n;
  }
}

// ---------------- Evaluation (from the side to move) ----------------
const center = (s) => 7 - (Math.abs((s & 7) - 3.5) + Math.abs((s >> 4) - 3.5)); // 0..6

function evaluate(pos) {
  const b = pos.b;
  let score = 0, phase = 0;
  const bishops = { 0: 0, [BLACK]: 0 };
  const pawns = { 0: new Array(8).fill(0), [BLACK]: new Array(8).fill(0) };
  for (let s = 0; s < 128; s++) {
    if (s & 0x88) { s += 7; continue; }
    const p = b[s];
    if (!p) continue;
    const t = p & 7;
    if (t === P) pawns[p & BLACK][s & 7]++;
    else if (t !== K) phase += t === Q ? 4 : t === R ? 2 : 1;
  }
  const endgame = phase <= 8;
  for (let s = 0; s < 128; s++) {
    if (s & 0x88) { s += 7; continue; }
    const p = b[s];
    if (!p) continue;
    const t = p & 7, color = p & BLACK;
    const rank = color ? s >> 4 : 7 - (s >> 4); // 0 = own back rank
    const file = s & 7;
    let v = VALUE[t];
    if (t === P) {
      v += rank * (endgame ? 12 : 4) + (file > 1 && file < 6 && rank > 1 ? 10 : 0);
      if (pawns[color][file] > 1) v -= 12;
      const them = pawns[color ^ BLACK];
      if (!them[file] && !(them[file - 1] || 0) && !(them[file + 1] || 0)) v += rank * rank * 2;
    } else if (t === N) v += center(s) * 8 - 20 - (rank === 0 ? 12 : 0);
    else if (t === B) { v += center(s) * 4 - (rank === 0 ? 12 : 0); bishops[color]++; }
    else if (t === R) v += (rank === 6 ? 20 : 0) + (pawns[color][file] ? 0 : 18);
    else if (t === Q) v += center(s) * 2;
    else if (endgame) v += center(s) * 10;
    else v += (rank === 0 ? 20 : -rank * 12) + (file < 3 || file > 5 ? 20 : -10);
    score += color ? -v : v;
  }
  if (bishops[0] > 1) score += 30;
  if (bishops[BLACK] > 1) score -= 30;
  return pos.side ? -score : score;
}

// ---------------- Search ----------------
const STOP = Symbol("stop");

export function search(fen, { depth = 4, timeMs = 1000, history = [], exact = true } = {}) {
  const pos = new Position(fen);
  const tt = new Map();
  const seen = new Set(history.map((f) => new Position(f).key()));
  const deadline = Date.now() + timeMs;
  let nodes = 0, canStop = false;

  const tick = () => { if ((++nodes & 2047) === 0 && canStop && Date.now() > deadline) throw STOP; };
  const order = (list, best) => {
    for (const m of list) {
      m.s = best && m.from === best.from && m.to === best.to && m.promo === best.promo ? 1e6
        : (m.captured ? 10 * VALUE[m.captured & 7] - (m.piece & 7) + 1000 : 0) + (m.promo ? 900 : 0);
    }
    return list.sort((a, b) => b.s - a.s);
  };

  function quiesce(alpha, beta) {
    tick();
    const stand = evaluate(pos);
    if (stand >= beta) return beta;
    if (stand > alpha) alpha = stand;
    for (const m of order(pos.moves(true))) {
      if (!m.promo && stand + VALUE[m.captured & 7] + 200 < alpha) continue;
      const u = pos.make(m);
      if (!u) continue;
      const score = -quiesce(-beta, -alpha);
      pos.unmake(m, u);
      if (score >= beta) return beta;
      if (score > alpha) alpha = score;
    }
    return alpha;
  }

  function negamax(d, alpha, beta, ply) {
    tick();
    const key = pos.key();
    if (ply && (pos.half >= 100 || seen.has(key))) return 0;
    const check = pos.inCheck();
    if (check && ply < 12) d++;
    if (d <= 0) return quiesce(alpha, beta);
    const hit = tt.get(key);
    if (hit && hit.d >= d && ply && Math.abs(hit.score) < MATE - 100) {
      if (hit.flag === 0) return hit.score;
      if (hit.flag === 1 && hit.score >= beta) return hit.score;
      if (hit.flag === -1 && hit.score <= alpha) return hit.score;
    }
    let best = -Infinity, bestMove = null, legal = 0, flag = -1;
    seen.add(key);
    for (const m of order(pos.moves(), hit && hit.move)) {
      const u = pos.make(m);
      if (!u) continue;
      legal++;
      const score = -negamax(d - 1, -beta, -alpha, ply + 1);
      pos.unmake(m, u);
      if (score > best) { best = score; bestMove = m; }
      if (score > alpha) { alpha = score; flag = 0; }
      if (alpha >= beta) { flag = 1; break; }
    }
    seen.delete(key);
    if (!legal) return check ? -MATE + ply : 0;
    tt.set(key, { d, score: best, flag, move: bestMove });
    return best;
  }

  let roots = pos.moves().filter((m) => { const u = pos.make(m); if (u) pos.unmake(m, u); return u; });
  if (!roots.length) return { moves: [], score: pos.inCheck() ? -MATE : 0, depth: 0 };
  let result = [];
  let reached = 0;
  order(roots);
  seen.add(pos.key());
  // Every root move gets a full-window score so bots can pick alternatives and
  // the coach can grade any move the player made.
  try {
    for (let d = 1; d <= depth; d++) {
      const scored = [];
      let alpha = -Infinity;
      for (const m of roots) {
        const u = pos.make(m);
        const score = -negamax(d - 1, -Infinity, exact ? Infinity : -alpha, 1);
        pos.unmake(m, u);
        // With pruning, a move that does not beat the best only has an upper bound.
        scored.push({ m, score: !exact && score <= alpha ? alpha - 1 : score });
        if (score > alpha) alpha = score;
      }
      scored.sort((a, b) => b.score - a.score);
      result = scored;
      reached = d;
      roots = scored.map((x) => x.m);
      canStop = true;
      if (Date.now() > deadline || Math.abs(scored[0].score) > MATE - 100) break;
    }
  } catch (e) {
    if (e !== STOP) throw e;
  }
  return {
    depth: reached,
    score: result[0].score,
    moves: result.map(({ m, score }) => ({
      from: sqName(m.from), to: sqName(m.to), promotion: m.promo ? CHARS[m.promo] : undefined, score,
    })),
  };
}
