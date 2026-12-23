import { LAND } from "./land-data.js";

const FILES = import.meta.glob(["./*.webp", "./*.bin"], { eager: true, query: "?url", import: "default" });
const file = name => FILES[`./${name}`];

const SEASONS = {
  winter: { flake: 1, flakes: 1500, day: [[0.77, 0.85, 0.93], [0.25, 0.45, 0.74]], night: [[0.07, 0.115, 0.23], [0.012, 0.024, 0.07]], cloud: [1, 1, 1], haze: [0.74, 0.79, 0.86], hazeNight: [0.09, 0.13, 0.24], stiff: 46, relax: 0, moon: 0, mist: 0 },
  summer: { flake: 0, flakes: 170, day: [[0.76, 0.86, 0.94], [0.21, 0.44, 0.78]], night: [[0.07, 0.115, 0.23], [0.012, 0.024, 0.07]], cloud: [1.03, 1.01, 0.98], haze: [0.62, 0.72, 0.62], hazeNight: [0.06, 0.1, 0.17], stiff: 34, relax: 7, moon: 0.5, mist: 0 },
  spring: { flake: 2, flakes: 260, day: [[0.84, 0.7, 0.72], [0.33, 0.35, 0.5]], night: [[0.13, 0.1, 0.22], [0.02, 0.02, 0.066]], cloud: [0.88, 0.76, 0.82], haze: [0.72, 0.64, 0.67], hazeNight: [0.09, 0.09, 0.17], stiff: 36, relax: 6, moon: 0.5, mist: 0.4 },
  autumn: { flake: 3, flakes: 210, day: [[0.88, 0.86, 0.82], [0.33, 0.48, 0.7]], night: [[0.08, 0.11, 0.21], [0.014, 0.022, 0.062]], cloud: [1.03, 0.98, 0.92], haze: [0.76, 0.7, 0.58], hazeNight: [0.08, 0.1, 0.17], stiff: 34, relax: 8, moon: 0.5, mist: 0.12 },
  halloween: { flake: 4, flakes: 120, day: [[0.86, 0.62, 0.47], [0.3, 0.27, 0.41]], night: [[0.115, 0.105, 0.22], [0.016, 0.014, 0.05]], cloud: [0.9, 0.72, 0.68], haze: [0.66, 0.5, 0.42], hazeNight: [0.1, 0.09, 0.18], stiff: 34, relax: 8, moon: 0.32, mist: 1 },
};

const EYE = [0, 0.8, 6];
const TARGET = [0, 4.2, -16];
const HALF = Math.tan(Math.PI / 8);
const PLATE = 2.2;
const CLOUD = 3.74;
const CLOUD_CUT = 0.62;
const TRAIL_W = 1024, TRAIL_H = 512, SPREAD = 1.75, NEAR = 2.4, FAR = 30;
const LOG = Math.log(FAR / NEAR);
const HEAL = 75;
const BANDS = 16;
const TUFT = 7;

const angles = (el, az) => { const e = el * Math.PI / 180, a = az * Math.PI / 180; return [Math.sin(a) * Math.cos(e), Math.sin(e), -Math.cos(a) * Math.cos(e)]; };
const SUN = angles(26, -34);
const MOON = angles(19, 16);

function hill(x, z) {
  const ridge = 3.0 * Math.exp(-(((z + 16.0) / 8.5) ** 2));
  const side = 1.0 - 0.18 * Math.min(Math.abs(x) / 22.0, 1.0);
  return ridge * side + 0.35 * Math.sin(x * 0.17 + 0.8) * Math.exp(-(((z + 12.0) / 10.0) ** 2));
}

const HILL = `
float hill(vec2 p) {
  float ridge = 3.0 * exp(-pow((p.y + 16.0) / 8.5, 2.0)), side = 1.0 - 0.18 * clamp(abs(p.x) / 22.0, 0.0, 1.0);
  return ridge * side + 0.35 * sin(p.x * 0.17 + 0.8) * exp(-pow((p.y + 12.0) / 10.0, 2.0));
}`;
const LAMPS = [[-1.7, 0.341, 1.9, 0.364, 0.278], [1.5, 0.332, 2.3, 0.308, 0.248], [-0.3, 0.397, 0.7, 0.36, 0.273], [2.7, 0.422, 0.1, 0.307, 0.256], [-2.9, 0.457, -0.5, 0.34, 0.282], [0.9, 0.472, -1.3, 0.319, 0.244], [-1.3, 0.591, -2.7, 0.322, 0.252]];

const COMMON = `
float hash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p), u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), u.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), u.x), u.y);
}
float fbm(vec2 p) { float v = 0.0, a = 0.5; for (int i = 0; i < 4; i++) { v += a * noise(p); p = p * 2.03 + 7.1; a *= 0.5; } return v; }
vec2 plate(vec2 uv, vec2 fit) { vec2 p = 0.5 + (uv - 0.5) * fit; return vec2(p.x, 1.0 - p.y); }
uniform float uMoonlit;
vec3 dusk(vec3 c, float k) {
  float l = dot(c, vec3(0.3, 0.55, 0.15)), warm = smoothstep(0.12, 0.34, c.r - c.b);
  return mix(c, l * vec3(0.66, 0.86, 1.22), uMoonlit * k * (1.0 - warm * (uMoonlit < 0.4 ? 1.0 : 0.45)));
}
vec4 pair(sampler2D a, sampler2D b, vec2 uv, float k) { return k < 0.004 ? texture(a, uv) : k > 0.996 ? texture(b, uv) : mix(texture(a, uv), texture(b, uv), k); }`;

const FULL_VS = `#version 300 es
out vec2 vUv;
void main() { vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2); vUv = p; gl_Position = vec4(p * 2.0 - 1.0, 0.999, 1.0); }`;

const BACK_FS = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 o;
uniform float uTime, uNight, uAspect, uPhase, uLit;
uniform vec2 uFit, uSun, uMoon;
uniform vec3 uDayLow, uDayTop, uNightLow, uNightTop, uCloudTint;
uniform sampler2D uSnowA, uSnowB, uCloudA, uCloudB;
${COMMON}
void main() {
  vec2 p = plate(vUv, uFit);
  float h = clamp((0.56 - p.y) / 0.56, 0.0, 1.0);
  vec2 sp = (vUv - 0.5) * vec2(uAspect, 1.0);
  float sd = length(sp - uSun), md = length(sp - uMoon);
  vec3 day = mix(uDayLow, uDayTop, pow(h, 0.72));
  float glare = 0.34 * exp(-sd * 3.0) + 0.5 * exp(-sd * 9.0) + 0.9 * exp(-sd * sd * 900.0);
  day = 1.0 - (1.0 - day) * exp(-glare * vec3(2.3, 1.75, 1.15));
  vec3 night = mix(uNightLow, uNightTop, pow(h, 0.6));
  vec2 g = sp * 150.0, cell = floor(g), at = fract(g) - 0.5 - (vec2(hash(cell + 1.7), hash(cell + 5.3)) - 0.5) * 0.7;
  float mag = hash(cell + 9.1), star = step(0.978, hash(cell)) * smoothstep(0.28, 0.0, length(at)) * (0.12 + 0.88 * mag * mag * mag) * (0.8 + 0.2 * sin(uTime * (1.5 + mag * 3.0) + mag * 60.0));
  night += mix(vec3(0.75, 0.84, 1.0), vec3(1.0, 0.9, 0.78), hash(cell + 2.2)) * star * smoothstep(0.02, 0.35, h) * (1.0 - 0.6 * exp(-md * 5.0));
  vec2 q = (sp - uMoon) / 0.023;
  float r2 = dot(q, q);
  night += vec3(0.42, 0.52, 0.75) * uLit * (0.34 * exp(-md * 7.0) + 0.5 * exp(-md * 26.0));
  if (r2 < 1.0) {
    vec3 n = vec3(q, sqrt(1.0 - r2));
    float a = uPhase * 6.2832;
    float lit = smoothstep(-0.06, 0.1, dot(n, vec3(sin(a), 0.0, -cos(a))));
    float maria = smoothstep(0.42, 0.62, fbm(q * 1.5 + 3.0));
    vec3 face = vec3(1.0, 0.98, 0.93) * (1.0 - 0.27 * maria - 0.1 * noise(q * 7.0)) * (0.82 + 0.18 * n.z);
    night = mix(night, mix(night + 0.015, face, lit), smoothstep(1.0, 0.9, r2));
  }
  vec3 c = mix(day, night, uNight);
  float drift = sin(uTime * 0.0022) * 0.17;
  vec2 cu = vec2(0.5 + (p.x - 0.5) * ${(PLATE / CLOUD).toFixed(5)} + drift * (0.75 + 0.25 * h), p.y / ${CLOUD_CUT.toFixed(2)});
  cu += (vec2(fbm(cu * 9.0 + uTime * 0.012), fbm(cu * 9.0 + 40.0 - uTime * 0.01)) - 0.47) * vec2(0.006, 0.012);
  vec4 cl = pair(uCloudA, uCloudB, cu, uNight);
  float low = smoothstep(0.0, 0.16, h);
  cl *= mix(0.55, 1.0, low) * step(cu.y, 1.0);
  float a = cl.a;
  cl.rgb *= uCloudTint;
  cl.rgb *= mix(1.0, 0.34 + 0.75 * uLit * exp(-md * 3.0), uNight);
  cl.rgb += a * (1.0 - a) * mix(vec3(0.5, 0.42, 0.3) * exp(-sd * 3.0), vec3(0.45, 0.55, 0.75) * uLit * exp(-md * 7.0), uNight);
  c = c * (1.0 - a) + cl.rgb;
  vec4 s = pair(uSnowA, uSnowB, p, uNight);
  s.rgb *= mix(1.0, 0.72 + 0.28 * uLit, uNight);
  s.rgb = dusk(s.rgb, uNight);
  c = c * (1.0 - s.a) + s.rgb;
  o = vec4(c + (hash(gl_FragCoord.xy) - 0.5) / 255.0, 1.0);
}`;

const FIELD_VS = `#version 300 es
in vec3 aPos;
uniform mat4 uVP;
out vec2 vXZ;
void main() { vXZ = aPos.xz; gl_Position = uVP * vec4(aPos, 1.0); }`;
const FIELD_FS = `#version 300 es
precision highp float;
in vec2 vXZ;
out vec4 o;
uniform float uTime, uNight, uLit;
uniform vec2 uFit, uRes;
uniform sampler2D uSnowA, uSnowB, uTrail;
${COMMON}
const vec2 STEP = vec2(${(1 / TRAIL_W).toFixed(8)}, ${(1 / TRAIL_H).toFixed(8)});
float deep(vec2 t) { return (texture(uTrail, t).r - 0.50196) * 1.99; }
void main() {
  vec2 p = plate(gl_FragCoord.xy / uRes, uFit);
  vec4 s = pair(uSnowA, uSnowB, p, uNight);
  s.rgb *= mix(1.0, 0.72 + 0.28 * uLit, uNight);
  vec2 r = vec2(vXZ.x, 6.0 - vXZ.y);
  float d = length(r), a = atan(r.x, r.y);
  vec2 t = vec2(a / ${SPREAD.toFixed(2)} + 0.5, log(d / ${NEAR.toFixed(2)}) / ${LOG.toFixed(6)});
  float dn = deep(t);
  float ga = (deep(t + vec2(STEP.x * 1.5, 0)) - deep(t - vec2(STEP.x * 1.5, 0))) / (3.0 * ${(SPREAD / TRAIL_W).toFixed(8)} * d);
  float gd = (deep(t + vec2(0, STEP.y)) - deep(t - vec2(0, STEP.y))) / (2.0 * ${(LOG / TRAIL_H).toFixed(8)} * d);
  vec2 er = vec2(sin(a), -cos(a)), ea = vec2(cos(a), sin(a));
  vec2 grad = (ea * ga + er * gd) * (0.075 + d * 0.004);
  vec3 L = mix(vec3(${SUN.map(v => v.toFixed(4)).join(",")}), vec3(${MOON.map(v => v.toFixed(4)).join(",")}), step(0.5, uNight));
  vec3 n = normalize(vec3(-grad.x, 1.0, -grad.y));
  float lum = clamp(max(dot(n, L), 0.0) / L.y, 0.0, mix(1.9, 1.4, uNight));
  float cut = clamp(-dn, 0.0, 1.0);
  float touched = smoothstep(0.012, 0.05, abs(dn) + 0.05 * length(grad));
  float k = mix(1.0, mix(0.5, 1.0, lum), touched) * (1.0 - 0.13 * cut);
  vec3 base = s.rgb;
  vec3 c = base * mix(vec3(1.0), mix(mix(vec3(0.70, 0.80, 0.93), vec3(0.42, 0.55, 0.74), uNight), vec3(1.0), smoothstep(0.42, 1.0, k)) * mix(1.0, k, 0.3), touched);
  c = mix(c, 1.0 - (1.0 - base) * exp(-(k - 1.0) * 2.2), touched * step(1.0, k));
  float gust = smoothstep(0.35, 0.8, noise(vec2(uTime * 0.11, 3.0)));
  vec2 w = vec2(vXZ.x - uTime * 2.6, vXZ.y * 1.0 + 0.3 * sin(vXZ.x * 0.5));
  float powder = smoothstep(0.52, 0.86, fbm(w * vec2(0.42, 1.9))) * smoothstep(0.3, 0.75, noise(w * vec2(0.09, 0.2) + 20.0));
  c = mix(c, mix(vec3(0.97, 0.975, 0.985), vec3(0.42, 0.52, 0.7) * (0.6 + 0.4 * uLit), uNight), powder * gust * 0.34 * smoothstep(3.0, 7.0, d));
  vec2 gp = vec2(a * 420.0, log(d) * 420.0), gc = floor(gp);
  float pick = hash(gc), tw = pow(0.5 + 0.5 * sin(uTime * (0.7 + pick * 1.6) + hash(gc + 4.0) * 60.0), 24.0);
  float spark = step(0.988, pick) * smoothstep(0.32, 0.0, length(fract(gp) - 0.5)) * tw;
  c += spark * mix(vec3(0.7, 0.66, 0.6) * smoothstep(0.55, 0.9, base.r), vec3(0.5, 0.62, 0.8) * uLit * smoothstep(0.12, 0.5, base.b), uNight);
  o = vec4(c, 1.0) * smoothstep(0.9, 1.0, s.a);
}`;

const TREE_VS = `#version 300 es
uniform vec4 uBox;
uniform vec2 uFit;
out vec2 vT;
void main() {
  vec2 c = vec2(gl_VertexID & 1, gl_VertexID >> 1);
  vT = c;
  vec2 p = mix(uBox.xy, uBox.zw, c);
  vec2 uv = (vec2(p.x, 1.0 - p.y) - 0.5) / uFit + 0.5;
  gl_Position = vec4(uv * 2.0 - 1.0, 0.0, 1.0);
}`;
const TREE_FS = `#version 300 es
precision highp float;
in vec2 vT;
out vec4 o;
uniform float uTime, uNight, uLit, uStiff;
uniform sampler2D uTreeA, uTreeB;
${COMMON}
void main() {
  float up = clamp((0.72 - vT.y) / 0.72, 0.0, 1.0), out_ = abs(vT.x - 0.5) * 2.0;
  float gust = 0.35 + 0.65 * noise(vec2(uTime * 0.22, 9.0));
  float limb = up * (0.35 + 0.65 * max(up, out_));
  vec2 sway = vec2(sin(uTime * 1.05 + vT.x * 2.0 + vT.y * 1.5) * 0.0034 + 0.003, 0.0) * gust;
  sway += (vec2(noise(vT * 5.0 + vec2(uTime * 0.8, 0.0)), noise(vT * 5.0 + vec2(30.0, uTime * 0.7))) - 0.5) * 0.0075 * gust;
  vec4 c = pair(uTreeA, uTreeB, vT - sway * limb * uStiff, uNight);
  c.rgb *= mix(1.0, 0.72 + 0.28 * uLit, uNight);
  c.rgb = dusk(c.rgb, uNight);
  o = c;
}`;

const TUFT_VS = `#version 300 es
in vec2 aQuad;
in vec4 aSpot;
in vec3 aLook;
in vec2 aBend;
uniform mat4 uVP;
uniform vec2 uFit;
uniform float uNight, uBlend, uGuard;
uniform vec3 uToneA, uToneB;
uniform sampler2D uSnowA, uSnowB;
out vec2 vUv;
out float vRise, vFar;
out vec3 vTone;
void main() {
  float t = aQuad.y, h = aSpot.w;
  vec2 b = aBend;
  float l = length(b);
  if (l > 1.2) { b *= 1.2 / l; l = 1.2; }
  vec3 p = aSpot.xyz + vec3((aQuad.x - 0.5) * 1.16 * h, (t * 1.16 - 0.02) * h, 0.0);
  p.xz += b * t * t * h * 0.95;
  p.y -= l * l * 0.42 * t * t * h;
  float col = mod(aLook.x, 4.0), row = floor(aLook.x / 4.0 + 0.01);
  float u = aLook.y > 0.5 ? 1.0 - aQuad.x : aQuad.x;
  vUv = vec2((col + mix(0.004, 0.996, u)) / 4.0, (row + 1.0 - mix(0.004, 0.996, t)) / 2.0);
  vRise = t;
  vFar = smoothstep(8.0, 26.0, 6.0 - aSpot.z);
  gl_Position = uVP * vec4(p, 1.0);
  vTone = vec3(1.0);
  if (uBlend > 0.0) {
    vec4 root = uVP * vec4(aSpot.xyz + vec3(0.0, h * 0.2, 0.0), 1.0);
    vec2 at = 0.5 + root.xy / root.w * 0.5 * uFit;
    at.y = 1.0 - at.y;
    vec4 a = textureLod(uSnowA, at, 4.5), n = textureLod(uSnowB, at, 4.5);
    vec3 k = mix(a.rgb / max(a.a, 0.05) / uToneA, n.rgb / max(n.a, 0.05) / uToneB, uNight);
    vec3 near = mix(a.rgb, n.rgb, uNight);
    k = mix(k, vec3(1.0), uGuard * smoothstep(0.54, 0.66, (near.r - near.b) / max(near.r, 0.02)));
    vTone = mix(vec3(1.0), clamp(k, 0.25, 1.9), uBlend * step(0.3, a.a)) * (0.88 + 0.26 * fract(aLook.z * 7.3));
  }
}`;
const TUFT_FS = `#version 300 es
precision highp float;
in vec2 vUv;
in float vRise, vFar;
in vec3 vTone;
out vec4 o;
uniform float uNight, uLit, uBlend;
uniform vec3 uHazeDay, uHazeNight;
uniform sampler2D uTuftA, uTuftB;
${COMMON}
void main() {
  vec4 c = pair(uTuftA, uTuftB, vUv, uNight);
  c.rgb *= mix(1.0, 0.72 + 0.28 * uLit, uNight) * mix(mix(0.78, 0.42, uBlend), 1.0, smoothstep(0.0, 0.3 + 0.16 * uBlend, vRise)) * vTone;
  c.rgb = mix(c.rgb, mix(uHazeDay, uHazeNight, uNight) * c.a, vFar * mix(0.32, 0.06, uBlend));
  c.rgb = dusk(c.rgb, uNight);
  o = c * smoothstep(0.018, 0.07, vRise) * smoothstep(0.95, 0.9, vRise);
}`;

const FLAKE_VS = `#version 300 es
in vec4 aFlake;
uniform mat4 uVP;
uniform float uTime, uPx, uWide;
out float vA, vSoft;
void main() {
  float s = aFlake.w, depth = 1.6 + 20.0 * aFlake.z * aFlake.z;
  float w = depth * uWide + 1.0, tall = depth * 0.95 + 1.0, fall = 0.55 + 0.5 * s;
  float x = (aFlake.x - 0.5) * 2.0 * w + uTime * (0.38 + 0.2 * s) + sin(uTime * (0.6 + s) + s * 40.0) * 0.16;
  float y = aFlake.y * tall - uTime * fall;
  x = mod(x + w, 2.0 * w) - w;
  y = mod(y, tall) - 0.17 * depth + 0.4;
  vec4 c = uVP * vec4(x, y, 6.0 - depth, 1.0);
  float size = (0.007 + 0.009 * fract(s * 17.0)) * uPx / depth;
  float blur = clamp((3.4 - depth) / 1.8, 0.0, 1.0);
  size *= 1.0 + blur * 0.9;
  vSoft = mix(0.45, 1.0, blur);
  vA = min(1.0, size / 1.6) * mix(0.92, 0.42, blur);
  gl_PointSize = clamp(size, 1.6, 34.0) + 1.0;
  gl_Position = c;
}`;
const FLAKE_FS = `#version 300 es
precision highp float;
in float vA, vSoft;
out vec4 o;
uniform float uNight, uLit;
void main() {
  float r = length(gl_PointCoord - 0.5) * 2.0;
  float a = smoothstep(1.0, 1.0 - vSoft, r) * vA * mix(0.95, 0.6, uNight);
  o = vec4(mix(vec3(1.0), vec3(0.66, 0.76, 0.94) * (0.7 + 0.3 * uLit), uNight) * a, a);
}`;

const LIFE_VS = `#version 300 es
in vec4 aFlake;
uniform mat4 uVP;
uniform float uTime, uPx, uNight, uKind, uWide;
uniform vec4 uCrown;
out float vGlow, vSeed, vFlap;
flat out float vKind;
${HILL}
void main() {
  float s = aFlake.w, size = 0.03, kind = uKind;
  vec3 p;
  vGlow = 1.0;
  if (kind > 3.5 && aFlake.x < 0.1) kind = 5.0;
  if (kind > 4.5) {
    float a = uTime * (0.34 + 0.22 * s) + s * 6.2832, R = 2.6 + 4.0 * fract(s * 7.0);
    p = vec3(uCrown.x + cos(a) * R + sin(uTime * 1.1 + s * 9.0) * 0.5, uCrown.y + 0.4 + sin(a * 2.0 + s * 3.0) * 0.8 + s * 1.6, uCrown.z + sin(a) * R * 0.7);
    size = 0.46;
  } else if (kind > 3.5 || kind < 0.5) {
    float d = 2.6 + 15.0 * aFlake.z * aFlake.z;
    p = vec3((aFlake.x - 0.5) * 2.0 * d * uWide, 0.0, 6.0 - d);
    p += vec3(sin(uTime * 0.23 + s * 31.0) * 0.9 + sin(uTime * 0.71 + s * 17.0) * 0.25, 0.0, cos(uTime * 0.19 + s * 23.0) * 0.7);
    p.y = hill(p.xz) + 0.25 + aFlake.y * 1.5 + sin(uTime * 0.43 + s * 11.0) * 0.22;
    float blink = smoothstep(0.35, 1.0, sin(uTime * (0.7 + 0.8 * s) + s * 50.0));
    size = mix(0.016, 0.15, uNight);
    vGlow = mix(0.35 + 0.3 * sin(uTime * 0.9 + s * 40.0), blink, uNight);
  } else {
    float d = 2.2 + 18.0 * aFlake.z, tall = 5.2, fall = kind < 2.5 ? 0.34 : 0.52;
    float t = uTime * fall * (0.7 + 0.6 * s) + s * 37.0, drop = fract(aFlake.y + t / tall);
    bool tree = aFlake.x < 0.38;
    if (tree) { float a = s * 40.0; p = vec3(uCrown.x + cos(a) * uCrown.w * aFlake.z, 0.0, uCrown.z + sin(a) * uCrown.w * 0.8 * aFlake.z); tall = uCrown.w * 1.4; p.x += drop * 2.4; }
    else p = vec3((fract((aFlake.x - 0.38) / 0.62 + uTime * 0.012) - 0.5) * 2.0 * (d * uWide + 1.0), 0.0, 6.0 - d);
    p.x += sin(uTime * (1.2 + s) + s * 9.0) * 0.28;
    p.z += cos(uTime * (0.8 + s) + s * 14.0) * 0.2;
    p.y = hill(p.xz) + (1.0 - drop) * tall;
    vGlow = smoothstep(0.0, 0.06, drop) * smoothstep(1.0, 0.95, drop);
    size = kind < 2.5 ? 0.034 : 0.085;
    size *= 0.75 + 0.5 * fract(s * 13.0);
  }
  vec4 c = uVP * vec4(p, 1.0);
  vSeed = s; vKind = kind;
  vFlap = kind > 4.5 ? sin(uTime * (9.0 + 4.0 * s) + s * 40.0) : uTime * (1.4 + 1.8 * s) + s * 30.0;
  gl_PointSize = clamp(size * uPx / c.w, 1.5, 70.0);
  gl_Position = c;
}`;
const LIFE_FS = `#version 300 es
precision highp float;
in float vGlow, vSeed, vFlap;
flat in float vKind;
out vec4 o;
uniform float uNight, uLit;
void main() {
  vec2 q = gl_PointCoord * 2.0 - 1.0;
  float r = length(q);
  if (vKind > 4.5) {
    float x = abs(q.x), lift = vFlap * 0.42 * x, y = q.y + lift;
    float wing = smoothstep(0.03, -0.03, max(y - 0.16 + 0.5 * abs(fract(x * 3.0) - 0.5) - 0.12 * x, -y - 0.18 * (1.0 - x) - 0.03)) * smoothstep(1.0, 0.94, x);
    float body = smoothstep(1.0, 0.8, length(vec2(q.x * 8.5, q.y * 3.6))), ears = smoothstep(0.03, 0.0, abs(x - 0.07) + (-q.y - 0.36) * 0.3 - 0.03) * step(q.y, -0.2) * step(-0.38, q.y);
    float a = clamp(wing + body + ears, 0.0, 1.0) * 0.94;
    o = vec4(mix(vec3(0.09, 0.06, 0.08), vec3(0.012, 0.011, 0.028), uNight) * a, a);
  } else if (vKind > 3.5 || vKind < 0.5) {
    float core = smoothstep(0.24, 0.05, r), halo = pow(max(1.0 - r, 0.0), 2.6);
    vec3 fire = vKind > 3.5 ? vec3(1.0, 0.5, 0.12) : vec3(0.78, 1.0, 0.3);
    vec3 day = vKind > 3.5 ? vec3(1.0, 0.82, 0.6) : vec3(1.0, 0.98, 0.86);
    float a = smoothstep(1.0, 0.2, r) * vGlow * 0.6 * (1.0 - uNight);
    o = vec4(day * a + (fire * halo * 0.75 + (fire * 0.4 + 0.6) * core) * vGlow * uNight, a);
  } else {
    float an = vSeed * 40.0 + vFlap * 0.5, tilt = 0.28 + 0.72 * abs(cos(vFlap));
    vec2 l = mat2(cos(an), sin(an), -sin(an), cos(an)) * q;
    l.y /= tilt;
    bool leaf = vKind > 2.5;
    float shape = leaf ? abs(l.y) - 0.5 * (1.0 - l.x * l.x * 1.15) * (1.0 - 0.3 * l.x) : length(l * vec2(1.1, 1.45)) - 0.9 + 0.35 * smoothstep(0.5, 1.0, l.x) * (1.0 - smoothstep(0.0, 0.3, abs(l.y)));
    float a = smoothstep(0.09, -0.09, shape) * vGlow;
    vec3 c = leaf ? mix(vec3(0.78, 0.27, 0.07), vec3(0.92, 0.66, 0.16), fract(vSeed * 13.0)) : mix(vec3(0.97, 0.74, 0.82), vec3(1.0, 0.92, 0.94), fract(vSeed * 13.0));
    if (leaf) c *= 1.0 - 0.3 * smoothstep(0.09, 0.0, abs(l.y));
    c *= 0.78 + 0.32 * abs(cos(vFlap));
    c = mix(c, c * vec3(0.2, 0.25, 0.4) * (0.6 + 0.6 * uLit), uNight);
    o = vec4(c * a, a);
  }
}`;

const MIST_FS = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 o;
uniform float uTime, uNight, uMist, uLit;
uniform vec2 uFit;
uniform vec3 uHazeDay, uHazeNight;
${COMMON}
void main() {
  vec2 p = plate(vUv, uFit);
  float y = p.y - 0.56 - 0.035 * cos((p.x - 0.55) * 5.0) + 0.035;
  float n = fbm(vec2(p.x * 4.5 - uTime * 0.018, p.y * 13.0 + uTime * 0.006)) * 0.65 + fbm(vec2(p.x * 9.0 + uTime * 0.024, p.y * 26.0)) * 0.45;
  float far = exp(-pow(max(abs(y) - 0.006, 0.0) * (y < 0.0 ? 15.0 : 9.0), 1.4)), low = smoothstep(0.02, 0.4, y) * 0.32;
  float a = uMist * clamp((far * 0.85 + low) * smoothstep(0.24, 0.82, n), 0.0, 0.72);
  vec3 c = mix(uHazeDay * 1.08, uHazeNight * (1.5 + 0.7 * uLit), uNight);
  o = vec4(c * a, a);
}`;

const GLOW_VS = `#version 300 es
in vec3 aLamp;
uniform mat4 uVP;
uniform float uPx, uTime;
out float vK;
void main() {
  gl_Position = uVP * vec4(aLamp, 1.0);
  float s = aLamp.x * 7.0;
  vK = 0.72 + 0.16 * sin(uTime * 7.0 + s) * sin(uTime * 3.1 + s * 2.0) + 0.1 * sin(uTime * 13.0 + s * 5.0);
  gl_PointSize = min(1.75 * uPx / gl_Position.w, 900.0);
}`;
const GLOW_FS = `#version 300 es
precision highp float;
in float vK;
out vec4 o;
uniform float uNight;
void main() {
  float r = length(gl_PointCoord - 0.5) * 2.0, k = pow(max(1.0 - r, 0.0), 2.2) * vK * mix(0.05, 0.42, uNight);
  o = vec4(vec3(1.0, 0.44, 0.1) * k, 0.0);
}`;

const MECH_FS = `#version 300 es
precision highp float;
in vec2 vT;
out vec4 o;
uniform float uNight, uLit, uEye;
uniform vec3 uFlash;
uniform sampler2D uMechA, uMechB, uSpark;
${COMMON}
void main() {
  vec4 c = pair(uMechA, uMechB, vT, uNight);
  float eye = smoothstep(0.02, 0.16, c.r - max(c.g, c.b) * 1.8);
  c.rgb *= mix(1.0, 0.72 + 0.28 * uLit, uNight * (1.0 - eye));
  c.rgb = mix(dusk(c.rgb, uNight), c.rgb * uEye, eye);
  vec3 f = texture(uSpark, vT).rgb;
  float k = dot(f * f, uFlash);
  c.rgb += (vec3(0.62, 0.8, 1.0) * k * 1.7 + vec3(0.5, 0.42, 0.3) * k * k) * c.a;
  o = c;
}`;
const SPARK_VS = `#version 300 es
in vec2 aSide;
in vec3 aHead, aTail;
in float aHeat;
uniform mat4 uVP;
uniform vec2 uRes;
out vec2 vS;
out float vHeat;
void main() {
  vec4 a = uVP * vec4(aHead, 1.0), b = uVP * vec4(aTail, 1.0);
  vec2 d = (a.xy / a.w - b.xy / b.w) * uRes;
  d = length(d) > 0.01 ? normalize(d) : vec2(0.0, 1.0);
  vec4 c = mix(b, a, aSide.y);
  float w = max(1.6, uRes.y * 0.0019);
  c.xy += (vec2(-d.y, d.x) * aSide.x + d * (aSide.y - 0.5)) * 2.0 * w / uRes * c.w;
  vS = aSide; vHeat = aHeat;
  gl_Position = c;
}`;
const SPARK_FS = `#version 300 es
precision highp float;
in vec2 vS;
in float vHeat;
out vec4 o;
void main() {
  float k = pow(max(1.0 - abs(vS.x), 0.0), 1.5) * vS.y * smoothstep(0.0, 0.25, vHeat);
  vec3 c = mix(vec3(1.0, 0.34, 0.06), vec3(1.0, 0.86, 0.6), smoothstep(0.25, 0.85, vHeat));
  o = vec4(c * k * 1.5, 0.0);
}`;
const PUFF_VS = `#version 300 es
in vec4 aPuff;
uniform mat4 uVP;
uniform float uTime, uPx;
uniform vec3 uFlash;
out float vAge, vSeed, vHalo;
void main() {
  vec3 p = aPuff.xyz;
  float size = 2.6;
  vSeed = aPuff.w; vAge = 0.0; vHalo = 0.0;
  if (aPuff.w < 0.0) vHalo = dot(uFlash, vec3(equal(ivec3(int(-aPuff.w + 0.5)), ivec3(1, 2, 3))));
  else {
    vAge = fract(uTime * 0.09 + aPuff.w);
    p += vec3(vAge * vAge * 1.5 + sin(uTime * 0.5 + aPuff.w * 40.0) * 0.12 * vAge, vAge * 2.5, 0.2);
    size = 0.3 + 1.5 * vAge;
  }
  gl_Position = uVP * vec4(p, 1.0);
  gl_PointSize = min(size * uPx / gl_Position.w, 900.0);
}`;
const PUFF_FS = `#version 300 es
precision highp float;
in float vAge, vSeed, vHalo;
out vec4 o;
uniform float uNight, uTime;
${COMMON}
void main() {
  vec2 q = gl_PointCoord * 2.0 - 1.0;
  float r = length(q);
  if (vSeed < 0.0) {
    float k = pow(max(1.0 - r, 0.0), 3.0) * 0.5 + pow(max(1.0 - r * 7.0, 0.0), 1.5);
    o = vec4(vec3(0.6, 0.8, 1.0) * k * vHalo, 0.0);
    return;
  }
  float a = smoothstep(1.0, 0.1, r) * smoothstep(0.25, 0.75, fbm(q * 1.6 + vSeed * 30.0 + vec2(0.0, uTime * 0.25)));
  a *= smoothstep(0.0, 0.12, vAge) * pow(1.0 - vAge, 1.4) * 0.42;
  o = vec4(mix(vec3(0.3, 0.27, 0.29), vec3(0.055, 0.055, 0.085), uNight) * a, a);
}`;

function camera(aspect) {
  const sub = (a, b) => a.map((v, i) => v - b[i]), norm = a => { const l = Math.hypot(...a); return a.map(v => v / l); };
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]], dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const z = norm(sub(EYE, TARGET)), x = norm(cross([0, 1, 0], z)), y = cross(z, x);
  const half = HALF * Math.min(1, PLATE / aspect), f = 1 / half, near = 0.1, far = 120, A = (far + near) / (near - far), B = 2 * far * near / (near - far);
  const rows = [[...x, -dot(x, EYE)].map(v => v * f / aspect), [...y, -dot(y, EYE)].map(v => v * f)], vz = [...z, -dot(z, EYE)];
  const vp = new Float32Array(16);
  for (let c = 0; c < 4; c++) { vp[c * 4] = rows[0][c]; vp[c * 4 + 1] = rows[1][c]; vp[c * 4 + 2] = vz[c] * A + (c === 3 ? B : 0); vp[c * 4 + 3] = -vz[c]; }
  const toScreen = d => { const w = -dot(d, z); return [dot(d, x) / w * f / 2, dot(d, y) / w * f / 2]; };
  return { vp, x, y, z, half, toScreen, norm };
}

export function buildLand(canvas, season, { program, moonPhase, isWeakGpu, minQuality }) {
  const look = SEASONS[season], data = LAND[season], snowy = season === "winter", spooky = season === "halloween";
  const gl = canvas.getContext("webgl2", { antialias: false, alpha: false, powerPreference: "high-performance" });
  if (!gl) return null;
  const back = program(gl, FULL_VS, BACK_FS), field = program(gl, FIELD_VS, FIELD_FS), tree = program(gl, TREE_VS, TREE_FS);
  const tuft = program(gl, TUFT_VS, TUFT_FS), flake = snowy ? program(gl, FLAKE_VS, FLAKE_FS) : program(gl, LIFE_VS, LIFE_FS);
  const mist = look.mist ? program(gl, FULL_VS, MIST_FS) : null, glow = spooky ? program(gl, GLOW_VS, GLOW_FS) : null;
  const mech = data.mech && program(gl, TREE_VS, MECH_FS), spark = data.mech && program(gl, SPARK_VS, SPARK_FS), puff = data.mech && program(gl, PUFF_VS, PUFF_FS);
  const aniso = gl.getExtension("EXT_texture_filter_anisotropic");
  const maxSize = gl.getParameter(gl.MAX_TEXTURE_SIZE);
  let disposed = false;

  function attrib(prog, name, data, size, divisor = 0, usage = gl.STATIC_DRAW) {
    const loc = gl.getAttribLocation(prog.p, name), b = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, b);
    gl.bufferData(gl.ARRAY_BUFFER, data, usage);
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 0, 0);
    if (divisor) gl.vertexAttribDivisor(loc, divisor);
    return b;
  }
  function wrap(tex, min) {
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, min);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  }
  async function texture(url) {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`${url}: ${response.status}`);
    const blob = await response.blob();
    let image = await window.createImageBitmap(blob, { premultiplyAlpha: "premultiply" });
    if (image.width > maxSize) { const small = await window.createImageBitmap(image, { resizeWidth: maxSize, resizeHeight: Math.round(image.height * maxSize / image.width), resizeQuality: "high" }); image.close(); image = small; }
    if (disposed) { image.close(); return null; }
    const tex = gl.createTexture();
    wrap(tex, gl.LINEAR_MIPMAP_LINEAR);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, image);
    gl.generateMipmap(gl.TEXTURE_2D);
    if (aniso) gl.texParameterf(gl.TEXTURE_2D, aniso.TEXTURE_MAX_ANISOTROPY_EXT, 4);
    image.close();
    return tex;
  }

  const emptyVao = gl.createVertexArray();
  const fieldVao = gl.createVertexArray();
  gl.bindVertexArray(fieldVao);
  const NA = 140, ND = 110, pos = [], idx = [];
  for (let j = 0; j <= ND; j++) for (let i = 0; i <= NA; i++) {
    const a = (i / NA - 0.5) * 1.72, d = 2.5 * Math.pow(27 / 2.5, j / ND), x = Math.sin(a) * d, z = 6 - Math.cos(a) * d;
    pos.push(x, hill(x, z) - 0.04, z);
  }
  for (let j = 0; j < ND; j++) for (let i = 0; i < NA; i++) { const a = j * (NA + 1) + i, c = a + NA + 1; idx.push(a, c, a + 1, a + 1, c, c + 1); }
  if (spooky) for (const [x, y, z, rx, ry] of LAMPS) {
    const at = pos.length / 3, d = Math.hypot(x, 6 - z), side = [(6 - z) / d, x / d];
    pos.push(x, y, z);
    for (let i = 0; i < 28; i++) {
      const a = i / 28 * Math.PI * 2, c = Math.cos(a) * rx;
      pos.push(x + c * side[0], y + Math.sin(a) * ry, z + c * side[1]);
      idx.push(at, at + 1 + i, at + 1 + (i + 1) % 28);
    }
  }
  attrib(field, "aPos", new Float32Array(pos), 3);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(idx), gl.STATIC_DRAW);

  const flakeVao = gl.createVertexArray();
  gl.bindVertexArray(flakeVao);
  attrib(flake, "aFlake", Float32Array.from({ length: look.flakes * 4 }, Math.random), 4);
  const glowVao = glow && gl.createVertexArray();
  if (glow) { gl.bindVertexArray(glowVao); attrib(glow, "aLamp", new Float32Array(LAMPS.flatMap(([x, y, z]) => [x, y, z])), 3); }
  const SPARKS = 180, live = [], sparkData = new Float32Array(SPARKS * 7), flash = [0, 0, 0], bursts = [0.8, 2.6, 4.4].map(at => ({ at, from: 0, until: 0, power: 0 }));
  const sparkVao = mech && gl.createVertexArray(), puffVao = mech && gl.createVertexArray();
  let sparkBuf = null, puffs = 0;
  if (mech) {
    gl.bindVertexArray(sparkVao);
    attrib(spark, "aSide", new Float32Array([-1, 0, 1, 0, -1, 1, 1, 1]), 2);
    sparkBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, sparkBuf);
    gl.bufferData(gl.ARRAY_BUFFER, sparkData, gl.DYNAMIC_DRAW);
    for (const [name, size, at] of [["aHead", 3, 0], ["aTail", 3, 12], ["aHeat", 1, 24]]) {
      const loc = gl.getAttribLocation(spark.p, name);
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 28, at);
      gl.vertexAttribDivisor(loc, 1);
    }
    const list = [];
    for (let i = 0; i < 16; i++) list.push(...data.sparks[i % 2], i / 16);
    data.sparks.slice(0, 3).forEach((at, i) => list.push(...at, -i - 1));
    puffs = list.length / 4;
    gl.bindVertexArray(puffVao);
    attrib(puff, "aPuff", new Float32Array(list), 4);
  }
  function sputter(time, dt) {
    bursts.forEach((b, i) => {
      if (time >= b.at) { b.from = time; b.until = time + 0.12 + Math.random() * 0.4; b.power = 0.45 + Math.random() * 0.55; b.at = b.until + (Math.random() < 0.35 ? 0.15 + Math.random() * 0.3 : 2.2 + Math.random() * 5.5); }
      const on = time < b.until;
      flash[i] = on ? Math.max(flash[i] * Math.exp(-dt * 26), Math.random() < Math.min(1, dt * 34) ? b.power * (0.5 + Math.random() * 0.5) : 0) : flash[i] * Math.exp(-dt * 15);
      if (!on) return;
      const [x, y, z] = data.sparks[i];
      for (let n = dt * 150 * b.power + Math.random(); n >= 1 && live.length < SPARKS; n--) {
        const a = Math.random() * 6.283, v = 0.6 + Math.random() * 2.6;
        live.push({ p: [x, y, z + 0.1], v: [Math.cos(a) * v, i === 2 ? -Math.random() : 0.6 + Math.random() * 2.4, 0.4 + Math.random() * 1.6], age: 0, life: 0.45 + Math.random() * 0.9 });
      }
    });
    let n = 0;
    for (let i = live.length - 1; i >= 0; i--) {
      const { p, v } = live[i];
      live[i].age += dt;
      if (live[i].age > live[i].life) { live.splice(i, 1); continue; }
      v[1] -= 6.5 * dt;
      for (let k = 0; k < 3; k++) p[k] += v[k] * dt;
      if (p[1] < hill(p[0], p[2]) + 0.1 && v[1] < 0) { v[1] *= -0.32; v[0] *= 0.5; v[2] *= 0.5; }
      sparkData.set([p[0], p[1], p[2], p[0] - v[0] * 0.035, p[1] - v[1] * 0.035, p[2] - v[2] * 0.035, 1 - live[i].age / live[i].life], n++ * 7);
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, sparkBuf);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, sparkData, 0, Math.max(7, n * 7));
    return n;
  }
  gl.bindVertexArray(null);

  const trailTex = gl.createTexture(), depth = new Float32Array(TRAIL_W * TRAIL_H), bytes = new Uint8Array(TRAIL_W * TRAIL_H).fill(128);
  wrap(trailTex, gl.LINEAR);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, TRAIL_W, TRAIL_H, 0, gl.RED, gl.UNSIGNED_BYTE, bytes);
  let dirtyA = TRAIL_H, dirtyB = 0, band = 0;

  function dent(x, z) {
    const rz = EYE[2] - z, d = Math.hypot(x, rz), a = Math.atan2(x, rz);
    if (d < NEAR || d > FAR) return;
    const r = (0.085 + d * 0.0125) * (0.9 + Math.random() * 0.2), out = 1.55;
    const ca = (a / SPREAD + 0.5) * TRAIL_W, cd = Math.log(d / NEAR) / LOG * TRAIL_H;
    const ra = r / d / SPREAD * TRAIL_W, rd = r / d / LOG * TRAIL_H;
    const j0 = Math.max(0, Math.floor(cd - rd * out)), j1 = Math.min(TRAIL_H - 1, Math.ceil(cd + rd * out));
    const i0 = Math.max(0, Math.floor(ca - ra * out)), i1 = Math.min(TRAIL_W - 1, Math.ceil(ca + ra * out));
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const q = Math.hypot((i - ca) / ra, (j - cd) / rd), k = j * TRAIL_W + i;
      if (q < 1) {
        const v = -((1 - q * q) ** 1.3) * 0.95;
        if (v < depth[k]) depth[k] = depth[k] > 0 ? depth[k] + (v - depth[k]) * Math.min(1, (1 - q) * 3) : v;
      } else if (q < out && depth[k] > -0.02) {
        const v = 0.24 * Math.sin((q - 1) / (out - 1) * Math.PI) * (0.9 + 0.2 * Math.random());
        if (v > depth[k]) depth[k] += (v - depth[k]) * 0.35;
      }
      bytes[k] = 128 + depth[k] * 127;
    }
    dirtyA = Math.min(dirtyA, j0); dirtyB = Math.max(dirtyB, j1 + 1);
  }

  let spots = null, lay = null, bend = null, speed = null, bendBuf = null, tuftVao = null, count = 0;
  function plant(data) {
    const behind = i => mech && data[i * TUFT + 2] < -12.6 && data[i * TUFT] > -5.8 && data[i * TUFT] < 1.8;
    const order = Array.from({ length: data.length / TUFT }, (_, i) => i).filter(i => !behind(i)).sort((a, b) => data[a * TUFT + 2] - data[b * TUFT + 2]);
    count = order.length;
    const spot = new Float32Array(count * 4), trait = new Float32Array(count * 3);
    order.forEach((from, i) => { spot.set(data.subarray(from * TUFT, from * TUFT + 4), i * 4); trait.set(data.subarray(from * TUFT + 4, from * TUFT + 7), i * 3); });
    spots = { spot, trait };
    lay = new Float32Array(count * 2); bend = new Float32Array(count * 2); speed = new Float32Array(count * 2);
    tuftVao = gl.createVertexArray();
    gl.bindVertexArray(tuftVao);
    const quad = [];
    for (let k = 0; k <= 6; k++) quad.push(0, k / 6, 1, k / 6);
    attrib(tuft, "aQuad", new Float32Array(quad), 2);
    attrib(tuft, "aSpot", spot, 4, 1);
    attrib(tuft, "aLook", trait, 3, 1);
    bendBuf = attrib(tuft, "aBend", bend, 2, 1, gl.DYNAMIC_DRAW);
    gl.bindVertexArray(null);
  }
  let brush = null, touch = null, seen = null;
  function project() {
    if (!spots) return;
    const { spot } = spots, v = cam.vp;
    seen = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      const x = spot[i * 4], y = spot[i * 4 + 1] + spot[i * 4 + 3] * 0.55, z = spot[i * 4 + 2];
      const w = v[3] * x + v[7] * y + v[11] * z + v[15];
      seen[i * 3] = (v[0] * x + v[4] * y + v[8] * z + v[12]) / w * aspect;
      seen[i * 3 + 1] = (v[1] * x + v[5] * y + v[9] * z + v[13]) / w;
      seen[i * 3 + 2] = 0.05 + spot[i * 4 + 3] * 0.62 / (w * cam.half);
    }
  }
  function swayTufts(time, dt) {
    const steps = Math.max(1, Math.ceil(dt / 0.012)), h = dt / steps, { spot, trait } = spots, ease = look.relax ? Math.exp(-dt / look.relax) : 0;
    for (let i = 0; i < count; i++) {
      const x = spot[i * 4], z = spot[i * 4 + 2], s = trait[i * 3 + 2];
      const wave = Math.sin(time * 0.75 - x * 0.35 + z * 0.12) * 0.5 + 0.5;
      const wx = 0.05 + 0.13 * wave * wave + 0.035 * Math.sin(time * (2.6 + s * 1.4) + s * 40), wz = 0.03 * Math.sin(time * (1.9 + s) + s * 20);
      let px = 0, pz = 0;
      if (brush) {
        const dx = seen[i * 3] - brush.sx, l = Math.hypot(dx, seen[i * 3 + 1] - brush.sy), R = seen[i * 3 + 2];
        if (l < R) { const f = (1 - l / R) * 2.1; px = (brush.dx * 0.8 + dx / R * 0.5) * f; pz = brush.dz * 0.5 * f; }
      }
      if (look.relax) {
        const a = i * 2;
        if (px || pz) { lay[a] += (px - lay[a]) * Math.min(1, dt * 9); lay[a + 1] += (pz - lay[a + 1]) * Math.min(1, dt * 9); }
        else if (lay[a] || lay[a + 1]) { lay[a] *= ease; lay[a + 1] *= ease; if (Math.abs(lay[a]) + Math.abs(lay[a + 1]) < 0.004) lay[a] = lay[a + 1] = 0; }
        px = px || lay[a] * 0.8; pz = pz || lay[a + 1] * 0.8;
      }
      const stiff = look.stiff + s * 30, damp = 3.1 + s * 1.2, a = i * 2;
      for (let k = 0; k < steps; k++) {
        speed[a] += ((wx + px - bend[a]) * stiff - speed[a] * damp) * h; bend[a] += speed[a] * h;
        speed[a + 1] += ((wz + pz - bend[a + 1]) * stiff - speed[a + 1] * damp) * h; bend[a + 1] += speed[a + 1] * h;
      }
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, bendBuf);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, bend);
  }

  let tex = null;
  const layers = ["ground", "tree", "tuft"].flatMap(name => [`${season}-${name}-day.webp`, `${season}-${name}-night.webp`]).concat("cloud-day.webp", "cloud-night.webp", mech ? ["spring-mech-day.webp", "spring-mech-night.webp", "spring-mech-flash.webp"] : []);
  const ready = Promise.all(layers.map(name => texture(file(name))).concat(fetch(file(`${season}-spots.bin`)).then(r => r.arrayBuffer()))).then(list => {
    if (disposed) return;
    plant(new Float32Array(list.pop()));
    project();
    tex = list;
  });

  let quality = 1, aspect = 1, cam = camera(1), fit = [1, 1];
  const weak = isWeakGpu(gl), phase = moonPhase();
  const lit = 0.35 + 0.65 * (0.5 - 0.5 * Math.cos(phase * Math.PI * 2));
  function setQuality(q) { quality = Math.max(minQuality, Math.min(1, q)); resize(); }
  function resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2) * (weak ? quality : 1);
    canvas.width = Math.max(1, Math.round(canvas.clientWidth * dpr));
    canvas.height = Math.max(1, Math.round(canvas.clientHeight * dpr));
    aspect = canvas.width / canvas.height;
    cam = camera(aspect);
    fit = [Math.min(1, aspect / PLATE), Math.min(1, PLATE / aspect)];
    project();
  }
  function pick(sx, sy) {
    touch = [(sx * 2 - 1) * aspect, 1 - sy * 2];
    const nx = (sx * 2 - 1) * cam.half * aspect, ny = (1 - sy * 2) * cam.half;
    const dir = cam.norm([0, 1, 2].map(i => cam.x[i] * nx + cam.y[i] * ny - cam.z[i]));
    for (let s = 2; s < 34; s += 0.04) {
      const px = EYE[0] + dir[0] * s, py = EYE[1] + dir[1] * s, pz = EYE[2] + dir[2] * s;
      if (py <= hill(px, pz)) return [px, pz];
    }
    return null;
  }
  function stamp(x, z, mx, mz) {
    const len = Math.hypot(mx, mz), d = Math.hypot(x, EYE[2] - z);
    if (len < 0.004) return;
    if (snowy && len < 6 + d * 0.3) {
      const n = Math.min(90, Math.ceil(len / (0.02 + d * 0.003)));
      for (let i = 1; i <= n; i++) dent(x - mx * (1 - i / n), z - mz * (1 - i / n));
    }
    brush = { sx: touch[0], sy: touch[1], dx: mx / len, dz: mz / len, until: window.performance.now() + 140 };
  }
  function heal(dt) {
    const rows = TRAIL_H / BANDS, from = band * rows, keep = Math.exp(-Math.min(1, dt * BANDS) / HEAL);
    for (let k = from * TRAIL_W, end = k + rows * TRAIL_W; k < end; k++) if (depth[k] !== 0) { const v = depth[k] * keep; depth[k] = Math.abs(v) < 0.006 ? 0 : v; bytes[k] = 128 + depth[k] * 127; }
    band = (band + 1) % BANDS;
    const a = Math.min(dirtyA, from), b = Math.max(dirtyB, from + rows);
    dirtyA = TRAIL_H; dirtyB = 0;
    gl.bindTexture(gl.TEXTURE_2D, trailTex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, a, TRAIL_W, b - a, gl.RED, gl.UNSIGNED_BYTE, bytes.subarray(a * TRAIL_W, b * TRAIL_W));
  }
  function use(prog, time, night, textures) {
    const u = prog.u;
    gl.useProgram(prog.p);
    if (u.uTime) gl.uniform1f(u.uTime, time);
    if (u.uNight) gl.uniform1f(u.uNight, night);
    if (u.uLit) gl.uniform1f(u.uLit, lit);
    if (u.uMoonlit) gl.uniform1f(u.uMoonlit, look.moon);
    if (u.uHazeDay) { gl.uniform3fv(u.uHazeDay, look.haze); gl.uniform3fv(u.uHazeNight, look.hazeNight); }
    if (u.uPx) gl.uniform1f(u.uPx, canvas.height / (2 * cam.half));
    if (u.uWide) gl.uniform1f(u.uWide, cam.half * aspect);
    if (u.uFit) gl.uniform2fv(u.uFit, fit);
    if (u.uVP) gl.uniformMatrix4fv(u.uVP, false, cam.vp);
    if (u.uAspect) gl.uniform1f(u.uAspect, aspect);
    Object.entries(textures).forEach(([name, t], i) => { gl.activeTexture(gl.TEXTURE0 + i); gl.bindTexture(gl.TEXTURE_2D, t); gl.uniform1i(u[name], i); });
    return u;
  }

  function draw(time, dt, night, cursor) {
    if (!tex) return;
    if (!cursor || (brush && brush.until < window.performance.now())) brush = null;
    gl.activeTexture(gl.TEXTURE0);
    if (snowy) heal(dt);
    swayTufts(time, dt);
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.depthMask(true);
    gl.clear(gl.DEPTH_BUFFER_BIT);
    gl.disable(gl.BLEND);
    gl.disable(gl.DEPTH_TEST);
    let u = use(back, time, night, { uSnowA: tex[0], uSnowB: tex[1], uCloudA: tex[6], uCloudB: tex[7] });
    gl.uniform2fv(u.uSun, cam.toScreen(SUN));
    gl.uniform2fv(u.uMoon, cam.toScreen(MOON));
    gl.uniform1f(u.uPhase, phase);
    gl.uniform3fv(u.uDayLow, look.day[0]); gl.uniform3fv(u.uDayTop, look.day[1]);
    gl.uniform3fv(u.uNightLow, look.night[0]); gl.uniform3fv(u.uNightTop, look.night[1]); gl.uniform3fv(u.uCloudTint, look.cloud);
    gl.bindVertexArray(emptyVao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.enable(gl.DEPTH_TEST);
    if (!snowy) gl.colorMask(false, false, false, false);
    u = use(field, time, night, { uSnowA: tex[0], uSnowB: tex[1], uTrail: trailTex });
    gl.uniform2f(u.uRes, canvas.width, canvas.height);
    gl.bindVertexArray(fieldVao);
    gl.drawElements(gl.TRIANGLES, idx.length, gl.UNSIGNED_SHORT, 0);
    gl.colorMask(true, true, true, true);

    gl.depthMask(false);
    gl.disable(gl.DEPTH_TEST);
    u = use(tree, time, night, { uTreeA: tex[2], uTreeB: tex[3] });
    gl.uniform4fv(u.uBox, data.tree);
    gl.uniform1f(u.uStiff, spooky ? 0.45 : snowy ? 1 : 1.35);
    gl.bindVertexArray(emptyVao);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

    if (mech) {
      const eye = Math.sin(time * 0.9) * 0.25 + 1.35;
      u = use(mech, time, night, { uMechA: tex[8], uMechB: tex[9], uSpark: tex[10] });
      gl.uniform4fv(u.uBox, data.mech);
      gl.uniform3fv(u.uFlash, flash);
      gl.uniform1f(u.uEye, Math.max(0.12, eye - 0.9 * Math.min(1, flash[0] + flash[1]) - (Math.sin(time * 0.37) > 0.93 ? 0.9 : 0)));
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }

    gl.enable(gl.DEPTH_TEST);
    u = use(tuft, time, night, { uTuftA: tex[4], uTuftB: tex[5], uSnowA: tex[0], uSnowB: tex[1] });
    gl.uniform1f(u.uBlend, snowy ? 0 : 1);
    gl.uniform1f(u.uGuard, spooky ? 1 : 0);
    gl.uniform3fv(u.uToneA, data.tone[0]); gl.uniform3fv(u.uToneB, data.tone[1]);
    gl.bindVertexArray(tuftVao);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 14, count);

    gl.disable(gl.DEPTH_TEST);
    if (mist) {
      u = use(mist, time, night, {});
      gl.uniform1f(u.uMist, look.mist);
      gl.bindVertexArray(emptyVao);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
    if (glow) { use(glow, time, night, {}); gl.bindVertexArray(glowVao); gl.drawArrays(gl.POINTS, 0, LAMPS.length); }
    if (mech) {
      const n = sputter(time, dt);
      u = use(puff, time, night, {});
      gl.uniform3fv(u.uFlash, flash);
      gl.bindVertexArray(puffVao);
      gl.drawArrays(gl.POINTS, 0, puffs);
      u = use(spark, time, night, {});
      gl.uniform2f(u.uRes, canvas.width, canvas.height);
      gl.bindVertexArray(sparkVao);
      if (n) gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, n);
    }
    u = use(flake, time, night, {});
    if (u.uKind) gl.uniform1f(u.uKind, look.flake);
    if (u.uCrown) gl.uniform4f(u.uCrown, 1.8, hill(1.8, -16.5) + (mech ? 5 : 3), -16.5, mech ? 3.7 : 2.4);
    gl.bindVertexArray(flakeVao);
    gl.drawArrays(gl.POINTS, 0, Math.round(look.flakes * (weak ? quality : 1)));
    gl.depthMask(true);
    gl.disable(gl.BLEND);
    gl.bindVertexArray(null);
  }

  function dispose() { disposed = true; gl.getExtension("WEBGL_lose_context")?.loseContext(); }
  return { ready, resize, pick, stamp, draw, dispose, setQuality, quality: () => quality, weakGpu: () => weak };
}
