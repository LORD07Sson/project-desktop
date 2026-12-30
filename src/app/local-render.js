
import { invoke, listen } from "./tauri.js";
import { getLocalVideo, pickLocalVideo } from "./local-video.js";
import { apiPost, toast, openSheet, dismissSheet } from "./api.js";
import { state } from "./state.js";
import { liveStart } from "./live-share.js";
import { esc } from "./utils.js";
import { reportDownload, reportSample } from "./telemetry.js";

let running = null;

let preparing = null;
let lastStatus = null;

export function prepareLocalRender(onProgress, force = false) {
  if (preparing && !force) return preparing;
  const run = async () => {
    let unlisten = null;
    if (typeof onProgress === "function") {
      try { unlisten = await listen("ffmpeg-fetch-progress", ev => onProgress(ev.payload || {})); } catch (_) { }
    }
    try {
      lastStatus = await invoke("local_render_prepare");
    } catch (e) {
      lastStatus = { ffmpeg_ok: false, ffprobe_ok: false, source: "none", gpu: "", nvenc_h264: false, nvenc_h265: false, soft_h264: false, soft_h265: false, error: String((e && e.message) || e) };
    } finally {
      if (unlisten) unlisten();
    }
    return lastStatus;
  };
  preparing = run().finally(() => { if (!lastStatus || !lastStatus.ffmpeg_ok) preparing = null; });
  return preparing;
}

export async function localRenderSupport(onProgress) {
  const st = await prepareLocalRender(onProgress);
  const nvenc = !!(st.nvenc_h264 || st.nvenc_h265);
  const soft = !!(st.soft_h264 || st.soft_h265);
  return { ok: !!st.ffmpeg_ok && (nvenc || soft), nvenc, soft, status: st };
}

const SOURCE_LABEL = { bundled: "встроенный", downloaded: "скачан приложением", path: "из системы (PATH)", none: "не найден" };
const APP_VERSION = typeof __APP_VERSION__ === "string" ? __APP_VERSION__ : "dev";
const STALL_AFTER_MS = 60_000;

export function describeTools(st) {
  if (!st) return "Проверяю ffmpeg и видеокарту…";
  const parts = [];
  parts.push(st.ffmpeg_ok ? `ffmpeg: ${SOURCE_LABEL[st.source] || st.source}${st.downloaded_now ? " (только что скачан)" : ""} ✓` : `ffmpeg: ${String(st.error || "не найден").slice(0, 220)}`);
  const gpu = st.gpu ? st.gpu : "видеокарта не определена";
  const encoder = (label, available, error, fallback) => available
    ? `${label}: готов ✓`
    : `${label}: ${String(error || "проверка не пройдена").slice(0, 120)}${fallback ? " (будет процессор)" : ""}`;
  parts.push(`Видеокарта: ${gpu} · ${encoder("NVENC H.264", st.nvenc_h264, st.nvenc_h264_error, st.soft_h264)} · ${encoder("NVENC H.265", st.nvenc_h265, st.nvenc_h265_error, st.soft_h265)}`);
  return parts.join(" · ");
}

let liveCard = null;

export function attachLocalRenderCard(publicId, overlay) {
  if (!liveCard || running !== publicId || liveCard.isConnected) return;
  const slot = overlay.querySelector("#rd-prod-asm") || overlay.querySelector(".rd-main");
  if (slot) slot.prepend(liveCard);
}

function card(overlay) {
  const slot = overlay.querySelector("#rd-prod-asm") || overlay.querySelector(".rd-main");
  let el = overlay.querySelector("#rd-local-card");
  if (!el) {
    el = document.createElement("div");
    el.id = "rd-local-card";
    el.className = "rd-asm";
    el.innerHTML = `<div class="lr-head"></div>
      <details class="lr-console" open>
        <summary><span>Журнал рендера</span> <em class="lr-count">0 строк</em>
          <label class="lr-verbose" title="Весь вывод ffmpeg: версия, потоки, параметры кодека"><input type="checkbox" data-lr-verbose> подробно</label>
          <button type="button" class="pf-link" data-lr-copylog>копировать</button></summary>
        <div class="lr-log" role="log" aria-live="polite"></div>
      </details>`;
    el.querySelector("[data-lr-copylog]").addEventListener("click", e => { e.preventDefault(); copyJournal(); });
    el.querySelector("[data-lr-verbose]").addEventListener("change", e => el.classList.toggle("lr-show-out", e.target.checked));
    slot.appendChild(el);
  }
  liveCard = el;
  return el;
}

const JOURNAL_MAX = 800;
let journal = [];
let journalEl = null;
const KIND_MARK = { step: "▶", ok: "✓", warn: "!", err: "✗", cmd: "$", stat: "⏱", out: "·" };

function journalReset(el) {
  journal = [];
  journalEl = el ? el.querySelector(".lr-log") : null;
  if (journalEl) journalEl.textContent = "";
}

function journalAdd(kind, text) {
  const at = new Date();
  journal.push({ at, kind, text });
  if (journal.length > JOURNAL_MAX) journal.splice(0, journal.length - JOURNAL_MAX);
  if (!journalEl || !journalEl.isConnected) return;
  const atBottom = journalEl.scrollHeight - journalEl.scrollTop - journalEl.clientHeight < 24;
  const last = journalEl.lastElementChild;
  let row = kind === "stat" && last && last.classList.contains("k-stat") ? last : null;
  if (!row) {
    row = document.createElement("div");
    row.className = `lr-line k-${kind}`;
    journalEl.appendChild(row);
    while (journalEl.childElementCount > JOURNAL_MAX) journalEl.firstElementChild.remove();
  }
  row.textContent = `${at.toLocaleTimeString("ru-RU")}  ${KIND_MARK[kind] || "·"} ${text}`;
  if (kind === "err") journalEl.closest(".lr-console")?.setAttribute("open", "");
  const count = journalEl.closest(".lr-console")?.querySelector(".lr-count");
  if (count) count.textContent = `${journal.length} строк`;
  if (atBottom) journalEl.scrollTop = journalEl.scrollHeight;
}

function journalText(limit = JOURNAL_MAX) {
  return journal.slice(-limit).map(l => `${l.at.toLocaleTimeString("ru-RU")} ${KIND_MARK[l.kind] || "·"} ${redactDiagnosticText(l.text)}`).join("\n");
}

async function copyJournal() {
  try {
    await navigator.clipboard.writeText(journalText() || "Журнал пуст.");
    toast("Журнал рендера скопирован.", "success");
  } catch (e) {
    toast(`Не удалось скопировать журнал: ${String((e && e.message) || e)}`, "error");
  }
}

function paint(el, { title, label, fraction, cancel, warning, diagnostic }) {
  const pct = Math.round((fraction || 0) * 100);
  el = el.querySelector(".lr-head") || el;
  el.innerHTML = `<b>${esc(title)}</b>
    <span class="rd-asm-step">${esc(label || "")}</span>
    <div class="rd-asm-bar"><i style="width:${pct}%"></i><em>${pct}%</em></div>
    ${warning ? `<div class="rd-asm-stall"><b>Прогресс не меняется ${Math.floor(warning.idleMs / 60000)} мин.</b><span>${esc(warning.text)}</span>
      <div class="rd-asm-support"><button type="button" class="btn" data-lr-copy>Скопировать диагностику</button><button type="button" class="btn" data-lr-logs>Открыть логи</button></div></div>` : ""}
    ${cancel ? `<button type="button" class="btn rd-asm-cancel" data-lr-cancel>⏹ Отменить</button>` : ""}`;
  el.querySelector("[data-lr-cancel]")?.addEventListener("click", async e => {
    e.currentTarget.disabled = true;
    try { await invoke("local_render_cancel"); } catch (_) { }
  });
  el.querySelector("[data-lr-copy]")?.addEventListener("click", () => copySupportReport(diagnostic));
  el.querySelector("[data-lr-logs]")?.addEventListener("click", openAppLogs);
}

function redactDiagnosticText(value) {
  return String(value || "")
    .replace(/[A-Za-z]:\\[^\r\n"<>|]*/g, "[локальный путь]")
    .replace(/(?:\/Users\/|\/home\/|\/tmp\/)[^\s"']+/g, "[локальный путь]")
    .slice(0, 2400);
}

function makeRenderDiagnostic(monitor, startedAt, error = "", phase = "") {
  const idleMs = monitor ? Date.now() - monitor.lastAdvanceAt : 0;
  return [
    `Project Desktop ${APP_VERSION}`,
    `Система: ${navigator.userAgent}`,
    `Этап: ${phase || monitor?.stage || "подготовка"}${monitor?.label ? ` — ${redactDiagnosticText(monitor.label)}` : ""}`,
    `Прогресс: ${Math.round((monitor?.fraction || 0) * 100)}%`,
    `Без продвижения: ${Math.floor(idleMs / 1000)} с`,
    `Длительность операции: ${Math.floor((Date.now() - startedAt) / 1000)} с`,
    error ? `Ошибка: ${redactDiagnosticText(error)}` : "Ошибка: нет; прогресс не обновлялся",
    `Время: ${new Date().toISOString()}`,
    journal.length ? `\nЖурнал рендера (последние строки):\n${journalText(80)}` : "",
  ].join("\n");
}

async function copySupportReport(report) {
  try {
    await navigator.clipboard.writeText(report || "Диагностика FFmpeg недоступна.");
    toast("Диагностика скопирована. Отправьте её разработчику.", "success");
  } catch (e) {
    toast(`Не удалось скопировать диагностику: ${String((e && e.message) || e)}`, "error");
  }
}

async function openAppLogs() {
  try { await invoke("open_log_folder"); }
  catch (e) { toast(`Не удалось открыть логи: ${String((e && e.message) || e)}`, "error"); }
}

function showRenderFailure(error, monitor, startedAt, phase) {
  const detail = redactDiagnosticText(error);
  const report = makeRenderDiagnostic(monitor, startedAt, error, phase);
  const sheet = openSheet(`<h2>Операция не завершилась</h2>
    <p class="lr-error-summary">Этап: ${esc(phase || monitor?.label || monitor?.stage || "подготовка")} · последний прогресс FFmpeg ${Math.round((monitor?.fraction || 0) * 100)}%</p>
    <pre class="lr-error-detail">${esc(detail || "FFmpeg завершился без текста ошибки.")}</pre>
    ${journal.length ? `<details class="lr-console" open><summary><span>Журнал рендера (последние строки)</span></summary><pre class="lr-error-detail lr-error-log">${esc(journalText(60))}</pre></details>` : ""}
    <p class="lr-error-summary">Скопируйте диагностику и отправьте её разработчику. Подробная причина также записана в лог приложения.</p>
    <div class="sheet-actions"><button type="button" class="btn" data-lr-logs>Открыть логи</button><button type="button" class="btn primary" data-lr-copy>Скопировать диагностику</button><button type="button" class="btn" data-lr-close>Закрыть</button></div>`);
  const tail = sheet.querySelector(".lr-error-log");
  if (tail) tail.scrollTop = tail.scrollHeight;
  sheet.querySelector("[data-lr-copy]")?.addEventListener("click", () => copySupportReport(report));
  sheet.querySelector("[data-lr-logs]")?.addEventListener("click", openAppLogs);
  sheet.querySelector("[data-lr-close]")?.addEventListener("click", () => dismissSheet(sheet));
}

function askSaveCopy(done) {
  return new Promise(resolve => {
    const overlay = openSheet(`<h2>Сохранить копию себе?</h2>
      <p class="dev-hint">${esc(done.out_name)} · ${(done.size / 1048576).toFixed(0)} МБ. На сервер видео уйдёт в любом случае, а на компьютере временный файл после отправки удаляется.</p>
      <div class="sheet-actions"><button type="button" class="btn primary" data-yes>Да, выбрать папку</button><button type="button" class="btn" data-no>Нет</button></div>`);
    const finish = yes => { resolve(yes); dismissSheet(overlay); };
    overlay.addEventListener("sheet-dismissed", () => resolve(false));
    overlay.querySelector("[data-yes]").addEventListener("click", () => finish(true));
    overlay.querySelector("[data-no]").addEventListener("click", () => finish(false));
  });
}

async function saveCopy(done) {
  try {
    const dir = await invoke("pick_output_dir");
    if (!dir) return;
    const saved = await invoke("local_render_save_copy", { path: done.path, dir, name: done.out_name });
    toast("Копия сохранена.", "success");
    try { await invoke("reveal_in_folder", { path: saved }); } catch (_) { }
  } catch (e) {
    toast(`Копию сохранить не удалось: ${String((e && e.message) || e)}`, "error");
  }
}

async function prepareLocalVideo(publicId, el) {
  let cancelled = false;
  const waitText = v => `Жду, пока видео докачается на компьютер: ${Math.round((v.progress || 0) * 100)}%${v.speed > 0 ? ` · ${(v.speed / 1048576).toFixed(1)} МБ/с` : ""}`;
  let v = getLocalVideo(publicId);
  while (v && v.state === "downloading" && !cancelled) {
    paint(el, { title: "💻 Скачиваю видео себе", label: waitText(v), fraction: v.progress || 0, cancel: true });
    el.querySelector("[data-lr-cancel]")?.addEventListener("click", () => { cancelled = true; });
    await new Promise(r => setTimeout(r, 1500));
    v = getLocalVideo(publicId);
  }
  if (cancelled) throw new Error("Операция отменена.");
  if (!v || v.state !== "ready" || !v.path) throw new Error("Видео на компьютере не найдено. Укажите файл кнопкой «Файл на компьютере» в Nyaa.");
  paint(el, { title: "🖥 Сборка у себя", label: "Читаю параметры видео…", fraction: 0, cancel: false });
  let path = v.path;
  let info;
  try {
    info = await invoke("local_render_probe", { path });
  } catch (e) {
    if (!/не выбирали|доступ/i.test(String((e && e.message) || e))) throw e;
    toast("Укажите файл видео ещё раз: после перезапуска приложение не помнит разрешение на чтение.", "info");
    path = await pickLocalVideo(publicId);
    if (!path) throw new Error("Операция отменена.");
    info = await invoke("local_render_probe", { path });
  }
  return { path, info };
}

export async function runLocalRender(publicId, selection, overlay, onUploaded) {
  if (running) { toast("Сборка у себя уже идёт. Дождитесь или отмените её.", "error"); return false; }
  running = publicId;
  const startedAt = Date.now();
  const el = card(overlay);
  journalReset(el);
  journalAdd("step", `Сборка ${publicId} у себя: готовлю план`);
  paint(el, { title: "🖥 Сборка у себя", label: "Готовлю план сборки…", fraction: 0, cancel: false });
  let monitor = null;
  let unlisten = () => {};
  let unlistenLog = () => {};
  let unlistenDl = () => {};
  try {
    unlistenLog = await listen("localrender-log", ev => { const p = ev.payload || {}; journalAdd(p.kind || "out", String(p.text || "")); });
    unlistenDl = await listen("localrender-dl", ev => { const p = ev.payload || {}; reportDownload({ bytes: p.bytes, ms: p.ms, ok: true }); });
  } catch (_) { }
  let stallTimer = null;
  let warnedMinute = 0;
  let phase = "подготовка";
  const paintMonitor = () => {
    if (!monitor?.active) return;
    const idleMs = Date.now() - monitor.lastAdvanceAt;
    const minute = Math.floor(idleMs / STALL_AFTER_MS);
    const warning = minute >= 1 ? {
      idleMs,
      text: monitor.stage === "render"
        ? `FFmpeg не сообщил новый прогресс на этапе «${monitor.label || "рендер"}». Он может обрабатывать тяжёлый кадр. Проверьте нагрузку CPU/GPU; рендер продолжает работать.`
        : `На этапе «${monitor.label || monitor.stage}» нет нового прогресса. Проверьте интернет и активность приложения; операция продолжает работать.`,
    } : null;
    paint(el, {
      title: monitor.stage === "download" ? "🖥 Скачиваю файлы" : "🖥 Рендер у себя",
      label: monitor.label,
      fraction: monitor.fraction,
      cancel: true,
      warning,
      diagnostic: warning ? makeRenderDiagnostic(monitor, startedAt) : null,
    });
  };
  let sharedAt = 0;
  const shareProgress = (p = {}, force = false) => {
    if (!force && Date.now() - sharedAt < 4000) return;
    sharedAt = Date.now();
    apiPost(`/report/${publicId}/local-render/progress`, {
      stage: p.stage || monitor?.stage || "render", label: p.label || monitor?.label || "",
      fraction: monitor?.fraction || 0, speed: p.speed ?? null, eta: p.eta ?? null,
    }).catch(() => { });
  };
  try {
    unlisten = await listen("localrender-progress", ev => {
    const p = ev.payload || {};
      if (!monitor?.active) return;
      const stage = p.stage || "render";
      const label = p.label || monitor.label;
      const fraction = Number(p.fraction) || 0;
      const stepChanged = stage !== monitor.stage || label !== monitor.label;
      const advanced = fraction > monitor.fraction + 0.00001;
      if (stepChanged || advanced) {
        monitor.lastAdvanceAt = Date.now();
        warnedMinute = 0;
      }
      monitor.stage = stage;
      monitor.label = label;
      monitor.fraction = fraction;
      paintMonitor();
      shareProgress(p, stepChanged || fraction >= 1);
    });
  } catch (_) { }
  let plan = null;
  try {
    let localPath = null;
    const uploadRaw = !!selection.upload_raw;
    selection = Object.assign({}, selection);
    delete selection.upload_raw;
    if (selection.video === "local") {
      phase = "чтение локального видео";
      const lv = await prepareLocalVideo(publicId, el);
      localPath = lv.path;
      selection = Object.assign({}, selection, { video: 0, local_video: lv.info });
    }
    paint(el, { title: "🖥 Сборка у себя", label: "Готовлю план сборки… Если видео серии ещё нет на сервере, он сначала достаёт его из Telegram, это может занять несколько минут.", fraction: 0, cancel: false });
    phase = "запрос плана сборки";
    if (selection.post_fix && localPath) {
      phase = "сверка звука поста с оригиналом";
      paint(el, { title: "Сверяю звук", label: "Слушаю ваш файл и сравниваю его с постом", fraction: 0, cancel: false });
      const listenPlan = await apiPost(`/post-rates/${selection.post_fix}/listen`, { local_video: selection.local_video });
      const heard = await invoke("local_render_run", { plan: listenPlan, initData: state.token || "", localVideo: localPath });
      await invoke("local_render_upload", { publicId, path: heard.path, initData: state.token || "" });
      journalAdd("ok", "Звук поста совпал с вашим файлом, реплики на своих местах");
      phase = "запрос плана сборки";
      paint(el, { title: "Сборка у себя", label: "Готовлю план сборки…", fraction: 0, cancel: false });
    } else if (selection.post_fix) {
      phase = "сверка звука поста с равкой из отчёта";
      paint(el, { title: "Сверяю звук", label: "Бот достаёт равку из отчёта и сравнивает её звук с постом, это займёт пару минут", fraction: 0, cancel: false });
    }
    plan = await apiPost(`/report/${publicId}/local-render/plan`, selection);
    if (selection.post_fix && !localPath) journalAdd("ok", "Звук поста совпал с равкой, реплики на своих местах");
    journalAdd("ok", `План получен с сервера: файлов ${(plan.downloads || []).length}, шагов ffmpeg ${(plan.steps || []).length}`);
    paint(el, { title: "🖥 Сборка у себя", label: "Скачиваю файлы…", fraction: 0, cancel: true });
    phase = "скачивание файлов и рендер";
    monitor = { active: true, stage: "download", label: "Скачиваю файлы…", fraction: 0, lastAdvanceAt: Date.now() };
    shareProgress({}, true);
    stallTimer = setInterval(() => {
      if (!monitor?.active) return;
      const minute = Math.floor((Date.now() - monitor.lastAdvanceAt) / STALL_AFTER_MS);
      if (minute > warnedMinute) {
        warnedMinute = minute;
        paintMonitor();
      }
    }, 5000);
    const done = await invoke("local_render_run", { plan, initData: state.token || "", localVideo: localPath });
    if (monitor) monitor.active = false;
    if (stallTimer) clearInterval(stallTimer);
    phase = "загрузка финала на сервер";
    shareProgress({ stage: "render", label: "Рендер готов, готовлю отправку на сервер" }, true);
    if (await askSaveCopy(done)) await saveCopy(done);
    shareProgress({ stage: "render", label: `Отправляю готовое видео на сервер: ${(done.size / 1048576).toFixed(0)} МБ` }, true);
    paint(el, { title: "⬆ Отправляю готовое видео на сервер", label: `${done.out_name} · ${(done.size / 1048576).toFixed(0)} МБ · ${done.encoder}`, fraction: 1, cancel: false });
    journalAdd("step", `Отправляю на сервер: ${done.out_name}, ${(done.size / 1048576).toFixed(0)} МБ (${done.encoder})`);
    if (done.render_seconds) reportSample({ kind: "render", bytes: (done.media_seconds || 0) * 1000, ms: done.render_seconds * 1000, note: done.encoder });
    const upStart = Date.now();
    await invoke("local_render_upload", { publicId, path: done.path, initData: state.token || "" });
    reportSample({ kind: "up", bytes: done.size || 0, ms: Date.now() - upStart });
    journalAdd("ok", "Сервер принял видео, дальше бот: обложка, Telegram, отчёт");
    if (uploadRaw && localPath) {
      phase = "загрузка равки в отчёт";
      paint(el, { title: "⬆ Загружаю равку в отчёт", label: `${localPath.split("\\").pop().split("/").pop()} (это может занять время)`, fraction: 1, cancel: false });
      const live = liveStart(publicId, "upload", `равка ${localPath.split(/[\\/]/).pop()}`);
      try {
        await invoke("upload_report_file", { reportId: publicId, filePath: localPath, initData: state.token || "" });
        live.end();
        document.dispatchEvent(new CustomEvent("report-file-uploaded", { detail: { publicId } }));
      } catch (e) { live.end(); toast(`Финал отправлен, а равку в отчёт загрузить не удалось: ${String((e && e.message) || e)}`, "error"); }
    }
    const mins = Math.max(1, Math.round(done.seconds / 60));
    const pubRequested = selection.publish && (selection.publish.kodik || selection.publish.a365);
    toast(
      selection.post_fix ? "Серия собрана заново. Посмотрите видео в «Проверке», и бот поставит его в пост." : pubRequested
        ? `Рендер у вас готов (${done.encoder}, ~${mins} мин). Бот прикрепит видео к отчёту и отправит заявку на заливку админам.`
        : `Рендер у вас готов (${done.encoder}, ~${mins} мин). Бот отправляет видео в Telegram и прикрепляет к отчёту.`,
      "success",
    );
    el.remove();
    if (typeof onUploaded === "function") onUploaded();
    return true;
  } catch (e) {
    const text = String((e && e.message) || e);
    if (monitor?.active) apiPost(`/report/${publicId}/local-render/progress`, { stage: /отменен/i.test(text) ? "cancelled" : "error" }).catch(() => { });
    if (monitor) monitor.active = false;
    journalAdd(/отменен/i.test(text) ? "warn" : "err", `${phase}: ${text}`);
    el.remove();
    if (/отменен/i.test(text)) toast("Сборка у себя отменена.", "info");
    else {
      showRenderFailure(text, monitor, startedAt, phase);
      const kind = phase === "загрузка финала на сервер" ? "up" : phase === "скачивание файлов и рендер" ? "render" : "";
      if (kind) reportSample({ kind, bytes: 0, ms: 0, ok: false, error: text });
    }
    return false;
  } finally {
    if (stallTimer) clearInterval(stallTimer);
    unlisten();
    unlistenLog();
    unlistenDl();
    running = null;
    liveCard = null;
    try { await invoke("local_render_cleanup", { publicId }); } catch (_) { }
  }
}
