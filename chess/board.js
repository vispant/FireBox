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
    this.squares.addEventListener("keydown", (e) => this.key(e));
    // Right-click and drag draws your own planning arrows.
    this.marks = [];
    el.addEventListener("contextmenu", (e) => e.preventDefault());
  }

  key(e) {
    const sq = e.target.dataset?.sq;
    if (!sq || !this.state) return;
    const step = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
    if (step) {
      e.preventDefault();
      const [x, y] = this.coords(sq);
      const nx = Math.max(0, Math.min(7, x + step[0])), ny = Math.max(0, Math.min(7, y + step[1]));
      this.focus = this.squares.children[ny * 8 + nx].dataset.sq;
      return this.squares.children[ny * 8 + nx].focus();
    }
    if (e.key === "Escape") { this.selected = null; this.focus = sq; return this.render(); }
    if (e.key !== "Enter" && e.key !== " ") return;
    e.preventDefault();
    this.focus = sq;
    if (this.selected && this.selected !== sq && this.tryMove(this.selected, sq)) return;
    this.selected = this.canMove(sq) && this.selected !== sq ? sq : null;
    this.render();
  }

  // state: { fen, movable: "w" | "b" | "both" | null, premove: "w" | "b" | null, queued,
  //          flipped, lastMove, arrows, animate, badge }
  set(state) {
    const changed = !this.state || this.state.fen !== state.fen;
    this.state = state;
    if (changed) { this.selected = null; this.promo.hidden = true; this.marks = []; }
    this.chess = new Chess(state.fen);
    this.render(changed && state.animate);
  }

  coords(sq) {
    const f = FILES.indexOf(sq[0]), r = +sq[1] - 1;
    return this.state.flipped ? [7 - f, r] : [f, 7 - r];
  }

  // Premoves are chosen while the opponent is still thinking.
  premoving(sq) {
    const p = this.chess.get(sq);
    return !!p && this.state.premove === p.color && p.color !== this.chess.turn();
  }

  canMove(sq) {
    const p = this.chess.get(sq), m = this.state.movable;
    return this.premoving(sq) || (!!p && !!m && p.color === this.chess.turn() && (m === "both" || m === p.color));
  }

  targets(sq) {
    if (!this.premoving(sq)) return this.chess.moves({ square: sq, verbose: true });
    // For a premove, show where the piece could go if it were our turn now.
    const parts = this.state.fen.split(" ");
    parts[1] = parts[1] === "w" ? "b" : "w";
    parts[3] = "-";
    try { return new Chess(parts.join(" "), { skipValidation: true }).moves({ square: sq, verbose: true }); }
    catch { return []; }
  }

  render(animate) {
    const { flipped, lastMove, arrows = [], queued, badge } = this.state;
    const hadFocus = this.squares.contains(document.activeElement) ? document.activeElement.dataset.sq : null;
    const targets = this.selected ? this.targets(this.selected) : [];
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
        if (queued && (queued.from === sq || queued.to === sq)) cls.push("premove");
        const label = p ? `${sq}, ${p.color === "w" ? "white" : "black"} ${NAMES[p.type]}` : sq;
        const tab = sq === (this.focus || (flipped ? "e7" : "e2")) ? 0 : -1;
        html += `<div class="${cls.join(" ")}" data-sq="${sq}" role="button" tabindex="${tab}" aria-label="${label}">` +
          (badge && badge.square === sq ? `<span class="badge ${badge.grade}">${badge.icon}</span>` : "") +
          (col === 0 ? `<span class="rank">${r + 1}</span>` : "") +
          (row === 7 ? `<span class="file">${FILES[f]}</span>` : "") +
          (p ? pieceSvg(p.color, p.type) : "") + "</div>";
      }
    }
    this.squares.innerHTML = html;
    if (hadFocus) this.squares.querySelector(`[data-sq="${hadFocus}"]`).focus();
    this.drawArrows(arrows);
    if (animate && lastMove) this.animate(lastMove);
  }

  drawArrows(arrows) {
    this.arrows.innerHTML = [...arrows, ...this.marks].map((a) => {
      const [x1, y1] = this.coords(a.from).map((v) => v + 0.5);
      const [x2, y2] = this.coords(a.to).map((v) => v + 0.5);
      const ang = Math.atan2(y2 - y1, x2 - x1);
      const bx = x2 - Math.cos(ang) * 0.3, by = y2 - Math.sin(ang) * 0.3;
      const pt = (d) => `${bx + Math.cos(ang + d) * 0.22},${by + Math.sin(ang + d) * 0.22}`;
      return `<g class="arrow ${a.kind}"><line x1="${x1}" y1="${y1}" x2="${bx}" y2="${by}"/><polygon points="${x2},${y2} ${pt(Math.PI / 2)} ${pt(-Math.PI / 2)}"/></g>`;
    }).join("");
  }

  slide(from, to) {
    const piece = this.squares.querySelector(`[data-sq="${to}"] .pc`);
    const [fx, fy] = this.coords(from), [tx, ty] = this.coords(to);
    piece?.animate(
      [{ transform: `translate(${((fx - tx) * 100) / 0.9}%, ${((fy - ty) * 100) / 0.9}%) scale(1.12)` }, { transform: "none" }],
      { duration: 220, easing: "cubic-bezier(.2,.8,.3,1)" }
    );
  }

  animate(move) {
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    this.slide(move.from, move.to);
    if (/^O-O/.test(move.san || "")) {
      const rank = move.to[1], short = move.to[0] === "g";
      this.slide((short ? "h" : "a") + rank, (short ? "f" : "d") + rank);
    }
    if (move.captured) {
      const square = this.squares.querySelector(`[data-sq="${move.to}"]`);
      const burst = document.createElement("i");
      burst.className = "burst";
      burst.innerHTML = Array.from({ length: 10 }, (_, i) => `<b style="--a:${i * 36}deg"></b>`).join("");
      square?.append(burst);
      setTimeout(() => burst.remove(), 600);
    }
  }

  squareAt(x, y) {
    return document.elementFromPoint(x, y)?.closest?.("[data-sq]")?.dataset.sq;
  }

  down(e) {
    const sq = e.target.closest("[data-sq]")?.dataset.sq;
    if (!sq || !this.state) return;
    e.preventDefault();
    if (e.button === 2) return this.mark(sq);
    this.marks = [];
    this.focus = sq;
    if (this.state.queued) this.onMove(null);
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

  mark(from) {
    const up = (e) => {
      window.removeEventListener("pointerup", up);
      const to = this.squareAt(e.clientX, e.clientY);
      if (!to || to === from) return;
      const i = this.marks.findIndex((a) => a.from === from && a.to === to);
      if (i < 0) this.marks.push({ from, to, kind: "mine" });
      else this.marks.splice(i, 1);
      this.drawArrows(this.state.arrows || []);
    };
    window.addEventListener("pointerup", up);
  }

  tryMove(from, to) {
    if (!this.canMove(from)) return false;
    const legal = this.targets(from).filter((m) => m.to === to);
    if (!legal.length) return false;
    this.selected = null;
    this.render();
    if (this.premoving(from)) { this.onMove(from, to, legal[0].promotion ? "q" : undefined, true); return true; }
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
