const BANDS = [[45, 130], [130, 350], [350, 1000], [1000, 3000], [3000, 9000]];
const PILL_ORDER = [3, 1, 0, 2, 4];
const MIRROR = [4, 3, 2, 1, 0];
const MIN_H = 3;
const MAX_H = 14;
const FRAME_MS = 15;
const SILENCE_DB = -85;
const MIN_SPAN_DB = 14;

const root = document.documentElement;
const reducedQuery = window.matchMedia?.("(prefers-reduced-motion: reduce)");

let source = null;
let analyser = null;
let bins = null;
let bands = [];
let raf = 0;
let lastFrame = 0;

const canRun = () => !!analyser && !document.hidden && root.dataset.paused !== "1"
  && root.dataset.motion !== "off" && !reducedQuery?.matches;

function groups() {
  const [left, right] = document.querySelectorAll("#lofi-panel:not([hidden]) .lr-eq");
  return [
    [document.querySelector("#lofi-btn .li-wave"), PILL_ORDER],
    [left, null],
    [right, MIRROR],
  ].filter(([el]) => el);
}

function bandLevel(band, dt) {
  let sum = 0;
  for (let i = band.from; i <= band.to; i++) sum += 10 ** (bins[i] / 10);
  const db = Math.max(SILENCE_DB, 10 * Math.log10(sum / (band.to - band.from + 1) || 1e-12));
  if (band.hi === null) { band.hi = db; band.lo = db - MIN_SPAN_DB; }
  band.hi = db > band.hi ? db : band.hi + (db - band.hi) * Math.min(1, dt / 6000);
  band.lo = db < band.lo ? band.lo + (db - band.lo) * Math.min(1, dt / 250) : band.lo + (db - band.lo) * Math.min(1, dt / 4000);
  const span = Math.max(MIN_SPAN_DB, band.hi - band.lo);
  const target = db <= SILENCE_DB ? 0 : Math.min(1, Math.max(0, 1 - (band.hi - db) / span));
  band.level += (target - band.level) * Math.min(1, dt / (target > band.level ? 28 : 130));
  return band.level;
}

function frame(now) {
  raf = 0;
  if (!canRun()) return;
  raf = requestAnimationFrame(frame);
  const dt = now - lastFrame;
  if (dt < FRAME_MS) return;
  lastFrame = now;
  analyser.getFloatFrequencyData(bins);
  const heights = bands.map(b => `${(MIN_H + bandLevel(b, Math.min(dt, 100)) * (MAX_H - MIN_H)).toFixed(1)}px`);
  for (const [el, order] of groups()) {
    for (let i = 0; i < el.children.length; i++) {
      const h = heights[order ? order[i] : i];
      if (el.children[i].style.height !== h) el.children[i].style.height = h;
    }
  }
}

function wake() {
  if (raf || !canRun()) return;
  lastFrame = window.performance.now();
  raf = requestAnimationFrame(frame);
}

export function attachPulse(ctx, audio) {
  detachPulse();
  try {
    const stream = audio.captureStream();
    if (!stream.getAudioTracks().length) return;
    source = ctx.createMediaStreamSource(stream);
    analyser = ctx.createAnalyser();
    analyser.fftSize = 2048;
    analyser.smoothingTimeConstant = 0;
    source.connect(analyser);
  } catch (_) {
    detachPulse();
    return;
  }
  bins = new Float32Array(analyser.frequencyBinCount);
  const hz = ctx.sampleRate / analyser.fftSize;
  bands = BANDS.map(([from, to]) => ({
    from: Math.max(1, Math.round(from / hz)),
    to: Math.min(bins.length - 1, Math.round(to / hz)),
    hi: null, lo: 0, level: 0,
  }));
  root.dataset.lofiLive = "1";
  wake();
}

export function detachPulse() {
  if (raf) cancelAnimationFrame(raf);
  raf = 0;
  if (source) {
    source.disconnect();
    source.mediaStream.getTracks().forEach(t => t.stop());
  }
  source = null;
  analyser = null;
  delete root.dataset.lofiLive;
  document.querySelectorAll("#lofi-btn .li-wave i, #lofi-panel .lr-eq i").forEach(i => i.style.removeProperty("height"));
}

new MutationObserver(wake).observe(root, { attributes: true, attributeFilter: ["data-paused", "data-motion"] });
document.addEventListener("visibilitychange", wake);
reducedQuery?.addEventListener?.("change", wake);
