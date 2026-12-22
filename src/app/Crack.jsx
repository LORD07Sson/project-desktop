
import { For, Show, createEffect, createMemo, createSignal, on, onCleanup, onMount } from "solid-js";
import { apiPost, toast } from "./api.js";
import { initials } from "./utils.js";
import { loadAvatars } from "./profile.js";

const W = 100, H = 140;

function rng(seedText) {
  let h = 1779033703;
  for (const ch of String(seedText)) h = Math.imul(h ^ ch.charCodeAt(0), 3432918353), h = (h << 13) | (h >>> 19);
  return () => {
    h = Math.imul(h ^ (h >>> 16), 2246822507);
    h = Math.imul(h ^ (h >>> 13), 3266489909);
    return ((h ^= h >>> 16) >>> 0) / 4294967296;
  };
}

const inside = (x, y) => x > -2 && x < W + 2 && y > -2 && y < H + 2;

function walk(rand, x, y, angle, maxLen, wobble) {
  const pts = [[x, y]];
  let len = 0;
  while (len < maxLen && inside(x, y)) {
    const step = 5 + rand() * 8;
    angle += (rand() - 0.5) * wobble;
    x += Math.cos(angle) * step;
    y += Math.sin(angle) * step;
    len += step;
    pts.push([x, y]);
  }
  return pts;
}

const d = pts => pts.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(1)} ${y.toFixed(1)}`).join("");

function geometry(seed) {
  const rand = rng(seed);
  const cx = 28 + rand() * 44, cy = 40 + rand() * 50;
  const lines = [];
  const n = 8 + Math.floor(rand() * 3);
  const order = Array.from({ length: n }, (_, i) => i).sort(() => rand() - 0.5);
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2 + (rand() - 0.5) * 0.5;
    const pts = walk(rand, cx, cy, a, 200, 0.55);
    const start = 0.02 + (order[i] / n) * 0.5;
    lines.push({ d: d(pts), pts, start, span: 0.32, w: 1 });
    for (let k = 2; k < pts.length - 1; k += 2 + Math.floor(rand() * 3)) {
      if (rand() < 0.45) continue;
      const side = rand() < 0.5 ? -1 : 1;
      const fork = walk(rand, pts[k][0], pts[k][1], a + side * (0.5 + rand() * 0.7), 14 + rand() * 26, 0.7);
      lines.push({ d: d(fork), pts: fork, start: Math.min(0.9, start + 0.18 + (k / pts.length) * 0.3), span: 0.2, w: 0.7 });
    }
  }
  for (const [r, start] of [[7 + rand() * 3, 0.55], [15 + rand() * 6, 0.72], [27 + rand() * 8, 0.86]]) {
    const parts = [];
    for (let i = 0; i <= n; i++) {
      const a = (i / n) * Math.PI * 2 + (rand() - 0.5) * 0.25;
      const rr = r * (0.8 + rand() * 0.4);
      parts.push([cx + Math.cos(a) * rr, cy + Math.sin(a) * rr]);
    }
    lines.push({ d: d(parts), pts: parts, start, span: 0.14, w: 0.6 });
  }
  const shard = Array.from({ length: 5 }, (_, i) => {
    const a = (i / 5) * Math.PI * 2 + rand() * 0.6;
    const rr = 3 + rand() * 4;
    return [cx + Math.cos(a) * rr, cy + Math.sin(a) * rr];
  });
  return { cx, cy, lines, shard: d(shard) + "Z" };
}

const cache = new Map();
function geometryFor(seed) {
  if (!cache.has(seed)) cache.set(seed, geometry(seed));
  return cache.get(seed);
}

export const GLOOM_HOURS = 10;
export function gloomLevel(left, now) {
  if (left === null || left === undefined || left > 0) return 0;
  if (left < 0) return 1;
  const end = new Date(now);
  end.setHours(24, 0, 0, 0);
  const hoursLeft = (end - now) / 3600000;
  return Math.max(0, Math.min(1, (GLOOM_HOURS - hoursLeft) / GLOOM_HOURS));
}

export function crackLevel(left, now) {
  if (left === null || left === undefined || left > 3) return 0;
  if (left < 0) return 1;
  if (left > 0) return [0, 0.4, 0.26, 0.13][left];
  const dayPart = (now.getHours() * 3600 + now.getMinutes() * 60 + now.getSeconds()) / 86400;
  return 0.5 + 0.47 * dayPart;
}

export function Crack(props) {
  const g = geometryFor(props.seed);
  const shown = line => Math.max(0, Math.min(1, (props.level() - line.start) / line.span));
  return (
    <Show when={props.level() > 0}>
      <svg class={`kd-crack${props.level() >= 1 ? " broken" : ""}`} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true"
        style={{ "--crack-glow": `${(props.level() * 0.55).toFixed(2)}` }}>
        <radialGradient id={`kd-crack-g-${props.seed}`} cx={g.cx / W} cy={g.cy / H} r="0.6">
          <stop offset="0" stop-color="#fff" stop-opacity=".22" />
          <stop offset="1" stop-color="#fff" stop-opacity="0" />
        </radialGradient>
        <rect class="kd-crack-flash" width={W} height={H} fill={`url(#kd-crack-g-${props.seed})`} />
        <path class="kd-crack-hole" d={g.shard} />
        <For each={g.lines}>
          {line => (
            <g style={{ "--w": line.w, "--off": 1 - shown(line) }} data-start={line.start} data-span={line.span}>
              <path class="kd-crack-dark" d={line.d} pathLength="1" />
              <path class="kd-crack-lit" d={line.d} pathLength="1" />
            </g>
          )}
        </For>
      </svg>
    </Show>
  );
}

const SHARD_EVERY = level => (level >= 1 ? 700 : level >= 0.5 ? 3600 - (level - 0.5) * 6000 : level >= 0.35 ? 5500 : level > 0 ? 9000 : 0);
const motionOff = () => document.documentElement.dataset.motion === "off" || window.matchMedia("(prefers-reduced-motion: reduce)").matches;
let shardSeq = 0;

function makeShard(g, level) {
  const visible = g.lines.filter(l => level() > l.start + 0.02);
  if (!visible.length) return null;
  const line = visible[Math.floor(Math.random() * visible.length)];
  const upTo = Math.max(1, Math.floor(line.pts.length * Math.min(1, (level() - line.start) / line.span)));
  const [px, py] = line.pts[Math.floor(Math.random() * upTo)];
  const size = 6 + Math.random() * 5 + level() * 7;
  const corners = 3 + Math.floor(Math.random() * 2);
  const base = Math.random() * Math.PI * 2;
  const poly = Array.from({ length: corners }, (_, i) => {
    const a = base + (i / corners) * Math.PI * 2 + (Math.random() - 0.5) * 0.9;
    const r = size * (0.45 + Math.random() * 0.6);
    return [Math.max(0, Math.min(W, px + Math.cos(a) * r)), Math.max(0, Math.min(H, py + Math.sin(a) * r))];
  });
  const ang = Math.atan2(py - g.cy, px - g.cx) + (Math.random() - 0.5) * 0.8;
  const push = 40 + Math.random() * 90;
  return {
    id: ++shardSeq,
    clip: `polygon(${poly.map(([x, y]) => `${(x / W * 100).toFixed(1)}% ${(y / H * 100).toFixed(1)}%`).join(",")})`,
    origin: `${(px / W * 100).toFixed(1)}% ${(py / H * 100).toFixed(1)}%`,
    dx: `${(Math.cos(ang) * push).toFixed(0)}px`,
    dy: `${(Math.sin(ang) * push * 0.5 + 140 + Math.random() * 120).toFixed(0)}px`,
    rot: `${((Math.random() - 0.5) * 540).toFixed(0)}deg`,
    tilt: `${((Math.random() - 0.5) * 300).toFixed(0)}deg`,
    dur: `${(1.1 + Math.random() * 0.8).toFixed(2)}s`,
  };
}

export function Shards(props) {
  const g = geometryFor(props.seed);
  const [list, setList] = createSignal([]);
  let timer;
  const schedule = () => {
    const every = SHARD_EVERY(props.level());
    timer = setTimeout(() => {
      if (props.active() && every && !motionOff() && !document.hidden) {
        const burst = props.level() >= 1 ? 2 + Math.floor(Math.random() * 3) : props.level() >= 0.5 ? 1 + Math.floor(Math.random() * 2) : 1;
        const fresh = Array.from({ length: burst }, () => makeShard(g, props.level)).filter(Boolean);
        if (fresh.length) setList(l => [...l, ...fresh].slice(-14));
      }
      schedule();
    }, (every || 4000) * (0.6 + Math.random() * 0.8));
  };
  schedule();
  onCleanup(() => clearTimeout(timer));
  const drop = id => setList(l => l.filter(s => s.id !== id));
  return (
    <div class="kd-shards" aria-hidden="true">
      <For each={list()}>
        {s => (<>
          { }
          <b style={{ "clip-path": s.clip, "animation-duration": s.dur }} />
          { }
          <span style={{ "transform-origin": s.origin, "--dx": s.dx, "--dy": s.dy, "--rot": s.rot, "--tilt": s.tilt, "animation-duration": s.dur }}
            onAnimationEnd={() => drop(s.id)}>
            <i style={{ "background-image": `url("${props.src}")`, "clip-path": s.clip }} />
          </span>
        </>)}
      </For>
    </div>
  );
}

export function TimeLens(props) {
  let clip;
  return (
    <div class="kd-lens" aria-hidden="true">
      <div class="kd-lens-clip" ref={el => { clip = el; }}>
        <img src={props.src} alt="" />
        <For each={props.targets() || []}>
          {t => {
            Promise.resolve().then(() => clip && loadAvatars(clip));
            return (
              <span class={`kd-target${t.cooldown_min ? " cool" : ""}${t.hit ? " hit" : ""}`} style={{ left: `${t.x}%`, top: `${t.y}%` }}>
                <i class="avatar" data-avatar-for={t.telegram_id}>{initials(t.name || "?")}</i>
                <b>{t.cooldown_min ? `${t.name} · ещё ${t.cooldown_min} мин` : t.name}</b>
              </span>
            );
          }}
        </For>
      </div>
    </div>
  );
}

export function placeTargets(seed, list) {
  const rand = rng(`${seed}:targets`);
  const spots = [];
  return list.map(t => {
    let x = 50, y = 50;
    for (let k = 0; k < 30; k++) {
      x = 18 + rand() * 64;
      y = 20 + rand() * 62;
      if (spots.every(([sx, sy]) => Math.hypot(sx - x, (sy - y) * 0.75) > 22)) break;
    }
    spots.push([x, y]);
    return { ...t, x, y };
  });
}

export function aimedTarget(e, targets) {
  const el = e.currentTarget;
  return (targets || []).find(t => Math.hypot(e.offsetX - t.x / 100 * el.clientWidth, e.offsetY - t.y / 100 * el.clientHeight) < 30) || null;
}

export async function strike(e, publicId, target, setTargets) {
  const art = e.currentTarget;
  if (target.cooldown_min) {
    toast(`${target.name} уже напоминали — следующий удар через ${target.cooldown_min} мин.`);
    return;
  }
  const hero = art.closest(".kd-hero");
  if (hero && !motionOff()) {
    const b = hero.getBoundingClientRect();
    hero.style.setProperty("--jx", `${e.clientX - b.left}px`);
    hero.style.setProperty("--jy", `${e.clientY - b.top}px`);
    for (const el of [hero, art]) { el.classList.remove("strike"); void el.offsetWidth; el.classList.add("strike"); }
    setTimeout(() => { hero.classList.remove("strike"); art.classList.remove("strike"); }, 900);
  }
  const mark = patch => setTargets(list => list.map(t => (t.telegram_id === target.telegram_id ? { ...t, ...patch } : t)));
  mark({ hit: true });
  try {
    const res = await apiPost(`/report/${publicId}/strike`, { telegram_id: target.telegram_id });
    toast(`⚡ Удар из прошлого — ${res.hit} получил(а) напоминание в Telegram.`, "success");
    mark({ hit: false, cooldown_min: res.cooldown_min });
  } catch (err) {
    toast(err && err.message ? err.message : String(err), "error");
    mark({ hit: false });
  }
}

export function aimLens(e) {
  const el = e.currentTarget;
  el.style.setProperty("--lx", `${e.offsetX}px`);
  el.style.setProperty("--ly", `${e.offsetY}px`);
}

export function timeJump(e, open) {
  const hero = e.currentTarget.closest(".kd-hero");
  if (!hero || motionOff()) return open();
  const b = hero.getBoundingClientRect();
  hero.style.setProperty("--jx", `${e.clientX - b.left}px`);
  hero.style.setProperty("--jy", `${e.clientY - b.top}px`);
  hero.classList.remove("jump");
  void hero.offsetWidth;
  hero.classList.add("jump");
  setTimeout(open, 380);
  setTimeout(() => hero.classList.remove("jump"), 800);
}

function clipHalf(poly, a, b) {
  const mx = (a[0] + b[0]) / 2, my = (a[1] + b[1]) / 2, nx = b[0] - a[0], ny = b[1] - a[1];
  const side = p => (p[0] - mx) * nx + (p[1] - my) * ny;
  const out = [];
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i], q = poly[(i + 1) % poly.length];
    const sp = side(p), sq = side(q);
    if (sp <= 0) out.push(p);
    if ((sp < 0 && sq > 0) || (sp > 0 && sq < 0)) {
      const t = sp / (sp - sq);
      out.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]);
    }
  }
  return out;
}

const piecesCache = new Map();
function piecesFor(seed, extra = 9) {
  const key = `${seed}:${extra}`;
  if (piecesCache.has(key)) return piecesCache.get(key);
  const g = geometryFor(seed);
  const rand = rng(`${seed}:pieces`);
  const seeds = [];
  for (let i = 0; i < 7; i++) {
    const a = rand() * Math.PI * 2, r = 4 + rand() * 22;
    seeds.push([g.cx + Math.cos(a) * r, g.cy + Math.sin(a) * r * 1.2]);
  }
  for (let i = 0; i < extra; i++) seeds.push([rand() * W, rand() * H]);
  const pieces = seeds.map((s, i) => {
    let poly = [[0, 0], [W, 0], [W, H], [0, H]];
    seeds.forEach((o, j) => { if (j !== i && poly.length) poly = clipHalf(poly, s, o); });
    if (poly.length < 3) return null;
    const px = poly.reduce((n, p) => n + p[0], 0) / poly.length, py = poly.reduce((n, p) => n + p[1], 0) / poly.length;
    const dx = px - g.cx, dy = py - g.cy, dist = Math.hypot(dx, dy) || 1;
    const push = 6 + rand() * 10 + (40 - Math.min(40, dist)) * 0.35;
    return {
      poly,
      clip: `polygon(${poly.map(([x, y]) => `${(x / W * 100).toFixed(2)}% ${(y / H * 100).toFixed(2)}%`).join(",")})`,
      origin: `${(px / W * 100).toFixed(1)}% ${(py / H * 100).toFixed(1)}%`,
      ex: `${(dx / dist * push * 2.4).toFixed(1)}px`,
      ey: `${(dy / dist * push * 2.4).toFixed(1)}px`,
      er: `${((rand() - 0.5) * 26).toFixed(1)}deg`,
      ez: (0.92 + rand() * 0.16).toFixed(3),
      fdur: `${(4 + rand() * 4).toFixed(2)}s`,
      fdelay: `${(-rand() * 6).toFixed(2)}s`,
      fy: `${(3 + rand() * 5).toFixed(1)}px`,
      fr: `${(1 + rand() * 3).toFixed(1)}deg`,
    };
  }).filter(Boolean);
  piecesCache.set(key, pieces);
  return pieces;
}

const pictures = new Map();
function picture(src) {
  if (!pictures.has(src)) {
    const img = new Image();
    img.src = src;
    pictures.set(src, img.decode().then(() => img, e => { pictures.delete(src); throw e; }));
  }
  return pictures.get(src);
}
const pixelRatio = () => Math.min(2, window.devicePixelRatio || 1);
function cover(ctx, img, w, h) {
  const k = Math.max(w / img.naturalWidth, h / img.naturalHeight);
  ctx.drawImage(img, (w - img.naturalWidth * k) / 2, (h - img.naturalHeight * k) / 2, img.naturalWidth * k, img.naturalHeight * k);
}

export function TonedImage(props) {
  let canvas, shown = null, gone = false;
  const draw = (img, gloom) => {
    const width = props.soft ? 160 : img.naturalWidth;
    canvas.width = width;
    canvas.height = Math.round(width * img.naturalHeight / img.naturalWidth);
    const ctx = canvas.getContext("2d");
    ctx.filter = props.soft
      ? `blur(2.8px) saturate(${1.2 - gloom * .8}) brightness(${.55 - gloom * .3})`
      : `saturate(${1 - gloom * .65}) brightness(${1 - gloom * .42})`;
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  };
  const tone = createMemo(() => Math.round(props.gloom() * 50) / 50);
  createEffect(() => { const gloom = tone(); if (shown) draw(shown, gloom); });
  picture(props.src).then(img => {
    if (gone) return;
    shown = img;
    draw(img, tone());
    props.onReady?.();
  }, () => gone || props.onFail?.());
  onCleanup(() => { gone = true; });
  return <canvas ref={el => { canvas = el; }} class={props.class} data-src={props.src} aria-hidden="true" />;
}

function sheet(w, h, ratio) {
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.ceil(w * ratio));
  c.height = Math.max(1, Math.ceil(h * ratio));
  const ctx = c.getContext("2d");
  ctx.scale(ratio, ratio);
  return [c, ctx];
}

const PIECE_PAD = 14;
const BACK_EDGE = 90;
const bakedPieces = new Map();
export function bakePieces(seed, src, w, h) {
  const ratio = pixelRatio();
  const glow = getComputedStyle(document.documentElement).getPropertyValue("--fire-rgb").trim() || "160, 107, 255";
  const key = [seed, src.replace(/([?&])mtok=[^&]*/, "$1"), w, h, ratio, glow].join("|");
  if (bakedPieces.has(key)) return bakedPieces.get(key);
  const work = picture(src).then(img => {
    const [poster, pctx] = sheet(w, h, ratio);
    pctx.filter = "saturate(.6) brightness(.85) contrast(1.1)";
    cover(pctx, img, w, h);
    const [back, bctx] = sheet(w + BACK_EDGE * 2, h + BACK_EDGE * 2, ratio);
    bctx.translate(BACK_EDGE, BACK_EDGE);
    bctx.save();
    bctx.globalAlpha = .1;
    bctx.beginPath();
    bctx.roundRect(0, 0, w, h, 14);
    bctx.clip();
    bctx.filter = "grayscale(1) blur(2px)";
    cover(bctx, img, w, h);
    bctx.restore();
    bctx.strokeStyle = "rgba(255, 255, 255, .12)";
    bctx.beginPath();
    bctx.roundRect(-.5, -.5, w + 1, h + 1, 14);
    bctx.stroke();
    const parts = piecesFor(seed).map(p => {
      const pts = p.poly.map(([x, y]) => [x / W * w, y / H * h]);
      const [xs, ys] = [pts.map(q => q[0]), pts.map(q => q[1])];
      const x = Math.floor(Math.min(...xs)) - PIECE_PAD, y = Math.floor(Math.min(...ys)) - PIECE_PAD;
      const cw = Math.ceil(Math.max(...xs)) + PIECE_PAD - x, ch = Math.ceil(Math.max(...ys)) + PIECE_PAD - y;
      const trace = ctx => { ctx.beginPath(); pts.forEach(([a, b], n) => (n ? ctx.lineTo(a, b) : ctx.moveTo(a, b))); ctx.closePath(); };
      const [node, ctx] = sheet(cw, ch, ratio);
      ctx.translate(-x, -y);
      ctx.save();
      ctx.shadowColor = `rgba(${glow}, .45)`;
      ctx.shadowBlur = 8 * ratio;
      trace(ctx);
      ctx.fill();
      ctx.restore();
      trace(ctx);
      ctx.clip();
      ctx.drawImage(poster, 0, 0, w, h);
      const [ox, oy] = p.origin.split(" ").map((v, n) => parseFloat(v) / 100 * (n ? h : w));
      const [ex, ey, er, ez] = [parseFloat(p.ex), parseFloat(p.ey), parseFloat(p.er) * Math.PI / 180, +p.ez];
      bctx.save();
      bctx.globalCompositeOperation = "destination-over";
      bctx.shadowColor = "rgba(0, 0, 0, .75)";
      bctx.shadowBlur = 28 * ratio;
      bctx.shadowOffsetY = 14 * ratio;
      bctx.translate(ox + ex, oy + ey);
      bctx.rotate(er);
      bctx.scale(ez * .94, ez * .94);
      bctx.translate(-ox, -oy);
      trace(bctx);
      bctx.fill();
      bctx.restore();
      return { node, x, y, w: cw, h: ch, ox, oy, ex, ey, er, ez, fy: parseFloat(p.fy), fr: parseFloat(p.fr) * Math.PI / 180, dur: parseFloat(p.fdur), late: parseFloat(p.fdelay) };
    });
    return { back, parts };
  });
  work.catch(() => bakedPieces.delete(key));
  if (bakedPieces.size > 11) bakedPieces.delete(bakedPieces.keys().next().value);
  bakedPieces.set(key, work);
  return work;
}

const EYE_PAIRS = (level, gloom) => (level <= 0 ? 0 : level < 0.3 ? 1 : level < 0.5 ? 2 : level < 1 ? 3 + Math.round((level - 0.5) * 6) : 8)
  + Math.round(gloom * 6);
const span = (t, a, b) => Math.max(0, Math.min(1, (t - a) / (b - a)));
const mix = (a, b, k) => a + (b - a) * k;
const curve = (t, stops) => {
  const n = stops.findIndex(([at]) => at > t);
  return n < 1 ? stops.at(n < 0 ? -1 : 0)[1] : mix(stops[n - 1][1], stops[n][1], span(t, stops[n - 1][0], stops[n][0]));
};
const FLICKER = [[0, 0], [.61, 0], [.62, .55], [.64, .2], [.66, 0], [.67, 0], [.68, .7], [.69, .1], [.7, 0], [1, 0]];
const HEART = [[0, 0], [.08, 1], [.18, .25], [.26, .75], [.4, 0], [1, 0]];
const BLINK = [[0, 1], [.92, 1], [.95, .08], [1, 1]];

function eyeSprite(color) {
  const [c, ctx] = sheet(64, 56, 2);
  ctx.translate(32, 28);
  const shape = () => { ctx.beginPath(); ctx.ellipse(0, .4, 5.5, 2.6, 0, 0, Math.PI * 2); };
  for (const [blur, grow, alpha] of [[36, 6, .22], [12, 2, .55]]) {
    ctx.save();
    ctx.shadowColor = `rgba(${color}, ${alpha})`;
    ctx.shadowBlur = blur;
    ctx.shadowOffsetX = 400;
    ctx.beginPath();
    ctx.ellipse(-200, .4, 5.5 + grow, 2.6 + grow, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }
  const fill = ctx.createRadialGradient(0, .5, 0, 0, .5, 7);
  fill.addColorStop(0, "rgba(255, 255, 230, .95)");
  fill.addColorStop(.45, `rgba(${color}, .95)`);
  fill.addColorStop(.8, `rgba(${color}, .5)`);
  ctx.fillStyle = fill;
  shape();
  ctx.fill();
  return c;
}

function dripsFor(seed, count) {
  const r = rng(`${seed}:dead`);
  return Array.from({ length: count }, () => {
    const [left, height, dur, late] = [.22 + r() * .72, Math.round(6 + r() * 14) * 4, 5 + r() * 6, r() * 8];
    const [node, ctx] = sheet(25, height + 20, 2);
    ctx.translate(10, 10);
    const fill = ctx.createLinearGradient(0, 0, 0, height);
    fill.addColorStop(0, "rgb(90, 0, 0)");
    fill.addColorStop(1, "rgb(200, 12, 10)");
    ctx.fillStyle = fill;
    ctx.shadowColor = "rgba(255, 10, 0, .6)";
    ctx.shadowBlur = 16;
    ctx.beginPath();
    ctx.roundRect(0, 0, 5, height, [0, 0, 3, 3]);
    ctx.fill();
    return { left, height, dur, late, node };
  });
}

function veil(w, h, level, gloom) {
  const [base, ctx] = sheet(w, h, .5);
  const paint = (c, x, y, rx, ry, stops) => {
    c.save();
    c.translate(x, y);
    c.scale(rx, ry);
    const fill = c.createRadialGradient(0, 0, 0, 0, 0, 1);
    stops.forEach(([at, color]) => fill.addColorStop(at, color));
    c.fillStyle = fill;
    c.fillRect(-9, -9, 18, 18);
    c.restore();
  };
  ctx.globalAlpha = gloom;
  if (gloom > 0) paint(ctx, w * .72, h * .5, w * .48, h * .72, [[.28, "rgba(0, 0, 0, 0)"], [.66, "rgba(0, 0, 0, .55)"], [1, "rgba(0, 0, 0, .9)"]]);
  if (level < .4) return { base };
  const dread = Math.max(0, (level - .35) * 1.2);
  ctx.globalAlpha = dread;
  paint(ctx, w * .6, h * .5, w * .6 * Math.SQRT2, h * .5 * Math.SQRT2, [[.35, "rgba(70, 0, 4, 0)"], [.75, "rgba(70, 0, 4, .55)"], [1, "rgba(25, 0, 2, .9)"]]);
  const [pulse, pctx] = sheet(w, h, .5);
  pctx.globalAlpha = dread;
  paint(pctx, w * .6, h * .5, w * .6 * Math.SQRT2, h * .5 * Math.SQRT2, [[.35, "rgba(150, 0, 10, 0)"], [.75, "rgba(150, 0, 10, .24)"], [1, "rgba(120, 0, 8, .34)"]]);
  return { base, pulse };
}

const exploded = new Set();
export function DoomStage(props) {
  const root = document.documentElement;
  const burst = !props.calm && !exploded.has(props.seed) && !motionOff();
  exploded.add(props.seed);
  const drips = dripsFor(props.seed, 9);
  const eyes = [];
  const mouse = [-1, -1];
  let canvas, ctx, eye, shade, shadeKey = "", art = null, spot = null, lines = null;
  let w = 0, h = 0, ratio = 1, raf = 0, last = 0, clock = Math.random() * 40, artAt = 0, seen = true, gone = false;

  const fit = () => {
    ratio = pixelRatio();
    [w, h] = [canvas.clientWidth, canvas.clientHeight];
    if (!w) return;
    canvas.width = Math.round(w * ratio);
    canvas.height = Math.round(h * ratio);
    shadeKey = "";
    const box = canvas.parentElement.querySelector(".kd-slide-art");
    spot = box?.clientWidth ? { x: box.offsetLeft, y: box.offsetTop, w: box.clientWidth, h: box.clientHeight } : null;
    if (spot && props.src && props.broken()) {
      bakePieces(props.seed, props.src, spot.w, spot.h).then(done => {
        if (gone) return;
        if (!art) artAt = clock;
        art = done;
        frame();
      }, () => { });
    }
    frame();
  };

  const spawn = () => {
    if (!w || !seen || !props.active() || document.hidden || motionOff()) return;
    const gloom = props.gloom();
    if (eyes.filter(e => clock < e.dies).length >= EYE_PAIRS(props.level(), gloom)) return;
    const home = canvas.getBoundingClientRect();
    const hero = canvas.closest(".kd-hero");
    const busy = [...canvas.parentElement.querySelectorAll(".kd-slide-tx > *")].map(el => { const r = document.createRange(); r.selectNodeContents(el); return [r.getBoundingClientRect(), 44, 24]; });
    for (const [el, px, py] of [[canvas.parentElement.querySelector(".kd-slide-art"), 60, 34], [hero.querySelector(".kd-pager"), 40, 22], [hero.querySelector(".kd-cnt"), 40, 22]]) if (el) busy.push([el.getBoundingClientRect(), px, py]);
    const from = 0.56 - gloom * 0.5;
    for (let k = 0; k < 20; k++) {
      const x = w * (from + Math.random() * (0.98 - from)), y = h * (0.08 + Math.random() * 0.84);
      const taken = busy.some(([r, px, py]) => r.width && x > r.left - home.left - px && x < r.right - home.left + px && y > r.top - home.top - py && y < r.bottom - home.top + py);
      if (taken || eyes.some(e => Math.hypot(e.x - x, e.y - y) < 70)) continue;
      eyes.push({ x, y, size: 0.6 + Math.random() * 0.8, blink: 2.5 + Math.random() * 4, late: Math.random() * 3, tilt: (Math.random() - 0.5) * 16 * Math.PI / 180, born: clock, dies: clock + 5 + Math.random() * 8 });
      return;
    }
  };

  const drawPieces = () => {
    const { back, parts } = art;
    const since = burst ? clock - artAt : 9;
    ctx.save();
    ctx.translate(spot.x + spot.w / 2, spot.y + spot.h / 2);
    ctx.rotate(2 * Math.PI / 180);
    ctx.translate(-spot.w / 2, -spot.h / 2);
    ctx.globalAlpha = span(since, 0, .5);
    ctx.drawImage(back, -BACK_EDGE, -BACK_EDGE, spot.w + BACK_EDGE * 2, spot.h + BACK_EDGE * 2);
    ctx.globalAlpha = 1;
    if (since < 1.1) {
      const k = since / 1.1, r = spot.h * .8 * mix(.4, 1.6, k);
      const fill = ctx.createRadialGradient(spot.w / 2, spot.h / 2, 0, spot.w / 2, spot.h / 2, r);
      fill.addColorStop(0, "rgba(255, 245, 235, .9)");
      fill.addColorStop(.3, "rgba(255, 80, 40, .4)");
      fill.addColorStop(.62, "rgba(255, 80, 40, 0)");
      ctx.globalAlpha = curve(k, [[0, 0], [.25, 1], [1, 0]]);
      ctx.fillStyle = fill;
      ctx.fillRect(spot.w / 2 - r, spot.h / 2 - r, r * 2, r * 2);
      ctx.globalAlpha = 1;
    }
    const q = span(since, 0, 1.3), ease = x => 1 - (1 - x) ** 4;
    const push = q < .12 ? 1.8 * ease(q / .12) : mix(1.8, 1, ease((q - .12) / .88));
    const turn = q < .12 ? 2 * ease(q / .12) : mix(2, 1, ease((q - .12) / .88));
    for (const p of parts) {
      const wave = Math.sin((clock - p.late) / p.dur * Math.PI);
      const size = q < 1 ? (q < .12 ? mix(1, 1.06, q / .12) : mix(1.06, p.ez, ease((q - .12) / .88))) : p.ez;
      ctx.save();
      ctx.translate(p.ox + p.ex * push, p.oy + p.ey * push);
      ctx.rotate(p.er * turn);
      ctx.scale(size, size);
      ctx.translate(0, p.fy * wave);
      ctx.rotate(p.fr * wave);
      ctx.drawImage(p.node, p.x - p.ox, p.y - p.oy, p.w, p.h);
      ctx.restore();
    }
    ctx.restore();
  };

  const drawDrips = () => {
    for (const p of drips) {
      const t = ((clock + p.late) / p.dur) % 1;
      const grown = mix(.2, 1, span(t, 0, .7) ** 2);
      const x = p.left * w;
      ctx.drawImage(p.node, x - 10, -1 - 10 * grown, 25, (p.height + 20) * grown);
      const fall = span(t, .69, 1);
      ctx.globalAlpha = 1 - fall;
      ctx.fillStyle = "rgb(170, 8, 8)";
      ctx.beginPath();
      ctx.ellipse(x + 2.5, (p.height - 1.5) * grown + 380 * fall * fall, 3.5, 4.5 * grown, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = 1;
    }
  };

  const drawEyes = red => {
    eye ||= eyeSprite(red ? "255, 40, 28" : "255, 196, 92");
    for (let n = eyes.length - 1; n >= 0; n--) {
      const e = eyes[n];
      if (clock > e.dies + 1.8) { eyes.splice(n, 1); continue; }
      const age = clock - e.born;
      const shown = (1 - (1 - span(age, 0, 2.4)) ** 2) * (1 - span(clock, e.dies, e.dies + 1.8) ** 2) * .92;
      const lid = age > e.late ? curve(((age - e.late) / e.blink) % 1, BLINK) : 1;
      const [dx, dy] = [mouse[0] - e.x, mouse[1] - e.y], far = Math.hypot(dx, dy) || 1;
      const look = mouse[0] < 0 && mouse[1] < 0 ? [0, 0] : [dx / far * 1.6, dy / far * 1.1];
      ctx.save();
      ctx.globalAlpha = shown;
      ctx.translate(e.x, e.y);
      ctx.rotate(e.tilt);
      ctx.scale(e.size, e.size * lid);
      for (const side of [-1, 1]) {
        ctx.save();
        ctx.translate(side * (e.size * 13 + 11) / 2, 0);
        ctx.rotate(-side * 8 * Math.PI / 180);
        ctx.scale(-side, 1);
        ctx.drawImage(eye, -32, -28, 64, 56);
        ctx.fillStyle = "#120404";
        ctx.fillRect(-1 - side * look[0], -2.3 + look[1] * .4, 2, 5);
        ctx.restore();
      }
      ctx.restore();
    }
  };

  function frame() {
    if (gone || !w) return;
    const [level, gloom, broken] = [props.level(), props.gloom(), props.broken()];
    const key = `${level.toFixed(2)}:${gloom.toFixed(2)}`;
    if (key !== shadeKey) { shade = veil(w, h, level, gloom); shadeKey = key; }
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, w, h);
    if (broken) {
      if (art && spot) drawPieces();
      if (!motionOff()) drawDrips();
      if (!lines) {
        const [c, lctx] = sheet(4, 3, 1);
        lctx.fillStyle = "rgba(0, 0, 0, .042)";
        lctx.fillRect(0, 0, 4, 1);
        lines = ctx.createPattern(c, "repeat");
      }
      ctx.save();
      ctx.translate(0, clock % .4 < .2 ? 0 : 1);
      ctx.fillStyle = lines;
      ctx.fillRect(0, -1, w, h + 1);
      ctx.restore();
    }
    ctx.drawImage(shade.base, 0, 0, w, h);
    if (shade.pulse && !motionOff()) {
      ctx.globalAlpha = curve((clock / (1.9 - level * .9)) % 1, HEART);
      if (ctx.globalAlpha > .01) ctx.drawImage(shade.pulse, 0, 0, w, h);
      ctx.globalAlpha = 1;
    }
    const dark = gloom > .9 && !motionOff() ? curve((clock / 4.7) % 1, FLICKER) * gloom : 0;
    if (dark > .01) { ctx.fillStyle = `rgba(0, 0, 0, ${dark})`; ctx.fillRect(0, 0, w, h); }
    drawEyes(level >= 1);
  }

  const awake = () => !gone && seen && props.active() && !document.hidden && root.dataset.paused !== "1" && !motionOff();
  const loop = now => {
    raf = 0;
    if (!awake()) return;
    const slow = props.level() < .4 ? 30 : 0;
    if (!last) last = now;
    if (now - last >= slow) {
      clock += Math.min(.05, (now - last) / 1000);
      last = now;
      frame();
    }
    raf = requestAnimationFrame(loop);
  };
  const wake = () => { if (!raf && awake()) { last = 0; raf = requestAnimationFrame(loop); } };

  const look = e => {
    if (!props.active() || !w) return;
    const home = canvas.getBoundingClientRect();
    mouse[0] = e.clientX - home.left;
    mouse[1] = e.clientY - home.top;
  };
  const sizes = new ResizeObserver(fit);
  const sight = new window.IntersectionObserver(([e]) => { seen = e.isIntersecting; wake(); });
  const flags = new MutationObserver(() => { if (motionOff()) frame(); wake(); });
  const timer = setInterval(spawn, 1300);
  onMount(() => {
    ctx = canvas.getContext("2d");
    sizes.observe(canvas);
    sight.observe(canvas);
    flags.observe(root, { attributes: true, attributeFilter: ["data-paused", "data-motion"] });
    document.addEventListener("mousemove", look, { passive: true });
    document.addEventListener("visibilitychange", wake);
  });
  createEffect(() => { if (props.active()) wake(); });
  createEffect(on(() => `${props.level().toFixed(2)}:${props.gloom().toFixed(2)}:${props.broken()}`, () => { if (ctx) fit(); }, { defer: true }));
  onCleanup(() => {
    gone = true;
    cancelAnimationFrame(raf);
    clearInterval(timer);
    sizes.disconnect();
    sight.disconnect();
    flags.disconnect();
    document.removeEventListener("mousemove", look);
    document.removeEventListener("visibilitychange", wake);
  });
  return <canvas class="kd-stage" ref={el => { canvas = el; }} aria-hidden="true" />;
}

const DAY_MS = 86400000;
function localDay(d) {
  const pad = n => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
export function daysUntil(deadline, now = new Date()) {
  if (!deadline) return null;
  return Math.round((Date.parse(String(deadline).slice(0, 10)) - Date.parse(localDay(now))) / DAY_MS);
}

const attr = s => String(s).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

function crackSvgHtml(seed, level) {
  const g = geometryFor(seed);
  const lines = g.lines.map(l => {
    const off = 1 - Math.max(0, Math.min(1, (level - l.start) / l.span));
    return off >= 1 ? "" : `<g style="--w:${l.w};--off:${off.toFixed(3)}"><path class="kd-crack-dark" d="${l.d}" pathLength="1"/><path class="kd-crack-lit" d="${l.d}" pathLength="1"/></g>`;
  }).join("");
  return `<svg class="kd-crack" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true" style="--crack-glow:${(level * 0.55).toFixed(2)}">${lines}</svg>`;
}

function chipsHtml(seed, level, src) {
  if (level < 0.25) return "";
  const g = geometryFor(seed);
  const rand = rng(`${seed}:chips`);
  const visible = g.lines.filter(l => level > l.start + 0.05);
  const count = level >= 0.5 ? 3 : 2;
  const cycle = (level >= 0.5 ? 5.5 - (level - 0.5) * 6 : 8).toFixed(2);
  let out = "";
  for (let k = 0; k < count && visible.length; k++) {
    const line = visible[Math.floor(rand() * visible.length)];
    const [px, py] = line.pts[Math.min(line.pts.length - 1, 1 + Math.floor(rand() * (line.pts.length - 1)))];
    const size = 9 + rand() * 7;
    const poly = Array.from({ length: 4 }, (_, i) => {
      const a = (i / 4) * Math.PI * 2 + rand() * 0.9, r = size * (0.5 + rand() * 0.5);
      return `${(Math.max(0, Math.min(W, px + Math.cos(a) * r)) / W * 100).toFixed(1)}% ${(Math.max(0, Math.min(H, py + Math.sin(a) * r)) / H * 100).toFixed(1)}%`;
    }).join(",");
    const ang = Math.atan2(py - g.cy, px - g.cx);
    out += `<span class="kc-chip" style="--cx:${(Math.cos(ang) * 14).toFixed(0)}px;--cy:${(30 + rand() * 20).toFixed(0)}px;--cr:${((rand() - 0.5) * 300).toFixed(0)}deg;`
      + `animation-duration:${cycle}s;animation-delay:${(-rand() * cycle).toFixed(2)}s;transform-origin:${(px / W * 100).toFixed(0)}% ${(py / H * 100).toFixed(0)}%">`
      + `<i style="background-image:url(&quot;${attr(src)}&quot;);clip-path:polygon(${poly})"></i></span>`;
  }
  return out;
}

function piecesHtml(seed, src) {
  const settled = exploded.has(seed) || motionOff();
  exploded.add(seed);
  return `<span class="kd-pieces${settled ? " settled" : ""}" style="--k:.09">${piecesFor(seed, 0).map(p =>
    `<span style="transform-origin:${p.origin};--ex:${p.ex};--ey:${p.ey};--er:${p.er};--ez:${p.ez}"><em style="transform-origin:${p.origin};--fy:${p.fy};--fr:${p.fr};animation-duration:${p.fdur};animation-delay:${p.fdelay}">`
    + `<i style="background-image:url(&quot;${attr(src)}&quot;);clip-path:${p.clip}"></i></em></span>`).join("")}</span>`;
}

export function doomState(deadline, now = new Date()) {
  const left = daysUntil(deadline, now);
  const level = crackLevel(left, now);
  if (level <= 0) return null;
  const gloom = gloomLevel(left, now);
  return { level, gloom, key: `${level >= 1 ? "x" : (level * 40).toFixed(0)}:${(gloom * 20).toFixed(0)}` };
}

export function doomPosterHtml(seed, src, st) {
  const eyes = st.gloom > 0.25 || st.level >= 1
    ? `<span class="kc-eyes${st.level >= 1 ? " red" : ""}" style="left:${(20 + (rng(seed)() * 50)).toFixed(0)}%"><i></i><i></i></span>` : "";
  if (st.level >= 1) return `<img class="kc-ghost" src="${attr(src)}" alt="" loading="lazy">${piecesHtml(seed, src)}${eyes}`;
  return `<img src="${attr(src)}" alt="" loading="lazy">${crackSvgHtml(seed, st.level)}${chipsHtml(seed, st.level, src)}${eyes}`;
}

export function doomCardStyle(st) {
  return `--gloom:${st.gloom.toFixed(3)};--doom:${st.level.toFixed(3)};--beat:${(1.9 - st.level * 0.9).toFixed(2)}s`;
}

export function deadFxHtml(seed, { veins: nVeins = 0, drips: nDrips = 4 } = {}) {
  const r = rng(`${seed}:dead`);
  const veins = [];
  for (let v = 0; v < nVeins; v++) {
    let x = 18, y = 20 + r() * 60;
    let d = `M${x} ${y.toFixed(1)}`;
    const reach = 45 + r() * 50;
    while (x < reach) {
      x += 4 + r() * 7;
      y = Math.min(96, Math.max(4, y + (r() - 0.5) * 18));
      d += ` L${x.toFixed(1)} ${y.toFixed(1)}`;
    }
    veins.push(`<path d="${d}" style="--vd:${(r() * 2).toFixed(2)}s"/>`);
  }
  const drips = Array.from({ length: nDrips }, () =>
    `<b style="left:${(22 + r() * 72).toFixed(1)}%;--dh:${(6 + r() * 14).toFixed(0)}px;--dd:${(5 + r() * 6).toFixed(1)}s;--dl:${(-r() * 8).toFixed(1)}s"></b>`).join("");
  return `<i class="kc-dead-fx" aria-hidden="true"><svg viewBox="0 0 100 100" preserveAspectRatio="none">${veins.join("")}</svg>${drips}`
    + `<span class="kc-eyes red kc-lurk" style="left:${(80 + r() * 10).toFixed(0)}%;--ld:${(-r() * 9).toFixed(1)}s"><i></i><i></i></span></i>`;
}

export function btnCrackHtml(seed) {
  const r = rng(`${seed}:btn`);
  const W = 160, H = 40;
  const cx = W * (0.82 + r() * 0.1), cy = H * (0.3 + r() * 0.4);
  const rays = [];
  const n = 5 + Math.floor(r() * 3);
  for (let k = 0; k < n; k++) {
    const a = (k / n) * Math.PI * 2 + r() * 0.6;
    let x = cx, y = cy, d = `M${x.toFixed(1)} ${y.toFixed(1)}`;
    const len = 40 + r() * 110;
    for (let t = 0; t < len; t += 7 + r() * 9) {
      const aa = a + (r() - 0.5) * 0.7;
      x += Math.cos(aa) * 8; y += Math.sin(aa) * 8 * 0.6;
      d += ` L${x.toFixed(1)} ${y.toFixed(1)}`;
    }
    rays.push(d);
  }
  const ring = [];
  for (let k = 0; k < 4; k++) {
    const a0 = r() * Math.PI * 2, a1 = a0 + 0.5 + r() * 0.8, rr = 7 + r() * 6;
    const p = a => `${(cx + Math.cos(a) * rr * 1.6).toFixed(1)} ${(cy + Math.sin(a) * rr * 0.7).toFixed(1)}`;
    ring.push(`M${p(a0)} L${p((a0 + a1) / 2)} L${p(a1)}`);
  }
  const d = [...rays, ...ring].join(" ");
  const chip = `M${W} 0 L${W} ${(H * (0.35 + r() * 0.2)).toFixed(0)} L${(W - 8 - r() * 8).toFixed(0)} 0Z`;
  return `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none"><path class="chip" d="${chip}"/><path class="dk" d="${d}"/><path class="lt" d="${d}"/>`
    + `</svg>`;
}

// Трещины по всей карточке: просрочка 3+ дня, карточка выглядит «брошенной». Координаты 0..100 по обеим осям.
export function shatterHtml(seed) {
  const r = rng(`${seed}:shatter`);
  const cx = 18 + r() * 64, cy = 25 + r() * 50;
  const paths = [];
  const n = 5 + Math.floor(r() * 3);
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2 + r() * 0.6;
    let x = cx, y = cy, ang = a;
    const pts = [[x, y]];
    for (let k = 0; k < 9 && x > -2 && x < 102 && y > -2 && y < 102; k++) {
      ang += (r() - 0.5) * 0.7;
      const step = 6 + r() * 9;
      x += Math.cos(ang) * step; y += Math.sin(ang) * step * 0.55;
      pts.push([x, y]);
      if (r() < 0.25) {
        const b = ang + (r() < 0.5 ? 1 : -1) * (0.5 + r() * 0.6);
        paths.push(d([[x, y], [x + Math.cos(b) * (5 + r() * 8), y + Math.sin(b) * (4 + r() * 5)]]));
      }
    }
    paths.unshift(d(pts));
  }
  const ring = [];
  for (let i = 0; i < 7; i++) {
    const a = (i / 7) * Math.PI * 2, rr = 4 + r() * 3;
    ring.push([cx + Math.cos(a) * rr * 1.6, cy + Math.sin(a) * rr]);
  }
  ring.push(ring[0]);
  paths.push(d(ring));
  return `<span class="kc-shatter" aria-hidden="true"><svg viewBox="0 0 100 100" preserveAspectRatio="none">${paths.map(p => `<path d="${p}"/>`).join("")}</svg></span>`;
}
