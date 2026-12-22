
import { $, esc, fitInViewport } from "./utils.js";
import { attachPulse, detachPulse } from "./lofi-pulse.js";
import { openRelay, relaySupported } from "./lofi-relay.js";
import { createDeck } from "./lofi-deck.js";

const STATIONS = [
  { id: "lofihiphop", art: ["#2f7d4a", "#e0573f", "#9dbb8c"], name: "Lofi Hip Hop Radio", note: "zeno.fm", url: "https://stream.zeno.fm/0r0xa792kwzuv" },
  { id: "lautlofi", art: ["#7f8fd6", "#6a2f86", "#e9dcd6"], name: "laut.fm · lofi", note: "лоуфай без перерыва", url: "https://lofi.stream.laut.fm/lofi" },
  { id: "chillhop", art: ["#d98a3d", "#7b2f3a", "#f0d49a"], name: "FluxFM · Chillhop", note: "чиллхоп и битс", url: "https://streams.fluxfm.de/Chillhop/mp3-128/audio/" },
  { id: "ilovechill", art: ["#c2456f", "#3a2f7a", "#f2b7a0"], name: "I Love Chillhop", note: "ilovemusic.de", url: "https://streams.ilovemusic.de/iloveradio17.mp3" },
  { id: "lofimusic", art: ["#3f7f9c", "#1f3b4f", "#d8c08a"], name: "Lofi Music", note: "zeno.fm", url: "https://stream.zeno.fm/f3wvbbqmdg8uv" },
  { id: "neverland", art: ["#5b4aa0", "#c65a86", "#8fd0d8"], name: "Radio Neverland", note: "аниме-лоуфай и джаз", url: "https://stream.zeno.fm/oaqigxpfjzqvv", jp: true },
  { id: "jpcitypop", art: ["#e2527f", "#2c6fb3", "#f7c66a"], name: "Japan City Pop", note: "シティポップ · BOX", url: "https://play.streamafrica.net/japancitypop", jp: true },
  { id: "nightwave", art: ["#8a4fd0", "#2bb3b8", "#f06fb0"], name: "Nightwave Plaza", note: "вейпорвейв, фьюча-фанк", url: "https://radio.plaza.one/mp3", jp: true },
];
const STORE = "lofi-radio";
const RETRIES = 3;
const RETRY_MS = 1500;
const STEADY_MS = 60000;

function load() {
  try { return JSON.parse(localStorage.getItem(STORE) || "{}"); } catch (_) { return {}; }
}
function save() {
  try { localStorage.setItem(STORE, JSON.stringify({ station: cur.id, volume, rain, crackle })); } catch (_) { }
}

const saved = load();
let cur = STATIONS.find(s => s.id === saved.station) || STATIONS[0];
let volume = typeof saved.volume === "number" ? saved.volume : 0.6;
let rain = saved.rain ?? 0;
let crackle = saved.crackle ?? 0;
let status = "idle";
let startedAt = 0;
let pillTimer = null;

function fmtPillTime(sec) {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const r = String(s % 60).padStart(2, "0");
  return `${m}:${r}`;
}

function updatePillTime() {
  const timeEl = $("#lofi-pill-time");
  const onAir = document.querySelector("#lofi-panel:not([hidden]) .lr-time");
  if (onAir) onAir.textContent = status === "playing" ? fmtPillTime((Date.now() - startedAt) / 1000) : "";
  if (!timeEl) return;
  if (status === "loading") {
    timeEl.textContent = "…";
  } else if (status === "playing") {
    timeEl.textContent = fmtPillTime((Date.now() - startedAt) / 1000);
  }
}

function syncPillTimer() {
  if (status === "playing" && !pillTimer) {
    pillTimer = setInterval(updatePillTime, 1000);
  } else if (status !== "playing" && pillTimer) {
    clearInterval(pillTimer);
    pillTimer = null;
  }
}

let audio = null;
let deck = null;
let source = "plain";
let relay = null;
let run = 0;
let heard = false;
let heardAt = 0;
let retries = 0;
let retryTimer = null;
function player() {
  if (audio) return audio;
  audio = new Audio();
  audio.preload = "none";
  audio.volume = volume;
  audio.addEventListener("playing", () => {
    setStatus("playing");
    if (heard) return;
    heard = true;
    heardAt = Date.now();
    const c = source === "plain" ? null : audioCtx();
    if (c) attachPulse(c, audio);
  });
  audio.addEventListener("waiting", () => { if (status === "playing") setStatus("loading"); });
  audio.addEventListener("error", () => { if (audio.error && audio.getAttribute("src")) fail(run); });
  return audio;
}
function release() {
  run++;
  clearTimeout(retryTimer);
  heard = false;
  detachPulse();
  relay?.close();
  relay = null;
}
function start(kind) {
  const a = player();
  release();
  const id = run;
  source = kind;
  a.crossOrigin = kind === "cors" ? "anonymous" : null;
  if (kind === "relay") {
    relay = openRelay(cur.id, a, () => fail(id));
    a.src = relay.url;
  } else {
    a.src = cur.url;
  }
  setStatus("loading");
  a.play().catch(e => { if (e?.name !== "AbortError") fail(id); });
}
function fail(id) {
  if (id !== run) return;
  if (source !== "plain" && !heard && !retries) return start("plain");
  const kind = source;
  if (heard && Date.now() - heardAt > STEADY_MS) retries = 0;
  if ((heard || retries) && retries < RETRIES) {
    release();
    retries++;
    setStatus("loading");
    retryTimer = setTimeout(() => start(kind), RETRY_MS * retries);
    return;
  }
  release();
  audio.pause();
  setStatus("error");
}

let ctx = null, rainGain = null, crackleGain = null;
function audioCtx() {
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!ctx && AC) ctx = new AC();
  if (ctx?.state === "suspended") ctx.resume().catch(() => {});
  return ctx;
}
function noiseBuffer(c, seconds, brown) {
  const buf = c.createBuffer(1, c.sampleRate * seconds, c.sampleRate);
  const d = buf.getChannelData(0);
  let last = 0;
  for (let i = 0; i < d.length; i++) {
    const w = Math.random() * 2 - 1;
    if (brown) { last = (last + 0.02 * w) / 1.02; d[i] = last * 3.5; } else d[i] = w;
  }
  return buf;
}
function ensureAmbience() {
  if (rainGain || !audioCtx()) return;
  rainGain = ctx.createGain();
  rainGain.connect(ctx.destination);
  const hush = ctx.createBufferSource();
  hush.buffer = noiseBuffer(ctx, 4, true);
  hush.loop = true;
  const band = ctx.createBiquadFilter();
  band.type = "lowpass"; band.frequency.value = 1400;
  hush.connect(band).connect(rainGain);
  hush.start();
  const drops = ctx.createBufferSource();
  drops.buffer = noiseBuffer(ctx, 3, false);
  drops.loop = true;
  const hp = ctx.createBiquadFilter();
  hp.type = "highpass"; hp.frequency.value = 3500;
  const dropsGain = ctx.createGain();
  dropsGain.gain.value = 0.05;
  drops.connect(hp).connect(dropsGain).connect(rainGain);
  drops.start();
  crackleGain = ctx.createGain();
  crackleGain.connect(ctx.destination);
  const buf = ctx.createBuffer(1, ctx.sampleRate * 5, ctx.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < d.length; i++) {
    d[i] = (Math.random() * 2 - 1) * 0.012;
    if (Math.random() < 0.00018) {
      const amp = 0.25 + Math.random() * 0.6, len = 20 + Math.floor(Math.random() * 60);
      for (let k = 0; k < len && i + k < d.length; k++) d[i + k] += (Math.random() * 2 - 1) * amp * (1 - k / len);
    }
  }
  const vinyl = ctx.createBufferSource();
  vinyl.buffer = buf;
  vinyl.loop = true;
  const warm = ctx.createBiquadFilter();
  warm.type = "lowpass"; warm.frequency.value = 5200;
  vinyl.connect(warm).connect(crackleGain);
  vinyl.start();
  applyAmbience();
}
function applyAmbience() {
  if (!rainGain) return;
  const on = status === "playing" || status === "loading";
  const t = ctx.currentTime;
  rainGain.gain.setTargetAtTime(on ? rain * volume * 0.9 : 0, t, 0.4);
  crackleGain.gain.setTargetAtTime(on ? crackle * volume * 1.6 : 0, t, 0.3);
}

function setStatus(s) {
  const wasActive = status === "playing" || status === "loading";
  const isActive = s === "playing" || s === "loading";
  if (isActive && !wasActive) startedAt = Date.now();
  if (!isActive) startedAt = 0;
  status = s;
  syncPillTimer();
  render();
  applyAmbience();
}
function play() {
  if (rain || crackle) ensureAmbience();
  audioCtx();
  retries = 0;
  start(relaySupported() ? "relay" : "cors");
}
function stop() {
  if (!audio) return setStatus("idle");
  release();
  audio.pause();
  audio.removeAttribute("src");
  audio.load();
  setStatus("idle");
}
function toggle() { (status === "playing" || status === "loading") ? stop() : play(); }


document.addEventListener("play", e => {
  if (e.target !== audio && e.target instanceof window.HTMLMediaElement && !e.target.muted && status !== "idle") stop();
}, true);

if ("mediaSession" in navigator) {
  navigator.mediaSession.setActionHandler("play", () => play());
  navigator.mediaSession.setActionHandler("pause", () => stop());
  navigator.mediaSession.setActionHandler("stop", () => stop());
  navigator.mediaSession.setActionHandler("nexttrack", () => pick(STATIONS[(STATIONS.indexOf(cur) + 1) % STATIONS.length].id));
  navigator.mediaSession.setActionHandler("previoustrack", () => pick(STATIONS[(STATIONS.indexOf(cur) + STATIONS.length - 1) % STATIONS.length].id));
}

function pick(id) {
  const st = STATIONS.find(s => s.id === id);
  if (!st) return;
  cur = st;
  save();
  play();
}

const STATUS_TEXT = { idle: "Пауза", loading: "Подключаюсь…", playing: "В эфире", error: "Станция не отвечает, попробуйте другую" };

function render() {
  const btn = $("#lofi-btn");
  const panel = $("#lofi-panel");
  if (!btn || !panel) return;
  const on = status === "playing";
  btn.classList.toggle("on", on);
  btn.classList.toggle("loading", status === "loading");
  btn.title = on ? `Lofi-радио: ${cur.name}` : "Lofi-радио";
  const nameEl = $("#lofi-pill-name");
  if (nameEl && (on || status === "loading")) nameEl.textContent = cur.name;
  const waveEl = btn.querySelector(".li-wave");
  if (waveEl) waveEl.classList.toggle("on", on);
  updatePillTime();
  if ("mediaSession" in navigator) {
    navigator.mediaSession.metadata = status === "idle" ? null : new window.MediaMetadata({ title: cur.name, artist: "Lofi-радио · Project Desktop" });
    navigator.mediaSession.playbackState = on ? "playing" : status === "idle" ? "paused" : "none";
  }
  if (panel.hidden) return;
  deck.spin(on);
  panel.querySelectorAll(".lr-eq").forEach(q => q.classList.toggle("on", on));
  deck.show(cur);
  const stEl = panel.querySelector(".lr-status");
  stEl.textContent = STATUS_TEXT[status];
  stEl.dataset.s = status;
  panel.querySelector("[data-lr-play]").classList.toggle("on", status === "playing" || status === "loading");
  panel.querySelector("[data-lr-play]").setAttribute("aria-label", on ? "Пауза" : "Играть");
  panel.querySelectorAll("[data-lr-st]").forEach(b => {
    const now = b.dataset.lrSt === cur.id;
    if (now && !b.classList.contains("cur")) b.parentElement.scrollTop = b.offsetTop - b.parentElement.offsetTop - (b.parentElement.clientHeight - b.offsetHeight) / 2;
    b.classList.toggle("cur", now);
  });
}

function panelHtml() {
  return `
    <div class="lr-deck">
      <div class="lr-vinyl" title="Пластинку можно крутить">
        <div class="lr-disc"><i class="lr-art"></i><span class="lr-t t1"></span><span class="lr-t t2">STEREO<b>33⅓</b></span><span class="lr-t t3">SIDE A</span></div>
      </div>
      <div class="lr-now">
        <b></b>
        <span class="lr-air"><span class="lr-status"></span><span class="lr-time"></span></span>
      </div>
      <div class="lr-ctl">
        <button type="button" class="lr-skip" data-lr-skip="-1" aria-label="Предыдущая станция"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m14.5 6-6 6 6 6"/></svg></button>
        <span class="lr-eq" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></span>
        <button type="button" class="lr-play" data-lr-play aria-label="Играть">
          <svg class="pl" viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5v13l10.5-6.5z" fill="currentColor" stroke="none"/></svg>
          <svg class="pa" viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5v14M16 5v14" stroke-width="3.2"/></svg>
        </button>
        <span class="lr-eq" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></span>
        <button type="button" class="lr-skip" data-lr-skip="1" aria-label="Следующая станция"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9.5 6 6 6-6 6"/></svg></button>
      </div>
    </div>
    <div class="lr-list" role="listbox" aria-label="Станции">
      ${STATIONS.map((s, i) => `${s.jp && !STATIONS[i - 1]?.jp ? `<div class="lr-group">日本 · японское</div>` : ""}<button type="button" class="lr-st" data-lr-st="${s.id}" role="option"><b>${esc(s.name)}</b><small>${esc(s.note)}</small></button>`).join("")}
    </div>
    <label class="lr-row"><span class="lr-lbl"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M11 5 6 9H3v6h3l5 4V5Z"/><path d="M15.5 8.5a5 5 0 0 1 0 7M18.5 5.5a9 9 0 0 1 0 13"/></svg>Громкость</span><input type="range" min="0" max="1" step="0.01" data-lr-vol value="${volume}"><output class="lr-val" data-lr-vol-val>${Math.round(volume * 100)}%</output></label>
    <label class="lr-row"><span class="lr-lbl"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6.5 14a4.5 4.5 0 0 1 .4-9 5.5 5.5 0 0 1 10.6 1.5A3.5 3.5 0 0 1 17 14H6.5Z"/><path d="M9 17.5 8 20M13 17.5 12 20M17 17.5 16 20"/></svg>Дождь</span><input type="range" min="0" max="1" step="0.01" data-lr-rain value="${rain}"><output class="lr-val" data-lr-rain-val>${Math.round(rain * 100)}%</output></label>
    <label class="lr-row"><span class="lr-lbl"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="2.5"/></svg>Винил</span><input type="range" min="0" max="1" step="0.01" data-lr-crackle value="${crackle}"><output class="lr-val" data-lr-crackle-val>${Math.round(crackle * 100)}%</output></label>`;
}

const LEVEL_INPUTS = { volume: "vol", rain: "rain", crackle: "crackle" };
function setLevel(kind, value) {
  const v = Math.round(Math.max(0, Math.min(1, value)) * 100) / 100;
  if (kind === "volume") {
    volume = v;
    if (audio) audio.volume = v;
  } else {
    if (kind === "rain") rain = v;
    else crackle = v;
    if (v) ensureAmbience();
  }
  applyAmbience();
  save();
  const input = document.querySelector(`#lofi-panel [data-lr-${LEVEL_INPUTS[kind]}]`);
  if (!input) return;
  input.value = v;
  document.querySelector(`#lofi-panel [data-lr-${LEVEL_INPUTS[kind]}-val]`).textContent = `${Math.round(v * 100)}%`;
}

function openPanel() {
  const panel = $("#lofi-panel");
  if (!panel.dataset.built) {
    panel.innerHTML = panelHtml();
    panel.dataset.built = "1";
    panel.querySelector("[data-lr-play]").addEventListener("click", toggle);
    panel.querySelectorAll("[data-lr-skip]").forEach(b => b.addEventListener("click", () => lofiRadio.pick(STATIONS.indexOf(cur) + Number(b.dataset.lrSkip))));
    deck = createDeck(panel.querySelector(".lr-deck"), held => { if (audio) audio.volume = held ? volume * .3 : volume; });
    panel.querySelectorAll("[data-lr-st]").forEach(b => b.addEventListener("click", () => pick(b.dataset.lrSt)));
    Object.keys(LEVEL_INPUTS).forEach(k => panel.querySelector(`[data-lr-${LEVEL_INPUTS[k]}]`).addEventListener("input", e => setLevel(k, +e.target.value)));
  }
  panel.hidden = false;
  $("#lofi-btn").setAttribute("aria-expanded", "true");
  deck.wake();
  render();
  fitInViewport(panel);
}
function closePanel() {
  const panel = $("#lofi-panel");
  if (!panel || panel.hidden) return;
  panel.hidden = true;
  $("#lofi-btn").setAttribute("aria-expanded", "false");
}

$("#lofi-btn")?.addEventListener("click", e => {
  e.stopPropagation();
  $("#lofi-panel").hidden ? openPanel() : closePanel();
});
document.addEventListener("click", e => { if (!e.target.closest(".lr-wrap")) closePanel(); });
window.addEventListener("resize", () => fitInViewport($("#lofi-panel")));
document.addEventListener("keydown", e => { if (e.key === "Escape") closePanel(); });

export function toggleLofi() { toggle(); }

export const lofiRadio = {
  stations: STATIONS.map(s => ({ name: s.name, note: s.note })),
  state: () => ({ index: STATIONS.indexOf(cur), status, text: STATUS_TEXT[status], on: status === "playing" || status === "loading", volume, rain, crackle }),
  pick: i => pick(STATIONS[(i + STATIONS.length) % STATIONS.length].id),
  toggle, setLevel,
};
