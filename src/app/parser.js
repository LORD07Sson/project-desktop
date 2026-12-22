import { can, state } from "./state.js";
import { clientHeaders, API_BASE, toast } from "./api.js";
import { $ } from "./utils.js";
import { invoke, pickOutputDir, pickOutputFile } from "./tauri.js";
import { downloadFile } from "./transfer.js";
import { notifyDesktop } from "./desktop-notify.js";
import { openCatalog, invalidateCfHeader } from "./parser-catalog.js";
import { pressDone } from "./motion.js";
import { iconHtml } from "./icons.js";
import { askCatalogLogin, catalogLogout, mountOwnerAccounts } from "./parser-settings.js";

const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

function fmtSize(b) {
  if (!b) return "";
  const m = b / 1024 / 1024;
  return m > 1 ? `${m.toFixed(1)} МБ` : `${(b / 1024).toFixed(0)} КБ`;
}

function fmtDur(s) {
  if (!s) return "";
  const n = Math.round(s), h = (n / 3600) | 0, m = ((n % 3600) / 60) | 0, sec = n % 60;
  return h ? `${h}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}` : `${m}:${String(sec).padStart(2, "0")}`;
}

async function errorText(res) {
  try { const j = await res.json(); if (j.detail) return j.detail; } catch (_) { }
  return `HTTP ${res.status}`;
}

function saveFilter(ext) {
  const e = String(ext || "mp4").toLowerCase().replace(/^\./, "");
  return [{ name: ["zip", "rar", "7z"].includes(e) ? `Архив ${e.toUpperCase()}` : `Файл ${e.toUpperCase()}`, extensions: [e] }];
}

function engineOf(c) {
  if (["zip", "rar", "7z"].includes(c.ext)) return "direct";
  if (/^https:\/\/(www\.)?mega\.(nz|io)\//i.test(c.url || "")) return "megatools";
  return /m3u8|dash|mpd|ism|mss/i.test(`${c.protocol || ""} ${c.ext || ""}`) ? "N_m3u8DL-RE" : "yt-dlp";
}

const HEIGHTS = [2160, 1440, 1080, 720, 576, 480, 360, 240];
const SIDE_VIDEO = /(?:^|[^a-z])(?:preview|trailer|teaser|sample|promo|vast|ads?)(?:[^a-z]|$)/i;

function heightOf(c) {
  if (typeof c.quality === "number") return c.quality;
  const text = `${c.name || ""} ${c.url || ""}`;
  const size = text.match(/\d{3,4}x(\d{3,4})(?!\d)/);
  const near = size ? Number(size[1]) : Number((text.match(/(?:^|[^\da-z])(2160|1440|1080|720|576|480|360|240)p?(?=[^\da-z]|$)/i) || [])[1]);
  return HEIGHTS.find(h => h === near) || null;
}

function streamScore(c) {
  return (c.alive === false ? -100 : 0) - (c.teaser ? 30 : 0) - (SIDE_VIDEO.test(c.url || "") ? 20 : 0)
    + (c.protocol === "https" ? 4 : 0) + (c.ext === "mp4" ? 2 : 0)
    + Math.min(1.5, (c.bitrate || 0) / 1e7) + (c.filesize && !c.filesize_estimated ? .4 : 0) + Math.min(.6, (c.mirrors?.length || 0) * .2);
}

function bestByHeight(list) {
  const best = new Map();
  list.forEach((c, i) => {
    if (c.audio_only || c.drm || c.name) return;
    const height = heightOf(c);
    if (!height) return;
    const score = streamScore(c);
    if (score < -50) return;
    const prev = best.get(height);
    if (!prev || score > prev.score) best.set(height, { i, c, height, score });
  });
  return [...best.values()].sort((a, b) => b.height - a.height);
}

const sizeGuess = (c, duration) => c.filesize ? `${c.filesize_estimated ? "≈ " : ""}${fmtSize(c.filesize)}`
  : c.bitrate && duration ? `≈ ${fmtSize(c.bitrate * duration / 8)}` : "";

const PREF_KEY = "project_parser_prefs";
const readPref = () => { try { return JSON.parse(localStorage.getItem(PREF_KEY) || "{}") || {}; } catch (_) { return {}; } };
const savePref = patch => { try { localStorage.setItem(PREF_KEY, JSON.stringify({ ...readPref(), ...patch })); } catch (_) { } };

function epRanges(nums) {
  const n = [...nums].sort((a, b) => a - b);
  const out = [];
  for (const x of n) {
    const last = out[out.length - 1];
    if (last && x === last[1] + 1) last[1] = x; else out.push([x, x]);
  }
  return out.map(([a, b]) => a === b ? `${a}` : `${a}–${b}`).join(", ");
}

const ENGINE_KEY = "project_parser_engine";
const ENGINE_NOTES = {
  auto: ["Авто", "Сначала быстрый N_m3u8DL-RE, если не вышло, то yt-dlp."],
  nm3u8: ["N_m3u8DL-RE", "Только потоки HLS и DASH, качает в несколько рук."],
  ytdlp: ["yt-dlp", "Знает много сайтов, но потоки качает медленнее."],
};
const ENGINE_NAMES = { nm3u8: "N_m3u8DL-RE", ytdlp: "yt-dlp", megatools: "megatools", direct: "напрямую", torrent: "торрент" };

function torrentStats(j) {
  const peers = `сиды ${j.seeds || 0} · пиры ${j.peers || 0}`;
  if (j.phase === "metadata") return `ищу участников раздачи · ${peers}`;
  const mb = n => (n / 1024 / 1024).toFixed(0);
  const eta = j.eta ? ` · ещё ${j.eta >= 3600 ? `${Math.floor(j.eta / 3600)} ч ${Math.round(j.eta % 3600 / 60)} мин` : `${Math.max(1, Math.round(j.eta / 60))} мин`}` : "";
  const spd = j.speed ? ` · ${(j.speed / 1024 / 1024).toFixed(1)} МБ/с` : (j.total ? " · стоит" : "");
  return `${j.percent || 0}% · ${mb(j.downloaded || 0)}/${mb(j.total || 0)} МБ${spd}${eta} · ${peers}`;
}

const JOB_TTL_S = 30 * 60;
const RECENT_KEY = "project_parser_recent";
const RECENT_MAX = 8;

function readRecent() {
  try {
    const v = JSON.parse(localStorage.getItem(RECENT_KEY) || "[]");
    return Array.isArray(v) ? v.filter(x => x && isHttpUrl(x.url)).slice(0, RECENT_MAX) : [];
  } catch (_) { return []; }
}

function writeRecent(list) {
  try { localStorage.setItem(RECENT_KEY, JSON.stringify(list.slice(0, RECENT_MAX))); } catch (_) { }
}

function fmtLeft(s) {
  if (!(s > 0)) return "";
  if (s < 60) return "меньше минуты";
  if (s < 3600) return `${Math.round(s / 60)} мин`;
  return `${Math.floor(s / 3600)} ч ${Math.round(s % 3600 / 60)} мин`;
}

function expiryText(finishedAt) {
  const left = Number(finishedAt) + JOB_TTL_S - Date.now() / 1000;
  if (!(Number(finishedAt) > 0)) return "";
  return left > 60 ? `удалится через ${Math.ceil(left / 60)} мин` : "удаляется";
}

const ttlLeft = at => Math.max(0, Math.min(100, (Number(at) + JOB_TTL_S - Date.now() / 1000) * 100 / JOB_TTL_S));

function readEngine() {
  try { const v = localStorage.getItem(ENGINE_KEY); return v === "nm3u8" || v === "ytdlp" ? v : "auto"; } catch (_) { return "auto"; }
}

const WIN_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

function sanitizeFileName(raw, fallback = "video") {
  let clean = String(raw || "")
    .replace(/[\u0000-\u001f\\/:*?"<>|]+/g, "_")
    .replace(/\s+/g, " ")
    .replace(/^[. ]+|[. ]+$/g, "")
    .slice(0, 120);
  if (!clean) clean = fallback;
  const dot = clean.lastIndexOf(".");
  const stem = dot > 0 ? clean.slice(0, dot) : clean;
  if (WIN_RESERVED.test(stem)) clean = `_${clean}`;
  return clean;
}

function uniqueSavePath(dir, rawName, used) {
  const safe = sanitizeFileName(rawName, "video.mp4");
  const dot = safe.lastIndexOf(".");
  const stem = dot > 0 ? safe.slice(0, dot) : safe;
  const ext = dot > 0 ? safe.slice(dot) : "";
  let candidate = safe;
  let n = 2;
  while (used.has(candidate.toLowerCase())) {
    candidate = `${stem.slice(0, 108)} (${n++})${ext}`;
  }
  used.add(candidate.toLowerCase());
  return `${dir}\\${candidate}`;
}

function normalizeInputUrl(raw) {
  const v = String(raw || "").trim();
  if (!v) return "";
  if (isHttpUrl(v)) return v;
  if (!/\s/.test(v) && /^[a-z0-9-]+(\.[a-z0-9-]+)+([/:?#].*)?$/i.test(v)) {
    const withScheme = `https://${v}`;
    if (isHttpUrl(withScheme)) return withScheme;
  }
  return "";
}

function abortableSleep(ms, signal) {
  return new Promise((resolve, reject) => {
    const abortErr = () => { const e = new Error("Aborted"); e.name = "AbortError"; return e; };
    if (signal?.aborted) { reject(abortErr()); return; }
    const onAbort = () => { clearTimeout(t); reject(abortErr()); };
    const t = setTimeout(() => { signal?.removeEventListener("abort", onAbort); resolve(); }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

let pageListeners = null;
let historyTimer = null;
let mountedRefresh = null;
let mountedTeardown = null;
let jobSeen = new Map();
const selfSaving = new Set();
const savingJobs = new Set();

function setParserBadge(n) {
  const el = $("#parser-badge");
  if (!el) return;
  el.hidden = !n;
  el.textContent = String(n);
}

function isHttpUrl(v) {
  try { const u = new URL(v); return u.protocol === "https:" || u.protocol === "http:"; } catch { return false; }
}

const POWER_MAX = 5;
const WINDOW_HINTS = {
  geo: "Если у вас сайт открывается, включите видео в окне, и я возьму поток оттуда. С VPN может не открыться, попробуйте без него.",
  blocked: "Если у вас сайт открывается, включите видео в окне, и я возьму поток оттуда.",
  challenge: "Откройте страницу в окне, пройдите проверку сами и включите видео.",
  login: "Откройте страницу в окне, войдите в свой аккаунт и включите видео.",
  no_video: "Проверьте, что ссылка ведёт на страницу с плеером, или откройте её в окне и включите видео сами.",
};

const powerHtml = (level, busy = false) => `<span class="pr-power${busy ? " busy" : ""}" aria-hidden="true">${Array.from({ length: POWER_MAX }, (_, i) => `<i class="${i < level ? "on" : ""}${busy && i === level - 1 ? " cur" : ""}"></i>`).join("")}</span>`;

const sourceName = (s = "") => s === "window" ? "ваш компьютер"
  : s.startsWith("yt-dlp") ? "yt-dlp"
  : s.startsWith("playwright") ? (s.includes("iframe") ? "плеер" : "браузер")
  : s.startsWith("html") ? (s.includes("iframe") ? "плеер" : "страница") : s;

const isLive = r => (r?.candidates || []).some(c => c.alive !== false && !c.audio_only);

let pageQueue = Promise.resolve();
function readPage({ url, referer }, visible = false) {
  const run = () => invoke("lt_page_read", { url, referer: referer || null, visible });
  const next = pageQueue.then(run, run);
  pageQueue = next.catch(() => {});
  return next;
}

function skeletonHtml() {
  return `<div class="pr-meta pr-skel" aria-hidden="true"><div class="pr-poster"></div><div class="pr-meta-body"><i style="width:30%"></i><i style="width:70%;height:18px"></i><i style="width:45%"></i></div></div>
    <div class="pr-list pr-skel" aria-hidden="true">${"<div class=\"pr-row\"><i style=\"width:48px;height:22px\"></i><i style=\"flex:1\"></i><i style=\"width:150px;height:30px\"></i></div>".repeat(3)}</div>`;
}

function hostOf(url) {
  try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return ""; }
}

function layout() {
  return `
    <div class="pr-wrap">
      <section class="pr-hero" id="pr-hero">
        <div class="pr-hero-bg" id="pr-hero-bg" aria-hidden="true"></div>
        <div class="pr-hero-body">
          <div class="pr-hero-acts">
            <button class="pr-cat-btn" type="button" id="pr-catalog" title="Каталог сайтов">
              <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="4" width="7" height="7" rx="1.5"/><rect x="13" y="4" width="7" height="7" rx="1.5"/><rect x="4" y="13" width="7" height="7" rx="1.5"/><rect x="13" y="13" width="7" height="7" rx="1.5"/></svg>
              <span>Каталог</span>
            </button>
            <button class="pr-gear" type="button" id="pr-settings-btn" title="Настройки загрузчика" aria-label="Настройки загрузчика" aria-expanded="false">
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 15.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7Z" fill="none" stroke="currentColor" stroke-width="2"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1Z" fill="none" stroke="currentColor" stroke-width="1.6"/></svg>
            </button>
          </div>
          <div class="pr-head">
            <h2>Загрузчик видео <span class="pr-beta">Beta</span></h2>
            <small>Вставьте ссылку на страницу с видео, найдём постер, потоки и качества.</small>
          </div>
          <form class="pr-form" id="pr-form" novalidate>
            <label class="pr-url-field" id="pr-url-field">
              <span class="pr-host-chip" id="pr-host-chip" hidden><i id="pr-host-ic"></i><b id="pr-host-name"></b></span>
              <input id="pr-url" type="text" inputmode="url" placeholder="https://… ссылка на страницу с видео" autocomplete="off" spellcheck="false">
              <button class="pr-clear" type="button" id="pr-clear" title="Очистить поле" aria-label="Очистить поле">✕</button>
              <button class="pr-paste" type="button" id="pr-paste" title="Вставить ссылку из буфера" aria-label="Вставить из буфера"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 4h6v3H9zM8 5.5H6.5A1.5 1.5 0 0 0 5 7v12.5A1.5 1.5 0 0 0 6.5 21h11a1.5 1.5 0 0 0 1.5-1.5V7a1.5 1.5 0 0 0-1.5-1.5H16"/></svg><span>Вставить</span></button>
            </label>
            <button class="btn primary" type="submit" id="pr-submit">Найти</button>
          </form>
          <div class="pr-hints">
            <span class="pr-hints-l">
              <span>Не нашлось видео? <button type="button" class="pr-link" id="pr-deep" title="Открыть страницу в браузере на сервере и перехватить сеть">Глубокий анализ</button></span>
              <button type="button" class="pr-set-pill" id="pr-set-pill" hidden title="Активные настройки загрузчика. Нажмите, чтобы открыть"></button>
            </span>
          </div>
          <div class="pr-recent" id="pr-recent" hidden></div>
          <div class="pr-drop-hint" aria-hidden="true">Отпустите, чтобы найти видео</div>
          <div class="pr-settings" id="pr-settings" hidden>
            <section class="pr-set">
              <span class="pr-set-ic">${iconHtml("download")}</span>
              <div class="pr-set-main"><b>Чем качать</b><small id="pr-engine-note"></small>
                <div class="pr-vs" id="pr-engines" role="group" aria-label="Чем качать">${Object.entries(ENGINE_NOTES).map(([k, [name]]) => `<button type="button" data-engine="${k}">${name}</button>`).join("")}</div>
              </div>
            </section>
            <section class="pr-set">
              <span class="pr-set-ic">${iconHtml("tv")}</span>
              <div class="pr-set-main"><b>Качество</b><small>Выберу его сам, а если такого нет, возьму ближайшее ниже.</small>
                <div class="pr-vs" id="pr-pref-q" role="group" aria-label="Качество">${[2160, 1080, 720, 480].map(h => `<button type="button" data-prefq="${h}">${h === 2160 ? "лучшее" : `${h}p`}</button>`).join("")}</div>
              </div>
            </section>
            <section class="pr-set pr-set-wide">
              <span class="pr-set-ic">${iconHtml("key")}</span>
              <div class="pr-set-main"><b>Вход на сайт <span class="pr-cookie-st" id="pr-cookie-st" hidden></span></b><small>Видео видно только после входа или проверки? Откройте страницу в окне и включите его там. Cookies можно и вставить руками.</small>
                <div class="pr-cookies-row">
                  <input id="pr-cookies" type="password" class="pr-cookies-input" placeholder="name=value; name2=value2" aria-label="Cookies для глубокого анализа" autocomplete="off" spellcheck="false">
                  <button type="button" class="btn sm" id="pr-cf-solve" title="Открыть страницу из поля ссылки в отдельном окне">Открыть в окне</button>
                  <button type="button" class="btn sm" id="pr-cookies-clear" hidden>Очистить</button>
                </div>
              </div>
            </section>
            <section class="pr-set pr-set-wide" id="pr-set-session" hidden>
              <span class="pr-set-ic ok">${iconHtml("board")}</span>
              <div class="pr-set-main"><b>Каталог</b><small>Вход выполнен на этом компьютере.</small></div>
              <button type="button" class="btn sm" id="pr-catalog-logout">Выйти</button>
            </section>
            <div class="pr-set-owner" id="pr-set-owner" hidden></div>
          </div>
        </div>
      </section>
      <div class="pr-status" id="pr-status" hidden><span id="pr-status-power" hidden></span><span class="pr-st-main"><span id="pr-status-text"></span><small id="pr-status-sub" hidden></small></span><button type="button" class="btn sm" id="pr-analyze-cancel" hidden>Отмена</button></div>
      <div class="pr-results" id="pr-results"></div>
      <div class="pr-history" id="pr-history"></div>
      <div class="pr-empty" id="pr-empty">
        <div class="pr-empty-ic" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M3 6.5A2.5 2.5 0 0 1 5.5 4h13A2.5 2.5 0 0 1 21 6.5v11a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 17.5z"/><path d="M10 9l5 3-5 3z"/></svg></div>
        <b>Здесь появятся ваши загрузки</b>
        <small>Сервер скачает видео, а вы заберёте готовый файл. Файлы хранятся 30 минут.</small>
        <div class="pr-empty-tips">
          <button type="button" class="pr-tip" id="pr-tip-page">
            <span class="pr-tip-ic" aria-hidden="true"><svg viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="14" rx="2.5"/><path d="M10 9.5 15 12l-5 2.5z"/></svg></span>
            <b>Страница с плеером</b>
            <small>Ссылка на серию или ролик, найдём все доступные качества</small>
          </button>
          <button type="button" class="pr-tip" id="pr-tip-direct">
            <span class="pr-tip-ic" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/></svg></span>
            <b>Прямая ссылка</b>
            <small>Потоки .m3u8, .mpd или готовый .mp4, заберём без потерь</small>
          </button>
          <button type="button" class="pr-tip pr-tip-cat" id="pr-tip-catalog">
            <span class="pr-tip-ic" aria-hidden="true"><svg viewBox="0 0 24 24"><rect x="4" y="4" width="7" height="7" rx="1.5"/><rect x="13" y="4" width="7" height="7" rx="1.5"/><rect x="4" y="13" width="7" height="7" rx="1.5"/><rect x="13" y="13" width="7" height="7" rx="1.5"/></svg></span>
            <b>Каталог сайтов <span class="pr-tip-arr" aria-hidden="true">→</span></b>
            <small>Авторы, лента постов и раздачи по подключённым источникам</small>
          </button>
        </div>
        <div class="pr-empty-meta">
          <span>Серверная загрузка</span>
          <span>HLS · DASH · MP4</span>
          <span>Хранение 30 минут</span>
        </div>
      </div>
    </div>
  `;
}

export async function loadParser() {
  const body = $("#parser-body");
  if (!body) return;
  if (!can("parser.use")) {
    mountedTeardown?.();
    mountedTeardown = null;
    mountedRefresh = null;
    body.innerHTML = `<div class="pr-wrap"><div class="empty">Нет права «Загрузчик видео». Его выдаёт владелец в настройках ролей.</div></div>`;
    return true;
  }
  if (body.querySelector(".pr-wrap") && mountedRefresh) {
    mountedRefresh();
    return true;
  }
  mountedTeardown?.();
  body.innerHTML = layout();
  const JOB_STATUS = { queued: "в очереди", analyzing: "ищу поток", running: "загружается", done: "готово", error: "ошибка", cancelled: "отменено", local: "Открываю плеер у вас на компьютере…" };
  const JOB_OPEN = new Set(["queued", "analyzing", "running", "local"]);
  const localTried = new Set();
  let localBusy = false;
  const form = $("#pr-form");
  const input = $("#pr-url");
  const cookieInput = $("#pr-cookies");
  const cookieClear = $("#pr-cookies-clear");
  const submit = $("#pr-submit");
  const deepBtn = $("#pr-deep");
  const status = $("#pr-status");
  const statusText = $("#pr-status-text");
  const statusSub = $("#pr-status-sub");
  const statusPower = $("#pr-status-power");
  const cancelAnalyzeBtn = $("#pr-analyze-cancel");
  const results = $("#pr-results");
  const setPill = $("#pr-set-pill");

  let analyzeSeq = 0;
  let analyzeAbort = null;
  let activeAnalysisId = null;
  let closeCatalogFn = null;
  let savingAll = null;
  let lastHadActive = false;

  function setStatus(text, { err = false, cancellable = false, power = 0, sub = "" } = {}) {
    status.hidden = false;
    status.classList.toggle("is-err", err);
    if (statusText.textContent !== text) statusText.textContent = text;
    statusSub.hidden = !sub;
    statusSub.textContent = sub;
    statusPower.hidden = !power;
    if (power && statusPower.dataset.level !== String(power)) {
      statusPower.dataset.level = power;
      statusPower.innerHTML = powerHtml(power, true);
    }
    cancelAnalyzeBtn.hidden = !cancellable;
    cancelAnalyzeBtn.disabled = false;
  }

  function hideStatus() {
    status.hidden = true;
    status.classList.remove("is-err");
    statusText.textContent = "";
    delete statusPower.dataset.level;
    cancelAnalyzeBtn.hidden = true;
  }

  function cancelAnalyze(silent = false) {
    const hadRunning = !!(analyzeAbort || activeAnalysisId || submit.disabled);
    const aid = activeAnalysisId;
    analyzeSeq++;
    activeAnalysisId = null;
    if (analyzeAbort) { analyzeAbort.abort(); analyzeAbort = null; }
    if (aid) {
      fetch(`${API_BASE}/parser/analyze/${aid}/cancel`, { method: "POST", headers: clientHeaders() }).catch(() => {});
    }
    submit.disabled = deepBtn.disabled = false;
    submit.textContent = "Найти";
    if (!silent) {
      results.innerHTML = "";
      hideStatus();
      setBackdrop(null);
      if (hadRunning) toast("Анализ отменён", "info");
    }
  }

  cancelAnalyzeBtn.addEventListener("click", () => cancelAnalyze(false));

  form.addEventListener("submit", e => { e.preventDefault(); analyze(false); });

  const catalogBtn = $("#pr-catalog");
  let access = { unlocked: false, settings: false, labels: {} };
  const settingsBtn = $("#pr-settings-btn");
  const settingsBox = $("#pr-settings");
  const ownerBox = $("#pr-set-owner");
  let closeOwner = null;

  function closeSettings() {
    if (settingsBox.hidden) return;
    settingsBox.hidden = true;
    settingsBtn.setAttribute("aria-expanded", "false");
    settingsBtn.classList.remove("on");
    closeOwner?.();
  }

  async function refreshAccess() {
    try {
      const r = await fetch(`${API_BASE}/parser/access/status`, { headers: clientHeaders() });
      if (r.ok) access = { ...access, ...(await r.json()) };
    } catch (_) { }
    if (!body.contains(settingsBox)) return;
    $("#pr-set-session").hidden = !access.unlocked;
    catalogBtn.classList.toggle("unlocked", !!access.unlocked);
    if (access.settings && !closeOwner) { ownerBox.hidden = false; closeOwner = mountOwnerAccounts(ownerBox); }
    if (!access.settings && closeOwner) { closeOwner(); closeOwner = null; ownerBox.hidden = true; ownerBox.innerHTML = ""; }
  }
  refreshAccess();
  settingsBtn.addEventListener("click", () => {
    const open = settingsBox.hidden;
    if (open) {
      refreshAccess();
      settingsBox.hidden = false;
      settingsBtn.setAttribute("aria-expanded", "true");
      settingsBtn.classList.add("on");
    } else {
      closeSettings();
    }
  });
  setPill.addEventListener("click", () => { if (settingsBox.hidden) settingsBtn.click(); });
  $("#pr-catalog-logout").addEventListener("click", async () => {
    await catalogLogout();
    access = { ...access, unlocked: false, labels: {} };
    await refreshAccess();
    toast("Вы вышли из каталога", "info");
  });
  const hero = $("#pr-hero");
  catalogBtn.addEventListener("click", async () => {
    catalogBtn.classList.add("busy");
    await refreshAccess();
    catalogBtn.classList.remove("busy");
    if (!access.unlocked && state.previewRole) { toast("В режиме предпросмотра каталог недоступен", "info"); return; }
    if (!access.unlocked) {
      if (!await askCatalogLogin()) return;
      await refreshAccess();
      if (!access.unlocked) return;
    }
    cancelAnalyze(true);
    closeSettings();
    hideStatus();
    setBackdrop(null);
    hero.hidden = true;
    closeCatalogFn = openCatalog(results, {
      onPick: url => {
        closeCatalogFn = null;
        hero.hidden = false;
        results.onclick = null;
        results.onpointerover = null;
        input.value = url;
        syncUrl();
        analyze(false);
      },
      onClose: () => {
        closeCatalogFn = null;
        hero.hidden = false;
        results.onclick = null;
        results.onpointerover = null;
        results.innerHTML = "";
        setBackdrop(null);
      },
      onQueued: () => loadHistory(true),
      labels: access.labels || {},
    });
  });
  deepBtn.addEventListener("click", () => analyze(true));
  $("#pr-tip-catalog").addEventListener("click", () => catalogBtn.click());
  $("#pr-tip-page").addEventListener("click", () => { input.focus(); input.select(); });
  $("#pr-tip-direct").addEventListener("click", () => { input.focus(); input.select(); });
  loadHistory();

  let analyzeReferer = null;
  let engine = readEngine();
  let cookieOrigin = "";
  let cookieHost = "";
  let cookieSyncSeq = 0;
  let lastCookieOrigin = "";

  function pageOrigin(url) {
    try { return new URL(url).origin; } catch { return ""; }
  }

  function hostCandidates(url) {
    let h = "";
    try { h = new URL(url).hostname.toLowerCase(); } catch { return []; }
    const parts = h.split(".").filter(Boolean);
    const out = [h];
    for (let i = 1; parts.length - i >= 2; i++) out.push(parts.slice(i).join("."));
    return out;
  }

  async function loadSavedCookies(url) {
    for (const host of hostCandidates(url)) {
      const e = await invoke("lt_cf_get_cookies", { host }).catch(() => null);
      if (e?.cookies) return { host, cookies: e.cookies };
    }
    return null;
  }

  function syncSettingsMeta() {
    const hasCookies = !!cookieInput.value.trim();
    cookieClear.hidden = !hasCookies;
    const cookieState = $("#pr-cookie-st");
    cookieState.hidden = !hasCookies;
    cookieState.textContent = cookieHost || (cookieOrigin ? hostOf(cookieOrigin) : "вставлены");
    const parts = [];
    if (engine !== "auto") parts.push(ENGINE_NAMES[engine] || engine);
    if (hasCookies) parts.push("вход на сайт");
    setPill.hidden = !parts.length;
    setPill.textContent = parts.join(" · ");
    settingsBtn.classList.toggle("has-custom", !!parts.length);
  }

  async function syncSavedCookies(norm) {
    const origin = norm ? pageOrigin(norm) : "";
    if (!origin) {
      cookieSyncSeq++;
      lastCookieOrigin = "";
      if (cookieOrigin) {
        cookieInput.value = "";
        cookieOrigin = "";
        cookieHost = "";
        syncSettingsMeta();
      }
      return;
    }
    const prevOrigin = lastCookieOrigin;
    lastCookieOrigin = origin;
    if (cookieOrigin && cookieOrigin !== origin) {
      cookieInput.value = "";
      cookieOrigin = "";
      cookieHost = "";
      syncSettingsMeta();
    }
    if (cookieInput.value.trim() || prevOrigin === origin) return;
    const seq = ++cookieSyncSeq;
    const saved = await loadSavedCookies(norm);
    if (seq !== cookieSyncSeq || !cookieInput.isConnected) return;
    if (pageOrigin(normalizeInputUrl(input.value)) !== origin || cookieInput.value.trim()) return;
    if (saved?.cookies) {
      cookieInput.value = saved.cookies;
      cookieOrigin = origin;
      cookieHost = saved.host;
      syncSettingsMeta();
    }
  }

  const urlField = $("#pr-url-field");
  const hostChip = $("#pr-host-chip");
  function syncUrl() {
    const v = input.value.trim();
    const norm = normalizeInputUrl(v);
    const host = norm ? hostOf(norm) : "";
    hostChip.hidden = !host;
    if (host) { $("#pr-host-name").textContent = host; $("#pr-host-ic").textContent = host[0].toUpperCase(); }
    urlField.classList.toggle("bad", !!v && !norm);
    urlField.classList.toggle("has-host", !!host);
    syncSavedCookies(norm);
  }
  input.addEventListener("input", syncUrl);

  let prewarmTimer = null;
  const prewarmSent = new Set();
  input.addEventListener("input", () => {
    if (prewarmTimer) clearTimeout(prewarmTimer);
    if (!input.value.trim() && (analyzeAbort || activeAnalysisId || submit.disabled)) {
      cancelAnalyze(true);
      results.innerHTML = "";
      hideStatus();
      setBackdrop(null);
      return;
    }
    prewarmTimer = setTimeout(() => {
      const v = input.value.trim();
      const norm = v ? normalizeInputUrl(v) : "";
      if (!norm || prewarmSent.has(norm) || cookieInput.value.trim()) return;
      if (prewarmSent.size >= 100) prewarmSent.clear();
      prewarmSent.add(norm);
      fetch(`${API_BASE}/parser/analyze/prewarm`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...clientHeaders() },
        body: JSON.stringify({ url: norm }),
      }).catch(() => {});
    }, 900);
  });
  input.addEventListener("keydown", e => {
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      analyze(true);
    }
  });
  $("#pr-clear").addEventListener("click", e => {
    e.preventDefault();
    if (prewarmTimer) { clearTimeout(prewarmTimer); prewarmTimer = null; }
    cancelAnalyze(true);
    input.value = "";
    syncUrl();
    results.innerHTML = "";
    hideStatus();
    setBackdrop(null);
    input.focus();
  });
  const takeUrl = text => {
    const m = String(text || "").match(/https?:\/\/[^\s<>"']+/i);
    if (!m) return false;
    input.value = m[0];
    syncUrl();
    analyze(false);
    return true;
  };
  $("#pr-paste").addEventListener("click", async e => {
    e.preventDefault();
    try {
      const text = await navigator.clipboard.readText();
      if (!takeUrl(text)) toast("В буфере нет ссылки", "info");
    } catch { input.focus(); toast("Нажмите Ctrl+V, чтобы вставить", "info"); }
  });
  input.addEventListener("paste", e => {
    const text = e.clipboardData?.getData("text") || "";
    if (input.value.trim() || !isHttpUrl(text.trim())) return;
    e.preventDefault();
    takeUrl(text);
  });
  if (pageListeners) pageListeners.abort();
  pageListeners = new AbortController();
  document.addEventListener("paste", e => {
    if (!input.isConnected) { pageListeners?.abort(); return; }
    if (!input.offsetParent || hero.hidden) return;
    const t = e.target;
    if (t && (t.closest?.("input, textarea, [contenteditable]"))) return;
    if (takeUrl(e.clipboardData?.getData("text"))) e.preventDefault();
  }, { signal: pageListeners.signal });
  document.addEventListener("keydown", e => {
    if (!input.isConnected) { pageListeners?.abort(); return; }
    if (e.key === "Escape" && !settingsBox.hidden && !document.querySelector(".overlay")) {
      closeSettings();
    }
  }, { signal: pageListeners.signal });
  hero.addEventListener("dragover", e => {
    if (![...(e.dataTransfer?.types || [])].some(t => t === "text/uri-list" || t === "text/plain")) return;
    e.preventDefault();
    hero.classList.add("drop");
  });
  hero.addEventListener("dragleave", e => { if (!hero.contains(e.relatedTarget)) hero.classList.remove("drop"); });
  hero.addEventListener("drop", e => {
    hero.classList.remove("drop");
    const text = e.dataTransfer?.getData("text/uri-list") || e.dataTransfer?.getData("text/plain");
    if (!text) return;
    e.preventDefault();
    if (!takeUrl(text)) toast("Это не ссылка", "info");
  });

  const recentBox = $("#pr-recent");
  function renderRecent() {
    const list = readRecent();
    recentBox.hidden = !list.length;
    recentBox.innerHTML = list.length ? `<span class="pr-recent-l">Недавние</span>${list.map((x, i) => {
      const host = hostOf(x.url);
      return `<button type="button" class="pr-recent-chip" data-recent="${i}" title="${esc(x.url)}"><i aria-hidden="true">${esc((host[0] || "?").toUpperCase())}</i><span>${esc(x.title || host || x.url)}</span></button>`;
    }).join("")}<button type="button" class="pr-link pr-recent-clear" data-recent-clear>очистить</button>` : "";
  }
  function rememberRecent(url, title) {
    writeRecent([{ url, title: String(title || "").slice(0, 120) }, ...readRecent().filter(x => x.url !== url)]);
    renderRecent();
  }
  recentBox.addEventListener("click", ev => {
    if (ev.target.closest("[data-recent-clear]")) { writeRecent([]); renderRecent(); return; }
    const chip = ev.target.closest("[data-recent]");
    const item = chip && readRecent()[+chip.dataset.recent];
    if (!item || submit.disabled) return;
    input.value = item.url;
    syncUrl();
    analyze(false);
  });
  renderRecent();

  cookieInput.addEventListener("input", () => {
    const norm = normalizeInputUrl(input.value);
    cookieOrigin = norm ? pageOrigin(norm) : "";
    cookieHost = "";
    syncSettingsMeta();
  });
  cookieClear.addEventListener("click", async () => {
    const hosts = new Set();
    if (cookieHost) hosts.add(cookieHost);
    const cur = normalizeInputUrl(input.value);
    if (cur) {
      try { hosts.add(new URL(cur).hostname.toLowerCase()); } catch { }
    }
    cookieSyncSeq++;
    cookieInput.value = "";
    cookieOrigin = "";
    cookieHost = "";
    syncSettingsMeta();
    cookieInput.focus();
    if (hosts.size) {
      await Promise.all([...hosts].map(host => invoke("lt_cf_clear", { host }).catch(() => {})));
      invalidateCfHeader();
    }
  });

  $("#pr-cf-solve")?.addEventListener("click", () => {
    const raw = normalizeInputUrl(input.value);
    if (!raw || !/^https?:\/\//i.test(raw)) { toast("Сначала вставьте ссылку на страницу", "warn"); input.focus(); return; }
    openInWindow({ url: raw }, raw);
  });

  function syncEngine() {
    body.querySelectorAll("[data-engine]").forEach(b => {
      const on = b.dataset.engine === engine;
      b.classList.toggle("on", on);
      b.setAttribute("aria-pressed", String(on));
    });
    results.querySelectorAll("[data-auto-engine]").forEach(el => { el.textContent = ENGINE_NAMES[engine] || el.dataset.autoEngine; });
    $("#pr-engine-note").textContent = ENGINE_NOTES[engine][1];
    const liked = readPref().quality || 1080;
    body.querySelectorAll("[data-prefq]").forEach(b => {
      const on = +b.dataset.prefq === (liked > 1080 ? 2160 : liked);
      b.classList.toggle("on", on);
      b.setAttribute("aria-pressed", String(on));
    });
    syncSettingsMeta();
  }

  $("#pr-pref-q").addEventListener("click", ev => {
    const btn = ev.target.closest("[data-prefq]");
    if (!btn) return;
    savePref({ quality: +btn.dataset.prefq, batch: Math.min(1080, +btn.dataset.prefq) });
    syncEngine();
  });

  $("#pr-engines").addEventListener("click", ev => {
    const btn = ev.target.closest("[data-engine]");
    if (!btn) return;
    engine = btn.dataset.engine;
    try { localStorage.setItem(ENGINE_KEY, engine); } catch (_) { }
    syncEngine();
  });
  syncEngine();

  async function analyze(deep) {
    const raw = input.value.trim();
    const url = normalizeInputUrl(raw);
    if (!raw) {
      input.focus();
      return;
    }
    if (!url) {
      urlField.classList.add("bad");
      setStatus("Введите корректную ссылку (http:// или https://).", { err: true });
      input.focus();
      return;
    }
    if (url !== raw) {
      input.value = url;
      syncUrl();
    }
    const targetOrigin = pageOrigin(url);
    if (cookieOrigin && cookieOrigin !== targetOrigin) {
      cookieInput.value = "";
      cookieOrigin = "";
      cookieHost = "";
      syncSettingsMeta();
    }
    const referer = analyzeReferer;
    analyzeReferer = null;
    cancelAnalyze(true);
    const my = ++analyzeSeq;
    if (!cookieInput.value.trim()) {
      const saved = await loadSavedCookies(url);
      if (my !== analyzeSeq || !results.isConnected || hero.hidden) return;
      if (saved?.cookies && !cookieInput.value.trim() && pageOrigin(normalizeInputUrl(input.value)) === targetOrigin) {
        cookieInput.value = saved.cookies;
        cookieOrigin = targetOrigin;
        cookieHost = saved.host;
        lastCookieOrigin = targetOrigin;
        syncSettingsMeta();
      }
    }
    const cookies = cookieInput.value.trim();
    if (!deep && cookies) deep = true;
    if (cookies) cookieOrigin = targetOrigin;
    await search({ url, deep, referer, ...(deep && cookies ? { cookies } : {}) }, my);
  }

  async function openInWindow(target, url) {
    cancelAnalyze(true);
    const my = ++analyzeSeq;
    results.innerHTML = "";
    setBackdrop(null);
    setStatus("Включите видео в открывшемся окне и нажмите «Готово»", { power: POWER_MAX, sub: "Если сайт просит войти или пройти проверку, сделайте это там же" });
    let page;
    try {
      page = await readPage(target, true);
    } catch (e) {
      if (my !== analyzeSeq) return;
      setStatus(String(e?.message || e), { err: true });
      return;
    }
    if (my !== analyzeSeq || !results.isConnected) return;
    await search({ url, deep: false, page }, my);
  }

  async function search(payload, my) {
    const { url, page } = payload;
    const ctl = new AbortController();
    const began = Date.now();
    const gone = () => my !== analyzeSeq || !results.isConnected || hero.hidden;
    const spent = () => Math.round((Date.now() - began) / 1000);
    analyzeAbort = ctl;
    activeAnalysisId = null;
    submit.disabled = deepBtn.disabled = true;
    submit.textContent = "Ищу…";
    results.onclick = null;
    results.onpointerover = null;
    results.innerHTML = skeletonHtml();
    setBackdrop(null);
    let level = page ? POWER_MAX : 1;
    const show = (text, found = 0) => setStatus(text, {
      cancellable: true, power: level,
      sub: [`Мощность ${level} из ${POWER_MAX}`, found ? `потоков: ${found}` : "", `${spent()} с`].filter(Boolean).join(" · "),
    });
    const ask = async data => {
      const start = () => fetch(`${API_BASE}/parser/analyze/start`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...clientHeaders() },
        body: JSON.stringify(data),
        signal: ctl.signal,
      });
      let res = await start();
      if (gone()) return null;
      if (res.status === 403) {
        const detail = await errorText(res);
        if (detail !== "source_locked") throw new Error(detail);
        if (!await askCatalogLogin()) {
          if (!gone()) {
            results.innerHTML = "";
            setStatus("Доступ закрыт: нужен вход в каталог.", { err: true });
          }
          return null;
        }
        if (gone()) return null;
        res = await start();
      }
      if (!res.ok) throw new Error(await errorText(res));
      const { analysis_id } = await res.json();
      if (gone()) {
        fetch(`${API_BASE}/parser/analyze/${analysis_id}/cancel`, { method: "POST", headers: clientHeaders() }).catch(() => {});
        return null;
      }
      activeAnalysisId = analysis_id;
      let st;
      do {
        await abortableSleep(500, ctl.signal);
        const r = await fetch(`${API_BASE}/parser/analyze/${analysis_id}/status`, { headers: clientHeaders(), signal: ctl.signal });
        if (!r.ok) throw new Error(await errorText(r));
        st = await r.json();
        if (gone()) return null;
        level = data.page ? POWER_MAX : Math.max(level, Math.min(POWER_MAX - 1, +st.power || 1));
        show(st.stage || "Ищу видео", st.found);
      } while (st.status === "running");
      activeAnalysisId = null;
      if (st.status === "cancelled") {
        results.innerHTML = "";
        hideStatus();
        return null;
      }
      if (st.status === "error") throw new Error(st.error || "Поиск не удался");
      return st.result;
    };
    show(page ? "Читаю страницу из окна" : "Читаю страницу");
    try {
      let result = await ask(payload);
      if (!result) return;
      const local = result.reason?.local;
      if (!page && local && !isLive(result) && ["geo", "blocked"].includes(result.reason.code)) {
        level = POWER_MAX;
        const timer = setInterval(() => { if (gone()) clearInterval(timer); else show("Серверу сайт не открылся, пробую через ваш компьютер"); }, 1000);
        show("Серверу сайт не открылся, пробую через ваш компьютер");
        const seen = await readPage(local).catch(() => null);
        clearInterval(timer);
        if (gone()) return;
        if (seen?.found?.length) {
          const again = await ask({ url, deep: false, referer: payload.referer, page: seen });
          if (!again) return;
          if (isLive(again)) result = again;
        }
      }
      renderResults(result, url, { level, spent: spent() });
      if (isLive(result)) rememberRecent(url, result.title);
    } catch (err) {
      if (err?.name === "AbortError" || my !== analyzeSeq) return;
      results.innerHTML = "";
      setStatus(`Ошибка: ${err.message || err}`, { err: true });
      toast(`Загрузчик: ${err.message || err}`, "error");
    } finally {
      if (my === analyzeSeq) {
        activeAnalysisId = null;
        analyzeAbort = null;
        submit.disabled = deepBtn.disabled = false;
        submit.textContent = "Найти";
      }
    }
  }

  function setBackdrop(url) {
    const bg = $("#pr-hero-bg");
    const h = $("#pr-hero");
    if (!bg || !h) return;
    bg.style.backgroundImage = url ? `url("${url.replace(/["\\\n\r]/g, encodeURIComponent)}")` : "";
    h.classList.toggle("has-poster", !!url);
  }

  function renderResults(r, analyzedUrl, { level = 0, spent = 0 } = {}) {
    const diag = level ? `<span class="pr-spent" title="${esc((r.diagnostics || []).map(d => `${d.name}: ${d.ok === false ? d.error || "нет" : d.count ?? d.reason ?? "да"}`).join("\n"))}">${powerHtml(level)}${isLive(r) ? "Хватило мощности" : "Искал на мощности"} ${level} из ${POWER_MAX}${spent ? ` · ${spent} с` : ""}</span>` : "";
    const poster = /^https:\/\//i.test(r.poster || "") ? r.poster : "";
    const host = hostOf(analyzedUrl);
    const count = (r.candidates || []).length;
    const picks = bestByHeight(r.candidates || []);
    const wanted = readPref().quality || 1080;
    const def = picks.find(p => p.height <= wanted) || picks[picks.length - 1];
    const pickHtml = picks.length >= 2 ? `
          <div class="pr-pick">
            <div class="pr-qs" role="radiogroup" aria-label="Качество">${picks.map(p => `<button type="button" role="radio" aria-checked="${p === def}" class="${p === def ? "on" : ""}" data-pick="${p.i}" title="${esc([p.c.source, p.c.protocol, p.c.ext].filter(Boolean).join(" · "))}"><b>${p.height}p</b><small>${esc(sizeGuess(p.c, r.duration) || p.c.ext || "поток")}</small></button>`).join("")}</div>
            <button type="button" class="btn primary" id="pr-pick-dl" data-dl="${def.i}">Скачать</button>
          </div>` : "";
    const head = `
      <div class="pr-meta${poster ? "" : " no-poster"}">
        <div class="pr-poster">
          ${poster ? `<img id="pr-poster-img" src="${esc(poster)}" alt="" referrerpolicy="no-referrer">` : ""}
          <svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M3 5h18v14H3z"/><path d="M10 9l5 3-5 3z" fill="currentColor" stroke="none"/></svg>
        </div>
        <div class="pr-meta-body">
          ${host ? `<div class="pr-host">${esc(host)}</div>` : ""}
          <div class="pr-title">${esc(r.title || "Без названия")}</div>
          <div class="pr-facts">
            ${r.duration ? `<span class="pr-dur">${fmtDur(r.duration)}</span>` : ""}
            <span class="pr-dur">${count ? `Потоков: ${count}` : "Потоки не найдены"}</span>
          </div>
          ${pickHtml}
          <div class="pr-diag">${diag}</div>
        </div>
      </div>`;

    const rowsHtml = (r.candidates || []).map((c, i) => {
      const q = c.name ? esc((c.ext || "файл").toUpperCase()) : heightOf(c) ? `${heightOf(c)}p` : c.audio_only ? "звук" : esc(c.quality || "?");
      const protoExt = [c.protocol, c.ext].filter(Boolean).join(" · ");
      const size = c.filesize ? `${c.filesize_estimated ? "≈ " : ""}${fmtSize(c.filesize)}` : "";
      const extras = [
        c.bitrate ? `${(c.bitrate / 1e6).toFixed(1)} Мбит/с` : "",
        c.codecs ? c.codecs.split(",")[0].split(".")[0] : "",
        c.mirrors?.length ? `+${c.mirrors.length} зеркал${c.mirrors.length === 1 ? "о" : "а"}` : "",
        c.audio_only ? "только звук" : "",
        c.teaser ? "похоже на трейлер" : "",
        c.alive === false ? "не отвечает" : "",
        c.drm ? "DRM" : "",
      ].filter(Boolean).map(x => ` · ${esc(x)}`).join("");
      return `
        <div class="pr-row${c.alive === false ? " is-dead" : ""}">
          <div class="pr-col pr-q">${q}</div>
          <div class="pr-col pr-info">
            ${c.name ? `<div class="pr-name" title="${esc(c.name)}">${esc(c.name)}</div>` : ""}
            <div class="pr-src"><span class="pr-engine sm" data-auto-engine="${engineOf(c)}">${engineOf(c)}</span> ${esc(sourceName(c.source))} ${protoExt ? `· ${esc(protoExt)}` : ""} ${size ? `· ${size}` : ""}${extras}</div>
            <div class="pr-url" title="${esc(c.url)}">${esc(c.url)}</div>
            ${c.drm ? `<div class="pr-key-row"><input type="text" class="pr-key-input" data-key="${i}" placeholder="KID:KEY (hex32:hex32)" spellcheck="false" autocomplete="off"><button type="button" class="btn sm" data-auto-key="${i}" title="Получить ключ автоматически через Widevine CDM">Авто</button></div>` : ""}
          </div>
          <div class="pr-col pr-actions">
            <button type="button" class="btn sm" data-copy="${i}">Копировать</button>
            <button type="button" class="btn sm primary" data-dl="${i}">Скачать</button>
          </div>
        </div>`;
    }).join("");

    const candidatesBlock = (r.candidates && r.candidates.length)
      ? (pickHtml ? `<details class="pr-reqs pr-all"><summary>Все потоки <span class="pr-cnt">${count}</span></summary><div class="pr-list">${rowsHtml}</div></details>` : `<div class="pr-list">${rowsHtml}</div>`)
      : `<div class="pr-none">
          <span class="pr-none-ic">${iconHtml(r.reason?.code === "geo" ? "globe" : ["challenge", "login", "paid"].includes(r.reason?.code) ? "lock" : "eye")}</span>
          <b>${esc(r.reason?.message || "На странице не найдено видео.")}</b>
          ${WINDOW_HINTS[r.reason?.code || "no_video"] ? `<small>${WINDOW_HINTS[r.reason?.code || "no_video"]}</small>
          <div class="pr-empty-act"><button type="button" class="btn sm primary" data-open-window>Открыть в окне</button></div>` : ""}
        </div>`;

    const allReqs = (r.requests || []).filter(x => x.status && x.status < 400);
    const reqs = [
      ...allReqs.filter(x => x.media),
      ...allReqs.filter(x => !x.media),
    ];
    const reqRows = reqs.map((x, i) => {
      const ct = (x.content_type || "").split(";")[0];
      const size = fmtSize(x.size);
      return `
        <div class="pr-req${x.media ? " on" : ""}">
          <div class="pr-req-ct">${x.media ? "🎬 " : ""}${esc(ct)}${size ? ` · ${size}` : ""}</div>
          <div class="pr-req-url" title="${esc(x.url)}">${esc(x.url)}</div>
          <div class="pr-req-actions">
            <button type="button" class="btn sm" data-req-copy="${i}">Копировать</button>
            <button type="button" class="btn sm primary" data-req-dl="${i}">Скачать</button>
          </div>
        </div>`;
    }).join("");
    const requestsBlock = reqs.length
      ? `<details class="pr-reqs"><summary>Сетевые запросы страницы <span class="pr-cnt">${reqs.length}</span></summary><div class="pr-req-list">${reqRows}</div></details>`
      : "";

    const notice = r.reason && r.candidates?.length ? `<div class="pr-status">${esc(r.reason.message)}</div>` : "";
    results.innerHTML = head + notice + profileHtml(r.profile) + candidatesBlock + requestsBlock;
    hideStatus();
    bindProfile(r);
    results.querySelector(".pr-qs")?.addEventListener("click", e => {
      const b = e.target.closest("[data-pick]");
      if (!b) return;
      results.querySelectorAll("[data-pick]").forEach(x => { x.classList.toggle("on", x === b); x.setAttribute("aria-checked", x === b); });
      $("#pr-pick-dl").dataset.dl = b.dataset.pick;
      savePref({ quality: picks.find(p => p.i === +b.dataset.pick).height });
    });
    syncEngine();
    const posterImg = $("#pr-poster-img");
    if (posterImg) {
      posterImg.addEventListener("load", () => { if (results.isConnected && !hero.hidden) setBackdrop(poster); }, { once: true });
      posterImg.addEventListener("error", () => {
        posterImg.remove();
        results.querySelector(".pr-meta")?.classList.add("no-poster");
      }, { once: true });
    }

    const origin = pageOrigin(analyzedUrl);
    results.onclick = async ev => {
      if (ev.target.closest("[data-open-window]")) {
        input.value = analyzedUrl;
        syncUrl();
        openInWindow(r.reason?.local || { url: analyzedUrl }, analyzedUrl);
        return;
      }
      const cp = ev.target.closest("[data-copy]");
      const dl = ev.target.closest("[data-dl]");
      const rc = ev.target.closest("[data-req-copy]");
      const rd = ev.target.closest("[data-req-dl]");
      if (cp) {
        const c = r.candidates?.[+cp.dataset.copy];
        if (!c?.url) return;
        try { await navigator.clipboard.writeText(c.url); copied(cp); } catch { toast("Не вышло скопировать", "error"); }
      } else if (rc) {
        const q = reqs[+rc.dataset.reqCopy];
        if (!q?.url) return;
        try { await navigator.clipboard.writeText(q.url); copied(rc); } catch { toast("Не вышло скопировать", "error"); }
      } else if (ev.target.closest("[data-auto-key]")) {
        const ab = ev.target.closest("[data-auto-key]");
        const idx = +ab.dataset.autoKey;
        const c = r.candidates?.[idx];
        if (!c) return;
        const ki = results.querySelector(`[data-key="${idx}"]`);
        ab.disabled = true; ab.textContent = "Получаю…";
        try {
          const res = await fetch(`${API_BASE}/parser/drm/keys`, {
            method: "POST",
            headers: { "Content-Type": "application/json", ...clientHeaders() },
            body: JSON.stringify({ mpd_url: c.url, page_url: analyzedUrl }),
          });
          if (!res.ok) throw new Error(await errorText(res));
          const { keys } = await res.json();
          if (keys?.length && ki) ki.value = keys.join(", ");
          else toast("Ключи не найдены", "error");
        } catch (err) {
          toast(`DRM: ${err.message || err}`, "error");
        } finally { ab.disabled = false; ab.textContent = "Авто"; }
      } else if (dl || rd) {
        const btn = dl || rd;
        const idx = dl ? +dl.dataset.dl : null;
        const src = dl ? r.candidates?.[idx] : reqs[+rd.dataset.reqDl];
        if (!src?.url) return;
        const item = dl ? { ...src } : {
          url: src.url,
          headers: { ...(analyzedUrl ? { "Referer": analyzedUrl } : {}), ...(origin ? { "Origin": origin } : {}) },
        };
        const keyInput = idx !== null ? results.querySelector(`[data-key="${idx}"]`) : null;
        const keys = keyInput?.value.split(/[,\s]+/).map(s => s.trim()).filter(Boolean) || [];
        if (keys.length) item.keys = keys;
        else delete item.keys;
        btn.disabled = true;
        btn.textContent = "Куда сохранить…";
        try {
          await downloadCandidate(item, r.title, btn);
        } catch (err) {
          toast(`Загрузка: ${err.message || err}`, "error");
        } finally {
          if (btn.isConnected) {
            btn.disabled = false;
            btn.textContent = "Скачать";
            btn.classList.remove("pr-dl-progress");
            btn.style.removeProperty("--pr-progress");
          }
          loadHistory();
        }
      }
    };

    const only = r.candidates || [];
    if (only.length === 1 && !only[0].audio_only && !only[0].drm && only[0].alive !== false && !hero.hidden && results.isConnected) {
      results.querySelector('[data-dl="0"]')?.click();
    }
  }

  function copied(btn) {
    if (btn.classList.contains("pd-ok")) return;
    pressDone(btn, "Есть", 1100).then(() => { btn.classList.remove("pd-ok"); btn.textContent = "Копировать"; btn.style.minWidth = ""; });
  }

  async function downloadCandidate(c, title, btn) {
    const rawBase = (c.name || "").replace(/\.[^.]+$/, "") || title || "video";
    const defaultName = sanitizeFileName(rawBase, "video");
    const ext = ["zip", "rar", "7z"].includes(c.ext) ? c.ext : "mp4";
    const savePath = await pickOutputFile(`${defaultName}.${ext}`, saveFilter(ext));
    if (!savePath) return;
    toast(`Сохраню в ${savePath}`, "info");
    if (btn?.isConnected) btn.textContent = "0%";

    const start = await fetch(`${API_BASE}/parser/download`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...clientHeaders() },
      body: JSON.stringify({ url: c.url, headers: c.headers || {}, name: rawBase, engine, ...(c.keys?.length ? { keys: c.keys } : {}) }),
    });
    if (!start.ok) throw new Error(await errorText(start));
    const { job_id } = await start.json();
    selfSaving.add(job_id);
    loadHistory();

    const cancelBtn = document.createElement("button");
    cancelBtn.type = "button";
    cancelBtn.className = "btn sm";
    cancelBtn.textContent = "Отмена";
    cancelBtn.onclick = () => {
      cancelBtn.disabled = true;
      fetch(`${API_BASE}/parser/download/${job_id}/cancel`, { method: "POST", headers: clientHeaders() })
        .catch(() => { cancelBtn.disabled = false; });
    };
    if (btn?.isConnected) btn.after(cancelBtn);

    try {
      while (true) {
        await new Promise(r => setTimeout(r, 700));
        const r = await fetch(`${API_BASE}/parser/download/${job_id}/status`, {
          headers: clientHeaders(),
        });
        if (!r.ok) throw new Error(await errorText(r));
        const job = await r.json();
        if (btn?.isConnected) renderBtnProgress(btn, job);
        if (job.status === "done") break;
        if (job.status === "cancelled") { toast("Загрузка отменена", "info"); return; }
        if (job.status === "error") throw new Error(job.error || "Ошибка загрузки");
      }
      cancelBtn.remove();
      if (btn?.isConnected) btn.textContent = "Сохраняю…";
      await saveJob(job_id, savePath);
    } finally {
      cancelBtn.remove();
      selfSaving.delete(job_id);
    }
  }

  function profileHtml(p) {
    if (!p || (!p.translations?.length && !p.episodes?.length)) return "";
    const pref = readPref();
    const list = p.translations || [];
    const mine = list.findIndex(t => t.title === pref.voice);
    const current = mine >= 0 ? mine : Math.max(0, list.findIndex(t => t.selected));
    const quality = [1080, 720, 480, 360].find(h => h <= (pref.batch || 720)) || 360;
    const eps = p.episodes || [];
    return `
      <div class="pr-profile">
        ${list.length ? `<div class="pr-line"><span class="pr-lab">Озвучка</span>
          <div class="pr-vs" role="radiogroup" aria-label="Озвучка">${list.map((t, i) => `<button type="button" role="radio" class="${i === current ? "on" : ""}" aria-checked="${i === current}" data-voice="${i}">${esc(t.title)}${t.type === "subtitles" ? " <small>субтитры</small>" : ""}</button>`).join("")}</div></div>` : ""}
        ${eps.length ? `<div class="pr-line"><span class="pr-lab">Серии</span>
          <div class="pr-eps" aria-label="Серии" title="С зажатым Shift выделится весь промежуток">${eps.map((e, i) => `<button type="button" data-ep="${i}" aria-pressed="${String(e.id) === String(p.current_episode)}" title="${esc(e.label || "")}">${esc(e.number ?? "?")}</button>`).join("")}</div></div>` : ""}
        <div class="pr-line pr-line-act"><span class="pr-lab">Качество</span>
          <div class="pr-vs" role="radiogroup" aria-label="Качество">${[1080, 720, 480, 360].map(h => `<button type="button" role="radio" class="${h === quality ? "on" : ""}" aria-checked="${h === quality}" data-batchq="${h}">до ${h}p</button>`).join("")}</div>
          <span class="u-flex1"></span>
          ${eps.length ? `<button type="button" class="btn sm" id="pr-ep-all">Выбрать все</button>` : ""}
          ${list.length ? `<button type="button" class="btn sm" id="pr-voice-open" title="Открыть плеер с этой озвучкой и найти его потоки">Потоки этой озвучки</button>` : ""}
          <button type="button" class="btn sm primary" id="pr-enqueue">В очередь</button>
        </div>
      </div>`;
  }

  function bindProfile(r) {
    const p = r.profile;
    if (!p) return;
    const box = results.querySelector(".pr-profile");
    if (!box) return;
    const voice = () => p.translations?.[+(box.querySelector("[data-voice].on")?.dataset.voice ?? -1)];
    const epAllBtn = $("#pr-ep-all");
    const eps = [...box.querySelectorAll("[data-ep]")];
    const isOn = b => b.getAttribute("aria-pressed") === "true";
    const syncEps = () => {
      const on = eps.filter(isOn);
      if (epAllBtn) epAllBtn.textContent = eps.length && on.length === eps.length ? "Снять выбор" : "Выбрать все";
      const nums = on.map(b => Number(p.episodes[+b.dataset.ep].number)).filter(Number.isInteger);
      const enq = $("#pr-enqueue");
      enq.textContent = !eps.length ? "В очередь" : on.length ? `В очередь: ${on.length > 1 && nums.length === on.length ? epRanges(nums) : `${on.length} шт.`}` : "Выберите серии";
      if (eps.length && on.length === 1 && nums.length === 1) enq.textContent = `В очередь: серия ${nums[0]}`;
      enq.disabled = !!eps.length && !on.length;
    };
    let anchor = eps.findIndex(isOn);
    box.addEventListener("click", ev => {
      const pickOne = (sel, key) => {
        const b = ev.target.closest(sel);
        if (!b) return false;
        box.querySelectorAll(sel).forEach(x => { x.classList.toggle("on", x === b); x.setAttribute("aria-checked", x === b); });
        savePref(key(b));
        return true;
      };
      if (pickOne("[data-voice]", b => ({ voice: p.translations[+b.dataset.voice].title }))) return;
      if (pickOne("[data-batchq]", b => ({ batch: +b.dataset.batchq }))) return;
      const ep = ev.target.closest("[data-ep]");
      if (!ep) return;
      const at = eps.indexOf(ep);
      const on = !isOn(ep);
      const [from, to] = ev.shiftKey && anchor >= 0 ? [Math.min(anchor, at), Math.max(anchor, at)] : [at, at];
      for (let i = from; i <= to; i++) eps[i].setAttribute("aria-pressed", ev.shiftKey ? true : on);
      anchor = at;
      syncEps();
    });
    $("#pr-voice-open")?.addEventListener("click", () => {
      const v = voice();
      if (!v) return;
      if (cookieOrigin && cookieOrigin !== pageOrigin(v.url)) {
        cookieInput.value = "";
        cookieOrigin = "";
        cookieHost = "";
        syncSettingsMeta();
      }
      input.value = v.url;
      syncUrl();
      analyzeReferer = p.referer || null;
      analyze(true);
    });
    epAllBtn?.addEventListener("click", () => {
      const on = !eps.every(isOn);
      eps.forEach(b => b.setAttribute("aria-pressed", on));
      syncEps();
    });
    syncEps();
    $("#pr-enqueue")?.addEventListener("click", async ev => {
      const btn = ev.currentTarget;
      const picked = eps.filter(isOn).map(b => p.episodes[+b.dataset.ep]);
      const quality = +box.querySelector("[data-batchq].on").dataset.batchq;
      const title = r.title || "video";
      const v = voice();
      let payload;
      if (p.site === "animelib") {
        if (!picked.length || !v) { toast("Выберите серии и озвучку", "error"); return; }
        payload = { site: "animelib", episode_ids: picked.map(e => e.id), team: v.title, title, referer: p.referer, quality };
      } else if (p.episodes?.length) {
        if (!picked.length) { toast("Выберите серии", "error"); return; }
        payload = { items: picked.map(e => ({ url: e.url, referer: p.referer, name: `${title} - ${e.number}` })), quality };
      } else {
        if (!v) { toast("Выберите озвучку", "error"); return; }
        payload = { items: [{ url: v.url, referer: p.referer, name: `${title} [${v.title}]` }], quality };
      }
      btn.disabled = true;
      try {
        const res = await fetch(`${API_BASE}/parser/queue`, {
          method: "POST",
          headers: { "Content-Type": "application/json", ...clientHeaders() },
          body: JSON.stringify({ ...payload, engine }),
        });
        if (!res.ok) throw new Error(await errorText(res));
        const { job_ids } = await res.json();
        toast(`В очереди: ${job_ids.length}`, "info");
        const details = $("#pr-history details");
        if (details) details.open = true;
        loadHistory(true);
      } catch (err) {
        toast(`Очередь: ${err.message || err}`, "error");
      } finally {
        btn.disabled = false;
      }
    });
  }

  async function saveJob(jobId, savePath) {
    if (savingJobs.has(jobId)) return false;
    savingJobs.add(jobId);
    try {
      const ok = await downloadFile({
        command: "download_api_file",
        args: { apiPath: `parser/download/${jobId}/file` },
        savePath,
        name: savePath.split(/[\\/]/).pop(),
      });
      if (ok) {
        await fetch(`${API_BASE}/parser/download/${jobId}/delete`, { method: "POST", headers: clientHeaders() }).catch(() => {});
      }
      return ok;
    } finally {
      savingJobs.delete(jobId);
      loadHistory();
    }
  }


  async function helpJobs(jobs) {
    const job = localBusy ? null : jobs.find(j => j.status === "local");
    if (!job) return;
    localBusy = true;
    try {
      const page = await readPage(job.local);
      if (page.found?.length && !localTried.has(job.id)) {
        await fetch(`${API_BASE}/parser/download/${job.id}/page`, {
          method: "POST",
          headers: { "Content-Type": "application/json", ...clientHeaders() },
          body: JSON.stringify({ page }),
        });
      }
    } catch {
    } finally {
      localTried.add(job.id);
      localBusy = false;
      loadHistory();
    }
  }

  async function loadHistory(open = false) {
    const box = $("#pr-history");
    if (!box) return;
    clearTimeout(historyTimer);
    let jobs = [];
    try {
      const r = await fetch(`${API_BASE}/parser/jobs`, { headers: clientHeaders() });
      if (!r.ok) {
        if (lastHadActive && box.isConnected) historyTimer = setTimeout(loadHistory, 5000);
        return;
      }
      ({ jobs } = await r.json());
    } catch (_) {
      if (lastHadActive && box.isConnected) historyTimer = setTimeout(loadHistory, 5000);
      return;
    }
    if (!box.isConnected) return;
    jobs.forEach(j => { if (j.status === "error" && j.local && !localTried.has(j.id)) j.status = "local"; });
    helpJobs(jobs);
    const finished = jobs.filter(j => JOB_OPEN.has(jobSeen.get(j.id)) && !JOB_OPEN.has(j.status) && !selfSaving.has(j.id));
    jobSeen = new Map(jobs.map(j => [j.id, j.status]));
    finished.forEach(announceJob);
    const active = jobs.filter(j => JOB_OPEN.has(j.status));
    lastHadActive = active.length > 0;
    setParserBadge(active.length);
    document.dispatchEvent(new CustomEvent("parser:jobs", { detail: jobs }));
    if (!jobs.length) { box.innerHTML = ""; delete box.dataset.restSig; return; }
    const done = jobs.filter(j => j.status === "done");
    const rest = jobs.filter(j => !JOB_OPEN.has(j.status));
    const clearable = rest.filter(j => j.status === "error" || j.status === "cancelled");
    let activeWrap = box.querySelector(":scope > .pr-active");
    let restWrap = box.querySelector(":scope > .pr-rest-wrap");
    if (!activeWrap || !restWrap) {
      box.innerHTML = `<div class="pr-active"></div><div class="pr-rest-wrap"></div>`;
      activeWrap = box.querySelector(":scope > .pr-active");
      restWrap = box.querySelector(":scope > .pr-rest-wrap");
      delete box.dataset.restSig;
    }
    activeWrap.hidden = !active.length;
    const keepIds = new Set(active.map(j => String(j.id)));
    const existing = new Map();
    for (const el of [...activeWrap.querySelectorAll(":scope > .pr-act")]) {
      const id = el.dataset.jobId;
      if (!id || !keepIds.has(id)) el.remove();
      else existing.set(id, el);
    }
    active.forEach((j, idx) => {
      const pct = Math.max(0, Math.min(100, Number(j.percent) || 0));
      const total = Number(j.total) || 0, got = Number(j.downloaded) || 0, speed = Number(j.speed) || 0;
      const eta = total > got && speed > 0 ? fmtLeft((total - got) / speed) : "";
      const amount = total ? ` · ${(got / 1048576).toFixed(0)}/${(total / 1048576).toFixed(0)} МБ` : "";
      const merging = j.status === "running" && j.phase === "merging";
      const line = merging
        ? "Склеиваю видео и звук…"
        : j.status === "running"
          ? `${ENGINE_NAMES[j.active_engine] ? `${ENGINE_NAMES[j.active_engine]} · ` : ""}${j.active_engine === "torrent" ? torrentStats(j) : `${amount.slice(3)}${speed ? ` · ${(speed / 1048576).toFixed(1)} МБ/с` : ""}${eta ? ` · ещё ${eta}` : ""}`}`
          : (j.waiting || JOB_STATUS[j.status] || j.status);
      const indet = merging || !(j.status === "running" && pct > 0);
      const title = j.filename || j.name || "";
      let card = existing.get(String(j.id));
      if (!card) {
        const tmp = document.createElement("div");
        tmp.innerHTML = `<div class="pr-act${j.waiting ? " is-warn" : ""}" data-job-id="${esc(j.id)}">
          <span class="a3-ring${indet ? " indet" : ""}" style="--p:${pct}"><b>${indet ? "" : `${pct}%`}</b></span>
          <div class="pr-act-main"><b title="${esc(title)}">${esc(title)}</b><small${j.waiting ? ` class="pr-act-warn"` : ""}>${esc(line)}</small></div>
          <button type="button" class="btn sm" data-job-cancel="${esc(j.id)}">Отмена</button>
        </div>`;
        card = tmp.firstElementChild;
        activeWrap.appendChild(card);
      } else {
        card.classList.toggle("is-warn", !!j.waiting);
        const bEl = card.querySelector(".pr-act-main b");
        if (bEl && bEl.textContent !== title) { bEl.textContent = title; bEl.title = title; }
        const ring = card.querySelector(".a3-ring");
        ring.classList.toggle("indet", indet);
        ring.style.setProperty("--p", pct);
        ring.querySelector("b").textContent = indet ? "" : `${pct}%`;
        const smEl = card.querySelector("small");
        if (smEl) {
          smEl.textContent = line;
          smEl.className = j.waiting ? "pr-act-warn" : "";
        }
      }
      if (activeWrap.children[idx] !== card) activeWrap.insertBefore(card, activeWrap.children[idx] || null);
    });
    const prevDetails = restWrap.querySelector("details");
    const wasOpen = open || (prevDetails ? prevDetails.open : done.length > 0);
    const restSig = JSON.stringify([
      savingAll || "",
      rest.map(j => [j.id, j.status, j.size || 0, j.error || "", j.finished_at || 0, savingJobs.has(j.id)]),
      open ? 1 : 0,
    ]);
    if (box.dataset.restSig !== restSig) {
      box.dataset.restSig = restSig;
      const histBar = (done.length > 1 || clearable.length > 0) ? `<div class="pr-hist-bar">
        ${done.length > 1 ? `<button type="button" class="btn sm primary" id="pr-save-all"${savingAll ? " disabled" : ""}>${savingAll ? esc(savingAll) : `Сохранить все в папку · ${done.length}`}</button>` : ""}
        ${clearable.length > 0 ? `<button type="button" class="btn sm" id="pr-clear-failed">Убрать неудачные · ${clearable.length}</button>` : ""}
      </div>` : "";
      restWrap.innerHTML = rest.length ? `<details class="pr-reqs"${wasOpen ? " open" : ""}><summary>Готовые и завершённые <span class="pr-cnt">${rest.length}</span><small>файлы хранятся 30 минут</small></summary>
        ${histBar}
        <div class="pr-req-list">${rest.map(j => {
          const isSaving = savingJobs.has(j.id);
          const stCls = j.status === "done" ? "is-done" : j.status === "error" ? "is-err" : "is-muted";
          return `
        <div class="pr-req pr-job ${stCls}">
          ${j.status === "done" && j.finished_at ? `<span class="pr-ttl" data-ttl="${Number(j.finished_at)}" style="--p:${ttlLeft(j.finished_at)}"></span>` : `<span class="pr-ttl none">${j.status === "error" ? "!" : "–"}</span>`}
          <div class="pr-req-ct"><span class="pr-jst ${stCls}">${esc(JOB_STATUS[j.status] || j.status)}</span>${j.size ? ` · ${fmtSize(j.size)}` : ""}${j.error ? ` · ${esc(j.error)}` : ""}${j.status === "done" && expiryText(j.finished_at) ? ` · <span class="pr-expire" data-expire="${Number(j.finished_at)}">${expiryText(j.finished_at)}</span>` : ""}</div>
          <div class="pr-req-url" title="${esc(j.filename || j.name)}">${esc(j.filename || j.name)}</div>
          <div class="pr-req-actions">
            ${j.status === "done" ? `<button type="button" class="btn sm${done.length > 1 ? "" : " primary"}" data-job-save="${esc(j.id)}"${isSaving || savingAll ? " disabled" : ""}>${isSaving ? "Сохраняю…" : "Сохранить"}</button>` : ""}
            <button type="button" class="btn sm" data-job-remove="${esc(j.id)}" title="${j.status === "done" ? "Убрать из списка и удалить файл с сервера" : "Убрать из списка"}"${isSaving ? " disabled" : ""}>✕</button>
          </div>
        </div>`;
        }).join("")}</div></details>` : "";
    }
    box.onclick = async ev => {
      const cancel = ev.target.closest("[data-job-cancel]");
      if (cancel) {
        const jid = cancel.dataset.jobCancel;
        cancel.disabled = true;
        cancel.textContent = "Отменяю…";
        localTried.add(jid);
        await fetch(`${API_BASE}/parser/download/${jid}/cancel`, { method: "POST", headers: clientHeaders() }).catch(() => {});
        await loadHistory();
        if (box.isConnected && box.querySelector(`.pr-act[data-job-id="${jid}"]`)) {
          clearTimeout(historyTimer);
          historyTimer = setTimeout(loadHistory, 600);
        }
        return;
      }
      const remove = ev.target.closest("[data-job-remove]");
      if (remove) {
        remove.disabled = true;
        await fetch(`${API_BASE}/parser/download/${remove.dataset.jobRemove}/delete`, { method: "POST", headers: clientHeaders() }).catch(() => {});
        loadHistory();
        return;
      }
      const clearFailed = ev.target.closest("#pr-clear-failed");
      if (clearFailed) {
        clearFailed.disabled = true;
        await Promise.all(clearable.map(j => fetch(`${API_BASE}/parser/download/${j.id}/delete`, { method: "POST", headers: clientHeaders() }).catch(() => {})));
        loadHistory();
        return;
      }
      if (ev.target.closest("#pr-save-all")) {
        if (savingAll) return;
        const dir = await pickOutputDir();
        if (!dir) return;
        const batch = [...done];
        const used = new Set();
        let ok = 0;
        try {
          for (let i = 0; i < batch.length; i++) {
            savingAll = `Сохраняю ${i + 1} из ${batch.length}…`;
            const saveAllBtn = $("#pr-save-all");
            if (saveAllBtn) { saveAllBtn.disabled = true; saveAllBtn.textContent = savingAll; }
            const j = batch[i];
            const path = uniqueSavePath(dir, j.filename || `${j.name || "video"}.mp4`, used);
            if (await saveJob(j.id, path)) ok++;
          }
          toast(`Сохранено ${ok} из ${batch.length}`, ok === batch.length ? "success" : "info");
        } finally {
          savingAll = null;
          loadHistory();
        }
        return;
      }
      const b = ev.target.closest("[data-job-save]");
      if (!b) return;
      const job = jobs.find(j => j.id === b.dataset.jobSave);
      if (!job || savingJobs.has(job.id)) return;
      const fileName = sanitizeFileName(job.filename || `${job.name || "video"}.mp4`, "video.mp4");
      const savePath = await pickOutputFile(fileName, saveFilter(fileName.split(".").pop()));
      if (!savePath) return;
      b.disabled = true;
      b.textContent = "Сохраняю…";
      await saveJob(job.id, savePath);
    };
    if (active.length && box.isConnected) historyTimer = setTimeout(loadHistory, 2500);
    else if (done.length && box.isConnected) historyTimer = setTimeout(function tickExpiry() {
      if (!box.isConnected) return;
      let expired = false;
      box.querySelectorAll("[data-expire]").forEach(el => {
        el.textContent = expiryText(el.dataset.expire);
        if (Number(el.dataset.expire) + JOB_TTL_S < Date.now() / 1000) expired = true;
      });
      box.querySelectorAll("[data-ttl]").forEach(el => el.style.setProperty("--p", ttlLeft(el.dataset.ttl)));
      if (expired) loadHistory();
      else historyTimer = setTimeout(tickExpiry, 30000);
    }, 30000);
  }

  function announceJob(j) {
    const name = j.filename || j.name || "видео";
    if (j.status === "done") {
      notifyDesktop("Загрузка готова", name, "parser");
      toast(`Скачалось на сервере: ${name}`, "success", { label: "Сохранить", onClick: async () => {
        if (savingJobs.has(j.id)) return;
        const fileName = sanitizeFileName(j.filename || `${j.name || "video"}.mp4`, "video.mp4");
        const savePath = await pickOutputFile(fileName, saveFilter(fileName.split(".").pop()));
        if (savePath) await saveJob(j.id, savePath);
      } });
    } else if (j.status === "error") {
      notifyDesktop("Загрузка не удалась", `${name}${j.error ? `: ${j.error}` : ""}`, "parser");
      toast(`Не скачалось: ${name}${j.error ? ` — ${j.error}` : ""}`, "error");
    }
  }

  function renderBtnProgress(btn, job) {
    const pct = typeof job.percent === "number" ? job.percent : 0;
    const spd = job.speed ? `${(job.speed / 1024 / 1024).toFixed(1)} МБ/с` : "";
    const got = job.downloaded ? `${(job.downloaded / 1024 / 1024).toFixed(0)}` : "0";
    const total = job.total ? `/${(job.total / 1024 / 1024).toFixed(0)}` : "";
    btn.textContent = job.phase === "merging"
      ? "Склеиваю…"
      : `${ENGINE_NAMES[job.active_engine] ? `${ENGINE_NAMES[job.active_engine]} · ` : ""}${pct}% · ${got}${total} МБ${spd ? " · " + spd : ""}`;
    btn.style.setProperty("--pr-progress", pct + "%");
    btn.classList.add("pr-dl-progress");
  }

  mountedRefresh = () => {
    refreshAccess();
    loadHistory();
    lastCookieOrigin = "";
    syncUrl();
  };
  mountedTeardown = () => {
    clearTimeout(historyTimer);
    historyTimer = null;
    cancelAnalyze(true);
    closeCatalogFn?.();
    closeCatalogFn = null;
    closeOwner?.();
    closeOwner = null;
    pageListeners?.abort();
    pageListeners = null;
  };

  return true;
}
