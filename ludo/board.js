// Draws the board and tokens. Cells are [row, column] on a 15x15 grid.
import { START, SAFE, HOME, square } from "./rules.js?v=1";

const TRACK = [[6,1],[6,2],[6,3],[6,4],[6,5],[5,6],[4,6],[3,6],[2,6],[1,6],[0,6],[0,7],[0,8],[1,8],[2,8],[3,8],[4,8],[5,8],[6,9],[6,10],[6,11],[6,12],[6,13],[6,14],[7,14],[8,14],[8,13],[8,12],[8,11],[8,10],[8,9],[9,8],[10,8],[11,8],[12,8],[13,8],[14,8],[14,7],[14,6],[13,6],[12,6],[11,6],[10,6],[9,6],[8,5],[8,4],[8,3],[8,2],[8,1],[8,0],[7,0],[6,0]];
const COLUMN = { red: (i) => [7, 1 + i], green: (i) => [1 + i, 7], yellow: (i) => [7, 13 - i], blue: (i) => [13 - i, 7] };
const BASE = { red: [0, 0], green: [0, 9], yellow: [9, 9], blue: [9, 0] };
const FINISH = { red: [7, 6.2], green: [6.2, 7], yellow: [7, 7.8], blue: [7.8, 7] };
const SPOTS = [[1.5, 1.5], [1.5, 3.5], [3.5, 1.5], [3.5, 3.5]];
export const HEX = { red: "#e5484d", green: "#2f9e5b", yellow: "#f2b31c", blue: "#3b7ddd" };

const rect = (r, c, w, h, fill, extra = "") => `<rect x="${c}" y="${r}" width="${w}" height="${h}" fill="${fill}" ${extra}/>`;

function background() {
  const line = 'stroke="#b9a68a" stroke-width=".04"';
  let s = rect(0, 0, 15, 15, "#fffaf0");
  for (const [color, [r, c]] of Object.entries(BASE)) {
    s += rect(r, c, 6, 6, HEX[color]) + rect(r + 0.8, c + 0.8, 4.4, 4.4, "#fffaf0", 'rx=".8"');
    for (const [dr, dc] of SPOTS) s += `<circle cx="${c + dc + 0.5}" cy="${r + dr + 0.5}" r=".7" fill="${HEX[color]}" opacity=".25"/>`;
  }
  TRACK.forEach(([r, c], i) => {
    const owner = Object.keys(START).find((k) => START[k] === i);
    s += rect(r, c, 1, 1, owner ? HEX[owner] : "#fffaf0", line);
    if (SAFE.includes(i)) s += `<text x="${c + 0.5}" y="${r + 0.78}" font-size=".8" text-anchor="middle" fill="${owner ? "#fff" : "#a08a68"}">★</text>`;
  });
  for (const color in COLUMN) for (let i = 0; i < 5; i++) { const [r, c] = COLUMN[color](i); s += rect(r, c, 1, 1, HEX[color], line); }
  s += `<path d="M6 6L7.5 7.5L6 9Z" fill="${HEX.red}"/><path d="M6 6L7.5 7.5L9 6Z" fill="${HEX.green}"/><path d="M9 6L7.5 7.5L9 9Z" fill="${HEX.yellow}"/><path d="M6 9L7.5 7.5L9 9Z" fill="${HEX.blue}"/>`;
  return `<svg viewBox="0 0 15 15" aria-hidden="true">${s}</svg>`;
}

// Where a token sits, as [row, column].
function place(color, p, i) {
  if (p === -1) return [BASE[color][0] + SPOTS[i][0], BASE[color][1] + SPOTS[i][1]];
  if (p === HOME) return FINISH[color];
  return p <= 50 ? TRACK[square(color, p)] : COLUMN[color](p - 51);
}

export function createBoard(el, onToken) {
  el.innerHTML = background() + '<div class="tokens"></div>';
  const layer = el.querySelector(".tokens");
  const tokens = new Map();
  layer.addEventListener("click", (e) => {
    const t = e.target.closest("button.can");
    if (t) onToken(Number(t.dataset.i));
  });
  return (game, movable) => {
    const cells = new Map();
    for (const color of game.colors) {
      game.tokens[color].forEach((p, i) => {
        const key = `${color}-${i}`;
        let t = tokens.get(key);
        if (!t) {
          t = document.createElement("button");
          t.type = "button";
          t.className = "token";
          t.dataset.i = i;
          t.style.setProperty("--c", HEX[color]);
          t.setAttribute("aria-label", `${color} token ${i + 1}`);
          layer.append(t);
          tokens.set(key, t);
        }
        const [r, c] = place(color, p, i);
        const can = color === game.turn && movable.includes(i);
        t.classList.toggle("can", can);
        t.disabled = !can;
        const cell = `${r},${c}`;
        if (!cells.has(cell)) cells.set(cell, []);
        cells.get(cell).push({ t, r, c, can });
      });
    }
    // Fan out tokens that share a square, movable ones on top.
    for (const list of cells.values()) {
      list.forEach(({ t, r, c, can }, n) => {
        const shift = list.length > 1 ? (n - (list.length - 1) / 2) * Math.min(0.28, 0.6 / list.length) : 0;
        t.style.left = `${((c + shift) / 15) * 100}%`;
        t.style.top = `${(r / 15) * 100}%`;
        t.style.zIndex = can ? 10 + n : n;
      });
    }
  };
}
