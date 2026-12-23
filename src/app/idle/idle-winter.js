import snowDay from "./snow-day.webp?url";
import snowNight from "./snow-night.webp?url";
import treeDay from "./tree-day.webp?url";
import treeNight from "./tree-night.webp?url";
import tuftDay from "./tuft-day.webp?url";
import tuftNight from "./tuft-night.webp?url";
import cloudDay from "./cloud-day.webp?url";
import cloudNight from "./cloud-night.webp?url";
import spotsUrl from "./spots.bin?url";
import { TREE_BOX } from "./tree-box.js";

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
const FLAKES = 1500;
const TUFT = 7;

const angles = (el, az) => { const e = el * Math.PI / 180, a = az * Math.PI / 180; return [Math.sin(a) * Math.cos(e), Math.sin(e), -Math.cos(a) * Math.cos(e)]; };
const SUN = angles(26, -34);
const MOON = angles(19, 16);

function hill(x, z) {
  const ridge = 3.0 * Math.exp(-(((z + 16.0) / 8.5) ** 2));
  const side = 1.0 - 0.18 * Math.min(Math.abs(x) / 22.0, 1.0);
  return ridge * side + 0.35 * Math.sin(x * 0.17 + 0.8) * Math.exp(-(((z + 12.0) / 10.0) ** 2));
}

const COMMON = `
float hash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p), u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), u.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), u.x), u.y);
}
float fbm(vec2 p) { float v = 0.0, a = 0.5; for (int i = 0; i < 4; i++) { v += a * noise(p); p = p * 2.03 + 7.1; a *= 0.5; } return v; }
vec2 plate(vec2 uv, vec2 fit) { vec2 p = 0.5 + (uv - 0.5) * fit; return vec2(p.x, 1.0 - p.y); }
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
uniform sampler2D uSnowA, uSnowB, uCloudA, uCloudB;
${COMMON}
void main() {
  vec2 p = plate(vUv, uFit);
  float h = clamp((0.56 - p.y) / 0.56, 0.0, 1.0);
  vec2 sp = (vUv - 0.5) * vec2(uAspect, 1.0);
  float sd = length(sp - uSun), md = length(sp - uMoon);
  vec3 day = mix(vec3(0.77, 0.85, 0.93), vec3(0.25, 0.45, 0.74), pow(h, 0.72));
  float glare = 0.34 * exp(-sd * 3.0) + 0.5 * exp(-sd * 9.0) + 0.9 * exp(-sd * sd * 900.0);
  day = 1.0 - (1.0 - day) * exp(-glare * vec3(2.3, 1.75, 1.15));
  vec3 night = mix(vec3(0.07, 0.115, 0.23), vec3(0.012, 0.024, 0.07), pow(h, 0.6));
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
  cl.rgb *= mix(1.0, 0.34 + 0.75 * uLit * exp(-md * 3.0), uNight);
  cl.rgb += a * (1.0 - a) * mix(vec3(0.5, 0.42, 0.3) * exp(-sd * 3.0), vec3(0.45, 0.55, 0.75) * uLit * exp(-md * 7.0), uNight);
  c = c * (1.0 - a) + cl.rgb;
  vec4 s = pair(uSnowA, uSnowB, p, uNight);
  s.rgb *= mix(1.0, 0.72 + 0.28 * uLit, uNight);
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
uniform float uTime, uNight, uLit;
uniform sampler2D uTreeA, uTreeB;
${COMMON}
void main() {
  float up = clamp((0.72 - vT.y) / 0.72, 0.0, 1.0), out_ = abs(vT.x - 0.5) * 2.0;
  float gust = 0.35 + 0.65 * noise(vec2(uTime * 0.22, 9.0));
  float limb = up * (0.35 + 0.65 * max(up, out_));
  vec2 sway = vec2(sin(uTime * 1.05 + vT.x * 2.0 + vT.y * 1.5) * 0.0034 + 0.003, 0.0) * gust;
  sway += (vec2(noise(vT * 5.0 + vec2(uTime * 0.8, 0.0)), noise(vT * 5.0 + vec2(30.0, uTime * 0.7))) - 0.5) * 0.0075 * gust;
  vec4 c = pair(uTreeA, uTreeB, vT - sway * limb, uNight);
  c.rgb *= mix(1.0, 0.72 + 0.28 * uLit, uNight);
  o = c;
}`;

const TUFT_VS = `#version 300 es
in vec2 aQuad;
in vec4 aSpot;
in vec3 aLook;
in vec2 aBend;
uniform mat4 uVP;
out vec2 vUv;
out float vRise, vFar;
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
}`;
const TUFT_FS = `#version 300 es
precision highp float;
in vec2 vUv;
in float vRise, vFar;
out vec4 o;
uniform float uNight, uLit;
uniform sampler2D uTuftA, uTuftB;
${COMMON}
void main() {
  vec4 c = pair(uTuftA, uTuftB, vUv, uNight);
  c.rgb *= mix(1.0, 0.72 + 0.28 * uLit, uNight) * mix(0.78, 1.0, smoothstep(0.0, 0.3, vRise));
  c.rgb = mix(c.rgb, mix(vec3(0.74, 0.79, 0.86), vec3(0.09, 0.13, 0.24), uNight) * c.a, vFar * 0.32);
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

export function buildWinter(canvas, { program, moonPhase, isWeakGpu, minQuality }) {
  const gl = canvas.getContext("webgl2", { antialias: false, alpha: false, powerPreference: "high-performance" });
  if (!gl) return null;
  const back = program(gl, FULL_VS, BACK_FS), field = program(gl, FIELD_VS, FIELD_FS), tree = program(gl, TREE_VS, TREE_FS);
  const tuft = program(gl, TUFT_VS, TUFT_FS), flake = program(gl, FLAKE_VS, FLAKE_FS);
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
  attrib(field, "aPos", new Float32Array(pos), 3);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(idx), gl.STATIC_DRAW);

  const flakeVao = gl.createVertexArray();
  gl.bindVertexArray(flakeVao);
  attrib(flake, "aFlake", Float32Array.from({ length: FLAKES * 4 }, Math.random), 4);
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

  let spots = null, bend = null, speed = null, bendBuf = null, tuftVao = null, count = 0;
  function plant(data) {
    count = data.length / TUFT;
    const order = Array.from({ length: count }, (_, i) => i).sort((a, b) => data[a * TUFT + 2] - data[b * TUFT + 2]);
    const spot = new Float32Array(count * 4), look = new Float32Array(count * 3);
    order.forEach((from, i) => { spot.set(data.subarray(from * TUFT, from * TUFT + 4), i * 4); look.set(data.subarray(from * TUFT + 4, from * TUFT + 7), i * 3); });
    spots = { spot, look };
    bend = new Float32Array(count * 2); speed = new Float32Array(count * 2);
    tuftVao = gl.createVertexArray();
    gl.bindVertexArray(tuftVao);
    const quad = [];
    for (let k = 0; k <= 6; k++) quad.push(0, k / 6, 1, k / 6);
    attrib(tuft, "aQuad", new Float32Array(quad), 2);
    attrib(tuft, "aSpot", spot, 4, 1);
    attrib(tuft, "aLook", look, 3, 1);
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
    const steps = Math.max(1, Math.ceil(dt / 0.012)), h = dt / steps, { spot, look } = spots;
    for (let i = 0; i < count; i++) {
      const x = spot[i * 4], z = spot[i * 4 + 2], s = look[i * 3 + 2];
      const wave = Math.sin(time * 0.75 - x * 0.35 + z * 0.12) * 0.5 + 0.5;
      const wx = 0.05 + 0.13 * wave * wave + 0.035 * Math.sin(time * (2.6 + s * 1.4) + s * 40), wz = 0.03 * Math.sin(time * (1.9 + s) + s * 20);
      let px = 0, pz = 0;
      if (brush) {
        const dx = seen[i * 3] - brush.sx, l = Math.hypot(dx, seen[i * 3 + 1] - brush.sy), R = seen[i * 3 + 2];
        if (l < R) { const f = (1 - l / R) * 2.1; px = (brush.dx * 0.8 + dx / R * 0.5) * f; pz = brush.dz * 0.5 * f; }
      }
      const stiff = 46 + s * 30, damp = 3.1 + s * 1.2, a = i * 2;
      for (let k = 0; k < steps; k++) {
        speed[a] += ((wx + px - bend[a]) * stiff - speed[a] * damp) * h; bend[a] += speed[a] * h;
        speed[a + 1] += ((wz + pz - bend[a + 1]) * stiff - speed[a + 1] * damp) * h; bend[a + 1] += speed[a + 1] * h;
      }
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, bendBuf);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, bend);
  }

  let tex = null;
  const ready = Promise.all([snowDay, snowNight, treeDay, treeNight, tuftDay, tuftNight, cloudDay, cloudNight].map(texture).concat(fetch(spotsUrl).then(r => r.arrayBuffer()))).then(list => {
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
    if (len < 6 + d * 0.3) {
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
    heal(dt);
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
    gl.bindVertexArray(emptyVao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.enable(gl.DEPTH_TEST);
    u = use(field, time, night, { uSnowA: tex[0], uSnowB: tex[1], uTrail: trailTex });
    gl.uniform2f(u.uRes, canvas.width, canvas.height);
    gl.bindVertexArray(fieldVao);
    gl.drawElements(gl.TRIANGLES, idx.length, gl.UNSIGNED_SHORT, 0);

    gl.depthMask(false);
    gl.disable(gl.DEPTH_TEST);
    u = use(tree, time, night, { uTreeA: tex[2], uTreeB: tex[3] });
    gl.uniform4fv(u.uBox, TREE_BOX);
    gl.bindVertexArray(emptyVao);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

    gl.enable(gl.DEPTH_TEST);
    use(tuft, time, night, { uTuftA: tex[4], uTuftB: tex[5] });
    gl.bindVertexArray(tuftVao);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 14, count);

    gl.disable(gl.DEPTH_TEST);
    u = use(flake, time, night, {});
    gl.uniform1f(u.uPx, canvas.height / (2 * cam.half));
    gl.uniform1f(u.uWide, cam.half * aspect);
    gl.bindVertexArray(flakeVao);
    gl.drawArrays(gl.POINTS, 0, Math.round(FLAKES * (weak ? quality : 1)));
    gl.depthMask(true);
    gl.disable(gl.BLEND);
    gl.bindVertexArray(null);
  }

  function dispose() { disposed = true; gl.getExtension("WEBGL_lose_context")?.loseContext(); }
  return { ready, resize, pick, stamp, draw, dispose, setQuality, quality: () => quality, weakGpu: () => weak };
}
