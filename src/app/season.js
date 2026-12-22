import { apiGet, openSheet, dismissSheet } from "./api.js";
import { enhanceSelects } from "./fancy-select.js";
import { playSfx } from "./ui-sfx.js";
import { showAccent } from "./ui-prefs.js";
import yuiArt from "../assets/yui-pixel.png";

const KEY = "project-season";
export const SEASONS = { auto: "Авто", winter: "Зима", spring: "Весна", summer: "Лето", autumn: "Осень", halloween: "Хэллоуин", off: "Выкл." };

const root = document.documentElement;
let party = null;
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
  if (party && Math.random() < 0.4) return { toy: toyOf(pick(TOY_BOX[party.id])), x: rand(0, w), y: y0, vy: rand(26, 58), sway: rand(10, 26), ph: rand(0, 6.3), sp: rand(0.5, 1.1), k: pick([1, 2, 2]) };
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
  return Math.round(area * ({ winter: 50, spring: 30, autumn: 16, summer: 26, halloween: 5 }[kind] || 0) * (party ? 1.5 : 1));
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
    if (p.toy) {
      p.y += p.vy * dt;
      if (p.y > h + 40) { parts[i] = spawn(w, h, false); continue; }
      ctx.globalAlpha = p.k > 1 ? 0.8 : 0.5;
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(p.toy, Math.round(p.x + Math.sin(p.ph) * p.sway), Math.round(p.y), p.toy.width * p.k, p.toy.height * p.k);
      ctx.imageSmoothingEnabled = true;
      continue;
    }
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
  if (party && i % 2) return { t: "toy", v: ((i - 1) / 2) % TOY_BOX[party.id].length };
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
  } else if (h.t === "toy") {
    const toy = toyOf(TOY_BOX[party ? party.id : "ny"][h.v] || "star"), z = 1.5;
    g.imageSmoothingEnabled = false;
    g.drawImage(toy, -toy.width * z / 2, 0, toy.width * z, toy.height * z);
    g.imageSmoothingEnabled = true;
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
  celebrate();
  dressBar();
  dressHero();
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

const PX_W = 44, PX_H = 44;
const TONES = {
  snow: ["#ffffff", "#e9f1fc", "#c2d3ee", "#93a8d2"],
  bunny: ["#fffdf9", "#f6e9e2", "#dcc6c2", "#ae949f"],
  crab: ["#ffa183", "#f25b43", "#c63834", "#8c2435"],
  face: ["#f9e2c4", "#e8c49a", "#c99b70", "#96694f"],
  quill: ["#93735c", "#6c4d3e", "#4e3632", "#35242b"],
  pump: ["#ffc062", "#f78b2d", "#cc5c20", "#8c3622"],
  apple: ["#ff8d78", "#e23f3a", "#b02534", "#741a30"],
  cloth: ["#8467ab", "#634b89", "#483566", "#302347"],
};

function pixelPen(g) {
  const dot = (x, y, c) => { g.fillStyle = c; g.fillRect(Math.round(x), Math.round(y), 1, 1); };
  const box = (x, y, w, h, c) => { g.fillStyle = c; g.fillRect(Math.round(x), Math.round(y), w, h); };
  const ball = (cx, cy, rx, ry, tones) => {
    for (let y = Math.floor(cy - ry); y <= cy + ry; y++) for (let x = Math.floor(cx - rx); x <= cx + rx; x++) {
      const nx = (x - cx) / rx, ny = (y - cy) / ry, d = nx * nx + ny * ny;
      if (d > 1) continue;
      const v = nx * 0.5 + ny * 0.72 + (d - 0.5) * 0.28;
      dot(x, y, tones[v < -0.42 ? 0 : v < 0.24 ? 1 : v < 0.66 ? 2 : 3]);
    }
  };
  const line = (x0, y0, x1, y1, c, thick = 1) => {
    const n = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0), 1);
    for (let i = 0; i <= n; i++) box(x0 + (x1 - x0) * i / n, y0 + (y1 - y0) * i / n, thick, thick, c);
  };
  const map = (x, y, rows, colors) => rows.forEach((row, j) => [...row].forEach((ch, i) => { if (colors[ch]) dot(x + i, y + j, colors[ch]); }));
  const edge = c => {
    const w = g.canvas.width, h = g.canvas.height, d = g.getImageData(0, 0, w, h).data, on = (x, y) => x >= 0 && y >= 0 && x < w && y < h && d[(y * w + x) * 4 + 3] > 0;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (!on(x, y) && (on(x - 1, y) || on(x + 1, y) || on(x, y - 1) || on(x, y + 1))) dot(x, y, c);
  };
  return { dot, box, ball, line, map, edge };
}

const EYES = { open: ["ow", "oo", "oo"], shut: ["..", "..", "oo"], glad: [".o.", "o.o"] };
function eyes(p, xs, y, s, ink = "#1d1a2b") {
  for (const x of xs) p.map(x + (s.mood === "glad" ? 0 : s.look), y, s.blink ? EYES.shut : s.mood === "glad" ? EYES.glad : EYES.open, { o: ink, w: "#ffffff" });
}

const HEROES = {
  winter(p, s) {
    const b = s.bob, wave = s.wave;
    p.line(12, 31, 6, 29 + (b ? 1 : 0), "#6f4c34");
    p.line(6, 29, 4, 26, "#6f4c34");
    p.line(32, 31, 37, wave ? 24 - wave : 29, "#6f4c34");
    p.line(37, wave ? 24 - wave : 29, 38 + (wave > 1 ? 1 : 0), wave ? 20 - wave : 26, "#6f4c34");
    p.box(2, 23, 4, 4, "#d8433f");
    p.box(wave > 1 ? 38 : 37, wave ? 16 - wave : 23, 4, 4, "#d8433f");
    p.dot(2, 23, "#ff7a6b");
    p.dot(wave > 1 ? 38 : 37, wave ? 16 - wave : 23, "#ff7a6b");
    p.ball(22, 34, 11, 8.6, TONES.snow);
    p.ball(22, 20 + b, 8.6, 7.8, TONES.snow);
    p.box(14, 26 + b, 17, 3, "#d8433f");
    p.box(14, 28 + b, 17, 1, "#a32c37");
    for (let x = 15; x < 31; x += 4) p.box(x, 26 + b, 2, 2, "#f6d9c4");
    p.box(27 - (s.t % 8 > 3 ? 0 : 1), 28 + b, 4, 7, "#d8433f");
    p.box(27 - (s.t % 8 > 3 ? 0 : 1), 34 + b, 4, 1, "#f6d9c4");
    p.box(15, 5 + b, 14, 7, "#34344b");
    p.box(16, 5 + b, 3, 6, "#54546f");
    p.box(15, 10 + b, 14, 2, "#d8433f");
    p.box(11, 12 + b, 22, 2, "#2a2a3d");
    p.box(12, 12 + b, 8, 1, "#54546f");
    p.map(25, 8 + b, ["g.g", "ggg", ".r."], { g: "#58b368", r: "#ff5b52" });
    eyes(p, [18, 25], 17 + b, s);
    p.box(22, 20 + b, 6, 1, "#ff9d3c");
    p.box(22, 21 + b, 4, 1, "#e06d1c");
    p.box(15, 21 + b, 2, 1, "#ffc2c9");
    p.map(18, 23 + b, s.mood === "glad" ? ["o....o", ".oooo."] : ["o...o", ".ooo."], { o: "#3a3650" });
    p.box(21, 32, 2, 2, "#3a3650");
    p.box(21, 37, 2, 2, "#3a3650");
  },
  spring(p, s) {
    const b = s.bob, ear = s.t % 24 > 20 ? 2 : 0;
    p.ball(17, 9 + b, 2.7, 8, TONES.bunny);
    p.box(16, 5 + b, 2, 9, "#f5a9b8");
    if (ear) { p.ball(28, 12 + b, 5, 2.6, TONES.bunny); p.box(26, 12 + b, 6, 1, "#f5a9b8"); } else { p.ball(27, 9 + b, 2.7, 8, TONES.bunny); p.box(26, 5 + b, 2, 9, "#f5a9b8"); }
    p.ball(22, 34, 9.5, 8.6, TONES.bunny);
    p.ball(22, 22 + b, 10, 8, TONES.bunny);
    p.ball(16, 41, 4.4, 2.4, TONES.bunny);
    p.ball(28, 41, 4.4, 2.4, TONES.bunny);
    eyes(p, [17, 25], 20 + b, s);
    p.box(21, 24 + b, 2, 1, "#ee7f97");
    p.map(19, 25 + b, ["o..o..o", ".oo.oo."], { o: "#9a7484" });
    p.box(13, 24 + b, 3, 2, "#fbc4cc");
    p.box(28, 24 + b, 3, 2, "#fbc4cc");
    p.line(22, 38, 22, 33, "#5fa55a");
    p.map(18, 27 + b, ["..pp.pp..", ".ppPpPpp.", ".pPyyyPp.", "..PyyyP..", ".pPyyyPp.", ".ppPpPpp.", "..pp.pp.."], { p: "#ffd3e2", P: "#ff9fc0", y: "#ffd45e" });
    p.ball(15.5, 33, 2.6, 2.2, TONES.bunny);
    p.ball(28.5, 33, 2.6, 2.2, TONES.bunny);
    p.map(27, 12 + b, [".p.p.", "pPyPp", ".pPp.", "..p.."], { p: "#ffd3e2", P: "#ff9fc0", y: "#ffd45e" });
  },
  summer(p, s) {
    const b = s.bob, snap = s.wave ? s.wave % 2 : s.t % 14 > 11 ? 1 : 0;
    for (let i = 0; i < 3; i++) {
      const y = 34 + i * 2, k = (s.t + i) % 4 > 1 ? 1 : 0;
      p.line(12, y, 6 + i, y + 3 + k, "#c63834", 2);
      p.line(31, y, 36 - i, y + 4 - k, "#c63834", 2);
    }
    const claw = (cx, flip) => {
      p.ball(cx, 19 + b - (s.wave ? 4 : 0), 5.6, 5.4, TONES.crab);
      const y = 13 + b - (s.wave ? 4 : 0);
      p.box(cx - 1, y, snap ? 1 : 3, 6, "#0000");
      p.g.clearRect(cx - (flip ? 1 : 2), y - 1, snap ? 1 : 4, 6);
    };
    p.line(10, 32, 7, 24 + b, "#c63834", 3);
    p.line(32, 32, 35, 24 + b, "#c63834", 3);
    claw(7, false);
    claw(36, true);
    p.line(18, 26 + b, 17, 21 + b, "#f25b43", 2);
    p.line(26, 26 + b, 26, 21 + b, "#f25b43", 2);
    p.ball(22, 33 + (b ? 0.5 : 0), 13, 7.6, TONES.crab);
    p.ball(17.5, 18 + b, 3.6, 3.6, ["#ffffff", "#ffffff", "#e3e6f2", "#bac0d8"]);
    p.ball(26.5, 18 + b, 3.6, 3.6, ["#ffffff", "#ffffff", "#e3e6f2", "#bac0d8"]);
    if (s.mood === "glad") {
      p.box(13, 16 + b, 18, 1, "#20202e");
      p.box(13, 17 + b, 8, 4, "#20202e");
      p.box(23, 17 + b, 8, 4, "#20202e");
      p.box(14, 17 + b, 3, 1, "#7fd6ff");
      p.box(24, 17 + b, 3, 1, "#7fd6ff");
    } else eyes(p, [17, 26], 17 + b, s);
    p.map(18, 33, ["o......o", ".oooooo.", s.mood === "glad" ? "..wwww.." : "........"], { o: "#7a1d30", w: "#ffffff" });
    p.box(13, 32, 3, 2, "#ffb39c");
    p.box(29, 32, 3, 2, "#ffb39c");
  },
  autumn(p, s) {
    const b = s.bob, step = s.t % 8 > 3 ? 1 : 0;
    for (let i = 0; i <= 13; i++) {
      const a = Math.PI * (1.12 - i / 13 * 1.16), x = 25 + Math.cos(a) * 12.5, y = 31 - Math.sin(a) * 11 + b;
      p.line(x, y, x + Math.cos(a) * 4.4, y - Math.sin(a) * 4.4, i % 2 ? "#4e3632" : "#6c4d3e", 2);
    }
    p.ball(25, 31 + b, 13.6, 10.6, TONES.quill);
    for (const [x, y] of [[20, 24], [26, 22], [32, 25], [23, 28], [29, 28], [35, 30], [26, 33], [32, 34], [21, 32]]) p.map(x, y + b, ["l.", ".l", ".d"], { l: "#b8957a", d: "#35242b" });
    p.ball(13, 34 + b, 8, 6, TONES.face);
    p.ball(18, 27 + b, 2.6, 2.6, TONES.face);
    p.box(4, 33 + b, 3, 3, "#4a3547");
    p.dot(4, 33 + b, "#8d86a0");
    eyes(p, [11], 31 + b, s);
    p.box(13, 36 + b, 3, 1, "#f3a48c");
    p.map(7, 37 + b, ["o...", ".ooo"], { o: "#7b4b43" });
    p.box(13, 41 - step, 4, 2, "#c99b70");
    p.box(20, 40 + step, 4, 2, "#96694f");
    p.box(30, 41 - step, 4, 2, "#96694f");
    p.ball(28, 16 + b, 5, 4.6, TONES.apple);
    p.line(28, 11 + b, 29, 8 + b, "#5b3b2c");
    p.map(30, 8 + b, [".gg", "ggg", "gg."], { g: "#7cc05a" });
    p.map(14, 13 + b, ["...o...", "o.ooo.o", "ooOyOoo", ".oOyOo.", "..oyo..", "...r..."], { o: "#ff8a2e", O: "#ffa94d", y: "#ffd97a", r: "#b4512a" });
  },
  halloween(p, s) {
    const b = s.bob, up = s.wave;
    p.box(21, 30, 3, 14, "#5b3f2f");
    p.box(21, 30, 1, 14, "#7d5a42");
    p.line(4, 27 - up, 40, 27 + (up ? up : 0), "#5b3f2f", 2);
    p.box(9, 25, 27, 5, "#634b89");
    p.box(9, 25, 27, 1, "#8467ab");
    p.box(13, 28, 19, 11, "#634b89");
    p.box(13, 28, 3, 11, "#8467ab");
    p.box(29, 28, 3, 11, "#483566");
    p.map(13, 38, ["v.vv.vv.v.vv.vv.v.v"], { v: "#483566" });
    p.map(17, 31, ["oooo", "oyyo", "oyyo", "oooo"], { o: "#ff9a3c", y: "#ffd166" });
    p.map(26, 33, ["ggg", "gGg", "ggg"], { g: "#7cc05a", G: "#4c8a45" });
    for (let i = 0; i < 4; i++) { p.line(8, 26 + i, 3, 25 + i * 2, i % 2 ? "#c99a34" : "#f0cb62"); p.line(36, 26 + i, 41, 25 + i * 2, i % 2 ? "#c99a34" : "#f0cb62"); }
    for (let i = 0; i < 5; i++) p.line(17 + i * 2.4, 24, 15 + i * 3.4, 28, i % 2 ? "#c99a34" : "#f0cb62");
    p.ball(22, 17 + b, 11, 8.6, TONES.pump);
    for (const x of [16, 22, 28]) p.line(x, 10 + b, x + (x - 22) * 0.12, 24 + b, "#cc5c20");
    const glow = s.t % 20 > 18 ? "#ffb03a" : "#fff08a";
    if (s.blink) { p.box(15, 17 + b, 5, 1, "#3b1420"); p.box(25, 17 + b, 5, 1, "#3b1420"); } else {
      p.map(14, 13 + b, ["..k...", ".kkk..", "kkykk.", "kyyykk"], { k: "#3b1420", y: glow });
      p.map(25, 13 + b, ["...k..", "..kkk.", ".kkykk", "kkyyyk"], { k: "#3b1420", y: glow });
      if (s.mood === "mad") { p.box(16 + s.look, 15 + b, 2, 2, "#ff2a2a"); p.box(27 + s.look, 15 + b, 2, 2, "#ff2a2a"); }
    }
    p.map(14, 19 + b, s.mood === "mad" ? ["k.k.k..k.k.k.k.k", "kykykyykykykykyk", "kyyyyyyyyyyyyyyk", ".kykykyykykykyk.", "..kkkkkkkkkkkk.."] : ["k..............k", "kkykkykkkkykkykk", ".kkkkyykkyykkkk.", "....kkkkkkkk...."], { k: "#3b1420", y: glow });
    p.box(8, 9 + b, 28, 2, "#372a52");
    p.box(9, 9 + b, 12, 1, "#5d4a83");
    p.box(14, 5 + b, 16, 4, "#463567");
    p.box(17, 2 + b, 11, 3, "#463567");
    p.box(21, 0 + b, 8, 2, "#463567");
    p.box(15, 5 + b, 4, 3, "#6d5897");
    p.box(14, 7 + b, 16, 2, "#ff9a3c");
    if (!s.gone) p.map(34, 19 - up, [".kk..", "kwkk.", "okkkk", ".kkkkk", "..k.k"], { k: "#4b4a66", w: "#ffffff", o: "#ffb03a" });
  },
};

function drawHero(g, name, s) {
  g.clearRect(0, 0, PX_W, PX_H);
  const p = pixelPen(g);
  p.g = g;
  HEROES[name](p, s);
  p.edge("#191624");
}

function drawScare(g, k) {
  const w = g.canvas.width, h = g.canvas.height, p = pixelPen(g), cx = w / 2, cy = h * 0.46;
  g.clearRect(0, 0, w, h);
  p.ball(cx, cy, 46, 33, TONES.pump);
  for (const x of [-34, -18, 0, 18, 34]) for (let y = -31; y <= 31; y++) {
    const bend = x * Math.sqrt(Math.max(0, 1 - (y / 34) ** 2));
    if ((bend / 46) ** 2 + (y / 33) ** 2 < 0.97) p.box(cx + bend, cy + y, 2, 1, x > 0 ? "#a8461d" : "#cc5c20");
  }
  p.box(cx - 5, cy - 39, 9, 9, "#5b7a3a");
  p.box(cx - 5, cy - 39, 3, 9, "#86a653");
  const ink = "#1c0710", glow = "#ffe15c";
  const tri = (side) => {
    for (let y = 0; y < 18; y++) {
      const lo = Math.max(6, Math.round(33 - y * 1.7)), hi = Math.round(34 - y * 0.45);
      for (let x = lo; x <= hi; x++) p.dot(cx + side * x, cy - 22 + y, ink);
      for (let x = lo + 3; x <= hi - 3; x++) if (y < 15) p.dot(cx + side * x, cy - 22 + y, y < 9 ? glow : "#ff9a2e");
    }
    p.ball(cx + side * 21, cy - 10, 3.4, 3.4, ["#ff6a5a", "#ff2222", "#c40d1e", "#7a0718"]);
    p.box(cx + side * 21 - 1, cy - 12, 2, 5, ink);
  };
  tri(-1);
  tri(1);
  const open = Math.round(5 + k * 13);
  for (let x = -34; x <= 34; x++) {
    const curve = Math.round((x / 34) ** 2 * -9), half = Math.round(open * Math.sqrt(1 - (x / 35) ** 2)), top = cy + 11 + curve;
    p.box(cx + x, top, 1, half + 6, ink);
    if (half > 3) p.box(cx + x, top + 3, 1, half, x % 3 ? "#7a0f1c" : "#5c0a18");
    const t = Math.abs(((x + 70) % 10) - 5);
    p.box(cx + x, top + 1, 1, Math.max(0, Math.round((5 - t) * 1.5)), "#fff1c2");
    p.box(cx + x, top + half + 5 - Math.max(0, Math.round((5 - Math.abs(((x + 75) % 10) - 5)) * 1.3)), 1, Math.max(0, Math.round((5 - Math.abs(((x + 75) % 10) - 5)) * 1.3)), "#f0c98a");
  }
  p.edge("#0d0509");
}

const GIRL_W = 104, GIRL_H = 92;
const SKIN = "#ffe9e0", SKIN_D = "#f3c3b8", HAIR = "#4b4660", HAIR_L = "#77718f", HAIR_D = "#332f49", TAIL = "#4c4f78", TAIL_L = "#7078ab", BOW = "#f7f5ff", BOW_D = "#cdc9e6", ROSE = "#a9cdf6", ROSE_D = "#6b9fdc";
const OUTFITS = {
  yui: { name: "Кружевное платье", top: "#f7f5ff", topD: "#cdc9e6", sleeve: "#f7f5ff", cut: "skirt", low: "#8fbcf0", lowD: "#6b9fdc", lowL: "#f7f5ff", sock: "#f7f5ff", shoe: "#4c4f78" },
  school: { name: "Школьная форма", top: "#f7f5fb", topD: "#cfd0e4", sleeve: "#f7f5fb", cut: "skirt", low: "#3a4a86", lowD: "#29356a", lowL: "#5467ad", sock: "#f7f5fb", shoe: "#4b3040" },
  yukata: { name: "Юката", top: "#3f7fc4", topD: "#2d5c9c", sleeve: "#3f7fc4", cut: "robe", low: "#3f7fc4", lowD: "#2d5c9c", lowL: "#ffffff", obi: "#f2c14e", obiD: "#d0932c", dots: ["#ffffff", "#ff9fc0"], sock: SKIN, shoe: "#8a4b32" },
  winter: { name: "Зимнее пальто", top: "#c9536b", topD: "#9a3552", sleeve: "#c9536b", cut: "coat", low: "#c9536b", lowD: "#9a3552", lowL: "#e98397", sock: "#3a3350", shoe: "#7b4b38", hand: "#8fbcf0" },
  witch: { name: "Ведьма", bow: "#ff9a3c", bowD: "#c96a1f", top: "#3b3057", topD: "#2a2140", sleeve: "#3b3057", cut: "skirt", low: "#5a4489", lowD: "#41306a", lowL: "#ff9a3c", sock: "#ff9a3c", shoe: "#2a2140" },
  kimono: { name: "Праздничное кимоно", top: "#d8343f", topD: "#a5222f", sleeve: "#d8343f", cut: "robe", low: "#d8343f", lowD: "#a5222f", lowL: "#ffe3a0", obi: "#ffe3a0", obiD: "#d9a94b", dots: ["#ffd166", "#ffffff"], sock: "#ffffff", shoe: "#3a2432" },
  stage: { name: "Сценический костюм", top: "#4fc3d9", topD: "#2f93ab", sleeve: "#ffffff", cut: "skirt", low: "#ff86ad", lowD: "#d95a86", lowL: "#ffffff", sock: "#ffffff", shoe: "#4fc3d9" },
};
const POSE = { x: 0, y: 0, l: 18, r: 18, le: 8, re: 8, a: 0, b: 0, sway: 0, turn: 0, glad: 0 };
const DANCES = {
  idle: { name: "Без танца", beat: 7, poses: [{}, { y: 1, l: 14, r: 14 }] },
  bon: { name: "Бон-одори", beat: 5, poses: [{ x: -2, l: 60, r: 138, re: 20, sway: -1, a: 1, turn: -18 }, { x: -3, y: 1, l: 50, r: 150, re: 26, sway: -2, turn: -26 }, { l: 92, r: 92, le: 34, re: 34, b: 1, glad: 1 }, { x: 2, l: 138, r: 60, le: 20, sway: 1, b: 1, turn: 18 }, { x: 3, y: 1, l: 150, r: 50, le: 26, sway: 2, turn: 26 }, { l: 92, r: 92, le: 34, re: 34, a: 1, glad: 1 }] },
  wave: { name: "Волна", beat: 4, poses: [{ x: -3, l: 118, r: 158, le: 20, sway: -2, turn: -22 }, { x: -1, y: 1, l: 132, r: 146, sway: -1, a: 1 }, { y: -2, l: 146, r: 146, glad: 1 }, { x: 1, y: 1, l: 146, r: 132, sway: 1, b: 1 }, { x: 3, l: 158, r: 118, re: 20, sway: 2, turn: 22 }, { x: 1, y: 1, l: 146, r: 132, sway: 1, a: 1 }, { y: -2, l: 146, r: 146, glad: 1 }, { x: -1, y: 1, l: 132, r: 146, sway: -1, b: 1 }] },
  hop: { name: "Прыжки", beat: 3, poses: [{ y: 3, l: 22, r: 22, le: 20, re: 20 }, { y: -7, l: 142, r: 142, a: 3, b: 1, glad: 1 }, { y: 2, l: 70, r: 70, le: 30, re: 30 }, { y: -7, l: 142, r: 142, a: 1, b: 3, glad: 1 }, { y: 3, l: 80, r: 80, le: 70, re: 70 }, { l: 60, r: 60, le: 95, re: 95, glad: 1, turn: 12 }] },
  spin: { name: "Поворот", beat: 3, poses: [{ y: 1, l: 60, r: 40 }, { l: 88, r: 88, turn: 90, y: -1 }, { l: 95, r: 95, turn: 180, y: -2 }, { l: 95, r: 95, turn: 270, y: -1 }, { l: 80, r: 100, turn: 360 }, { y: 2, l: 30, r: 140, re: 20, glad: 1, turn: 346 }, { y: 1, l: 26, r: 148, re: 12, glad: 1, turn: 346 }, { y: 2, l: 30, r: 140, re: 20, glad: 1, turn: 346 }] },
  para: { name: "Парапара", beat: 3, poses: [{ x: -1, l: 40, le: 110, r: 146, a: 1 }, { x: 1, l: 146, r: 40, re: 110, b: 1 }, { x: -1, l: 92, r: 92, le: 80, re: 80, a: 1 }, { x: 1, l: 92, r: 92, b: 1, glad: 1 }, { x: -1, l: 146, r: 146, le: -30, re: -30, a: 1 }, { x: 1, l: 30, r: 30, le: 100, re: 100, b: 1 }, { x: -1, l: 60, r: 146, a: 1, turn: -24 }, { x: 1, l: 146, r: 60, b: 1, turn: 24, glad: 1 }] },
  cheer: { name: "", beat: 2, poses: [{ y: 1, l: 120, r: 120, glad: 1 }, { y: -6, l: 146, r: 146, glad: 1, a: 1, b: 1 }] },
};

function poseAt(name, t) {
  const d = DANCES[name], n = d.poses.length, q = ((t / d.beat) % n + n) % n, i = Math.floor(q), f = Math.min(1, (q - i) * 1.2), k = f * f * (3 - 2 * f), a = { ...POSE, ...d.poses[i] }, b = { ...POSE, ...d.poses[(i + 1) % n] }, o = {};
  if (b.turn - a.turn < -180) b.turn += 360;
  for (const key in POSE) o[key] = a[key] + (b[key] - a[key]) * k;
  o.glad = k < 0.5 ? a.glad : b.glad;
  return o;
}
function danceAt(name, t) {
  const s = poseAt(name, t), was = poseAt(name, t - 1.8);
  let w = s.turn - was.turn;
  if (w < -180) w += 360;
  return { ...s, lag: s.x - was.x + Math.sin(t * 0.32) * 0.7, lift: s.y - was.y, whirl: Math.min(1, Math.abs(w) / 58) };
}

const BANGS = [31, 22, 21, 19, 18, 18, 20, 22, 23, 22, 24, 23, 24, 23, 24, 22, 23, 22, 20, 18, 18, 19, 21, 22, 31];
const LOCK = { 26: 11, 27: 11, 28: 10, 29: 8.4, 30: 9.6, 31: 7.4, 32: 9, 33: 11, 34: 12 };
const JAW = [12.6, 12.4, 12, 11.4, 10.6, 9.4, 8, 6, 3.4];
const YUI_EYES = {
  9: ["....k....", "..kkkkk..", ".kkkkkkk.", "kkwNWWNN.", ".rwNNNNN.", ".rwNPPNM.", "..wMPPML.", "...LMLL.."],
  7: ["...k...", "..kkkk.", ".kkkkkk", "kwNWWN.", ".wNNNN.", ".rNPPM.", "..MPML.", "..LLL.."],
  5: ["..k..", ".kkk.", "kkkkk", "wNWN.", "wNNN.", ".NPM.", ".MPL.", ".LL.."],
  3: ["...", "kk.", "kkk", "NW.", "NN.", "PM.", "ML.", "L.."],
};
const EYE_INK = { k: "#2a1c26", r: "#9a5a58", w: "#ffffff", W: "#ffffff", N: "#28336f", P: "#1c2350", M: "#4463b8", L: "#93b6f5" };
const arcEye = (w, up) => {
  const rows = Array.from({ length: 8 }, () => ""), deep = w > 5 ? 2 : 1;
  for (let j = 0; j < 8; j++) for (let i = 0; i < w; i++) { const k = Math.abs((i + 0.5) / w * 2 - 1), q = Math.round(k * k * deep * 1.2); rows[j] += j === (up ? 4 + q : 6 - q) ? "k" : "."; }
  return rows;
};

function drawGirl(g, wear, pose, blink, t = 0) {
  g.clearRect(0, 0, GIRL_W, GIRL_H);
  const p = pixelPen(g), o = OUTFITS[wear], s = { ...POSE, lag: 0, lift: 0, whirl: 0, ...pose }, cx = Math.round(GIRL_W / 2 + s.x * 1.3), y = Math.round(22 + s.y), b = y + 38, floor = Math.round(GIRL_H - 3 + Math.min(0, s.y)), long = o.cut === "robe";
  const rad = d => d * Math.PI / 180, turn = rad(s.turn), C = Math.cos(turn), S = Math.sin(turn), back = C < -0.25;
  const T = ((s.turn + 180) % 360 + 360) % 360 - 180, A = Math.abs(T), aim = Math.sign(T) * (A < 55 ? A : A < 112 ? 55 + (A - 55) * 0.18 : 65.3 + (A - 112) * 1.687), gaze = rad(aim), HC = Math.cos(gaze), HS = Math.sin(gaze), away = HC < -0.25;
  const at = phi => ({ x: Math.sin(rad(phi) + turn), z: Math.cos(rad(phi) + turn) }), on = phi => ({ x: Math.sin(rad(phi) + gaze), z: Math.cos(rad(phi) + gaze) }), depth = sgn => -sgn * S;
  const flow = -s.lag * 1.5 - s.sway * 0.8, half = Math.round(6 * Math.abs(C) + 5 * Math.abs(S)), side = (sgn, low) => sgn * (Math.abs(C) < low ? low * Math.sign(C || 1) : C);

  const tail = sgn => {
    const x0 = cx + sgn * 20 * C - S * 5, len = Math.round(47 - s.whirl * 8 - Math.max(0, s.lift) * 1.4), k0 = side(sgn, 0.2);
    for (let i = 0; i < len; i++) {
      const k = i / len, out = k0 * (Math.sin(k * 2.6) * 8.4 + k * 1.5 + k * (s.whirl * 10 + Math.max(0, s.lift) * 1.6)) + flow * k * k * 2.6 + Math.sin(k * 5 - t * 0.55) * k * 1.2, w = k < 0.1 ? 5 : k < 0.6 ? 8 : Math.max(1, Math.round(8 * (1 - (k - 0.6) / 0.43))), x = Math.round(x0 + out - w / 2), yy = y + 10 + i - Math.round(k * k * s.whirl * 7);
      p.box(x, yy, w, 1, TAIL);
      p.dot(x + (sgn < 0 ? w - 1 : 0), yy, HAIR_D);
      if (w > 3) p.dot(x + (sgn < 0 ? 1 : w - 2), yy, i % 11 < 8 ? TAIL_L : TAIL);
      if (w > 5) p.dot(x + (sgn < 0 ? 4 : w - 5), yy, i % 9 < 6 ? HAIR_D : TAIL);
      if (w > 6 && i % 13 < 4) p.dot(x + (sgn < 0 ? 2 : w - 3), yy, "#8c95c8");
    }
  };
  const bow = sgn => {
    const x = Math.round(cx + sgn * 20.5 * C - S * 5), c = o.bow || BOW, d = o.bowD || BOW_D, tilt = Math.round(flow * 0.5), low = Math.abs(C) < 0.5;
    for (let i = 0; i < 11; i++) { const q = x - 2 + sgn * Math.sign(C || 1) * Math.round(i * (low ? 0.1 : 0.35)) + Math.round(tilt * i / 11); p.box(q, y + 11 + i, 4, 1, i === 9 || i === 4 ? d : c); p.dot(q + (sgn < 0 ? 3 : 0), y + 11 + i, d); }
    p.map(x - 4, y + 6, low ? ["..ccccc..", "..cdcdc..", "..ccrcc..", "..cdcdc..", "..ccccc.."] : ["cccc.cccc", "cdcdcdcdc", "ccccrcccc", "cdcdcdcdc", "cccc.cccc"], { c, d, r: o.bowD || "#a9b7e6" });
  };
  const ear = sgn => {
    const drop = sgn > 0 && t % 46 < 3 ? 1 : 0, tight = Math.max(0.42, Math.abs(HC)), dir = sgn * Math.sign(HC || 1), mid = Math.abs(HC) < 0.42 ? sgn * 3 : sgn * 11 * HC;
    for (let q = -6 + drop; q < 11; q++) {
      const out = 14.4 + Math.min(2.6, (q + 6) * 0.32), inn = q <= 0 ? 13.6 - (q + 6) * 1.34 : 5.6 + q * 1.02;
      for (let v = Math.round(inn); v <= Math.round(out); v++) {
        const x = cx + mid + dir * (v - 11) * tight, fur = !away && Math.abs(HC) > 0.3 && q > -2 && q < 6 && v > Math.max(inn + 0.8, 14 - (q + 2) * 0.75) && v < out - 1.4 + (q % 2 ? 0 : 0.6);
        p.dot(x, y + q, fur ? (q < 0 || v > out - 2.6 ? "#e6d3dd" : "#fbf7fb") : v < inn + 1 && q > 0 ? HAIR_D : v > out - 1 ? (sgn < 0 ? "#8d7f92" : HAIR_D) : q < 1 && v < inn + 1.4 ? HAIR_L : HAIR);
      }
    }
  };
  const width = q => {
    const crown = q <= 17 ? 19.6 * Math.sqrt(Math.max(0, 1 - ((17 - q) / 17.6) ** 2)) : 19.8, face = q < 27 ? crown : q < 31 ? 19.8 - (q - 26) * 0.7 : 17 - (q - 30) * 1.7, nape = q < 31 ? crown : 19 - (q - 30) * 0.7;
    return face + (nape - face) * (1 - HC) / 2;
  };
  const hair = () => {
    const last = away ? 38 : 34;
    for (let q = 0; q <= last; q++) {
      const w = width(q);
      for (let x = -Math.floor(w); x <= Math.floor(w); x++) {
        let phi = Math.asin(Math.max(-1, Math.min(1, x / w))) * 180 / Math.PI - aim;
        phi = ((phi + 180) % 360 + 360) % 360 - 180;
        const ahead = Math.abs(phi) < 90, u = 19.6 * Math.sin(rad(phi)), v = Math.abs(u);
        if (ahead && v < 12.4 && q >= BANGS[Math.round(u) + 12] && (v < (LOCK[q] ?? 11.4) || q > 33)) continue;
        if (ahead && q > 32 && v < 12) continue;
        let c = HAIR;
        const bend = Math.sqrt(Math.min(1, q / 21));
        if (ahead) {
          if (q > 3 && [-11.6, -5, 5, 11.6].some(n => Math.abs(u - n * bend) < 0.5)) c = HAIR_D;
          else if (q > 6 && q < 20 && Math.abs(u - (-3 + ((q - 6) / 13) ** 2 * 5)) < 0.5) c = HAIR_D;
          else if (q > 11 && q < 15 && v < 11 && (Math.round(u) + 24 + q) % 5 > (q === 13 ? 0 : 2)) c = HAIR_L;
          else if (q > 15 && q < 32 && Math.abs(phi + 61 - (q - 15) * 0.2) < 5.4 - Math.abs(q - 23) * 0.5) c = q < 19 ? "#a593a6" : "#d3bcc8";
          else if (v > 13 && q > 20 && Math.abs(v - 15.6) < 0.5) c = HAIR_D;
          else if (q >= BANGS[Math.max(0, Math.min(24, Math.round(u) + 12))] - 1 && v < 11) c = HAIR_D;
        } else if ([-150, -120, 180, 120, 150].some(n => Math.abs(phi - n) < 2.6 || Math.abs(phi + 360 - n) < 2.6)) c = q > 8 ? HAIR_D : HAIR;
        else if (q > 10 && q < 14 && Math.abs((phi + 360) % 30 - 15) < 7 - Math.abs(q - 12) * 3) c = HAIR_L;
        if (c === HAIR && x > w - 3.4) c = HAIR_D;
        p.dot(cx + x, y + q, c);
      }
    }
  };
  const eye = sgn => {
    const e = on(sgn * 20);
    if (e.z < 0.16) return;
    const w = e.z > 0.82 ? 9 : e.z > 0.6 ? 7 : e.z > 0.36 ? 5 : 3, mid = 18.8 * e.x + sgn * (w > 7 ? 0.7 : 0), x = Math.round(cx + mid - (w - 1) / 2), rows = blink ? arcEye(w, false) : s.glad ? arcEye(w, true) : YUI_EYES[w];
    p.map(x, y + 21, sgn < 0 ? rows : rows.map(r => [...r].reverse().join("")), EYE_INK);
  };
  const face = () => {
    const jaw = Math.round(cx + HS * 6.5);
    for (let q = 14; q < 31; q++) { const w = Math.floor(width(q)); for (let x = -w; x <= w; x++) { const e = Math.asin(x / (w + 0.5)) * 180 / Math.PI - aim; if (Math.abs(((e + 180) % 360 + 360) % 360 - 180) < 45) p.dot(cx + x, y + q, SKIN); } }
    JAW.forEach((w, i) => { for (let x = -Math.round(w); x <= Math.round(w); x++) p.dot(jaw + x, y + 31 + i, i > 6 || x > w - 1.4 ? SKIN_D : SKIN); });
  };
  const feature = (phi, wide = 0.3) => { const e = on(phi); return e.z > wide ? { x: cx + 19 * e.x, z: e.z } : null; };
  const looks = () => {
    for (const phi of [-29, 29]) { const e = feature(phi); if (e) { const w = e.z > 0.7 ? 4 : 2; p.box(e.x - w / 2 + (phi < 0 ? 0 : 0.5), y + 30, w, 1, "#ffc4bf"); p.box(e.x - w / 2 + (phi < 0 ? 1 : 0), y + 31, w - 1, 1, "#ffd6d0"); } }
    eye(-1);
    eye(1);
    const m = feature(0, 0.24), ink = { m: "#7d353e", d: "#c4646a", p: "#ff9ea2" };
    if (!m) return;
    if (m.z > 0.5) p.dot(m.x + HS * 1.4, y + 30, "#ffffff");
    const x = cx + 17 * HS;
    if (!s.glad) p.map(Math.round(x) - (m.z > 0.86 ? 2 : m.z > 0.55 ? 1 + (S > 0 ? 1 : 0) : 1), y + 33, m.z > 0.86 ? ["m...m", ".mmm."] : m.z > 0.55 ? ["m..m", ".mm."] : ["mm"], { m: "#a4535c" });
    else if (m.z > 0.86) p.map(Math.round(x) - 3, y + 33, ["mdddddm", "mpppppm", ".ppppp.", "..ppp.."], ink);
    else if (m.z > 0.55) p.map(Math.round(x) - 2 - (HS < 0 ? 0 : 1), y + 33, ["mddddm", "mppppm", ".pppp.", "..pp.."], ink);
    else p.map(Math.round(x - HS * 2) - 1, y + 33, ["mdm", "mpm", ".p."], ink);
  };
  const lace = () => {
    for (let u = -10; u <= 10; u++) { const e = on(Math.asin(u / 19.6) * 180 / Math.PI); if (e.z < 0.12) continue; const a = [0, 1, 2, 1][(u + 12) % 4], drop = y + 6 + Math.round((u / 10) ** 2 * 2.4); p.dot(cx + 18.6 * e.x, drop + a, "#f4f1fc"); p.dot(cx + 18.6 * e.x, drop + 2 - a, "#cfc9e2"); }
    const big = on(-39), tiny = on(-57), low = on(-44), tint = { r: ROSE, R: "#e4f0ff", d: ROSE_D }, pearl = on(-46), clip = on(42);
    if (tiny.z > 0.1) p.map(cx + 19 * tiny.x - 1, y + 13, ["rRr", "Rdr", "rrd"], tint);
    if (big.z > 0.1) p.map(cx + 19 * big.x - (big.z > 0.5 ? 2 : 1), y + 9, big.z > 0.5 ? [".rRr.", "rRddr", "RdRdr", "rdddr", ".rrr."] : [".Rr", "Rdr", "dRd", "rdr"], tint);
    if (low.z > 0.1) p.map(cx + 19 * low.x - 1, y + 14, ["Rrr", "rdR", ".rd"], tint);
    if (pearl.z > 0.1) { const x = cx + 19 * pearl.x, w = Math.round(flow * 0.3); for (const q of [18, 20]) p.dot(x + (q > 18 ? w : 0), y + q, "#ffffff"); p.map(x + w - 1, y + 22, [".w.", "www", ".w."], { w: "#e9f2ff" }); }
    if (clip.z > 0.1) p.map(cx + 19 * clip.x - (clip.z > 0.6 ? 2 : 1), y + 13, clip.z > 0.6 ? ["bbbbbb", "b....b", "b.ss.b", "b....b", "bbbbbb"] : ["bbb", "b.b", "bsb", "b.b", "bbb"], { b: "#6fb4ee", s: "#bfe2ff", ".": HAIR_D });
  };
  const locks = () => {
    for (const sgn of [-1, 1]) {
      const e = on(sgn * 40);
      if (e.z < 0) continue;
      for (let i = 0; i < 15; i++) { const w = i > 11 ? 1 : i > 7 ? 2 : 3, x = Math.round(cx + 17.4 * e.x + flow * (i / 15) ** 2 + (i > 9 ? sgn : 0)); p.box(x - 1, y + 32 + i, w, 1, TAIL); p.dot(x - 1, y + 32 + i, HAIR_D); }
    }
  };
  const muff = sgn => { if (wear === "winter") p.ball(cx + sgn * 18.5 * C - S * 4, y + 20, 4.4, 5, ["#ffffff", "#fff4ea", "#e6cfc6", "#b3949a"]); };
  const arm = (sgn, a1, bend) => {
    const high = a1 > 104, k = side(sgn, 0.35), r1 = rad(high ? Math.min(a1, 108 + (a1 - 104) * 0.2) : a1), r2 = rad(high ? Math.min(176, a1 + 14 + bend) : a1 + bend), x0 = cx + k * 7, y0 = b + 3, l1 = high ? 8.4 : 6, l2 = high ? 9 : 6, x1 = x0 + k * Math.sin(r1) * l1, y1 = y0 + Math.cos(r1) * l1, x2 = x1 + k * Math.sin(r2) * l2, y2 = y1 + Math.cos(r2) * l2, bare = wear === "school" || wear === "stage";
    if (long) for (let i = 0; i <= 11; i++) { const f = i / 11, ax = x1 + (x2 - x1) * f + flow * 0.3 * f, ay = y1 + (y2 - y1) * f; p.box(ax - 1, ay, 3, 9 + (high ? 2 : 0) - Math.round(s.whirl * 3), i > 9 || i < 1 ? o.topD : o.sleeve); if (i === 4 || i === 8) p.dot(ax, ay + 5, o.dots[i === 4 ? 0 : 1]); }
    p.line(x0 - 2, y0 - 2, x1 - 2, y1 - 2, o.sleeve, 4);
    if (wear === "yui") p.ball(x0 + (x1 - x0) * 0.4, y0 + (y1 - y0) * 0.4, 3.6, 3.6, ["#ffffff", "#f7f5ff", "#e4e0f4", "#cdc9e6"]);
    p.line(x1 - 1, y1 - 1, x2 - 1, y2 - 1, bare ? SKIN : o.sleeve, 3);
    if (wear === "yui" || wear === "winter") p.box(x2 - 2, y2 - 1, 4, 2, wear === "yui" ? "#ffffff" : "#fff4ea");
    const hx = Math.round(x2 - 1 + k * Math.sin(r2) * 1.8), hy = Math.round(y2 - 1 + Math.cos(r2) * 1.8);
    p.box(hx, hy, 3, 3, o.hand || SKIN);
    if (wear === "stage" && sgn > 0) p.map(hx - 1 + Math.round(k * Math.sin(r2) * 3), hy - 1 + Math.round(Math.cos(r2) * 3), t % 8 < 4 ? ["..y..", ".yyy.", "yyYyy", ".yyy.", "..y.."] : ["y...y", ".y.y.", "..Y..", ".y.y.", "y...y"], { y: "#ffe15c", Y: "#ffffff" });
  };
  const arms = far => { for (const [sgn, a, e] of [[-1, s.l, s.le], [1, s.r, s.re]]) { const z = depth(sgn); if (far === "back" ? z < -0.4 : z >= -0.4 && (far === "low" ? a <= 104 : a > 104)) arm(sgn, a, e); } };

  for (const q of [-1, 1]) if (depth(q) <= 0.4) tail(q);
  for (const q of [-1, 1]) if (depth(q) < -0.4) { bow(q); muff(q); }
  if (!away) for (let q = 24; q < 40; q++) { const w = Math.round(q < 33 ? 14 : 14 - (q - 32) ** 1.4 * 0.5); p.box(cx - w - HS * 4, y + q, w * 2 + 1, 1, HAIR_D); }
  arms("back");
  const leg = (sgn, up) => {
    const foot = Math.round(floor - up * 2.4), dx = Math.round(sgn * 4.4 * (Math.abs(C) < 0.4 ? 0.4 : C)) - 1, kick = up > 1 ? Math.sign(dx + 1) : 0;
    if (!long) for (let q = b + 16; q <= foot; q++) p.box(cx + dx - 1 + (q > foot - 6 ? kick : 0), q, 4, 1, q > foot - 9 ? o.sock : SKIN);
    else p.box(cx + dx - 1, foot - 2, 5, 2, o.sock);
    p.box(cx + dx + kick - (S < -0.4 ? 3 : S > 0.4 ? 1 : 2), foot, 6, 2, o.shoe);
    p.dot(cx + dx + kick, foot, o.sock);
  };
  leg(-1, s.a);
  leg(1, s.b);
  const low = (top, len, from, to) => {
    const wide = to + s.whirl * (long ? 2 : 5) + Math.abs(s.lift) * (long ? 0.1 : 0.4), n = Math.round(len - (long ? 0 : s.whirl * 2));
    for (let i = 0; i < n; i++) { const k = i / n, w = Math.round(from + (wide - from) * Math.sqrt(k * (long ? k : 1))), dx = Math.round((s.sway - s.lag * 0.5) * k * k * 1.8); for (let x = -w; x <= w; x++) p.dot(cx + x + dx, top + i, x > w - 2 || (!long && i > 1 && (x + 60 + Math.round(s.turn / 9)) % 5 === 0) ? o.lowD : !long && i > 2 && o.lowL !== o.low && x === -w + 2 ? o.lowL : o.low); }
    return [Math.round(wide), Math.round((s.sway - s.lag * 0.5) * 1.8), top + n];
  };
  p.box(cx - 2, b - 1, 5, 3, SKIN_D);
  p.box(cx - half, b + 1, half * 2 + 1, 12, o.top);
  p.box(cx + half - 1, b + 1, 2, 12, o.topD);
  const fx = cx + Math.round(S * 6), front = C > 0.4;
  if (o.cut === "skirt") {
    const [w, dx, end] = low(b + 11, 12, 7, 13);
    if (wear === "yui") {
      p.box(cx - w + dx, end - 3, w * 2 + 1, 2, "#f7f5ff");
      p.box(cx - w + dx, end - 1, w * 2 + 1, 1, "#cdc9e6");
      if (front) for (let i = 0; i < end - b - 15; i++) { const e = 2 + (i >> 1); p.box(fx - e + dx, b + 13 + i, e * 2 + 1, 1, i % 3 === 2 ? "#dfdbf0" : "#f7f5ff"); }
      for (const phi of [-58, 58, 150, 210]) { const q = at(phi); if (q.z > 0.15) p.map(cx + q.x * w * 0.8 - 1 + dx, b + 15, [".r.", "rRr", ".r."], { r: "#dceafc", R: "#ffffff" }); }
    } else p.box(cx - w + dx + 1, end - 2, w * 2 - 1, 1, o.lowL);
    if (wear === "stage" || wear === "yui") for (let x = -w + 1; x < w; x += 3) p.box(cx + x + dx, end, 2, 1, "#ffffff");
  } else if (o.cut === "coat") {
    const [w, dx, end] = low(b + 10, 16, 7, 11);
    if (front) { p.box(fx, b + 2, 1, end - b - 3, o.topD); for (const q of [5, 11, 17]) p.box(fx - 4, b + q, 2, 2, "#ffe3a0"); }
    p.box(cx - w + dx, end - 1, w * 2 + 1, 2, "#fff4ea");
  } else {
    const [, , end] = low(b + 11, 17, 7, 9);
    if (front) p.line(fx + 2, b + 17, fx + 5, end - 1, o.lowD);
    [[-50, 18, 0], [0, 21, 1], [45, 19, 0], [-30, 25, 1], [20, 25, 0], [110, 20, 1], [160, 23, 0], [200, 19, 1], [250, 22, 0]].forEach(([phi, q, c]) => { const e = at(phi); if (e.z > 0.1) p.map(cx + e.x * 6.6 - 1, b + q, [".d.", "ddd", ".d."], { d: o.dots[c] }); });
    p.box(cx - half - 1, b + 9, half * 2 + 3, 6, o.obi);
    p.box(cx - half - 1, b + 12, half * 2 + 3, 1, o.obiD);
    const knot = at(180);
    if (knot.z > -0.1) { const q = Math.round(cx + knot.x * 6), w = Math.max(2, Math.round(6 * knot.z)); p.box(q - w, b + 5, w * 2 + 1, 10, o.obi); p.box(q - 1, b + 5, 3, 10, o.obiD); }
  }
  if (front) {
    if (wear === "school") { p.map(fx - 6, b + 1, ["nnnn.....nnnn", ".nnnn...nnnn.", "..nnnn.nnnn..", "....nrrrn....", "...rrrRrrr...", "...rr.R.rr...", "....r...r...."], { n: "#3a4a86", r: "#e2494f", R: "#a92b3a" }); p.box(cx - half, b + 11, half * 2 + 1, 1, "#cfd0e4"); }
    if (long) for (const n of [0, 1]) { p.line(fx - 4 + n, b, fx + 1 + n, b + 7, n ? o.topD : "#ffffff"); p.line(fx + 5 - n, b, fx + 1, b + 6, n ? o.topD : "#ffffff"); }
    if (wear === "witch") p.map(fx - 3, b + 2, ["oo...oo", "oooOooo", ".ooOoo.", "oo...oo"], { o: "#ff9a3c", O: "#ffd166" });
    if (wear === "yui") { p.map(fx - 6, b, ["ccc.......ccc", "ccccc.r.ccccc", "cdcccrRrcccdc", "ccccdrdrdcccc", "ccd..drd..dcc", ".....d.d....."], { c: "#ffffff", d: "#cdc9e6", r: ROSE, R: "#e4f0ff" }); p.box(cx - half, b + 11, half * 2 + 1, 1, "#4c4f78"); }
    if (wear === "stage") { p.map(fx - 3, b + 2, ["pp...pp", "pppPppp", "pppPppp", "pp.p.pp"], { p: "#ff86ad", P: "#ffffff" }); p.box(cx - half, b + 11, half * 2 + 1, 1, "#ffffff"); }
  } else if (wear === "school") { p.box(cx - half, b + 1, half * 2 + 1, back ? 6 : 4, "#3a4a86"); if (back) p.box(cx - half + 1, b + 5, half * 2 - 1, 1, "#f7f5fb"); }
  if (!away) locks();
  arms("low");
  if (!away) face();
  hair();
  ear(-1);
  ear(1);
  if (!away) { looks(); lace(); }
  for (const q of [-1, 1]) if (depth(q) > 0.4) tail(q);
  for (const q of [-1, 1]) if (depth(q) >= -0.4) { muff(q); bow(q); }
  const top = Math.round(cx + HS * 4);
  if (wear === "witch") {
    const tip = Math.round(flow * 0.5), n = "#4c3d78", d = "#3b3057";
    p.box(top - 14, y + 3, 29, 3, "#2a2140");
    p.box(top - 10, y, 21, 3, "#ff9a3c");
    for (let i = 0; i < 13; i++) { const w = Math.round(10 - i * 0.7), dx = Math.round(i * i * 0.05) + (i > 6 ? tip : 0); p.box(top - w + dx, y - 1 - i, w * 2 + 1, 1, n); p.box(top + w - 2 + dx, y - 1 - i, 3, 1, d); }
    if (!away) p.map(top - 2, y - 1, ["yyyyy", "y...y", "y...y", "y...y", "yyyyy"], { y: "#ffd166" });
  } else if (wear === "winter") {
    p.box(cx - 9, b - 1, 19, 4, "#8fbcf0");
    p.box(cx - 9, b + 2, 19, 1, "#6b9fdc");
    const q = Math.round(cx + S * 5 + (C > 0 ? 4 : -7)), w = Math.round(flow * 0.6);
    if (C > -0.7) for (let i = 0; i < 11; i++) p.box(q + Math.round(w * i / 11), b + 2 + i, 4, 1, i > 8 ? "#ffffff" : i % 4 === 3 ? "#6b9fdc" : "#8fbcf0");
  } else if (wear === "yukata") p.map(top + 4, y - 2, ["..pp..", ".pPPp.", "pPyyPp", "pPyyPp", ".pPPp.", "..pp.."], { p: "#ff9fc0", P: "#ffd0e0", y: "#ffd45e" });
  else if (wear === "kimono") { p.map(top + 3, y - 3, ["..r.r..", ".rwrwr.", "rwwywwr", ".wyyyw.", "rwwywwr", ".rwrwr.", "..r.r.."], { r: "#ff5b52", w: "#ffffff", y: "#ffd45e" }); for (const q of [0, 2]) p.line(top + 9 + q, y + 3, top + 10 + q + Math.round(flow * 0.5), y + 8, "#ffd166"); }
  if (wear !== "witch" && wear !== "yukata" && wear !== "kimono") p.map(top - 6, y - 6 - (s.lift > 2 ? 1 : 0), ["bb.......bb", "bbb.....bbb", "bBww...wwBb", "bBwwwwwwwBb", away ? ".bwwwwwwwb." : ".bwkwwwkwb.", away ? "..wwwwwww.." : "..wpwmwpw..", "..wwwwwww..", "...ww.ww..."], { b: "#7cc4f7", B: "#4f97d8", w: "#ffffff", k: "#4b4660", p: "#ffb9c2", m: "#a08aa0" });
  arms("high");
  p.edge("#191624");
}

const MINI_W = 26, MINI_H = 36;
const GUESTS = {
  senpai: { hair: ["#5f617f", "#3e3e56", "#28283b"], skin: "#ffece0", top: "#3b3742", topD: "#28252e", low: "#33303a", trim: "#d63f41", long: 13, eye: "#5b9be8" },
  kohai: { hair: ["#565a7c", "#383a54", "#252639"], skin: "#ffe2d6", top: "#3b3742", topD: "#28252e", low: "#33303a", trim: "#d63f41", long: 14, eye: "" },
  ram: { hair: ["#ff9dc0", "#ea5d94", "#ad3a70"], skin: "#ffe0dc", top: "#efe6f2", topD: "#c3b2cf", low: "#4a2b45", trim: "#7a2a4c", long: 13, eye: "#e0316e" },
  jiang: { hair: ["#6cb092", "#3d7a5e", "#28543f"], skin: "#f7e8d8", top: "#434f78", topD: "#2f3858", low: "#434f78", trim: "#d9a94b", long: 6, eye: "#4a6cd0" },
  hana: { hair: ["#55788a", "#2f3d4d", "#1c2430"], skin: "#ffe6df", top: "#6fa389", topD: "#477562", low: "#9a7099", trim: "#4a3b36", long: 9, eye: "#3f9cb0" },
};

function drawMini(g, id, t) {
  g.clearRect(0, 0, MINI_W, MINI_H);
  const p = pixelPen(g), o = GUESTS[id], cx = 13, y = 9 + (t % 14 > 6 ? 1 : 0), sway = Math.round(Math.sin(t * 0.22) * 1.2), blink = t % 37 > 34, [L, H, D] = o.hair, ink = "#241c30", robe = id === "jiang" || id === "hana";
  p.box(cx - 7, y + 2, 15, o.long, D);
  for (const q of [-7, 6]) { p.box(cx + q, y + 3, 2, o.long + 2, H); p.dot(cx + q + (q < 0 ? sway : sway + 1), y + o.long + 5, H); }
  if (id === "hana") for (const q of [-7, 7]) { p.box(cx + q - 1, y + 13, 3, 8, H); p.dot(cx + q, y + 14, "#a5e2ff"); p.dot(cx + q, y + 18, "#a5e2ff"); p.box(cx + q - 1, y + 20, 3, 2, L); }
  if (id === "jiang") for (const q of [-7, 7]) { p.box(cx + q - 1, y + 10, 3, 5, H); p.dot(cx + q, y + 13, "#d63f41"); p.box(cx + q, y + 14, 2, 3, L); }
  p.box(cx - 3, 33, 2, 2, robe ? ink : o.skin);
  p.box(cx + 2, 33, 2, 2, robe ? ink : o.skin);
  p.box(cx - 4, 34, 3, 2, ink);
  p.box(cx + 2, 34, 3, 2, ink);
  p.box(cx - 3, y + 12, 7, 7, o.top);
  p.box(cx + 3, y + 12, 1, 7, o.topD);
  for (let i = 0; i < 34 - y - 18; i++) { const w = robe ? 4 + (i >> 2) : 4 + (i >> 1); if (y + 18 + i < (robe ? 34 : 32)) p.box(cx - w, y + 18 + i, w * 2 + 1, 1, i % 2 && !robe ? o.low : hexMix(o.low, "#ffffff", 0.06)); }
  if (id === "senpai" || id === "kohai") { p.map(cx - 3, y + 12, ["r..k..r", ".r.k.r.", "..rRr..", "..r.r.."], { r: o.trim, R: "#ff8a7a", k: o.skin }); p.box(cx - 5, 31, 11, 1, o.trim); p.box(cx - 5, y + 13, 2, 5, o.top); p.box(cx - 5, y + 18, 2, 1, o.skin); if (id === "senpai") { p.line(cx + 4, y + 13, cx + 7, y + 9 - (t % 8 > 3 ? 1 : 0), o.top, 2); p.box(cx + 7, y + 7 - (t % 8 > 3 ? 1 : 0), 2, 2, o.skin); p.dot(cx + 5, y + 12, o.trim); } else { p.box(cx + 4, y + 13, 2, 5, o.top); p.box(cx + 4, y + 18, 2, 1, o.skin); } }
  if (id === "ram") { p.box(cx - 3, y + 12, 7, 2, "#3a2338"); p.map(cx - 2, y + 13, ["r.r", ".R.", "r.r"], { r: "#a8325c", R: "#e0316e" }); p.box(cx - 6, y + 13, 3, 5, "#6d4358"); p.box(cx - 6, y + 17, 3, 1, "#e6d6cf"); p.line(cx + 4, y + 13, cx + 7, y + 12, "#6d4358", 3); p.box(cx + 8, y + 10, 2, 2, "#efe6f2"); p.map(cx + 8, y + 5 - (t % 16 > 13 ? 1 : 0), ["g.g", "gpg", ".g.", ".g."], { g: "#ffd9e6", p: "#ff5b93" }); }
  if (id === "jiang") { p.box(cx - 3, y + 18, 7, 2, "#7a2a44"); p.box(cx - 3, y + 17, 7, 1, o.trim); p.line(cx, y + 12, cx + 2, y + 15, o.trim); const up = t % 10 > 4 ? 1 : 0; for (const q of [-1, 1]) { p.box(cx + (q < 0 ? -8 : 4), y + 13 - up, 5, 3, "#52487a"); p.box(cx + (q < 0 ? -10 : 9), y + 12 - up, 2, 5, "#e8606a"); p.box(cx + (q < 0 ? -11 : 11), y + 13 - up, 1, 2, o.skin); } }
  if (id === "hana") { p.map(cx - 3, y + 12, ["b.kkk.b", "bb.k.bb", ".bb.bb.", "..bbb.."], { b: "#6b4f42", k: "#f6efc4" }); p.box(cx - 3, y + 16, 7, 3, o.trim); p.map(cx - 1, y + 16, ["w.w", ".w.", "w.w"], { w: "#cfd0c4" }); for (const q of [-1, 1]) { p.box(cx + (q < 0 ? -7 : 4), y + 13, 4, 7, q < 0 ? o.top : o.topD); p.box(cx + (q < 0 ? -7 : 4), y + 19, 4, 1, "#4a3b36"); } }
  p.ball(cx, y + 6.5, 6, 5.6, [o.skin, o.skin, o.skin, hexMix(o.skin, "#d98a8a", 0.35)]);
  p.box(cx - 5, y + 9, 2, 1, "#ffb0a8");
  p.box(cx + 4, y + 9, 2, 1, "#ffb0a8");
  if (id === "senpai") { p.map(cx - 4, y + 6, blink ? ["...", "ooo"] : ["ooo", "wbo", ".b."], { o: ink, w: "#ffffff", b: o.eye }); p.map(cx + 2, y + 7, ["ooo.", "...o"], { o: ink }); p.map(cx - 1, y + 10, ["www", ".w."], { w: "#ffffff" }); p.dot(cx - 2, y + 10, "#a34a52"); p.dot(cx + 2, y + 10, "#a34a52"); }
  else if (id === "kohai") { p.map(cx, y + 9, ["mm", "mm"], { m: "#c4606c" }); p.box(cx - 4, y + 9, 1, 2, "#a5e2ff"); }
  else { for (const q of [-4, 2]) p.map(cx + q, y + 6, blink ? ["...", "ooo"] : id === "ram" ? ["ooo", ".b."] : ["ooo", "wbo", ".b."], { o: ink, w: "#ffffff", b: o.eye }); if (id === "hana") for (const q of [-4, 2]) p.box(cx + q, y + 5, 3, 1, "#ffd23f"); p.map(cx - 1, y + 10, id === "ram" ? ["kkk", ".k."] : id === "jiang" ? ["wmw", ".m."] : [".m."], { k: "#3a1628", m: id === "hana" ? "#e08a3c" : "#c4505c", w: "#ffffff" }); }
  const bang = id === "kohai" ? [8, 8, 9, 8, 9, 8, 9, 8, 9, 8, 9, 8, 8] : id === "ram" || id === "senpai" ? [9, 6, 5, 5, 4, 5, 5, 4, 3, 3, 4, 6, 9] : [9, 7, 5, 5, 5, 5, 5, 5, 5, 5, 5, 7, 9];
  for (let x = -6; x <= 6; x++) { const top = Math.round(6 - Math.sqrt(Math.max(0, 1 - (x / 7) ** 2)) * 6.4); for (let q = top; q < bang[x + 6]; q++) p.dot(cx + x, y + q, q === top + 1 && x > -5 && x < 3 ? L : x > 4 || (q > 3 && x % 3 === 0) ? D : H); }
  if (id === "senpai") { p.map(cx + 3, y + 3, ["rrr", "..."], { r: o.trim }); p.map(cx + 3, y + 5, ["..r", "rr."], { r: o.trim }); }
  if (id === "kohai") { p.ball(cx - 1, y - 1, 8, 3, ["#5d5868", "#46424f", "#3a3642", "#2a2731"]); p.box(cx - 6, y + 1, 13, 1, "#2a2731"); p.dot(cx - 1, y - 5, "#46424f"); }
  if (id === "ram") for (const q of [-1, 1]) p.map(cx + (q < 0 ? -10 : 6), y - 3, q < 0 ? [".hhh.", "hHdh.", "hd.hh", "hh...", ".h..."] : [".hhh.", ".hdHh", "hh.dh", "...hh", "...h."], { h: "#cfc0b0", H: "#f3e9dc", d: "#8d7c72" });
  if (id === "jiang") { p.box(cx - 6, y - 4, 13, 4, "#6a2740"); p.box(cx - 7, y - 5, 15, 1, o.trim); p.box(cx - 6, y, 13, 1, o.trim); p.box(cx - 1, y - 7, 4, 2, "#e9dfd6"); p.box(cx - 4, y - 2, 4, 9, "#f1c95c"); p.map(cx - 3, y - 1, ["r.", "rr", ".r", "rr", "r.", "rr"], { r: "#c9362f" }); p.line(cx + 7, y - 3, cx + 8, y + 4, o.trim); }
  if (id === "hana") for (const q of [-6, 6]) { p.ball(cx + q, y - 1, 3, 3, [L, H, H, D]); p.box(cx + q - 1, y + 2, 3, 1, "#e2b15c"); }
  p.edge("#191624");
}

function drawMic(p, x, y, r, t, lit) {
  const big = r > 12, mix = q => hexMix("#b45cf0", "#58d5ee", Math.max(0, Math.min(1, (q + r) / (2 * r)))), dim = c => (lit ? c : hexMix(c, "#0d1122", 0.3));
  p.ball(x, y, r, r, ["#10152a", "#0d1122", "#0a0d1b", "#080a15"]);
  for (let a = 0; a < 90; a++) { const v = a * Math.PI / 45, c = Math.cos(v), s = Math.sin(v); if (Math.abs(s) > 0.24 && Math.abs(c) > 0.3) p.dot(x + c * (r - 0.6), y + s * (r - 0.6), dim(mix(c * r))); }
  const rows = big
    ? ["..eaeae..", ".leaeaed.", "lleaeaedd", "l.aaaaa.d", "lleaaaedd", "l.aaaaa.d", "lleaaaedd", "l.aaaaa.d", "lleaaaedd", "llaaaaadd"]
    : [".eae.", "leaed", "l.a.d", "leaed", "l.a.d", "leaed"];
  const mw = rows[0].length >> 1, top = y - (big ? 11 : 7), foot = top + rows.length;
  p.map(x - mw, top, rows, { l: "#c39bea", d: "#7cc3e0", a: "#dfe5f2", e: "#8e96b4" });
  for (let i = -mw - 1; i <= mw + 1; i++) p.dot(x + i, foot + (Math.abs(i) === mw + 1 ? -2 : Math.abs(i) === mw ? 0 : 1), dim(mix(i * 2)));
  p.box(x, foot + 2, 1, big ? 5 : 3, "#b9c0dc");
  p.box(x - mw, foot + (big ? 7 : 5), mw * 2 + 1, 1, "#b9c0dc");
  const wave = big ? [0, 1, 3, 1, 5, 2, 0] : [0, 2, 1, 3, 0];
  wave.forEach((h, i) => { const beat = Math.max(h ? 1 : 0, Math.round(h * (0.65 + 0.35 * Math.sin(t * 0.8 + i * 1.7)))); for (const s of [-1, 1]) p.box(x + s * (r + 1 - i), y - beat + (big ? 0 : 0), 1, beat * 2 + 1, dim(mix(s * (r - i)))); });
}

const SCENE_W = 176, SCENE_H = 100, GROUND = 78;
const SKY = {
  dawn: { bands: ["#5f6db2", "#8f86c0", "#d29cb8", "#f3bca4", "#ffdcae"], tint: "#7a4a78", k: 0.16 },
  day: { bands: ["#4b97de", "#69afea", "#8ec8f3", "#b4def8", "#daf0fb"], tint: "#4b97de", k: 0 },
  dusk: { bands: ["#382e69", "#683e7f", "#b1507a", "#e97a5f", "#ffb466"], tint: "#3a2352", k: 0.34 },
  night: { bands: ["#0d0f2d", "#141941", "#1d2655", "#28376c", "#374a82"], tint: "#11163c", k: 0.56 },
};
const LAND = {
  winter: ["#eaf2fd", "#cfdef4", "#b3c7e6"], spring: ["#9ad873", "#7cc05a", "#64a84c"], summer: ["#f7dfa6", "#ecc884", "#dbb06a"], autumn: ["#d49a52", "#bb7d3f", "#a1652f"], halloween: ["#5b4d63", "#4a3d53", "#3a2f43"],
};
const FESTS = [
  { id: "ny", name: "Новый год", on: [1231, 101], accent: "amber", star: "yui", kind: "winter", wear: "kimono", dance: "bon", guests: [["hana", 12]], props: ["torii", "kadomatsu", "lanterns", "fireworks"] },
  { id: "setsubun", name: "Сэцубун", on: [203, 203], accent: "amber", star: "kohai", kind: "winter", wear: "winter", dance: "hop", guests: [["senpai", 18], ["kohai", 38]], props: ["torii", "oni"] },
  { id: "valentine", name: "День влюблённых", on: [214, 214], accent: "sakura", star: "ram", kind: "winter", wear: "school", dance: "spin", guests: [["ram", 30]], props: ["hearts"] },
  { id: "hina", name: "Хинамацури", on: [303, 303], accent: "sakura", star: "hana", kind: "spring", wear: "kimono", dance: "bon", guests: [["hana", 16]], props: ["hina"] },
  { id: "hanami", name: "Ханами", on: [327, 327], accent: "sakura", star: "senpai", kind: "spring", wear: "school", dance: "wave", guests: [["kohai", 22], ["senpai", 42]], props: ["picnic", "lanterns"] },
  { id: "kodomo", name: "Кодомо-но хи", on: [505, 505], accent: "sky", star: "kohai", kind: "spring", wear: "school", dance: "hop", guests: [["kohai", 36]], props: ["koi"] },
  { id: "tanabata", name: "Танабата", on: [707, 707], accent: "violet", star: "hana", kind: "summer", wear: "yukata", dance: "spin", guests: [["hana", 38]], props: ["milky", "bamboo"] },
  { id: "natsu", name: "Летний мацури", on: [815, 815], accent: "original", star: "yui", kind: "summer", wear: "yukata", dance: "bon", guests: [["senpai", 14], ["kohai", 34]], props: ["stalls", "lanterns", "fireworks"] },
  { id: "tsukimi", name: "Цукими", on: [0, 0], accent: "violet", star: "hana", kind: "autumn", wear: "yukata", dance: "wave", guests: [["hana", 46]], props: ["moon", "dango"] },
  { id: "anime", name: "День аниме", on: [1022, 1022], accent: "violet", star: "yui", kind: "autumn", wear: "stage", dance: "wave", guests: [["kohai", 10], ["ram", 34]], props: ["screen"] },
  { id: "halloween", name: "Хэллоуин", on: [1031, 1031], accent: "amber", star: "jiang", kind: "halloween", wear: "witch", dance: "spin", guests: [["jiang", 38], ["ram", 14]], props: ["moon", "pumpkins"] },
  { id: "momiji", name: "Момидзи", on: [1123, 1123], accent: "original", star: "hana", kind: "autumn", wear: "kimono", dance: "wave", guests: [["hana", 32]], props: ["torii"] },
  { id: "xmas", name: "Рождество", on: [1225, 1225], accent: "mint", star: "senpai", kind: "winter", wear: "winter", dance: "hop", guests: [["senpai", 24], ["kohai", 44]], props: ["tree", "lights"] },
];
const SEASON_SCENE = {
  winter: { id: "winter", name: "Зимний день", kind: "winter", wear: "winter", dance: "wave", guests: [["senpai", 24], ["kohai", 44]], props: [] },
  spring: { id: "spring", name: "Весенний день", kind: "spring", wear: "yui", dance: "hop", guests: [["hana", 30]], props: [] },
  summer: { id: "summer", name: "Летний день", kind: "summer", wear: "stage", dance: "wave", guests: [["ram", 34]], props: [] },
  autumn: { id: "autumn", name: "Осенний день", kind: "autumn", wear: "school", dance: "spin", guests: [["kohai", 34]], props: [] },
  halloween: { id: "halloween", name: "Хэллоуин", kind: "halloween", wear: "witch", dance: "spin", guests: [["jiang", 38], ["ram", 14]], props: ["moon", "pumpkins"] },
};

const signAt = sc => (sc.props.includes("screen") ? null : sc.props.includes("stalls") ? [25, 40] : sc.props.includes("koi") || sc.props.includes("torii") || sc.props.includes("hina") ? [150, 41] : sc.props.includes("tree") ? [16, 40] : [58, 40]);
const hexMix = (a, b, k) => {
  const n = c => [1, 3, 5].map(i => parseInt(c.slice(i, i + 2), 16)), x = n(a), y = n(b);
  return `#${x.map((v, i) => Math.round(v + (y[i] - v) * k).toString(16).padStart(2, "0")).join("")}`;
};
const skyAt = (h, cold) => (h >= 5 && h < 8 ? "dawn" : h >= 8 && h < (cold ? 16 : 18) ? "day" : h >= (cold ? 16 : 18) && h < (cold ? 18 : 21) ? "dusk" : "night");
const noise = (x, y) => { const v = Math.sin(x * 127.1 + y * 311.7) * 43758.5453; return v - Math.floor(v); };

function drawBack(g, sc, part, hour) {
  const p = pixelPen(g), sky = SKY[part], T = c => hexMix(c, sky.tint, sky.k), dark = part === "night" || part === "dusk", k = sc.kind;
  sky.bands.forEach((c, i) => {
    p.box(0, i * 14, SCENE_W, 14 + (i === 4 ? 10 : 0), c);
    if (i) for (let x = 0; x < SCENE_W; x++) { if (x % 2) p.dot(x, i * 14 - 1, c); else p.dot(x, i * 14, sky.bands[i - 1]); if (x % 4 === 1) p.dot(x, i * 14 - 3, c); }
  });
  if (part === "night") for (let i = 0; i < 46; i++) p.dot(noise(i, 1) * SCENE_W, noise(i, 2) * 52, i % 5 ? "#b9c6f2" : "#ffffff");
  if (sc.props.includes("milky")) for (let i = 0; i < 520; i++) { const x = noise(i, 7) * SCENE_W, off = (noise(i, 8) + noise(i, 9) - 1) * 13; p.dot(x, 40 - x * 0.2 + off, ["#ffffff", "#c9d6ff", "#ffc9ec", "#8fa5ea"][i % 4]); }
  if (sc.props.includes("moon")) p.ball(136, 25, 17, 17, k === "halloween" ? ["#ffe9a8", "#ffd271", "#f4ae4f", "#d98a3c"] : ["#fffdf0", "#fff3c4", "#f3dc98", "#e0c077"]);
  else if (part === "night") { p.ball(sc.props.includes("screen") ? 163 : 142, sc.props.includes("screen") ? 9 : 18, 8, 8, ["#fffdf0", "#fff3c4", "#f0dda4", "#d9bf83"]); p.ball(sc.props.includes("screen") ? 167 : 146, sc.props.includes("screen") ? 7 : 16, 7, 7, [sky.bands[0], sky.bands[0], sky.bands[1], sky.bands[1]]); }
  else { const t = part === "day" ? (hour - 8) / 10 : part === "dawn" ? -0.05 : 0.95, y = part === "day" ? 16 : 56; p.ball(24 + t * 120, y, 8, 8, part === "day" ? ["#ffffff", "#fff6c9", "#ffe38a", "#ffd25e"] : ["#fff0b0", "#ffd07a", "#ff9f5e", "#f07850"]); }
  for (let y = 34; y < 72; y++) {
    const w = (y - 34) * 1.45 + 7, c = y < 45 + (noise(y, 4) * 3 | 0) ? "#f4f7ff" : "#6f83b8";
    p.box(52 - w, y, w * 2, 1, T(c));
    p.box(52 + w * 0.25, y, w * 0.75, 1, T(c === "#f4f7ff" ? "#c9d5ee" : "#5a6ca0"));
  }
  if (k === "summer") {
    p.box(0, 64, SCENE_W, 15, T("#2f86c9"));
    p.box(0, 64, SCENE_W, 1, T("#9fdcf5"));
    for (let i = 0; i < 34; i++) p.box(noise(i, 3) * SCENE_W, 66 + noise(i, 5) * 11, 3 + noise(i, 6) * 6, 1, T(i % 3 ? "#5fb1e4" : "#bfe9fb"));
    if (!dark) for (const [x, y, r] of [[118, 48, 11], [132, 44, 14], [148, 50, 12], [160, 54, 9]]) p.ball(x, y, r, r * 0.8, ["#ffffff", "#ffffff", "#e6f2fb", "#c9dff0"].map(T));
  } else {
    for (let i = 0; i < 17; i++) {
      const x = i * 11 - 4, h = 7 + Math.floor(noise(i, 11) * 9), y = 77 - h, wall = T(k === "halloween" ? "#54455f" : ["#c9b8a8", "#b5a7b4", "#d2c3ae"][i % 3]);
      p.box(x, y, 10, h + 2, wall);
      for (let q = 0; q < 4; q++) p.box(x - 1 + q, y - 1 - q, 12 - q * 2, 1, T(k === "winter" && q < 3 ? "#eef4fd" : ["#6a5470", "#7d4b4b", "#4f6079"][i % 3]));
      if (noise(i, 12) > 0.3) p.box(x + 3, y + 3, 2, 2, dark ? "#ffd878" : T("#7f98b8"));
      if (noise(i, 13) > 0.5 && h > 9) p.box(x + 6, y + 3, 2, 2, dark ? "#ffc35a" : T("#7f98b8"));
    }
  }
  const land = LAND[k].map(T);
  p.box(0, GROUND, SCENE_W, SCENE_H - GROUND, land[1]);
  p.box(0, GROUND, SCENE_W, 2, land[0]);
  for (let i = 0; i < 90; i++) p.box(noise(i, 21) * SCENE_W, GROUND + 3 + noise(i, 22) * 18, 1 + (i % 3), 1, i % 2 ? land[0] : land[2]);
  p.box(0, SCENE_H - 5, SCENE_W, 1, land[2]);
  if (k === "autumn") for (let i = 0; i < 50; i++) p.dot(noise(i, 31) * SCENE_W, GROUND + 2 + noise(i, 32) * 19, T(["#ff8a2e", "#e24b32", "#ffd166"][i % 3]));
  if (k === "spring") for (let i = 0; i < 44; i++) p.dot(noise(i, 31) * SCENE_W, GROUND + 2 + noise(i, 32) * 19, T(["#ffd3e2", "#ffffff", "#ff9fc0"][i % 3]));
  const tree = (x, y, tones, s = 1) => {
    p.line(x, y, x + 1, y - 22 * s, T("#5b3f35"), 3);
    p.line(x + 1, y - 14 * s, x + 8 * s, y - 24 * s, T("#5b3f35"), 2);
    p.line(x, y - 12 * s, x - 7 * s, y - 22 * s, T("#5b3f35"), 2);
    for (const [dx, dy, r] of [[-9, -25, 9], [9, -27, 10], [0, -34, 11], [-3, -24, 8], [14, -21, 6], [-15, -20, 6]]) p.ball(x + dx * s, y + dy * s, r * s, r * 0.82 * s, tones.map(T));
    for (let i = 0; i < 26; i++) p.dot(x + (noise(i, x) - 0.5) * 40 * s, y - (16 + noise(i, x + 1) * 26) * s, T(tones[0]));
  };
  const fir = (x, y, s, snow) => { p.box(x - 1, y - 4, 3, 5, T("#5b3f35")); for (let q = 0; q < 3; q++) for (let i = 0; i < 9 * s; i++) { const w = i * 0.8 + 1 + q * 1.5 * s, yy = y - 4 - q * -0 - (3 - q) * 7 * s + i; p.box(x - w, yy, w * 2 + 1, 1, T(snow && i < 3 ? "#f2f7ff" : i > 6 * s ? "#235a48" : "#2f7a5c")); } };
  if (k === "winter") { fir(10, 84, 1.3, 1); fir(27, 80, 0.9, 1); fir(168, 84, 1.4, 1); fir(154, 80, 0.8, 1); }
  if (k === "spring") { tree(14, 86, ["#ffe3ee", "#ffbdd5", "#f592b5", "#c96a93"]); tree(164, 86, ["#ffe3ee", "#ffbdd5", "#f592b5", "#c96a93"], 1.05); }
  if (k === "autumn") { tree(14, 86, ["#ffc062", "#f5862a", "#d2512a", "#8e3226"]); tree(164, 86, ["#ff9c6a", "#e2452f", "#b22c30", "#6f1f2c"], 1.05); }
  if (k === "halloween") { p.line(16, 88, 18, 44, "#2a2033", 4); p.line(18, 58, 4, 42, "#2a2033", 2); p.line(19, 52, 34, 36, "#2a2033", 2); p.line(30, 40, 40, 42, "#2a2033", 1); p.line(18, 46, 14, 32, "#2a2033", 2); p.line(8, 46, 2, 48, "#2a2033", 1); }
  if (k === "summer" && !sc.props.length) { p.line(18, 88, 22, 52, T("#a8764a"), 3); for (const [dx, dy] of [[-16, 4], [-12, -7], [2, -11], [15, -6], [18, 5]]) p.line(23, 51, 23 + dx, 51 + dy, T("#3f9a55"), 3); p.ball(152, 92, 8, 3, ["#ff6f6f", "#ff6f6f", "#d94a5a", "#d94a5a"].map(T)); }
  const sign = signAt(sc);
  if (sign) { p.box(sign[0] - 5, sign[1] + 7, 2, 78 - sign[1] - 7, T("#4a3a44")); p.box(sign[0] + 4, sign[1] + 7, 2, 78 - sign[1] - 7, T("#4a3a44")); }
  if (sc.props.includes("torii")) {
    const x = 88, r = T("#d8412f"), d = T("#a32a2a");
    for (const q of [-17, 14]) { p.box(x + q, 46, 4, 36, r); p.box(x + q + 3, 46, 1, 36, d); p.box(x + q - 1, 80, 6, 3, T("#4a3a44")); }
    p.box(x - 24, 41, 49, 4, r); p.box(x - 26, 39, 53, 2, T("#3b2c3a")); p.box(x - 27, 38, 4, 1, T("#3b2c3a")); p.box(x + 24, 38, 4, 1, T("#3b2c3a")); p.box(x - 24, 44, 49, 1, d);
    p.box(x - 19, 52, 39, 3, r); p.box(x - 3, 45, 7, 7, T("#3b2c3a")); p.box(x - 1, 46, 3, 5, "#ffd166");
    if (k === "winter") p.box(x - 26, 37, 53, 2, T("#f2f7ff"));
  }
  if (sc.props.includes("kadomatsu")) for (const x of [44, 132]) { [["#7cc05a", -4, 14], ["#8fd06b", 0, 19], ["#7cc05a", 4, 16]].forEach(([c, dx, h]) => { p.box(x + dx - 1, 92 - h, 3, h, T(c)); p.box(x + dx - 1, 92 - h, 2, 2, T("#eaf7c9")); p.box(x + dx - 1, 92 - h + 7, 3, 1, T("#4c8a45")); }); p.box(x - 7, 88, 15, 6, T("#c99a5a")); p.box(x - 7, 90, 15, 1, T("#f7f2e8")); p.ball(x - 6, 87, 3, 3, ["#3f9a55", "#2f7a5c", "#2f7a5c", "#235a48"].map(T)); p.ball(x + 7, 87, 3, 3, ["#3f9a55", "#2f7a5c", "#2f7a5c", "#235a48"].map(T)); p.box(x - 1, 86, 3, 3, "#ff5b52"); }
  if (sc.props.includes("stalls")) for (const [x, c, icon] of [[6, "#e2494f", 0], [132, "#3f7fc4", 1]]) {
    p.box(x + 2, 62, 2, 30, T("#7b5340")); p.box(x + 34, 62, 2, 30, T("#7b5340")); p.box(x + 4, 63, 30, 16, dark ? "#ffdf9a" : T("#e9cfa3")); p.box(x + 1, 78, 36, 13, T("#a8704a")); p.box(x + 1, 78, 36, 2, T("#d39a68"));
    for (let i = 0; i < 38; i++) p.box(x + i, 54 + (i < 2 || i > 35 ? 2 : 0), 1, 9 + (i % 6 < 3 ? 1 : 0), Math.floor(i / 6) % 2 ? "#fbf4ea" : c);
    if (icon) { p.box(x + 9, 70, 20, 8, "#7fd3ee"); p.map(x + 12, 72, ["rr.r", "rrrr", "rr.r"], { r: "#ff6a3c" }); p.map(x + 21, 74, ["r.rr", "rrrr"], { r: "#ff8f5e" }); } else { for (let i = 0; i < 4; i++) p.ball(x + 9 + i * 6, 75, 2.6, 2.4, ["#f3c98f", "#d99750", "#b06f38", "#8a4f2c"]); p.map(x + 14, 64, [".rrr.", "rkrkr", "rrrrr", "r.r.r"], { r: "#e2494f", k: "#2b1d3a" }); }
  }
  if (sc.props.includes("bamboo")) for (const [x, h, l] of [[30, 66, 6], [148, 72, -7]]) {
    p.line(x, 92, x + l, 92 - h, T("#5fa55a"), 3);
    for (let i = 1; i < 8; i++) { const yy = 92 - h * i / 8, xx = x + l * i / 8; p.box(xx - 1, yy, 5, 1, T("#3f7a45")); if (i > 2) { p.line(xx, yy, xx - 9, yy + 4, T("#7cc05a"), 2); p.line(xx + 2, yy, xx + 11, yy + 5, T("#7cc05a"), 2); } }
  }
  if (sc.props.includes("hina")) for (let i = 0; i < 4; i++) { const w = 26 + i * 8, y = 58 + i * 8; p.box(88 - w, y, w * 2, 9, T("#d8343f")); p.box(88 - w, y, w * 2, 1, T("#ff7a6b")); if (i < 3) for (let j = 0; j <= i + 1; j++) { const x = 88 - w + 6 + j * (w * 2 - 12) / (i + 1) - 2; p.box(x - 1, y - 5, 6, 5, T(["#5a4489", "#ff86ad", "#3f7fc4"][(i + j) % 3])); p.box(x, y - 9, 4, 4, T(SKIN)); p.box(x, y - 10, 4, 2, T("#2b1d3a")); } }
  if (sc.props.includes("picnic")) { for (let i = 0; i < 10; i++) p.box(98 + i, 84 + i, 52, 1, T(i % 4 < 2 ? "#5f86d9" : "#f7f5fb")); p.box(112, 84, 8, 4, T("#2b1d3a")); p.box(113, 84, 6, 2, T("#ffb3c8")); p.box(128, 83, 5, 5, T("#7cc05a")); }
  if (sc.props.includes("dango")) { p.box(28, 84, 18, 2, T("#d9a56a")); p.box(31, 86, 12, 7, T("#a8704a")); for (const [x, y] of [[32, 81], [37, 81], [42, 81], [34.5, 77], [39.5, 77], [37, 73]]) p.ball(x, y, 2.6, 2.6, ["#ffffff", "#fbf7f0", "#e5dccf", "#c9bdb0"]); for (let i = 0; i < 9; i++) { const x = 148 + i * 3; p.line(x, 92, x + 4 - (i % 3), 66 - (i % 4) * 3, T("#b9a06a")); p.line(x + 4 - (i % 3), 66 - (i % 4) * 3, x + 8 - (i % 3), 70 - (i % 4) * 3, T("#f3e3b8"), 2); } }
  if (sc.props.includes("screen")) { p.box(24, 16, 128, 58, "#241c33"); p.box(27, 19, 122, 52, "#0f0b18"); p.box(34, 74, 3, 14, T("#3b2c3a")); p.box(140, 74, 3, 14, T("#3b2c3a")); }
  if (sc.props.includes("tree")) { const x = 150; p.box(x - 2, 82, 5, 8, T("#6f4c34")); for (let q = 0; q < 4; q++) for (let i = 0; i < 16; i++) { const w = 3 + q * 4 + i * 0.95; p.box(x - w, 22 + q * 14 + i, w * 2 + 1, 1, T(i > 12 ? "#1f5442" : i < 3 && q ? "#3f9470" : "#2c7356")); } for (const [bx, c, r] of [[62, "#e2494f", "#ffd166"], [73, "#4f9bff", "#ffffff"], [118, "#7cc05a", "#ff5b52"]]) { p.box(bx, 86, 10, 8, T(c)); p.box(bx + 4, 86, 2, 8, T(r)); p.box(bx, 89, 10, 1, T(r)); } }
  if (sc.props.includes("cake")) { p.box(74, 84, 30, 9, T("#f7e3d2")); p.box(74, 84, 30, 2, "#ff9fc0"); for (let i = 0; i < 6; i++) p.box(75 + i * 5, 86, 2, 2, "#ff9fc0"); p.box(79, 76, 20, 8, T("#fff4ea")); p.box(79, 76, 20, 2, "#ff9fc0"); p.box(72, 93, 34, 2, T("#cfd0e4")); }
}

function drawFront(g, sc, part, t) {
  const p = pixelPen(g), dark = part === "night" || part === "dusk", has = x => sc.props.includes(x), k = sc.kind, wrap = (v, m) => ((v % m) + m) % m;
  const glow = (x, y, r, c) => { g.globalAlpha = 0.16; p.ball(x, y, r, r, [c, c, c, c]); p.ball(x, y, r * 0.62, r * 0.62, [c, c, c, c]); g.globalAlpha = 1; };
  const sign = signAt(sc);
  if (sign) { if (dark) glow(sign[0], sign[1], 16, t % 60 > 57 ? "#58d5ee" : "#a06af0"); drawMic(p, sign[0], sign[1], 9, t, dark || t % 40 < 20); }
  if (has("fireworks") && dark) for (let i = 0; i < 3; i++) {
    const age = wrap(t + i * 13, 39), seed = Math.floor((t + i * 13) / 39) * 3 + i, x = 22 + noise(seed, 1) * 132, y = 10 + noise(seed, 2) * 20, c = ["#ff5b6e", "#ffd45e", "#7fe0ff", "#b78bff", "#8df08a"][Math.floor(noise(seed, 3) * 5)];
    if (age < 7) p.box(x, y + (7 - age) * 7, 1, 3, "#fff3c4");
    else if (age < 24) { const r = Math.min(15, (age - 6) * 2.4), fall = Math.max(0, age - 12) * 0.5; for (let a = 0; a < 20; a++) for (const q of [1, 0.66]) { if (age > 17 && (a + age) % 2) continue; p.dot(x + Math.cos(a * Math.PI / 10) * r * q, y + Math.sin(a * Math.PI / 10) * r * q + fall, q === 1 ? c : "#ffffff"); } }
  }
  if (has("lanterns")) for (let r = 0; r < 2; r++) for (let i = 0; i < 9; i++) {
    const x = i * 22 + (r ? 10 : 0), sag = Math.sin(((x % 88) / 88) * Math.PI) * 7, y = 4 + r * 11 + sag + (wrap(t + i * 3, 16) > 7 ? 1 : 0), c = (i + r) % 2 ? "#fff1d6" : "#f0503f";
    for (let q = 0; q < 22; q++) p.dot(x - 11 + q, 3 + r * 11 + Math.sin((wrap(x - 11 + q, 88) / 88) * Math.PI) * 7, "#3b2c3a");
    if (dark) glow(x, y + 4, 9, "#ffb03a");
    p.ball(x, y + 4, 3.4, 4, c === "#f0503f" ? ["#ff9a72", "#f0503f", "#c9362f", "#9a2430"] : ["#ffffff", "#fff1d6", "#f3d5a0", "#d9ab6a"]);
    p.box(x - 2, y, 4, 1, "#3b2c3a");
    p.box(x - 2, y + 8, 4, 1, "#3b2c3a");
  }
  if (has("koi")) { p.box(30, 14, 2, 78, "#c9b8a8"); p.ball(31, 12, 2.6, 2.6, ["#ffe38a", "#ffd166", "#d9a03c", "#a8762c"]); [["#2c2b40", 20], ["#e2494f", 34], ["#4fa7d9", 47]].forEach(([c, y], n) => { for (let i = 0; i < 42 - n * 7; i++) { const yy = y + Math.round(Math.sin(i * 0.22 - t * 0.7 + n) * 2.2), h = i > 36 - n * 7 ? 9 : 8; p.box(33 + i, yy, 1, h, i < 3 ? "#ffffff" : i % 6 < 2 ? "#ffffff" : c); if (i === 6) p.box(33 + i, yy + 2, 2, 2, "#1d1a2b"); } }); }
  if (has("bamboo")) for (let i = 0; i < 14; i++) { const left = i < 7, n = i % 7, x = (left ? 24 : 134) + n * 5 - (left ? 0 : 2), y = 28 + noise(i, 41) * 34, sw = Math.round(Math.sin(t * 0.35 + i) * 1.2); p.dot(x + 1, y - 1, "#f7f5fb"); p.box(x + sw, y, 3, 9, ["#ff86ad", "#ffd45e", "#7fd3ee", "#b78bff", "#fbf4ea", "#8fe08a"][i % 6]); p.box(x + 1 + sw, y + 2, 1, 5, "#4a3a66"); }
  if (has("tree")) { for (let i = 0; i < 26; i++) { const q = noise(i, 51), y = 28 + q * 50, w = 4 + q * 17, x = 150 + (noise(i, 52) - 0.5) * 2 * w, on = wrap(t + i * 2, 10) > 3, c = LIGHTS[i % 6]; if (on && dark) glow(x, y, 4, c); p.box(x, y, 2, 2, on ? c : hexMix(c, "#14323a", 0.55)); } p.map(146, 14, ["....y....", "...yyy...", "yyyyyyyyy", "..yyyyy..", ".yyy.yyy."], { y: t % 8 > 3 ? "#ffe38a" : "#ffd166" }); if (dark) glow(150, 17, 9, "#ffd166"); }
  if (has("lights")) for (let i = 0; i < 22; i++) { const x = i * 8 + 4, y = 5 + Math.sin(((x % 44) / 44) * Math.PI) * 5, on = wrap(t + i * 3, 9) > 3, c = LIGHTS[i % 6]; p.box(x - 4, y - 1, 8, 1, "#3b5a48"); if (on && dark) glow(x, y + 1, 5, c); p.box(x, y, 2, 3, on ? c : hexMix(c, "#1d1a2b", 0.5)); }
  if (has("hearts")) for (let i = 0; i < 11; i++) { const y = 88 - wrap(t * 1.1 + noise(i, 61) * 90, 92), x = noise(i, 62) * 168 + Math.sin(t * 0.2 + i) * 3; p.map(x, y, i % 3 ? [".p.p.", "ppppp", ".ppp.", "..p.."] : ["p.p", "ppp", ".p."], { p: i % 2 ? "#ff6f9a" : "#ffb3c8" }); }
  if (has("screen")) {
    const q = Math.floor((t % 120) / 8), k = t % 8, X = 48, Y = 36;
    if (q < 6) {
      p.box(28, 20, 120, 50, "#e9dfc8");
      p.box(28, Y, 120, 1, "#b9ac90");
      p.box(X, 20, 1, 50, "#b9ac90");
      for (let a = 0; a < 40; a++) p.dot(X + Math.cos(a * Math.PI / 20) * 14, Y + Math.sin(a * Math.PI / 20) * 14, "#5b4a3f");
      for (let a = 0; a < k * 5; a++) p.line(X, Y, X + Math.sin(a * Math.PI / 20) * 13, Y - Math.cos(a * Math.PI / 20) * 13, "#cdbf9f");
      p.map(X - 2, Y - 5, [["kkkkk", "....k", "kkkkk", "....k", "kkkkk"], ["kkkkk", "....k", "kkkkk", "k....", "kkkkk"], ["..k..", ".kk..", "..k..", "..k..", "kkkkk"]][q % 3].flatMap(r => [r, r]), { k: "#3b2c3a" });
    } else {
      p.box(28, 20, 120, 50, "#0b0e1c");
      for (let i = 0; i < 30; i++) p.dot(28 + noise(i, 91) * 119, 20 + noise(i, 92) * 49, wrap(t + i, 9) > 6 ? "#6a78c8" : "#27305c");
      drawMic(p, X, Y, 15, t, true);
    }
  }
  if (has("cake")) { for (let i = 0; i < 4; i++) { p.box(82 + i * 4, 71, 2, 5, ["#7fd3ee", "#ffd45e", "#ff86ad", "#8fe08a"][i]); p.box(82 + i * 4 + (wrap(t + i, 4) > 1 ? 0 : 1), 68, 1, 3, "#ffb03a"); if (dark) glow(83 + i * 4, 69, 5, "#ffb03a"); } for (let i = 0; i < 6; i++) { const x = [10, 22, 34, 142, 154, 166][i], y = 28 + noise(i, 71) * 20 + Math.sin(t * 0.25 + i) * 2, c = LIGHTS[i]; p.line(x, y + 6, x + 1, 88, "#cfd0e4"); p.ball(x, y, 5.4, 6.4, [hexMix(c, "#ffffff", 0.6), c, hexMix(c, "#1d1a2b", 0.2), hexMix(c, "#1d1a2b", 0.42)]); } for (let i = 0; i < 40; i++) p.box(noise(i, 72) * 176, wrap(noise(i, 73) * 96 + t * (0.8 + noise(i, 74)), 96), 1 + (wrap(t + i, 6) > 2 ? 1 : 0), 1, LIGHTS[i % 6]); }
  if (has("pumpkins")) for (const [x, r] of [[30, 6], [42, 4.4], [160, 5.6]]) { p.ball(x, 92 - r * 0.7, r, r * 0.8, TONES.pump); p.box(x - 1, 90 - r * 1.5, 2, 2, "#5b7a3a"); const c = wrap(t + x, 14) > 11 ? "#ffb03a" : "#fff08a"; p.box(x - 3, 91 - r, 2, 1, c); p.box(x + 1, 91 - r, 2, 1, c); p.box(x - 2, 93 - r, 4, 1, c); glow(x, 92 - r, r + 4, "#ff9a3c"); }
  if (k === "halloween") for (let i = 0; i < 4; i++) { const x = wrap(t * (1.4 + i * 0.3) + i * 47, 200) - 12, y = 14 + i * 9 + Math.sin(t * 0.4 + i) * 3; p.map(x, y, wrap(t + i, 4) > 1 ? ["k.....k", "kkk.kkk", ".kkkkk.", "...k..."] : ["...k...", ".kkkkk.", "kkk.kkk", "k.....k"], { k: "#1d1528" }); }
}

function drawFall(g, sc, t) {
  const p = pixelPen(g), wrap = (v, m) => ((v % m) + m) % m, k = sc.kind;
  const kinds = { winter: [70, ["#ffffff", "#dfeafb"]], spring: [34, ["#ffd3e2", "#ff9fc0", "#ffffff"]], autumn: [22, ["#ff8a2e", "#e24b32", "#ffd166"]] }[k];
  if (!kinds) return;
  for (let i = 0; i < kinds[0]; i++) { const v = 0.5 + noise(i, 81) * 0.9, x = wrap(noise(i, 82) * 190 + t * (k === "winter" ? 0.2 : 0.6) + Math.sin(t * 0.12 + i) * 4, 184) - 4, y = wrap(noise(i, 83) * 104 + t * v, 104) - 3; p.box(x, y, k === "winter" ? (i % 4 ? 1 : 2) : wrap(t + i, 8) > 3 ? 2 : 1, k === "winter" ? (i % 4 ? 1 : 2) : wrap(t + i, 8) > 3 ? 1 : 2, kinds[1][i % kinds[1].length]); }
}

const TOYS = {
  lantern: [{ k: "#3b2c3a", r: "#f0503f", R: "#c9362f", o: "#ff9a72" }, "...kkk...", "..krrrk..", ".orrrrrR.", "orrrrrrrR", "rrrrrrrrR", "orrrrrrrR", ".orrrrrR.", "..krrrk..", "...kkk...", "....r....", "....r...."],
  gift: [{ g: "#3fae74", G: "#2c7f54", y: "#ffd166", w: "#fff1c2" }, ".yy...yy.", "ywwy.ywwy", ".yyyyyyy.", "ggggygggG", "ggggygggG", "yyyyyyyyy", "ggggygggG", "ggggygggG", "ggggygggG", "GGGGyGGGG"],
  star: [{ y: "#ffd84f", Y: "#fff3b0", o: "#e09a2c" }, "....y....", "....y....", "...yYy...", "yyyyYyyyy", ".yYYYYyo.", "..yYYyo..", "..yyyyo..", ".yyo.oyo.", ".yo...oo."],
  bauble: [{ k: "#d9a94b", r: "#e2494f", R: "#a92b3a", w: "#ffffff" }, "....k....", "...kkk...", "..rrrrr..", ".rwwrrrR.", ".rwrrrrR.", "wwwwwwwww", ".rrrrrrR.", ".rrrrrRR.", "..RRRRR.."],
  mochi: [{ o: "#ff9a3c", g: "#5fa55a", w: "#fffaf2", W: "#e0d5c8", r: "#d8412f" }, "....g....", "...ooo...", "...ooo...", "..wwwww..", ".wwwwwwW.", ".wwwwwwW.", "wwwwwwwwW", "wwwwwwwwW", "rrrrrrrrr", ".r.....r."],
  oni: [{ r: "#e2494f", R: "#a92b3a", y: "#ffd166", w: "#ffffff", k: "#2b2136" }, ".y.....y.", ".yy...yy.", ".rrrrrrr.", "rrrrrrrrR", "rwwrrrwwR", "rwkrrrwkR", "rrrrrrrrR", "rrkkkkkrR", ".rwkkkwR.", "..RRRRR.."],
  bean: [{ b: "#e8c88a", B: "#b98f4e", w: "#fff1cf" }, ".bb......", "bwbB..bb.", "bbbB.bwbB", ".BB..bbbB", "..bb..BB.", ".bwbB....", ".bbbB....", "..BB....."],
  heart: [{ p: "#ff5d86", P: "#c93763", w: "#ffc7d6" }, ".pp...pp.", "pwwp.pppP", "pwpppppPP", "ppppppppP", "ppppppppP", ".pppppPP.", "..pppPP..", "...pPP...", "....P...."],
  choco: [{ b: "#7b4630", B: "#5a2f20", w: "#a5684a", p: "#ff86ad" }, "bbbbbbbbB", "bwbbwbbwB", "bbbbbbbbB", "BBBBBBBBB", "ppppppppp", "ppppppppp", "ppppppppp", "ppppppppp"],
  blossom: [{ p: "#ffb3cb", P: "#f884ab", w: "#fff0f5", y: "#ffd45e" }, "...pp....", "..pwwp...", "ppPwwPpp.", "pwwPyPwwp", "pwPyyyPwp", ".pPPyPPp.", ".pwwPwwp.", ".pwp.pwp.", "..p...p.."],
  koi: [{ r: "#e2494f", w: "#ffffff", k: "#2b2136", R: "#a92b3a" }, "...rrrr.....", ".rrwrwrrr..r", "rkwrrwrwrrrR", "rrwrrwrwrrrR", ".rrwrwrrR..R", "...RRRR....."],
  carp: [{ r: "#4fa7d9", w: "#ffffff", k: "#2b2136", R: "#2f79a8" }, "...rrrr.....", ".rrwrwrrr..r", "rkwrrwrwrrrR", "rrwrrwrwrrrR", ".rrwrwrrR..R", "...RRRR....."],
  wish: [{ k: "#f7f5fb", p: "#7fd3ee", P: "#4fa1c4", i: "#2b4a66" }, "...k...", ".ppppP.", ".piipP.", ".pppPP.", ".piipP.", ".pppPP.", ".piipP.", ".ppppP.", ".PPPPP."],
  note: [{ k: "#f7f5fb", p: "#ff9fc0", P: "#d96a92", i: "#6b2f4a" }, "...k...", ".ppppP.", ".piipP.", ".pppPP.", ".piipP.", ".pppPP.", ".piipP.", ".ppppP.", ".PPPPP."],
  fish: [{ o: "#ff7a3c", O: "#d6501f", w: "#ffd9b8", k: "#2b2136", b: "#8fd8f2", B: "#5aa9cc" }, "..bbbbb..", ".b.....b.", "b.oo.o..b", "bokooo..B", "b.oo.o..B", "bBBBBBBBB", ".BBBBBBB.", "..BBBBB.."],
  dango: [{ p: "#ffb3cb", w: "#fff8ee", g: "#9ccf7a", s: "#b98f4e", d: "#d9c6b2" }, "...ppp...", "..ppppd..", "...ppd...", "...www...", "..wwwwd..", "...wwd...", "...ggg...", "..ggggd..", "...ggd...", "....s....", "....s...."],
  moon: [{ m: "#fff3c4", M: "#e6c877", w: "#ffffff" }, "..mmmmm..", ".mwwmmmM.", "mwwmmmmmM", "mwmmmMmmM", "mmmmmmmMM", "mmmMmmmMM", "mmmmmmMMM", ".mmmmMMM.", "..MMMMM.."],
  mic: [{ l: "#c39bea", a: "#dfe5f2", d: "#7cc3e0", e: "#8e96b4", v: "#b45cf0", c: "#58d5ee" }, "...eae...", "..leaed..", "..l.a.d..", "v.leaed.c", "v.l.a.d.c", ".vleaedc.", "..vvacc..", "....a....", "..aaaaa.."],
  clap: [{ k: "#2b2d3a", w: "#ffffff", g: "#4a4e63" }, "kwwkkwwkk", "wwkkwwkkw", "kkkkkkkkk", "kwkkwwkkw", "kkkkkkkkk", "kggggggkk", "kkkkkkkkk", "kgggkkkkk", "kkkkkkkkk"],
  pumpkin: [{ g: "#5b7a3a", o: "#f78b2d", O: "#c4561d", h: "#ffc062", y: "#fff08a" }, "....g....", "...gg....", ".hoooooO.", "hooooooOO", "hyyoooyyO", "hoyoooyoO", "hooooooOO", "oyoyoyoyO", ".oyyyyyO.", "..OOOOO.."],
  bat: [{ k: "#3b2f57", y: "#ffd166" }, "k.........k", "kk..k.k..kk", "kkkkkkkkkkk", "kkkkykykkkk", ".kkkkkkkkk.", "..k.kkk.k..", ".....k....."],
  maple: [{ r: "#e2492f", R: "#a92b25", o: "#ff8a4a", s: "#7a3b25" }, "....r....", "..r.r.r..", "..rrorr..", "r.rrorr.r", "rrrrorrRR", ".rroorRR.", "..rroRR..", ".rrRsRRR.", "....s....", "....s...."],
};
const TOY_BOX = { ny: ["lantern", "mochi"], setsubun: ["oni", "bean"], valentine: ["heart", "choco"], hina: ["blossom", "lantern"], hanami: ["blossom", "dango"], kodomo: ["koi", "carp"], tanabata: ["wish", "star", "note"], natsu: ["lantern", "fish"], tsukimi: ["moon", "dango"], anime: ["mic", "clap", "star"], halloween: ["pumpkin", "bat"], momiji: ["maple", "dango"], xmas: ["gift", "bauble", "star"] };
const toyArt = new Map();
function toyOf(name) {
  if (toyArt.has(name)) return toyArt.get(name);
  const [colors, ...rows] = TOYS[name], c = document.createElement("canvas");
  c.width = Math.max(...rows.map(r => r.length)) + 2;
  c.height = rows.length + 2;
  const p = pixelPen(c.getContext("2d", { willReadFrequently: true }));
  p.map(1, 1, rows, colors);
  p.edge("#1b1626");
  toyArt.set(name, c);
  return c;
}

const HERO_KEY = "project-season-hero";
export const HERO_KINDS = { fest: "Перед праздником", always: "Всегда", off: "Никогда" };
const HERO_PEEK = { winter: 27, spring: 25, summer: 23, autumn: 26, halloween: 21, yui: 62 };
const HERO_BITS = { winter: ["#ffffff", "#d5e5fb", "#a9c4ec"], spring: ["#ffd3e2", "#ff9fc0", "#ffffff"], summer: ["#9fe6ff", "#ffffff", "#5cc4f0"], autumn: ["#ff8a2e", "#ffd166", "#c4532b"], halloween: ["#b78bff", "#ff9a3c", "#fff08a"], yui: ["#a9cdf6", "#ffffff", "#ff9fc0"] };
const HERO_NAME = { winter: "Снеговик", spring: "Заяц", summer: "Краб", autumn: "Ёжик", halloween: "Пугало", yui: "Юи" };
const FEST_KEY = "project-fest-theme", SKIP_KEY = "project-fest-skip";
const WISH = { ny: "С Новым годом!", setsubun: "Счастье в дом!", valentine: "Шоколадку?", hina: "С Хинамацури!", hanami: "Пойдём смотреть сакуру?", kodomo: "С праздником детей!", tanabata: "Загадайте желание", natsu: "Мацури начался!", tsukimi: "Какая сегодня луна", anime: "С Днём аниме!", halloween: "Сладость или гадость?", momiji: "Клёны покраснели!", xmas: "С Рождеством!" };
const EVE_DAYS = 3;
const HERO_SIZE = { hero: [60, 64, 3, 44], yui: [104, 98, 2, 92], mini: [26, 42, 4, 36] };
const PARTS = { now: "Как сейчас", dawn: "Утро", day: "День", dusk: "Вечер", night: "Ночь" };
const PART_HOUR = { dawn: 6, day: 13, dusk: 19, night: 23 };
const MOONS = { 2025: 1006, 2026: 925, 2027: 915, 2028: 1003, 2029: 922, 2030: 912, 2031: 1001, 2032: 919 };
const SCARE_REST = 4 * 60000;
const SAYS = {
  ny: "С Новым годом! У ворот стоят кадомацу из бамбука и сосны, чтобы удача не прошла мимо. Желания уже загадали?",
  setsubun: "Сэцубун. Бросаем жареные бобы, кричим «черти вон, счастье в дом» и съедаем по бобу за каждый свой год.",
  valentine: "В этот день в Японии шоколад дарят девушки. Парни отвечают через месяц, в Белый день.",
  hina: "Хинамацури, праздник девочек. На красных ступенях сидят куклы императорского двора.",
  hanami: "Ханами. Сакура цветёт около недели, поэтому все бросают дела, стелют плед и смотрят вверх.",
  kodomo: "Праздник детей. Карпы на шесте плывут против ветра: большой чёрный, красный и маленький синий.",
  tanabata: "Танабата. Напишите желание на полоске бумаги и повесьте на бамбук: этой ночью Орихимэ встречается с Хикобоси.",
  natsu: "Летний мацури! Такояки, золотые рыбки, бон-одори до темноты, а в конце салют.",
  tsukimi: "Цукими. Смотрим на полную луну и едим данго. Говорят, там кролик толчёт моти.",
  anime: "День аниме. 22 октября 1958 года в Японии вышла «Легенда о белой змее», первый цветной полнометражный аниме-фильм.",
  halloween: "Хэллоуин. Пугало рядом вроде доброе, но дразнить его я бы не стала.",
  momiji: "Момидзи. Клёны покраснели, и все едут за город смотреть на листья.",
  xmas: "Рождество. В Японии его отмечают клубничным тортом и жареной курицей, и я только за.",
  winter: "Снега намело, снеговик уже стоит. Чай, плед и озвучка.",
  spring: "Потеплело. Заяц нашёл цветок и никому его не отдаёт.",
  summer: "Лето, море, краб. Дедлайн подождёт, но недолго.",
  autumn: "Ёжик несёт яблоко, за окном листья. Самое время для нового сезона онгоингов.",
};
let hero = null, heroTimer = 0, feasters = [], feastDay = "", eve = null;

export function heroPref() {
  let v = "fest";
  try { v = localStorage.getItem(HERO_KEY) || "fest"; } catch (_) { }
  return HERO_KINDS[v] ? v : "fest";
}
export function applyHero(v) {
  try { localStorage.setItem(HERO_KEY, HERO_KINDS[v] ? v : "fest"); } catch (_) { }
  dressHero();
}

const moonGap = d => { const m = MOONS[d.getFullYear()]; return m ? Math.round(Math.abs(new Date(d.getFullYear(), Math.floor(m / 100) - 1, m % 100) - new Date(d.getFullYear(), d.getMonth(), d.getDate())) / 864e5) : 99; };
const inSpan = (md, a, b) => (a <= b ? md >= a && md <= b : md >= a || md <= b);
const festAt = (d = new Date()) => FESTS.find(f => (f.id === "tsukimi" ? moonGap(d) === 0 : inSpan((d.getMonth() + 1) * 100 + d.getDate(), ...f.on)));
function festSoon(days = EVE_DAYS) {
  const d = new Date();
  for (let left = 0; left <= days; left++) {
    const f = festAt(d);
    if (f) return { f, left };
    d.setDate(d.getDate() + 1);
  }
  return null;
}

export function festThemeOn() {
  try { return localStorage.getItem(FEST_KEY) !== "0"; } catch (_) { return true; }
}
export function applyFestTheme(on) {
  try { localStorage.setItem(FEST_KEY, on ? "1" : "0"); localStorage.removeItem(SKIP_KEY); } catch (_) { }
  celebrate();
  dressHero();
}
export function festNote() {
  const q = festSoon(366);
  return !q ? "" : q.left ? `Ближайший: ${q.f.name}, ${dayWord(q.left)}.` : `Сегодня ${q.f.name}.`;
}
const dayWord = n => (n === 1 ? "завтра" : `через ${n} ${n % 10 === 1 && n % 100 !== 11 ? "день" : n % 10 > 1 && n % 10 < 5 && (n % 100 < 12 || n % 100 > 14) ? "дня" : "дней"}`);

function celebrate() {
  eve = seasonPref() === "auto" ? festSoon() : null;
  party = eve && !eve.left && festThemeOn() ? eve.f : null;
  let skip = "";
  try { skip = localStorage.getItem(SKIP_KEY) || ""; } catch (_) { }
  showAccent(party && skip !== `${party.id}-${new Date().getFullYear()}` ? party.accent : "");
  if (party) saluteSoon();
}
export function keepMyAccent() {
  if (!party) return;
  try { localStorage.setItem(SKIP_KEY, `${party.id}-${new Date().getFullYear()}`); } catch (_) { }
  showAccent("");
}

let dayNow = new Date().toDateString();
setInterval(newDay, 60000);
function newDay() {
  const day = new Date().toDateString();
  if (day === dayNow) return;
  dayNow = day;
  feasters = [];
  feastDay = "";
  applySeason(seasonPref());
}

function sceneNow() {
  if (feasters.length) return { id: "bday", name: "День рождения", kind: kind || byDate(), wear: "stage", dance: "hop", guests: [["senpai", 12], ["ram", 32]], props: ["cake"] };
  const own = seasonPref(), soon = own === "auto" || own === "off" ? festSoon() : null;
  return soon ? soon.f : SEASON_SCENE[kind || byDate()];
}

async function loadFeasters() {
  if (feastDay === dayNow) return;
  try {
    const d = new Date(), list = (await apiGet("/birthdays")).birthdays || [];
    feasters = list.filter(b => b.month === d.getMonth() + 1 && b.day === d.getDate()).map(b => String(b.name).replace(/\s*\(.*$/, ""));
    feastDay = dayNow;
  } catch (_) { feasters = []; }
}

const still = () => root.dataset.motion === "off" || window.matchMedia("(prefers-reduced-motion: reduce)").matches;
const pixelBoard = (w, h) => {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  return c.getContext("2d", { willReadFrequently: true });
};

function dressHero() {
  const pref = heroPref(), who = pref === "off" ? "off" : eve ? eve.f.star : pref === "always" ? "hero" : "off", live = !!kind && who !== "off" && !still();
  clearTimeout(heroTimer);
  heroTimer = 0;
  if (!live) { if (hero) hero.box.hidden = true; return; }
  if (!hero) {
    const box = document.createElement("div"), view = document.createElement("canvas"), body = document.createElement("i"), say = document.createElement("span");
    box.className = "px-hero duck";
    box.setAttribute("aria-hidden", "true");
    box.append(view, body, say);
    document.body.append(box);
    hero = { box, body, say, view: view.getContext("2d"), own: pixelBoard(PX_W, PX_H), girl: pixelBoard(GIRL_W, GIRL_H), mini: pixelBoard(MINI_W, MINI_H), bits: [], t: 0, up: 0, glad: 0, wave: 0, hop: 0, blinkAt: 20, greetAt: 60, look: 0, x: 0, movedAt: Date.now(), scaredAt: 0 };
    body.addEventListener("pointerenter", () => { hero.box.classList.add("up"); hero.up = 8; hero.wave = 12; heroWake(); });
    body.addEventListener("click", () => { hero.up = 20; hero.glad = 14; hero.hop = 6; heroWake(); openPixelScene(); });
    window.addEventListener("pointermove", e => {
      hero.x = e.clientX;
      const now = Date.now(), away = now - hero.movedAt;
      hero.movedAt = now;
      if (kind === "halloween" && away > SCARE_REST) setTimeout(scareOnce, 2600);
    }, { passive: true });
    window.addEventListener("focus", () => { newDay(); heroWake(); });
    document.addEventListener("visibilitychange", heroWake);
  }
  const [w, h, px, tall] = HERO_SIZE[GUESTS[who] ? "mini" : who], peek = GUESTS[who] ? 21 : HERO_PEEK[who === "yui" ? "yui" : kind];
  hero.who = who;
  hero.w = w;
  hero.h = h;
  hero.sc = sceneNow();
  hero.view.canvas.width = w;
  hero.view.canvas.height = h;
  hero.peek = peek;
  hero.box.hidden = false;
  hero.body.title = GUESTS[who] ? "Открыть сценку" : `${HERO_NAME[who === "yui" ? "yui" : kind]}: открыть сценку`;
  hero.px = px;
  for (const [k, v] of [["--w", w], ["--h", h], ["--px", px], ["--peek", peek + h - tall], ["--strip", Math.floor(HERO_STRIP / px) + h - tall]]) hero.box.style.setProperty(k, v);
  heroWake();
}

function heroWake() {
  if (!heroTimer && hero && !hero.box.hidden && !document.hidden && document.hasFocus()) heroTimer = setTimeout(heroTick, 100);
}

const HERO_STRIP = 38;
function heroBusy(high) {
  const r = hero.box.getBoundingClientRect(), floor = window.innerHeight - 6, top = floor - high + 8;
  for (const k of [0.3, 0.5, 0.7]) for (const y of [top, (top + floor) / 2, floor]) {
    const el = document.elementsFromPoint(r.left + r.width * k, y).find(q => !hero.box.contains(q));
    if (!el || el === document.body || el === root) continue;
    if (el.closest("button, a, input, textarea, select, video, img, [role=button], [contenteditable=true], .overlay, #toast-root") || window.getComputedStyle(el).cursor === "pointer") return true;
    if ([...el.childNodes].some(n => n.nodeType === 3 && n.data.trim())) return true;
  }
  return false;
}

const spray = (x, y, tones, n = 16) => Array.from({ length: n }, () => ({ x: x + rand(-8, 8), y: y + rand(-6, 6), vx: rand(-2.6, 2.6), vy: rand(-4.4, -1.4), c: pick(tones), s: Math.random() < 0.4 ? 2 : 1, life: rand(8, 16) }));
const flyBits = (g, list, step = 1) => list.filter(b => {
  b.x += b.vx * step;
  b.y += b.vy * step;
  b.vy += 0.55 * step;
  g.fillStyle = b.c;
  g.fillRect(Math.round(b.x), Math.round(b.y), b.s, b.s);
  b.life -= step;
  return b.life > 0;
});

function heroTick() {
  heroTimer = 0;
  if (!hero || hero.box.hidden || document.hidden || !document.hasFocus()) return;
  const h = hero, app = document.getElementById("app-screen");
  h.t++;
  if (h.t % 5 === 1) h.box.classList.toggle("duck", !app || app.hidden || !!document.getElementById("app-splash") || !!document.querySelector(".idle-scene, .overlay") || heroBusy(HERO_STRIP));
  const shown = !h.box.classList.contains("duck"), over = h.body.matches(":hover");
  if (shown && h.t % 5 === 1 && !over) h.box.classList.toggle("low", heroBusy(hero.peek * hero.px));
  if (shown && h.t >= h.greetAt) { h.up = 44; h.wave = 34; h.greetAt = h.t + Math.round(rand(1200, 2600)); }
  if (h.t >= h.blinkAt + 2) h.blinkAt = h.t + Math.round(rand(22, 55));
  for (const k of ["up", "glad", "wave", "hop"]) if (h[k] > 0) h[k]--;
  if (shown && eve?.left && h.t % 60 === 40 && !h.box.classList.contains("low")) remind();
  h.box.classList.toggle("up", over || (h.up > 0 && !h.box.classList.contains("low")));
  if (shown) {
    const mid = window.innerWidth - 170, blink = h.t >= h.blinkAt, jump = [0, 2, 5, 7, 5, 2, 0][h.hop] || 0;
    h.look = Math.abs(h.x - mid) < 70 ? 0 : h.x < mid ? -1 : 1;
    h.view.clearRect(0, 0, h.w, h.h);
    if (h.who === "yui") {
      drawGirl(h.girl, h.sc.wear, danceAt(h.glad ? "cheer" : h.wave ? h.sc.dance : "idle", h.t), blink, h.t);
      h.view.drawImage(h.girl.canvas, 0, h.h - GIRL_H - jump);
    } else if (GUESTS[h.who]) {
      drawMini(h.mini, h.who, h.t);
      h.view.drawImage(h.mini.canvas, 0, h.h - MINI_H - jump + (h.wave && h.t % 6 > 2 ? -2 : 0));
    } else {
      drawHero(h.own, kind, { t: h.t, bob: h.t % 12 > 5 ? 1 : 0, blink, wave: h.wave ? 1 + (h.wave >> 1) % 3 : 0, look: h.look, mood: h.glad ? "glad" : "", gone: false });
      h.view.drawImage(h.own.canvas, (h.w - PX_W) / 2, h.h - PX_H - jump);
    }
    h.bits = flyBits(h.view, h.bits);
  }
  heroTimer = setTimeout(heroTick, 100);
}

function onceToday(key) {
  try { if (localStorage.getItem(key) === dayNow) return false; localStorage.setItem(key, dayNow); return true; } catch (_) { return false; }
}

function remind() {
  if (!onceToday("project-fest-eve")) return;
  hero.say.textContent = `${eve.f.name} ${dayWord(eve.left)}`;
  hero.up = 90;
  hero.wave = 60;
  hero.box.classList.add("say");
  setTimeout(() => hero.box.classList.remove("say"), 9000);
}

let saluteWait = 0;
function saluteSoon() {
  clearTimeout(saluteWait);
  try { if (localStorage.getItem("project-fest-salute") === dayNow) return; } catch (_) { return; }
  saluteWait = setTimeout(() => {
    const app = document.getElementById("app-screen"), calm = party && kind && app && !app.hidden && !document.hidden && document.hasFocus() && !document.getElementById("app-splash") && !document.querySelector(".overlay, .idle-scene");
    if (!calm) { if (party) saluteSoon(); return; }
    if (onceToday("project-fest-salute")) salute();
  }, 4000);
}

function salute() {
  const f = party, box = document.createElement("button"), pic = GUESTS[f.star] ? pixelBoard(MINI_W, MINI_H) : pixelBoard(GIRL_W, GIRL_H), text = document.createElement("span");
  box.type = "button";
  box.className = "px-wish";
  text.innerHTML = `<b>${WISH[f.id]}</b><i>Сегодня ${f.name}. Открыть сценку</i>`;
  box.append(pic.canvas, text);
  document.body.append(box);
  const drawPic = t => { if (GUESTS[f.star]) drawMini(pic, f.star, t); else drawGirl(pic, f.wear, danceAt(f.dance, t), t % 40 > 37, t); };
  const sky = still() ? null : document.createElement("canvas"), g = sky?.getContext("2d"), px = 4, toys = TOY_BOX[f.id].map(toyOf), tones = ["#ff5b6e", "#ffd45e", "#7fe0ff", "#b78bff", "#8df08a", "#ffffff"];
  let flakes = [], t = 0, timer = 0;
  if (sky) {
    sky.className = "px-sky";
    sky.width = Math.ceil(window.innerWidth / px);
    sky.height = Math.ceil(window.innerHeight / px);
    document.body.append(sky);
    flakes = Array.from({ length: 150 }, (_, i) => ({ x: rand(0, sky.width), y: rand(-sky.height * 0.9, -4), v: rand(1.6, 3.4), ph: rand(0, 6), c: pick(tones), toy: i % 9 === 0 ? pick(toys) : null }));
  }
  const close = () => { clearInterval(timer); sky?.remove(); box.classList.add("out"); setTimeout(() => box.remove(), 300); };
  drawPic(0);
  timer = setInterval(() => {
    t++;
    if (!sky) { if (t > 110) close(); return; }
    drawPic(t);
    g.clearRect(0, 0, sky.width, sky.height);
    for (const q of flakes) {
      q.y += q.v;
      const x = q.x + Math.sin(q.ph + t * 0.16) * 5;
      if (q.toy) g.drawImage(q.toy, Math.round(x), Math.round(q.y));
      else { g.fillStyle = q.c; g.fillRect(Math.round(x), Math.round(q.y), (t + q.ph) % 6 > 3 ? 2 : 1, (t + q.ph) % 6 > 3 ? 1 : 2); }
    }
    if (t > 110) close();
  }, 80);
  box.addEventListener("click", () => { close(); openPixelScene(); });
}

function scareOnce() {
  const day = new Date().toDateString();
  try { if (localStorage.getItem("project-scare-day") === day) return; } catch (_) { return; }
  if (!hero || hero.box.hidden || document.querySelector(".overlay, .idle-scene") || /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || "") || [...document.querySelectorAll("video, audio")].some(v => !v.paused)) return;
  try { localStorage.setItem("project-scare-day", day); } catch (_) { }
  scare();
}

let scaredAt = 0;
function scare() {
  if (still() || document.querySelector(".px-scare") || Date.now() - scaredAt < 6000) return;
  scaredAt = Date.now();
  const box = document.createElement("div"), g = pixelBoard(112, 88), cv = g.canvas;
  box.className = "px-scare";
  box.setAttribute("aria-hidden", "true");
  box.append(cv);
  document.body.append(box);
  playSfx("scare");
  let i = 0;
  const step = () => {
    if (i > 20) { box.remove(); return; }
    const near = Math.min(1, i / 4);
    drawScare(g, i < 5 ? i / 5 : 1 - (i % 4 > 1 ? 0.18 : 0));
    cv.style.transform = `translate(${i > 3 ? (i % 2 ? 1.2 : -1.2) : 0}%, ${i > 3 ? (i % 3 - 1) * 1.1 : 0}%) scale(${(0.18 + near * near * 0.95 + i * 0.006).toFixed(3)})`;
    if (i === 16) box.classList.add("out");
    i++;
    setTimeout(step, 48);
  };
  step();
}

const GIRL_X = 46, HERO_X = 126;
export async function openPixelScene() {
  if (document.querySelector(".px-sheet")) return;
  await loadFeasters();
  const opts = (list, on) => list.map(([v, name]) => `<option value="${v}"${v === on ? " selected" : ""}>${name}</option>`).join("");
  const today = sceneNow(), field = (id, name, html) => `<label class="px-field"><span>${name}</span><select class="ta-input" id="${id}">${html}</select></label>`;
  const overlay = openSheet(`
    <button type="button" class="ta-close" data-close aria-label="Закрыть"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg></button>
    <canvas class="px-view" width="${SCENE_W}" height="${SCENE_H}" role="img"></canvas>
    <div class="px-talk"><canvas class="px-face" width="130" height="112" aria-hidden="true"></canvas><b>Юи</b><p></p><small></small></div>
    <div class="px-ctl">
      ${field("px-day", "Праздник", opts([["now", `${today.id === "bday" || today === festAt() ? "Сегодня" : FESTS.includes(today) ? "Скоро" : "Сейчас"}: ${today.name}`], ...FESTS.map(f => [f.id, f.name]), ...["winter", "spring", "summer", "autumn"].map(k => [k, SEASON_SCENE[k].name])], "now"))}
      ${field("px-part", "Время суток", opts(Object.entries(PARTS), "now"))}
      ${field("px-wear", "Наряд", opts([["day", "По празднику"], ...Object.entries(OUTFITS).map(([k, o]) => [k, o.name])], "day"))}
      ${field("px-dance", "Танец", opts([["day", "По празднику"], ...Object.entries(DANCES).filter(([, o]) => o.name).map(([k, o]) => [k, o.name])], "day"))}
    </div>`);
  const sheet = overlay.querySelector(".sheet"), $ = q => sheet.querySelector(q), view = $(".px-view").getContext("2d"), face = $(".px-face").getContext("2d"), says = $(".px-talk p");
  sheet.classList.add("px-sheet");
  const back = pixelBoard(SCENE_W, SCENE_H), girl = pixelBoard(GIRL_W, GIRL_H), own = pixelBoard(PX_W, PX_H), mini = pixelBoard(MINI_W, MINI_H), art = new window.Image();
  const s = { t: 0, sc: today, part: "day", text: "", said: 0, blinkAt: 24, faceBlink: 30, glad: 0, bits: [], hop: 0, hGlad: 0, mad: 0, gone: 0, taps: 0, cheer: 0 };
  let timer = 0;

  const paint = () => {
    const t = Math.floor(s.t), wear = $("#px-wear").value === "day" ? s.sc.wear : $("#px-wear").value, dance = $("#px-dance").value === "day" ? s.sc.dance : $("#px-dance").value, jump = [0, 2, 5, 7, 5, 2, 0][Math.ceil(s.hop)] || 0;
    view.drawImage(back.canvas, 0, 0);
    drawFront(view, s.sc, s.part, t);
    for (const [id, x] of s.sc.guests || []) { drawMini(mini, id, t + x * 3); view.drawImage(mini.canvas, x, 49 - (s.cheer ? Math.round(Math.abs(Math.sin(s.cheer * 0.8 + x)) * 6) : 0)); }
    drawGirl(girl, wear, danceAt(s.glad ? "cheer" : dance, s.t), s.t >= s.blinkAt, s.t);
    view.drawImage(girl.canvas, GIRL_X, 4);
    drawHero(own, s.sc.kind, { t, bob: t % 12 > 5 ? 1 : 0, blink: t % 40 > 37, wave: s.hGlad ? 1 + (s.hGlad >> 1) % 3 : 0, look: -1, mood: s.mad ? "mad" : s.hGlad ? "glad" : "", gone: s.gone > 0 });
    view.drawImage(own.canvas, HERO_X, 51 - jump);
    s.bits = flyBits(view, s.bits, 0.5);
    drawFall(view, s.sc, t);
    if (!art.naturalWidth) return;
    const talk = s.said < s.text.length, lift = t % 16 > 7 ? 1 : 0, mouth = talk ? [2, 1, 0, 1, 2, 0][(t >> 1) % 6] : s.glad ? 2 : 0;
    face.clearRect(0, 0, 130, 112);
    face.drawImage(art, 0, 0, 130, 112, 0, lift, 130, 112);
    if (s.t >= s.faceBlink || s.glad) face.drawImage(art, 130, 0, 50, 26, 34, 54 + lift, 50, 26);
    if (mouth < 2) face.drawImage(art, mouth ? 130 : 146, 30, 13, 11, 46, 79 + lift, 13, 11);
  };
  const tick = () => {
    timer = 0;
    if (!overlay.isConnected) return;
    if (!document.hidden && document.hasFocus()) {
      s.t += 0.5;
      if (s.t >= s.blinkAt + 2) s.blinkAt = s.t + Math.round(rand(20, 50));
      if (s.t >= s.faceBlink + 2) s.faceBlink = s.t + Math.round(rand(24, 60));
      for (const k of ["glad", "hop", "hGlad", "mad", "gone", "cheer"]) if (s[k] > 0) s[k] = Math.max(0, s[k] - 0.5);
      if (s.said < s.text.length) { s.said = Math.min(s.text.length, s.said + 2); says.textContent = s.text.slice(0, s.said); }
      paint();
    }
    timer = setTimeout(tick, 50);
  };
  const stage = () => {
    const day = $("#px-day").value, part = $("#px-part").value, now = new Date(), hour = part === "now" ? now.getHours() + now.getMinutes() / 60 : PART_HOUR[part];
    s.sc = day === "now" ? sceneNow() : FESTS.find(f => f.id === day) || SEASON_SCENE[day];
    s.part = part === "now" ? skyAt(hour, s.sc.kind === "winter" || s.sc.kind === "autumn" || s.sc.kind === "halloween") : part;
    s.text = s.sc.id === "bday" ? `Сегодня день рождения: ${feasters.join(", ")}! Задуваем свечи и бежим поздравлять.` : SAYS[s.sc.id];
    s.said = still() ? s.text.length : 0;
    s.taps = 0;
    says.textContent = s.text.slice(0, s.said);
    $(".px-talk small").textContent = day === "now" ? festNote() : "";
    $(".px-view").setAttribute("aria-label", `Пиксельная сценка: ${s.sc.name}`);
    drawBack(back, s.sc, s.part, hour);
    paint();
  };
  const spot = e => {
    const r = view.canvas.getBoundingClientRect(), x = (e.clientX - r.left) * SCENE_W / r.width, y = (e.clientY - r.top) * SCENE_H / r.height;
    return y < 18 || y > 97 ? "" : x > HERO_X + 2 && x < HERO_X + PX_W && y > 50 ? "hero" : x > GIRL_X + 32 && x < GIRL_X + 74 ? "girl" : (s.sc.guests || []).some(q => x > q[1] + 4 && x < q[1] + 22) && y > 50 && y < 86 ? "guest" : "";
  };
  view.canvas.addEventListener("pointermove", e => { view.canvas.style.cursor = spot(e) ? "pointer" : ""; });
  view.canvas.addEventListener("click", e => {
    const who = spot(e);
    if (!who || still()) return;
    if (who === "girl") { s.glad = 14; s.bits.push(...spray(GIRL_X + 52, 44, HERO_BITS.yui)); return; }
    if (who === "guest") { s.cheer = 16; return; }
    s.taps++;
    s.hop = 6;
    s.bits.push(...spray(HERO_X + 22, 66, HERO_BITS[s.sc.kind]));
    if (s.sc.kind !== "halloween") { s.hGlad = 16; return; }
    s.mad = 14;
    s.gone = 90;
    if (s.taps % 3 === 0) setTimeout(scare, 400);
  });
  sheet.addEventListener("change", stage);
  $("[data-close]").addEventListener("click", () => dismissSheet(overlay));
  overlay.addEventListener("sheet-dismissed", () => clearTimeout(timer));
  art.onload = paint;
  art.src = yuiArt;
  enhanceSelects(sheet, ".px-field select");
  stage();
  if (!still()) tick();
}

if (typeof MutationObserver !== "undefined") new MutationObserver(restart).observe(root, { attributes: true, attributeFilter: ["data-motion"] });

(function init() {
  if (typeof window.requestAnimationFrame !== "function" || typeof window.cancelAnimationFrame !== "function") return;
  try { if (!document.createElement("canvas").getContext("2d")) return; } catch (_) { return; }
  const go = () => applySeason(seasonPref());
  if (document.body) go();
  else document.addEventListener("DOMContentLoaded", go, { once: true });
})();
