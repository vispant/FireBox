// Small interaction effects shared by the FireBox menus and FireBox Chess:
// hold-to-confirm buttons, button progress, and squashy toggles.
(() => {
  const HOLD_MS = 900;
  let held = null; // { button, timer }

  const cancel = () => {
    if (!held) return;
    clearTimeout(held.timer);
    held.button.classList.remove("fb-holding");
    held = null;
  };
  const start = (button) => {
    cancel();
    button.classList.add("fb-holding");
    held = { button, timer: setTimeout(() => {
      cancel();
      navigator.vibrate?.(40);
      button.dataset.held = "1";
      button.click();
      delete button.dataset.held;
    }, HOLD_MS) };
  };
  const target = (e) => e.target.closest?.("[data-hold]:not(:disabled)");

  document.addEventListener("pointerdown", (e) => { const b = target(e); if (b && e.button === 0) start(b); });
  for (const type of ["pointerup", "pointercancel"]) document.addEventListener(type, cancel);
  document.addEventListener("pointermove", (e) => {
    if (!held) return;
    const r = held.button.getBoundingClientRect();
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) cancel();
  });
  document.addEventListener("keydown", (e) => { const b = target(e); if (b && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); if (!e.repeat) start(b); } });
  document.addEventListener("keyup", cancel);
  document.addEventListener("contextmenu", (e) => { if (target(e)) e.preventDefault(); });
  // A plain tap does nothing. Screen readers, which can't hold, get a question instead.
  window.addEventListener("click", (e) => {
    const b = target(e);
    if (!b || b.dataset.held) return;
    if (e.detail === 0 && !held && confirm(b.dataset.hold || "Are you sure?")) return;
    e.preventDefault();
    e.stopImmediatePropagation();
  }, true);

  // Turns a button into a progress bar until the returned function is called.
  function busy(button) {
    if (!button) return () => {};
    button.classList.add("fb-busy");
    button.setAttribute("aria-busy", "true");
    button.disabled = true;
    return () => {
      button.classList.remove("fb-busy");
      button.removeAttribute("aria-busy");
      button.disabled = false;
    };
  }

  document.addEventListener("click", (e) => {
    const toggle = e.target.closest?.("[role=switch]");
    if (!toggle) return;
    toggle.classList.remove("fb-squash");
    void toggle.offsetWidth; // restart the animation
    toggle.classList.add("fb-squash");
  });

  // Grey placeholder rows shown while something loads.
  const skeleton = (rows = 3, tag = "li") =>
    Array.from({ length: rows }, (_, i) => `<${tag} class="fb-skel" aria-hidden="${i > 0}">${i ? "" : '<span class="fb-sr">Loading</span>'}<i></i><i></i></${tag}>`).join("");

  window.fireBoxUI = { busy, skeleton };
})();
