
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

const HANG_IN = ["#tabstrip", "#open-cmdk", "#open-watch"];
const PALETTE = {
  winter: ["#ff4d4d", "#ffc83d", "#3ddc6e", "#4a8cff", "#ff5fc8", "#3de0e0"],
  halloween: ["#ff7a1a"],
};
let hangObs = null;

function led(id, x, y, c, col) {
  return `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="4.5" fill="url(#${id}-h${c})"/>`
    + `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="1.3" fill="${col}"/>`;
}

function pumpkin(id, x, y, k = 0.62) {
  return `<g class="sg-pumpkin" transform="translate(${x.toFixed(1)} ${y.toFixed(1)}) scale(${k})">`
    + `<circle cx="0" cy="9" r="12" fill="url(#${id}-pkh)"/>`
    + `<path d="M-.4 3.4 Q.8 1.8 2.2 2.2 L1.4 4.4Z" fill="#4c7a24"/>`
    + `<ellipse cx="-3.6" cy="9.4" rx="3.6" ry="5.4" fill="url(#${id}-pk)" stroke="#a8400a" stroke-width=".5"/>`
    + `<ellipse cx="3.6" cy="9.4" rx="3.6" ry="5.4" fill="url(#${id}-pk)" stroke="#a8400a" stroke-width=".5"/>`
    + `<ellipse cx="0" cy="9.4" rx="3.4" ry="5.8" fill="url(#${id}-pk)" stroke="#a8400a" stroke-width=".5"/>`
    + `<path class="sg-face" d="M-4.2 7.6 L-2.6 5.6 L-1.2 7.6Z M1.2 7.6 L2.6 5.6 L4.2 7.6Z M-.6 9.6 L0 8.4 L.6 9.6Z M-4.4 10.8 L-3.3 12.4 L-2.2 11.4 L-1.1 13 L0 11.6 L1.1 13 L2.2 11.4 L3.3 12.4 L4.4 10.8 Q0 12 -4.4 10.8Z"/></g>`;
}

const FROST_IN = ["#open-cmdk", "#open-watch"];
const frostState = new WeakMap();
let frostTimer = 0;

function seeded(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function paintFrostCanvas(cv, w, h, seed) {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  cv.width = Math.max(1, Math.round(w * dpr));
  cv.height = Math.max(1, Math.round(h * dpr));
  const c = cv.getContext("2d");
  if (!c) return;
  c.scale(dpr, dpr);
  const rnd = seeded(seed);

  const gR = c.createRadialGradient(w + 6, h * 0.48, 2, w - 4, h * 0.5, Math.min(96, w * 0.34));
  gR.addColorStop(0, "rgba(232, 245, 255, .36)");
  gR.addColorStop(0.42, "rgba(195, 224, 248, .15)");
  gR.addColorStop(1, "rgba(180, 218, 255, 0)");
  c.fillStyle = gR;
  c.fillRect(0, 0, w, h);

  const gL = c.createRadialGradient(-4, h + 4, 2, 4, h - 2, Math.min(54, w * 0.22));
  gL.addColorStop(0, "rgba(228, 243, 255, .32)");
  gL.addColorStop(0.5, "rgba(190, 222, 248, .11)");
  gL.addColorStop(1, "rgba(180, 218, 255, 0)");
  c.fillStyle = gL;
  c.fillRect(0, 0, w, h);

  const feather = (ox, oy, ang, len, depth) => {
    if (depth <= 0 || len < 2.2) return;
    const ex = ox + Math.cos(ang) * len;
    const ey = oy + Math.sin(ang) * len;
    c.beginPath();
    c.moveTo(ox, oy);
    c.lineTo(ex, ey);
    c.lineWidth = depth === 3 ? 0.7 : depth === 2 ? 0.45 : 0.3;
    c.strokeStyle = `rgba(232, 246, 255, ${(0.08 + depth * 0.08).toFixed(2)})`;
    c.stroke();
    const branches = depth === 3 ? 4 : 2;
    for (let i = 1; i <= branches; i++) {
      const t = i / (branches + 0.6);
      const bx = ox + (ex - ox) * t;
      const by = oy + (ey - oy) * t;
      const side = (i % 2 === 0 ? 1 : -1) * (0.45 + rnd() * 0.25);
      feather(bx, by, ang + side, len * (0.42 + rnd() * 0.14), depth - 1);
    }
  };

  const rSpan = Math.min(72, w * 0.26);
  for (let i = 0; i < 9; i++) {
    const ox = w - rnd() * 6;
    const oy = rnd() * h;
    const ang = Math.PI + (rnd() - 0.5) * 1.15;
    feather(ox, oy, ang, 10 + rnd() * (rSpan * 0.45), 3);
  }
  for (let i = 0; i < 4; i++) {
    const ox = rnd() * 14;
    const oy = h - rnd() * 4;
    const ang = -Math.PI * 0.35 - rnd() * 0.75;
    feather(ox, oy, ang, 7 + rnd() * 13, 2);
  }

  const grainR = Math.min(260, Math.round(w * 0.7));
  for (let i = 0; i < grainR; i++) {
    const u = Math.pow(rnd(), 2.2);
    const gx = w - u * Math.min(92, w * 0.34);
    const gy = rnd() * h;
    const a = (1 - u) * (0.14 + rnd() * 0.38);
    const sz = 0.55 + rnd() * 1.15;
    c.fillStyle = `rgba(236, 247, 255, ${a.toFixed(2)})`;
    c.fillRect(gx, gy, sz, sz);
  }
  const grainL = Math.min(95, Math.round(w * 0.3));
  for (let i = 0; i < grainL; i++) {
    const u = Math.pow(rnd(), 2.1);
    const gx = u * Math.min(48, w * 0.2);
    const gy = h - Math.pow(rnd(), 1.6) * h * 0.85;
    const a = (1 - u) * (0.12 + rnd() * 0.32);
    const sz = 0.55 + rnd() * 1.05;
    c.fillStyle = `rgba(236, 247, 255, ${a.toFixed(2)})`;
    c.fillRect(gx, gy, sz, sz);
  }
}

function paintCapCanvas(cv, w, seed) {
  const h = 14;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  cv.width = Math.max(1, Math.round(w * dpr));
  cv.height = Math.round(h * dpr);
  const c = cv.getContext("2d");
  if (!c) return;
  c.scale(dpr, dpr);
  const rnd = seeded(seed + 77);
  const baseY = h - 1;
  const pad = 7;
  const pts = [];
  const step = 3;
  for (let x = pad; x <= w - pad; x += step) {
    const edge = Math.min((x - pad) / 14, (w - pad - x) / 14, 1);
    const bump = 3.2
      + Math.sin(x * 0.19 + 0.7) * 1.15
      + Math.sin(x * 0.43 + 2.1) * 0.85
      + Math.sin(x * 0.87 + 0.3) * 0.5
      + (rnd() - 0.5) * 0.9;
    const thick = Math.max(1.2, bump * Math.pow(edge, 0.55));
    pts.push([x, baseY - thick]);
  }
  if (!pts.length) return;
  c.beginPath();
  c.moveTo(pad - 3, baseY);
  c.quadraticCurveTo(pad, pts[0][1], pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i++) {
    const mx = (pts[i - 1][0] + pts[i][0]) / 2;
    const my = (pts[i - 1][1] + pts[i][1]) / 2;
    c.quadraticCurveTo(pts[i - 1][0], pts[i - 1][1], mx, my);
  }
  const last = pts[pts.length - 1];
  c.quadraticCurveTo(w - pad, last[1], w - pad + 3, baseY);
  c.closePath();

  const grad = c.createLinearGradient(0, baseY - 6.5, 0, baseY);
  grad.addColorStop(0, "#ffffff");
  grad.addColorStop(0.55, "#e6f1fc");
  grad.addColorStop(1, "#bdd4ec");
  c.fillStyle = grad;
  c.fill();

  c.lineWidth = 0.7;
  c.strokeStyle = "rgba(255, 255, 255, .85)";
  c.stroke();
}

function applyFrostLevel(el, lv) {
  const v = Math.max(0, Math.min(1, lv));
  el.style.setProperty("--sf-lv", v.toFixed(3));
  el.classList.toggle("sf-melted", v <= 0.02);
}

function spawnCrumbs(x, y) {
  if (root.dataset.motion === "off") return;
  for (let i = 0; i < 7; i++) {
    const dot = document.createElement("span");
    dot.className = "sf-crumb";
    const dx = (Math.random() - 0.5) * 44;
    const dy = 14 + Math.random() * 26;
    const sz = 2.5 + Math.random() * 3.5;
    dot.style.left = `${x}px`;
    dot.style.top = `${y}px`;
    dot.style.width = `${sz}px`;
    dot.style.height = `${sz}px`;
    dot.style.setProperty("--dx", `${dx.toFixed(1)}px`);
    dot.style.setProperty("--dy", `${dy.toFixed(1)}px`);
    document.body.appendChild(dot);
    setTimeout(() => dot.remove(), 520);
  }
}

function meltFrost(el, ev, step = 0.28) {
  const st = frostState.get(el);
  if (!st || st.lv <= 0.02) return;
  st.lv = Math.max(0, st.lv - step);
  st.touched = Date.now();
  applyFrostLevel(el, st.lv);
  if (ev && typeof ev.clientX === "number") spawnCrumbs(ev.clientX, ev.clientY);
}

function ensureFrostLoop() {
  if (frostTimer) return;
  frostTimer = window.setInterval(() => {
    if (kind !== "winter" || !seasonFxOn()) {
      window.clearInterval(frostTimer);
      frostTimer = 0;
      return;
    }
    const now = Date.now();
    for (const sel of FROST_IN) {
      const el = document.querySelector(sel);
      if (!el) continue;
      const st = frostState.get(el);
      if (!st || st.lv >= 1) continue;
      if (now - st.touched < 12000) continue;
      st.lv = Math.min(1, st.lv + 0.025);
      applyFrostLevel(el, st.lv);
    }
  }, 1000);
}

function drawSnowCaps() {
  const on = kind === "winter" && seasonFxOn();
  FROST_IN.forEach((sel, idx) => {
    const el = document.querySelector(sel);
    if (!el) return;
    const oldCap = el.querySelector(":scope > .sf-cap");
    const oldIce = el.querySelector(":scope > .sf-ice");
    if (!on) {
      if (oldCap) oldCap.remove();
      if (oldIce) oldIce.remove();
      el.classList.remove("sf-frosted", "sf-melted");
      el.style.removeProperty("--sf-lv");
      return;
    }
    const w = el.clientWidth, h = el.clientHeight;
    if (w < 64 || h < 20) {
      if (oldCap) oldCap.remove();
      if (oldIce) oldIce.remove();
      return;
    }
    el.classList.add("sf-frosted");
    let st = frostState.get(el);
    if (!st) {
      st = { lv: 1, touched: 0, bound: false };
      frostState.set(el, st);
    }
    if (!st.bound) {
      st.bound = true;
      el.addEventListener("click", ev => {
        if (kind === "winter" && seasonFxOn()) meltFrost(el, ev, 0.25);
      });
    }
    let cap = oldCap;
    if (!cap) {
      cap = document.createElement("span");
      cap.className = "sf-cap";
      cap.title = "Смахнуть снег";
      cap.addEventListener("click", ev => {
        ev.preventDefault();
        ev.stopPropagation();
        meltFrost(el, ev, 0.34);
      });
      const capCv = document.createElement("canvas");
      capCv.className = "sf-cap-cv";
      cap.appendChild(capCv);
      el.appendChild(cap);
    }
    const capCv = cap.querySelector("canvas");
    if (capCv) paintCapCanvas(capCv, w, 101 + idx * 31);
    let ice = oldIce;
    if (!ice) {
      ice = document.createElement("canvas");
      ice.className = "sf-ice";
      ice.setAttribute("aria-hidden", "true");
      el.appendChild(ice);
    }
    paintFrostCanvas(ice, w, h, 211 + idx * 53);
    applyFrostLevel(el, st.lv);
  });
  if (on) ensureFrostLoop();
}

function drawGarland() {
  const pal = PALETTE[kind];
  HANG_IN.forEach((sel, n) => {
    const el = document.querySelector(sel);
    if (!el) return;
    let svg = el.querySelector(":scope > .sg-in");
    if (!pal) { if (svg) svg.remove(); return; }
    const w = el.clientWidth;
    if (w < 40) return;
    if (!svg) {
      el.insertAdjacentHTML("afterbegin", `<svg class="sg-in" aria-hidden="true"></svg>`);
      svg = el.querySelector(":scope > .sg-in");
    }
    const id = `sg${n}`, small = el.clientHeight < 40, y0 = small ? 3 : 2.5;
    const stepWant = kind === "halloween" ? (small ? 20 : 24) : 13;
    const m = Math.max(2, Math.floor((w - 32) / stepWant));
    const step = (w - 32) / m;
    let body = "";
    for (let j = 0; j < m; j++) {
      const x = 16 + step * (j + 0.5);
      const c = j % pal.length;
      if (kind === "halloween") body += pumpkin(id, x, y0, small ? 0.46 : 0.58);
      else body += led(id, x, y0 + 3, c, pal[c]);
    }
    const defs = kind === "halloween"
      ? `<radialGradient id="${id}-pk" cx=".5" cy=".45" r=".6"><stop offset="0" stop-color="#ffc163"/><stop offset=".55" stop-color="#ff8a1f"/><stop offset="1" stop-color="#d4540a"/></radialGradient>`
        + `<radialGradient id="${id}-pkh"><stop offset="0" stop-color="#ffb347" stop-opacity=".5"/><stop offset="1" stop-color="#ff7a1a" stop-opacity="0"/></radialGradient>`
      : pal.map((col, i) => `<radialGradient id="${id}-h${i}"><stop offset="0" stop-color="#fff" stop-opacity=".85"/><stop offset=".3" stop-color="${col}" stop-opacity=".5"/><stop offset="1" stop-color="${col}" stop-opacity="0"/></radialGradient>`).join("");
    svg.classList.toggle("sg-led", kind === "winter");
    svg.style.width = `${w}px`;
    svg.innerHTML = `<defs>${defs}</defs>${body}`;
  });
}

function watchHangers() {
  if (hangObs || typeof ResizeObserver === "undefined") return;
  hangObs = new ResizeObserver(() => { drawGarland(); drawSnowCaps(); });
  for (const sel of HANG_IN) { const el = document.querySelector(sel); if (el) hangObs.observe(el); }
}

const CROWN = [[6, 24.2, "#ffc4d6"], [13, 22.4, "#ffffff"], [20, 21.8, "#ff9fbf"], [27, 22.4, "#ffffff"], [34, 24.2, "#ffc4d6"]].map(([x, y, c]) =>
  [0, 72, 144, 216, 288].map(a => `<ellipse cx="${x}" cy="${y - 2.6}" rx="2" ry="2.8" fill="${c}" stroke="#e98fae" stroke-width=".4" transform="rotate(${a} ${x} ${y})"/>`).join("")
  + `<circle cx="${x}" cy="${y}" r="1.4" fill="#ffd54d"/>`).join("");
function putHat() {
  const logo = document.querySelector(".titlebar-left .brand-logo");
  if (!logo || logo.parentElement.querySelector(".season-hat")) return;
  logo.insertAdjacentHTML("afterend", `<svg class="season-hat santa" viewBox="0 0 40 34" aria-hidden="true">
    <defs><linearGradient id="sh-red" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#ff3a3a"/><stop offset="1" stop-color="#a30d16"/></linearGradient>
    <linearGradient id="sh-fur" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffffff"/><stop offset="1" stop-color="#d9dee6"/></linearGradient></defs>
    <path d="M5 25 C7 12 16 4 26 5 C33 6 37 11 36 17 C33 13 29 12 27 14 C25 17 30 22 32 25 Z" fill="url(#sh-red)"/>
    <rect x="2" y="22.5" width="32" height="8.5" rx="4.2" fill="url(#sh-fur)"/>
    <circle cx="36" cy="17.5" r="4.6" fill="url(#sh-fur)"/></svg>
    <svg class="season-hat witch" viewBox="0 0 40 34" aria-hidden="true">
    <defs><linearGradient id="wh-cone" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#9b5cff"/><stop offset="1" stop-color="#4a1f8a"/></linearGradient></defs>
    <path d="M10 27 C13 19 17 11 20 5 C21.5 1.5 26 0 30 3 C27 3 25.5 5 25.5 8.5 L29.5 27 Z" fill="url(#wh-cone)" stroke="#c9a3ff" stroke-width=".7"/>
    <path d="M11.3 23 L29 23 L29.6 27 L10.5 27 Z" fill="#ff7a1a"/><rect x="18.2" y="22.6" width="4.2" height="4.6" rx=".6" fill="none" stroke="#ffd34d" stroke-width="1.1"/>
    <ellipse cx="20" cy="28" rx="19" ry="4.2" fill="#5a2aa0" stroke="#c9a3ff" stroke-width=".7"/></svg>
    <svg class="season-hat beanie" viewBox="0 0 40 34" aria-hidden="true">
    <defs><linearGradient id="bn-knit" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#f0a040"/><stop offset="1" stop-color="#b5531a"/></linearGradient></defs>
    <path d="M5 26 C5 13 12 7 20 7 C28 7 35 13 35 26 Z" fill="url(#bn-knit)"/>
    <path d="M9 17 C14 15.5 26 15.5 31 17" stroke="#fff3df" stroke-width="2" fill="none" opacity=".85"/>
    <rect x="3.5" y="22" width="33" height="8.5" rx="3.2" fill="#8a3d14"/>
    <path d="M8 22.5v7.5M12 22.5v7.5M16 22.5v7.5M20 22.5v7.5M24 22.5v7.5M28 22.5v7.5M32 22.5v7.5" stroke="#6e2e0e" stroke-width="1.1"/>
    <circle cx="20" cy="6" r="5" fill="#f6e7cf"/><circle cx="18.5" cy="4.8" r="1.6" fill="#fff" opacity=".7"/></svg>
    <svg class="season-hat crown" viewBox="0 0 40 34" aria-hidden="true">
    <path d="M3 25 Q20 19 37 25" stroke="#5f9e4c" stroke-width="1.6" fill="none"/>
    ${CROWN}
    <ellipse cx="9.5" cy="25.6" rx="2.4" ry="1.1" fill="#6fbf5a" transform="rotate(20 9.5 25.6)"/><ellipse cx="30.5" cy="25.6" rx="2.4" ry="1.1" fill="#6fbf5a" transform="rotate(-20 30.5 25.6)"/></svg>
    <svg class="season-hat straw" viewBox="0 0 40 34" aria-hidden="true">
    <ellipse cx="20" cy="27" rx="19" ry="4.6" fill="#e2bd6b" stroke="#b8913f" stroke-width=".6"/>
    <path d="M10 27 C10 16 14 11 20 11 C26 11 30 16 30 27 Z" fill="#f0d48f" stroke="#b8913f" stroke-width=".6"/>
    <path d="M10.6 21.5 L29.4 21.5 L29.8 25.5 L10.2 25.5 Z" fill="#e04848"/>
    <path d="M13 15 L27 15 M11.5 18.5 L28.5 18.5" stroke="#c9a352" stroke-width=".5" opacity=".7"/></svg>`);
}

function resize() {
  drawGarland();
  drawSnowCaps();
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
  kind = root.dataset.season || "";
  if (!kind) { if (layer) layer.hidden = true; drawGarland(); drawSnowCaps(); return; }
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
  putHat();
  if (!seasonFxOn()) { layer.hidden = true; kind = ""; drawGarland(); drawSnowCaps(); return; }
  layer.hidden = false;
  watchHangers();
  drawGarland();
  drawSnowCaps();
  setTimeout(() => { drawGarland(); drawSnowCaps(); }, 1500);
  if (root.dataset.motion === "off") return;
  sprites ||= makeSprites();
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
