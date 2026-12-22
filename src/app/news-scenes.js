const TAU = Math.PI * 2;
const W = "#fff";
const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const step = (t, a, d) => clamp((t - a) / d);
const io = x => (x < .5 ? 4 * x * x * x : 1 - (-2 * x + 2) ** 3 / 2);
const out = x => 1 - (1 - x) ** 3;
const spring = x => (x <= 0 ? 0 : x >= 1 ? 1 : 1 - Math.exp(-6.4 * x) * Math.cos(x * 9.5));
const mix = (a, b, k) => a + (b - a) * k;
const noise = n => { const v = Math.sin(n * 127.1) * 43758.5453; return v - Math.floor(v); };

const at = (c, alpha, fn) => { if (alpha <= 0) return; const was = c.globalAlpha; c.globalAlpha = was * Math.min(1, alpha); fn(); c.globalAlpha = was; };
const box = (c, x, y, w, h, r, fill) => { c.fillStyle = fill; c.beginPath(); c.roundRect(x, y, Math.max(0, w), Math.max(0, h), Math.min(r, Math.max(0, w) / 2, Math.max(0, h) / 2)); c.fill(); };
const ball = (c, x, y, r, fill) => { c.fillStyle = fill; c.beginPath(); c.arc(x, y, Math.max(0, r), 0, TAU); c.fill(); };
const ring = (c, x, y, r, w, ink, a = 0, b = TAU) => { c.strokeStyle = ink; c.lineWidth = w; c.lineCap = "round"; c.beginPath(); c.arc(x, y, r, a, b); c.stroke(); };
const line = (c, pts, w, ink) => { c.strokeStyle = ink; c.lineWidth = w; c.lineCap = "round"; c.lineJoin = "round"; c.beginPath(); pts.forEach(([x, y], i) => (i ? c.lineTo(x, y) : c.moveTo(x, y))); c.stroke(); };
const word = (c, s, x, y, size, fill, weight = 800) => { c.fillStyle = fill; c.font = `${weight} ${size}px "Manrope Variable", sans-serif`; c.textAlign = "center"; c.textBaseline = "middle"; c.fillText(s, x, y); };
const bez = (p, k) => { const q = 1 - k; return [0, 1].map(i => q * q * q * p[0][i] + 3 * q * q * k * p[1][i] + 3 * q * k * k * p[2][i] + k * k * k * p[3][i]); };
const curve = (c, p, k, w, ink) => { if (k > 0) line(c, Array.from({ length: 25 }, (_, i) => bez(p, i / 24 * k)), w, ink); };
const tick = (c, x, y, s, k, w, ink) => {
  if (k <= 0) return;
  const [a, b, d] = [[x - s * .5, y + s * .02], [x - s * .12, y + s * .4], [x + s * .56, y - s * .42]];
  const first = clamp(k / .35);
  line(c, [a, [mix(a[0], b[0], first), mix(a[1], b[1], first)], ...(k > .35 ? [[mix(b[0], d[0], (k - .35) / .65), mix(b[1], d[1], (k - .35) / .65)]] : [])], w, ink);
};

const SHAPE = [[-23, -33], [23, -33], [23, -21.5], [1.5, 33], [-12.5, 33], [8, -20], [-23, -20]];

function seven(c, t, { main, light, tilt = 0 }) {
  const yaw = Math.sin(t * .7) * .22 + tilt;
  c.save();
  c.transform(Math.cos(yaw), Math.sin(yaw) * .1, 0, 1, 0, 0);
  const path = () => { c.beginPath(); SHAPE.forEach(([x, y], i) => (i ? c.lineTo(x, y) : c.moveTo(x, y))); c.closePath(); };
  const deep = Math.sin(yaw) * 11;
  if (Math.abs(deep) > .6) at(c, .3 * step(t, 1.5, .8), () => { c.save(); c.translate(-deep, 1.2); path(); c.fillStyle = main; c.fill(); c.restore(); });
  c.save();
  path();
  c.clip();
  for (let x = -24; x < 24; x += 1.6) {
    const n = noise(x + 40);
    const k = io(step(t, .5 + n * .7, 1.05));
    if (k <= 0) continue;
    const top = mix(34, -34, k);
    const g = c.createLinearGradient(0, -34, 0, 34);
    g.addColorStop(0, W);
    g.addColorStop(.45, light);
    g.addColorStop(1, main);
    c.fillStyle = g;
    c.fillRect(x, top, 1.7, 68);
  }
  const sweep = ((t - 2.4) % 4.2) / 1.1;
  if (t > 2.4 && sweep < 1) at(c, .9, () => { c.fillStyle = W; c.transform(1, 0, -.4, 1, 0, 0); c.fillRect(mix(-52, 46, io(sweep)), -40, 7, 80); });
  c.restore();
  const rain = 1 - step(t, 1.5, .9);
  for (let i = 0; i < 46 && rain > 0; i++) {
    const x = -30 + i * 1.32;
    const y = -58 + ((t * (52 + noise(i) * 44) + noise(i + 9) * 90) % 96);
    for (let j = 0; j < 6; j++) at(c, rain * (1 - j / 6) * .8, () => { if (noise(i * 7 + j + Math.floor(t * 14)) > .3) box(c, x, y - j * 2.3, 1.2, 1.5, .2, j ? main : W); });
  }
  c.restore();
}

function island(c, t, { main, light }) {
  const T = t % 7;
  const grow = spring(step(T, .25, 1)) - io(step(T, 6.2, .6));
  const split = spring(step(T, 3.7, .9)) - io(step(T, 5.5, .5));
  const w = mix(18, 66, grow);
  const h = mix(9, 19, grow);
  const gap = split * 9;
  const left = w - 20 * Math.min(1, Math.max(0, split));
  const x0 = -w / 2 - gap / 2;
  c.scale(1.28, 1.28);
  at(c, .3, () => box(c, x0, -h / 2, left, h, h / 2, main));
  c.strokeStyle = main; c.lineWidth = 1.5; c.beginPath(); c.roundRect(x0, -h / 2, left, h, h / 2); c.stroke();
  const p = step(T, 1.1, 2.4);
  const a = step(T, .7, .4) * (1 - step(T, 6, .3));
  at(c, a, () => {
    const cx = x0 + 10;
    at(c, .3, () => ring(c, cx, 0, 5.4, 1.8, light));
    ring(c, cx, 0, 5.4, 1.9, W, -Math.PI / 2, -Math.PI / 2 + TAU * io(p));
    tick(c, cx, 0, 5.4, step(T, 3.5, .35), 1.7, W);
    for (let i = 0; i < 3; i++) at(c, .85, () => box(c, x0 + 20, -4.6 + i * 4, (left - 28) * (.45 + .5 * noise(i + 3)) * clamp(io(p) * 1.4 - i * .12), 2.1, 1, i ? light : W));
  });
  if (split > .03) {
    const rx = x0 + left + gap;
    at(c, .3 * split, () => box(c, rx, -h / 2, 20, h, h / 2, light));
    at(c, split, () => { ring(c, rx + 10, 0, 4.6, 1.5, W); line(c, [[rx + 10, -2.4], [rx + 10, 0], [rx + 12.2, 1.4]], 1.4, W); });
  }
  for (let i = 0; i < 3; i++) {
    const k = step(T, .7 + i * .55, 1.05);
    if (k <= 0 || k >= 1) continue;
    const s = i % 2 ? 1 : -1;
    const [x, y] = bez([[s * 38, 29 - i * 4], [s * 34, 6], [s * 14, 22], [-8, 2]], io(k));
    const z = mix(1, .25, k);
    at(c, 1 - step(k, .8, .2), () => { box(c, x - 5 * z, y - 6.5 * z, 10 * z, 13 * z, 1.6, light); box(c, x - 3 * z, y - 2 * z, 6 * z, 1.4, .5, "#000"); box(c, x - 3 * z, y + 1.4 * z, 4 * z, 1.4, .5, "#000"); });
  }
}

function queue(c, t, { main, light }) {
  const T = t % 6.6;
  const away = io(step(T, 5.7, .7));
  for (let i = 0; i < 4; i++) {
    const show = spring(step(T, .1 + i * .12, .8));
    const y = -24 + i * 16;
    const at0 = 1 + i * 1.05;
    const k = step(T, at0, .3);
    const x = mix(60, 0, show) - away * 90 * (1 + i * .12);
    const len = [58, 44, 52, 36][i];
    at(c, show, () => {
      c.save();
      c.translate(x, y);
      if (k > 0) box(c, -42, -5, 10, 10, 2.6, main);
      else { c.strokeStyle = light; c.lineWidth = 1.5; c.beginPath(); c.roundRect(-41.4, -4.4, 8.8, 8.8, 2.4); c.stroke(); }
      tick(c, -37, 0, 5.2, k, 1.7, W);
      at(c, k > 0 ? .34 : .85, () => box(c, -25, -2.2, len, 4.4, 2.2, k > 0 ? main : light));
      const s = step(T, at0 + .22, .55);
      if (s > 0) line(c, Array.from({ length: Math.ceil(40 * s) + 1 }, (_, j) => { const q = Math.min(s, j / 40); return [-28 + (len + 6) * q + Math.sin(q * TAU * 2.5) * 3, Math.cos(q * TAU * 2.5) * 3.1 - q]; }), 1.3, W);
      c.restore();
    });
  }
}

function calendar(c, t, { main, light, warn, good }) {
  const T = t % 7.4;
  const cell = 12;
  const X = i => -42 + i * cell;
  const Y = j => -27 + j * cell;
  const drag = mix(2, 5, io(step(T, 2.2, .9))) - mix(0, 1, io(step(T, 4, .5)));
  const over = Math.round(drag);
  for (let i = 0; i < 8; i++) for (let j = 0; j < 5; j++) {
    const k = spring(step(T, .04 * (i + j), .6));
    const busy = i === 5;
    at(c, k * (busy ? .5 : .2), () => box(c, X(i) - 4.6, Y(j) - 4.6, 9.2, 9.2, 2, busy ? warn : main));
  }
  const tokens = [0, 3, 6];
  tokens.forEach((i, n) => {
    const k = spring(step(T, .6 + n * .14, .6));
    if (k > 0) box(c, X(i) - 4.2 * k, Y(0) - 5.4 * k, 8.4 * k, 10.8 * k, 1.8, light);
  });
  for (let n = 0; n < 2; n++) curve(c, [[X(tokens[n]) + 4, Y(0) + 1], [X(tokens[n]) + 12, Y(0) + 9], [X(tokens[n + 1]) - 12, Y(0) + 9], [X(tokens[n + 1]) - 4, Y(0) + 1]], io(step(T, 1.1 + n * .3, .6)), 1.5, W);
  const show = step(T, .7, .4);
  const ends = X(0) - 4.6;
  const tip = X(drag) + 2;
  const tone = T > 2.2 && over === 5 ? warn : T > 4.4 ? good : main;
  at(c, show, () => {
    at(c, .8, () => box(c, ends, Y(2) - 4, tip - ends, 8, 3, tone));
    c.save();
    c.translate(tip, Y(2));
    c.rotate(Math.PI / 4);
    box(c, -3.4, -3.4, 6.8, 6.8, 1, W);
    c.restore();
    at(c, .55, () => box(c, X(1) - 4.6, Y(3) - 3.4, 30, 6.8, 2.6, light));
    at(c, .55, () => box(c, X(2) - 4.6, Y(4) - 3.4, 46, 6.8, 2.6, main));
  });
  if (T > 1.7 && T < 5) {
    const y = Y(2) + 5 + (1 - step(T, 1.7, .4)) * 14 + step(T, 4.7, .3) * 12;
    c.fillStyle = W;
    c.beginPath();
    [[0, 0], [0, 11], [2.8, 8.6], [4.8, 13], [6.8, 12], [4.9, 7.8], [8.4, 7.4]].forEach(([a, b], i) => (i ? c.lineTo(tip + a, y + b) : c.moveTo(tip + a, y + b)));
    c.fill();
  }
}

function messages(c, t, { main, light }) {
  const T = t % 7;
  const rows = [[-1, 44, 0], [1, 34, .9], [-1, 52, 1.8], [1, 40, 2.7]];
  const lift = io(step(T, 1.6, .5)) * 3 + io(step(T, 2.5, .5)) * 3;
  const lens = step(T, 3.9, .3) * (1 - step(T, 6.4, .3));
  rows.forEach(([side, w, a], i) => {
    const k = spring(step(T, a + .45, .7));
    const wait = step(T, a, .15) * (1 - step(T, a + .42, .1));
    const y = -21 + i * 15.5 - lift + 3;
    const x = side < 0 ? -44 : 44 - w;
    if (wait > 0) at(c, wait, () => { for (let d = 0; d < 3; d++) ball(c, (side < 0 ? -39 : 31) + d * 5, y + Math.sin(T * 12 - d * 1.1) * 1.6, 1.5, light); });
    if (k <= 0) return;
    c.save();
    c.translate(side < 0 ? x : x + w, y);
    c.scale(k, k);
    c.translate(side < 0 ? 0 : -w, 0);
    at(c, side < 0 ? .4 : .85, () => box(c, 0, -6, w, 12, 5, side < 0 ? light : main));
    at(c, .95, () => { box(c, 6, -2.6, (w - 12) * .9, 1.7, .8, W); box(c, 6, 1.2, (w - 12) * .55, 1.7, .8, W); });
    c.restore();
  });
  if (lens > 0) {
    const k = io(step(T, 4, 1.7));
    const found = step(T, 5.5, .3);
    const [x, y] = [mix(38, -14, k), mix(-26, 9.5, k) + Math.sin(k * 9) * 5];
    at(c, lens * (.12 + .16 * found), () => ball(c, x, y, 9.4 + found * 2, W));
    at(c, lens, () => { ring(c, x, y, 9.4 + found * 2, 2, W); line(c, [[x + 8, y + 8], [x + 15, y + 15]], 3, W); });
  }
}

function nyaa(c, t, { main, light }) {
  const T = t % 6.8;
  const spots = [[-38, -22], [-42, 9], [0, -29], [42, 9], [38, -22]];
  const ask = step(T, .5, .6);
  spots.forEach(([x, y], i) => {
    const go = step(T, .8 + i * .1, .5);
    const back = [1.7, 2.3, 1.5, 2.9, 2][i];
    const live = step(T, back, .25) * (1 - step(T, 6.2, .4));
    at(c, .3, () => line(c, [[0, 0], [mix(0, x, io(go)), mix(0, y, io(go))]], 1.1, main));
    at(c, .35 + live * .65, () => ball(c, x, y, 5 + live * 1.6 + Math.sin(T * 6 + i) * .4, live ? light : main));
    at(c, live, () => ring(c, x, y, 9, 1.1, W));
    for (let j = 0; j < 3; j++) {
      const k = step(T, back + .1 + j * .3, .75);
      if (k > 0 && k < 1) ball(c, mix(x, 0, io(k)), mix(y, 0, io(k)), 2, W);
    }
  });
  const pulse = 1 + Math.sin(T * 5) * .03;
  ball(c, 0, 0, 11.5 * pulse, "#000");
  ring(c, 0, 0, 11 * pulse, 1.8, W);
  ring(c, -1.4, -1.4, 4, 1.8, light);
  line(c, [[1.6, 1.6], [5, 5]], 2.2, light);
  if (ask > 0 && ask < 1) at(c, 1 - ask, () => ring(c, 0, 0, 11 + ask * 34, 1.3, light));
  for (let i = 0; i < 4; i++) {
    const k = spring(step(T, 2.6 + i * .28, .7)) * (1 - step(T, 6.2, .4));
    at(c, k, () => box(c, -30, 18.5 + i * 5, 60 * k * [1, .84, .92, .66][i], 3, 1.5, i ? main : W));
  }
}

function games(c, t, { main, light }) {
  const words = [["HELLO", "ПРИВЕТ"], ["NYAA~", "МЯУ~"], ["DAMN!", "ЧЁРТ!"]];
  const T = t % 9;
  const n = Math.floor(T / 3);
  const k = T % 3;
  const [from, to] = words[n];
  const turn = step(k, .9, .7);
  at(c, .22, () => box(c, -46, -20, 92, 34, 6, main));
  c.strokeStyle = main; c.lineWidth = 1.4; c.beginPath(); c.roundRect(-46, -20, 92, 34, 6); c.stroke();
  c.fillStyle = main; c.beginPath(); c.moveTo(-28, 13.5); c.lineTo(-33, 25); c.lineTo(-16, 13.5); c.fill();
  const cells = 7;
  for (let i = 0; i < cells; i++) {
    const q = io(clamp(turn * 1.9 - i / cells * .9));
    const x = -42 + i * 12;
    c.save();
    c.beginPath();
    c.rect(x, -20, 12, 34);
    c.clip();
    const s = Math.abs(1 - q * 2);
    c.translate(0, -3);
    c.scale(1, Math.max(.05, s));
    word(c, q < .5 ? from : to, 0, 0, 20, q < .5 ? light : W);
    c.restore();
  }
  const face = step(k, 1.6, .3) * (1 - step(k, 2.8, .2));
  for (let i = 0; i < 3; i++) at(c, i === n ? 1 : .25, () => ball(c, -8 + i * 8, 29, i === n ? 2.4 : 1.6, i === n ? W : main));
  at(c, face, () => [[-49, -25, -54, -30], [49, -25, 54, -30], [0, -26, 0, -33]].forEach(([a, b, d, e]) => line(c, [[a, b], [mix(a, d, face), mix(b, e, face)]], 1.6, W)));
}

function profile(c, t, { main, light }) {
  const spin = t * 1.9;
  const inn = spring(step(t, .1, 1));
  c.save();
  c.translate(mix(-70, -18, inn), 0);
  at(c, .34, () => ball(c, 0, 0, 27, main));
  for (let r = 13; r < 27; r += 3.4) at(c, .5, () => ring(c, 0, 0, r, .8, light));
  at(c, .8, () => { ring(c, 0, 0, 21.5, 5.5, W, spin % TAU, spin % TAU + .42); ring(c, 0, 0, 21.5, 5.5, W, (spin + Math.PI) % TAU, (spin + Math.PI) % TAU + .42); });
  ball(c, 0, 0, 9, main);
  ball(c, Math.cos(spin) * 5, Math.sin(spin) * 5, 1.5, W);
  ball(c, 0, 0, 1.7, "#000");
  const arm = io(step(t, .9, .7));
  line(c, [[30, -26], [mix(33, 24, arm), mix(8, 2, arm)], [mix(30, 17, arm), mix(18, 11, arm)]], 2, W);
  ball(c, 30, -26, 3.4, light);
  c.restore();
  for (let i = 0; i < 3; i++) {
    const k = spring(step(t, 1 + i * .3, .7));
    if (k <= 0) continue;
    const y = -21 + i * 21;
    const yaw = Math.cos(Math.max(0, (t - 2.4 - i * .5) % 5) * 5) * (((t - 2.4 - i * .5) % 5) > 0 && ((t - 2.4 - i * .5) % 5) < 1.25 ? 1 : 0) || 1;
    c.save();
    c.translate(36, y);
    c.scale(k * yaw, k);
    at(c, .5, () => box(c, -9, -8.5, 18, 17, 2, yaw < 0 ? W : light));
    if (yaw > 0) { c.fillStyle = W; c.beginPath(); for (let j = 0; j < 10; j++) { const r = j % 2 ? 2.6 : 6; c.lineTo(Math.sin(j * Math.PI / 5) * r, -Math.cos(j * Math.PI / 5) * r); } c.fill(); }
    c.restore();
  }
}

function factory(c, t, { main, light, good }) {
  const P = 2.2;
  const press = k => { const q = k % P; return q < .5 ? io(step(q, .18, .2)) : 1 - io(step(q, .62, .35)); };
  const move = Math.floor(t / P) + io(step(t % P, 1, 1.05));
  at(c, .5, () => box(c, -50, 14, 100, 5, 2.5, main));
  for (let i = 0; i < 13; i++) at(c, .8, () => ball(c, -52 + ((i * 8.4 + move * 28) % 109), 16.5, 1.3, light));
  for (let i = 0; i < 6; i++) {
    const x = -84 + ((i * 28 + move * 28) % 168);
    if (Math.abs(x) > 52) continue;
    const done = x > 1 || (Math.abs(x) <= 1 && t % P > .4);
    const squash = Math.abs(x) < 1 ? press(t) : 0;
    const h = 15 - squash * 3;
    at(c, done ? .95 : .5, () => box(c, x - 8, 13.6 - h, 16, h, 2, done ? good : light));
    if (done) tick(c, x, 13.6 - h / 2, 6, 1, 1.8, W);
  }
  const y = mix(-20, -8.6, press(t));
  line(c, [[0, -36], [0, y]], 4.6, main);
  box(c, -10, y, 20, 7, 2, W);
  if (t % P > .38 && t % P < .8) at(c, 1 - step(t % P, .38, .42), () => { const k = step(t % P, .38, .42); [-1, 1].forEach(s => line(c, [[s * (12 + k * 4), 4 - k * 3], [s * (17 + k * 9), -k * 8]], 1.5, W)); });
  [[-35, -18, 10, 1], [35, -20, 8, -1.25]].forEach(([x, gy, r, dir]) => {
    const a = move * 1.9 * dir;
    at(c, .6, () => { ring(c, x, gy, r - 2, 3, main); for (let i = 0; i < 8; i++) { const q = a + i * TAU / 8; line(c, [[x + Math.cos(q) * r, gy + Math.sin(q) * r], [x + Math.cos(q) * (r + 2.4), gy + Math.sin(q) * (r + 2.4)]], 2.8, main); } });
    ball(c, x, gy, 2, light);
  });
  for (let i = 0; i < 5; i++) at(c, .35 + .65 * (Math.floor(t * 2) % 5 === i ? 1 : 0), () => box(c, -22 + i * 10, 27, 4, 4, 1, good));
}

function services(c, t, { main, light, good }) {
  const N = [[-42, -12], [-16, -12], [10, -26], [10, 0], [38, -26], [38, 0]];
  const E = [[0, 1], [1, 2], [1, 3], [2, 4], [3, 4], [3, 5]];
  E.forEach(([a, b], i) => {
    const k = io(step(t, .3 + i * .14, .5));
    at(c, .45, () => line(c, [N[a], [mix(N[a][0], N[b][0], k), mix(N[a][1], N[b][1], k)]], 1.2, main));
    for (let j = 0; j < 2; j++) {
      const q = (t * .75 + i * .27 + j * .5) % 1;
      if (t > 1.4) at(c, Math.sin(q * Math.PI), () => ball(c, mix(N[a][0], N[b][0], q), mix(N[a][1], N[b][1], q), 1.7, W));
    }
  });
  N.forEach(([x, y], i) => {
    const k = spring(step(t, .15 + i * .12, .7));
    if (k <= 0) return;
    ball(c, x, y, 7.4 * k, "#000");
    at(c, .55, () => box(c, x - 7 * k, y - 6 * k, 14 * k, 12 * k, 3, main));
    box(c, x - 4 * k, y - 1 * k, 5.4 * k, 2, 1, light);
    ball(c, x + 4 * k, y, 1.5 + (Math.sin(t * 4 + i * 1.7) > .6 ? .6 : 0), good);
  });
  const pts = [];
  const head = (t * 34) % 112 - 56;
  for (let x = -48; x <= 48; x += 1) {
    const q = (((x + 200) % 32) - 16) / 3;
    const y = 24 - (Math.exp(-(q * q)) * 12 - Math.exp(-((q - 1.6) ** 2) * 2) * 6);
    pts.push([x, y]);
  }
  at(c, .28, () => line(c, pts, 1.2, good));
  const lit = pts.filter(([x]) => x < head && x > head - 34);
  if (lit.length > 1) { line(c, lit, 1.8, good); ball(c, ...lit.at(-1), 2.4, W); }
}

function guard(c, t, { main, light, good, warn }) {
  const T = t % 7;
  const a = T * 2.2 - Math.PI / 2;
  const safe = io(step(T, 4.6, .5)) * (1 - step(T, 6.6, .3));
  const dim = 1 - safe;
  at(c, dim, () => {
    [30, 21, 12].forEach(r => at(c, .45, () => ring(c, 0, 0, r, 1, main)));
    for (let i = 0; i < 22; i++) at(c, (1 - i / 22) * .55, () => { c.fillStyle = main; c.beginPath(); c.moveTo(0, 0); c.arc(0, 0, 30, a - (i + 1) * .055, a - i * .055 + .02); c.fill(); });
    line(c, [[0, 0], [Math.cos(a) * 30, Math.sin(a) * 30]], 1.7, W);
    for (let i = 0; i < 9; i++) {
      const [r, q] = [8 + noise(i) * 20, noise(i + 20) * TAU];
      const d = ((a - q) % TAU + TAU) % TAU;
      const bad = i === 4;
      at(c, bad && T > 2.2 ? 1 : Math.exp(-d * .8), () => ball(c, Math.cos(q) * r, Math.sin(q) * r, bad ? 2.5 : 1.8, bad && T > 2.2 && T < 3.8 ? warn : light));
      if (bad && T > 2.2 && T < 4) { const k = io(step(T, 2.2, .5)); at(c, 1 - step(T, 3.7, .3), () => { const s = mix(13, 5, k); [[-1, -1], [1, -1], [1, 1], [-1, 1]].forEach(([x, y]) => line(c, [[Math.cos(q) * r + x * s, Math.sin(q) * r + y * s * .4], [Math.cos(q) * r + x * s, Math.sin(q) * r + y * s], [Math.cos(q) * r + x * s * .4, Math.sin(q) * r + y * s]], 1.5, W)); }); }
    }
  });
  if (safe > 0) {
    const k = spring(step(T, 4.6, .8));
    c.save();
    c.scale(k, k);
    c.beginPath();
    c.moveTo(0, -31); c.bezierCurveTo(9, -25, 17, -23, 25, -22); c.bezierCurveTo(26, 4, 17, 22, 0, 32); c.bezierCurveTo(-17, 22, -26, 4, -25, -22); c.bezierCurveTo(-17, -23, -9, -25, 0, -31);
    at(c, .5 * safe, () => { c.fillStyle = good; c.fill(); });
    at(c, safe, () => { c.strokeStyle = good; c.lineWidth = 2; c.stroke(); tick(c, 0, 0, 24, step(T, 4.95, .4), 4.2, W); });
    c.restore();
  }
}

function finale(c, t, look) {
  c.save();
  c.scale(.82, .82);
  seven(c, t + 1.1, look);
  c.restore();
  for (let i = 0; i < 34; i++) {
    const born = noise(i) * 1.4;
    const k = ((t - .4 - born) % 3.4) / 2.4;
    if (t < .4 + born || k > 1) continue;
    const a = noise(i + 50) * TAU;
    const r = 26 + out(k) * (22 + noise(i + 5) * 22);
    const y = Math.sin(a) * r * .85 + k * k * 14;
    at(c, (1 - k) * (1 - step(y, 12, 9)), () => ball(c, Math.cos(a) * r * 1.25, y, 1.3 + noise(i + 7) * 1.2, [look.main, look.light, W][i % 3]));
  }
}

export const SCENES = { seven, island, queue, calendar, messages, nyaa, games, profile, factory, services, guard, finale };
