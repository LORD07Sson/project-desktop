
import { origin as SERVER_ORIGIN } from "../../server.json";
import { state } from "./state.js";
import { addPreviewHeader } from "./role-preview.js";
import { $ } from "./utils.js";
import { tagLogger } from "./applog.js";
import { getVersion } from "./tauri.js";
import { still } from "./motion.js";
import { askDrop, verbOf } from "./droplet.js";

const toastLog = tagLogger("toast");

let appVersion = "";
getVersion().then(v => { appVersion = v; }).catch(() => { });

export function clientHeaders(headers = {}) {
  if (state.token) headers["X-Init-Data"] = state.token;
  if (appVersion) headers["X-App-Version"] = appVersion;
  return addPreviewHeader(headers);
}

export const API_BASE = `${SERVER_ORIGIN}/api`;

const REQUEST_TIMEOUT_MS = 20_000;
const NET_RETRY_MS = [1500, 3000, 5000];
const BLOB_STALL_MS = 30_000;
const BLOB_START_MS = 300_000;

let sessionExpiredFired = false;
function notifySessionExpired(detail) {
  if (sessionExpiredFired || !state.token) return;
  sessionExpiredFired = true;
  document.dispatchEvent(new CustomEvent("session-expired", { detail }));
}
export function armSessionExpiry() { sessionExpiredFired = false; }

let inFlight = 0;
function netStart() {
  inFlight += 1;
  document.documentElement.classList.add("net-busy");
}
function netEnd() {
  inFlight = Math.max(0, inFlight - 1);
  if (inFlight === 0) document.documentElement.classList.remove("net-busy");
}

function checkSessionLost(status, detail, path) {
  const revoked = status === 403 && /участник/i.test(String(detail));
  if ((status === 401 || revoked) && path !== "/desktop/pair") notifySessionExpired(String(detail));
}

function formatApiError(detail, status) {
  if (typeof detail === "string" && detail) return detail;
  if (Array.isArray(detail)) {
    const messages = detail.map(item => {
      if (typeof item === "string") return item;
      if (!item || typeof item !== "object") return "";
      const message = item.msg || item.message || item.detail;
      if (!message) return "";
      const location = Array.isArray(item.loc) ? item.loc.filter(part => part !== "query" && part !== "body" && part !== "path").join(" → ") : "";
      return location ? `${message} (${location})` : String(message);
    }).filter(Boolean);
    if (messages.length) return messages.join("; ");
  }
  if (detail && typeof detail === "object") {
    const message = detail.message || detail.msg || detail.detail || detail.error;
    if (typeof message === "string" && message) return message;
    try { return JSON.stringify(detail); } catch (_) { }
  }
  return `Ошибка ${status}`;
}

function reportApiFail(method, path, status, message) {
  document.dispatchEvent(new CustomEvent("project:api-fail", { detail: { method, path: String(path).split("?")[0], status, message } }));
}

let fallbackUntil = 0;
async function viaFallback(method, path, init, write) {
  const tauri = window.__TAURI_INTERNALS__;
  if (!tauri) return null;
  try {
    const r = await tauri.invoke("api_fallback", { method, path, headers: init.headers, body: init.body ?? null, write });
    fallbackUntil = Date.now() + 5 * 60_000;
    return new window.Response(r.body, { status: r.status, headers: { "Content-Type": "application/json" } });
  } catch (_) {
    fallbackUntil = 0;
    return null;
  }
}

export async function api(method, path, body, extraHeaders) {
  const headers = { "Content-Type": "application/json" };
  if (state.token) headers["X-Init-Data"] = state.token;
  if (appVersion) headers["X-App-Version"] = appVersion;
  addPreviewHeader(headers);
  if (extraHeaders) Object.assign(headers, extraHeaders);
  const url = `${API_BASE}${path}`;
  const controller = new AbortController();
  const beat = /[?&]pulse=1\b/.test(path);
  const timeoutMs = beat ? 4000 : /^\/titles\/\d+\/(?:take|nyaa-test|nyaa-browse)(?:\?|$)/.test(path) ? 45_000
    : /^\/report\/[^/]+\/(?:files\/\d+\/(?:qc|peaks)|assemble-estimate)(?:\?|$)/.test(path) ? 300_000
    // План сборки: сервер сперва достаёт видео серии из Telegram (сотни МБ) — это минуты, а не 20 с.
    : /^\/report\/[^/]+\/local-render\/plan(?:\?|$)/.test(path) ? 1_200_000
    : REQUEST_TIMEOUT_MS;
  const timeout = setTimeout(() => controller.abort(), timeoutMs); // DevSkim: ignore DS172411
  let resp;
  const init = {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    cache: "default",
    signal: controller.signal,
  };
  if (!beat) netStart();
  const retryable = (method === "GET" && !beat) || path === "/presence/ping";
  try {
    if (Date.now() < fallbackUntil) resp = await viaFallback(method, path, init, !retryable);
    if (!resp) for (let attempt = 0; ; attempt++) {
      try {
        resp = await fetch(url, init);
        if (!(retryable && resp.status >= 502 && resp.status <= 504 && attempt < NET_RETRY_MS.length)) break;
      } catch (e) {
        const canFallback = attempt === 0 && (e.name !== "AbortError" || retryable || path === "/desktop/pair");
        if (canFallback) {
          resp = await viaFallback(method, path, init, !retryable);
          if (resp) break;
        }
        if (!retryable || e.name === "AbortError" || attempt >= NET_RETRY_MS.length) throw e;
      }
      await new Promise(r => setTimeout(r, NET_RETRY_MS[attempt])); // DevSkim: ignore DS172411
    }
  } catch (e) {
    const failure = e.name === "AbortError"
      ? new Error("Сервер не отвечает. Проверьте соединение и попробуйте снова.")
      : new Error(`Нет связи с сервером: ${e.message}`);
    failure.network = true;
    reportApiFail(method, path, 0, failure.message);
    throw failure;
  } finally {
    clearTimeout(timeout);
    if (!beat) netEnd();
  }
  if (!resp.ok) {
    let detail = resp.status;
    try { detail = (await resp.json()).detail ?? detail; } catch (_) {}
    checkSessionLost(resp.status, detail, path);
    if (resp.status === 426) document.dispatchEvent(new CustomEvent("project:update-required", { detail: { message: formatApiError(detail, resp.status) } }));
    const err = new Error(formatApiError(detail, resp.status));
    err.status = resp.status;
    reportApiFail(method, path, resp.status, err.message);
    throw err;
  }
  const text = await resp.text();
  const data = text ? stripStatusEmoji(JSON.parse(text)) : {};
  if (path === "/whoami" && data.update_required) {
    document.dispatchEvent(new CustomEvent("project:update-required", { detail: { message: `Эта версия устарела, нужна ${data.min_version} или новее.` } }));
  }
  return data;
}

const LEADING_EMOJI_RE = /^(?:[\p{Extended_Pictographic}️‍]\s*)+/u;
const STATUS_LABEL_KEYS = ["status_label", "new_status_label", "old_status_label", "priority_label"];
function cleanLabel(value) {
  const cleaned = value.replace(LEADING_EMOJI_RE, "");
  return cleaned.trim() ? cleaned : value;
}
function stripStatusEmoji(node) {
  if (Array.isArray(node)) { node.forEach(stripStatusEmoji); return node; }
  if (!node || typeof node !== "object") return node;
  for (const key of STATUS_LABEL_KEYS) {
    if (typeof node[key] === "string") node[key] = cleanLabel(node[key]);
  }
  if (typeof node.label === "string" && typeof node.status === "string") node.label = cleanLabel(node.label);
  for (const value of Object.values(node)) {
    if (value && typeof value === "object") stripStatusEmoji(value);
  }
  return node;
}

export async function apiBlob(path, onProgress) {
  const headers = clientHeaders();
  const controller = new AbortController();
  let timer = setTimeout(() => controller.abort(), BLOB_START_MS); // DevSkim: ignore DS172411
  const arm = ms => { clearTimeout(timer); timer = setTimeout(() => controller.abort(), ms); }; // DevSkim: ignore DS172411
  const stalled = "Сервер перестал отвечать. Проверьте соединение и попробуйте снова.";
  netStart();
  try {
    let resp;
    try {
      resp = await fetch(`${API_BASE}${path}`, { headers, signal: controller.signal });
    } catch (e) {
      if (e.name === "AbortError") throw new Error(stalled);
      throw new Error(`Нет связи с сервером: ${e.message}`);
    }
    if (!resp.ok) {
      let detail = resp.status;
      try { detail = (await resp.json()).detail ?? detail; } catch (_) {}
      checkSessionLost(resp.status, detail, path);
      throw new Error(typeof detail === "string" ? detail : `Ошибка ${detail}`);
    }
    const total = Number(resp.headers.get("Content-Length")) || 0;
    if (!resp.body) { arm(BLOB_STALL_MS); return await resp.blob(); }
    const reader = resp.body.getReader();
    const chunks = [];
    let got = 0;
    for (;;) {
      arm(BLOB_STALL_MS);
      let step;
      try { step = await reader.read(); }
      catch (e) {
        reader.cancel().catch(() => {});
        throw new Error(e.name === "AbortError" ? stalled : `Загрузка прервалась: ${e.message}`);
      }
      if (step.done) break;
      chunks.push(step.value);
      got += step.value.length;
      if (onProgress) onProgress(got, total);
    }
    return new Blob(chunks);
  } finally {
    clearTimeout(timer);
    netEnd();
  }
}

function uploadDestLabel(path) {
  const p = String(path || "");
  if (/\/report\/[^/]+\/files\/upload/.test(p)) return "Отчёт / Файлы";
  if (/\/report\/[^/]+\/raws\//.test(p)) return "Отчёт / Равки";
  if (/\/report\/[^/]+\/sources\//.test(p)) return "Отчёт / Исходники";
  if (/\/report\/[^/]+\/notes\/attach/.test(p)) return "Отчёт / Заметка";
  if (/\/chats\/[^/]+\/attach/.test(p)) return "Чат / Вложение";
  if (/\/tickets\/[^/]+\/reply-attach/.test(p)) return "Тикет / Вложение";
  if (/\/titles\/[^/]+\/episodes\//.test(p)) return "Тайтл / Серия";
  if (/\/titles\/[^/]+\/intro/.test(p)) return "Тайтл / Интро";
  if (/\/titles\/[^/]+\/watermark/.test(p)) return "Тайтл / Вотермарка";
  if (/\/nyaa\/share-file/.test(p)) return "Nyaa / Отправка";
  if (/\/assemble\/cover/.test(p)) return "Сборка / Обложка";
  return "Сервер";
}

function makeUploadSpeedTracker() {
  const win = [];
  return (done) => {
    const now = Date.now();
    win.push([now, done]);
    while (win.length > 2 && now - win[0][0] > 3000) win.shift();
    const [t0, b0] = win[0];
    return now - t0 >= 300 ? Math.max(0, (done - b0) / ((now - t0) / 1000)) : 0;
  };
}

function xhrRequest(url, body, { contentType, onProgress, signal } = {}) {
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) {
      const err = new Error("Загрузка отменена.");
      err.aborted = true;
      reject(err);
      return;
    }
    const xhr = new XMLHttpRequest();
    const onAbort = () => {
      xhr.abort();
      const err = new Error("Загрузка отменена.");
      err.aborted = true;
      reject(err);
    };
    if (signal) signal.addEventListener("abort", onAbort, { once: true });
    const cleanup = () => { if (signal) signal.removeEventListener("abort", onAbort); };
    xhr.open("POST", url);
    for (const [k, v] of Object.entries(clientHeaders())) xhr.setRequestHeader(k, v);
    if (contentType) xhr.setRequestHeader("Content-Type", contentType);
    if (onProgress) xhr.upload.onprogress = e => { if (e.lengthComputable) onProgress(e.loaded); };
    xhr.onerror = () => {
      cleanup();
      const err = new Error("Нет связи с сервером, отправка оборвалась.");
      err.status = 0;
      reject(err);
    };
    xhr.onload = () => {
      cleanup();
      let data = null;
      try { data = xhr.responseText ? JSON.parse(xhr.responseText) : {}; } catch (_) { }
      if (xhr.status >= 200 && xhr.status < 300) { resolve(stripStatusEmoji(data || {})); return; }
      const detail = (data && data.detail) || (xhr.status === 413 ? "Файл слишком большой для сервера." : `Ошибка ${xhr.status}`);
      if (xhr.status === 401) notifySessionExpired(String(detail));
      const err = new Error(String(detail));
      err.status = xhr.status;
      reject(err);
    };
    xhr.send(body);
  });
}

const CHUNKED_FROM = 2 * 1024 * 1024;
const PARALLEL = 8;
const CHUNK_RETRIES = 3;
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function chunkedUpload(file, card, ctrl) {
  const start = await api("POST", "/upload/start", { name: file.name || "file", size: file.size });
  const { upload_id: id, chunk_size: chunk, parts } = start;
  const sent = new Array(parts).fill(0);
  const speedOf = makeUploadSpeedTracker();
  const report = () => {
    const done = sent.reduce((a, b) => a + b, 0);
    card.setProgress({ done, total: file.size, bps: speedOf(done) });
  };
  let next = 0;
  let failed = null;
  const worker = async () => {
    while (next < parts && !failed) {
      if (ctrl.signal.aborted) {
        const err = new Error("Загрузка отменена.");
        err.aborted = true;
        failed = err;
        return;
      }
      await ctrl.waitIfPaused();
      if (ctrl.signal.aborted) {
        const err = new Error("Загрузка отменена.");
        err.aborted = true;
        failed = err;
        return;
      }
      const i = next++;
      if (i >= parts) return;
      const blob = file.slice(i * chunk, Math.min(file.size, (i + 1) * chunk));
      for (let attempt = 1; ; attempt++) {
        try {
          await xhrRequest(`${API_BASE}/upload/${id}/chunk/${i}`, blob, {
            contentType: "application/octet-stream",
            signal: ctrl.signal,
            onProgress: loaded => { sent[i] = loaded; report(); },
          });
          sent[i] = blob.size;
          report();
          break;
        } catch (e) {
          sent[i] = 0;
          if (e.aborted) { failed = e; return; }
          const retryable = !e.status || e.status >= 500 || e.status === 400;
          if (!retryable || attempt >= CHUNK_RETRIES) { failed = e; return; }
          await sleep(1500 * attempt);
        }
      }
    }
  };
  const t0 = Date.now();
  await Promise.all(Array.from({ length: Math.min(PARALLEL, parts) }, worker));
  import("./telemetry.js").then(m => m.reportSample({ kind: "up", bytes: file.size, ms: Date.now() - t0, ok: !failed, error: failed?.message })).catch(() => { });
  if (failed) {
    api("DELETE", `/upload/${id}`).catch(() => { });
    throw failed;
  }
  return id;
}

export async function apiUpload(path, file, fields) {
  const { startTransfer } = await import("./transfer.js");
  const size = file.size || 0;
  const isChunked = size > CHUNKED_FROM;
  const dest = uploadDestLabel(path);
  const ac = new AbortController();
  let paused = false;
  let resumeResolve = null;
  const ctrl = {
    signal: ac.signal,
    waitIfPaused: () => (!paused ? Promise.resolve() : new Promise(r => { resumeResolve = r; })),
  };
  const card = startTransfer({
    name: file.name || "файл",
    size,
    kind: "upload",
    dest,
    onPauseToggle: isChunked ? next => {
      paused = next;
      if (!paused && resumeResolve) {
        const fn = resumeResolve;
        resumeResolve = null;
        fn();
      }
    } : null,
    onCancel: () => {
      paused = false;
      if (resumeResolve) {
        const fn = resumeResolve;
        resumeResolve = null;
        fn();
      }
      ac.abort();
    },
  });
  netStart();
  try {
    const form = new FormData();
    for (const [k, v] of Object.entries(fields || {})) form.append(k, v);
    let res;
    if (isChunked) {
      form.append("upload_id", await chunkedUpload(file, card, ctrl));
      card.setProgress({ done: size, total: size, finishing: true });
      res = await xhrRequest(`${API_BASE}${path}`, form, { signal: ac.signal });
    } else {
      const speedOf = makeUploadSpeedTracker();
      form.append("file", file, file.name || "image.png");
      res = await xhrRequest(`${API_BASE}${path}`, form, {
        signal: ac.signal,
        onProgress: loaded => card.setProgress({
          done: loaded,
          total: size || loaded,
          bps: speedOf(loaded),
          finishing: size > 0 && loaded >= size,
        }),
      });
    }
    card.setDone({ total: size });
    return res;
  } catch (e) {
    if (e && e.aborted) card.dismiss();
    else card.setError(e?.message || "Не удалось загрузить файл");
    throw e;
  } finally {
    netEnd();
  }
}

const inflightGets = new Map();
export function apiGet(path, params, extraHeaders) {
  const qs = params ? "?" + new URLSearchParams(Object.entries(params).filter(([, v]) => v !== "" && v != null)) : "";
  const urlPath = path + qs;
  const key = extraHeaders ? `${urlPath}\0${JSON.stringify(extraHeaders)}` : urlPath;
  let p = inflightGets.get(key);
  if (!p) {
    p = api("GET", urlPath, undefined, extraHeaders);
    inflightGets.set(key, p);
    const drop = () => { if (inflightGets.get(key) === p) inflightGets.delete(key); };
    p.then(drop, drop);
    return p;
  }
  return p.then(d => (d && typeof d === "object" ? globalThis.structuredClone(d) : d));
}
const REPORT_WRITE = /^\/(?:report\/[^/]+\/(?:status|details|delete|assign|unassign|pipeline)|reports\/bulk)(?:\/|$)/;
export async function apiPost(path, body) {
  const res = await api("POST", path, body || {});
  if (REPORT_WRITE.test(path)) document.dispatchEvent(new CustomEvent("project:report-changed"));
  return res;
}
export function apiDelete(path) { return api("DELETE", path); }

export function mediaUrl(path, params) {
  if (!state.mediaToken) return "";
  const qs = new URLSearchParams({ ...(params || {}), mtok: state.mediaToken });
  return `${API_BASE}${path}?${qs}`;
}

export const AVATAR_REFRESH_MS = 120_000;
export function avatarUrl(telegramId) {
  return mediaUrl(`/avatar/${encodeURIComponent(telegramId)}`, { v: Math.floor(Date.now() / AVATAR_REFRESH_MS) });
}

const MEDIA_TOKEN_REFRESH_SLACK_MS = 60_000;
let mediaTokenPromise = null;

export function forceMediaToken() {
  state.mediaTokenExpiresAt = 0;
  return ensureMediaToken();
}

export async function ensureMediaToken() {
  if (!state.token) return;
  if (state.mediaToken && Date.now() < state.mediaTokenExpiresAt - MEDIA_TOKEN_REFRESH_SLACK_MS) return;
  if (mediaTokenPromise) return mediaTokenPromise;
  mediaTokenPromise = (async () => {
    try {
      const res = await apiPost("/media/token", {});
      state.mediaToken = res.token;
      state.mediaTokenExpiresAt = Date.now() + res.expires_in * 1000;
      document.dispatchEvent(new CustomEvent("media-token-ready"));
    } catch (_) {
    } finally {
      mediaTokenPromise = null;
    }
  })();
  return mediaTokenPromise;
}

const MEDIA_RETRY_DELAYS_MS = [2500, 20_000, 75_000];
document.addEventListener("error", ev => {
  const img = ev.target;
  if (!img || img.tagName !== "IMG") return;
  const attempt = Number(img.dataset.mtokRetried || 0);
  if (attempt >= MEDIA_RETRY_DELAYS_MS.length) return;
  const src = img.currentSrc || img.src || "";
  if (!src.startsWith(API_BASE) || !src.includes("mtok=")) return;
  img.dataset.mtokRetried = String(attempt + 1);
  setTimeout(async () => {
    if ((img.currentSrc || img.src) !== src) return;
    try { await forceMediaToken(); } catch (_) { }
    if (!img.isConnected || !state.mediaToken) return;
    const url = new URL(src);
    url.searchParams.set("mtok", state.mediaToken);
    img.src = url.toString();
  }, MEDIA_RETRY_DELAYS_MS[attempt]);
}, true);

const MEDIA_TOKEN_CHECK_INTERVAL_MS = 60_000;
setInterval(ensureMediaToken, MEDIA_TOKEN_CHECK_INTERVAL_MS);

export function openSheet(html, variant) {
  const tpl = $(variant === "wide" ? "#tpl-overlay-wide" : "#tpl-overlay").content.cloneNode(true);
  const overlay = tpl.querySelector(".overlay");
  overlay.querySelector(".sheet").innerHTML = html;
  document.body.appendChild(overlay);
  overlay.addEventListener("click", e => { if (e.target === overlay) dismissSheet(overlay); });
  return overlay;
}

const unsaved = overlay => [...overlay.querySelectorAll("textarea[data-keep]")].find(t => t.value.trim().length > 7 && t.value.trim() !== t.defaultValue.trim());

export async function dismissSheet(overlay) {
  if (!overlay || !overlay.isConnected) return;
  const text = unsaved(overlay);
  if (text) {
    text.focus({ preventScroll: true });
    if (!await askConfirm("Закрыть без сохранения? Набранный текст пропадёт.", { yes: "Закрыть", no: "Вернуться к тексту", danger: true, safe: true })) { text.focus(); return; }
    if (!overlay.isConnected) return;
  }
  overlay.remove();
  overlay.dispatchEvent(new CustomEvent("sheet-dismissed"));
}

export function askConfirm(text, { yes = "Да", no = "Отмена", danger = /удал|отозв|снять|сотр|навсегда|карантин|заверш/i.test(String(text)), safe = false } = {}) {
  if (yes === "Да") yes = verbOf(text, yes);
  const quick = safe ? null : askDrop(String(text), { yes, no, danger });
  if (quick) return quick;
  return new Promise(resolve => {
    const overlay = openSheet(`
      <div class="ask-text">${String(text).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c])}</div>
      <div class="sheet-actions">
        <button type="button" class="btn ghost" data-ask="no">${no}</button>
        <button type="button" class="btn ${danger ? "danger" : "primary"}" data-ask="yes">${yes}</button>
      </div>`);
    overlay.querySelector(".sheet").classList.add("ask-sheet");
    let done = false;
    const finish = ok => { if (done) return; done = true; overlay.remove(); resolve(ok); };
    overlay.querySelector('[data-ask="yes"]').addEventListener("click", () => finish(true));
    overlay.querySelector('[data-ask="no"]').addEventListener("click", () => finish(false));
    overlay.addEventListener("sheet-dismissed", () => finish(false));
    overlay.addEventListener("keydown", e => { if (e.key === "Enter") { e.preventDefault(); finish(!safe || document.activeElement?.dataset.ask === "yes"); } });
    overlay.querySelector(safe ? '[data-ask="no"]' : '[data-ask="yes"]').focus();
  });
}

// In-app replacement for window.prompt(): resolves to the trimmed text, or null when cancelled
// or left unchanged.
export function askText(title, value = "", { yes = "Сохранить", no = "Отмена", placeholder = "", maxLength = 200 } = {}) {
  const e = s => String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
  return new Promise(resolve => {
    const overlay = openSheet(`
      <div class="ask-text">${e(title)}</div>
      <input class="ask-input" type="text" maxlength="${maxLength}" value="${e(value)}" placeholder="${e(placeholder)}" autocomplete="off" spellcheck="false">
      <div class="sheet-actions">
        <button type="button" class="btn ghost" data-ask="no">${no}</button>
        <button type="button" class="btn primary" data-ask="yes">${yes}</button>
      </div>`);
    overlay.querySelector(".sheet").classList.add("ask-sheet", "ask-input-sheet");
    const input = overlay.querySelector(".ask-input");
    const ok = overlay.querySelector('[data-ask="yes"]');
    const sync = () => { const v = input.value.trim(); ok.disabled = !v || v === String(value).trim(); };
    let done = false;
    const finish = v => { if (done) return; done = true; overlay.remove(); resolve(v); };
    input.addEventListener("input", sync);
    ok.addEventListener("click", () => { if (!ok.disabled) finish(input.value.trim()); });
    overlay.querySelector('[data-ask="no"]').addEventListener("click", () => finish(null));
    overlay.addEventListener("sheet-dismissed", () => finish(null));
    input.addEventListener("keydown", ev => { if (ev.key === "Enter") { ev.preventDefault(); ok.click(); } });
    sync();
    input.focus();
    input.select();
  });
}

document.addEventListener("keydown", e => {
  if (e.key !== "Escape") return;
  const overlays = document.querySelectorAll(".overlay");
  if (overlays.length) dismissSheet(overlays[overlays.length - 1]);
});

const TOAST_ICON = {
  info: '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M10 9.4v5M10 6v.1"/></svg>',
  warn: '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M10 5.4v5.4M10 14.2v.1"/></svg>',
  error: '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M10 5.4v5.4M10 14.2v.1"/></svg>',
  success: '<svg viewBox="0 0 20 20" aria-hidden="true"><path pathLength="1" d="m5.8 10.4 2.9 2.9 5.6-6"/></svg>',
};

const TOAST_KIND = { ok: "success", err: "error", warning: "warn" };
const TOAST_SHOWN = 6;
const toastLeft = new Map();
let toastClock = 0;
let toastAt = 0;

function stackToasts() {
  const root = $("#toast-root");
  const live = [...toastLeft.keys()].filter(el => el.isConnected).reverse();
  let y = 0;
  live.forEach((el, i) => {
    el.toggleAttribute("data-front", i === 0);
    el.toggleAttribute("data-deep", i > 2);
    el.style.setProperty("--i", Math.min(i, 3));
    el.style.zIndex = 50 - i;
  });
  if (live[0]) {
    root.style.setProperty("--front-h", `${live[0].offsetHeight}px`);
    root.style.setProperty("--front-w", `${live[0].offsetWidth}px`);
  }
  live.forEach(el => {
    el.style.setProperty("--y", y);
    y += el.scrollHeight + 10;
  });
  root.style.setProperty("--fan", `${Math.max(0, y - 10 - (live[0]?.offsetHeight || 0))}px`);
  if (!live.length) root.classList.remove("open");
  if (live.length && !toastClock) { toastAt = Date.now(); toastClock = setInterval(tickToasts, 100); }
}

function tickToasts() {
  const step = Date.now() - toastAt;
  toastAt = Date.now();
  if (!toastLeft.size) { clearInterval(toastClock); toastClock = 0; return; }
  if ($("#toast-root").classList.contains("open")) return;
  const front = [...toastLeft.entries()].at(-1);
  for (const [el, t] of [...toastLeft]) {
    if (!el.isConnected) { toastLeft.delete(el); continue; }
    if (el !== front[0] && el.dataset.kind === "error") continue;
    t.left -= step;
    if (t.left <= 0) t.remove();
  }
}

$("#toast-root")?.addEventListener("pointerenter", e => { e.currentTarget.classList.add("open"); stackToasts(); });
$("#toast-root")?.addEventListener("pointerleave", e => e.currentTarget.classList.remove("open"));

function swipeToast(el, remove) {
  let x0 = null;
  let dx = 0;
  el.addEventListener("pointerdown", e => { if (e.button === 0 && !e.target.closest("button")) { x0 = e.clientX; dx = 0; } });
  el.addEventListener("pointermove", e => {
    if (x0 === null) return;
    dx = Math.max(0, e.clientX - x0);
    if (dx < 5) return;
    if (!el.hasPointerCapture(e.pointerId)) el.setPointerCapture(e.pointerId);
    el.classList.add("held");
    el.style.setProperty("--dx", `${dx}px`);
  });
  const drop = () => {
    if (x0 === null) return;
    x0 = null;
    el.classList.remove("held");
    if (dx > 90) { el.classList.add("flung"); remove(); } else el.style.setProperty("--dx", "0px");
  };
  el.addEventListener("pointerup", drop);
  el.addEventListener("pointercancel", drop);
  return () => dx >= 5;
}

export function toast(text, kind = "info", action = null) {
  kind = TOAST_KIND[kind] || kind;
  if (kind === "error") {
    toastLog.error(text);
    document.dispatchEvent(new CustomEvent("project:error-shown", { detail: { text: String(text) } }));
  }
  const root = $("#toast-root");
  if (!root) return;
  const duration = action ? 7000 : 4200;
  const same = action ? null : [...toastLeft].find(([el]) => el.isConnected && el.dataset.kind === kind && !el.querySelector(".toast-action") && el.querySelector(".toast-text").textContent === String(text));
  if (same) {
    const [el, t] = same;
    t.left = duration;
    t.times = (t.times || 1) + 1;
    const n = el.querySelector(".toast-n");
    n.hidden = false;
    n.textContent = `×${t.times}`;
    const ring = el.querySelector(".toast-ring");
    ring.replaceWith(ring.cloneNode(true));
    toastLeft.delete(el);
    toastLeft.set(el, t);
    stackToasts();
    if (!still()) n.animate([{ transform: "scale(1.5)" }, { transform: "none" }], { duration: 260, easing: "cubic-bezier(.3,1.5,.5,1)" });
    return;
  }
  const el = document.createElement("div");
  el.className = "toast";
  el.dataset.kind = kind;
  el.setAttribute("role", kind === "error" ? "alert" : "status");
  el.innerHTML = `<span class="toast-icon"><svg class="toast-ring" viewBox="0 0 30 30" aria-hidden="true"><circle cx="15" cy="15" r="13.4"/><circle class="fg" cx="15" cy="15" r="13.4" pathLength="100" style="animation-duration:${duration}ms"/></svg>${TOAST_ICON[kind] || TOAST_ICON.info}</span><span class="toast-text"></span><span class="toast-n" hidden></span>${action ? `<button type="button" class="toast-action"></button>` : ""}`;
  el.querySelector(".toast-text").textContent = text;
  root.appendChild(el);
  let gone = false;
  const remove = () => {
    if (gone) return;
    gone = true;
    toastLeft.delete(el);
    el.classList.add("toast-out");
    setTimeout(() => el.remove(), 240);
    stackToasts();
  };
  toastLeft.set(el, { left: duration, remove });
  if (toastLeft.size > TOAST_SHOWN) [...toastLeft.values()][0].remove();
  stackToasts();
  if (action) {
    const actionBtn = el.querySelector(".toast-action");
    actionBtn.textContent = action.label;
    actionBtn.addEventListener("click", e => {
      e.stopPropagation();
      action.onClick();
      remove();
    });
  }
  const dragged = swipeToast(el, remove);
  el.addEventListener("click", () => { if (!dragged()) remove(); });
}

export function keepOnReload(root) {
  return !!(state.softReload && root && root.children.length && !root.querySelector(":scope > .skeleton-wrap"));
}
export function tabSkeleton(root, html) {
  if (root && !keepOnReload(root)) root.innerHTML = html;
}

export function dialogSkeletonHtml(lines = 4, variant = "rows") {
  const shape = i => {
    if (variant === "cards") return i === 0 ? "line" : "card";
    return i === 0 ? "line" : i === 1 ? "line-sm" : "";
  };
  const rows = Array.from({ length: lines }, (_, i) =>
    `<div class="skeleton-row ${shape(i)}" style="animation-delay:${i * 70}ms;"></div>`).join("");
  return `<div class="skeleton-wrap">${rows}</div>`;
}
