import { currentMotion } from "./ui-prefs.js";

const VERT_SRC = `
attribute vec2 a_pos;
varying vec2 v_uv;
void main() {
  v_uv = a_pos * 0.5 + 0.5;
  gl_Position = vec4(a_pos, 0.0, 1.0);
}
`;

const FRAG_SRC = `
precision mediump float;
varying vec2 v_uv;
uniform float u_time;
uniform vec2 u_res;
uniform vec2 u_mouse;

vec3 evalWave(vec2 p, vec2 m, float t, float offset) {
  float ax = abs(p.x);
  float morph = 0.5 + 0.5 * sin(t * 0.72 + offset * 3.14159);
  float curveU = pow(ax, 1.8) * 0.44;
  float curveV = pow(ax, 1.12) * 0.56;
  float arch = mix(curveU, curveV, morph);

  float md = length(p - m);
  float bend = exp(-md * 2.2) * 0.14 * (m.y - p.y);

  float raw = fract(p.y * 0.42 - arch + bend - t * 0.15 + offset);
  float d = raw - 0.5;
  float edgeFade = smoothstep(0.42, 0.18, abs(d));
  float disp = 0.011 + 0.009 * ax;

  float cyanBand = exp(-abs(d - disp * 1.35) * 66.0);
  float magBand = exp(-abs(d) * 74.0);
  float goldBand = exp(-abs(d + disp * 1.15) * 56.0);
  float warmGlow = exp(-max(0.0, -d) * 20.0) * smoothstep(0.01, -0.02, d) * 0.26;
  float coreWhite = exp(-abs(d + disp * 0.35) * 110.0) * 0.52;

  vec3 col = vec3(0.0);
  col += vec3(0.16, 0.78, 1.0) * cyanBand * 0.92;
  col += vec3(0.95, 0.28, 0.88) * magBand * 0.86;
  col += vec3(1.0, 0.84, 0.38) * (goldBand * 0.92 + warmGlow);
  col += vec3(1.0, 0.98, 0.96) * coreWhite;
  return col * edgeFade;
}

float hash1(float n) {
  return fract(sin(n * 127.1 + 311.7) * 43758.5453);
}

vec3 evalBokeh(vec2 uv, float aspect, float t) {
  vec3 acc = vec3(0.0);
  for (int i = 0; i < 16; i++) {
    float fi = float(i);
    float rx = hash1(fi * 1.7 + 3.1);
    float ry = hash1(fi * 2.3 + 9.4);
    float spd = 0.018 + hash1(fi * 3.9) * 0.026;
    float sway = sin(t * (0.4 + hash1(fi * 5.1) * 0.5) + fi * 2.1) * 0.022;
    vec2 pos = vec2(rx * 0.92 + sway, fract(ry + t * spd));
    vec2 diff = vec2((uv.x - pos.x) * aspect, uv.y - pos.y);
    float r = length(diff);
    float size = 0.008 + hash1(fi * 7.3) * 0.022;
    float core = smoothstep(size, size * 0.15, r);
    float halo = exp(-r / (size * 1.35)) * 0.32;
    float pulse = 0.55 + 0.45 * sin(t * 1.3 + fi * 1.9);
    float vFade = smoothstep(0.0, 0.12, pos.y) * smoothstep(1.0, 0.86, pos.y);
    vec3 tint = mix(vec3(0.32, 0.82, 1.0), vec3(0.98, 0.45, 0.85), hash1(fi * 4.7));
    tint = mix(tint, vec3(1.0, 0.84, 0.45), step(0.68, hash1(fi * 6.2)));
    acc += tint * (core * 0.42 + halo) * pulse * vFade;
  }
  return acc;
}

void main() {
  float aspect = u_res.x / max(u_res.y, 1.0);
  vec2 p = vec2((v_uv.x - 0.34) * aspect, (1.0 - v_uv.y) * 2.0 - 1.0);
  vec2 m = vec2((u_mouse.x - 0.34) * aspect, (1.0 - u_mouse.y) * 2.0 - 1.0);

  vec3 wave = evalWave(p, m, u_time, 0.0);
  wave += evalWave(p, m, u_time * 0.94, 0.5) * 0.36;

  float maskX = smoothstep(0.76, 0.42, v_uv.x) * smoothstep(-0.02, 0.06, v_uv.x);
  float maskY = smoothstep(0.0, 0.1, v_uv.y) * smoothstep(1.0, 0.9, v_uv.y);
  vec3 col = wave * maskX * maskY;

  vec2 aPos1 = vec2(0.76 + sin(u_time * 0.35) * 0.04, 0.46 + cos(u_time * 0.28) * 0.05);
  vec2 aPos2 = vec2(0.84 + cos(u_time * 0.31) * 0.04, 0.68 + sin(u_time * 0.24) * 0.04);
  float a1 = exp(-length((v_uv - aPos1) * vec2(aspect, 1.0)) * 2.9);
  float a2 = exp(-length((v_uv - aPos2) * vec2(aspect, 1.0)) * 3.1);
  col += vec3(0.58, 0.28, 0.96) * a1 * 0.24;
  col += vec3(0.18, 0.72, 0.98) * a2 * 0.2;

  col += evalBokeh(v_uv, aspect, u_time) * 0.65;

  col = 1.0 - exp(-col * 0.95);
  float alpha = clamp(max(col.r, max(col.g, col.b)), 0.0, 1.0);
  gl_FragColor = vec4(col, alpha);
}
`;

let rafId = 0;
let glCtx = null;
let prog = null;
let uTime = null;
let uRes = null;
let uMouse = null;
let startTs = 0;
let activeCanvas = null;
let targetMx = 0.36;
let targetMy = 0.5;
let curMx = 0.36;
let curMy = 0.5;
let mouseBound = false;

function reducedMotion() {
  if (currentMotion() === "off") return true;
  try { return window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches; } catch (_) { return false; }
}

function onPointerMove(ev) {
  const screen = document.getElementById("auth-screen");
  if (!screen || screen.hidden) return;
  const w = window.innerWidth || 1;
  const h = window.innerHeight || 1;
  targetMx = Math.max(0, Math.min(1, ev.clientX / w));
  targetMy = Math.max(0, Math.min(1, ev.clientY / h));
}

function compile(gl, type, src) {
  const sh = gl.createShader(type);
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    gl.deleteShader(sh);
    return null;
  }
  return sh;
}

function initWebGL(canvas) {
  const gl = canvas.getContext("webgl", { alpha: true, antialias: false, premultipliedAlpha: true });
  if (!gl) return false;
  const vs = compile(gl, gl.VERTEX_SHADER, VERT_SRC);
  const fs = compile(gl, gl.FRAGMENT_SHADER, FRAG_SRC);
  if (!vs || !fs) return false;
  const p = gl.createProgram();
  gl.attachShader(p, vs);
  gl.attachShader(p, fs);
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) return false;

  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  const loc = gl.getAttribLocation(p, "a_pos");
  gl.enableVertexAttribArray(loc);
  gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);

  glCtx = gl;
  prog = p;
  uTime = gl.getUniformLocation(p, "u_time");
  uRes = gl.getUniformLocation(p, "u_res");
  uMouse = gl.getUniformLocation(p, "u_mouse");
  return true;
}

function resizeCanvas(canvas) {
  const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
  const w = Math.max(1, Math.floor(canvas.clientWidth * dpr));
  const h = Math.max(1, Math.floor(canvas.clientHeight * dpr));
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  if (glCtx) glCtx.viewport(0, 0, w, h);
}

function drawFrame() {
  if (!activeCanvas || !glCtx || !prog) return;
  const screen = document.getElementById("auth-screen");
  if (!screen || screen.hidden) {
    stopAuthCaustic();
    return;
  }
  resizeCanvas(activeCanvas);
  const t = (Date.now() - startTs) * 0.001;
  curMx += (targetMx - curMx) * 0.08;
  curMy += (targetMy - curMy) * 0.08;
  glCtx.useProgram(prog);
  glCtx.uniform1f(uTime, t);
  glCtx.uniform2f(uRes, activeCanvas.width, activeCanvas.height);
  glCtx.uniform2f(uMouse, curMx, curMy);
  glCtx.clearColor(0, 0, 0, 0);
  glCtx.clear(glCtx.COLOR_BUFFER_BIT);
  glCtx.drawArrays(glCtx.TRIANGLE_STRIP, 0, 4);
  if (!reducedMotion()) {
    rafId = requestAnimationFrame(drawFrame);
  }
}

export function startAuthCaustic() {
  const canvas = document.getElementById("auth-caustic");
  if (!canvas) return;
  stopAuthCaustic();
  activeCanvas = canvas;
  if (!glCtx) {
    if (!initWebGL(canvas)) return;
  }
  if (!mouseBound) {
    mouseBound = true;
    window.addEventListener("pointermove", onPointerMove, { passive: true });
  }
  startTs = Date.now();
  canvas.classList.add("on");
  rafId = requestAnimationFrame(drawFrame);
}

export function stopAuthCaustic() {
  if (rafId) {
    cancelAnimationFrame(rafId);
    rafId = 0;
  }
}
