import { invoke, listen, revealInFolder } from "./tauri.js";
import { state } from "./state.js";
import { esc } from "./utils.js";
import { dlButton } from "./dl-button.js";
import { reportDownload } from "./telemetry.js";
import { updateIslandTransfer } from "./live-island.js";

let seq = 0;
const stack = [];

const ICON_TONES = {
  fig: "purple", psd: "purple", ai: "purple", sketch: "purple", aep: "purple", prproj: "purple",
  pdf: "red", ppt: "red", pptx: "red",
  mp4: "blue", mkv: "blue", mov: "blue", avi: "blue", webm: "blue", ts: "blue", m4v: "blue",
  zip: "amber", rar: "amber", "7z": "amber", tar: "amber", gz: "amber", torrent: "amber",
  csv: "green", xls: "green", xlsx: "green", ass: "green", srt: "green", ssa: "green", vtt: "green", txt: "green", doc: "green", docx: "green", json: "green",
  png: "teal", jpg: "teal", jpeg: "teal", webp: "teal", gif: "teal", svg: "teal", wav: "teal", mp3: "teal", flac: "teal", ogg: "teal", opus: "teal", m4a: "teal", aac: "teal",
};

const PAUSE_SVG = `<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><rect x="3.5" y="3" width="3" height="10" rx="1.2" fill="currentColor"/><rect x="9.5" y="3" width="3" height="10" rx="1.2" fill="currentColor"/></svg>`;
const PLAY_SVG = `<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M5 3.4a.8.8 0 0 1 1.22-.68l6.8 4.6a.8.8 0 0 1 0 1.36l-6.8 4.6A.8.8 0 0 1 5 12.6V3.4z" fill="currentColor"/></svg>`;
const CLOSE_SVG = `<svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><path d="M4.2 4.2l7.6 7.6M11.8 4.2l-7.6 7.6" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/></svg>`;
const CHECK_SVG = `<svg viewBox="0 0 16 16" width="11" height="11" aria-hidden="true"><path d="M3.5 8.4l3 3 6-6.3" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

function getRoot() {
  let el = document.getElementById("dl-root");
  if (!el) {
    el = document.createElement("div");
    el.id = "dl-root";
    el.className = "dl-stack";
    document.body.appendChild(el);
  }
  return el;
}

function syncStack() {
  const el = document.getElementById("dl-root");
  if (!el) return;
  stack.forEach((entry, idx) => {
    const slot = idx < 3 ? String(idx) : "hidden";
    entry.el.dataset.stack = slot;
  });
  el.dataset.count = String(stack.length);
  if (!stack.length && !el.querySelector(".dl-card")) {
    el.remove();
  }
}

function syncIsland(keepDone = false) {
  const active = stack.filter(e => !e.done && !e.err);
  if (active.length) {
    const top = active[0];
    updateIslandTransfer({
      pct: top.pct,
      paused: top.paused,
      kind: top.kind,
      count: active.length,
      done: false,
    });
  } else if (!keepDone) {
    updateIslandTransfer(null);
  }
}

export function fmtBytes(bytes) {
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
  if (s < 60) return `${s}с`;
  const m = Math.floor(s / 60);
  const rs = s % 60;
  if (m < 60) return rs ? `${m}м ${rs}с` : `${m}м`;
  const h = Math.floor(m / 60);
  const rm = m % 60;
  return rm ? `${h}ч ${rm}м` : `${h}ч`;
}

function fileBadge(name) {
  const clean = String(name || "").trim();
  const dot = clean.lastIndexOf(".");
  const raw = dot > 0 && dot < clean.length - 1 ? clean.slice(dot + 1).toLowerCase().replace(/[^a-z0-9]/g, "") : "";
  const label = (raw || "file").slice(0, 4).toUpperCase();
  const tone = ICON_TONES[raw] || "slate";
  return { label, tone };
}

function iconMarkup(badge, withCheck) {
  return `<div class="dl-ic dl-ic--${badge.tone}">
    <svg class="dl-ic-doc" viewBox="0 0 40 46" aria-hidden="true">
      <path class="dl-ic-body" d="M7 1h19l13 13v25a6 6 0 0 1-6 6H7a6 6 0 0 1-6-6V7a6 6 0 0 1 6-6z"/>
      <path class="dl-ic-fold" d="M26 1v8a5 5 0 0 0 5 5h8L26 1z"/>
    </svg>
    <span class="dl-ic-ext">${esc(badge.label)}</span>
    ${withCheck ? `<span class="dl-badge">${CHECK_SVG}</span>` : ""}
  </div>`;
}

function destMarkup(dest, clickable) {
  const safe = esc(dest || "Готово");
  if (clickable) {
    return `<span class="dl-in">В</span> <button type="button" class="dl-dest dl-dest-btn" title="Показать в папке">${safe}</button>`;
  }
  return `<span class="dl-in">В</span> <span class="dl-dest">${safe}</span>`;
}

export function createTransferCard({
  name,
  size = 0,
  kind = "upload",
  dest = "",
  pausable = false,
  onPauseToggle = null,
  onCancel = null,
  onOpen = null,
} = {}) {
  const title = name || "Файл";
  const badge = fileBadge(title);
  const verb = kind === "download" ? "Скачиваю" : "Загружаю";
  const root = getRoot();

  const card = document.createElement("div");
  card.className = "dl-card is-entering";
  card.dataset.kind = kind;
  card.innerHTML = `
    <div class="dl-layer dl-active">
      <div class="dl-top">
        ${iconMarkup(badge, false)}
        <div class="dl-info">
          <div class="dl-name" title="${esc(title)}">${esc(title)}</div>
          <div class="dl-sub">${verb}…</div>
        </div>
        <div class="dl-btns">
          ${pausable ? `<button type="button" class="dl-btn dl-pause" title="Пауза" aria-label="Пауза" aria-pressed="false">${PAUSE_SVG}</button>` : ""}
          <button type="button" class="dl-btn dl-close" title="Отменить" aria-label="Отменить">${CLOSE_SVG}</button>
        </div>
      </div>
      <div class="dl-track"><i class="dl-fill"></i></div>
      <div class="dl-foot">
        <span class="dl-pct">0%</span>
        <span class="dl-bytes">${size > 0 ? fmtBytes(size) : ""}</span>
      </div>
    </div>
    <div class="dl-layer dl-done" aria-hidden="true">
      <div class="dl-top">
        ${iconMarkup(badge, true)}
        <div class="dl-info">
          <div class="dl-name" title="${esc(title)}">${esc(title)}</div>
          <div class="dl-sub dl-done-sub">${destMarkup(dest, Boolean(onOpen))}</div>
        </div>
      </div>
      <div class="dl-track"><i class="dl-fill dl-fill-done" style="width:100%"></i></div>
      <div class="dl-foot">
        <span class="dl-pct dl-pct-done">100%</span>
        <span class="dl-bytes dl-done-stat">${size > 0 ? `${fmtBytes(size)}, только что` : "только что"}</span>
      </div>
    </div>
    <div class="dl-sweep" aria-hidden="true"></div>`;

  const entry = { el: card, pct: 0, paused: false, kind, done: false, err: false };
  stack.push(entry);
  root.appendChild(card);
  syncStack();
  syncIsland();
  requestAnimationFrame(() => {
    requestAnimationFrame(() => card.classList.remove("is-entering"));
  });

  const subEl = card.querySelector(".dl-active .dl-sub");
  const fillEl = card.querySelector(".dl-active .dl-fill");
  const pctEl = card.querySelector(".dl-active .dl-pct");
  const statEl = card.querySelector(".dl-active .dl-bytes");
  const pauseBtn = card.querySelector(".dl-pause");
  const closeBtn = card.querySelector(".dl-close");
  const doneSubEl = card.querySelector(".dl-done-sub");
  const doneStatEl = card.querySelector(".dl-done-stat");
  const doneLayer = card.querySelector(".dl-done");

  let paused = false;
  let finished = false;
  let dismissed = false;
  let lastDone = 0;
  let lastTotal = size || 0;
  let dismissTimer = null;
  let openHandler = onOpen;

  function bindOpen(handler) {
    openHandler = handler;
    const btn = doneSubEl.querySelector(".dl-dest-btn");
    if (btn && openHandler) {
      btn.addEventListener("click", ev => {
        ev.stopPropagation();
        openHandler();
      });
    }
  }
  bindOpen(openHandler);

  function scheduleDismiss(ms) {
    clearTimeout(dismissTimer);
    if (!ms || ms <= 0) return;
    dismissTimer = setTimeout(() => {
      if (dismissed) return;
      if (root.matches(":hover")) {
        scheduleDismiss(1200);
        return;
      }
      dismiss();
    }, ms);
  }

  function dismiss() {
    if (dismissed) return;
    dismissed = true;
    clearTimeout(dismissTimer);
    const idx = stack.indexOf(entry);
    if (idx !== -1) stack.splice(idx, 1);
    card.classList.add("is-leaving");
    syncStack();
    syncIsland(entry.done);
    setTimeout(() => {
      card.remove();
      syncStack();
    }, 420);
  }

  if (pauseBtn) {
    pauseBtn.addEventListener("click", () => {
      if (finished || dismissed) return;
      paused = !paused;
      setPaused(paused);
      if (onPauseToggle) onPauseToggle(paused);
    });
  }

  closeBtn.addEventListener("click", () => {
    if (dismissed) return;
    if (!finished && onCancel) onCancel();
    dismiss();
  });

  function setQueued(totalBytes = lastTotal) {
    if (finished || dismissed) return;
    lastTotal = totalBytes || lastTotal;
    fillEl.classList.remove("indet");
    fillEl.style.width = "0%";
    subEl.textContent = "В очереди";
    pctEl.textContent = "0%";
    statEl.textContent = lastTotal > 0 ? fmtBytes(lastTotal) : "";
  }

  function setPaused(nextPaused) {
    if (finished || dismissed) return;
    paused = Boolean(nextPaused);
    entry.paused = paused;
    card.classList.toggle("is-paused", paused);
    if (pauseBtn) {
      pauseBtn.innerHTML = paused ? PLAY_SVG : PAUSE_SVG;
      pauseBtn.title = paused ? "Продолжить" : "Пауза";
      pauseBtn.setAttribute("aria-label", paused ? "Продолжить" : "Пауза");
      pauseBtn.setAttribute("aria-pressed", String(paused));
    }
    if (paused) {
      subEl.textContent = "На паузе";
      if (lastTotal > 0) statEl.textContent = `${fmtBytes(lastDone)} из ${fmtBytes(lastTotal)}`;
    } else {
      subEl.textContent = `${verb}…`;
    }
    syncIsland();
  }

  function setProgress({ done = 0, total = lastTotal, bps = 0, finishing = false, note = "" } = {}) {
    if (finished || dismissed) return;
    lastDone = Math.max(0, done);
    if (total > 0) lastTotal = total;
    if (paused && !finishing) {
      if (lastTotal > 0) {
        const pct = Math.max(0, Math.min(100, Math.round((lastDone / lastTotal) * 100)));
        fillEl.classList.remove("indet");
        fillEl.style.width = `${pct}%`;
        pctEl.textContent = `${pct}%`;
        statEl.textContent = `${fmtBytes(lastDone)} из ${fmtBytes(lastTotal)}`;
        entry.pct = pct;
        syncIsland();
      }
      return;
    }
    if (lastTotal > 0) {
      const frac = Math.max(0, Math.min(1, lastDone / lastTotal));
      const pct = Math.round(frac * 100);
      entry.pct = frac * 100;
      fillEl.classList.remove("indet");
      fillEl.style.width = `${(frac * 100).toFixed(2)}%`;
      pctEl.textContent = `${pct}%`;
      if (finishing) {
        subEl.textContent = "Завершаю…";
        statEl.textContent = `${fmtBytes(lastTotal)} из ${fmtBytes(lastTotal)}, завершаю`;
      } else {
        const spd = fmtSpeed(bps);
        subEl.textContent = note || (spd ? `${verb} · ${spd}` : `${verb}…`);
        const eta = fmtEta(lastTotal - lastDone, bps);
        statEl.textContent = `${fmtBytes(lastDone)} из ${fmtBytes(lastTotal)}${eta ? `, ${eta}` : ""}`;
      }
    } else {
      entry.pct = 15;
      fillEl.classList.add("indet");
      pctEl.textContent = "…";
      const spd = fmtSpeed(bps);
      subEl.textContent = note || (spd ? `${verb} · ${spd}` : `${verb}…`);
      statEl.textContent = lastDone > 0 ? fmtBytes(lastDone) : "";
    }
    syncIsland();
  }

  function setDone({ dest: finalDest, total, onOpen: finalOpen, autoDismissMs = 1900 } = {}) {
    if (finished || dismissed) return;
    finished = true;
    paused = false;
    entry.done = true;
    entry.paused = false;
    entry.pct = 100;
    const bytes = total || lastTotal || lastDone;
    const target = finalDest || dest || (kind === "download" ? "Загрузки" : "Сервер");
    const openFn = finalOpen !== undefined ? finalOpen : openHandler;
    fillEl.classList.remove("indet");
    fillEl.style.width = "100%";
    pctEl.textContent = "100%";
    doneSubEl.innerHTML = destMarkup(target, Boolean(openFn));
    bindOpen(openFn);
    doneStatEl.textContent = bytes > 0 ? `${fmtBytes(bytes)}, только что` : "Готово, только что";
    doneLayer.setAttribute("aria-hidden", "false");
    card.classList.remove("is-paused");
    card.classList.add("is-done", "is-sweeping");
    setTimeout(() => card.classList.remove("is-sweeping"), 900);
    const active = stack.filter(e => !e.done && !e.err);
    if (active.length) {
      syncIsland();
    } else {
      updateIslandTransfer({ pct: 100, paused: false, kind, count: 1, done: true });
    }
    if (autoDismissMs > 0) scheduleDismiss(autoDismissMs);
  }

  function setError(message) {
    if (dismissed) return;
    finished = true;
    paused = false;
    entry.err = true;
    entry.paused = false;
    fillEl.classList.remove("indet");
    card.classList.remove("is-paused");
    card.classList.add("is-err");
    if (pauseBtn) pauseBtn.remove();
    closeBtn.title = "Скрыть";
    closeBtn.setAttribute("aria-label", "Скрыть");
    subEl.textContent = String(message || "Ошибка передачи");
    subEl.title = subEl.textContent;
    syncIsland();
  }

  return {
    el: card,
    setQueued,
    setPaused,
    setProgress,
    setDone,
    setError,
    dismiss,
  };
}

function folderLabel(savePath) {
  const norm = String(savePath || "").replace(/\\/g, "/");
  const parts = norm.split("/").filter(Boolean);
  if (parts.length >= 3) return `${parts[parts.length - 3]} / ${parts[parts.length - 2]}`;
  if (parts.length === 2) return parts[0];
  return "Папка";
}

export async function downloadWithCard({ command, args, savePath, name, button = null, initialNote = "" }) {
  const btnAnim = dlButton(button);
  const job = `dl-${Date.now()}-${++seq}`;
  const dest = folderLabel(savePath);
  const card = createTransferCard({
    name: name || "Файл",
    kind: "download",
    dest,
    pausable: false,
    onOpen: savePath ? () => revealInFolder(savePath) : null,
  });

  const started = Date.now();
  let firstByte = 0, lastByte = 0, bytes = 0, declaredTotal = 0;
  const win = [];
  card.setProgress({ done: 0, total: 0, note: initialNote || "Скачиваю…" });

  const unlisten = await listen("download-progress", ev => {
    const p = ev.payload || {};
    if (p.job !== job) return;
    if (!firstByte) firstByte = Date.now();
    lastByte = Date.now();
    bytes = p.done || 0;
    if (p.total > 0) declaredTotal = p.total;
    win.push([lastByte, bytes]);
    while (win.length > 2 && lastByte - win[0][0] > 3000) win.shift();
    const [t0, b0] = win[0];
    const bps = lastByte - t0 >= 400 ? (bytes - b0) / ((lastByte - t0) / 1000) : 0;
    if (declaredTotal > 0) {
      btnAnim.progress(bytes / declaredTotal);
      card.setProgress({
        done: bytes,
        total: declaredTotal,
        bps,
        finishing: bytes >= declaredTotal,
      });
    } else {
      card.setProgress({ done: bytes, total: 0, bps });
    }
  });

  try {
    await invoke(command, { ...args, initData: state.token || "", savePath, job });
    btnAnim.done(true);
    if (firstByte) reportDownload({ bytes, ms: lastByte - firstByte, ok: true });
    card.setDone({
      dest,
      total: declaredTotal || bytes,
      onOpen: () => revealInFolder(savePath),
      autoDismissMs: 5500,
    });
    revealInFolder(savePath).catch(() => {});
    return true;
  } catch (e) {
    btnAnim.done(false);
    reportDownload({ bytes, ms: (lastByte || Date.now()) - (firstByte || started), ok: false, error: e });
    card.setError(`Не удалось скачать: ${e}`);
    return false;
  } finally {
    unlisten();
  }
}
