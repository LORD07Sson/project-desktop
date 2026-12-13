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

vec3 evalWave(vec2 p, float t, float offset) {
  float ax = abs(p.x);
  float morph = 0.5 + 0.5 * sin(t * 0.9 + offset * 3.14159);
  float curveU = pow(ax, 1.75) * 0.52;
  float curveV = pow(ax, 1.08) * 0.68;
  float arch = mix(curveU, curveV, morph);

  float raw = fract(p.y * 0.55 - arch - t * 0.22 + offset);
  float d = raw - 0.5;
  float disp = 0.022 + 0.018 * ax;

  float cyanBand = exp(-abs(d - disp * 1.45) * 28.0);
  float magBand = exp(-abs(d) * 32.0);
  float goldBand = exp(-abs(d + disp * 1.15) * 24.0);
  float warmBloom = smoothstep(0.32, 0.0, -d) * exp(-max(0.0, -d) * 5.2) * 0.62;
  float coolBloom = smoothstep(0.22, 0.0, d) * exp(-max(0.0, d) * 8.5) * 0.34;
  float coreWhite = exp(-abs(d + disp * 0.45) * 60.0) * 0.65;

  vec3 col = vec3(0.0);
  col += vec3(0.14, 0.72, 1.0) * (cyanBand * 1.15 + coolBloom);
  col += vec3(0.96, 0.24, 0.88) * (magBand * 1.1);
  col += vec3(1.0, 0.82, 0.32) * (goldBand * 1.15 + warmBloom);
  col += vec3(1.0, 0.98, 0.95) * coreWhite;
  return col;
}

void main() {
  float aspect = u_res.x / max(u_res.y, 1.0);
  vec2 p = vec2((v_uv.x - 0.34) * aspect, (1.0 - v_uv.y) * 2.0 - 1.0);

  vec3 w1 = evalWave(p, u_time, 0.0);
  vec3 w2 = evalWave(p, u_time * 0.92, 0.5) * 0.75;
  vec3 col = w1 + w2;

  float cusp = exp(-abs(p.x) * 3.8) * 0.3;
  col *= 1.0 + cusp;

  float maskX = smoothstep(0.84, 0.44, v_uv.x) * smoothstep(-0.02, 0.06, v_uv.x);
  float maskY = smoothstep(0.0, 0.08, v_uv.y) * smoothstep(1.0, 0.92, v_uv.y);
  col *= maskX * maskY;

  col = 1.0 - exp(-col * 1.2);
  float alpha = clamp(max(col.r, max(col.g, col.b)), 0.0, 1.0);
  gl_FragColor = vec4(col, alpha);
}
`;

let rafId = 0;
let glCtx = null;
let prog = null;
let uTime = null;
let uRes = null;
let startTs = 0;
let activeCanvas = null;

function reducedMotion() {
  if (currentMotion() === "off") return true;
  try { return window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches; } catch (_) { return false; }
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
  glCtx.useProgram(prog);
  glCtx.uniform1f(uTime, t);
  glCtx.uniform2f(uRes, activeCanvas.width, activeCanvas.height);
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
