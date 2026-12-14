import { dice, shortName, DISPLAY, PIXEL } from "./night-kit.js";

export const GW = 468;
export const GH = 352;
const BOX = { x: 12, y: 40, w: 444, h: 190 };
const NX = 15;
const NY = 9;
const BW = BOX.w / NX;
const BH = BOX.h / NY;
const PADDLE = 324;

export function createGame(x, hooks) {
  let mode = "idle", balls = [], drops = [], sparks = [], bricks = [], all = 1, art = null, name = "", level = 0, lives = 3, px = GW / 2, aim = GW / 2, wide = 0, hold = true, wait = 0, shake = 0, flash = 0, keys = 0;
  const best = () => hooks.best(), { rnd } = dice(9001), noise = Array.from({ length: 6 }, () => {
    const c = document.createElement("canvas");
    c.width = BW;
    c.height = BH;
    const n = c.getContext("2d", { willReadFrequently: true });
    for (let a = 0; a < BW; a += 2) for (let b = 0; b < BH; b += 2) { const v = Math.floor(rnd() * 150 + 40); n.fillStyle = `rgb(${v},${v},${v + 14})`; n.fillRect(a, b, 2, 2); }
    n.fillStyle = "rgba(255,255,255,.35)";
    n.fillRect(0, 0, BW, 1.5);
    n.fillRect(0, 0, 1.5, BH);
    n.fillStyle = "rgba(0,0,0,.5)";
    n.fillRect(0, BH - 1.5, BW, 1.5);
    n.fillRect(BW - 1.5, 0, 1.5, BH);
    return c;
  });
  const text = (s, a, b, size, col, font = PIXEL, align = "center") => { x.font = `${font === PIXEL ? "700 " : ""}${size}px ${font}`; x.textAlign = align; x.textBaseline = "middle"; x.fillStyle = col; x.fillText(s, a, b); };
  const fit = (s, a, b, size, col, max, font) => { do x.font = `${font === DISPLAY ? "" : "700 "}${size}px ${font || PIXEL}`; while (x.measureText(s).width > max && (size -= 1) > 8); text(s, a, b, size, col, font || PIXEL); };
  const cleared = () => mode === "win" ? 100 : Math.round((1 - bricks.filter(b => b.on).length / all) * 100);
  const total = () => level * 100 + cleared();
  const serve = () => { balls = [{ x: px, y: PADDLE - 7, a: 0, b: 0 }]; hold = true; wide = 0; drops = []; };

  function stage() {
    const t = hooks.title(level);
    art = null;
    if (t?.art) {
      const img = t.art, k = Math.max(BOX.w / img.width, BOX.h / img.height), sw = BOX.w / k, sh = BOX.h / k, c = document.createElement("canvas");
      c.width = BOX.w;
      c.height = BOX.h;
      const q = c.getContext("2d", { willReadFrequently: true });
      q.drawImage(img, (img.width - sw) / 2, (img.height - sh) * .16, sw, sh, 0, 0, BOX.w, BOX.h);
      art = c;
    }
    name = t ? shortName(t.t) : "";
    bricks = [];
    for (let r = 0; r < NY; r++) for (let c = 0; c < NX; c++) {
      const gap = level % 3 === 1 ? (r + c) % 5 === 0 : level % 3 === 2 ? Math.abs(c - 7) + Math.abs(r - 4) < 3 : false;
      bricks.push({ c, r, on: !gap, hard: r === 0 || (level > 1 && c % 4 === 0) ? 2 : 1, n: (c * 7 + r * 3) % 6 });
    }
    all = bricks.filter(b => b.on).length;
    serve();
  }
  const start = () => { mode = "play"; level = 0; lives = 3; stage(); hooks.sfx("gamepad"); };
  const launch = () => {
    if (!hold) return;
    hold = false;
    const v = 224 + level * 18;
    balls[0].a = (Math.random() - .5) * v * .8;
    balls[0].b = -v;
    hooks.sfx("drum");
  };
  const burst = (a, b, col) => { for (let i = 0; i < 7; i++) sparks.push({ x: a, y: b, a: (Math.random() - .5) * 150, b: (Math.random() - .7) * 130, t: .5, col }); };

  function hit(k) {
    k.hard--;
    if (k.hard > 0) { hooks.sfx("lock"); return; }
    k.on = false;
    shake = .06;
    const a = BOX.x + (k.c + .5) * BW, b = BOX.y + (k.r + .5) * BH;
    burst(a, b, ["#d7ff3e", "#ff5a1f", "#8fb8ff"][k.n % 3]);
    if (Math.random() < .1) drops.push({ x: a, y: b, k: Math.random() < .55 ? "wide" : "multi" });
    const rest = bricks.filter(q => q.on);
    if (rest.length > 9) return;
    rest.forEach(q => { q.on = false; burst(BOX.x + (q.c + .5) * BW, BOX.y + (q.r + .5) * BH, "#d7ff3e"); });
    mode = "win";
    wait = 3.4;
    drops = [];
    hooks.save(total());
    hooks.sfx("trophy");
  }

  function step(dt) {
    const half = wide > 0 ? 58 : 38, v = 224 + level * 18;
    if (keys) aim = Math.max(0, Math.min(GW, px + keys * 620 * dt));
    px += (Math.max(half + 6, Math.min(GW - half - 6, aim)) - px) * (1 - Math.exp(-dt * 26));
    wide -= dt;
    if (hold) { balls[0].x = px; balls[0].y = PADDLE - 7; }
    else for (const q of balls) {
      const n = Math.ceil(Math.hypot(q.a, q.b) * dt / 5);
      for (let i = 0; i < n; i++) {
        q.x += q.a * dt / n;
        q.y += q.b * dt / n;
        if (q.x < 7) { q.x = 7; q.a = Math.abs(q.a); }
        if (q.x > GW - 7) { q.x = GW - 7; q.a = -Math.abs(q.a); }
        if (q.y < 33) { q.y = 33; q.b = Math.abs(q.b); }
        if (q.b > 0 && q.y > PADDLE - 6 && q.y < PADDLE + 6 && Math.abs(q.x - px) < half + 4) {
          const s = (q.x - px) / half, sp = Math.min(380, Math.hypot(q.a, q.b) * 1.025);
          q.a = Math.sin(s * 1.05) * sp;
          q.b = -Math.max(sp * .42, Math.cos(s * 1.05) * sp);
          q.y = PADDLE - 7;
          hooks.sfx("clock");
        }
        const c = Math.floor((q.x - BOX.x) / BW), r = Math.floor((q.y - BOX.y) / BH), k = c >= 0 && c < NX && r >= 0 && r < NY && bricks[r * NX + c];
        if (!k || !k.on) continue;
        const ox = q.x - q.a * dt / n, pc = Math.floor((ox - BOX.x) / BW);
        if (pc !== c) q.a = -q.a;
        else q.b = -q.b;
        hit(k);
        if (mode !== "play") return;
      }
    }
    if (!hold) {
      balls = balls.filter(q => q.y < GH + 8);
      balls.forEach(q => { const sp = Math.hypot(q.a, q.b); if (sp < v) { q.a *= v / sp; q.b *= v / sp; } if (Math.abs(q.b) < sp * .12) q.b = (q.b < 0 ? -1 : 1) * sp * .2; });
      if (!balls.length) {
        lives--;
        flash = .4;
        hooks.sfx("hammer");
        if (lives > 0) serve();
        else { mode = "over"; wait = .6; hooks.save(total()); }
      }
    }
    drops = drops.filter(d => {
      d.y += dt * 84;
      if (d.y > PADDLE - 8 && d.y < PADDLE + 10 && Math.abs(d.x - px) < half + 8) {
        hooks.sfx("coin");
        if (d.k === "wide") wide = 14;
        else if (balls.length && !hold) balls = balls.concat(balls.slice(0, 3).flatMap(q => [-.5, .5].map(s => ({ x: q.x, y: q.y, a: q.a * Math.cos(s) - q.b * Math.sin(s), b: -Math.abs(q.a * Math.sin(s) + q.b * Math.cos(s)) })))).slice(0, 9);
        return false;
      }
      return d.y < GH;
    });
  }

  function picture(dim) {
    x.fillStyle = "#0b0812";
    x.fillRect(BOX.x, BOX.y, BOX.w, BOX.h);
    if (!art) return;
    x.globalAlpha = dim;
    x.drawImage(art, BOX.x, BOX.y);
    x.globalAlpha = 1;
  }

  function lines(T) {
    x.fillStyle = "rgba(0,0,0,.26)";
    for (let i = 0; i < GH; i += 3) x.fillRect(0, i, GW, 1);
    x.fillStyle = "rgba(255,255,255,.035)";
    x.fillRect(0, (T * 70) % (GH + 80) - 80, GW, 70);
  }

  function attract(T) {
    const phase = Math.floor(T / 5) % 3;
    x.fillStyle = "#07040f";
    x.fillRect(0, 0, GW, GH);
    for (let i = 0; i < 60; i++) { const s = .3 + (i * 37 % 10) / 10; x.fillStyle = `rgba(255,255,255,${.25 + s * .5})`; x.fillRect((i * 97) % GW, (i * 53 + T * 30 * s) % GH, 1.6, 1.6 + s * 2); }
    if (phase === 1) {
      text("РЕЙТИНГ СЕЗОНА", GW / 2, 34, 20, "#d7ff3e", DISPLAY);
      hooks.top().slice(0, 8).forEach((r, i) => {
        const y = 78 + i * 31, on = T % 5 > i * .16;
        if (!on) return;
        const col = ["#ffd24a", "#e9e4f2", "#ff9a5a"][i] || "#8fb8ff";
        text(String(i + 1), 24, y, 24, col);
        x.font = `700 23px ${PIXEL}`;
        let s = r.name;
        while (x.measureText(s).width > GW - 110) s = s.slice(0, -1);
        text(s, 42, y, 23, col, PIXEL, "left");
        text(`${r.likes}`, GW - 16, y, 24, col, PIXEL, "right");
      });
    } else {
      const bob = Math.sin(T * 3) * 4;
      text("ПОМЕХИ", GW / 2, 88 + bob, 46, "#ff3d6e", DISPLAY);
      text("ПОМЕХИ", GW / 2 - 3, 84 + bob, 46, "#f6f2ff", DISPLAY);
      text("РАСЧИСТЬ СИГНАЛ", GW / 2, 130 + bob, 25, "#d7ff3e");
      for (let i = 0; i < 36; i++) { const c = i % 12, r = Math.floor(i / 12); if ((i * 5 + Math.floor(T * 2)) % 9) x.drawImage(noise[i % 6], (GW - 12 * BW) / 2 + c * BW, 158 + r * BH); }
      const bx = 90 + Math.abs(((T * 120) % 576) - 288), by = 236 + Math.abs(Math.sin(T * 4)) * 24;
      x.fillStyle = "#fff";
      x.beginPath();
      x.arc(bx, by, 4, 0, 7);
      x.fill();
      x.fillStyle = "#d7ff3e";
      x.fillRect(bx - 25, 270, 50, 7);
      if (T % 1 < .65) text("ЖМИ И ИГРАЙ", GW / 2, 304, 27, "#ffb444");
    }
    text(`РЕКОРД ${best()}`, GW / 2, 336, 21, "#8d86a8");
  }

  return {
    get mode() { return mode; },
    score: total,
    start() { start(); },
    stop() { if (mode === "play") hooks.save(total()); mode = "idle"; },
    press() {
      if (mode === "play") launch();
      else if (mode === "over" && wait <= 0) start();
      else if (mode === "win" && wait < 2.4) wait = 0;
    },
    steer(k) { aim = k * GW; keys = 0; },
    hold(dir) { keys = dir; if (!dir) aim = px; },
    draw(T, dt) {
      if (mode === "idle") { attract(T); lines(T); return; }
      wait -= dt;
      flash = Math.max(0, flash - dt);
      shake = Math.max(0, shake - dt);
      if (mode === "play") step(dt);
      if (mode === "win" && wait <= 0) { level++; mode = "play"; stage(); }
      sparks = sparks.filter(s => { s.t -= dt; s.x += s.a * dt; s.y += s.b * dt; s.b += 320 * dt; return s.t > 0; });
      x.save();
      if (shake > 0) x.translate((Math.random() - .5) * 4, (Math.random() - .5) * 4);
      x.fillStyle = "#07040f";
      x.fillRect(-6, -6, GW + 12, GH + 12);
      picture(mode === "win" ? 1 : .92);
      bricks.forEach(b => {
        if (!b.on) return;
        const a = BOX.x + b.c * BW, y = BOX.y + b.r * BH;
        x.drawImage(noise[(b.n + Math.floor(T * 9)) % 6], a, y);
        if (b.hard > 1) { x.strokeStyle = "#ff5a1f"; x.lineWidth = 2; x.strokeRect(a + 1.5, y + 1.5, BW - 3, BH - 3); }
      });
      text(`СИГНАЛ ${cleared()}%`, 12, 17, 24, "#d7ff3e", PIXEL, "left");
      for (let i = 0; i < 3; i++) { x.fillStyle = i < lives ? "#ff3d6e" : "#2a2238"; x.fillRect(GW - 22 - i * 18, 9, 12, 14); x.fillRect(GW - 19 - i * 18, 5, 6, 4); }
      x.fillStyle = "#2a2238";
      x.fillRect(0, 29, GW, 2);
      const half = wide > 0 ? 58 : 38;
      x.fillStyle = wide > 0 && wide < 3 && T % .3 < .15 ? "#fff" : "#d7ff3e";
      x.fillRect(px - half, PADDLE, half * 2, 8);
      x.fillStyle = "#ff5a1f";
      x.fillRect(px - half, PADDLE, 6, 8);
      x.fillRect(px + half - 6, PADDLE, 6, 8);
      x.fillStyle = "#fff";
      if (mode === "play") balls.forEach(q => { x.beginPath(); x.arc(q.x, q.y, 4, 0, 7); x.fill(); });
      drops.forEach(d => { x.fillStyle = d.k === "wide" ? "#8a5cff" : "#39ff88"; x.beginPath(); x.roundRect(d.x - 13, d.y - 8, 26, 16, 8); x.fill(); text(d.k === "wide" ? "↔" : "×3", d.x, d.y + 1, 16, "#07040f"); });
      sparks.forEach(s => { x.globalAlpha = Math.min(1, s.t * 3); x.fillStyle = s.col; x.fillRect(s.x - 2, s.y - 2, 4, 4); });
      x.globalAlpha = 1;
      if (flash > 0) { x.fillStyle = `rgba(255,61,110,${flash})`; x.fillRect(0, 0, GW, GH); }
      if (mode === "play" && hold) { text("КЛИК ИЛИ ПРОБЕЛ", GW / 2, 284, 24, "#fff"); text("запустить сигнал", GW / 2, 303, 19, "#8d86a8"); }
      if (mode === "win") {
        x.fillStyle = "rgba(7,4,15,.78)";
        x.fillRect(0, 254, GW, 60);
        fit(name.toUpperCase(), GW / 2, 271, 21, "#f6f2ff", GW - 40, DISPLAY);
        text("СИГНАЛ ЧИСТЫЙ", GW / 2, 298, 28, "#39ff88");
      }
      if (mode === "over") {
        x.fillStyle = "rgba(7,4,15,.82)";
        x.fillRect(0, 110, GW, 122);
        text("ПОТЕРЯ СИГНАЛА", GW / 2, 138, 24, "#ff3d6e", DISPLAY);
        text(`ОЧКИ ${total()}`, GW / 2, 173, 32, "#fff");
        text(total() >= best() && total() ? "НОВЫЙ РЕКОРД" : `РЕКОРД ${best()}`, GW / 2, 200, 22, "#ffb444");
        if (wait <= 0 && T % 1 < .65) text("КЛИК, ЧТОБЫ ЕЩЁ РАЗ", GW / 2, 222, 20, "#8d86a8");
      }
      x.restore();
      lines(T);
    },
  };
}
