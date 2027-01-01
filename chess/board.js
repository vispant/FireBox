import { Chess } from "./vendor/chess.js";
import { pieceSvg } from "./pieces.js";

const FILES = "abcdefgh";
const NAMES = { p: "pawn", n: "knight", b: "bishop", r: "rook", q: "queen", k: "king" };

// Renders a position and turns clicks/drags into onMove(from, to, promotion).
export class Board {
  constructor(el, onMove) {
    this.el = el;
    this.onMove = onMove;
    this.state = null;
    this.selected = null;
    el.classList.add("board");
    el.innerHTML = '<div class="squares"></div><svg class="arrows" viewBox="0 0 8 8"></svg><div class="promo" hidden></div>';
    this.squares = el.querySelector(".squares");
    this.arrows = el.querySelector(".arrows");
    this.promo = el.querySelector(".promo");
    this.squares.addEventListener("pointerdown", (e) => this.down(e));
  }

  // state: { fen, movable: "w" | "b" | "both" | null, flipped, lastMove, arrows, animate }
  set(state) {
    const changed = !this.state || this.state.fen !== state.fen;
    this.state = state;
    if (changed) { this.selected = null; this.promo.hidden = true; }
    this.chess = new Chess(state.fen);
    this.render(changed && state.animate);
  }

  coords(sq) {
    const f = FILES.indexOf(sq[0]), r = +sq[1] - 1;
    return this.state.flipped ? [7 - f, r] : [f, 7 - r];
  }

  canMove(sq) {
    const p = this.chess.get(sq), m = this.state.movable;
    return !!p && !!m && p.color === this.chess.turn() && (m === "both" || m === p.color);
  }

  render(animate) {
    const { flipped, lastMove, arrows = [] } = this.state;
    const targets = this.selected ? this.chess.moves({ square: this.selected, verbose: true }) : [];
    const checkColor = this.chess.inCheck() ? this.chess.turn() : null;
    let html = "";
    for (let row = 0; row < 8; row++) {
      for (let col = 0; col < 8; col++) {
        const f = flipped ? 7 - col : col, r = flipped ? row : 7 - row;
        const sq = FILES[f] + (r + 1);
        const p = this.chess.get(sq);
        const cls = ["sq", (f + r) % 2 ? "light" : "dark"];
        if (lastMove && (lastMove.from === sq || lastMove.to === sq)) cls.push("last");
        if (this.selected === sq) cls.push("sel");
        if (p && p.type === "k" && p.color === checkColor) cls.push("check");
        if (targets.some((t) => t.to === sq)) cls.push(p ? "capture" : "target");
        if (this.canMove(sq)) cls.push("movable");
        const label = p ? `${sq}, ${p.color === "w" ? "white" : "black"} ${NAMES[p.type]}` : sq;
        html += `<div class="${cls.join(" ")}" data-sq="${sq}" role="button" aria-label="${label}">` +
          (col === 0 ? `<span class="rank">${r + 1}</span>` : "") +
          (row === 7 ? `<span class="file">${FILES[f]}</span>` : "") +
          (p ? pieceSvg(p.color, p.type) : "") + "</div>";
      }
    }
    this.squares.innerHTML = html;
    this.arrows.innerHTML = arrows.map((a) => {
      const [x1, y1] = this.coords(a.from).map((v) => v + 0.5);
      const [x2, y2] = this.coords(a.to).map((v) => v + 0.5);
      const ang = Math.atan2(y2 - y1, x2 - x1);
      const bx = x2 - Math.cos(ang) * 0.3, by = y2 - Math.sin(ang) * 0.3;
      const pt = (d) => `${bx + Math.cos(ang + d) * 0.22},${by + Math.sin(ang + d) * 0.22}`;
      return `<g class="arrow ${a.kind}"><line x1="${x1}" y1="${y1}" x2="${bx}" y2="${by}"/><polygon points="${x2},${y2} ${pt(Math.PI / 2)} ${pt(-Math.PI / 2)}"/></g>`;
    }).join("");
    if (animate && lastMove) {
      const piece = this.squares.querySelector(`[data-sq="${lastMove.to}"] .pc`);
      const [fx, fy] = this.coords(lastMove.from), [tx, ty] = this.coords(lastMove.to);
      piece?.animate(
        [{ transform: `translate(${((fx - tx) * 100) / 0.9}%, ${((fy - ty) * 100) / 0.9}%)` }, { transform: "none" }],
        { duration: 180, easing: "ease-out" }
      );
    }
  }

  squareAt(x, y) {
    return document.elementFromPoint(x, y)?.closest?.("[data-sq]")?.dataset.sq;
  }

  down(e) {
    const sq = e.target.closest("[data-sq]")?.dataset.sq;
    if (!sq || !this.state) return;
    e.preventDefault();
    if (this.selected && this.selected !== sq && this.tryMove(this.selected, sq)) return;
    if (!this.canMove(sq)) { this.selected = null; this.render(); return; }
    const wasSelected = this.selected === sq;
    this.selected = sq;
    this.render();

    const piece = this.squares.querySelector(`[data-sq="${sq}"] .pc`);
    const start = { x: e.clientX, y: e.clientY };
    let dragged = false;
    const move = (ev) => {
      const dx = ev.clientX - start.x, dy = ev.clientY - start.y;
      if (!dragged && Math.hypot(dx, dy) < 6) return;
      dragged = true;
      piece.classList.add("dragging");
      piece.style.transform = `translate(${dx}px, ${dy}px) scale(1.15)`;
    };
    const up = (ev) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      const to = this.squareAt(ev.clientX, ev.clientY);
      if (dragged && to && to !== sq && this.tryMove(sq, to)) return;
      if (!dragged && wasSelected) this.selected = null;
      this.render();
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
  }

  tryMove(from, to) {
    if (!this.canMove(from)) return false;
    const legal = this.chess.moves({ square: from, verbose: true }).filter((m) => m.to === to);
    if (!legal.length) return false;
    this.selected = null;
    this.render();
    if (!legal[0].promotion) { this.onMove(from, to); return true; }
    const color = this.chess.turn(), fen = this.state.fen;
    this.promo.innerHTML = `<div><p>Promote to</p>${["q", "r", "b", "n"]
      .map((t) => `<button type="button" data-p="${t}" aria-label="${NAMES[t]}">${pieceSvg(color, t)}</button>`)
      .join("")}</div>`;
    this.promo.hidden = false;
    this.promo.onclick = (e) => {
      const p = e.target.closest("[data-p]")?.dataset.p;
      this.promo.hidden = true;
      if (p && this.state.fen === fen) this.onMove(from, to, p);
    };
    return true;
  }
}
