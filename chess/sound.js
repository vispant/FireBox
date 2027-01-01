let ctx = null;
export const sound = { enabled: localStorage.getItem("fireBox.chess.sound") !== "off" };

function tone(freq, dur, type = "triangle", gain = 0.12, delay = 0) {
  if (!sound.enabled) return;
  ctx = ctx || new (window.AudioContext || window.webkitAudioContext)();
  const t = ctx.currentTime + delay;
  const o = ctx.createOscillator(), g = ctx.createGain();
  o.type = type;
  o.frequency.setValueAtTime(freq, t);
  g.gain.setValueAtTime(gain, t);
  g.gain.exponentialRampToValueAtTime(0.001, t + dur);
  o.connect(g).connect(ctx.destination);
  o.start(t);
  o.stop(t + dur);
}

export function playMoveSound(san) {
  if (san.includes("#")) return playEndSound();
  if (san.includes("x")) { tone(150, 0.14, "square", 0.08); tone(90, 0.16); }
  else tone(220, 0.09);
  if (san.includes("+")) tone(660, 0.18, "sine", 0.1, 0.08);
}
export function playEndSound() { [392, 494, 587, 784].forEach((f, i) => tone(f, 0.28, "sine", 0.1, i * 0.11)); }
export function playChatSound() { tone(880, 0.08, "sine", 0.05); }
