import { LAND } from "./land-data.js";
import { ACTS_GLSL, LIFE_GLSL, SLOTS, SPRITE_VS, skyActs, skyLife, spriteFs } from "./sky-acts.js";

const FILES = import.meta.glob(["./*.webp", "./*.bin"], { eager: true, query: "?url", import: "default" });
const file = name => FILES[`./${name}`];

const SEASONS = {
  winter: { flake: 1, flakes: 30000, day: [[0.77, 0.85, 0.93], [0.25, 0.45, 0.74]], night: [[0.07, 0.115, 0.23], [0.012, 0.024, 0.07]], cloud: [1, 1, 1], haze: [0.74, 0.79, 0.86], hazeNight: [0.09, 0.13, 0.24], stiff: 46, relax: 0, moon: 0, mist: 0, gold: [[1, 0.72, 0.54], [0.8, 0.6, 0.68], [0.3, 0.4, 0.66]], hazeGold: [0.78, 0.6, 0.58] },
  summer: { flake: 0, flakes: 170, day: [[0.76, 0.86, 0.94], [0.21, 0.44, 0.78]], night: [[0.07, 0.115, 0.23], [0.012, 0.024, 0.07]], cloud: [1.03, 1.01, 0.98], haze: [0.62, 0.72, 0.62], hazeNight: [0.06, 0.1, 0.17], stiff: 34, relax: 7, moon: 0.5, mist: 0, gold: [[1, 0.64, 0.34], [0.9, 0.56, 0.46], [0.25, 0.34, 0.6]], hazeGold: [0.72, 0.52, 0.38] },
  spring: { flake: 2, flakes: 420, day: [[0.95, 0.85, 0.87], [0.36, 0.55, 0.83]], night: [[0.10, 0.10, 0.23], [0.016, 0.022, 0.068]], cloud: [1.03, 0.97, 0.98], haze: [0.78, 0.76, 0.78], hazeNight: [0.08, 0.095, 0.17], stiff: 36, relax: 6, moon: 0.5, mist: 0.4, gold: [[1, 0.66, 0.52], [0.86, 0.56, 0.62], [0.34, 0.36, 0.62]], hazeGold: [0.76, 0.54, 0.52] },
  autumn: { flake: 3, flakes: 210, day: [[0.88, 0.86, 0.82], [0.33, 0.48, 0.7]], night: [[0.08, 0.11, 0.21], [0.014, 0.022, 0.062]], cloud: [1.03, 0.98, 0.92], haze: [0.76, 0.7, 0.58], hazeNight: [0.08, 0.1, 0.17], stiff: 34, relax: 8, moon: 0.5, mist: 0.12, gold: [[1, 0.58, 0.26], [0.84, 0.48, 0.36], [0.27, 0.3, 0.5]], hazeGold: [0.72, 0.48, 0.34] },
  halloween: { flake: 4, flakes: 120, day: [[0.86, 0.62, 0.47], [0.3, 0.27, 0.41]], night: [[0.115, 0.105, 0.22], [0.016, 0.014, 0.05]], cloud: [0.9, 0.72, 0.68], haze: [0.66, 0.5, 0.42], hazeNight: [0.1, 0.09, 0.18], stiff: 34, relax: 8, moon: 0.32, mist: 1, gold: [[0.98, 0.42, 0.16], [0.62, 0.26, 0.28], [0.16, 0.12, 0.26]], hazeGold: [0.56, 0.32, 0.26] },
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
const SUN = angles(26, -34), LOW_SUN = angles(12.5, -27);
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
vec3 soak(vec3 c, float k) { return mix(c, dot(c, vec3(0.3, 0.55, 0.15)) * vec3(0.90, 0.98, 1.06), k * 0.42) * mix(1.0, 0.62, k); }
uniform float uMoonlit, uGold, uMix, uDawn;
vec3 tri(vec3 d, vec3 g, vec3 n, float night) { return d * (1.0 - uGold - night) + g * uGold + n * night; }
vec3 morn(vec3 c) { float k = uDawn * uGold; return k < 0.01 ? c : mix(c, mix(vec3(dot(c, vec3(0.3, 0.55, 0.15))), c, 0.84) * vec3(0.95, 0.99, 1.20), k); }
uniform sampler2D uNoise;
float drops(vec2 p) { return textureLod(uNoise, p / 16.0, 0.0).r; }
float shaded(vec2 xz, float shift) { return smoothstep(0.50, 0.63, drops(vec2(xz.x + shift, xz.y * 1.3) * 0.062 + 31.0)) * smoothstep(${(FAR * 0.97).toFixed(1)}, ${(FAR * 0.5).toFixed(1)}, length(xz - vec2(0.0, 6.0))); }
vec3 dusk(vec3 c, float k) {
  float l = dot(c, vec3(0.3, 0.55, 0.15)), warm = smoothstep(0.12, 0.34, c.r - c.b);
  return mix(c, l * vec3(0.66, 0.86, 1.22), uMoonlit * k * (1.0 - warm * (uMoonlit < 0.4 ? 1.0 : 0.45)));
}
vec4 pairLod(sampler2D a, sampler2D b, vec2 uv, float k, float l) { return k < 0.004 ? textureLod(a, uv, l) : k > 0.996 ? textureLod(b, uv, l) : mix(textureLod(a, uv, l), textureLod(b, uv, l), k); }
vec4 pair(sampler2D a, sampler2D b, vec2 uv, float k) { return k < 0.004 ? texture(a, uv) : k > 0.996 ? texture(b, uv) : mix(texture(a, uv), texture(b, uv), k); }`;

const FULL_VS = `#version 300 es
out vec2 vUv;
void main() { vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2); vUv = p; gl_Position = vec4(p * 2.0 - 1.0, 0.999, 1.0); }`;

const FOG = `
#define SNOWFOG tri(vec3(0.765, 0.805, 0.850), vec3(0.80, 0.665, 0.64), vec3(0.085, 0.110, 0.170) * (0.6 + 0.6 * uLit), uNight)
vec3 snowfog(vec4 s, float y) { return uVeil < 0.001 ? s.rgb : mix(s.rgb, SNOWFOG * s.a, uVeil * mix(0.07, 0.62, exp(-max(y - 0.545, 0.0) * 13.0))); }`;

const BACK_FS = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 o;
uniform float uTime, uNight, uAspect, uPhase, uLit, uWet, uDrift, uVeil, uFlash, uBow;
uniform vec2 uFit, uSun, uMoon;
uniform vec3 uDayLow, uDayTop, uGoldLow, uGoldMid, uGoldTop, uNightLow, uNightTop, uCloudTint;
uniform vec4 uBolt;
uniform sampler2D uSnowA, uSnowB, uCloudA, uCloudB;
${COMMON}
${FOG}
${ACTS_GLSL}
vec3 heaven(vec2 sp, float h, float sd, float md) {
  vec3 c = vec3(0.0);
  float day = 1.0 - uGold - uNight;
  if (day > 0.002) {
    float glare = 0.34 * exp(-sd * 3.0) + 0.5 * exp(-sd * 9.0) + 0.9 * exp(-sd * sd * 900.0);
    c += day * (1.0 - (1.0 - mix(uDayLow, uDayTop, pow(h, 0.72))) * exp(-glare * vec3(2.3, 1.75, 1.15)));
  }
  if (uGold > 0.002) {
    vec3 g = mix(mix(uGoldLow, uGoldMid, smoothstep(0.0, 0.34, h)), uGoldTop, smoothstep(0.16, 0.95, h));
    vec2 e = sp - uSun;
    float an = atan(e.y, e.x), beam = noise(vec2(an * 5.0, uTime * 0.05)) * 0.7 + noise(vec2(an * 11.0, uTime * 0.07 + 7.0)) * 0.3;
    float glare = 0.42 * exp(-length(e * vec2(0.75, 1.5)) * 2.4) + 0.55 * exp(-sd * 7.5) + 2.4 * exp(-sd * sd * 1500.0) + 0.13 * smoothstep(0.25, 0.95, beam) * exp(-sd * 3.0);
    c += uGold * (1.0 - (1.0 - g) * exp(-glare * vec3(2.6, 1.55, 0.72)));
  }
  if (uNight > 0.002) {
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
    c += uNight * night;
  }
  return c;
}
vec3 band(float x) { return clamp(vec3(smoothstep(0.42, 0.80, x) + 0.35 * smoothstep(0.18, 0.0, x), smoothstep(0.12, 0.42, x) * smoothstep(0.86, 0.56, x), smoothstep(0.52, 0.24, x)), 0.0, 1.0) * smoothstep(0.0, 0.14, x) * smoothstep(1.0, 0.84, x); }
void main() {
  vec2 p = plate(vUv, uFit);
  vec4 s = pair(uSnowA, uSnowB, p, uMix);
  float flash = uFlash * mix(0.35, 1.6, uNight);
  s.rgb *= mix(1.0, 0.72 + 0.28 * uLit, uNight);
  s.rgb = soak(dusk(s.rgb, uNight), uWet * mix(1.0, 0.6, uNight)) * (1.0 + flash);
  s.rgb = snowfog(s, p.y);
  vec2 slope = fwidth(p);
  if (s.a > 0.997) { o = vec4(morn(s.rgb) + (hash(gl_FragCoord.xy) - 0.5) / 255.0, 1.0); return; }
  float h = clamp((0.56 - p.y) / 0.56, 0.0, 1.0);
  vec2 sp = (vUv - 0.5) * vec2(uAspect, 1.0);
  float sd = length(sp - uSun), md = length(sp - uMoon);
  vec3 c = heaven(sp, h, sd, md);
  for (int i = 0; i < ${SLOTS}; i++) act(uAct[i], sp, h, c, px(sp));
  vec2 cu = vec2(0.5 + (p.x - 0.5) * ${(PLATE / CLOUD).toFixed(5)} + uDrift * (0.6 + 0.4 * h), p.y / ${CLOUD_CUT.toFixed(2)});
  float lod = max(0.0, log2(slope.x * ${(PLATE / CLOUD).toFixed(5)} * 2880.0));
  cu += (vec2(drops(cu * 9.0 + uTime * 0.012), drops(cu * 9.0 + 40.0 - uTime * 0.01)) - 0.5) * vec2(0.004, 0.008);
  vec4 cl = pairLod(uCloudA, uCloudB, cu, uMix, lod);
  float low = smoothstep(0.0, 0.16, h);
  cl *= mix(0.55, 1.0, low) * step(cu.y, 1.0);
  float a = cl.a;
  cl.rgb *= tri(uCloudTint, vec3(1.08, 1.0, 0.96), vec3(0.84, 0.94, 1.16), uNight);
  cl.rgb *= mix(1.0, 0.40 + 0.80 * uLit * exp(-md * 2.6), uNight);
  cl.rgb += (1.0 - 0.85 * uWet) * a * (1.0 - a) * tri(vec3(0.5, 0.42, 0.3) * exp(-sd * 3.0), vec3(1.25, 0.62, 0.24) * exp(-sd * 2.6), vec3(0.45, 0.55, 0.75) * uLit * exp(-md * 7.0), uNight);
  cl.rgb += (1.0 - 0.85 * uWet) * a * uGold * vec3(0.30, 0.13, 0.03) * exp(-sd * 3.2);
  float strike = 0.0;
  if (uBolt.z > 0.003) {
    vec2 e = sp - vec2(uBolt.x, 0.17);
    cl.rgb += (a * 0.85 + 0.05) * exp(-dot(e, e * vec2(1.0, 2.2)) * 7.0) * uBolt.z * vec3(0.66, 0.72, 1.0) * mix(0.42, 1.0, uNight);
    strike = lightning(sp, px(sp));
  }
  if (uWet > 0.003) {
    float veil = fbm(vec2(p.x * 3.2 - uTime * 0.010, p.y * 7.0)) * 0.5 + 0.5;
    vec3 grey = tri(vec3(0.50, 0.55, 0.61), vec3(0.56, 0.45, 0.45), vec3(0.040, 0.052, 0.085), uNight);
    c = mix(c, grey * (0.75 + 0.5 * h) * veil * 1.25, uWet * mix(0.90, 0.78, uNight));
    cl.rgb *= mix(vec3(1.0), mix(vec3(0.56, 0.60, 0.66), vec3(0.62), uNight), uWet);
  }
  c = c * (1.0 - a) + cl.rgb;
  c += strike * vec3(0.82, 0.86, 1.0) * (1.0 - 0.75 * a * smoothstep(0.08, 0.22, sp.y));
  if (uBow > 0.003) {
    vec2 e = sp - vec2(uAspect * 0.5 - 0.42, -0.40);
    float d = length(e), one = (d - 0.600) / 0.040, two = (d - 0.768) / 0.060, soft = 0.55 + 0.45 * noise(sp * 3.0 + 4.0);
    c += uBow * (1.0 - 0.45 * uGold) * soft * smoothstep(0.62, 0.05, h) * (1.0 - uNight) * (0.23 * band(one) + 0.075 * band(1.0 - two) + 0.035 * smoothstep(0.60, 0.40, d));
  }
  if (uVeil > 0.001) c = mix(c, SNOWFOG * (0.86 + 0.14 * fbm(p * vec2(3.2, 7.0))), uVeil * mix(0.66, 0.40, h));
  c = c * (1.0 - s.a) + s.rgb;
  o = vec4(morn(c) + (hash(gl_FragCoord.xy) - 0.5) / 255.0, 1.0);
}`;

const SHADE_VS = `#version 300 es
precision highp float;
in vec3 aPos;
uniform mat4 uVP;
uniform float uShift, uShade;
out float vK;
${COMMON}
void main() { vK = uShade > 0.003 ? shaded(aPos.xz, uShift) * uShade : 0.0; gl_Position = uVP * vec4(aPos, 1.0); }`;
const SHADE_FS = `#version 300 es
precision highp float;
in float vK;
out vec4 o;
uniform vec2 uFit, uRes;
uniform sampler2D uSnowA, uSnowB;
${COMMON}
void main() {
  if (vK < 0.002) { o = vec4(1.0); return; }
  float k = vK * smoothstep(0.9, 1.0, pairLod(uSnowA, uSnowB, plate(gl_FragCoord.xy / uRes, uFit), uMix, 0.0).a);
  o = vec4(1.0 - k * vec3(1.0, 0.92, 0.74), 1.0);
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
uniform float uTime, uNight, uLit, uVeil;
uniform vec2 uFit, uRes;
uniform sampler2D uSnowA, uSnowB, uTrail;
${COMMON}
${FOG}
const vec2 STEP = vec2(${(1 / TRAIL_W).toFixed(8)}, ${(1 / TRAIL_H).toFixed(8)});
float deep(vec2 t) { return (texture(uTrail, t).r - 0.50196) * 1.99; }
void main() {
  vec2 p = plate(gl_FragCoord.xy / uRes, uFit);
  vec4 s = pair(uSnowA, uSnowB, p, uMix);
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
  if (uGold > 0.5) L = vec3(${LOW_SUN.map(v => v.toFixed(4)).join(",")});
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
  c = mix(c, tri(vec3(0.97, 0.975, 0.985), vec3(1.0, 0.82, 0.70), vec3(0.42, 0.52, 0.7) * (0.6 + 0.4 * uLit), uNight), powder * gust * 0.34 * smoothstep(3.0, 7.0, d));
  vec2 gp = vec2(a * 420.0, log(d) * 420.0), gc = floor(gp);
  float pick = hash(gc), tw = pow(0.5 + 0.5 * sin(uTime * (0.7 + pick * 1.6) + hash(gc + 4.0) * 60.0), 24.0);
  float spark = step(0.988, pick) * smoothstep(0.32, 0.0, length(fract(gp) - 0.5)) * tw;
  c += spark * mix(vec3(0.7, 0.66, 0.6) * smoothstep(0.55, 0.9, base.r), vec3(0.5, 0.62, 0.8) * uLit * smoothstep(0.12, 0.5, base.b), uNight);
  c = morn(snowfog(vec4(c, 1.0), p.y));
  o = vec4(c, 1.0) * smoothstep(0.9, 1.0, s.a);
}`;

const TREE_VS = `#version 300 es
precision highp float;
uniform vec4 uBox;
uniform vec2 uFit;
uniform float uShift, uShade;
out vec2 vT;
flat out vec3 vShade;
${COMMON}
void main() {
  vShade = 1.0 - shaded(vec2(1.8, -16.5), uShift) * uShade * 0.8 * vec3(1.0, 0.92, 0.74);
  vec2 c = vec2(gl_VertexID & 1, gl_VertexID >> 1);
  vT = c;
  vec2 p = mix(uBox.xy, uBox.zw, c);
  vec2 uv = (vec2(p.x, 1.0 - p.y) - 0.5) / uFit + 0.5;
  gl_Position = vec4(uv * 2.0 - 1.0, 0.0, 1.0);
}`;
const TREE_FS = `#version 300 es
precision highp float;
in vec2 vT;
flat in vec3 vShade;
out vec4 o;
uniform float uTime, uNight, uLit, uStiff, uWet, uVeil, uFlash;
uniform sampler2D uTreeA, uTreeB;
${COMMON}
${FOG}
void main() {
  float up = clamp((0.72 - vT.y) / 0.72, 0.0, 1.0), out_ = abs(vT.x - 0.5) * 2.0;
  float gust = 0.35 + 0.65 * noise(vec2(uTime * 0.22, 9.0));
  float limb = up * (0.35 + 0.65 * max(up, out_));
  vec2 sway = vec2(sin(uTime * 1.05 + vT.x * 2.0 + vT.y * 1.5) * 0.0034 + 0.003, 0.0) * gust;
  sway += (vec2(noise(vT * 5.0 + vec2(uTime * 0.8, 0.0)), noise(vT * 5.0 + vec2(30.0, uTime * 0.7))) - 0.5) * 0.0075 * gust;
  vec4 c = pair(uTreeA, uTreeB, vT - sway * limb * uStiff, uMix);
  c.rgb *= mix(1.0, 0.72 + 0.28 * uLit, uNight);
  c.rgb = soak(dusk(c.rgb, uNight), uWet * mix(0.9, 0.6, uNight)) * vShade * (1.0 + uFlash * mix(0.25, 1.2, uNight));
  if (uVeil > 0.001) c.rgb = mix(c.rgb, SNOWFOG * c.a, uVeil * 0.30);
  o = vec4(morn(c.rgb), c.a);
}`;

const TUFT_VS = `#version 300 es
precision highp float;
in vec2 aQuad;
in vec4 aSpot;
in vec3 aLook;
in vec2 aBend;
uniform mat4 uVP;
uniform vec2 uFit;
uniform float uNight, uBlend, uGuard, uShift, uShade;
uniform vec2 uHem[56];
uniform vec3 uToneA, uToneB;
uniform sampler2D uSnowA, uSnowB;
out vec2 vUv;
out float vRise, vFar;
out vec3 vTone;
${COMMON}
void main() {
  float t = aQuad.y, h = aSpot.w;
  vFar = smoothstep(8.0, 26.0, 6.0 - aSpot.z);
  vec2 hem = uHem[int(aLook.x + 0.5) * 7 + (gl_VertexID >> 1)];
  float slack = hem.y > hem.x ? mix(0.006, 0.035, vFar) : 0.0, u = clamp(mix(hem.x - slack, hem.y + slack, aQuad.x), 0.0, 1.0);
  vec2 b = aBend;
  float l = length(b);
  if (l > 1.2) { b *= 1.2 / l; l = 1.2; }
  vec3 p = aSpot.xyz + vec3(((aLook.y > 0.5 ? 1.0 - u : u) - 0.5) * 1.16 * h, (t * 1.16 - 0.02) * h, 0.0);
  p.xz += b * t * t * h * 0.95;
  p.y -= l * l * 0.42 * t * t * h;
  float col = mod(aLook.x, 4.0), row = floor(aLook.x / 4.0 + 0.01);
  vUv = vec2((col + mix(0.004, 0.996, u)) / 4.0, (row + 1.0 - mix(0.004, 0.996, t)) / 2.0);
  vRise = t;
  gl_Position = uVP * vec4(p, 1.0);
  vTone = vec3(1.0);
  if (uBlend > 0.0) {
    vec4 root = uVP * vec4(aSpot.xyz + vec3(0.0, h * 0.2, 0.0), 1.0);
    vec2 at = 0.5 + root.xy / root.w * 0.5 * uFit;
    at.y = 1.0 - at.y;
    vec4 a = textureLod(uSnowA, at, 4.5), n = uMix < 0.004 ? a : textureLod(uSnowB, at, 4.5);
    vec3 k = mix(a.rgb / max(a.a, 0.05) / uToneA, n.rgb / max(n.a, 0.05) / uToneB, uMix);
    vec3 near = mix(a.rgb, n.rgb, uMix);
    k = mix(k, vec3(1.0), uGuard * smoothstep(0.54, 0.66, (near.r - near.b) / max(near.r, 0.02)));
    vTone = mix(vec3(1.0), clamp(k, 0.25, 1.9), uBlend * step(0.3, a.a)) * (0.88 + 0.26 * fract(aLook.z * 7.3));
  }
  if (uShade > 0.003) vTone *= 1.0 - shaded(aSpot.xz, uShift) * uShade * vec3(1.0, 0.92, 0.74);
}`;
const TUFT_FS = `#version 300 es
precision highp float;
in vec2 vUv;
in float vRise, vFar;
in vec3 vTone;
out vec4 o;
uniform float uNight, uLit, uBlend, uWet, uFlash;
uniform vec3 uHazeDay, uHazeGold, uHazeNight;
uniform sampler2D uTuftA, uTuftB;
${COMMON}
void main() {
  vec4 c = pair(uTuftA, uTuftB, vUv, uMix);
  c.rgb *= mix(1.0, 0.72 + 0.28 * uLit, uNight) * mix(mix(0.78, 0.42, uBlend), 1.0, smoothstep(0.0, 0.3 + 0.16 * uBlend, vRise)) * vTone;
  c.rgb = mix(c.rgb, tri(uHazeDay, uHazeGold, uHazeNight, uNight) * c.a, vFar * mix(0.32, 0.06, uBlend));
  c.rgb = morn(soak(dusk(c.rgb, uNight), uWet * mix(1.0, 0.6, uNight)) * (1.0 + uFlash * mix(0.35, 1.6, uNight)));
  o = c * smoothstep(0.018, 0.07, vRise) * smoothstep(0.95, 0.9, vRise);
}`;

const FLAKE_VS = `#version 300 es
in vec4 aFlake;
uniform mat4 uVP;
uniform float uTime, uPx, uWide, uGale, uSnow;
out float vA, vSoft, vSeed, vShade;
out vec2 vLean;
void main() {
  float s = aFlake.w, r1 = fract(s * 91.7), r2 = fract(s * 17.3), depth = 1.15 + 21.0 * pow(aFlake.z, 1.12);
  vA = clamp((uSnow - r1 * 0.94) * 9.0, 0.0, 1.0);
  float w = depth * uWide + 1.4, tall = depth * 0.95 + 1.6, big = 0.0058 + 0.0072 * r2 * r2, fall = 0.60 + 28.0 * big + 0.16 * r1;
  float y = mod(aFlake.y * tall - uTime * fall, tall) - 0.17 * depth + 0.3, z = 6.0 - depth;
  vec2 eddy = vec2(sin(y * 1.15 + uTime * 0.62 + z * 0.55) + 0.55 * sin(y * 2.7 - uTime * 0.9 + z * 1.3), cos(y * 0.95 - uTime * 0.5 + z * 0.8));
  float x = (aFlake.x - 0.5) * 2.0 * w + uTime * 0.34 + uGale * (0.95 + 0.25 * r1) + eddy.x * 0.21 + sin(uTime * (1.5 + 1.7 * r1) + s * 40.0) * (0.028 + 0.05 * r2);
  x = mod(x + w, 2.0 * w) - w;
  z += eddy.y * 0.16 + cos(uTime * (1.3 + r2) + s * 23.0) * 0.05;
  vec4 c = uVP * vec4(x, y, z, 1.0);
  float size = big * uPx / max(c.w, 0.6), blur = clamp((2.9 - depth) / 1.5, 0.0, 1.0);
  size *= 1.0 + 1.1 * blur;
  float dot_ = max(size, 1.35);
  vA *= min(1.0, pow(size / dot_, 1.5) * 1.25) * mix(0.96, 0.32, blur) * smoothstep(23.0, 15.0, depth);
  vSoft = mix(0.50, 1.0, blur);
  vSeed = s * 60.0;
  vShade = 0.5 + 0.5 * sin(uTime * (1.1 + 2.3 * r1) + s * 70.0);
  vLean = normalize(vec2(0.30 + 0.2 * sin(s * 9.0), 1.0));
  gl_PointSize = min(dot_ * 1.35 + 1.0, 40.0);
  gl_Position = c;
}`;
const FLAKE_FS = `#version 300 es
precision highp float;
in float vA, vSoft, vSeed, vShade;
in vec2 vLean;
out vec4 o;
uniform float uNight, uLit, uGold;
void main() {
  vec2 q = (gl_PointCoord - 0.5) * 2.35;
  q = vec2(dot(q, vec2(vLean.y, -vLean.x)) * 1.16, dot(q, vLean) * 0.90);
  float an = atan(q.y, q.x) + vSeed, r = length(q) * (1.0 + 0.09 * sin(an * 3.0) + 0.08 * sin(an * 5.0 + vSeed));
  float a = smoothstep(1.0, 1.0 - vSoft, r) * vA;
  vec3 day = mix(vec3(0.70, 0.765, 0.85), vec3(1.0), smoothstep(0.15, 0.75, vShade + 0.35 * (0.5 - gl_PointCoord.y))), night = vec3(0.60, 0.70, 0.90) * (0.62 + 0.34 * uLit) * (0.72 + 0.4 * vShade);
  day *= mix(vec3(1.0), vec3(1.0, 0.83, 0.72), uGold);
  a *= mix(0.95, 0.66, uNight);
  o = vec4(mix(day, night, uNight) * a, a);
}`;

const LIFE_VS = `#version 300 es
in vec4 aFlake;
uniform mat4 uVP;
uniform float uTime, uPx, uNight, uGold, uKind, uWide, uWet;
uniform vec4 uCrown;
out float vGlow, vSeed, vFlap;
flat out float vKind, vPx, vWay;
${HILL}
void main() {
  float s = aFlake.w, size = 0.03, kind = uKind;
  vec3 p;
  vGlow = 1.0; vWay = 1.0;
  if (kind > 3.5 && aFlake.x < 0.1) kind = 5.0;
  if (kind > 4.5) {
    float a = uTime * (0.34 + 0.22 * s) + s * 6.2832, R = 2.6 + 4.0 * fract(s * 7.0);
    p = vec3(uCrown.x + cos(a) * R + sin(uTime * 1.1 + s * 9.0) * 0.5, uCrown.y + 0.4 + sin(a * 2.0 + s * 3.0) * 0.8 + s * 1.6, uCrown.z + sin(a) * R * 0.7);
    vWay = sin(a) > 0.0 ? -1.0 : 1.0;
    size = 0.92;
  } else if (kind > 3.5 || kind < 0.5) {
    float d = 2.6 + 15.0 * aFlake.z * aFlake.z;
    p = vec3((aFlake.x - 0.5) * 2.0 * d * uWide, 0.0, 6.0 - d);
    p += vec3(sin(uTime * 0.23 + s * 31.0) * 0.9 + sin(uTime * 0.71 + s * 17.0) * 0.25, 0.0, cos(uTime * 0.19 + s * 23.0) * 0.7);
    p.y = hill(p.xz) + 0.25 + aFlake.y * 1.5 + sin(uTime * 0.43 + s * 11.0) * 0.22;
    float blink = smoothstep(0.35, 1.0, sin(uTime * (0.7 + 0.8 * s) + s * 50.0));
    float dim = max(uNight, uGold * 0.72);
    size = mix(0.016, 0.15, dim);
    vGlow = mix(0.35 + 0.3 * sin(uTime * 0.9 + s * 40.0), blink, dim) * (1.0 - 0.9 * uWet);
  } else {
    float d = 2.2 + 18.0 * aFlake.z, tall = 5.2, fall = kind < 2.5 ? 0.34 : 0.52;
    float t = uTime * fall * (0.7 + 0.6 * s) + s * 37.0, drop = fract(aFlake.y + t / tall);
    bool tree = aFlake.x < 0.38;
    if (tree) { float a = s * 40.0; p = vec3(uCrown.x + cos(a) * uCrown.w * aFlake.z, 0.0, uCrown.z + sin(a) * uCrown.w * 0.8 * aFlake.z); tall = uCrown.w * 1.4; p.x += drop * 2.4; }
    else p = vec3((fract((aFlake.x - 0.38) / 0.62 + uTime * 0.012) - 0.5) * 2.0 * (d * uWide + 1.0), 0.0, 6.0 - d);
    float rock = uTime * (1.2 + s) + s * 9.0;
    p.x += sin(rock) * 0.30;
    p.z += cos(uTime * (0.8 + s) + s * 14.0) * 0.2;
    p.y = hill(p.xz) + (1.0 - drop) * tall + 0.055 * cos(rock * 2.0);
    vGlow = smoothstep(0.0, 0.06, drop) * smoothstep(1.0, 0.95, drop);
    size = kind < 2.5 ? 0.040 : 0.128;
    size *= 0.75 + 0.5 * fract(s * 13.0);
  }
  vec4 c = uVP * vec4(p, 1.0);
  vSeed = s; vKind = kind;
  vFlap = kind > 4.5 ? uTime * (5.0 + 2.0 * s) + s * 40.0 : uTime * (1.4 + 1.8 * s) + s * 30.0;
  gl_PointSize = clamp(size * uPx / c.w, 1.5, 90.0);
  vPx = 1.0 / gl_PointSize;
  gl_Position = c;
}`;
const LIFE_FS = `#version 300 es
precision highp float;
in float vGlow, vSeed, vFlap;
flat in float vKind, vPx, vWay;
out vec4 o;
uniform float uNight, uLit, uGold;
uniform sampler2D uSheet;
${LIFE_GLSL}
void main() {
  vec2 q = gl_PointCoord * 2.0 - 1.0;
  float r = length(q);
  if (vKind > 4.5) {
    float f = fract(vFlap) * 16.0;
    vec4 c = cellAt(uSheet, vec4(floor(f) * 128.0, 512.0, 128.0, 128.0) / SHEET.xyxy, vec2(0.5 + 0.5 * q.x * vWay, gl_PointCoord.y), vPx);
    o = vec4(c.rgb * mix(vec3(1.25), vec3(0.28, 0.30, 0.55), uNight) + c.a * mix(vec3(0.045, 0.03, 0.035), vec3(0.006, 0.006, 0.016), uNight), c.a) * 0.97;
  } else if (vKind > 3.5 || vKind < 0.5) {
    float core = smoothstep(0.24, 0.05, r), halo = pow(max(1.0 - r, 0.0), 2.6);
    vec3 fire = vKind > 3.5 ? vec3(1.0, 0.5, 0.12) : vec3(0.78, 1.0, 0.3);
    vec3 day = vKind > 3.5 ? vec3(1.0, 0.82, 0.6) : vec3(1.0, 0.98, 0.86);
    float a = smoothstep(1.0, 0.2, r) * vGlow * 0.6 * (1.0 - uNight) * (1.0 - uGold);
    o = vec4(day * a + (fire * halo * 0.75 + (fire * 0.4 + 0.6) * core) * vGlow * max(uNight, uGold * 0.72), a);
  } else {
    float an = vSeed * 40.0 + vFlap * 0.5, turn = cos(vFlap), tilt = (turn < 0.0 ? -1.0 : 1.0) * (0.10 + 0.90 * abs(turn));
    vec2 l = mat2(cos(an), sin(an), -sin(an), cos(an)) * q;
    bool leaf = vKind > 2.5;
    l.x = l.x / tilt + 0.16 * sin(vFlap) * l.y * l.y;
    vec4 c = cellAt(uSheet, vec4((leaf ? 0.0 : 512.0) + floor(fract(vSeed * 13.0) * 4.0) * 128.0, 640.0, 128.0, 128.0) / SHEET.xyxy, vec2(0.5 + 0.5 * l.x, 0.5 - 0.5 * l.y), vPx / abs(tilt)) * vGlow;
    float thin = 0.5 + 0.5 * sin(vFlap * 0.7 + vSeed * 9.0);
    c.rgb *= (turn < 0.0 ? 0.86 : 1.0) * (0.74 + 0.36 * abs(turn)) + (leaf ? vec3(0.30, 0.17, 0.03) : vec3(0.10, 0.05, 0.06)) * thin * (1.0 - abs(turn));
    c.rgb *= mix(vec3(1.0), vec3(1.10, 0.80, 0.64), uGold);
    c.rgb = mix(c.rgb, c.rgb * vec3(0.2, 0.25, 0.4) * (0.6 + 0.6 * uLit), uNight);
    o = c;
  }
}`;

const MIST_FS = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 o;
uniform float uTime, uNight, uMist, uLit;
uniform vec2 uFit;
uniform vec3 uHazeDay, uHazeGold, uHazeNight;
${COMMON}
void main() {
  vec2 p = plate(vUv, uFit);
  float y = p.y - 0.56 - 0.035 * cos((p.x - 0.55) * 5.0) + 0.035;
  float n = fbm(vec2(p.x * 4.5 - uTime * 0.018, p.y * 13.0 + uTime * 0.006)) * 0.65 + fbm(vec2(p.x * 9.0 + uTime * 0.024, p.y * 26.0)) * 0.45;
  float far = exp(-pow(max(abs(y) - 0.006, 0.0) * (y < 0.0 ? 15.0 : 9.0), 1.4)), low = smoothstep(0.02, 0.4, y) * 0.32;
  float a = uMist * clamp((far * 0.85 + low) * smoothstep(0.24, 0.82, n), 0.0, 0.72);
  vec3 c = morn(tri(uHazeDay * 1.08, uHazeGold * 1.25, uHazeNight * (1.5 + 0.7 * uLit), uNight));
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
uniform float uNight, uGold;
void main() {
  float r = length(gl_PointCoord - 0.5) * 2.0, k = pow(max(1.0 - r, 0.0), 2.2) * vK * mix(0.05, 0.42, max(uNight, uGold * 0.6));
  o = vec4(vec3(1.0, 0.44, 0.1) * k, 0.0);
}`;

const RAIN_FS = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 o;
uniform float uTime, uNight, uAspect, uWet, uLit;
${COMMON}
float sheet(vec2 p, float scale, float speed, float len, float seed) {
  p.x += p.y * 0.13;
  p *= vec2(scale, scale / len);
  float col = floor(p.x);
  p.y += uTime * speed * (0.8 + 0.4 * hash(vec2(col, seed))) + hash(vec2(col, seed + 3.0)) * 20.0;
  float row = floor(p.y), pick = hash(vec2(col + seed, row));
  vec2 f = fract(p) - vec2(0.2 + 0.6 * hash(vec2(row, col + seed)), 0.0);
  return step(1.0 - 0.55 * uWet, pick) * smoothstep(0.085, 0.0, abs(f.x)) * smoothstep(0.0, 0.25, f.y) * smoothstep(0.75, 0.55, f.y);
}
void main() {
  vec2 p = (vUv - 0.5) * vec2(uAspect, 1.0);
  float swell = 0.55 + 0.75 * fbm(vec2(p.x * 1.6 + p.y * 0.4 - uTime * 0.35, uTime * 0.22));
  float k = sheet(p, 62.0, 6.4, 10.0, 1.0) * 0.27 + sheet(p, 118.0, 8.2, 10.0, 7.0) * 0.24 + sheet(p, 205.0, 9.6, 9.0, 13.0) * 0.22;
  float far = smoothstep(0.30, 0.75, noise(vec2((p.x + p.y * 0.13) * 90.0, p.y * 5.0 + uTime * 9.0))) * 0.09;
  float a = (k + far) * swell * uWet, fog = uWet * 0.13 * swell * exp(-abs(vUv.y - 0.44) * 7.0);
  vec3 tint = tri(vec3(0.86, 0.91, 0.97), vec3(0.98, 0.82, 0.74), vec3(0.42, 0.52, 0.72) * (0.6 + 0.4 * uLit), uNight);
  a = clamp(a + fog, 0.0, 0.6);
  o = vec4(tint * a, a);
}`;

const SPLASH_VS = `#version 300 es
in vec4 aFlake;
uniform mat4 uVP;
uniform float uTime, uPx, uWide, uWet;
out float vAge, vSeed, vA;
${HILL}
void main() {
  float s = aFlake.w, rate = 2.1 + 1.3 * s, beat = uTime * rate + s * 31.0, turn = floor(beat), r1 = fract(sin(turn * 12.9 + s * 78.2) * 4375.5), r2 = fract(sin(turn * 39.3 + s * 11.1) * 2375.5);
  float d = 2.6 + 12.0 * pow(fract(aFlake.z + r1), 1.4), x = (fract(aFlake.x + r2) - 0.5) * 2.0 * d * uWide;
  vAge = fract(beat) / rate / 0.24;
  vSeed = s * 17.0 + r1;
  vA = step(vAge, 1.0) * step(fract(s * 7.7), uWet) * smoothstep(13.5, 7.0, d);
  vec4 c = uVP * vec4(x, hill(vec2(x, 6.0 - d)) + 0.10 + 0.16 * r1, 6.0 - d, 1.0);
  gl_Position = c;
  gl_PointSize = vA > 0.0 ? clamp(0.125 * uPx / c.w, 3.0, 52.0) : 0.0;
}`;
const SPLASH_FS = `#version 300 es
precision highp float;
in float vAge, vSeed, vA;
out vec4 o;
uniform float uNight, uLit, uGold;
void main() {
  vec2 q = gl_PointCoord * 2.0 - 1.0;
  q.y = -q.y - 0.55 + 1.0;
  float a = 0.0;
  for (int i = 0; i < 5; i++) {
    float f = float(i), h = fract(sin(f * 7.1 + vSeed * 3.0) * 91.7), dir = (f - 2.0) * 0.34 + (h - 0.5) * 0.3;
    vec2 at = vec2(dir * vAge, 0.05 + (1.7 + h) * vAge - 2.4 * vAge * vAge);
    a += smoothstep(0.062 + 0.045 * h, 0.02, length((q - at) * vec2(1.0, 0.72)));
  }
  a = clamp(a, 0.0, 1.0) * vA * (1.0 - vAge * vAge) * mix(0.80, 0.55, uNight);
  o = vec4((vec3(0.92, 0.95, 1.0) * (1.0 - uGold - uNight) + vec3(1.0, 0.85, 0.75) * uGold + vec3(0.40, 0.49, 0.66) * (0.6 + 0.4 * uLit) * uNight) * a, a);
}`;

const POWDER_VS = `#version 300 es
in vec4 aFlake;
uniform mat4 uVP;
uniform vec4 uPuff[2];
uniform float uPx;
out float vA, vSoft, vSeed, vShade;
out vec2 vLean;
void main() {
  vec4 puff = uPuff[gl_VertexID & 1];
  float s = aFlake.w, twig = floor(aFlake.x * 4.0), h1 = fract(sin(twig * 12.7 + puff.x * 3.1) * 437.5), h2 = fract(sin(twig * 39.1 + puff.y * 5.3) * 237.5), t = puff.w - h1 * 1.1 - 1.5 * aFlake.y * aFlake.y, fog = step(0.40, aFlake.z);
  float drop = t < 0.0 ? 0.0 : (0.75 + 0.95 * s) * mix(1.0, 0.72, fog) * (t - 0.45 * (1.0 - exp(-t / 0.45)));
  vec3 p = puff.xyz + vec3((h1 - 0.5) * 2.1 + (fract(aFlake.x * 4.0) - 0.5) * 0.42, (h2 - 0.5) * 1.1 + (fract(aFlake.z * 9.0) - 0.5) * 0.10, (h2 - 0.5) * 0.8);
  p += vec3(t * (0.16 + 0.42 * (1.0 - s)) + 0.07 * sin(t * 2.4 + s * 20.0), -drop, 0.06 * cos(t * 2.0 + s * 9.0));
  vec4 c = uVP * vec4(p, 1.0);
  vA = step(0.0, t) * smoothstep(0.0, 0.18, t) * smoothstep(3.8, 1.0, t) * step(puff.w, 5.5) * mix(1.0, 0.075 * smoothstep(3.6, 0.6, t), fog);
  vSoft = mix(0.7, 1.0, fog);
  vSeed = s * 60.0;
  vShade = 0.35 + 0.5 * s;
  vLean = vec2(0.0, 1.0);
  gl_Position = c;
  gl_PointSize = clamp(mix(0.016 + 0.030 * s * s, 0.10 + 0.16 * t, fog) * uPx / c.w, 1.6, 90.0);
}`;

function grains(size) {
  const out = new Uint8Array(size * size);
  for (const [cells, amp] of [[16, 0.6], [32, 0.27], [64, 0.13]]) {
    const grid = Float32Array.from({ length: cells * cells }, Math.random), step = size / cells, ease = t => t * t * (3 - 2 * t);
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      const i = Math.floor(x / step), j = Math.floor(y / step), u = ease(x / step - i), v = ease(y / step - j), i1 = (i + 1) % cells, j1 = ((j + 1) % cells) * cells, j0 = j * cells;
      out[y * size + x] += 255 * amp * ((grid[j0 + i] * (1 - u) + grid[j0 + i1] * u) * (1 - v) + (grid[j1 + i] * (1 - u) + grid[j1 + i1] * u) * v);
    }
  }
  return out;
}
const SHOWER = { spring: 0.62, summer: 1, autumn: 0.85, halloween: 0.4 };
function weather(season) {
  const rule = SHOWER[season], between = (a, b) => a + Math.random() * (b - a), ease = (v, to, dt, tau) => v + (to - v) * (1 - Math.exp(-dt / tau));
  let wet = 0, goal = 0, turn = rule ? between(240, 540) : Infinity, gust = 0, blow = 0, gale = 0, snow = 0.55, swell = Math.random() * 6.28, drift = Math.random() * 0.24 - 0.12, way = 1, pull = 1, bow = 0, clear = -Infinity;
  return {
    step(time, dt) {
      if (time > turn) { if (goal) clear = time; goal = goal ? 0 : rule * between(0.65, 1); turn = time + (goal ? between(30, 50) : between(300, 600)); }
      wet = ease(wet, goal, dt, 5);
      blow = Math.max(0, Math.sin(time * 0.071 + 1) * 0.6 + Math.sin(time * 0.173) * 0.5);
      gust = ease(gust, blow, dt, 2.5);
      gale += dt * gust * 2.6;
      snow = ease(snow, Math.min(1, 0.52 + 0.34 * Math.sin(time * 0.043 + swell) + 0.22 * gust), dt, 5);
      if (Math.abs(drift) > 0.14) way = -Math.sign(drift);
      pull = ease(pull, way, dt, 14);
      drift += pull * dt * (0.0011 + 0.0011 * gust);
      bow = ease(bow, time - clear > 3 && time - clear < 38 ? 1 : 0, dt, time - clear < 38 ? 5 : 8);
      return { wet, gust, gale, snow, drift, bow };
    },
  };
}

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
  const look = SEASONS[season], data = LAND[season], snowy = season === "winter", spooky = season === "halloween", blossom = season === "spring";
  const gl = canvas.getContext("webgl2", { antialias: false, alpha: false, powerPreference: "high-performance" });
  if (!gl) return null;
  const back = program(gl, FULL_VS, BACK_FS), field = program(gl, FIELD_VS, FIELD_FS), tree = program(gl, TREE_VS, TREE_FS);
  const tuft = program(gl, TUFT_VS, TUFT_FS), flake = snowy ? program(gl, FLAKE_VS, FLAKE_FS) : program(gl, LIFE_VS, LIFE_FS);
  const mist = snowy ? null : program(gl, FULL_VS, MIST_FS), shade = program(gl, SHADE_VS, SHADE_FS), glow = spooky ? program(gl, GLOW_VS, GLOW_FS) : null;
  const rain = snowy ? null : program(gl, FULL_VS, RAIN_FS), splash = snowy ? program(gl, POWDER_VS, FLAKE_FS) : program(gl, SPLASH_VS, SPLASH_FS), sprite = program(gl, SPRITE_VS, spriteFs(COMMON));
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
  gl.bindAttribLocation(shade.p, gl.getAttribLocation(field.p, "aPos"), "aPos");
  gl.linkProgram(shade.p);
  Object.keys(shade.u).forEach(name => { shade.u[name] = gl.getUniformLocation(shade.p, name); });
  attrib(field, "aPos", new Float32Array(pos), 3);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(idx), gl.STATIC_DRAW);

  const flakeVao = gl.createVertexArray();
  gl.bindVertexArray(flakeVao);
  attrib(flake, "aFlake", Float32Array.from({ length: look.flakes * 4 }, Math.random), 4);
  const SPLASHES = snowy ? 3000 : 1500, splashVao = gl.createVertexArray();
  gl.bindVertexArray(splashVao);
  attrib(splash, "aFlake", Float32Array.from({ length: SPLASHES * 4 }, Math.random), 4);
  const life = skyLife(), herd = [gl.createVertexArray(), gl.createVertexArray()].map(vao => {
    const buffer = gl.createBuffer();
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, 96 * life.size * 4, gl.DYNAMIC_DRAW);
    ["aAt", "aCell", "aMore", "aRest"].forEach((name, i) => {
      const loc = gl.getAttribLocation(sprite.p, name);
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, 4, gl.FLOAT, false, life.size * 4, i * 16);
      gl.vertexAttribDivisor(loc, 1);
    });
    return { vao, buffer };
  });
  const glowVao = glow && gl.createVertexArray();
  if (glow) { gl.bindVertexArray(glowVao); attrib(glow, "aLamp", new Float32Array(LAMPS.flatMap(([x, y, z]) => [x, y, z])), 3); }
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
    const order = Array.from({ length: data.length / TUFT }, (_, i) => i).sort((a, b) => data[a * TUFT + 2] - data[b * TUFT + 2]);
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
  const waited = [0, 0, 0, 0];
  let turnAt = 0, pace = 1 / 60;
  function swayTufts(time, dt) {
    pace += (dt - pace) * 0.05;
    const near = snowy ? 0 : Math.floor(count * 0.72) & ~3, share = near ? pace < 0.0062 ? 1 : pace < 0.0105 ? 2 : 4 : 0;
    for (let g = 0; g < 4; g++) waited[g] += dt;
    for (let k = 0; k < share; k++) { const g = turnAt++ & 3; swayPart(time, waited[g], g, near, 4); waited[g] = 0; }
    swayPart(time, dt, near, count, 1);
    gl.bindBuffer(gl.ARRAY_BUFFER, bendBuf);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, bend);
  }
  function swayPart(time, dt, from, to, stride) {
    const steps = Math.max(1, Math.ceil(dt / 0.012)), h = dt / steps, { spot, trait } = spots, ease = look.relax ? Math.exp(-dt / look.relax) : 0, gust = air.gust * 0.16;
    for (let i = from; i < to; i += stride) {
      const x = spot[i * 4], z = spot[i * 4 + 2], s = trait[i * 3 + 2];
      const wave = Math.sin(time * 0.75 - x * 0.35 + z * 0.12) * 0.5 + 0.5;
      const wx = 0.05 + gust * (0.6 + 0.4 * wave) + 0.13 * wave * wave + 0.035 * Math.sin(time * (2.6 + s * 1.4) + s * 40), wz = 0.03 * Math.sin(time * (1.9 + s) + s * 20);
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
  }

  const acts = skyActs(season), sky = weather(season);
  let air = sky.step(0, 0);
  let tex = null, sheet = null;
  const moods = {}, loading = {}, TONE = { day: 0, night: 1, dusk: 2 };
  const load = name => loading[name] ??= Promise.all(["ground", "tree", "tuft", "sky"].map(part => texture(file(`${season}-${part}-${name}.webp`)))).then(list => { if (!disposed) moods[name] = list; }).catch(error => { delete loading[name]; throw error; });
  const begin = name => Promise.all([load(name), texture(file("sky-life.webp")), fetch(file(`${season}-spots.bin`)).then(r => r.arrayBuffer())]).then(([, life_, spots_]) => {
    if (disposed) return;
    sheet = life_;
    plant(new Float32Array(spots_));
    project();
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
  let gold = 0, blend = 0, dawn = 0, storm = { flash: 0, bolt: [0, 0, 0, 0] }, shift = 0, dim = 0;
  const puffs = [[0, 0, 0, 9], [0, 0, 0, 9]];
  let puffAt = 6;
  function shake(time, dt) {
    puffs.forEach(p => { p[3] += dt; });
    if (time < puffAt || air.gust < 0.42) return;
    const spare = puffs.find(p => p[3] > 5.5);
    if (!spare) return;
    const a = Math.random() * 6.28, r = 0.5 + Math.random() * 1.5;
    spare.splice(0, 4, 1.8 + Math.cos(a) * r, hill(1.8, -16.5) + 3 + Math.random() * 1.7 - r * 0.35, -16.5 + Math.sin(a) * r * 0.7, 0);
    puffAt = time + 2.5 + Math.random() * 9;
  }
  const grain = gl.createTexture();
  gl.activeTexture(gl.TEXTURE7);
  gl.bindTexture(gl.TEXTURE_2D, grain);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, 256, 256, 0, gl.RED, gl.UNSIGNED_BYTE, grains(256));
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  function use(prog, time, night, textures) {
    const u = prog.u;
    gl.useProgram(prog.p);
    if (u.uTime) gl.uniform1f(u.uTime, time);
    if (u.uNight) gl.uniform1f(u.uNight, night);
    if (u.uGold) gl.uniform1f(u.uGold, gold);
    if (u.uMix) gl.uniform1f(u.uMix, blend);
    if (u.uDawn) gl.uniform1f(u.uDawn, dawn);
    if (u.uFlash) gl.uniform1f(u.uFlash, storm.flash);
    if (u.uNoise) gl.uniform1i(u.uNoise, 7);
    if (u.uShift) gl.uniform1f(u.uShift, shift);
    if (u.uShade) gl.uniform1f(u.uShade, dim);
    if (u.uRes) gl.uniform2f(u.uRes, canvas.width, canvas.height);
    if (u.uHazeGold) gl.uniform3fv(u.uHazeGold, look.hazeGold);
    if (u.uLit) gl.uniform1f(u.uLit, lit);
    if (u.uMoonlit) gl.uniform1f(u.uMoonlit, look.moon);
    if (u.uHazeDay) { gl.uniform3fv(u.uHazeDay, look.haze); gl.uniform3fv(u.uHazeNight, look.hazeNight); }
    if (u.uPx) gl.uniform1f(u.uPx, canvas.height / (2 * cam.half));
    if (u.uWide) gl.uniform1f(u.uWide, cam.half * aspect);
    if (u.uFit) gl.uniform2fv(u.uFit, fit);
    if (u.uVP) gl.uniformMatrix4fv(u.uVP, false, cam.vp);
    if (u.uAspect) gl.uniform1f(u.uAspect, aspect);
    if (u.uWet) gl.uniform1f(u.uWet, air.wet);
    if (u.uVeil) gl.uniform1f(u.uVeil, veiled());
    Object.entries(textures).forEach(([name, t], i) => { gl.activeTexture(gl.TEXTURE0 + i); gl.bindTexture(gl.TEXTURE_2D, t); gl.uniform1i(u[name], i); });
    return u;
  }

  const veiled = () => snowy ? Math.max(0, Math.min(1, (air.snow - 0.42) / 0.55)) : 0;
  const view = {
    get aspect() { return aspect; },
    get half() { return cam.half; },
    project(x, y, z) {
      const v = cam.vp, w = v[3] * x + v[7] * y + v[11] * z + v[15];
      return [(v[0] * x + v[4] * y + v[8] * z + v[12]) / w * aspect / 2, (v[1] * x + v[5] * y + v[9] * z + v[13]) / w / 2, 1 / (2 * cam.half * w)];
    },
    shade(x, y, z) {
      let s = 0;
      for (let i = 0; i < 6; i++) s = (y - hill(x - SUN[0] * s, z - SUN[2] * s)) / SUN[1];
      const gx = x - SUN[0] * s, gz = z - SUN[2] * s;
      return gz < 4 && gz > -14 ? this.project(gx, hill(gx, gz), gz) : null;
    },
  };
  function drawLife(list, { vao, buffer }, time, night, behind) {
    const n = Math.min(96, list.length / life.size);
    if (!n) return;
    const u = use(sprite, time, night, { uSheet: sheet, uSnowA: tex.a[0], uSnowB: tex.b[0] });
    gl.uniform1f(u.uBehind, behind ? 1 : 0);
    gl.uniform3fv(u.uCloudTint, look.cloud);
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, new Float32Array(list), 0, n * life.size);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, n);
  }

  function draw(time, dt, mood, cursor) {
    if (!sheet || !moods[mood.from] || !moods[mood.to]) return;
    tex = { a: moods[mood.from], b: moods[mood.to] };
    blend = mood.k * mood.k * (3 - 2 * mood.k);
    const weigh = name => (mood.from === name ? 1 - blend : 0) + (mood.to === name ? blend : 0), night = weigh("night"), day = weigh("day");
    gold = weigh("dusk"); dawn = mood.dawn ? 1 : 0;
    if (!cursor || (brush && brush.until < window.performance.now())) brush = null;
    gl.activeTexture(gl.TEXTURE0);
    if (snowy) heal(dt);
    air = sky.step(time, dt);
    shift = air.drift * 1500;
    dim = (0.46 * day + 0.30 * gold + 0.26 * lit * night) * (1 - air.wet) * (1 - 0.85 * veiled());
    if (snowy) shake(time, dt);
    const now = acts.step(time, night > 0.5 ? "night" : gold > 0.5 ? "dusk" : "day", air.wet), alive = life.step(now, view, Math.max(night, gold * 0.7));
    storm = acts.strike();
    swayTufts(time, dt);
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.depthMask(true);
    gl.clear(gl.DEPTH_BUFFER_BIT);
    gl.disable(gl.BLEND);
    gl.disable(gl.DEPTH_TEST);
    let u = use(back, time, night, { uSnowA: tex.a[0], uSnowB: tex.b[0], uCloudA: tex.a[3], uCloudB: tex.b[3], uSheet: sheet });
    gl.uniform2fv(u.uSun, cam.toScreen(angles(26 * day + 9.8 * gold - 5 * night, -34 * day - 27 * (1 - day))));
    gl.uniform4f(u.uBolt, storm.bolt[0] * aspect, storm.bolt[1], storm.bolt[2], storm.bolt[3]);
    gl.uniform1f(u.uBow, air.bow * (1 - air.wet));
    gl.uniform3fv(u.uGoldLow, look.gold[0]); gl.uniform3fv(u.uGoldMid, look.gold[1]); gl.uniform3fv(u.uGoldTop, look.gold[2]);
    gl.uniform2fv(u.uMoon, cam.toScreen(MOON));
    gl.uniform1f(u.uPhase, phase);
    gl.uniform1f(u.uDrift, air.drift);
    gl.uniform4fv(u["uAct[0]"], now);
    gl.uniform3fv(u.uDayLow, look.day[0]); gl.uniform3fv(u.uDayTop, look.day[1]);
    gl.uniform3fv(u.uNightLow, look.night[0]); gl.uniform3fv(u.uNightTop, look.night[1]); gl.uniform3fv(u.uCloudTint, look.cloud);
    gl.bindVertexArray(emptyVao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.enable(gl.DEPTH_TEST);
    if (!snowy) gl.colorMask(false, false, false, false);
    u = use(snowy ? field : shade, time, night, { uSnowA: tex.a[0], uSnowB: tex.b[0], uTrail: trailTex });
    gl.bindVertexArray(fieldVao);
    gl.drawElements(gl.TRIANGLES, idx.length, gl.UNSIGNED_SHORT, 0);
    gl.colorMask(true, true, true, true);

    gl.depthMask(false);
    gl.disable(gl.DEPTH_TEST);
    if (dim > 0.004) {
      gl.blendFunc(gl.ZERO, gl.SRC_COLOR);
      use(shade, time, night, { uSnowA: tex.a[0], uSnowB: tex.b[0] });
      gl.drawElements(gl.TRIANGLES, idx.length, gl.UNSIGNED_SHORT, 0);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    }
    drawLife(alive.far, herd[0], time, night, true);
    u = use(tree, time, night, { uTreeA: tex.a[1], uTreeB: tex.b[1] });
    gl.uniform4fv(u.uBox, data.tree);
    gl.uniform1f(u.uStiff, spooky ? 0.45 : snowy ? 1 : 1.35);
    gl.bindVertexArray(emptyVao);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    if (snowy && puffs.some(p => p[3] < 5.5)) {
      u = use(splash, time, night, {});
      gl.uniform4fv(u["uPuff[0]"], puffs.flat());
      gl.bindVertexArray(splashVao);
      gl.drawArrays(gl.POINTS, 0, SPLASHES);
    }

    gl.enable(gl.DEPTH_TEST);
    u = use(tuft, time, night, { uTuftA: tex.a[2], uTuftB: tex.b[2], uSnowA: tex.a[0], uSnowB: tex.b[0] });
    gl.uniform1f(u.uBlend, snowy ? 0 : 1);
    gl.uniform1f(u.uGuard, spooky ? 1 : 0);
    gl.uniform2fv(u["uHem[0]"], data.hem);
    gl.uniform3fv(u.uToneA, data.tone[TONE[mood.from]]); gl.uniform3fv(u.uToneB, data.tone[TONE[mood.to]]);
    gl.bindVertexArray(tuftVao);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 14, count);

    gl.disable(gl.DEPTH_TEST);
    drawLife(alive.near, herd[1], time, night, false);
    const haze = look.mist + 0.62 * gold * dawn + 0.12 * gold;
    if (mist && haze > 0.01) {
      u = use(mist, time, night, {});
      gl.uniform1f(u.uMist, Math.min(1, haze));
      gl.bindVertexArray(emptyVao);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
    if (glow) { use(glow, time, night, {}); gl.bindVertexArray(glowVao); gl.drawArrays(gl.POINTS, 0, LAMPS.length); }
    if (snowy) gl.enable(gl.DEPTH_TEST);
    u = use(flake, time, night, snowy ? {} : { uSheet: sheet });
    if (u.uKind) gl.uniform1f(u.uKind, look.flake);
    if (u.uGale) { gl.uniform1f(u.uGale, air.gale); gl.uniform1f(u.uSnow, air.snow); }
    if (u.uCrown) gl.uniform4f(u.uCrown, 1.8, hill(1.8, -16.5) + (blossom ? 5 : 3), -16.5, blossom ? 3.7 : 2.4);
    gl.bindVertexArray(flakeVao);
    gl.drawArrays(gl.POINTS, 0, Math.round(look.flakes * (weak ? quality : 1)));
    gl.disable(gl.DEPTH_TEST);
    if (!snowy && air.wet > 0.05) { use(splash, time, night, {}); gl.bindVertexArray(splashVao); gl.drawArrays(gl.POINTS, 0, Math.round(SPLASHES * (weak ? quality : 1))); }
    if (rain && air.wet > 0.01) { use(rain, time, night, {}); gl.bindVertexArray(emptyVao); gl.drawArrays(gl.TRIANGLES, 0, 3); }
    gl.depthMask(true);
    gl.disable(gl.BLEND);
    gl.bindVertexArray(null);
  }

  function dispose() {
    disposed = true;
    gl.getExtension("WEBGL_lose_context")?.loseContext();
  }
  return { begin, load, has: name => !!moods[name], resize, pick, stamp, draw, dispose, setQuality, quality: () => quality, weakGpu: () => weak };
}
