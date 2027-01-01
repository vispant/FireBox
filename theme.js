// Light / dark choice shared by the FireBox menus and FireBox Chess.
// Light is the default. Loaded in <head> so the page never flashes the wrong colours.
(() => {
  const KEY = "fireBox.mode";
  const root = document.documentElement;
  const read = () => { try { return localStorage.getItem(KEY) === "dark" ? "dark" : "light"; } catch { return "light"; } };
  const label = () => document.querySelectorAll("[data-ui-toggle]").forEach((b) => {
    b.textContent = "🌙 Dark";
    b.setAttribute("role", "switch");
    b.setAttribute("aria-checked", String(root.dataset.ui === "dark"));
  });
  const apply = (mode) => { root.dataset.ui = mode; label(); };
  apply(read());
  document.addEventListener("DOMContentLoaded", label);
  document.addEventListener("click", (e) => {
    if (!e.target.closest("[data-ui-toggle]")) return;
    const mode = root.dataset.ui === "dark" ? "light" : "dark";
    try { localStorage.setItem(KEY, mode); } catch { /* keep the choice for this page only */ }
    apply(mode);
  });
  // Keeps the chess frame and other tabs in step.
  window.addEventListener("storage", (e) => { if (e.key === KEY) apply(read()); });
})();
