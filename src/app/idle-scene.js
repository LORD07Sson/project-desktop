import { buildLand } from "./idle/idle-land.js";

const PREF_KEY = "project-idle-scene";
export const IDLE_CHOICES = [["off", "Выключен"], ["5", "5 мин"], ["10", "10 мин"], ["15", "15 мин"]];

export function idleSceneMinutes() {
  try { return localStorage.getItem(PREF_KEY) || "5"; } catch (_) { return "5"; }
}
export function setIdleSceneMinutes(value) {
  try { localStorage.setItem(PREF_KEY, value); } catch (_) { }
}


const MIN_QUALITY = 0.4;
const QUALITY_KEY = "project-idle-quality";
const SEASONS = ["winter", "spring", "summer", "autumn", "halloween"];

function isWeakGpu(gl) {
  const info = gl.getExtension("WEBGL_debug_renderer_info");
  const name = String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
  if (/nvidia|geforce|rtx|gtx|radeon (rx|pro)|arc/i.test(name)) return false;
  return /intel|uhd|iris|radeon(tm) graphics|radeon graphics|vega|swiftshader|llvmpipe|basic render/i.test(name);
}

function moonPhase(date = new Date()) {
  const days = (date.getTime() - Date.UTC(2000, 0, 6, 18, 14)) / 86400000;
  return ((days / 29.530588) % 1 + 1) % 1;
}
function currentSeason() {
  const season = document.documentElement.dataset.season;
  return SEASONS.includes(season) ? season : "summer";
}

function program(gl, vs, fs) {
  const make = (type, src) => {
    const s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
    return s;
  };
  const p = gl.createProgram();
  gl.attachShader(p, make(gl.VERTEX_SHADER, vs));
  gl.attachShader(p, make(gl.FRAGMENT_SHADER, fs));
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
  const u = {};
  const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
  for (let i = 0; i < n; i++) { const name = gl.getActiveUniform(p, i).name; u[name] = gl.getUniformLocation(p, name); }
  return { p, u };
}

let lastActive = Date.now();
let current = null;

const LIGHT = { winter: [7.5, 9, 16, 17.5], summer: [4, 6, 19.5, 21.5], spring: [5.5, 7.5, 18.5, 20], autumn: [6.5, 8, 17.5, 19], halloween: [7, 8.5, 16.5, 18] };
const hourNow = () => { const d = new Date(); return d.getHours() + d.getMinutes() / 60; };
function moodByClock(season) {
  const h = hourNow(), [first, morning, evening, dark] = LIGHT[season];
  return h < first || h >= dark ? "night" : h < morning || h >= evening ? "dusk" : "day";
}
const pad2 = n => String(n).padStart(2, "0");

function mediaPlaying() {
  return [...document.querySelectorAll("video, audio")].some(m => !m.paused && !m.ended && m.readyState > 2);
}

export function showIdleScene() {
  if (current) return;
  const season = currentSeason();
  const box = document.createElement("div");
  box.className = "idle-scene";
  box.innerHTML = `<canvas></canvas>
    <div class="idle-top"><b data-idle-clock></b><span data-idle-away></span><button type="button" class="idle-back" data-idle-back>Вернуться</button></div>
    <div class="idle-bottom">
      <div class="idle-seg" role="group"><button type="button" data-idle-mode="day">☀ День</button><button type="button" data-idle-mode="dusk"></button><button type="button" data-idle-mode="night">☾ Ночь</button></div>
      <span class="idle-hint">Проведите мышью по ${season === "winter" ? "снегу" : "траве"} · любая клавиша — назад</span>
    </div>`;
  document.body.appendChild(box);
  const canvas = box.querySelector("canvas");
  let scene;
  try { scene = buildLand(canvas, season, { program, moonPhase, isWeakGpu, minQuality: MIN_QUALITY }); } catch (error) { console.warn("Экран ожидания: WebGL не поднялся", error); }
  if (!scene) { box.remove(); return; }

  const since = lastActive;
  const morning = () => hourNow() >= 2 && hourNow() < 12;
  let goal = moodByClock(season), picked = false, dawn = morning(), mood = { from: goal, to: goal, k: 1, dawn };
  let cursor = null, lastHit = null, raf = 0, prev = window.performance.now(), t0 = prev;
  const clock = box.querySelector("[data-idle-clock]");
  const away = box.querySelector("[data-idle-away]");
  const syncMode = () => {
    box.querySelectorAll("[data-idle-mode]").forEach(b => b.classList.toggle("on", b.dataset.idleMode === goal));
    box.querySelector('[data-idle-mode="dusk"]').textContent = dawn ? "◓ Рассвет" : "◓ Закат";
  };
  const turnTo = name => {
    if (goal !== "dusk" && mood.to !== "dusk") dawn = morning();
    goal = name;
    syncMode();
    scene.load(name).catch(error => { console.warn("Экран ожидания: свет не загрузился", error); if (goal === name) { goal = mood.to; syncMode(); } });
  };
  const tickText = () => {
    const now = new Date();
    clock.textContent = `${pad2(now.getHours())}:${pad2(now.getMinutes())}`;
    away.textContent = `нет на месте ${Math.max(1, Math.round((Date.now() - since) / 60000))} мин`;
    const light = moodByClock(season);
    if (!picked && light !== goal) turnTo(light);
  };
  syncMode();
  tickText();
  const textTimer = setInterval(tickText, 15000);

  try { const saved = Number(localStorage.getItem(QUALITY_KEY)); if (saved) scene.setQuality(saved); else if (scene.weakGpu()) scene.setQuality(0.55); } catch (_) { }
  const saveQuality = () => { try { localStorage.setItem(QUALITY_KEY, String(scene.quality())); } catch (_) { } };
  let frameAvg = 1 / 60, qualityAt = window.performance.now(), droppedAt = -Infinity;
  const frame = now => {
    const dt = Math.min(0.1, (now - prev) / 1000);
    prev = now;
    if (mood.k < 1) mood.k = Math.min(1, mood.k + dt * (goal === mood.to ? 0.5 : 1.6));
    else if (goal !== mood.to && scene.has(goal)) mood = { from: mood.to, to: goal, k: 0, dawn };
    frameAvg += (dt - frameAvg) * 0.05;
    if (now - qualityAt > 1200 && frameAvg > 0.022 && scene.quality() > MIN_QUALITY) {
      scene.setQuality(scene.quality() - 0.15); qualityAt = droppedAt = now; frameAvg = 1 / 60; saveQuality();
    } else if (now - qualityAt > 5000 && now - droppedAt > 60000 && frameAvg < 0.012 && scene.quality() < 1) {
      scene.setQuality(scene.quality() + 0.1); qualityAt = now; saveQuality();
    }
    scene.draw((now - t0) / 1000, dt, mood, cursor);
    raf = document.hidden || !document.hasFocus() ? 0 : requestAnimationFrame(frame);
  };
  const resume = () => { if (!raf && current) { prev = window.performance.now(); raf = requestAnimationFrame(frame); } };
  const onResize = () => scene.resize();
  const onMove = e => {
    if (e.target !== canvas) { cursor = null; return; }
    const r = canvas.getBoundingClientRect();
    const hit = scene.pick((e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height);
    if (hit && lastHit) scene.stamp(hit[0], hit[1], hit[0] - lastHit[0], hit[1] - lastHit[1]);
    cursor = hit;
    lastHit = hit;
  };
  const onKey = e => { e.preventDefault(); e.stopPropagation(); close(); };

  function close() {
    if (!current) return;
    current = null;
    cancelAnimationFrame(raf);
    clearInterval(textTimer);
    window.removeEventListener("resize", onResize);
    window.removeEventListener("keydown", onKey, true);
    window.removeEventListener("focus", resume);
    document.removeEventListener("visibilitychange", resume);
    lastActive = Date.now();
    box.classList.remove("on");
    setTimeout(() => { scene.dispose(); box.remove(); }, 600);
  }

  box.addEventListener("pointermove", onMove);
  box.addEventListener("pointerleave", () => { cursor = null; lastHit = null; });
  box.addEventListener("wheel", close, { passive: true });
  box.querySelector("[data-idle-back]").addEventListener("click", close);
  box.querySelectorAll("[data-idle-mode]").forEach(b => b.addEventListener("click", () => { picked = true; turnTo(b.dataset.idleMode); }));
  window.addEventListener("resize", onResize);
  window.addEventListener("keydown", onKey, true);
  window.addEventListener("focus", resume);
  document.addEventListener("visibilitychange", resume);

  const shown = { close };
  current = shown;
  scene.resize();
  scene.begin(goal).then(() => {
    if (current !== shown) return;
    scene.draw(0, 0, mood, null);
    box.classList.add("on");
  }).catch(error => { console.warn("Экран ожидания: сцена не загрузилась", error); close(); });
  raf = requestAnimationFrame(frame);
}

for (const type of ["pointermove", "pointerdown", "keydown", "wheel", "touchstart"]) {
  window.addEventListener(type, () => { if (!current) lastActive = Date.now(); }, { capture: true, passive: true });
}

setInterval(() => {
  const minutes = Number(idleSceneMinutes());
  if (current || !minutes || document.hidden || !document.hasFocus()) return;
  if (mediaPlaying()) { lastActive = Date.now(); return; }
  if (Date.now() - lastActive >= minutes * 60000) showIdleScene();
}, 5000);
