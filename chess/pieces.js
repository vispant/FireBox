// Original FireBox chess set, drawn as inline SVG (no third-party artwork).
const base = '<path d="M24 88h52a3 3 0 0 0 3-3v-3a5 5 0 0 0-5-5H26a5 5 0 0 0-5 5v3a3 3 0 0 0 3 3z"/><path d="M29 77l3-7h36l3 7z"/>';
const SHAPES = {
  p: '<path d="M33 70c2-12 9-17 11-27h12c2 10 9 15 11 27z"/><rect x="37" y="39" width="26" height="6" rx="3"/><circle cx="50" cy="28" r="12"/>',
  r: '<path d="M34 70l3-34h26l3 34z"/><path d="M29 18h9v7h8v-7h8v7h8v-7h9v15l-6 6H35l-6-6z"/>',
  n: '<path d="M32 70c0-14 8-19 14-27-5 3-9 7-15 8-6 1-10-6-6-11 7-8 12-14 14-22l5 7 5-10 5 10c14 6 20 20 18 34-1 5-4 8-4 11z"/><circle class="d" cx="47" cy="32" r="2.6"/><path class="l" d="M61 30c7 8 9 20 5 33"/>',
  b: '<path d="M36 70c4-7 7-10 8-15h12c1 5 4 8 8 15z"/><path d="M50 17c10 8 16 17 16 25 0 9-7 14-16 14s-16-5-16-14c0-8 6-17 16-25z"/><circle cx="50" cy="13" r="5"/><path class="l" d="M56 27L45 43"/>',
  q: '<path d="M34 70l-9-43 13 17 3-27 9 26 9-26 3 27 13-17-9 43z"/><circle cx="24" cy="24" r="5"/><circle cx="41" cy="15" r="5"/><circle cx="59" cy="15" r="5"/><circle cx="76" cy="24" r="5"/><path class="l" d="M36 63h28"/>',
  k: '<path d="M46 6h8v8h8v8h-8v12h-8V22h-8v-8h8z"/><path d="M34 70C22 58 22 37 37 35c7-1 11 3 13 7 2-4 6-8 13-7 15 2 15 23 3 35z"/><path class="l" d="M36 62c9-4 19-4 28 0"/>',
};

export function pieceSvg(color, type) {
  return `<svg class="pc pc-${color}" viewBox="0 0 100 100" aria-hidden="true"><g fill="url(#grad-${color})">${SHAPES[type]}${base}</g></svg>`;
}

export function installGradients() {
  const grad = (id, a, b) =>
    `<linearGradient id="${id}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient>`;
  document.body.insertAdjacentHTML(
    "afterbegin",
    `<svg width="0" height="0" style="position:absolute"><defs>${grad("grad-w", "#ffffff", "#d9cbb0")}${grad("grad-b", "#5a5f72", "#14161f")}</defs></svg>`
  );
}
