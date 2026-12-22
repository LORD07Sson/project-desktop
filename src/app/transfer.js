import { invoke, listen, revealInFolder } from "./tauri.js";
import { state } from "./state.js";
import { dlButton } from "./dl-button.js";
import { reportDownload } from "./telemetry.js";
import { activity } from "./live-island.js";

let seq = 0;

function fmtBytes(bytes) {
  const n = Math.max(0, Number(bytes) || 0);
  if (n >= 1073741824) return `${(n / 1073741824).toFixed(2)} ГБ`;
  if (n >= 1048576) return `${(n / 1048576).toFixed(1)} МБ`;
  if (n >= 1024) return `${Math.max(1, Math.round(n / 1024))} КБ`;
  return `${Math.round(n)} Б`;
}

function fmtSpeed(bps) {
  if (!Number.isFinite(bps) || bps <= 0) return "";
  if (bps >= 1048576) return `${(bps / 1048576).toFixed(1)} МБ/с`;
  if (bps >= 1024) return `${Math.round(bps / 1024)} КБ/с`;
  return `${Math.round(bps)} Б/с`;
}

function fmtEta(remBytes, bps) {
  if (!Number.isFinite(bps) || bps <= 0 || !Number.isFinite(remBytes) || remBytes <= 0) return "";
  const s = Math.max(1, Math.ceil(remBytes / bps));
  if (s < 60) return `${s} с`;
  const m = Math.floor(s / 60);
  if (m < 60) return s % 60 ? `${m} мин ${s % 60} с` : `${m} мин`;
  return m % 60 ? `${Math.floor(m / 60)} ч ${m % 60} мин` : `${Math.floor(m / 60)} ч`;
}

export function startTransfer({ name, size = 0, kind = "upload", dest = "", onPauseToggle = null, onCancel = null } = {}) {
  const id = `file:${++seq}`;
  let paused = false;
  let finished = false;
  let total = size || 0;
  let done = 0;
  const tell = d => activity({ id, ...d });
  const sizeText = () => (total > 0 ? `${fmtBytes(done)} из ${fmtBytes(total)}` : done > 0 ? fmtBytes(done) : "");
  const dismiss = () => {
    if (finished) return;
    finished = true;
    tell({ state: "gone" });
  };
  const toggle = () => {
    if (finished) return;
    paused = !paused;
    tell({ state: paused ? "pause" : "run", note: sizeText() });
    onPauseToggle(paused);
  };
  tell({
    kind: kind === "download" ? "down" : "up", title: name || "Файл", state: "run", note: total > 0 ? fmtBytes(total) : "",
    pause: onPauseToggle ? toggle : null, stopText: "Отменить",
    stop: onCancel ? () => { if (!finished) onCancel(); dismiss(); } : null,
  });

  return {
    dismiss,
    setProgress({ done: now = 0, total: all = total, bps = 0, finishing = false, note = "" } = {}) {
      if (finished) return;
      done = Math.max(0, now);
      if (all > 0) total = all;
      const pct = total > 0 ? Math.min(100, done / total * 100) : undefined;
      if (paused && !finishing) { tell({ pct, note: sizeText() }); return; }
      tell({ state: "run", pct, note: finishing ? "Завершаю" : note || [sizeText(), fmtSpeed(bps), fmtEta(total - done, bps)].filter(Boolean).join(" · ") });
    },
    setDone({ dest: into = dest, total: all, onOpen = null } = {}) {
      if (finished) return;
      finished = true;
      const bytes = all || total || done;
      tell({ state: "done", note: [bytes > 0 ? fmtBytes(bytes) : "", into ? `в «${into}»` : ""].filter(Boolean).join(" "), open: onOpen, openText: "Показать в папке" });
    },
    setError(message) {
      if (finished) return;
      finished = true;
      tell({ state: "error", note: String(message || "Ошибка передачи") });
    },
  };
}

function folderLabel(savePath) {
  const parts = String(savePath || "").replace(/\\/g, "/").split("/").filter(Boolean);
  if (parts.length >= 3) return `${parts[parts.length - 3]} / ${parts[parts.length - 2]}`;
  return parts.length === 2 ? parts[0] : "Папка";
}

export async function downloadFile({ command, args, savePath, name, button = null }) {
  const btnAnim = dlButton(button);
  const job = `dl-${Date.now()}-${++seq}`;
  const dest = folderLabel(savePath);
  const transfer = startTransfer({ name, kind: "download", dest });
  const started = Date.now();
  let firstByte = 0, lastByte = 0, bytes = 0, total = 0;
  const win = [];

  const unlisten = await listen("download-progress", ev => {
    const p = ev.payload || {};
    if (p.job !== job) return;
    if (!firstByte) firstByte = Date.now();
    lastByte = Date.now();
    bytes = p.done || 0;
    if (p.total > 0) total = p.total;
    win.push([lastByte, bytes]);
    while (win.length > 2 && lastByte - win[0][0] > 3000) win.shift();
    const [t0, b0] = win[0];
    const bps = lastByte - t0 >= 400 ? (bytes - b0) / ((lastByte - t0) / 1000) : 0;
    if (total > 0) btnAnim.progress(bytes / total);
    transfer.setProgress({ done: bytes, total, bps, finishing: total > 0 && bytes >= total });
  });

  try {
    await invoke(command, { ...args, initData: state.token || "", savePath, job });
    btnAnim.done(true);
    if (firstByte) reportDownload({ bytes, ms: lastByte - firstByte, ok: true });
    transfer.setDone({ total: total || bytes, onOpen: () => revealInFolder(savePath) });
    revealInFolder(savePath).catch(() => {});
    return true;
  } catch (e) {
    btnAnim.done(false);
    reportDownload({ bytes, ms: (lastByte || Date.now()) - (firstByte || started), ok: false, error: e });
    transfer.setError(`Не удалось скачать: ${e}`);
    return false;
  } finally {
    unlisten();
  }
}
