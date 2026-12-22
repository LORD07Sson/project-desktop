
const KEY = "project-season";
export const SEASONS = { auto: "Авто", winter: "Зима", spring: "Весна", summer: "Лето", autumn: "Осень", halloween: "Хэллоуин", off: "Выкл." };

const root = document.documentElement;
let layer = null, canvas = null, ctx = null, raf = 0, last = 0, parts = [], kind = "", sprites = null;

export function seasonPref() {
  let v = "auto";
  try { v = localStorage.getItem(KEY) || "auto"; } catch (_) { }
  return SEASONS[v] ? v : "auto";
}

const FX_KEY = "project-season-fx";
export function seasonFxOn() {
  try { return localStorage.getItem(FX_KEY) !== "0"; } catch (_) { return true; }
}
export function applySeasonFx(on) {
  try { localStorage.setItem(FX_KEY, on ? "1" : "0"); } catch (_) { }
  restart();
}

function byDate(d = new Date()) {
  const m = d.getMonth(), day = d.getDate();
  if ((m === 9 && day >= 24) || (m === 10 && day <= 2)) return "halloween";
  return m === 11 || m <= 1 ? "winter" : m <= 4 ? "spring" : m <= 7 ? "summer" : "autumn";
}

export function applySeason(pref) {
  const v = SEASONS[pref] ? pref : "auto";
  try { localStorage.setItem(KEY, v); } catch (_) { }
  const season = v === "off" ? "" : v === "auto" ? byDate() : v;
  if (season) root.dataset.season = season;
  else delete root.dataset.season;
  restart();
}

const rand = (a, b) => a + Math.random() * (b - a);
const pick = arr => arr[Math.floor(Math.random() * arr.length)];

function sprite(size, draw) {
  const c = document.createElement("canvas");
  c.width = c.height = size;
  draw(c.getContext("2d"), size);
  return c;
}

function makeSprites() {
  const flake = sprite(32, (g, s) => {
    const gr = g.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
    gr.addColorStop(0, "rgba(255,255,255,1)");
    gr.addColorStop(0.35, "rgba(240,248,255,.85)");
    gr.addColorStop(1, "rgba(220,235,255,0)");
    g.fillStyle = gr;
    g.fillRect(0, 0, s, s);
  });
  const petal = ["#ffc4d6", "#ffb0c8", "#ffd6e2", "#f79ab8"].map(col => sprite(40, (g, s) => {
    g.translate(s / 2, s / 2);
    const gr = g.createLinearGradient(0, -s * 0.4, 0, s * 0.4);
    gr.addColorStop(0, "#fff0f5");
    gr.addColorStop(1, col);
    g.fillStyle = gr;
    g.beginPath();
    g.moveTo(0, s * 0.42);
    g.bezierCurveTo(s * 0.34, s * 0.2, s * 0.3, -s * 0.3, s * 0.08, -s * 0.42);
    g.lineTo(0, -s * 0.32);
    g.lineTo(-s * 0.08, -s * 0.42);
    g.bezierCurveTo(-s * 0.3, -s * 0.3, -s * 0.34, s * 0.2, 0, s * 0.42);
    g.fill();
  }));
  const leaf = ["#d9541e", "#e8892b", "#b8321a", "#f0b33a", "#a8461a"].map(col => sprite(48, (g, s) => {
    g.translate(s / 2, s / 2);
    g.fillStyle = col;
    g.strokeStyle = "rgba(60,20,5,.55)";
    g.lineWidth = 1;
    g.beginPath();
    const R = s * 0.44;
    const lobes = [-90, -38, 18, 162, 218].map(a => a * Math.PI / 180);
    const pts = [];
    for (let i = 0; i < 40; i++) {
      const a = -Math.PI / 2 + (i / 40) * Math.PI * 2;
      let k = 0.38;
      for (const l of lobes) k = Math.max(k, Math.pow(Math.max(0, Math.cos(a - l)), 6));
      const rr = R * (0.42 + 0.58 * k) * (i % 2 ? 0.88 : 1);
      pts.push([Math.cos(a) * rr, Math.sin(a) * rr * 0.95 - s * 0.03]);
    }
    pts.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
    g.closePath();
    g.fill();
    g.globalAlpha = 0.5;
    g.beginPath();
    g.moveTo(0, s * 0.42);
    g.lineTo(0, -s * 0.36);
    for (const l of lobes.slice(1)) { g.moveTo(0, 0); g.lineTo(Math.cos(l) * R * 0.75, Math.sin(l) * R * 0.75); }
    g.stroke();
  }));
  const fly = sprite(48, (g, s) => {
    const gr = g.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
    gr.addColorStop(0, "rgba(255,255,220,1)");
    gr.addColorStop(0.12, "rgba(230,255,120,.95)");
    gr.addColorStop(0.4, "rgba(200,240,80,.25)");
    gr.addColorStop(1, "rgba(180,230,60,0)");
    g.fillStyle = gr;
    g.fillRect(0, 0, s, s);
  });
  const bat = [-1, 1].map(up => sprite(64, (g, s) => {
    g.translate(s / 2, s / 2);
    g.fillStyle = "#24133a";
    g.shadowColor = "rgba(190, 110, 255, .9)";
    g.shadowBlur = 7;
    const tip = up * 14;
    g.beginPath();
    g.moveTo(0, -4);
    for (const side of [1, -1]) {
      g.lineTo(side * 6, -5);
      g.quadraticCurveTo(side * 16, -6 + tip * 0.5, side * 28, -2 + tip);
      g.quadraticCurveTo(side * 24, 2 + tip * 0.6, side * 20, 4 + tip * 0.4);
      g.quadraticCurveTo(side * 16, 1 + tip * 0.3, side * 12, 6 + tip * 0.2);
      g.quadraticCurveTo(side * 9, 3, side * 5, 6);
      g.lineTo(0, 7);
      if (side === 1) g.moveTo(0, -4);
    }
    g.fill();
    g.beginPath();
    g.ellipse(0, 1, 4, 6, 0, 0, Math.PI * 2);
    g.moveTo(-3, -4); g.lineTo(-2.4, -9); g.lineTo(-0.8, -5);
    g.moveTo(3, -4); g.lineTo(2.4, -9); g.lineTo(0.8, -5);
    g.fill();
  }));
  const bfly = [["#ffd84d", "#ff9f1a"], ["#9fd8ff", "#3d8bff"], ["#ffc4e1", "#ff5fa8"], ["#fff6e0", "#c9b07a"]].map(([a, b]) => sprite(48, (g, s) => {
    g.translate(s / 2, s / 2);
    for (const side of [1, -1]) {
      const gr = g.createLinearGradient(0, 0, side * 16, 0);
      gr.addColorStop(0, b);
      gr.addColorStop(1, a);
      g.fillStyle = gr;
      g.beginPath();
      g.ellipse(side * 8, -5, 8.5, 7, side * -0.5, 0, Math.PI * 2);
      g.fill();
      g.beginPath();
      g.ellipse(side * 6.5, 6, 5.5, 5, side * 0.6, 0, Math.PI * 2);
      g.fill();
      g.fillStyle = "rgba(255,255,255,.55)";
      g.beginPath();
      g.arc(side * 10, -6, 1.6, 0, Math.PI * 2);
      g.fill();
    }
    g.fillStyle = "#2a1d14";
    g.beginPath();
    g.ellipse(0, 1, 1.4, 8, 0, 0, Math.PI * 2);
    g.fill();
    g.strokeStyle = "#2a1d14";
    g.lineWidth = 0.8;
    g.beginPath();
    g.moveTo(-0.5, -6); g.quadraticCurveTo(-3, -11, -5, -12);
    g.moveTo(0.5, -6); g.quadraticCurveTo(3, -11, 5, -12);
    g.stroke();
  }));
  return { flake, petal, leaf, fly, bat, bfly };
}

function spawn(w, h, fresh) {
  const y0 = fresh ? rand(0, h) : rand(-60, -20);
  if (kind === "winter") {
    const z = rand(0.35, 1);
    return { x: rand(0, w), y: y0, z, size: 4 + z * 9, vy: 22 + z * 48, sway: rand(10, 30), ph: rand(0, 6.3), sp: rand(0.4, 1.1), a: 0.35 + z * 0.6 };
  }
  if (kind === "spring" && Math.random() < 0.14) {
    return { bf: true, img: pick(sprites.bfly), x: rand(0, w), y: fresh ? rand(h * 0.15, h * 0.85) : h + 30, size: rand(22, 32), vx: rand(-20, 20), vy: rand(-22, -8), ph: rand(0, 6.3), sp: rand(0.6, 1.2), flap: rand(0, 6.3), a: 0.9 };
  }
  if (kind === "spring") {
    const z = rand(0.5, 1);
    return { x: rand(-100, w), y: y0, z, img: pick(sprites.petal), size: 12 + z * 12, vy: 26 + z * 30, vx: rand(12, 34), sway: rand(16, 40), ph: rand(0, 6.3), sp: rand(0.6, 1.4), rot: rand(0, 6.3), vr: rand(-1.4, 1.4), flip: rand(0, 6.3), vf: rand(1.5, 3.5), a: 0.6 + z * 0.35 };
  }
  if (kind === "autumn") {
    const z = rand(0.5, 1);
    return { x: rand(0, w), y: y0, z, img: pick(sprites.leaf), size: 18 + z * 16, vy: 30 + z * 34, sway: rand(30, 70), ph: rand(0, 6.3), sp: rand(0.5, 1.1), rot: rand(0, 6.3), vr: rand(-1.2, 1.2), flip: rand(0, 6.3), vf: rand(1, 2.4), a: 0.6 + z * 0.35 };
  }
  if (kind === "halloween") {
    const dir = Math.random() < 0.5 ? 1 : -1;
    return { x: fresh ? rand(0, w) : dir > 0 ? -50 : w + 50, y: rand(h * 0.08, h * 0.75), size: rand(26, 46), vx: dir * rand(45, 100), sway: rand(10, 26), ph: rand(0, 6.3), sp: rand(1, 2), flap: rand(0, 6.3), a: rand(0.55, 0.85) };
  }
  return { x: rand(0, w), y: fresh ? rand(h * 0.2, h) : h + 20, size: rand(16, 30), vx: rand(-12, 12), vy: rand(-14, -4), ph: rand(0, 6.3), sp: rand(0.6, 1.6), a: 1 };
}

function density(w, h) {
  const area = (w * h) / 1e6;
  return Math.round(area * ({ winter: 50, spring: 30, autumn: 16, summer: 26, halloween: 5 }[kind] || 0));
}

const FRAME_MS = 1000 / 40;

function wake() {
  wakeBar();
  if (raf || !canvas || !sprites || !kind || (layer && layer.hidden) || root.dataset.motion === "off") return;
  last = 0;
  raf = window.requestAnimationFrame(frame);
}

function frame(t) {
  if (document.hidden || !document.hasFocus()) { raf = 0; last = 0; return; }
  raf = window.requestAnimationFrame(frame);
  if (document.getElementById("app-splash")) { last = 0; return; }
  if (last && t - last < FRAME_MS - 2) return;
  const dt = last ? Math.min(0.05, (t - last) / 1000) : 0;
  last = t;
  const w = canvas.width / window.devicePixelRatio, h = canvas.height / window.devicePixelRatio;
  ctx.setTransform(window.devicePixelRatio, 0, 0, window.devicePixelRatio, 0, 0);
  ctx.clearRect(0, 0, w, h);
  const light = root.dataset.theme === "light";
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    p.ph += p.sp * dt;
    if (kind === "summer") {
      p.vx += rand(-20, 20) * dt;
      p.vy += rand(-20, 20) * dt;
      p.vx = Math.max(-18, Math.min(18, p.vx));
      p.vy = Math.max(-18, Math.min(10, p.vy));
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      if (p.y < -30 || p.x < -30 || p.x > w + 30) parts[i] = spawn(w, h, false);
      ctx.globalAlpha = 0.15 + Math.max(0, Math.sin(p.ph * 1.7)) * 0.85;
      ctx.drawImage(sprites.fly, p.x - p.size / 2, p.y - p.size / 2, p.size, p.size);
      continue;
    }
    if (p.bf) {
      p.vx = Math.max(-30, Math.min(30, p.vx + rand(-40, 40) * dt));
      p.vy = Math.max(-30, Math.min(14, p.vy + rand(-40, 40) * dt));
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.flap += dt * 16;
      if (p.y < -40 || p.x < -40 || p.x > w + 40) { parts[i] = spawn(w, h, false); continue; }
      ctx.globalAlpha = p.a;
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(p.vx * 0.012);
      ctx.scale(0.25 + 0.75 * Math.abs(Math.sin(p.flap)), 1);
      ctx.drawImage(p.img, -p.size / 2, -p.size / 2, p.size, p.size);
      ctx.restore();
      continue;
    }
    if (kind === "halloween") {
      p.x += p.vx * dt;
      p.flap += dt * 14;
      if (p.x < -60 || p.x > w + 60) { parts[i] = spawn(w, h, false); continue; }
      ctx.globalAlpha = p.a;
      ctx.save();
      ctx.translate(p.x, p.y + Math.sin(p.ph) * p.sway);
      if (p.vx < 0) ctx.scale(-1, 1);
      ctx.drawImage(sprites.bat[Math.sin(p.flap) > 0 ? 0 : 1], -p.size / 2, -p.size / 2, p.size, p.size);
      ctx.restore();
      continue;
    }
    p.y += p.vy * dt;
    const x = p.x + (p.vx ? (p.x0 = (p.x0 || 0) + p.vx * dt) : 0) + Math.sin(p.ph) * p.sway;
    if (p.y > h + 40 || x > w + 60) { parts[i] = spawn(w, h, false); continue; }
    ctx.globalAlpha = p.a;
    if (kind === "winter") {
      if (light) ctx.filter = "brightness(.75) sepia(.3) hue-rotate(170deg)";
      ctx.drawImage(sprites.flake, x - p.size / 2, p.y - p.size / 2, p.size, p.size);
      ctx.filter = "none";
      continue;
    }
    p.rot += p.vr * dt;
    p.flip += p.vf * dt;
    ctx.save();
    ctx.translate(x, p.y);
    ctx.rotate(p.rot);
    ctx.scale(Math.cos(p.flip), 1);
    ctx.drawImage(p.img, -p.size / 2, -p.size / 2, p.size, p.size);
    ctx.restore();
  }
  ctx.globalAlpha = 1;
}

const BAR_STOPS = [".titlebar-left", "#titlebar-team", "#lofi-btn", "#live-island", "#open-cmdk", "#ib-bell", "#tools-btn", "#open-watch", "#me-btn", ".window-controls"];
const LIGHTS = ["#ff4a43", "#ffc53d", "#46dd7c", "#4f9bff", "#ff6cc4", "#46e2dc"];
const ROPE = { winter: "#4d6b58", spring: "#8d5f52", summer: "#5f7a4a", autumn: "#8a5a34", halloween: "#7c6f92" };
const NODE_GAP = 12;
const SNOW_STEP = 3;
const SNOW_MAX = 5;
const REACH = 24;
const IDLE_MS = 1000 / 24;

let bar = null, barCtx = null, barRaf = 0, barLast = 0, barHeat = 0, barObs = null, barDirty = 0;
let barSettle = 0;
let strands = [], shelves = [], bits = [], art = null, spider = null, flakeDebt = 0;
let globe = null, globeCtx = null, globeDots = [], globeSpin = 0;
const mouse = { x: -1e4, y: -1e4, vx: 0, vy: 0, t: 0 };

const barLive = () => !!bar && !!kind && root.dataset.motion !== "off";

function hiSprite(w, h, draw) {
  const c = document.createElement("canvas");
  c.width = w * 3;
  c.height = h * 3;
  const g = c.getContext("2d");
  g.scale(3, 3);
  draw(g, w, h);
  return { c, w, h };
}

function halo(col, size) {
  return hiSprite(size, size, (g, s) => {
    const gr = g.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
    gr.addColorStop(0, `${col}b0`);
    gr.addColorStop(0.3, `${col}55`);
    gr.addColorStop(1, `${col}00`);
    g.fillStyle = gr;
    g.fillRect(0, 0, s, s);
  });
}

function glassBulb(col, lit, round) {
  return hiSprite(10, 14, (g, w) => {
    const x = w / 2;
    g.fillStyle = "#2c3a33";
    g.fillRect(x - 1.5, 0, 3, 3);
    g.fillStyle = "rgba(255,255,255,.35)";
    g.fillRect(x - 1.5, 0.9, 3, 0.5);
    g.beginPath();
    if (round) g.arc(x, 6.6, 3.7, 0, Math.PI * 2);
    else {
      g.moveTo(x - 1.6, 2.8);
      g.bezierCurveTo(x - 4.6, 5.4, x - 3, 9.6, x, 12);
      g.bezierCurveTo(x + 3, 9.6, x + 4.6, 5.4, x + 1.6, 2.8);
    }
    const gr = g.createRadialGradient(x, 6.6, 0, x, 7, 5.4);
    if (lit) { gr.addColorStop(0, "#ffffff"); gr.addColorStop(0.32, col); gr.addColorStop(1, col); }
    else { gr.addColorStop(0, `${col}77`); gr.addColorStop(1, `${col}44`); }
    g.fillStyle = gr;
    g.fill();
    g.lineWidth = 0.6;
    g.strokeStyle = lit ? "rgba(255,255,255,.55)" : "rgba(255,255,255,.28)";
    g.stroke();
    g.fillStyle = "rgba(255,255,255,.75)";
    g.beginPath();
    g.ellipse(x - 1.5, 5.4, 0.7, 1.5, 0.3, 0, Math.PI * 2);
    g.fill();
  });
}

function blossom(col) {
  return hiSprite(16, 16, (g, s) => {
    g.translate(s / 2, s / 2);
    for (let i = 0; i < 5; i++) {
      g.save();
      g.rotate(i * Math.PI * 0.4);
      const gr = g.createLinearGradient(0, 0, 0, -7);
      gr.addColorStop(0, col);
      gr.addColorStop(1, "#fff4f8");
      g.fillStyle = gr;
      g.beginPath();
      g.moveTo(0, 0);
      g.bezierCurveTo(-4.4, -2.6, -3.4, -7.2, -0.8, -7);
      g.lineTo(0, -6);
      g.lineTo(0.8, -7);
      g.bezierCurveTo(3.4, -7.2, 4.4, -2.6, 0, 0);
      g.fill();
      g.restore();
    }
    g.fillStyle = "#ffcf5c";
    g.beginPath();
    g.arc(0, 0, 1.3, 0, Math.PI * 2);
    g.fill();
  });
}

function vineLeaf() {
  return hiSprite(9, 9, g => {
    g.translate(4.5, 0.5);
    const gr = g.createLinearGradient(-3, 0, 3, 8);
    gr.addColorStop(0, "#a9dc72");
    gr.addColorStop(1, "#4f9440");
    g.fillStyle = gr;
    g.beginPath();
    g.moveTo(0, 0);
    g.bezierCurveTo(4.6, 2, 3.4, 6.4, 0, 8);
    g.bezierCurveTo(-3.4, 6.4, -4.6, 2, 0, 0);
    g.fill();
  });
}

function lantern() {
  return hiSprite(14, 14, g => {
    g.translate(7, 1);
    g.fillStyle = "#5f8f35";
    g.fillRect(-0.8, 0, 1.8, 2.6);
    const gr = g.createRadialGradient(0, 6.4, 0, 0, 6.4, 6.6);
    gr.addColorStop(0, "#ffd27a");
    gr.addColorStop(0.55, "#ff922b");
    gr.addColorStop(1, "#d4560c");
    g.fillStyle = gr;
    g.strokeStyle = "rgba(140,52,6,.75)";
    g.lineWidth = 0.5;
    for (const x of [-3, 3, 0]) {
      g.beginPath();
      g.ellipse(x, 6.6, 3, x ? 4.5 : 4.9, 0, 0, Math.PI * 2);
      g.fill();
      g.stroke();
    }
    g.fillStyle = "#fff3ad";
    g.fill(new window.Path2D("M-3.6 5.4 -2.2 3.7 -1 5.4ZM1 5.4 2.2 3.7 3.6 5.4ZM-3.7 7.6 -2.6 9 -1.7 8.2 -.8 9.5 0 8.4 .8 9.5 1.7 8.2 2.6 9 3.7 7.6Q0 8.9 -3.7 7.6Z"));
  });
}

function ghost() {
  return hiSprite(10, 13, g => {
    g.translate(5, 0.5);
    const gr = g.createLinearGradient(0, 0, 0, 12);
    gr.addColorStop(0, "#ffffff");
    gr.addColorStop(1, "#cbbcf0");
    g.fillStyle = gr;
    g.fill(new window.Path2D("M-3.8 5.2C-3.8-.8 3.8-.8 3.8 5.2V11.6L2.4 10.3 1.2 11.8 0 10.3-1.2 11.8-2.4 10.3-3.8 11.6Z"));
    g.fillStyle = "#2b1f42";
    for (const x of [-1.4, 1.4]) { g.beginPath(); g.ellipse(x, 4.8, 0.75, 1.1, 0, 0, Math.PI * 2); g.fill(); }
  });
}

function makeArt() {
  return {
    on: LIGHTS.map(c => glassBulb(c, true)),
    off: LIGHTS.map(c => glassBulb(c, false)),
    glow: LIGHTS.map(c => halo(c, 34)),
    warmOn: glassBulb("#ffd58a", true, true),
    warmOff: glassBulb("#ffd58a", false, true),
    warm: halo("#ffb84d", 40),
    blossoms: ["#ff9dbd", "#ffb3cb", "#f884ab"].map(blossom),
    leaf: vineLeaf(),
    lantern: lantern(),
    ghost: ghost(),
    ember: halo("#ff8a24", 36),
    pale: halo("#b79bff", 28),
  };
}

function hangKind(i) {
  if (kind === "winter") return i % 2 ? { t: "bulb", v: ((i - 1) / 2) % LIGHTS.length } : null;
  if (kind === "summer") return i % 3 === 1 ? { t: "warm" } : { t: "leaf", side: i % 2 ? 1 : -1 };
  if (kind === "spring") return i % 2 ? { t: "bloom", v: i % 3, k: 0.72 + ((i * 7) % 5) * 0.1 } : { t: "leaf", side: i % 4 ? 1 : -1, k: 0.6 };
  if (kind === "autumn") return i % 2 ? { t: "maple", v: i % 5, k: 0.85 + ((i * 3) % 4) * 0.1 } : { t: "berry" };
  return i % 4 === 1 ? { t: "lantern" } : i % 4 === 3 ? { t: "ghost" } : null;
}

function makeStrand(key, x0, y0, x1, y1, start) {
  const span = x1 - x0;
  const n = Math.max(3, Math.round(span / NODE_GAP));
  const sag = Math.min(16, 5 + span * 0.07);
  const nodes = [];
  for (let i = 0; i <= n; i++) {
    const p = i / n;
    const x = x0 + span * p, y = y0 + (y1 - y0) * p + sag * 4 * p * (1 - p);
    nodes.push({ x, y, px: x, py: y, pin: i === 0 || i === n });
  }
  const hangs = [];
  for (let i = 1; i < n; i++) {
    const h = hangKind(i + start);
    if (h) hangs.push({ ...h, i, id: i + start, a: 0, va: 0, s: 1, wait: 0, flash: 0 });
  }
  return { key, nodes, hangs, len: (span + 8 * sag * sag / (3 * span)) / n };
}

function rectsOf(tb) {
  return BAR_STOPS.map(sel => ({ sel, el: tb.querySelector(sel) })).filter(o => o.el)
    .map(o => ({ ...o, r: o.el.getBoundingClientRect() }))
    .filter(o => o.r.width > 4 && o.r.height > 4)
    .sort((a, b) => a.r.left - b.r.left);
}

function layoutBar() {
  barDirty = 0;
  if (!bar) return;
  const tb = bar.parentElement;
  const w = tb.clientWidth, h = tb.clientHeight, dpr = window.devicePixelRatio || 1;
  if (!w || !h) return;
  if (bar.width !== Math.round(w * dpr) || bar.height !== Math.round(h * dpr)) {
    bar.width = Math.round(w * dpr);
    bar.height = Math.round(h * dpr);
  }
  const stops = rectsOf(tb);
  const before = new Map(strands.map(s => [s.key, s]));
  strands = [];
  let count = 0;
  for (let i = 1; i < stops.length; i++) {
    const a = stops[i - 1], b = stops[i];
    const x0 = a.r.right + (a.sel === ".titlebar-left" ? 6 : -1), x1 = b.r.left + 1;
    const gap = x1 - x0;
    if (gap < 34) continue;
    const parts = Math.max(1, Math.round(gap / 200));
    const ya = a.r.top + a.r.height * 0.28, yb = b.r.top + b.r.height * 0.28;
    for (let k = 0; k < parts; k++) {
      const s = makeStrand(`${a.sel}|${b.sel}|${k}`, x0 + gap * k / parts, k ? 0.5 : ya, x0 + gap * (k + 1) / parts, k === parts - 1 ? yb : 0.5, count);
      count += s.nodes.length;
      const old = before.get(s.key);
      if (old && old.nodes.length === s.nodes.length) {
        s.nodes.forEach((n, j) => { if (!n.pin) { n.x = n.px = old.nodes[j].x; n.y = n.py = old.nodes[j].y; } });
        s.hangs = old.hangs;
      }
      strands.push(s);
    }
  }
  const held = new Map(shelves.map(s => [s.sel, s]));
  shelves = stops.filter(o => o.sel !== ".titlebar-left").map(o => {
    const { left, right, top, width, height } = o.r;
    const rad = Math.min(height / 2, width / 2);
    const cols = Math.ceil(width / SNOW_STEP) + 1;
    const old = held.get(o.sel);
    const s = { sel: o.sel, el: o.el, left, right, top, rad, cy: top + rad, snow: null, full: null };
    if (kind === "winter") {
      s.full = Float32Array.from({ length: cols }, (_, i) => {
        const x = left + i * SNOW_STEP, dx = Math.max(0, left + rad - x, x - right + rad) / rad;
        const lump = 0.72 + 0.16 * Math.sin(x * 0.085) + 0.12 * Math.sin(x * 0.21 + 1.4);
        return Math.min(SNOW_MAX, top - 1.5) * lump * Math.max(0, 1 - dx * dx * 1.35);
      });
      s.snow = old?.snow?.length === cols ? old.snow : s.full.map(v => v * 0.8);
    }
    return s;
  });
  barHeat = Math.max(barHeat, 40);
  if (barLive()) wakeBar();
  else drawBar(0);
}

function shelfTop(s, x) {
  const dx = Math.max(0, s.left + s.rad - x, x - s.right + s.rad);
  return s.cy - Math.sqrt(Math.max(0, s.rad * s.rad - dx * dx));
}

function puff(x, y, n, spread = 1) {
  for (let i = 0; i < n && bits.length < 160; i++) {
    bits.push({ t: "crumb", x: x + rand(-4, 4), y: y + rand(-2, 2), vx: rand(-46, 46) * spread + mouse.vx * 0.12, vy: rand(-60, 6), size: rand(1, 2.4), life: rand(0.5, 1) });
  }
}

function shedBit(x, y, hang) {
  if (bits.length > 120) return;
  if (hang.t === "bloom") for (let i = 0; i < 2; i++) bits.push({ t: "soft", img: pick(sprites.petal), x, y, vx: rand(-30, 30) + mouse.vx * 0.06, vy: rand(-12, 10), size: rand(6, 9), rot: rand(0, 6), vr: rand(-3, 3), flip: rand(0, 6), life: 30 });
  else if (hang.t === "maple") {
    bits.push({ t: "soft", img: sprites.leaf[hang.v], x, y: y + 5, vx: rand(-20, 20) + mouse.vx * 0.06, vy: 4, size: 13 * hang.k, rot: hang.a, vr: rand(-2, 2), flip: rand(0, 6), life: 30 });
    hang.s = 0;
    hang.wait = rand(8, 20);
  } else if (hang.t === "warm") bits.push({ t: "fly", x, y: y + 6, vx: rand(-26, 26), vy: rand(-20, 20), size: rand(10, 15), ph: rand(0, 6), life: rand(5, 9) });
  else if (hang.t === "lantern") bits.push({ t: "bat", x, y, vx: (Math.random() < 0.5 ? -1 : 1) * rand(70, 130), vy: rand(-26, -8), size: rand(13, 18), flap: 0, life: 2.4 });
}

function stirBar(x, y, vx, vy) {
  const pushX = Math.max(-520, Math.min(520, vx)), pushY = Math.max(-300, Math.min(300, vy));
  for (const s of strands) {
    if (x < s.nodes[0].x - REACH || x > s.nodes[s.nodes.length - 1].x + REACH) continue;
    s.nodes.forEach(n => {
      if (n.pin) return;
      const d = Math.hypot(n.x - x, n.y + 5 - y);
      if (d > REACH) return;
      const k = 1 - d / REACH;
      n.px -= pushX * 0.0052 * k;
      n.py -= pushY * 0.0044 * k;
      barHeat = 220;
    });
    if (Math.abs(pushX) + Math.abs(pushY) < 90) continue;
    for (const h of s.hangs) {
      const n = s.nodes[h.i];
      if (h.s < 0.9 || h.flash > 0.5 || Math.hypot(n.x - x, n.y + 6 - y) > 13) continue;
      h.flash = 1;
      shedBit(n.x, n.y, h);
    }
  }
  if (kind !== "winter") {
    for (const b of bits) if (b.rest && Math.hypot(b.x - x, b.y - y) < 14) { b.rest = 0; b.vx = pushX * 0.18; b.vy = -rand(20, 60); b.free = 0.5; barHeat = 120; }
    return;
  }
  for (const s of shelves) {
    if (x < s.left - 4 || x > s.right + 4 || y > shelfTop(s, x) + 9) continue;
    let gone = 0;
    s.snow.forEach((v, i) => {
      const d = Math.abs(s.left + i * SNOW_STEP - x);
      if (d > 11 || v < 0.3) return;
      const cut = v * (1 - d / 11) * 0.8;
      s.snow[i] = v - cut;
      gone += cut;
    });
    if (gone > 0.6) { puff(x, shelfTop(s, x) - 2, Math.min(7, Math.ceil(gone * 0.8))); barHeat = 160; }
  }
}

function shakeShelf(el) {
  const s = shelves.find(o => o.el === el || o.el.contains(el));
  if (!s) return;
  barHeat = 160;
  if (s.snow) {
    for (let i = 0; i < s.snow.length; i++) {
      if (s.snow[i] > 1 && i % 3 === 0) puff(s.left + i * SNOW_STEP, shelfTop(s, s.left + i * SNOW_STEP) - 2, 1, 0.5);
      s.snow[i] *= 0.3;
    }
  }
  for (const b of bits) if (b.rest === s.sel) { b.rest = 0; b.free = 0.5; b.vy = -rand(30, 70); b.vx = rand(-40, 40); }
}

function moveStrands(dt) {
  let energy = 0;
  for (const s of strands) {
    for (const n of s.nodes) {
      if (n.pin) continue;
      const vx = (n.x - n.px) * 0.982, vy = (n.y - n.py) * 0.982;
      n.px = n.x;
      n.py = n.y;
      n.x += vx;
      n.y += vy + 620 * dt * dt;
      energy += Math.abs(vx) + Math.abs(vy);
    }
    for (let k = 0; k < 7; k++) {
      for (let i = 1; i < s.nodes.length; i++) {
        const a = s.nodes[i - 1], b = s.nodes[i];
        const dx = b.x - a.x, dy = b.y - a.y, d = Math.hypot(dx, dy) || 1;
        const pull = (d - s.len) / d * (a.pin || b.pin ? 1 : 0.5);
        if (!a.pin) { a.x += dx * pull; a.y += dy * pull; }
        if (!b.pin) { b.x -= dx * pull; b.y -= dy * pull; }
      }
    }
    for (const h of s.hangs) {
      const n = s.nodes[h.i];
      h.va += (-h.a * 150 - h.va * 3.4 - (n.x - n.px) * 260) * dt;
      h.a = Math.max(-1.3, Math.min(1.3, h.a + h.va * dt));
      h.flash = Math.max(0, h.flash - dt * 1.4);
      if (h.s < 1) { if (h.wait > 0) h.wait -= dt; else h.s = Math.min(1, h.s + dt * 0.8); }
      energy += Math.abs(h.va) * 0.1;
    }
  }
  return energy;
}

function feedBar(dt) {
  const w = bar.parentElement.clientWidth;
  if (kind === "winter") {
    flakeDebt += dt * w / 150;
    while (flakeDebt > 1) { flakeDebt--; if (bits.length < 110) bits.push({ t: "flake", x: rand(0, w), y: -3, vx: rand(-5, 9), vy: rand(13, 26), size: rand(1.6, 3.6), ph: rand(0, 6), life: 9 }); }
    for (const s of shelves) for (let i = 0; i < s.snow.length; i++) if (s.snow[i] < s.full[i] * 0.55) s.snow[i] += dt * 0.035;
    return;
  }
  if (!strands.length) return;
  const odds = { spring: 0.55, autumn: 0.16, summer: 0.3 }[kind] || 0;
  if (Math.random() > odds * dt) return;
  const s = pick(strands), h = pick(s.hangs.filter(o => o.t !== "leaf" && o.t !== "berry" && o.s > 0.9));
  if (h) shedBit(s.nodes[h.i].x, s.nodes[h.i].y, h);
}

function moveBits(dt, h) {
  const keep = [];
  for (const b of bits) {
    b.life -= dt;
    if (b.life <= 0) continue;
    if (b.rest) { keep.push(b); continue; }
    if (b.t === "crumb") b.vy += 260 * dt;
    if (b.t === "flake") { b.ph += dt * 1.6; b.x += Math.sin(b.ph) * 7 * dt; }
    if (b.t === "soft") { b.vy = Math.min(26, b.vy + 40 * dt); b.vx *= 1 - 0.9 * dt; b.rot += b.vr * dt; b.flip += dt * 3; b.x += Math.sin(b.flip) * 12 * dt; }
    if (b.t === "fly") { b.ph += dt * 3; b.vx = Math.max(-26, Math.min(26, b.vx + rand(-90, 90) * dt)); b.vy = Math.max(-18, Math.min(18, b.vy + rand(-90, 90) * dt + (h / 2 - b.y) * dt)); }
    if (b.t === "bat") b.flap += dt * 16;
    b.x += b.vx * dt;
    b.y += b.vy * dt;
    if (b.free > 0) b.free -= dt;
    if (b.y > h + 8 || b.x < -20 || b.x > bar.width) continue;
    if ((b.t === "flake" || b.t === "soft") && b.vy > 0 && !(b.free > 0)) {
      const s = shelves.find(o => b.x > o.left + 5 && b.x < o.right - 5 && b.y > shelfTop(o, b.x) - 2 && b.y < shelfTop(o, b.x) + 4);
      if (s?.snow) {
        const c = Math.round((b.x - s.left) / SNOW_STEP);
        for (let i = -2; i <= 2; i++) if (s.snow[c + i] !== undefined) s.snow[c + i] = Math.min(s.full[c + i], s.snow[c + i] + b.size * (0.16 - Math.abs(i) * 0.04));
        continue;
      }
      if (s && b.t === "soft" && bits.filter(o => o.rest === s.sel).length < Math.max(1, (s.right - s.left) / 70)) { b.rest = s.sel; b.y = shelfTop(s, b.x) - 1.5; b.life = rand(14, 26); b.flip = 0.5; }
    }
    keep.push(b);
  }
  bits = keep;
}

function glint(id, t, x, y) {
  const part = (t / 14) % 3, k = Math.floor(part), blend = Math.min(1, (part - k) * 12);
  const looks = [
    Math.max(0, Math.sin(t * 1.9 - id * 0.62)),
    id % 4 < 2 === Math.sin(t * 1.4) > 0 ? 0.95 : 0.12,
    Math.max(0, Math.sin(t * 1.3 + id * id * 1.7)) ** 2,
  ];
  const near = Math.max(0, 1 - Math.hypot(x - mouse.x, y - mouse.y) / 80);
  return Math.min(1, Math.max(0.16 + 0.84 * (looks[(k + 2) % 3] * (1 - blend) + looks[k] * blend), near));
}

function stamp(g, s, x, y, k = 1, dy = 0) {
  g.drawImage(s.c, x - s.w * k / 2, y - dy * k, s.w * k, s.h * k);
}

function drawHang(g, h, n, t) {
  const live = t > 0;
  g.save();
  g.translate(n.x, n.y);
  g.rotate(-h.a);
  if (h.t === "bulb" || h.t === "warm") {
    const lit = Math.max(live ? (h.t === "warm" ? 0.72 + 0.16 * Math.sin(t * 1.1 + h.id) : glint(h.id, t, n.x, n.y)) : 0.85, h.flash);
    const [on, off, glow] = h.t === "warm" ? [art.warmOn, art.warmOff, art.warm] : [art.on[h.v], art.off[h.v], art.glow[h.v]];
    g.globalCompositeOperation = "lighter";
    g.globalAlpha = lit * 0.85;
    stamp(g, glow, 0, 7, 1, glow.h / 2);
    g.globalCompositeOperation = "source-over";
    g.globalAlpha = 1;
    stamp(g, off, 0, 0);
    g.globalAlpha = lit;
    stamp(g, on, 0, 0);
  } else if (h.t === "leaf") {
    g.rotate(h.side * 0.9);
    stamp(g, art.leaf, 0, 0, h.k || 0.9);
  } else if (h.t === "bloom") {
    g.rotate(h.id);
    stamp(g, art.blossoms[h.v], 0, 0, h.k * (1 + h.flash * 0.2), 8);
  } else if (h.t === "maple") {
    if (h.s > 0) { g.rotate(Math.PI + 0.3 * Math.sin(h.id)); const z = 14 * h.k * h.s; g.drawImage(sprites.leaf[h.v], -z / 2, -z * 0.95, z, z); }
  } else if (h.t === "berry") {
    g.fillStyle = "#d8351f";
    for (const [x, y] of [[-1.6, 2.6], [1.7, 2.9], [0, 5]]) { g.beginPath(); g.arc(x, y, 1.7, 0, Math.PI * 2); g.fill(); }
    g.fillStyle = "rgba(255,255,255,.6)";
    for (const [x, y] of [[-2.1, 2], [1.2, 2.3], [-0.5, 4.4]]) g.fillRect(x, y, 0.8, 0.8);
  } else {
    const lit = live ? 0.72 + 0.28 * Math.sin(t * (h.t === "ghost" ? 1.2 : 5) + h.id * 2) * (h.t === "ghost" ? 1 : 0.4) : 0.8;
    g.globalCompositeOperation = "lighter";
    g.globalAlpha = Math.max(lit * 0.75, h.flash);
    stamp(g, h.t === "ghost" ? art.pale : art.ember, 0, 7, 1, h.t === "ghost" ? 14 : 18);
    g.globalCompositeOperation = "source-over";
    g.globalAlpha = 1;
    stamp(g, h.t === "ghost" ? art.ghost : art.lantern, 0, 0);
  }
  g.restore();
}

function drawSnow(g, s) {
  const n = s.snow.length;
  let max = 0;
  for (let i = 0; i < n; i++) max = Math.max(max, s.snow[i]);
  if (max < 0.35) return;
  g.beginPath();
  for (let i = 0; i < n; i++) {
    const x = Math.min(s.right, s.left + i * SNOW_STEP), y = shelfTop(s, x) + 0.6;
    if (i) g.lineTo(x, y); else g.moveTo(x, y);
  }
  let px = s.right, py = shelfTop(s, s.right);
  for (let i = n - 1; i >= 0; i--) {
    const x = Math.min(s.right, s.left + i * SNOW_STEP);
    const v = (s.snow[Math.max(0, i - 1)] + 2 * s.snow[i] + s.snow[Math.min(n - 1, i + 1)]) / 4;
    const y = shelfTop(s, x) + 0.6 - v;
    g.quadraticCurveTo(px, py, (px + x) / 2, (py + y) / 2);
    px = x;
    py = y;
  }
  g.closePath();
  const gr = g.createLinearGradient(0, s.top - SNOW_MAX, 0, s.top + 4);
  gr.addColorStop(0, "#ffffff");
  gr.addColorStop(0.6, "#e3effc");
  gr.addColorStop(1, "#a9c6e6");
  g.fillStyle = gr;
  g.fill();
}

function drawWebs(g) {
  g.strokeStyle = "rgba(226,216,246,.34)";
  g.lineWidth = 0.6;
  for (const s of strands) {
    if (s.nodes.length < 10) continue;
    const first = s.key.endsWith("|0");
    const x = first ? s.nodes[0].x + 1 : s.nodes[s.nodes.length - 1].x - 1, d = first ? 1 : -1;
    if (!first && s.nodes[s.nodes.length - 1].y < 2) continue;
    g.beginPath();
    for (let i = 0; i < 5; i++) { const a = i * Math.PI / 8; g.moveTo(x, 0); g.lineTo(x + d * Math.cos(a) * 30, Math.sin(a) * 30); }
    for (const r of [8, 15, 22, 28]) for (let i = 0; i < 4; i++) {
      const a = i * Math.PI / 8, b = a + Math.PI / 8, m = a + Math.PI / 16;
      g.moveTo(x + d * Math.cos(a) * r, Math.sin(a) * r);
      g.quadraticCurveTo(x + d * Math.cos(m) * r * 0.84, Math.sin(m) * r * 0.84, x + d * Math.cos(b) * r, Math.sin(b) * r);
    }
    g.stroke();
  }
}

function drawSpider(g, dt, h) {
  const n = strands.map(s => s.nodes[s.nodes.length - 1]).find(o => o.y < 2);
  if (!n) return;
  spider ||= { y: 4, want: 16, wait: 3 };
  spider.wait -= dt;
  if (Math.hypot(n.x - mouse.x, n.y + spider.y - mouse.y) < 46) { spider.want = 3; spider.wait = 4; }
  else if (spider.wait < 0) { spider.want = rand(5, h - n.y - 6); spider.wait = rand(3, 7); }
  spider.y += (spider.want - spider.y) * Math.min(1, dt * (spider.want < 4 ? 9 : 1.6));
  const y = n.y + spider.y;
  g.strokeStyle = "rgba(225,215,245,.5)";
  g.lineWidth = 0.6;
  g.beginPath();
  g.moveTo(n.x, n.y);
  g.lineTo(n.x, y);
  g.stroke();
  g.strokeStyle = "#1a1226";
  g.lineWidth = 0.9;
  g.beginPath();
  for (const side of [-1, 1]) for (let i = 0; i < 4; i++) { const a = -0.7 + i * 0.5; g.moveTo(n.x, y + 2); g.quadraticCurveTo(n.x + side * 4, y + a * 4 - 1, n.x + side * (5 + (i % 2)), y + 2 + a * 6); }
  g.stroke();
  g.fillStyle = "#1a1226";
  g.beginPath();
  g.ellipse(n.x, y + 3.2, 2.6, 3.2, 0, 0, Math.PI * 2);
  g.fill();
  g.fillStyle = "#ff7a3a";
  g.fillRect(n.x - 1.2, y + 1.4, 0.8, 0.8);
  g.fillRect(n.x + 0.4, y + 1.4, 0.8, 0.8);
}

function drawBar(t, dt = 0) {
  const g = barCtx, dpr = window.devicePixelRatio || 1, w = bar.width / dpr, h = bar.height / dpr;
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, w, h);
  g.lineCap = "round";
  if (kind === "halloween") drawWebs(g);
  for (const s of strands) {
    g.beginPath();
    g.moveTo(s.nodes[0].x, s.nodes[0].y);
    for (let i = 1; i < s.nodes.length - 1; i++) g.quadraticCurveTo(s.nodes[i].x, s.nodes[i].y, (s.nodes[i].x + s.nodes[i + 1].x) / 2, (s.nodes[i].y + s.nodes[i + 1].y) / 2);
    const end = s.nodes[s.nodes.length - 1];
    g.lineTo(end.x, end.y);
    g.strokeStyle = "rgba(0,0,0,.45)";
    g.lineWidth = kind === "halloween" ? 1.6 : 3;
    g.stroke();
    g.strokeStyle = ROPE[kind];
    g.lineWidth = kind === "halloween" ? 0.8 : kind === "winter" || kind === "summer" ? 1.3 : 2;
    g.stroke();
    for (const o of s.hangs) drawHang(g, o, s.nodes[o.i], t);
  }
  if (kind === "halloween") drawSpider(g, dt, h);
  for (const s of shelves) if (s.snow) drawSnow(g, s);
  for (const b of bits) {
    g.globalAlpha = Math.min(1, b.life * (b.rest ? 0.6 : 2));
    if (b.t === "flake") g.drawImage(sprites.flake, b.x - b.size, b.y - b.size, b.size * 2, b.size * 2);
    else if (b.t === "crumb") { g.fillStyle = "#f2f8ff"; g.beginPath(); g.arc(b.x, b.y, b.size / 2, 0, Math.PI * 2); g.fill(); }
    else if (b.t === "fly") { g.globalAlpha *= 0.4 + 0.6 * Math.abs(Math.sin(b.ph)); g.drawImage(sprites.fly, b.x - b.size / 2, b.y - b.size / 2, b.size, b.size); }
    else if (b.t === "bat") { g.save(); g.translate(b.x, b.y); if (b.vx < 0) g.scale(-1, 1); g.drawImage(sprites.bat[Math.sin(b.flap) > 0 ? 0 : 1], -b.size / 2, -b.size / 2, b.size, b.size); g.restore(); }
    else { g.save(); g.translate(b.x, b.y); g.rotate(b.rot); g.scale(b.rest ? 0.9 : 0.35 + 0.65 * Math.abs(Math.cos(b.flip)), 1); g.drawImage(b.img, -b.size / 2, -b.size / 2, b.size, b.size); g.restore(); }
  }
  g.globalAlpha = 1;
  drawGlobe(t, dt);
}

const GLOBE = 36;
function fillGlobe() {
  const n = { winter: 26, spring: 14, summer: 9, autumn: 11, halloween: 12 }[kind] || 0;
  globeDots = Array.from({ length: n }, () => {
    const a = rand(0, 6.3), r = Math.sqrt(Math.random()) * 12;
    return { x: Math.cos(a) * r, y: Math.sin(a) * r, vx: 0, vy: 0, z: rand(0.5, 1), ph: rand(0, 6.3), i: Math.floor(rand(0, 5)) };
  });
}

function shakeGlobe(power = 1) {
  if (!globe || root.dataset.motion === "off") return;
  globeSpin = Math.min(1.6, globeSpin + power);
  for (const d of globeDots) { d.vx += rand(-60, 60) * power; d.vy += rand(-90, 20) * power; }
  barHeat = 260;
  wakeBar();
}

function drawGlobe(t, dt) {
  if (!globeCtx) return;
  const g = globeCtx, dpr = window.devicePixelRatio || 1, c = GLOBE / 2, R = 14.2;
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, GLOBE, GLOBE);
  g.translate(c, c);
  g.save();
  g.beginPath();
  g.arc(0, 0, R - 0.6, 0, Math.PI * 2);
  g.clip();
  const shade = g.createRadialGradient(0, -2, R * 0.55, 0, 0, R);
  shade.addColorStop(0, "rgba(10,16,34,0)");
  shade.addColorStop(1, "rgba(8,12,28,.55)");
  g.fillStyle = shade;
  g.fillRect(-c, -c, GLOBE, GLOBE);
  const floor = { winter: ["#ffffff", "#b9d2ec"], spring: ["#ffd3e1", "#f090b2"], autumn: ["#f0a33c", "#a8461a"] }[kind];
  if (floor) {
    const gr = g.createLinearGradient(0, 7, 0, R);
    gr.addColorStop(0, floor[0]);
    gr.addColorStop(1, floor[1]);
    g.fillStyle = gr;
    g.beginPath();
    g.moveTo(-R, 9.4);
    g.bezierCurveTo(-7, 6.6 + globeSpin * 2, -2, 10.6, 3, 8.4 + globeSpin * 2);
    g.bezierCurveTo(7, 6.8, 11, 9, R, 8.6);
    g.lineTo(R, R);
    g.lineTo(-R, R);
    g.fill();
  }
  globeSpin *= 1 - Math.min(1, dt * 0.55);
  for (const d of globeDots) {
    d.ph += dt * 2;
    const drift = kind === "summer" || kind === "halloween";
    d.vx += (-d.y * globeSpin * 9 + Math.sin(d.ph) * 6 - d.vx * 1.5) * dt;
    d.vy += (d.x * globeSpin * 9 + (drift ? Math.cos(d.ph * 0.7) * 8 - d.y * 0.6 : 9 * d.z) - d.vy * 1.5) * dt;
    d.x += d.vx * dt;
    d.y += d.vy * dt;
    const r = Math.hypot(d.x, d.y);
    if (r > R - 1.5) {
      if (d.y > 5 && !drift && globeSpin < 0.25) { d.x = rand(-7, 7); d.y = -R + 3; d.vx = d.vy = 0; }
      else { const k = (R - 1.5) / r; d.x *= k; d.y *= k; d.vx *= -0.3; d.vy *= -0.3; }
    }
    const size = { winter: 3.4, spring: 4.4, summer: 9, autumn: 5.4, halloween: 7 }[kind] * d.z;
    const img = kind === "winter" ? sprites.flake : kind === "spring" ? sprites.petal[d.i % 4] : kind === "autumn" ? sprites.leaf[d.i] : kind === "summer" ? sprites.fly : art.ember.c;
    g.globalAlpha = drift ? 0.35 + 0.6 * Math.abs(Math.sin(d.ph)) : 0.95;
    g.save();
    g.translate(d.x, d.y);
    if (kind === "spring" || kind === "autumn") g.rotate(d.ph);
    g.drawImage(img, -size / 2, -size / 2, size, size);
    g.restore();
  }
  g.globalAlpha = 1;
  g.restore();
  g.lineWidth = 1.1;
  const rim = g.createLinearGradient(-R, -R, R, R);
  rim.addColorStop(0, "rgba(255,255,255,.95)");
  rim.addColorStop(0.35, "rgba(200,225,255,.35)");
  rim.addColorStop(0.65, "rgba(200,225,255,.18)");
  rim.addColorStop(1, "rgba(255,255,255,.7)");
  g.strokeStyle = rim;
  g.beginPath();
  g.arc(0, 0, R, 0, Math.PI * 2);
  g.stroke();
  g.fillStyle = "rgba(255,255,255,.72)";
  g.beginPath();
  g.ellipse(-6.4, -8, 4.2, 1.7, -0.72, 0, Math.PI * 2);
  g.fill();
  g.fillStyle = "rgba(255,255,255,.35)";
  g.beginPath();
  g.ellipse(8.6, 7, 2.4, 0.9, -0.8, 0, Math.PI * 2);
  g.fill();
}

function wakeBar() {
  if (barRaf || !barLive()) return;
  barLast = 0;
  barRaf = window.requestAnimationFrame(barFrame);
}

function barFrame(now) {
  if (!barLive() || document.hidden || !document.hasFocus()) { barRaf = 0; return; }
  barRaf = window.requestAnimationFrame(barFrame);
  const gap = barLast ? now - barLast : 16;
  if (gap < (barHeat > 0 ? 7 : IDLE_MS)) return;
  barLast = now;
  const dt = Math.min(0.033, gap / 1000);
  feedBar(dt);
  const h = bar.parentElement.clientHeight;
  if (barHeat > 0) {
    const steps = Math.max(1, Math.round(dt / 0.0083));
    let energy = 0;
    for (let i = 0; i < steps; i++) energy = moveStrands(dt / steps);
    barHeat = energy > 0.35 ? Math.max(barHeat, 20) : barHeat - 1;
  }
  moveBits(dt, h);
  drawBar(now / 1000, dt);
}

function trackBar(e) {
  if (!barLive()) return;
  const inside = e.clientY < bar.parentElement.clientHeight + 6;
  if (!inside && mouse.y < -1e3) return;
  const now = e.timeStamp, dt = Math.max(4, now - mouse.t) / 1000;
  const vx = mouse.y > -1e3 ? (e.clientX - mouse.x) / dt : 0, vy = mouse.y > -1e3 ? (e.clientY - mouse.y) / dt : 0;
  mouse.t = now;
  if (!inside) { mouse.x = mouse.y = -1e4; return; }
  mouse.x = e.clientX;
  mouse.y = e.clientY;
  mouse.vx = vx;
  mouse.vy = vy;
  stirBar(mouse.x, mouse.y, vx, vy);
}

function dressBar() {
  const tb = document.getElementById("titlebar");
  if (!tb) return;
  if (!kind) {
    window.cancelAnimationFrame(barRaf);
    barRaf = 0;
    bar?.remove();
    globe?.remove();
    bar = barCtx = globe = globeCtx = null;
    strands = [];
    shelves = [];
    bits = [];
    return;
  }
  sprites ||= makeSprites();
  art ||= makeArt();
  if (!bar) {
    bar = document.createElement("canvas");
    bar.className = "season-bar";
    bar.setAttribute("aria-hidden", "true");
    tb.prepend(bar);
    barCtx = bar.getContext("2d");
    globe = document.createElement("canvas");
    globe.className = "season-globe";
    globe.setAttribute("aria-hidden", "true");
    tb.querySelector(".titlebar-left .brand-logo")?.after(globe);
    globeCtx = globe.getContext("2d");
  }
  globe.width = globe.height = Math.round(GLOBE * (window.devicePixelRatio || 1));
  strands = [];
  shelves = [];
  bits = [];
  spider = null;
  fillGlobe();
  if (!barObs) {
    window.addEventListener("pointermove", trackBar, { passive: true });
    tb.addEventListener("click", e => { if (barLive()) shakeShelf(e.target); });
    tb.querySelector(".titlebar-left .brand-logo")?.addEventListener("pointerenter", () => shakeGlobe());
    barObs = new window.ResizeObserver(() => {
      barDirty ||= window.requestAnimationFrame(layoutBar);
      clearTimeout(barSettle);
      barSettle = setTimeout(() => { barDirty ||= window.requestAnimationFrame(layoutBar); }, 340);
    });
    barObs.observe(tb);
    for (const sel of BAR_STOPS) { const el = tb.querySelector(sel); if (el) barObs.observe(el); }
  }
  layoutBar();
}

function resize() {
  if (!canvas) return;
  const w = window.innerWidth, h = window.innerHeight;
  canvas.width = Math.round(w * window.devicePixelRatio);
  canvas.height = Math.round(h * window.devicePixelRatio);
  const n = density(w, h);
  while (parts.length < n) parts.push(spawn(w, h, true));
  parts.length = n;
}

function stop() {
  window.cancelAnimationFrame(raf);
  raf = 0;
  last = 0;
  parts = [];
  if (ctx) ctx.clearRect(0, 0, canvas.width, canvas.height);
}

function restart() {
  stop();
  kind = seasonFxOn() ? root.dataset.season || "" : "";
  dressBar();
  if (!kind) { if (layer) layer.hidden = true; return; }
  if (!layer) {
    layer = document.createElement("div");
    layer.className = "season-fx";
    layer.setAttribute("aria-hidden", "true");
    canvas = document.createElement("canvas");
    layer.appendChild(canvas);
    const bd = document.getElementById("app-backdrop");
    if (bd) bd.after(layer);
    else document.body.prepend(layer);
    ctx = canvas.getContext("2d");
    window.addEventListener("resize", resize);
    window.addEventListener("focus", wake);
    document.addEventListener("visibilitychange", wake);
  }
  layer.hidden = false;
  if (root.dataset.motion === "off") return;
  resize();
  raf = window.requestAnimationFrame(frame);
}

if (typeof MutationObserver !== "undefined") new MutationObserver(restart).observe(root, { attributes: true, attributeFilter: ["data-motion"] });

(function init() {
  if (typeof window.requestAnimationFrame !== "function" || typeof window.cancelAnimationFrame !== "function") return;
  try { if (!document.createElement("canvas").getContext("2d")) return; } catch (_) { return; }
  const go = () => applySeason(seasonPref());
  if (document.body) go();
  else document.addEventListener("DOMContentLoaded", go, { once: true });
})();
