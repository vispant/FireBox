import {
  PoseLandmarker,
  FilesetResolver,
} from "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.0.1/vision_bundle.mjs";
import { createCatchGame } from "./catchGame.js?v=20";
import { createFighterGame } from "./fighterGame.js?v=18";
import { createGoalkeeperGame } from "./goalkeeperGame.js?v=7";
import { createPenaltyKicksGame } from "./penaltyKicksGame.js?v=6";
import { createPersonSegmenter } from "./segmentation.js?v=3";
import { signUp, signIn, signOut, getCurrentUser, fetchCountry, supabase } from "./auth.js?v=1";
import { TURNSTILE_SITE_KEY, SUPABASE_URL, SUPABASE_ANON_KEY } from "./config.js?v=1";
import { enableSupersampling } from "./renderScale.js?v=1";
import { createPostProcessor } from "./shaderPost.js?v=4";
import { createEmberAnteGame } from "./emberAnte.js?v=8";
import { createBlasterRushGame } from "./blasterGame.js?v=2";
import { createNovaStrikeGame } from "./novaStrike.js?v=3";
import { createUnderstoryGame } from "./understoryGame.js?v=5";

const video = document.getElementById("webcam");
const canvas = document.getElementById("output");
// alpha:false lets the browser skip per-pixel alpha compositing (the output
// canvas always paints a full opaque background first, so it never needs
// it). desynchronized:true was here too (a hint to present frames without
// waiting on the normal compositor queue) but it's a known source of
// blank/black canvas rendering on some GPU/driver combinations -- including,
// per a real bug report, every canvas-based game on a Chromebook -- so it's
// not worth the marginal latency win.
const ctx = canvas.getContext("2d", { alpha: false });
const postCanvas = document.getElementById("post-canvas");
const threeCanvas = document.getElementById("three-canvas");
const fxCanvas = document.getElementById("fx-canvas");
const fxCtx = fxCanvas.getContext("2d");
enableSupersampling(canvas, ctx);
enableSupersampling(fxCanvas, fxCtx);
// Shader post-process (bloom, colour grading, chromatic aberration, grain):
// re-renders whatever `canvas` just drew onto `postCanvas`, which sits right
// on top of it, every frame -- every game gets this for free, no game file
// needs any changes. Falls back to leaving `canvas` visible directly if
// WebGL isn't available.
const postProcessor = createPostProcessor(canvas, postCanvas);
const hud = document.getElementById("hud");
const hudLeft = document.getElementById("hudLeft");
const hudRight = document.getElementById("hudRight");
const pauseBtn = document.getElementById("pauseBtn");
const overlay = document.getElementById("overlay");
const errorBanner = document.getElementById("errorBanner");

// Visible crash reporting: if anything throws, show it on-screen instead of
// only in the console -- some devices (managed Chromebooks especially) make
// DevTools hard or impossible to reach, so this is often the only way a real
// bug is ever diagnosable at all.
function reportError(label, err) {
  const msg = `[${label}] ${err && err.stack ? err.stack : err}`;
  console.error(msg);
  errorBanner.textContent = errorBanner.classList.contains("hidden")
    ? msg
    : errorBanner.textContent + "\n\n" + msg;
  errorBanner.classList.remove("hidden");
}
window.addEventListener("error", (e) => reportError("uncaught error", e.error || e.message));
window.addEventListener("unhandledrejection", (e) => reportError("unhandled promise rejection", e.reason));

let poseLandmarker = null;
let lastVideoTime = -1;
let lastFrameTime = 0;
// Cap the game loop at 60fps instead of letting it run uncapped on high
// refresh-rate displays (120/144/240Hz) -- rAF still fires at the display's
// native rate, this just skips doing any work on the frames in between.
const TARGET_FRAME_MS = 1000 / 60;
// Adaptive quality: if a device can't sustain a smooth frame rate with the
// post-process shader on, drop it automatically rather than leave gameplay
// janky. Judged on a rolling window so one slow frame (asset load, GC pause)
// doesn't trip it.
let postFrameTimes = [];
let postDisabled = false;
let latestLandmarks = null;

let currentStream = null;
let availableCameras = [];
let activeDeviceId = null;
let selectedBgTheme = "arena";
const personSegmenter = createPersonSegmenter();

const BG_THEMES = [
  { value: "arena", label: "Fighting Arena" },
  { value: "desert", label: "Desert" },
  { value: "city", label: "City" },
  { value: "battlefield", label: "Battlefield" },
];

function bgSelectRowHtml() {
  return `
    <div class="selectRow">
      <label for="bgSelect">Fist Fighter background:</label>
      <select id="bgSelect">
        ${BG_THEMES.map((t) => `<option value="${t.value}">${t.label}</option>`).join("")}
      </select>
    </div>
  `;
}

function wireBgSelect() {
  const bgSelect = document.getElementById("bgSelect");
  if (!bgSelect) return;
  bgSelect.value = selectedBgTheme;
  bgSelect.addEventListener("change", (e) => {
    selectedBgTheme = e.target.value;
  });
}

let screen = "loading"; // loading | auth | hub | menu | lobby | playing | paused | gameover
let activeGame = null;
let activeGameCategory = "camera"; // "camera" | "normal" -- which picker screen to return to
let currentUser = null;
let turnstileWidgetId = null;
let modelsReady = false;
let predictLoopStarted = false;

function escapeHtml(str) {
  return String(str).replace(/[&<>"']/g, (c) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  }[c]));
}

function waitForTurnstile(cb, attempts = 0) {
  if (window.turnstile) {
    cb();
  } else if (attempts < 100) {
    setTimeout(() => waitForTurnstile(cb, attempts + 1), 100);
  }
}

// Camera games (webcam pose-tracking) -- use the shared canvas reset/update/draw loop.
const games = [
  createCatchGame({ canvas, ctx, video }),
  createFighterGame({ canvas, ctx, video, threeCanvas, fxCanvas, fxCtx }),
  createGoalkeeperGame({ canvas, ctx }),
  createPenaltyKicksGame({ canvas, ctx, getPlayerName }),
];
function getPlayerName() {
  return currentUser?.user_metadata?.name || currentUser?.email || "Guest";
}

// Normal games (keyboard/mouse, no camera) -- use the exact same shared
// canvas reset/update/draw loop as the camera games above; predictFrame()
// only touches the camera-specific branches when a game asks for them.
const normalGames = [
  createBlasterRushGame({ canvas, ctx }),
  createNovaStrikeGame({ canvas, threeCanvas, fxCanvas, fxCtx }),
  createUnderstoryGame({ canvas, ctx }),
];

// Full standalone web apps (built elsewhere, e.g. Google AI Studio) that run
// via <iframe> instead of any in-repo game code.
const webGames = [
  {
    id: "firebox-chess",
    title: "FireBox Chess",
    description: "Play the AI with a coach, or play friends online with spectators and chat.",
    thumbnail: "Asset/firebox_chess_Thumbnail.png",
    url: "chess/index.html",
  },
  {
    id: "firebox-ludo",
    title: "FireBox Ludo",
    description: "Race your four tokens home against the computer or friends.",
    thumbnail: "Asset/cards/ludo.svg",
    url: "ludo/index.html",
  },
];

// Built-in apps that, like webGames, mount their own DOM/CSS UI directly
// into #overlay for their whole lifetime instead of a shared canvas loop
// (see playAppGame()).
const appGames = [createEmberAnteGame()];

// Picks a canvas/camera resolution matching this device's actual viewport shape
// (instead of always requesting/using a fixed 960x540 landscape frame), so
// object-fit:cover on the outer canvas doesn't have to crop away most of a
// portrait phone screen. Baseline stays 960x540 for a typical laptop window —
// this only changes behavior when the real aspect ratio differs meaningfully.
function computeViewportResolution() {
  const aspect = window.innerWidth / window.innerHeight;
  const BASE = 540;
  const MAX_DIM = 1280;
  let width, height;
  if (aspect >= 1) {
    height = BASE;
    width = Math.round(BASE * aspect);
    if (width > MAX_DIM) {
      width = MAX_DIM;
      height = Math.round(MAX_DIM / aspect);
    }
  } else {
    width = BASE;
    height = Math.round(BASE / aspect);
    if (height > MAX_DIM) {
      height = MAX_DIM;
      width = Math.round(MAX_DIM * aspect);
    }
  }
  return { width, height };
}

function setScreen(next) {
  screen = next;
  // Menu-style screens get a solid dark-blue backdrop so the webcam/game canvas never shows through.
  overlay.classList.toggle("solid", ["loading", "auth", "hub", "menu"].includes(next));
  hud.classList.toggle("hidden", screen !== "playing");
}

async function setupCamera(deviceId) {
  if (currentStream) {
    currentStream.getTracks().forEach((t) => t.stop());
  }

  const res = computeViewportResolution();
  const videoConstraints = { width: res.width, height: res.height };
  if (deviceId) videoConstraints.deviceId = { exact: deviceId };
  else videoConstraints.facingMode = { ideal: "user" };

  const stream = await navigator.mediaDevices.getUserMedia({
    video: videoConstraints,
    audio: false,
  });
  currentStream = stream;
  video.srcObject = stream;
  await new Promise((resolve) => {
    video.onloadedmetadata = () => {
      video.play();
      resolve();
    };
  });
  canvas.width = video.videoWidth;
  canvas.height = video.videoHeight;
  threeCanvas.width = canvas.width;
  threeCanvas.height = canvas.height;
  fxCanvas.width = canvas.width;
  fxCanvas.height = canvas.height;
}

async function refreshCameraList(preferredDeviceId) {
  const devices = await navigator.mediaDevices.enumerateDevices();
  availableCameras = devices.filter((d) => d.kind === "videoinput");

  let selected = preferredDeviceId;
  if (!selected) {
    const logitech = availableCameras.find((c) => /logitech/i.test(c.label));
    selected = logitech ? logitech.deviceId : availableCameras[0]?.deviceId;
  }
  activeDeviceId = selected;
  return selected;
}

async function setupPoseLandmarker() {
  const vision = await FilesetResolver.forVisionTasks(
    "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.0.1/wasm"
  );
  const modelAssetPath =
    "https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/latest/pose_landmarker_lite.task";

  try {
    poseLandmarker = await PoseLandmarker.createFromOptions(vision, {
      baseOptions: { modelAssetPath, delegate: "GPU" },
      runningMode: "VIDEO",
      numPoses: 1,
    });
  } catch (err) {
    console.warn("GPU delegate unavailable, falling back to CPU.", err);
    poseLandmarker = await PoseLandmarker.createFromOptions(vision, {
      baseOptions: { modelAssetPath, delegate: "CPU" },
      runningMode: "VIDEO",
      numPoses: 1,
    });
  }
}

function drawCameraBackground() {
  ctx.save();
  ctx.translate(canvas.width, 0);
  ctx.scale(-1, 1);
  ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
  ctx.restore();

  ctx.fillStyle = "rgba(0, 0, 0, 0.15)";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
}

function updateHud() {
  const info = activeGame.getHud();
  hudLeft.textContent = info.left;
  hudRight.textContent = info.right;
}

function predict() {
  const frameNow = performance.now();
  if (lastFrameTime && frameNow - lastFrameTime < TARGET_FRAME_MS - 1) {
    requestAnimationFrame(predict);
    return;
  }

  // If anything below throws, the loop must not silently die -- that would
  // freeze the canvas on whatever it last painted (often nothing, i.e. a
  // permanently black screen) while the HUD keeps working fine since it's a
  // separate DOM layer. Keep retrying every frame and surface the error
  // on-screen instead.
  try {
    predictFrame();
  } catch (err) {
    reportError("predict() frame", err);
  }
  requestAnimationFrame(predict);
}

function predictFrame() {
  if (poseLandmarker && video.readyState >= 2 && video.currentTime !== lastVideoTime) {
    lastVideoTime = video.currentTime;
    const result = poseLandmarker.detectForVideo(video, performance.now());
    latestLandmarks = result.landmarks && result.landmarks[0] ? result.landmarks[0] : null;
  }

  const now = performance.now();
  const dt = lastFrameTime ? now - lastFrameTime : 16;
  lastFrameTime = now;

  if (video.readyState >= 2) {
    if (activeGame && activeGame.drawBackground && screen !== "menu" && screen !== "loading") {
      let cutout = null;
      if (activeGame.needsPersonCutout && personSegmenter.isReady()) {
        personSegmenter.update(video, performance.now());
        cutout = personSegmenter.getPersonCutout(video, canvas.width, canvas.height);
      }
      activeGame.drawBackground(video, cutout, selectedBgTheme);
    } else {
      drawCameraBackground();
    }
  }

  if (screen === "playing" && activeGame) {
    activeGame.update(dt, latestLandmarks);
    if (activeGame.draw3D) activeGame.draw3D();
    activeGame.draw(latestLandmarks);
    updateHud();
    if (activeGame.isOver()) {
      endGameSession();
      setScreen("gameover");
      overlay.classList.remove("hidden");
      renderGameOver(activeGame.getOverResult());
    }
  } else if (screen === "paused" && activeGame) {
    if (activeGame.draw3D) activeGame.draw3D();
    activeGame.draw(latestLandmarks);
  }

  if (!postDisabled) {
    postProcessor.render();
    postFrameTimes.push(dt);
    if (postFrameTimes.length > 90) postFrameTimes.shift();
    if (postFrameTimes.length === 90) {
      const avg = postFrameTimes.reduce((a, b) => a + b, 0) / postFrameTimes.length;
      if (avg > 42) {
        postDisabled = true;
        postCanvas.classList.add("hidden");
        console.warn("Post-process shader disabled automatically: this device can't sustain a smooth frame rate with it on.");
      }
    }
  }
}

function populateCameraSelect(selectEl) {
  selectEl.innerHTML = "";
  availableCameras.forEach((cam, i) => {
    const opt = document.createElement("option");
    opt.value = cam.deviceId;
    opt.textContent = cam.label || `Camera ${i + 1}`;
    selectEl.appendChild(opt);
  });
  if (activeDeviceId) selectEl.value = activeDeviceId;
}

function renderAuth(mode = "signup") {
  const turnstileConfigured = TURNSTILE_SITE_KEY && TURNSTILE_SITE_KEY !== "REPLACE_WITH_TURNSTILE_SITE_KEY";

  overlay.innerHTML = `
    <h1>FireBox</h1>
    <p>Sign up to save your progress and get on the leaderboard — or jump straight in as a guest.</p>
    <form id="authForm" class="auth-form">
      ${mode === "signup" ? `<input type="text" id="authName" placeholder="Your name" required />` : ""}
      <input type="email" id="authEmail" placeholder="Email" required />
      <input type="password" id="authPassword" placeholder="Password" required minlength="6" />
      ${turnstileConfigured ? `<div id="turnstileBox" class="turnstile-box"></div>` : ""}
      <button type="submit">${mode === "signup" ? "Sign Up" : "Sign In"}</button>
    </form>
    <button class="auth-toggle" type="button" data-action="auth-mode" data-mode="${
      mode === "signup" ? "signin" : "signup"
    }">${mode === "signup" ? "Already have an account? Sign In" : "New here? Sign Up"}</button>
    <button class="secondary" data-action="continue-guest">Continue as Guest</button>
    <p id="authStatus"></p>
  `;

  let captchaToken = null;
  if (turnstileConfigured) {
    waitForTurnstile(() => {
      turnstileWidgetId = window.turnstile.render("#turnstileBox", {
        sitekey: TURNSTILE_SITE_KEY,
        callback: (token) => {
          captchaToken = token;
        },
        "expired-callback": () => {
          captchaToken = null;
        },
      });
    });
  }

  const form = document.getElementById("authForm");
  const statusEl = document.getElementById("authStatus");
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (turnstileConfigured && !captchaToken) {
      statusEl.textContent = "Please complete the verification check.";
      statusEl.style.color = "#ef4444";
      return;
    }
    const email = document.getElementById("authEmail").value.trim();
    const password = document.getElementById("authPassword").value;
    statusEl.style.color = "#94a3b8";
    statusEl.textContent = mode === "signup" ? "Creating account..." : "Signing in...";
    const done = window.fireBoxUI.busy(form.querySelector('[type="submit"]'));
    try {
      if (mode === "signup") {
        const name = document.getElementById("authName").value.trim();
        const country = await fetchCountry();
        const result = await signUp({ email, password, name, captchaToken, country });
        if (!result.session) {
          statusEl.style.color = "#4ade80";
          statusEl.textContent = "Account created! Check your email to confirm, then sign in.";
          renderAuth("signin");
          return;
        }
        currentUser = result.user;
      } else {
        const result = await signIn({ email, password, captchaToken });
        currentUser = result.user;
      }
      showHub();
    } catch (err) {
      statusEl.style.color = "#ef4444";
      statusEl.textContent = err.message || "Something went wrong.";
      if (window.turnstile && turnstileWidgetId != null) window.turnstile.reset(turnstileWidgetId);
      captchaToken = null;
    } finally {
      done();
    }
  });
}

function showAuth() {
  setScreen("auth");
  overlay.classList.remove("hidden");
  threeCanvas.classList.add("hidden");
  fxCanvas.classList.add("hidden");
  renderAuth("signup");
}

// The signed-in player's card at the top of the home screen.
function profileCard() {
  const name = (currentUser.user_metadata?.name || currentUser.email || "Player").trim();
  return `<div class="profile-card">
    <span class="profile-avatar" aria-hidden="true">${escapeHtml((Array.from(name)[0] || "P").toUpperCase())}</span>
    <span class="profile-text"><span class="profile-hello">Welcome back</span><strong class="profile-name">${escapeHtml(name)}</strong></span>
    <button class="profile-out" type="button" data-action="sign-out">Sign Out</button>
  </div>`;
}

function renderHub() {
  overlay.scrollTop = 0;
  overlay.innerHTML = `
    <h1>FireBox</h1>
    ${currentUser ? profileCard() : ""}
    <p>Pick a game.</p>
    <div class="game-grid bento">
      ${webGames
        .map(
          (g) => `
        <button class="game-card" data-action="open-web-game" data-web-id="${g.id}">
          ${g.thumbnail ? `<img class="card-thumb" src="${g.thumbnail}" alt="" />` : ""}
          <div class="card-body">
            <strong>${escapeHtml(g.title)}</strong>
            <span>${escapeHtml(g.description)}</span>
          </div>
        </button>`
        )
        .join("")}
      <button class="game-card" data-action="open-camera-games">
        <img class="card-thumb" src="Asset/cards/camera.svg" alt="" />
        <div class="card-body">
          <strong>📷 Camera Games</strong>
          <span>Motion-tracking games that use your webcam. We'll only ask for camera access once you open this.</span>
        </div>
      </button>
      <button class="game-card" data-action="open-normal-games">
        <img class="card-thumb" src="Asset/cards/normal.svg" alt="" />
        <div class="card-body">
          <strong>🎮 Normal Games</strong>
          <span>Keyboard, mouse, or touch -- no camera needed.</span>
        </div>
      </button>
      ${appGames
        .map(
          (g) => `
        <button class="game-card" data-action="open-app-game" data-app-id="${g.id}">
          ${g.thumbnail ? `<img class="card-thumb" src="${g.thumbnail}" alt="" />` : ""}
          <div class="card-body">
            <strong>${escapeHtml(g.title)}</strong>
            <span>${escapeHtml(g.description)}</span>
          </div>
        </button>`
        )
        .join("")}
    </div>
  `;
}

// Full standalone apps (e.g. Google AI Studio builds) don't use the shared
// canvas game loop, so this skips reset/update/draw entirely and just shows
// the app in an iframe. Launched from a card on the hub.
function playWebGame(id) {
  const webGame = webGames.find((g) => g.id === id);
  if (!webGame) return;
  activeGame = null;
  // FireBox Chess and Ludo record their own games, so don't count the visit twice.
  if (!["firebox-chess", "firebox-ludo"].includes(webGame.id)) beginGameSession(webGame.id);
  else endGameSession();
  setScreen("menu");
  overlay.classList.remove("hidden");
  overlay.innerHTML = `
    <div style="display:flex;align-items:center;gap:12px;width:100%;max-width:1100px;">
      <button class="auth-toggle" type="button" data-action="back-to-hub">← Back</button>
      <h1 style="margin:0;font-size:1.4rem;flex:1;text-align:left;">${escapeHtml(webGame.title)}</h1>
    </div>
    <iframe
      src="${webGame.url}"
      title="${escapeHtml(webGame.title)}"
      style="width:100%;max-width:1100px;flex:1;min-height:0;border:1px solid #334155;border-radius:12px;background:#0f172a;"
      allow="fullscreen; clipboard-write"
    ></iframe>
  `;
}

let activeAppUnmount = null;

// Built-in apps (see appGames above): like playWebGame, this skips
// reset/update/draw entirely, but mounts the app's own DOM UI directly into
// #overlay instead of an <iframe> src.
function playAppGame(id) {
  const appGame = appGames.find((g) => g.id === id);
  if (!appGame) return;
  if (activeAppUnmount) {
    activeAppUnmount();
    activeAppUnmount = null;
  }
  activeGame = null;
  beginGameSession(appGame.id);
  setScreen("menu");
  overlay.classList.remove("hidden");
  activeAppUnmount = appGame.mount(overlay, {
    onExit: () => {
      if (activeAppUnmount) {
        activeAppUnmount();
        activeAppUnmount = null;
      }
      endGameSession();
      showHub();
    },
  });
}

function showHub() {
  setScreen("hub");
  overlay.classList.remove("hidden");
  threeCanvas.classList.add("hidden");
  fxCanvas.classList.add("hidden");
  renderHub();
}

function ensurePredictLoop() {
  if (!predictLoopStarted) {
    predictLoopStarted = true;
    requestAnimationFrame(predict);
  }
}

async function startCameraGames() {
  setScreen("loading");
  overlay.innerHTML = `<h1>Camera Games</h1><p id="status">Requesting camera access...</p>`;
  try {
    if (!currentStream) {
      await setupCamera();
      const preferred = await refreshCameraList(activeDeviceId);
      if (preferred) await setupCamera(preferred);
    }

    if (!modelsReady) {
      document.getElementById("status").textContent = "Loading pose model...";
      await setupPoseLandmarker();

      document.getElementById("status").textContent = "Loading background removal...";
      try {
        await personSegmenter.init();
      } catch (err) {
        console.warn("Person segmentation unavailable, backgrounds will use the plain camera view instead.", err);
      }
      modelsReady = true;
    }

    ensurePredictLoop();
    showMenu();
  } catch (err) {
    console.error(err);
    overlay.innerHTML = `<h1>Camera Games</h1><p>Could not start camera or model: ${err.message} (check camera permissions, that no other app is using the camera, and that you're on http://localhost or https).</p><button class="secondary" data-action="back-to-hub">Back</button>`;
  }
}

// Normal games never need the camera/pose model, so this just starts the
// shared render loop directly and shows the picker -- no permission prompt,
// no loading screen. Camera games get their canvas's logical resolution set
// from the live video feed (see setupCamera()); normal games have no video,
// so without this the canvas would stay at the browser's default 300x150
// backing size (just CSS-stretched, soft) for the whole session -- set it
// from the viewport instead, same aspect-matching math the camera uses.
function startNormalGames() {
  const res = computeViewportResolution();
  canvas.width = res.width;
  canvas.height = res.height;
  ensurePredictLoop();
  setScreen("menu");
  overlay.classList.remove("hidden");
  renderNormalMenu();
}

function renderNormalMenu() {
  overlay.scrollTop = 0;
  overlay.innerHTML = `
    <h1>Normal Games</h1>
    <button class="auth-toggle" type="button" data-action="back-to-hub">← Back</button>
    <p>Pick a game. Works with keyboard, mouse, or touch.</p>
    <div class="game-grid">
      ${normalGames
        .map(
          (g) => `
        <button class="game-card" data-action="select-game" data-game-id="${g.id}">
          ${g.thumbnail ? `<img class="card-thumb" src="${g.thumbnail}" alt="" />` : ""}
          <div class="card-body">
            <strong>${g.title}</strong>
            <span>${g.description}</span>
          </div>
        </button>`
        )
        .join("")}
    </div>
  `;
}

function exitToHub() {
  if (currentStream) {
    currentStream.getTracks().forEach((t) => t.stop());
    currentStream = null;
  }
  showHub();
}

function renderMenu() {
  overlay.scrollTop = 0;
  overlay.innerHTML = `
    <h1>Camera Games</h1>
    <button class="auth-toggle" type="button" data-action="back-to-hub">← Back</button>
    <p>Pick a game. Stand back so your whole body is in view — Fist Fighter tracks your feet too.</p>
    <div class="selectRow">
      <label for="cameraSelect">Camera:</label>
      <select id="cameraSelect"></select>
    </div>
    <div class="game-grid">
      ${games
        .map(
          (g) => `
        <button class="game-card" data-action="select-game" data-game-id="${g.id}">
          ${g.thumbnail ? `<img class="card-thumb" src="${g.thumbnail}" alt="" />` : ""}
          <div class="card-body">
            <strong>${g.title}</strong>
            <span>${g.description}</span>
          </div>
        </button>`
        )
        .join("")}
    </div>
    <button class="secondary" data-action="reset-progress">Reset Fist Fighter Progress</button>
    <button class="secondary" data-action="test-sound">🔊 Test Sound</button>
    <p id="soundStatus"></p>
  `;

  const cameraSelect = document.getElementById("cameraSelect");
  populateCameraSelect(cameraSelect);
  cameraSelect.addEventListener("change", async (e) => {
    const id = e.target.value;
    try {
      await setupCamera(id);
      activeDeviceId = id;
    } catch (err) {
      console.error(err);
    }
  });
}

function renderPauseMenu() {
  const info = activeGame.getPauseInfo ? activeGame.getPauseInfo() : null;
  overlay.innerHTML = `
    <h1>⏸️ Paused</h1>
    ${
      info
        ? `<p>Coins: ${info.coins}</p>
           <div class="upgrade-list">
             ${info.options
               .map(
                 (o) => `
               <button data-action="upgrade" data-upgrade-id="${o.id}" ${
                   info.coins < o.cost ? "disabled" : ""
                 }>${o.label} — ${o.cost} coins</button>`
               )
               .join("")}
           </div>`
        : `<p>Take a breather.</p>`
    }
    ${activeGame.drawBackground ? bgSelectRowHtml() : ""}
    <button data-action="resume">Resume</button>
    <button class="secondary" data-action="quit">Quit to Menu</button>
    ${
      activeGame.resetProgress
        ? `<button class="secondary" data-action="reset-progress">Reset Fist Fighter Progress</button>`
        : ""
    }
  `;
  wireBgSelect();
}

function renderResetConfirm() {
  overlay.innerHTML = `
    <h1>Reset Progress?</h1>
    <p>This permanently deletes your Fist Fighter coins, upgrades, and stage progress. This can't be undone.</p>
    <button data-action="confirm-reset">Yes, Reset Everything</button>
    <button class="secondary" data-action="cancel-reset">Cancel</button>
  `;
}

function renderGameOver(result) {
  const isBest = /new best/i.test(result.message);
  const isWin = !isBest && /\b(won|victory|winner)\b/i.test(result.title + " " + result.message);
  const icon = isBest ? "🏆" : isWin ? "🎉" : "🏁";
  overlay.innerHTML = `
    <div class="result-card${isBest ? " is-best" : ""}">
      <span class="result-icon">${icon}</span>
      <h1>${result.title}</h1>
      <p>${result.message}</p>
    </div>
    <button data-action="retry">Play Again</button>
    <button class="secondary" data-action="quit">Back to Menu</button>
  `;
}

let sessionRowId = null;
let sessionStartedAt = null;
const GUEST_ID_KEY = "fireBox.guestId.v1";

function getGuestId() {
  try {
    let id = localStorage.getItem(GUEST_ID_KEY);
    if (!id) {
      id = crypto.randomUUID();
      localStorage.setItem(GUEST_ID_KEY, id);
    }
    return id;
  } catch {
    return null;
  }
}

async function beginGameSession(gameId) {
  await endGameSession();
  sessionStartedAt = Date.now();
  try {
    const { data } = await supabase
      .from("game_sessions")
      .insert({
        user_id: currentUser?.id ?? null,
        guest_id: getGuestId(),
        game_id: gameId,
        started_at: new Date(sessionStartedAt).toISOString(),
      })
      .select("id")
      .single();
    sessionRowId = data?.id ?? null;
  } catch (err) {
    console.warn("Could not record game session start.", err);
    sessionRowId = null;
  }
}

async function endGameSession() {
  if (!sessionRowId) {
    sessionStartedAt = null;
    return;
  }
  const rowId = sessionRowId;
  const durationSeconds = Math.round((Date.now() - sessionStartedAt) / 1000);
  sessionRowId = null;
  sessionStartedAt = null;
  try {
    await supabase
      .from("game_sessions")
      .update({ ended_at: new Date().toISOString(), duration_seconds: durationSeconds })
      .eq("id", rowId);
  } catch (err) {
    console.warn("Could not record game session end.", err);
  }
}

// Covers the one real gap in session tracking: a player closing the tab,
// hitting refresh, or navigating away mid-game never runs the normal
// quit flow, so endGameSession() above never fires and the row is stuck
// with a null ended_at/duration_seconds forever. A regular fetch (or the
// supabase-js client, which uses one) can get cancelled the instant the
// page starts unloading — `keepalive: true` is the browser-native way to
// let a request survive that, so this is a plain fetch straight to the
// REST endpoint rather than going through the supabase-js client.
function endGameSessionOnUnload() {
  if (!sessionRowId) return;
  const durationSeconds = Math.round((Date.now() - sessionStartedAt) / 1000);
  const url = `${SUPABASE_URL}/rest/v1/game_sessions?id=eq.${sessionRowId}`;
  try {
    fetch(url, {
      method: "PATCH",
      headers: {
        apikey: SUPABASE_ANON_KEY,
        Authorization: `Bearer ${SUPABASE_ANON_KEY}`,
        "Content-Type": "application/json",
        Prefer: "return=minimal",
      },
      body: JSON.stringify({ ended_at: new Date().toISOString(), duration_seconds: durationSeconds }),
      keepalive: true,
    }).catch(() => {});
  } catch {}
  sessionRowId = null;
  sessionStartedAt = null;
}
window.addEventListener("pagehide", endGameSessionOnUnload);

function enterPlaying() {
  beginGameSession(activeGame.id);
  setScreen("playing");
  overlay.classList.add("hidden");
  threeCanvas.classList.toggle("hidden", !activeGame.draw3D);
  fxCanvas.classList.toggle("hidden", !activeGame.draw3D);
}

function startGame(gameId) {
  const normalMatch = normalGames.find((g) => g.id === gameId);
  activeGame = normalMatch || games.find((g) => g.id === gameId);
  activeGameCategory = normalMatch ? "normal" : "camera";
  if (!activeGame) return;
  if (activeGame.primeAudio) activeGame.primeAudio();
  if (activeGame.needsLobby) {
    setScreen("lobby");
    overlay.classList.remove("hidden");
    activeGame.renderLobby(overlay, {
      onReady: () => {
        activeGame.reset();
        enterPlaying();
      },
      onCancel: showMenu,
    });
    return;
  }
  activeGame.reset();
  enterPlaying();
}

function showMenu() {
  endGameSession();
  if (activeGame && activeGame.save) activeGame.save();
  activeGame = null;
  setScreen("menu");
  overlay.classList.remove("hidden");
  threeCanvas.classList.add("hidden");
  fxCanvas.classList.add("hidden");
  if (activeGameCategory === "normal") {
    renderNormalMenu();
  } else {
    renderMenu();
  }
}

function togglePause() {
  if (screen === "playing") {
    setScreen("paused");
    overlay.classList.remove("hidden");
    renderPauseMenu();
  } else if (screen === "paused") {
    setScreen("playing");
    overlay.classList.add("hidden");
  }
}

overlay.addEventListener("click", (e) => {
  const btn = e.target.closest("[data-action]");
  if (!btn) return;
  const action = btn.dataset.action;

  if (action === "auth-mode") {
    renderAuth(btn.dataset.mode);
  } else if (action === "continue-guest") {
    showHub();
  } else if (action === "sign-out") {
    signOut().then(() => {
      currentUser = null;
      showAuth();
    });
  } else if (action === "open-camera-games") {
    startCameraGames();
  } else if (action === "open-normal-games") {
    startNormalGames();
  } else if (action === "open-web-game") {
    playWebGame(btn.dataset.webId);
  } else if (action === "open-app-game") {
    playAppGame(btn.dataset.appId);
  } else if (action === "back-to-hub") {
    exitToHub();
  } else if (action === "select-game") {
    startGame(btn.dataset.gameId);
  } else if (action === "resume") {
    togglePause();
  } else if (action === "quit") {
    showMenu();
  } else if (action === "retry") {
    startGame(activeGame.id);
  } else if (action === "upgrade") {
    if (activeGame.applyUpgrade(btn.dataset.upgradeId)) {
      renderPauseMenu();
    }
  } else if (action === "reset-progress") {
    renderResetConfirm();
  } else if (action === "confirm-reset") {
    const fighter = games.find((g) => g.id === "fighter");
    if (fighter && fighter.resetProgress) fighter.resetProgress();
    showMenu();
  } else if (action === "cancel-reset") {
    if (screen === "paused") {
      renderPauseMenu();
    } else {
      renderMenu();
    }
  } else if (action === "test-sound") {
    const fighter = games.find((g) => g.id === "fighter");
    const statusEl = document.getElementById("soundStatus");
    if (fighter && fighter.testSound && statusEl) {
      statusEl.style.color = "#94a3b8";
      statusEl.textContent = "Testing...";
      fighter.testSound((ok, msg) => {
        statusEl.textContent = (ok ? "✅ " : "❌ ") + msg;
        statusEl.style.color = ok ? "#4ade80" : "#ef4444";
      });
    }
  }
});

pauseBtn.addEventListener("click", togglePause);
window.addEventListener("keydown", (e) => {
  if (e.key === "p" || e.key === "P" || e.key === "Escape") {
    if (screen === "playing" || screen === "paused") togglePause();
  }
});

async function init() {
  try {
    overlay.innerHTML = `<h1>FireBox</h1><p id="status">Checking sign-in...</p>`;
    currentUser = await getCurrentUser();
    if (currentUser) {
      showHub();
    } else {
      showAuth();
    }
  } catch (err) {
    console.error(err);
    overlay.innerHTML = `<h1>FireBox</h1><p>Could not start: ${err.message}</p>`;
  }
}

init();
