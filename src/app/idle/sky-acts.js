const KIND = { plane: 1, star: 4, storm: 5, birds: 6, lanterns: 7, bats: 8, aurora: 9, pigeons: 10 };
const LONG = { plane: 110, star: 1.1, storm: 26, birds: 42, lanterns: 58, bats: 13, aurora: 40, pigeons: 17 };
const NIGHT = {
  winter: { aurora: 4, plane: 2, star: 3 },
  spring: { lanterns: 4, plane: 3, star: 3 },
  summer: { plane: 3, star: 4 },
  autumn: { birds: 3, plane: 3, star: 3 },
  halloween: { bats: 5, plane: 2, star: 2 },
};
const DAY = {
  winter: { plane: 4, pigeons: 4, birds: 1 },
  spring: { plane: 3, birds: 3, pigeons: 5 },
  summer: { plane: 4, birds: 2, pigeons: 5 },
  autumn: { birds: 5, pigeons: 4, plane: 3 },
  halloween: { bats: 4, birds: 2, plane: 2 },
};
const DUSK = {
  winter: { plane: 4, pigeons: 2, birds: 2 },
  spring: { lanterns: 2, plane: 3, birds: 3, pigeons: 2 },
  summer: { plane: 4, birds: 4, pigeons: 2 },
  autumn: { birds: 6, plane: 3 },
  halloween: { bats: 6, plane: 2 },
};
const TABLE = { day: DAY, dusk: DUSK, night: NIGHT };
const REST = [6, 16];
const CROSS = 52;
const SHEET = [3072, 768];
const CELL = { pigeon: [0, 0, 192], dove: [0, 192, 192], goose: [0, 384, 128], bat: [0, 512, 128], lantern: [1024, 640, 128] };
const SIZE = 16;

export const SLOTS = 3;

export function skyActs(season) {
  const slots = Array(SLOTS).fill(null);
  let next = null, last = "", calm = 0, strikes = [], lit = { flash: 0, bolt: [0, 0, 0, 0] };
  const pick = table => {
    const list = Object.entries(table).filter(([name]) => name !== last && !slots.some(s => s?.name === name));
    let roll = Math.random() * list.reduce((sum, [, w]) => sum + w, 0);
    return (list.find(([, w]) => (roll -= w) < 0) || list[0])?.[0];
  };
  return {
    strike: () => lit,
    step(time, mood, wet) {
      slots.forEach((s, i) => { if (s && time - s.from > LONG[s.name]) slots[i] = null; });
      next ??= time + 3;
      if (time >= next) {
        const free = slots.indexOf(null), name = free < 0 ? null : pick(TABLE[mood][season]);
        if (name) { slots[free] = { name, from: time, seed: Math.random() }; last = name; }
        next = time + REST[0] + Math.random() * (REST[1] - REST[0]);
      }
      if (season === "summer" && wet > 0.55 && time > calm) {
        calm = time + 60; strikes = [];
        for (let at = time + 1.5; at < time + 25; at += 2.2 + Math.random() * 5.5) strikes.push({ at, x: Math.random() * 0.84 - 0.42, seed: Math.random() * 50, down: Math.random() < 0.72, pulses: [0, 0.07 + Math.random() * 0.05, 0.19 + Math.random() * 0.1, 0.36 + Math.random() * 0.2] });
      }
      strikes = strikes.filter(s => time - s.at < 1.2);
      const now = strikes.find(s => time >= s.at);
      if (now) {
        const age = time - now.at, glow = now.pulses.reduce((sum, p, i) => sum + (age >= p ? [0.55, 1, 0.7, 0.45][i] * Math.exp(-(age - p) * 15) : 0), 0);
        lit = { flash: Math.min(1, glow) * (now.down ? 0.8 : 0.4), bolt: [now.x, now.seed, Math.min(1.2, glow), now.down ? age : -1] };
      } else if (lit.flash) lit = { flash: 0, bolt: [0, 0, 0, 0] };
      return slots.flatMap(s => s ? [KIND[s.name], time - s.from, s.seed, LONG[s.name]] : [0, 0, 0, 1]);
    },
  };
}

const rnd = (a, b) => { const v = Math.sin(a * 127.1 + b * 311.7) * 43758.5453; return v - Math.floor(v); };
const step = (a, b, x) => { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

export function skyLife() {
  const far = [], near = [];
  function put(list, x, y, w, h, cell, frame, { alpha = 1, kind = 0, turn = 0, haze = 0 } = {}) {
    const [cx, cy, size] = cell || [0, 0, 0];
    list.push(x, y, w, h, cx / SHEET[0], cy / SHEET[1], size / SHEET[0], size / SHEET[1], frame, alpha, kind, turn, haze, 0, 0, 0);
  }
  function geese(t, seed, wide, dark) {
    const way = seed < 0.5 ? 1 : -1, k = t / LONG.birds, size = 0.036, haze = 0.34;
    const lx = way * ((wide + 0.3) * (2 * k - 1)), ly = 0.13 + 0.17 * rnd(seed, 1) + 0.035 * k;
    for (let i = 0; i < 13; i++) {
      const row = Math.floor((i + 1) / 2), side = i % 2 ? -1 : 1, r1 = rnd(i, seed), r2 = rnd(i + 20, seed);
      const x = lx - way * row * (0.026 + 0.004 * r1) + 0.0035 * Math.sin(t * 0.37 + i * 2.1), y = ly + side * row * 0.0088 + 0.0026 * Math.sin(t * 0.8 + i * 1.7) + 0.002 * (r2 - 0.5);
      put(far, x, y, way * size, size, CELL.goose, t * (2.25 + 0.25 * r1) - row * 0.16 + r2 * 0.35, { haze: haze + 0.1 * dark });
    }
  }
  function bats(t, seed, wide) {
    const way = seed < 0.5 ? 1 : -1;
    for (let i = 0; i < 26; i++) {
      const r1 = rnd(i, seed * 31), r2 = rnd(i + 9, seed), go = t * (0.13 + 0.07 * r1) - 0.5 * r2;
      if (go <= 0) continue;
      const size = 0.018 + 0.034 * r1 * r1, x = way * (go - wide * 0.55) + 0.02 * Math.sin(t * 2.3 + i * 5), y = -0.02 + 0.33 * go * (0.4 + r2) + 0.05 * Math.sin(t * (1.7 + r1) + i) + 0.1 * r1;
      put(far, x, y, way * size, size, CELL.bat, t * (5 + 2.5 * r2) + r1 * 7, { alpha: step(0, 0.06, go), turn: way * 0.25 * Math.cos(t * (1.7 + r1) + i), haze: 0.16 * (1 - r1) });
    }
  }
  function lanterns(t, seed, wide) {
    for (let i = 0; i < 18; i++) {
      const s = rnd(i, seed * 17), z = 0.45 + 0.95 * rnd(i + 4, seed), up = t * 0.0125 * z - 0.13 * rnd(i, 3);
      if (up <= 0) continue;
      const x = (-0.95 + 1.9 * s) * wide + 0.016 * Math.sin(t * 0.21 + i) * z + t * 0.0021 * z, y = -0.085 + up, size = 0.0235 * z;
      const flame = 0.86 + 0.09 * Math.sin(t * (5 + s * 4) + i * 3) + 0.05 * Math.sin(t * 13.7 + i), fade = step(0.62, 0.42, up) * step(1, 0.93, t / LONG.lanterns);
      put(far, x, y - size * 0.15, size * 5.2, size * 5.2, null, 0, { alpha: 0.30 * flame * fade, kind: 2 });
      put(far, x, y, size, size, CELL.lantern, up > 0.16 ? 1 : 0, { alpha: fade, kind: 1, turn: 0.07 * Math.sin(t * 0.7 + i * 2), haze: flame });
    }
  }
  function pigeons(t, seed, view) {
    const way = seed < 0.5 ? 1 : -1, count = 9 + Math.floor(rnd(seed, 5) * 5), white = 1 + Math.floor(rnd(seed, 8) * 3);
    for (const [from, dir, depth, base, climb, speed] of [[0, way, 10.5, 3.5, 0.9, 4.4], [8.2, -way, 16.5, 5.6, 0.5, 5.2]]) {
      const at = t - from, reach = depth * view.half * view.aspect + 3.4;
      if (at < 0 || at * speed > reach * 2 + 3) continue;
      for (let i = 0; i < count; i++) {
        const r1 = rnd(i, seed), r2 = rnd(i + 30, seed), r3 = rnd(i + 60, seed);
        const x = dir * (at * speed - reach + (r1 - 0.7) * 3.1 + 0.16 * Math.sin(at * 0.9 + i * 2)), z = 6 - depth - (r2 - 0.5) * 3.2, go = at * speed / (reach * 2);
        const y = base + climb * Math.sin(go * Math.PI) + (r3 - 0.5) * 1.5 + 0.11 * Math.sin(at * 1.6 + i * 1.3), [sx, sy, unit] = view.project(x, y, z), size = 0.92 * unit;
        const beat = at * (5.0 + 0.7 * r2) + r1 * 10, run = beat % 11, frame = (run < 7.5 + 2 * r3 ? run : 0) + 0.19;
        put(near, sx, sy, dir * size, size, i < white ? CELL.dove : CELL.pigeon, frame, { turn: dir * (0.05 + 0.16 * Math.cos(go * Math.PI) * climb), haze: 0.04 + 0.05 * (depth > 12) });
        const ground = view.shade(x, y, z);
        if (ground) put(near, ground[0], ground[1], 0.40 * ground[2], 0.11 * ground[2], null, 0, { alpha: 0.13, kind: 3 });
      }
    }
  }
  return {
    size: SIZE,
    step(acts, view, night) {
      far.length = near.length = 0;
      const wide = view.aspect * 0.5;
      for (let i = 0; i < acts.length; i += 4) {
        const [kind, t, seed] = [acts[i], acts[i + 1], acts[i + 2]];
        if (kind === KIND.birds) geese(t, seed, wide, night);
        else if (kind === KIND.bats) bats(t, seed, wide);
        else if (kind === KIND.lanterns && night > 0.02) lanterns(t, seed, wide);
        else if (kind === KIND.pigeons) pigeons(t, seed, view);
      }
      return { far, near };
    },
  };
}

export const LIFE_GLSL = `
const vec2 SHEET = vec2(${SHEET[0]}.0, ${SHEET[1]}.0);
vec4 cellAt(sampler2D sheet, vec4 cell, vec2 uv, float px) {
  vec2 e = 0.75 / (cell.zw * SHEET);
  return textureLod(sheet, cell.xy + clamp(uv, e, 1.0 - e) * cell.zw, clamp(log2(cell.z * SHEET.x * px) - 0.35, 0.0, 4.0)) * step(max(abs(uv.x - 0.5), abs(uv.y - 0.5)), 0.5);
}`;

export const SPRITE_VS = `#version 300 es
in vec4 aAt, aCell, aMore, aRest;
uniform float uAspect;
out vec2 vUv;
flat out vec4 vCell, vMore;
flat out float vHaze, vPx;
uniform vec2 uRes;
void main() {
  vec2 q = vec2(gl_VertexID & 1, gl_VertexID >> 1) - 0.5, p = q * abs(aAt.zw);
  float c = cos(aMore.w), s = sin(aMore.w);
  p = vec2(p.x * c - p.y * s, p.x * s + p.y * c) + aAt.xy;
  vUv = vec2(aAt.z < 0.0 ? 0.5 - q.x : 0.5 + q.x, 0.5 - q.y);
  vCell = aCell; vMore = aMore; vHaze = aRest.x; vPx = 1.0 / (abs(aAt.z) * uRes.y);
  gl_Position = vec4(p.x * 2.0 / uAspect, p.y * 2.0, 0.0, 1.0);
}`;

export const spriteFs = common => `#version 300 es
precision highp float;
in vec2 vUv;
flat in vec4 vCell, vMore;
flat in float vHaze, vPx;
out vec4 o;
uniform float uNight, uLit, uWet, uBehind;
uniform vec2 uFit, uRes;
uniform vec3 uHazeDay, uHazeGold, uHazeNight, uCloudTint;
uniform sampler2D uSheet, uSnowA, uSnowB;
${common}
${LIFE_GLSL}
void main() {
  float r = length(vUv - 0.5) * 2.0;
  vec4 c;
  float late = max(uNight, uGold * 0.7);
  if (vMore.z > 2.5) { float a = exp(-r * r * 3.2) * smoothstep(1.0, 0.7, r) * vMore.y * (1.0 - late) * (1.0 - uWet); c = vec4(vec3(0.10, 0.14, 0.24) * a, a); }
  else if (vMore.z > 1.5) { float g = pow(max(1.0 - r, 0.0), 2.6) * vMore.y * late; c = vec4(vec3(1.0, 0.44, 0.13) * g, 0.0); }
  else if (vMore.z > 0.5) { c = cellAt(uSheet, vec4(vCell.xy + vec2(vCell.z * vMore.x, 0.0), vCell.zw), vUv, vPx) * vMore.y; c.rgb *= 1.18 * vHaze * mix(0.75, 1.0, late); }
  else {
    float f = fract(vMore.x) * 16.0, k = floor(f);
    c = mix(cellAt(uSheet, vec4(vCell.xy + vec2(vCell.z * k, 0.0), vCell.zw), vUv, vPx), cellAt(uSheet, vec4(vCell.xy + vec2(vCell.z * mod(k + 1.0, 16.0), 0.0), vCell.zw), vUv, vPx), smoothstep(0.25, 0.75, f - k)) * vMore.y;
    c.rgb *= tri(uCloudTint * 1.12, vec3(0.80, 0.56, 0.46), vec3(0.15, 0.20, 0.34) * (0.55 + 0.75 * uLit), uNight) * mix(1.0, 0.72, uWet);
    c.rgb = mix(c.rgb, tri(uHazeDay, uHazeGold, uHazeNight, uNight) * c.a, vHaze);
  }
  if (uBehind > 0.5) c *= 1.0 - pair(uSnowA, uSnowB, plate(gl_FragCoord.xy / uRes, uFit), uMix).a;
  o = c;
}`;

export const ACTS_GLSL = `
uniform vec4 uAct[${SLOTS}];
uniform sampler2D uSheet;
${LIFE_GLSL}
vec3 lamp(vec2 p, vec2 at, float r, vec3 tint) { float d = length(p - at); return tint * (smoothstep(r, r * 0.3, d) + 0.20 * exp(-d / (r * 2.4))); }
float plume(float y, float along, float age, float grow, float seed, out float body) {
  float puff = fbm(vec2(along * 96.0 + seed * 31.0, y * 135.0 - age * 0.05 + seed)), lump = noise(vec2(along * 62.0 + seed * 17.0, 4.0 + age * 0.03));
  float old = smoothstep(1.5, 14.0, age), edge = grow * mix(1.0, 0.62 + 1.05 * lump, old), r = abs(y) / edge;
  body = clamp(0.5 + 0.55 * y / edge + (puff - 0.47) * 1.5, 0.0, 1.0);
  return exp(-r * r * 1.1) * mix(1.0, smoothstep(0.10 + 0.40 * clamp(r, 0.0, 1.3), 0.42 + 0.34 * clamp(r, 0.0, 1.3), puff + 0.12), old * 0.92);
}
float px(vec2 sp) { return fwidth(sp.y); }
void plane(vec4 a, vec2 sp, float h, inout vec3 c, float px) {
  const float W = 0.066;
  float t = a.y, side = a.z < 0.5 ? 1.0 : -1.0, wide = uAspect * 0.5, speed = (2.0 * wide + 0.24) / ${CROSS}.0;
  float slope = 0.030 + 0.05 * fract(a.z * 5.7), high = 0.225 + 0.12 * fract(a.z * 7.3);
  vec2 dir = normalize(vec2(1.0, slope)), start = vec2(-wide - 0.12, high), rel = vec2(sp.x * side, sp.y) - start;
  float gone = t * speed, along = dot(rel, dir), off = dot(rel, vec2(-dir.y, dir.x)), back = gone - along;
  if (back > 0.02 && along > -0.2 && abs(off) < 0.09) {
    float age = back / speed, grow = max(0.00085 + 0.00062 * pow(age, 0.78), px * 0.75);
    float sway = (noise(vec2(along * 11.0, 3.0 + a.z * 9.0)) - 0.5) * 0.0065 * smoothstep(4.0, 40.0, age), kink = 0.0030 * smoothstep(6.0, 34.0, age);
    float y = off + 0.065 * W + 0.00016 * age + sway, gap = 0.0816 * W, b1, b2;
    float k1 = (noise(vec2(along * 40.0, 7.0)) - 0.5) * kink, k2 = (noise(vec2(along * 40.0, 17.0)) - 0.5) * kink;
    float d1 = plume(y - gap - k1, along, age, grow, 1.0 + a.z, b1), d2 = plume(y + gap - k2, along, age, grow, 3.0 + a.z, b2);
    float dens = 1.0 - (1.0 - d1) * (1.0 - d2), body = (b1 * d1 + b2 * d2) / max(d1 + d2, 0.001);
    dens *= smoothstep(0.62 * W, 1.35 * W, back) * exp(-max(age - 6.0, 0.0) / 34.0) * smoothstep(-0.2, 0.05, along) * mix(0.96, 0.74, smoothstep(3.0, 30.0, age));
    vec3 day = mix(vec3(0.66, 0.75, 0.87), vec3(1.0, 0.995, 0.98), smoothstep(0.12, 0.72, body)) + 0.10 * exp(-length(sp - uSun) * 3.0), glow = mix(vec3(0.60, 0.42, 0.48), vec3(1.0, 0.74, 0.52), smoothstep(0.12, 0.72, body)), night = vec3(0.24, 0.30, 0.44) * (0.25 + 0.75 * uLit) * (0.35 + 0.65 * exp(-length(sp - uMoon) * 2.2)) * (0.7 + 0.5 * body);
    c = mix(c, tri(day, glow, night, uNight), clamp(dens, 0.0, 1.0) * mix(1.0, 0.5, uNight));
  }
  vec2 q = vec2(along - gone, off + 0.0012 * sin(t * 0.5) * W) / W;
  q = vec2(q.x * 0.9916 - q.y * 0.1296, q.x * 0.1296 + q.y * 0.9916);
  if (abs(q.x) < 0.5 && abs(q.y) < 0.25) {
    vec2 uv = vec2(side > 0.0 ? q.x + 0.5 : 0.5 - q.x, 0.5 - q.y * 2.0);
    vec4 s = cellAt(uSheet, (side > 0.0 ? vec4(2048.0, 384.0, 512.0, 256.0) : vec4(2560.0, 384.0, 512.0, 256.0)) / SHEET.xyxy, uv, px / W);
    float lum = dot(s.rgb, vec3(0.3, 0.59, 0.11)) / max(s.a, 0.01), air = mix(0.46, 0.14, smoothstep(0.30, 0.86, lum)) + 0.10 * (1.0 - h);
    float spark = exp(-pow((q.x - 0.16) / 0.10, 2.0)) * exp(-pow((sp.x - uSun.x - 0.30) / 0.09, 2.0)) * smoothstep(0.45, 0.80, lum);
    vec3 lit = mix(s.rgb * vec3(1.06, 1.05, 1.03), c * s.a * 1.06, air) * mix(vec3(1.0), vec3(1.08, 0.80, 0.66), uGold) + s.a * spark * vec3(0.55, 0.50, 0.42), moon = mix(s.rgb * vec3(0.075, 0.095, 0.16) * (0.45 + 0.8 * uLit), c * s.a, 0.30);
    c = c * (1.0 - s.a) + mix(lit, moon, uNight);
  }
  float late = max(uNight, uGold * 0.55);
  if (late > 0.01 && abs(q.x) < 0.8 && abs(q.y) < 0.6) {
    float beat = fract(t * 0.82), pulse = step(beat, 0.05) + step(abs(beat - 0.15), 0.025), red = smoothstep(0.86, 0.90, fract(t * 0.82 + 0.45)), r = max(0.016, px * 1.1 / W);
    vec2 a0 = vec2(-0.264, -0.043), a1 = vec2(0.264, 0.060);
    float k = clamp((q.x - a0.x) / (a1.x - a0.x), 0.0, 1.0), row = smoothstep(max(0.0065, px * 0.7 / W), 0.0, abs(q.y - mix(a0.y, a1.y, k))) * step(0.002, k) * step(k, 0.998) * step(0.09, abs(k - 0.42)) * (0.45 + 0.55 * step(0.35, fract(k * 40.0)) * step(0.25, hash(vec2(floor(k * 40.0), 3.0))));
    vec3 green = vec3(0.10, 0.75, 0.30), ruby = vec3(0.85, 0.08, 0.05);
    c += late * (row * vec3(0.55, 0.43, 0.26) + lamp(q, vec2(-0.200, 0.215), r, side > 0.0 ? green : ruby) + lamp(q, vec2(0.012, -0.222), r, side > 0.0 ? ruby : green) + (lamp(q, vec2(-0.208, 0.211), r * 1.5, vec3(1.0)) + lamp(q, vec2(0.004, -0.220), r * 1.5, vec3(1.0))) * pulse + lamp(q, vec2(-0.386, -0.081), r, vec3(0.65)) + lamp(q, vec2(0.027, -0.060), r * 1.3, vec3(0.95, 0.10, 0.06)) * red);
  }
}
void act(vec4 a, vec2 sp, float h, inout vec3 c, float px) {
  if (a.x < 0.5) return;
  float t = a.y, k = t / a.w, side = a.z < 0.5 ? 1.0 : -1.0, wide = uAspect * 0.5, dark = uNight;
  if (a.x < 1.5) plane(a, sp, h, c, px);
  else if (a.x > 3.5 && a.x < 4.5) {
    float fall = 0.55 + 0.35 * fract(a.z * 6.1), go = t * (0.72 - 0.16 * k);
    vec2 from = vec2(mix(-0.7, 0.5, fract(a.z * 9.7)) * wide, 0.30 + 0.17 * fract(a.z * 3.3)), dir = normalize(vec2(side, -fall)), q = sp - from - dir * go;
    float along = -dot(q, dir), off = abs(dot(q, vec2(-dir.y, dir.x))), len = min(go, 0.20), u = along / max(len, 0.001);
    float burn = smoothstep(0.0, 0.18, k) * smoothstep(1.0, 0.62, k) * (0.65 + 0.9 * smoothstep(0.40, 0.55, k) * smoothstep(0.70, 0.58, k)), width = max(px * 0.75, 0.0013 * (1.0 - 0.8 * u));
    float tail = step(0.0, along) * step(u, 1.0) * pow(1.0 - clamp(u, 0.0, 1.0), 1.9) * exp(-off * off / (width * width));
    c += dark * burn * (tail * mix(vec3(0.95, 0.98, 1.0), vec3(0.42, 0.80, 0.62), smoothstep(0.03, 0.40, u)) + vec3(0.9, 0.95, 1.0) * exp(-dot(q, q) / (2.4e-6 + px * px)) + vec3(0.10, 0.14, 0.18) * exp(-length(q) * 150.0));
  } else if (a.x > 8.5 && a.x < 9.5) {
    float x = sp.x * 1.6 + 0.35 * fbm(vec2(sp.x * 2.0 + a.z * 9.0, t * 0.05)), fold = fbm(vec2(x * 3.2 + t * 0.03, t * 0.06 + a.z * 5.0)), ray = 0.55 + 0.45 * noise(vec2(x * 46.0 + fold * 9.0, t * 0.35));
    float base = 0.10 + 0.13 * fold + 0.05 * sin(x * 2.6 + t * 0.07), y = sp.y - base, veil = smoothstep(0.0, 0.025, y) * exp(-max(y, 0.0) * 6.5) * ray * smoothstep(0.30, 0.62, fold + 0.12);
    c += dark * smoothstep(0.022, 0.025, length(sp - uMoon)) * smoothstep(0.0, 0.2, k) * smoothstep(1.0, 0.75, k) * veil * mix(vec3(0.06, 0.42, 0.26), vec3(0.24, 0.12, 0.40), clamp(y * 3.6, 0.0, 1.0));
  }
}
float crack(float y, float seed) {
  float v = 0.0, a = 0.5, f = 9.0;
  for (int i = 0; i < 5; i++) { float g = y * f + seed * 7.3 + float(i) * 13.1, k = floor(g); v += a * (mix(hash(vec2(k, seed)), hash(vec2(k + 1.0, seed)), fract(g)) - 0.5); f *= 2.15; a *= 0.56; }
  return v;
}
float streak(float d, float w, float px) { return smoothstep(w + px, w * 0.3, d) + 0.22 * exp(-d / (w * 5.0)) + 0.05 * exp(-d * 26.0); }
float lightning(vec2 sp, float px) {
  if (uBolt.w < 0.0) return 0.0;
  float top = 0.235, foot = -0.105, y = sp.y, seed = uBolt.y, reach = mix(top, foot, clamp(uBolt.w / 0.05, 0.0, 1.0));
  if (y > top || y < reach) return 0.0;
  float fall = (top - y) / (top - foot), lean = (hash(vec2(seed, 2.0)) - 0.5) * 0.16, at = uBolt.x + lean * fall + crack(y, seed) * 0.115;
  float k = streak(abs(sp.x - at), 0.00125, px);
  for (int i = 0; i < 5; i++) {
    float f = float(i), from = top - (0.05 + 0.24 * hash(vec2(f, seed))), len = 0.05 + 0.10 * hash(vec2(f + 3.0, seed)), go = (from - y) / len;
    if (go < 0.0 || go > 1.0) continue;
    float root = uBolt.x + lean * (top - from) / (top - foot) + crack(from, seed) * 0.115, way = hash(vec2(f + 6.0, seed)) < 0.5 ? -1.0 : 1.0;
    k += 0.55 * (1.0 - go) * streak(abs(sp.x - root - way * (from - y) * (0.55 + 0.9 * hash(vec2(f + 9.0, seed))) - (crack(y * 1.7, seed + f) - crack(from * 1.7, seed + f)) * 0.07), 0.0007, px);
  }
  return k * uBolt.z * smoothstep(top, top - 0.05, y) * 1.5;
}
`;
