
import { voiceSlotHtml, hydrateVoice } from "./voice-sample.js";
import { dlButton, trashWobble, collapseRow } from "./dl-button.js";
import { liveStart } from "./live-share.js";
import { apiGet, apiPost, apiUpload, apiBlob, openSheet, dismissSheet, toast, dialogSkeletonHtml, askConfirm } from "./api.js";
import { track } from "./telemetry.js";
import { AUDIO_RE } from "./media-formats.js";
import { attachHtml, wireAttachments, downloadAttachment, pickFile, pickFiles, pastedFile, renderPending, tooBig, CLIP_ICON } from "./attachments.js";
import { can, state } from "./state.js";
import { loadPeopleNames, nameByUsername, actionLabel } from "./people-names.js";
import { devModeActive, fillReportDevPanel } from "./devmode.js";
import { productionNow } from "./report-now-core.js";
import { classifyFiles, overviewKpis, isFinalFile, isVideoFile } from "./report-overview-core.js";
import { pickOutputFile, pickInputFile, pinReportWindow, openExternal } from "./tauri.js";
import { relTime, esc, initials, STATUS_DOT_CLASS, STATUS_COLOR_VAR, isOverdue, parseNoteTime, secondsFromTimeInput, noteTimePrefix, formatRange, formatWhen } from "./utils.js";
import { runQcAnalysis, QC_EXTENSIONS } from "./qc.js";
import { changeStatusDialog, assignDialog, priorityDialog, deadlineDialog, loadReports, listNeighbors, seriesParts, priorityFlagHtml, posterSrc } from "./reports.js";
import { loadRoles, loadAssignable, userOptionsHtml, openTitleAdminDetail, markAssWithDubbers, showDubberLines } from "./titles-admin.js";
import { decodeSubs } from "./subs-core.js";
import { countDubberLines } from "./subs-actors-core.js";
import { enhanceSelects } from "./fancy-select.js";
import { setDropTarget } from "./file-drop.js";
import { downloadWithCard } from "./download-card.js";
import { recordRecentReport, forgetRecentReport } from "./recent-reports.js";
import { loadAvatars } from "./profile.js";
import { createPlayer, isAudioFile } from "./player.js";
import { linkifyProject } from "./deeplink-core.js";
import { titleArt, imgProxy } from "./title-page.js";
import { artSlidesHtml } from "./art-slides.js";
import { iconHtml } from "./icons.js";
import { openTitleDetail } from "./titles.js";

const QC_FINDING_LABELS_RU = { clip: "Клиппинг", noise: "Шум", silence_long: "Долгая тишина", no_speech: "Речь не найдена" };
const FILE_ICONS = { photo: "🖼", video: "🎬", audio: "🎵", voice: "🎙", document: "📄" };
const rawIcon = name => {
  const n = String(name || "").toLowerCase();
  if (/\.(mkv|mp4|mov|avi|webm|m4v|ts)$/.test(n)) return FILE_ICONS.video;
  if (/\.(ass|ssa|srt|vtt)$/.test(n)) return FILE_ICONS.document;
  if (AUDIO_RE.test(n)) return FILE_ICONS.audio;
  if (n.endsWith(".torrent")) return "⬇";
  return "📎";
};
const RAW_SUBS_RE = /\.(ass|ssa|srt)$/i;
const svg = d => `<svg viewBox="0 0 24 24" aria-hidden="true">${d}</svg>`;
const FILE_ACT_ICONS = {
  lines: svg('<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>'),
  dubbers: svg('<circle cx="9" cy="8" r="3.2"/><path d="M3.5 19c.8-3.2 3-5 5.5-5s4.7 1.8 5.5 5M16 6.5a3 3 0 0 1 0 5M18.5 4a6.5 6.5 0 0 1 0 10"/>'),
  play: svg('<path d="M8 5.5v13l10.5-6.5z"/>'),
  qc: svg('<path d="M3 12h3l2.5-6 4 12 3-9 2 3H21"/>'),
  send: svg('<path d="M21 3 10 14M21 3l-7 18-4-7-7-4z"/>'),
  download: svg('<path d="M12 4v11m0 0-4.5-4.5M12 15l4.5-4.5M5 20h14"/>'),
  trash: svg('<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/>'),
};
const prettySize = label => String(label || "").replace(/\.0(?=\s)/, "").replace(/(\d)\.(\d)/, "$1,$2");

const assemblyWatchers = new Set();
const liveWatchers = new Map();
const LIVE_TEXT = {
  nyaa_server: ["☁", "качает видео с Nyaa на сервер"],
  nyaa_local: ["💻", "качает видео с Nyaa себе"],
  upload: ["⬆", "загружает в отчёт"],
  download: ["⬇", "скачивает"],
  render: ["🖥", "рендерит у себя"],
};

function startLiveWatch(publicId, overlay) {
  if (liveWatchers.get(publicId) === overlay) return;
  liveWatchers.set(publicId, overlay);
  let seen = "";
  const tick = async () => {
    if (!overlay.isConnected || liveWatchers.get(publicId) !== overlay) {
      if (liveWatchers.get(publicId) === overlay) liveWatchers.delete(publicId);
      return;
    }
    let items = null;
    try { items = (await apiGet(`/report/${publicId}/live`)).items || []; } catch (_) { }
    const box = overlay.querySelector("#rd-live");
    if (items && box) {
      const keys = items.map(i => `${i.by}:${i.kind}`);
      if (seen && seen.split(",").some(k => k && !keys.includes(k))) document.dispatchEvent(new CustomEvent("report-file-uploaded", { detail: { publicId } }));
      seen = keys.join(",");
      box.innerHTML = items.map(i => {
        const [ic, verb] = LIVE_TEXT[i.kind] || ["•", "работает с отчётом"];
        const me = state.telegramId != null && String(i.by) === String(state.telegramId);
        const pct = i.fraction == null ? null : Math.round(i.fraction * 100);
        return `<div class="rd-asm rd-live-it"><b>${ic} ${esc(me ? "Вы" : i.by_name || "Участник")} ${verb}</b>
          ${i.label ? `<span class="rd-asm-step">${esc(i.label)}</span>` : ""}
          ${pct == null ? "" : `<div class="rd-asm-bar"><i style="width:${pct}%"></i><em>${pct}%</em></div>`}</div>`;
      }).join("");
    }
    setTimeout(tick, 5000);
  };
  tick();
}
const postWanted = new Set();

function startAssemblyWatch(publicId, overlay, waitForStart, botName = "", openPostWhenDone = false) {
  if (openPostWhenDone) postWanted.add(publicId);
  if (assemblyWatchers.has(publicId)) return;
  assemblyWatchers.add(publicId);
  let postOpened = false;
  const startedAt = Date.now();
  let card = null;
  let seenActive = false;
  let timer = null;

  const clock = sec => {
    sec = Math.max(0, Math.round(sec || 0));
    const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
    return h ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}` : `${m}:${String(s).padStart(2, "0")}`;
  };
  const num = n => Number(n).toLocaleString("ru-RU");
  const stop = () => { clearTimeout(timer); assemblyWatchers.delete(publicId); card?.remove(); };

  const paint = st => {
    const btn = overlay.querySelector("#report-assemble");
    if (!btn) return;
    if (!card) { card = document.createElement("div"); card.className = "rd-asm"; }
    if (!card.isConnected) {
      const slot = overlay.querySelector("#rd-prod-asm");
      if (slot) slot.appendChild(card); else btn.insertAdjacentElement("afterend", card);
    }
    if (!st) {
      if (card.dataset.state === "waiting") return;
      card.dataset.state = "waiting";
      card.innerHTML = `<b>🎬 Сборка финала</b><span class="rd-asm-step">Жду подтверждения в боте — откройте карточку и нажмите «Собрать».</span>
        ${botName ? `<button type="button" class="btn primary rd-asm-cancel" data-asm-open>📲 Открыть бота в Telegram</button>` : ""}`;
      card.querySelector("[data-asm-open]")?.addEventListener("click", () => {
        openExternal(`tg://resolve?domain=${botName}`).catch(() => openExternal(`https://t.me/${botName}`).catch(() => toast("Откройте бота в Telegram — карточка сборки ждёт в чате.", "info")));
      });
      return;
    }
    card.dataset.state = st.stage || "run";
    const pct = Math.round((st.fraction || 0) * 100);
    const lines = [];
    if (st.frame) lines.push(`Кадры: ${num(st.frame)}${st.total_frames ? ` из ≈ ${num(st.total_frames)}` : ""}`);
    const t = [];
    if (st.elapsed != null) t.push(`рендер идёт ${clock(st.elapsed)}`);
    if (st.eta != null) t.push(`осталось ≈ ${clock(st.eta)}`);
    if (st.speed) t.push(`скорость ${Number(st.speed).toFixed(1)}×`);
    if (t.length) lines.push(t.join(" · "));
    if (st.started && st.now) lines.push(`Всего с начала: ${clock(st.now - st.started)}`);
    const failed = st.stage === "error";
    const audioOpen = card.querySelector(".rd-asm-audio")?.open;
    card.className = `rd-asm${failed ? " bad" : st.stage === "done" ? " ok" : ""}`;
    card.innerHTML = `
      <b>${failed ? "❌ Сборка не удалась" : st.stage === "cancelled" ? "🛑 Сборка отменена" : st.stage === "done" ? "✅ Финал собран" : st.stage === "queued" ? "⏳ Сборка в очереди" : st.local ? `🖥 ${esc(st.by_name || "Участник")} рендерит у себя` : "🎬 Сборка финала"}</b>
      <span class="rd-asm-step">${esc(st.message || "")}</span>
      ${failed || st.stage === "done" || st.stage === "queued" || st.stage === "cancelled" ? "" : `<div class="rd-asm-bar"><i style="width:${pct}%"></i><em>${pct}%</em></div>`}
      ${lines.map(l => `<span class="rd-asm-meta">${esc(l)}</span>`).join("")}
      ${audioCheckHtml(st.audio_check)}
      ${Array.isArray(st.audio_log) && st.audio_log.length ? `<details class="rd-asm-audio"${audioOpen ? " open" : ""}>
        <summary class="rd-asm-meta" style="cursor:pointer;">Подробный журнал</summary>
        <pre style="margin:6px 0 0; max-height:260px; overflow:auto; font-size:12px; line-height:1.45; white-space:pre-wrap; user-select:text;">${esc(st.audio_log.join("\n"))}</pre>
        <button type="button" class="btn" data-asm-audio-copy style="margin-top:6px;">Скопировать журнал</button>
      </details>` : ""}
      ${failed || st.stage === "done" || st.stage === "cancelled" || st.local ? "" : `<button type="button" class="btn rd-asm-cancel" data-asm-cancel>⏹ Отменить сборку</button>`}`;
    card.querySelector("[data-asm-audio-copy]")?.addEventListener("click", () => {
      navigator.clipboard.writeText(st.audio_log.join("\n"))
        .then(() => toast("Журнал проверки звука скопирован.", "success"))
        .catch(e => toast(`Не удалось скопировать: ${e.message}`, "error"));
    });
    card.querySelector("[data-asm-cancel]")?.addEventListener("click", async e => {
      const b = e.currentTarget;
      b.disabled = true;
      try {
        await apiPost(`/report/${publicId}/assemble-cancel`, {});
        toast("Отменяю сборку…", "info");
      } catch (err) {
        toast(`Не удалось отменить: ${err.message}`, "error");
        b.disabled = false;
      }
    });
  };

  const tick = async () => {
    if (!overlay.isConnected) { stop(); return; }
    let st = null;
    try { st = await apiGet(`/report/${publicId}/assemble-progress`); } catch (_) { }
    if (st && st.local && st.stage !== "upload" && overlay.querySelector("#rd-local-card")?.isConnected) st = null;
    if (st && st.stage && (st.active || st.stage === "done" || st.stage === "error" || st.stage === "cancelled")) {
      seenActive = true;
      paint(st);
      if (st.stage === "done") {
        toast(postWanted.has(publicId) && st.post_id ? "Финал собран — открываю редактор поста. Публикуете вы сами." : "Финал собран и прикреплён к отчёту.", "success");
        if (postWanted.has(publicId) && st.post_id && !postOpened) {
          postWanted.delete(publicId);
          postOpened = true;
          import("./channel-post.js").then(m => m.openChannelPostSheet(st.post_id));
        }
        document.dispatchEvent(new CustomEvent("report-file-uploaded", { detail: { publicId } }));
        // С журналом проверки звука карточка остаётся до закрытия отчёта — чтобы его успели прочитать.
        if (!st.audio_check && !st.audio_log?.length) timer = setTimeout(stop, 6000);
        else assemblyWatchers.delete(publicId);
        return;
      }
      if (st.stage === "error") {
        if (!st.audio_check && !st.audio_log?.length) timer = setTimeout(stop, 20000);
        else assemblyWatchers.delete(publicId);
        return;
      }
      if (st.stage === "cancelled") { toast("Сборка отменена.", "info"); timer = setTimeout(stop, 5000); return; }
    } else if (!seenActive) {
      if (waitForStart && Date.now() - startedAt > 10 * 60 * 1000) { stop(); return; }
      if (waitForStart) paint(null);
    } else if (!waitForStart) {
      seenActive = false;
      card?.remove();
    } else {
      stop();
      return;
    }
    timer = setTimeout(tick, waitForStart || seenActive ? 3000 : 8000);
  };
  tick();
}

// Проверка звука финала (бот, audio_guard): итог одной строкой и график битрейта по минутам.
// Столбик — средний битрейт минуты; красный — просадка, серый — тишина; пунктир — порог просадки.
function audioCheckHtml(check) {
  if (!check || !check.verdict) return "";
  const color = check.ok ? "#3fb27f" : "#e5484d";
  const points = Array.isArray(check.points) ? check.points : [];
  const mmss = m => `${m}:00`;
  let chart = "";
  if (points.length > 1) {
    const top = Math.max(check.norm || 0, ...points.map(p => p[2])) * 1.1 || 1;
    const floorPct = Math.min(100, ((check.floor || 0) / top) * 100);
    chart = `
      <div style="position:relative; display:flex; align-items:flex-end; gap:2px; height:64px; margin-top:8px; padding-top:4px;">
        ${points.map(([m, lo, avg, mark]) => `<i title="${mmss(m)} — в среднем ${avg} кбит/с, минимум ${lo}${mark === "bad" ? " · просадка" : mark === "silent" ? " · тишина" : ""}"
          style="flex:1; min-width:2px; height:${Math.max(3, (avg / top) * 100)}%; border-radius:2px 2px 0 0;
          background:${mark === "bad" ? "#e5484d" : mark === "silent" ? "rgba(150,150,160,.45)" : "#3fb27f"};"></i>`).join("")}
        <span style="position:absolute; left:0; right:0; bottom:${floorPct}%; border-top:1px dashed rgba(229,72,77,.7);" title="порог просадки ${check.floor} кбит/с"></span>
      </div>
      <div class="rd-asm-meta" style="display:flex; justify-content:space-between; font-size:11px; opacity:.7;">
        <span>0:00</span><span>норма ~${check.norm} кбит/с · порог ${check.floor}</span><span>${mmss(points[points.length - 1][0] + 1)}</span>
      </div>`;
  }
  return `<div class="rd-asm-audio-check" style="margin-top:8px;">
    <span class="rd-asm-meta" style="color:${color}; font-weight:600;">🔊 ${esc(check.verdict)}</span>${chart}
  </div>`;
}

async function openSendFileSheet(publicId, fileId, fileName, ref = "", button = null) {
  const overlay = openSheet(`<h2>Кому прислать?</h2><p class="bc-hint">${esc(fileName || "файл")} есть в отчёте — бот перешлёт его выбранным людям.</p>${dialogSkeletonHtml(3)}`);
  let people = [];
  try {
    ({ people } = await apiGet(`/report/${publicId}/send-targets`));
  } catch (e) {
    overlay.remove();
    toast(`Не удалось получить список людей: ${e.message}`, "error");
    return;
  }
  const sheet = overlay.querySelector(".sheet");
  sheet.innerHTML = `
    <h2>Кому прислать?</h2>
    <p class="bc-hint">${esc(fileName || "файл")} есть в отчёте — бот перешлёт его выбранным людям в личку.</p>
    <div class="ar-list">
      <label class="ar-row ad-pick"><input type="checkbox" data-send-to="me" checked><b>Мне</b></label>
      ${people.map(p => `<label class="ar-row ad-pick"><input type="checkbox" data-send-to="${Number(p.telegram_id)}"><b>${esc(p.name)}</b></label>`).join("") || `<p class="bc-hint">Других участников нет.</p>`}
    </div>
    <div class="sheet-actions">
      <button class="btn" data-close>Отмена</button>
      <button class="btn primary" id="send-file-go">Прислать</button>
    </div>`;
  sheet.querySelector("[data-close]").addEventListener("click", () => dismissSheet(overlay));
  sheet.querySelector("#send-file-go").addEventListener("click", async e => {
    const boxes = [...sheet.querySelectorAll("[data-send-to]:checked")];
    const to = boxes.map(b => b.dataset.sendTo === "me" ? "me" : Number(b.dataset.sendTo));
    if (!to.length) { toast("Выберите, кому прислать.", "error"); return; }
    e.currentTarget.disabled = true;
    const plane = dlButton(button, { fly: true });
    try {
      const res = ref
        ? await apiPost(`/report/${publicId}/files/send-media`, { ref, to })
        : await apiPost(`/report/${publicId}/files/${fileId}/send`, { to });
      const bad = (res.failed || []).length;
      toast(bad ? `Отправлено: ${res.sent.length}, не получилось: ${bad} (${res.failed.map(f => f.name).join(", ")})` : `Отправлено: ${res.sent.length}`, bad ? "error" : "success");
      plane.done(res.sent.length > 0);
      dismissSheet(overlay);
    } catch (err) {
      toast(`Не удалось отправить: ${err.message}`, "error");
      plane.done(false);
      e.currentTarget.disabled = false;
    }
  });
}

function dangerZoneWarning(onConfirm) {
  const overlay = openSheet(`
    <h2 class="dz-title">⚠ Опасная зона</h2>
    <p class="dz-text">Пожалуйста, не нагружайте сервер просто так — вы должны это понимать.</p>
    <p class="dz-text">Делайте это только тогда, когда <b>все звуки, субтитры, надписи и название собраны</b>. Тогда можете смело скачивать видео.</p>
    <p class="dz-text dz-strong">Иначе я вас побью, и вы будете за это отвечать.</p>
    <label class="dz-ack"><input type="checkbox" id="dz-ack"> Всё готово, я понимаю, что нагружаю сервер</label>
    <div class="sheet-actions">
      <button class="btn" data-close>Отмена</button>
      <button class="btn dz-go" id="dz-go" disabled>Продолжить</button>
    </div>`);
  const ack = overlay.querySelector("#dz-ack");
  const go = overlay.querySelector("#dz-go");
  ack.addEventListener("change", () => { go.disabled = !ack.checked; });
  overlay.querySelector("[data-close]").addEventListener("click", () => dismissSheet(overlay));
  go.addEventListener("click", () => { dismissSheet(overlay); onConfirm(); });
}

export async function openReportDetail(publicId) {
  const overlay = openSheet(`
    <h2 class="skeleton-row" style="width:60%; height:22px;"></h2>
    ${dialogSkeletonHtml(5)}
  `, "wide");
  overlay.classList.add("report-detail-overlay");

  setDropTarget(publicId);
  const onFileUploaded = e => { if (e.detail.publicId === publicId) render(); };
  document.addEventListener("report-file-uploaded", onFileUploaded);
  const onAppRefresh = () => { if (overlay.isConnected) render(); };
  document.addEventListener("app:refresh", onAppRefresh);
  document.addEventListener("report-notes-added", onFileUploaded);
  let notesByTime = false;
  let player = null;
  let heroObs = null;

  const goTo = targetId => {
    if (!targetId) return;
    overlay.remove();
    openReportDetail(targetId);
  };
  const onNavKey = e => {
    if (!e.altKey || (e.key !== "ArrowLeft" && e.key !== "ArrowRight")) return;
    const overlays = document.querySelectorAll(".overlay");
    if (overlays[overlays.length - 1] !== overlay) return;
    const nb = listNeighbors(publicId);
    if (!nb) return;
    e.preventDefault();
    goTo(e.key === "ArrowLeft" ? nb.prev : nb.next);
  };
  document.addEventListener("keydown", onNavKey, true);
  let recentRecorded = false;
  new MutationObserver((_muts, obs) => {
    if (!overlay.isConnected) {
      obs.disconnect();
      heroObs?.disconnect();
      if (player) { player.destroy(); player = null; }
      setDropTarget(null);
      document.removeEventListener("report-file-uploaded", onFileUploaded);
      document.removeEventListener("app:refresh", onAppRefresh);
      document.removeEventListener("report-notes-added", onFileUploaded);
      document.removeEventListener("keydown", onNavKey, true);
    }
  }).observe(document.body, { childList: true });

  let pendingNoteFile = null;
  let replyTo = null;
  let editingNote = null;
  let pipeEdit = null;
  let renderSeq = 0;

  async function render() {
    const mySeq = ++renderSeq;
    let detail, notes, checklist, files, roles, assignable, raws, roster;
    const canEdit = can("reports.manage");
    try {
      [detail, notes, checklist, files, roles, assignable, raws, roster] = await Promise.all([
        apiGet(`/report/${publicId}`),
        apiGet(`/report/${publicId}/notes`),
        apiGet(`/report/${publicId}/checklist`),
        apiGet(`/report/${publicId}/files`),
        canEdit ? loadRoles().catch(() => []) : Promise.resolve([]),
        canEdit ? loadAssignable().catch(() => []) : Promise.resolve([]),
        apiGet(`/report/${publicId}/raws`).catch(() => ({ raws: [] })),
        apiGet("/roster/aliases").catch(() => ({ aliases: {} })),
      ]);
    } catch (e) {
      if (!overlay.isConnected || mySeq !== renderSeq) return;
      if (e.status === 404 || e.status === 403) forgetRecentReport(publicId);
      overlay.querySelector(".sheet").innerHTML = `<div style="color:var(--s-stop);">Не удалось загрузить карточку: ${esc(e.message)}</div><div class="sheet-actions"><button class="btn" data-close>Закрыть</button></div>`;
      overlay.querySelector("[data-close]").addEventListener("click", () => overlay.remove());
      return;
    }
    if (!overlay.isConnected || mySeq !== renderSeq) return;
    // Tally notes ("Имя - 12, ...") show the dubber's character art behind the tile. Taken from the episode's roll
    // (.ass with roles) by the same algorithm as the line-count window; without a roll, from the title's casting.
    const hasTally = detail.title_id && notes.notes.some(n => tallyHtml(n.text || ""));
    const castArt = hasTally
      ? (await rollArt(publicId, detail.title_id, raws, files, roster.aliases || {})) || await titleCastArt(detail.title_id)
      : null;
    if (!overlay.isConnected || mySeq !== renderSeq) return;
    if (!recentRecorded) {
      recentRecorded = true;
      recordRecentReport(publicId, (() => { const p = seriesParts(detail); return [p.name, p.ep].filter(Boolean).join(" · "); })());
    }

    const pipelineParallel = pipeEdit ? pipeEdit.parallel : !!detail.pipeline_parallel;
    const pipelineDraft = pipeEdit ? pipeEdit.draft : (detail.pipeline || []).map(s => ({ role: s.role, telegram_id: s.telegram_id || null, name: s.user_name || null }));

    const dotClass = STATUS_DOT_CLASS[detail.status] || "draft";
    const overdue = isOverdue(detail);
    const nav = listNeighbors(publicId);

    const timedCount = notes.notes.filter(n => parseNoteTime(n.text)).length;
    const orderedNotes = notesByTime
      ? notes.notes.slice().sort((a, b) => {
          const ta = parseNoteTime(a.text), tb = parseNoteTime(b.text);
          if (ta && tb) return ta.seconds - tb.seconds;
          if (ta) return -1;
          if (tb) return 1;
          return 0;
        })
      : notes.notes;
    const noteIds = new Set(notes.notes.map(n => n.id));
    const repliesOf = new Map();
    for (const n of notes.notes) if (n.parent_id && noteIds.has(n.parent_id)) {
      if (!repliesOf.has(n.parent_id)) repliesOf.set(n.parent_id, []);
      repliesOf.get(n.parent_id).push(n);
    }
    const topNotes = orderedNotes.filter(n => !(n.parent_id && noteIds.has(n.parent_id)));
    const openNotes = topNotes.filter(n => !n.resolved_at), doneNotes = topNotes.filter(n => n.resolved_at);
    const noteCtx = { canEdit, me: state.telegramId, owner: !!state.isDeveloper, editing: editingNote,
      roster: { people: rosterPeople(detail.assignees, state.users), aliases: roster.aliases || {}, canBind: canEdit, art: castArt } };
    const noteThread = n => noteHtml(n, noteCtx) + ((repliesOf.get(n.id) || []).length
      ? `<div class="note-replies">${repliesOf.get(n.id).map(r => noteHtml(r, noteCtx)).join("")}</div>` : "");

    const t = seriesParts(detail);
    const poster = posterSrc(detail.poster_url);
    const banner = titleArt(detail.title_id, "banner", 1080);
    const authorName = (detail.author && (detail.author.first_name || detail.author.username)) || "?";
    const hasPipe = detail.pipeline && detail.pipeline.length;
    const doneItems = checklist.items.filter(i => i.done).length;
    const rawFileCount = (raws.raws || []).reduce((n, r) => n + (r.files?.length || (r.present ? 1 : 0)), 0);
    const rawFileCountTail = rawFileCount % 10 === 1 && rawFileCount % 100 !== 11
      ? "файл"
      : rawFileCount % 10 >= 2 && rawFileCount % 10 <= 4 && (rawFileCount % 100 < 12 || rawFileCount % 100 > 14)
        ? "файла"
        : "файлов";
    const rawFileCountLabel = `${rawFileCount} ${rawFileCountTail}`;
    const rawSubs = (raws.raws || []).filter(r => r.kind === "subs")
      .reduce((n, r) => n + (r.files || (r.present ? [{ name: r.name }] : [])).filter(f => RAW_SUBS_RE.test(f.name || "")).length, 0);
    const steps = STATUS_PATH.map(([st, lbl], i) => {
      const curIdx = STATUS_PATH.findIndex(([s]) => s === detail.status);
      const cls = st === detail.status ? " cur" : curIdx > i ? " done" : "";
      return `<button class="rd-step${cls}" data-set-status="${st}" style="--c:var(${STATUS_COLOR_VAR[st]});"${canEdit ? "" : " disabled title=\"Только просмотр\""}><i></i>${lbl}</button>`;
    }).join("");
    const side = detail.status === "revision" || detail.status === "cancelled" ? detail.status : "";

    const oldNote = overlay.querySelector("#note-new");
    const noteDraft = oldNote ? {
      text: oldNote.value,
      time: overlay.querySelector("#note-time")?.value || "",
      focused: document.activeElement === oldNote,
      caret: oldNote.selectionStart,
    } : null;

    const pipeInner = `
              <h3>Пайплайн ${hasPipe ? `<span class="n">${[detail.pipeline_parallel ? "без очереди" : "", detail.pipeline.every(s => s.done) ? "пройден" : ""].filter(Boolean).join(" · ")}</span>` : ""}
                ${canEdit ? `<button class="pf-link rd-h-act" id="pipe-edit-toggle">${hasPipe ? (pipeEdit ? "отмена" : "изменить") : ""}</button>` : ""}</h3>
              <div id="pipe-view"${pipeEdit ? " hidden" : ""}>
              ${hasPipe ? pipelineTimelineHtml(detail.pipeline, !!detail.pipeline_parallel, !!state.isAdmin, detail.assignees) + (detail.dub_only ? "" : pipelineAdvanceHtml(detail.pipeline, assignable, canEdit, !!detail.can_advance, detail.assignees)) : (canEdit ? `<button class="rd-add" id="pipe-add-open">+ Собрать пайплайн: перевод → тайминг → озвучка…</button>` : `<div class="no-assignee">Пайплайн пока не задан.</div>`)}
              </div>
              ${canEdit ? `<div id="pipe-editor"${pipeEdit ? "" : " hidden"}>
                <div id="pipeline-draft-list"></div>
                <div class="add-row">
                  <select id="pipeline-role-pick" class="field-input"><option value="">+ роль…</option>${roles.map(r => `<option value="${esc(r)}">${esc(r)}</option>`).join("")}</select>
                  <select id="pipeline-user-pick" class="field-input people-pick">${userOptionsHtml(assignable, null)}</select>
                  <button class="btn" id="pipeline-add-step">+</button>
                </div>
                <label class="bc-feature" style="margin-top:10px;" title="Все этапы открыты сразу: даббер, звукарь, тайминг и остальные работают одновременно, никто никого не ждёт"><input type="checkbox" id="pipeline-parallel" ${pipelineParallel ? "checked" : ""}><span><b>Без очереди</b> — все этапы одновременно, не нужно ждать предыдущего</span></label>
                <div class="sheet-actions" style="margin-top:8px;">
                  <button class="btn primary" id="btn-pipeline-save">Сохранить пайплайн</button>
                  ${hasPipe ? `<button class="btn danger" id="btn-pipeline-clear">Снять</button>` : ""}
                </div>
              </div>` : ""}
    `;
    const prodHtml = productionHtml(detail, files.files, pipeInner, rawSubs);
    const assigneeNames = new Map((detail.assignees || []).map(a => [String(a.telegram_id), a.first_name || a.username || ""]));
    const submittedRole = new Map((detail.pipeline || []).filter(s => s.telegram_id && (s.submitted_at || s.done)).map(s => [String(s.telegram_id), s.role]));
    const kpis = overviewKpis({
      files: files.files, pipeline: detail.pipeline, status: detail.status, deadline: detail.deadline, overdue, rawSubs,
      nameOf: s => (s.telegram_id && assigneeNames.get(String(s.telegram_id))) || s.user_name || "",
    }).filter(k => !(prodHtml && k.key === "progress"));
    const kpiParts = parts => `<span class="rd-kpi-parts">${parts.map(x => x.n
      ? `<i class="on"><b>${x.n}</b>${esc(x.label)}${x.note ? `<em>${esc(x.note)}</em>` : ""}</i>`
      : `<i>нет ${esc(x.label === "субт." ? "субтитров" : x.label)}</i>`).join("")}</span>`;
    const kpisHtml = `<div class="rd-kpis" style="--n:${kpis.length}">${kpis.map(k => {
      const edit = k.key === "deadline" && canEdit;
      const tag = edit ? `button type="button" id="chip-deadline" title="Изменить срок"` : "div";
      return `<${tag} class="rd-kpi${k.tone ? ` ${k.tone}` : ""}${edit ? " edit" : ""}">
        <h4>${esc(k.title)}${edit ? `<span class="rd-kpi-edit">${iconHtml("edit")}</span>` : ""}</h4>
        <b class="rd-kpi-v">${esc(k.value)}</b>
        ${k.parts ? kpiParts(k.parts) : `<small>${esc(edit && !detail.deadline ? "поставить срок" : k.sub)}</small>`}
        ${k.bar != null ? `<div class="rd-kpi-bar"><i style="width:${k.bar}%"></i></div>` : ""}
      </${edit ? "button" : "div"}>`;
    }).join("")}</div>`;

    overlay.querySelector(".sheet").innerHTML = `
      <div class="rd-hero${banner ? "" : " no-ban"}">
        <div class="rd-hero-bg"${poster ? ` style="background-image:url('${esc(poster)}')"` : ""}></div>
        ${banner ? `<img class="rd-ban" src="${esc(banner)}" alt="">` : ""}
        <div class="rd-hero-in">
          <span class="rd-poster"${poster ? ` style="background-image:url('${esc(poster)}')"` : ""}>${poster ? "" : esc(initials(t.name))}</span>
          <div class="rd-titles">
            <span class="kd-kick${overdue ? " hot" : ""}"><i></i>${esc(detail.public_id)}${t.ep ? ` · ${esc(t.ep)}` : ""}</span>
            <h2><span class="rd-tn" title="${esc(t.name)}">${esc(t.name)}</span>${priorityFlagHtml(detail.priority)}</h2>
            <div class="rd-sub">${t.sub ? `${esc(t.sub)} · ` : ""}создал ${esc(authorName)} · <time title="${esc(String(detail.created_at || ""))} UTC">${esc(formatWhen(detail.created_at))}</time></div>
          </div>
          <div class="detail-head-actions">
            ${nav ? `
              <button class="icon-btn" data-nav="prev" title="Предыдущий в списке (Alt+←)" aria-label="Предыдущий отчёт" ${nav.prev ? "" : "disabled"}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 6l-6 6 6 6"/></svg></button>
              <button class="icon-btn" data-nav="next" title="Следующий в списке (Alt+→)" aria-label="Следующий отчёт" ${nav.next ? "" : "disabled"}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg></button>` : ""}
            <button class="icon-btn" data-copy-plink="${esc(detail.public_id)}" style="flex:none;" title="Копировать ссылку project://…" aria-label="Копировать ссылку на отчёт"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3A4 4 0 0 0 11 18.7l1-1"/></svg></button>
            <button class="icon-btn" data-close style="flex:none;" title="Закрыть" aria-label="Закрыть"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button>
          </div>
        </div>
        <div class="rd-steps">
          ${steps}
          <button class="rd-step-side${side === "revision" ? " on" : ""}" data-set-status="revision" style="--c:var(--s-fix);"${canEdit ? "" : " disabled title=\"Только просмотр\""}>↺ На перезапись</button>
          ${side === "cancelled" ? `<span class="rd-step-side on" style="--c:var(--s-stop);">Отменено</span>` : ""}
        </div>
      </div>

      <div class="rd-tabs">
        <div class="rd-mini" aria-hidden="true">
          <span class="rd-mini-poster"${poster ? ` style="background-image:url('${esc(poster)}')"` : ""}></span>
          <b title="${esc(t.name)}">${esc(t.name)}</b>${t.ep ? `<small>${esc(t.ep)}</small>` : ""}
          <span class="rd-mini-st" style="--c:var(${STATUS_COLOR_VAR[detail.status] || "--s-draft"})"><i></i>${esc(detail.status_label)}</span>
        </div>
        <button class="rd-tab on" data-rd-tab="main">Обзор</button>
        ${detail.dub_only ? "" : `<button class="rd-tab" data-rd-tab="history">История</button>
        <button class="rd-tab" data-rd-tab="activity">Активность</button>`}
        <button class="rd-tab" data-rd-tab="notifications">Уведомления<span class="rd-tab-bad" hidden></span></button>
        ${devModeActive() ? `<button class="rd-tab" data-rd-tab="dev">Служебное</button>` : ""}
        <nav class="rd-jump" aria-label="Разделы отчёта">
          ${prodHtml || hasPipe ? `<button type="button" data-rd-jump="${prodHtml ? "#rd-prod" : "#rd-pipe-sec"}">${prodHtml ? "Производство" : "Пайплайн"}</button>` : ""}
          <button type="button" data-rd-jump="#rd-notes">Заметки${openNotes.length ? `<span class="n">${openNotes.length}</span>` : ""}</button>
          <button type="button" data-rd-jump="#rd-files">Файлы${files.files.length + rawFileCount ? `<span class="n">${files.files.length + rawFileCount}</span>` : ""}</button>
        </nav>
      </div>

      <div class="rd-body">
        <div class="rd-main">
          <div class="rd-panel" data-rd-panel="main">
            <div id="rd-player-host"></div>
            ${kpisHtml}
            ${prodHtml || `<div class="rd-sec" id="rd-pipe-sec">${pipeInner}</div>`}
            <div class="rd-sec rd-checklist${checklist.items.length ? "" : " empty"}">
              <h3>Чек-лист ${checklist.items.length ? `<span class="n">${doneItems} из ${checklist.items.length}</span>` : ""}</h3>
              <div id="checklist-list">${checklist.items.map(item => checklistItemHtml(item, canEdit)).join("")}</div>
              ${canEdit ? `<div class="add-row">
                <input id="checklist-new" placeholder="${checklist.items.length ? "Ещё пункт…" : "+ Добавить пункт: например, «сверить имена»"}">
                <button class="btn" id="checklist-add">+</button>
              </div>` : ""}
            </div>

            <div class="rd-sec" id="rd-notes">
              <h3>Заметки ${notes.notes.length ? `<span class="n">${notes.notes.length}</span>` : ""}
                ${timedCount >= 2 ? `<button class="btn ghost notes-sort rd-h-act" id="notes-sort">${notesByTime ? "По времени добавления" : "По тайм-коду"}</button>` : ""}
              </h3>
              <div id="notes-list">${openNotes.map(noteThread).join("")}${doneNotes.length ? `<details class="notes-done"><summary>Исправлено · ${doneNotes.length}</summary>${doneNotes.map(noteThread).join("")}</details>` : ""}</div>
              ${canEdit ? `${replyTo ? `<div class="note-replying">Ответ для <b>${esc(replyTo.author)}</b><button type="button" class="icon-btn" id="note-reply-cancel" aria-label="Отменить ответ">✕</button></div>` : ""}<div class="add-row note-add-row">
                <label class="note-tc" title="Привязать к моменту дорожки (необязательно): 04:12 или 1:02:03"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="13" r="8"/><path d="M12 9v4l2.5 2M9.5 2.5h5"/></svg><input id="note-time" class="note-time-input" placeholder="мм:сс" maxlength="8" inputmode="numeric" aria-label="Время на дорожке"></label>
                <textarea id="note-new" rows="1" placeholder="${replyTo ? "Ответ…" : "Правка или комментарий…"}"></textarea>
                <button class="icon-btn note-attach" id="note-attach" title="Приложить картинку к заметке (или Ctrl+V скриншота)" aria-label="Приложить картинку к заметке">${CLIP_ICON}</button>
                <button class="btn" id="note-add">Добавить</button>
              </div><div class="note-hint">Ctrl+Enter — отправить · Ctrl+V — вставить скриншот · @ник — упомянуть</div><div class="note-pending" id="note-pending"></div>` : ""}
            </div>

            <div class="rd-sec rd-files" id="rd-files">
              <h3>Файлы ${files.files.length ? `<span class="n">${files.files.length}</span>` : ""}
                <span class="rd-h-act rd-h-tools">
                  ${canEdit ? `<button class="rd-add" id="btn-qc-track" title="Выбрать дорожку на компьютере и проверить звук: клиппинг, шум, долгая тишина">🎚 Проверить дорожку</button>` : ""}
                  <button class="rd-add" id="report-file-add">${detail.is_sound ? "+ Сдать готовую дорожку" : "+ Добавить файл"}</button>
                  ${can("titles.edit") ? `<button class="rd-add" id="report-watermark" title="${detail.title_id ? "Логотип, угол, прозрачность и размер — общие для всех серий тайтла" : "Серия без тайтла — при сборке берётся общий водяной знак студии"}" aria-label="Водяной знак">💧</button>` : ""}
                </span>
              </h3>
              ${files.files.length ? `<div id="files-list">${files.files.map(file => fileHtml(file, canEdit, submittedRole.get(String(file.uploaded_by?.telegram_id || "")), assigneeNames.get(String(file.uploaded_by?.telegram_id || "")))).join("")}</div>` : `<div class="rd-empty">Файлов пока нет — добавьте кнопкой выше или перетащите файл в окно.</div>`}
              ${detail.is_sound ? `<div class="no-assignee" style="margin:8px 0;">🎚 Сдача звукаря: загрузите итоговый файл — видео с новым звуком или готовую дорожку. Админ сразу получит уведомление «Дорожка сдана».</div>` : ""}

              ${(raws.raws || []).length ? `
              <div class="rd-subhead" title="Можно прикрепить несколько файлов в каждой категории. Их увидят участники, которым доступен этот отчёт.">Равки и субтитры <span class="n">${rawFileCountLabel}</span></div>
              ${rawKindsHtml((raws.raws || []).map(r => ({
                kind: r.kind, label: r.label,
                entries: r.files || (r.present ? [{ id: null, legacy: true, character_id: 0, name: r.name || "файл" }] : []),
              })), { canAdd: raws.can_upload, addAttr: "data-raw-add", dlAttr: "raw" })}` : ""}

              ${(raws.shared_sources && (raws.shared_sources.can_view || raws.shared_sources.can_upload)) ? `
              <div class="rd-subhead" title="Равки 480p/1080p · скачивание доступно дабберам этого тайтла и назначенному звукарю${raws.shared_sources.can_upload ? " · загрузка для роли «Роспись»" : ""}">Исходники серии${raws.shared_sources.episode ? ` · ${esc(raws.shared_sources.episode)}` : ""}</div>
              ${rawKindsHtml((raws.shared_sources.kinds || []).map(r => ({ kind: r.kind, label: r.label, entries: r.files || [] })), { canAdd: raws.shared_sources.can_upload, addAttr: "data-source-add", dlAttr: "source" })}` : ""}
            </div>
          </div>
          <div class="rd-panel" data-rd-panel="history" hidden></div>
          <div class="rd-panel" data-rd-panel="activity" hidden></div>
          <div class="rd-panel" data-rd-panel="notifications" hidden></div>
          ${devModeActive() ? `<div class="rd-panel" data-rd-panel="dev" hidden></div>` : ""}
        </div>

        <aside class="rd-side">
          <div class="rd-meta">
            ${detail.title_id ? `<button type="button" class="rd-tcard" id="rd-open-title" title="Открыть страницу тайтла">
              <span class="rd-tcard-poster"${poster ? ` style="background-image:url('${esc(poster)}')"` : ""}></span>
              <span class="rd-tcard-tx"><small>Тайтл</small><b>${esc(detail.title_name || t.name)}</b></span>
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>
            </button>` : ""}
            <div class="rd-meta-row rd-people"><span>Исполнители / кого уведомить</span>
              ${(detail.assignees || []).map(a => `<div class="rd-person" data-assignee="${a.telegram_id}" title="${esc(a.first_name || a.username || `ID ${a.telegram_id}`)}">
                <span class="avatar-bubble" data-avatar-for="${a.telegram_id}">${esc(initials(a.first_name || a.username))}</span>
                <span>${esc(a.first_name || a.username || `ID ${a.telegram_id}`)}</span>
                ${canEdit && !detail.dub_only ? `<button class="icon-btn" data-unassign="${a.telegram_id}" title="Снять">✕</button>` : ""}
              </div>`).join("")}
              ${canEdit && !detail.dub_only ? `<button class="rd-add" id="chip-assign">+ ${detail.assignees && detail.assignees.length ? "ещё исполнитель" : "назначить"}</button>` : ""}
            </div>
            <div class="rd-details"><h4>Детали</h4>
            <div class="rd-meta-row"><span>Приоритет</span>
              ${canEdit ? `<button class="rd-meta-btn" id="chip-priority"><span class="priority-chip ${esc(detail.priority)}"><span class="dot"></span>${esc(detail.priority_label)}</span></button>` : `<div class="rd-meta-btn" aria-disabled="true"><span class="priority-chip ${esc(detail.priority)}"><span class="dot"></span>${esc(detail.priority_label)}</span></div>`}</div>
            <div class="rd-meta-row"><span>Статус</span>
              ${canEdit ? `<button class="rd-meta-btn" id="chip-status"><span class="chip status-chip" style="--chip-accent: var(${STATUS_COLOR_VAR[detail.status] || "--s-draft"})"><span class="dot ${dotClass}"></span>${esc(detail.status_label)}</span></button>` : `<div class="rd-meta-btn" aria-disabled="true"><span class="chip status-chip" style="--chip-accent: var(${STATUS_COLOR_VAR[detail.status] || "--s-draft"})"><span class="dot ${dotClass}"></span>${esc(detail.status_label)}</span></div>`}</div>
              <div class="rd-dl"><span>Создан</span><span>${esc(authorName)} · ${esc(formatWhen(detail.created_at))}</span></div>
              ${detail.title_id ? "" : `<div class="rd-dl"><span>Тайтл</span><span class="rd-dl-off">не привязан</span></div>`}
            </div>
            <div class="rd-recent" id="rd-recent"${detail.dub_only ? " hidden" : ""}><h4>Последняя активность</h4><div class="rd-recent-list"><div class="pf-quiet">Загружаем…</div></div></div>
          </div>
          <div class="rd-side-foot">
            <button class="btn ghost" id="btn-pin-window" title="Отчёт в отдельном окне поверх остальных">📌 Открепить в окне</button>
            ${can("reports.delete") ? `<button class="btn danger" id="btn-delete-report">🗑 Удалить отчёт</button>` : ""}
          </div>
        </aside>
      </div>
    `;

    const sheet = overlay.querySelector(".sheet");
    sheet.querySelector(".rd-ban")?.addEventListener("error", e => e.currentTarget.closest(".rd-hero").classList.add("no-ban"));
    if (canEdit) sheet.querySelectorAll("[data-set-status]").forEach(b => b.addEventListener("click", async () => {
      const status = b.dataset.setStatus;
      if (status === detail.status) return;
      try {
        await apiPost(`/report/${publicId}/status`, { status, comment: "" });
        toast("Статус обновлён.", "success");
        loadReports();
        await render();
      } catch (e) { toast(`Не удалось сменить статус: ${e.message}`, "error"); }
    }));
    sheet.querySelectorAll("[data-rd-tab]").forEach(b => b.addEventListener("click", () => {
      const tab = b.dataset.rdTab;
      sheet.querySelectorAll("[data-rd-tab]").forEach(x => x.classList.toggle("on", x === b));
      sheet.querySelectorAll("[data-rd-panel]").forEach(p => { p.hidden = p.dataset.rdPanel !== tab; });
      if (tab === "dev") fillReportDevPanel(sheet.querySelector('[data-rd-panel="dev"]'), publicId);
      else if (tab !== "main") fillLogPanel(sheet.querySelector(`[data-rd-panel="${tab}"]`), publicId, tab);
    }));
    apiGet(`/report/${publicId}/notifications`, { offset: 0, page_size: 1 }).then(r => {
      const badge = sheet.querySelector(".rd-tab-bad");
      if (badge && r && r.failed) { badge.textContent = r.failed; badge.hidden = false; badge.title = `Не доставлено: ${r.failed}`; }
    }).catch(() => { });
    if (!detail.dub_only) Promise.all([apiGet(`/report/${publicId}/activity`, { offset: 0, page_size: 4 }), loadPeopleNames()]).then(([r]) => {
      const box = sheet.querySelector("#rd-recent .rd-recent-list");
      if (!box) return;
      const evs = (r && r.events) || [];
      if (!evs.length) { box.innerHTML = '<div class="pf-quiet">Пока пусто</div>'; return; }
      box.innerHTML = evs.map(ev => `<div class="rd-ev"><i></i><span>${esc(actionLabel(ev.action))}${ev.detail ? ` · ${esc(ev.detail)}` : ""}<small>${[ev.actor ? nameByUsername(ev.actor) : "бот", formatWhen(ev.created_at)].map(esc).join(" · ")}</small></span></div>`).join("")
        + '<button type="button" class="pf-link" data-rd-all-activity>вся активность →</button>';
      box.querySelector("[data-rd-all-activity]")?.addEventListener("click", () => sheet.querySelector('[data-rd-tab="activity"]')?.click());
    }).catch(() => sheet.querySelector("#rd-recent")?.remove());
    const pipeEditor = sheet.querySelector("#pipe-editor");
    const pipeView = sheet.querySelector("#pipe-view");
    const pipeToggle = sheet.querySelector("#pipe-edit-toggle");
    const setPipeEditing = on => {
      pipeEdit = on ? { draft: pipelineDraft, parallel: pipelineParallel } : null;
      if (pipeEditor) pipeEditor.hidden = !on;
      if (pipeView && hasPipe) pipeView.hidden = on;
      if (pipeToggle && hasPipe) pipeToggle.textContent = on ? "отмена" : "изменить";
      if (on) pipeEditor?.scrollIntoView({ block: "nearest", behavior: "smooth" });
    };
    if (canEdit) sheet.querySelector("#pipe-add-open")?.addEventListener("click", e => { e.currentTarget.remove(); setPipeEditing(true); });
    if (pipeToggle && hasPipe && canEdit) pipeToggle.addEventListener("click", async () => {
      if (!pipeEdit) { setPipeEditing(true); return; }
      pipeEdit = null;
      await render();
    });
    else pipeToggle?.remove();
    sheet.querySelector("#pipeline-parallel")?.addEventListener("change", e => { if (pipeEdit) pipeEdit.parallel = e.target.checked; });
    sheet.querySelectorAll("[data-close]").forEach(b => b.addEventListener("click", () => overlay.remove()));
    loadAvatars(sheet);
    hydrateVoice(sheet);
    sheet.querySelectorAll("[data-roster-bind]").forEach(el => {
      const open = () => el.dataset.rosterParts
        ? rosterPartsDialog(el.dataset.rosterParts.split("~~"), bindChoices(noteCtx.roster.people), render)
        : rosterBindDialog(el.dataset.rosterBind, bindChoices(noteCtx.roster.people), render);
      el.addEventListener("click", e => { e.stopPropagation(); open(); });
      el.addEventListener("keydown", e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); e.stopPropagation(); open(); } });
    });
    sheet.querySelectorAll("[data-rd-jump]").forEach(b => b.addEventListener("click", () => {
      const target = sheet.querySelector(b.dataset.rdJump);
      if (!target) return;
      if (target.closest("[data-rd-panel]")?.hidden) sheet.querySelector('[data-rd-tab="main"]')?.click();
      target.scrollIntoView({ block: "start", behavior: "smooth" });
    }));
    heroObs?.disconnect();
    const heroEl = sheet.querySelector(".rd-hero"), tabsBar = sheet.querySelector(".rd-tabs");
    if (heroEl && tabsBar && typeof window.IntersectionObserver === "function") {
      heroObs = new window.IntersectionObserver(([e]) => tabsBar.classList.toggle("stuck", !e.isIntersecting), { root: sheet, threshold: 0 });
      heroObs.observe(heroEl);
    }
    sheet.querySelectorAll("[data-rd-click]").forEach(b => b.addEventListener("click", () => sheet.querySelector(b.dataset.rdClick)?.click()));
    sheet.querySelectorAll("[data-nav]").forEach(b => b.addEventListener("click", () => {
      const nb = listNeighbors(publicId);
      if (nb) goTo(b.dataset.nav === "prev" ? nb.prev : nb.next);
    }));
    sheet.querySelector("#rd-open-title")?.addEventListener("click", () => openTitleDetail(detail.title_id));
    sheet.querySelector("#btn-pin-window").addEventListener("click", async () => {
      try {
        await pinReportWindow(publicId);
      } catch (e) {
        toast(`Не удалось открыть окно: ${e}`, "error");
      }
    });
    if (canEdit) {
      sheet.querySelector("#chip-status").addEventListener("click", () => changeStatusDialog([publicId], render, detail.status));
      sheet.querySelector("#chip-assign")?.addEventListener("click", () => assignDialog([publicId], render));
      sheet.querySelector("#chip-priority").addEventListener("click", () => priorityDialog(publicId, render, detail.priority));
      sheet.querySelector("#chip-deadline").addEventListener("click", () => deadlineDialog(publicId, detail.deadline, render));
    }
    import("./local-render.js").then(m => m.attachLocalRenderCard(publicId, overlay)).catch(() => { });

    if (canEdit) sheet.querySelectorAll(".checklist-item").forEach(el => {
      el.addEventListener("click", async () => {
        try {
          await apiPost(`/report/${publicId}/checklist/${el.dataset.id}/toggle`, {});
          await render();
        } catch (e) { toast(`Не удалось изменить пункт: ${e.message}`, "error"); }
      });
    });
    if (canEdit) sheet.querySelectorAll("[data-checklist-del]").forEach(btn => {
      btn.addEventListener("click", async (ev) => {
        ev.stopPropagation();
        try {
          await apiPost(`/report/${publicId}/checklist/${btn.dataset.checklistDel}/delete`, {});
          await render();
        } catch (e) { toast(`Не удалось удалить пункт: ${e.message}`, "error"); }
      });
    });
    if (canEdit) sheet.querySelectorAll("[data-unassign]").forEach(btn => {
      btn.addEventListener("click", async () => {
        btn.disabled = true;
        try {
          const res = await apiPost(`/report/${publicId}/unassign`, { telegram_id: Number(btn.dataset.unassign) });
          if (res.changed) { toast("Исполнитель снят."); await render(); }
          else btn.disabled = false;
        } catch (e) { toast(`Не удалось снять исполнителя: ${e.message}`, "error"); btn.disabled = false; }
      });
    });
    sheet.querySelector("#btn-delete-report")?.addEventListener("click", async () => {
      if (!await askConfirm(`Удалить отчёт ${detail.public_id} («${detail.title}»)? Действие необратимо.`)) return;
      const btn = sheet.querySelector("#btn-delete-report");
      btn.disabled = true;
      btn.textContent = "Удаляем…";
      try {
        const res = await apiPost(`/report/${publicId}/delete`, {});
        if (res.deleted) {
          toast("Отчёт удалён.");
          overlay.remove();
          await loadReports();
          } else if (res.pending_approval) {
          toast("Запрос на удаление отправлен владельцу.");
          overlay.remove();
        } else {
          toast("Не удалось удалить.", "error");
          btn.disabled = false;
          btn.textContent = "Удалить отчёт";
        }
      } catch (e) {
        toast(`Не удалось удалить: ${e.message}`, "error");
        btn.disabled = false;
        btn.textContent = "Удалить отчёт";
      }
    });

    function renderPipelineDraft() {
      const host = sheet.querySelector("#pipeline-draft-list");
      if (!host) return;
      host.innerHTML = pipelineDraft.length
        ? `<div class="chip-row" style="margin-bottom:8px;">${pipelineDraft.map((s, i) =>
            `<span class="chip">${i + 1}. ${esc(s.role)}${s.name ? ` — ${esc(s.name)}` : ""} <button class="icon-btn" data-remove-step="${i}" style="padding:0 2px; border:none;">✕</button></span>`
          ).join("")}</div>`
        : `<div class="no-assignee">Пока пусто — добавьте первый этап</div>`;
      host.querySelectorAll("[data-remove-step]").forEach(btn => {
        btn.addEventListener("click", () => {
          pipelineDraft.splice(parseInt(btn.dataset.removeStep, 10), 1);
          renderPipelineDraft();
        });
      });
    }
    if (canEdit) renderPipelineDraft();
    enhanceSelects(sheet, "select.people-pick");

    if (canEdit) sheet.querySelector("#pipeline-add-step").addEventListener("click", () => {
      const roleSel = sheet.querySelector("#pipeline-role-pick");
      const userSel = sheet.querySelector("#pipeline-user-pick");
      const role = roleSel.value;
      if (!role) { toast("Выберите роль.", "error"); return; }
      const telegram_id = userSel.value ? Number(userSel.value) : null;
      const name = telegram_id ? userSel.options[userSel.selectedIndex].textContent : null;
      pipelineDraft.push({ role, telegram_id, name });
      roleSel.value = "";
      userSel.value = "";
      renderPipelineDraft();
    });
    if (canEdit) sheet.querySelector("#btn-pipeline-save").addEventListener("click", async () => {
      try {
        await apiPost(`/report/${publicId}/pipeline`, { steps: pipelineDraft.map(s => ({ role: s.role, telegram_id: s.telegram_id })), parallel: !!sheet.querySelector("#pipeline-parallel")?.checked });
        toast(pipelineDraft.length ? "Пайплайн сохранён." : "Пайплайн снят.");
        pipeEdit = null;
        await render();
      } catch (e) { toast(`Не удалось сохранить пайплайн: ${e.message}`, "error"); }
    });
    const clearBtn = sheet.querySelector("#btn-pipeline-clear");
    if (clearBtn && canEdit) clearBtn.addEventListener("click", async () => {
      if (!await askConfirm("Снять пайплайн с отчёта?")) return;
      try {
        await apiPost(`/report/${publicId}/pipeline`, { steps: [] });
        toast("Пайплайн снят.");
        pipeEdit = null;
        await render();
      } catch (e) { toast(`Не удалось снять пайплайн: ${e.message}`, "error"); }
    });
    sheet.querySelectorAll("[data-pipe-submit], [data-pipe-undo]").forEach(b => b.addEventListener("click", async () => {
      const undo = b.hasAttribute("data-pipe-undo");
      const index = Number(undo ? b.dataset.pipeUndo : b.dataset.pipeSubmit);
      b.disabled = true;
      try {
        const res = await apiPost(`/report/${publicId}/pipeline/submit`, { index, undo });
        toast(undo ? "Отметка снята." : res.advanced ? `Все сдали — этап передан дальше: ${res.role}.` : res.complete ? "Все сдали — пайплайн пройден." : res.left ? `Отмечено. Ждём ещё: ${res.left}.` : "Отмечено.", "success");
        await render();
      } catch (e) { toast(`Не удалось отметить: ${e.message}`, "error"); b.disabled = false; }
    }));
    sheet.querySelectorAll("[data-pipe-remind]").forEach(b => b.addEventListener("click", async () => {
      b.disabled = true;
      try {
        await apiPost(`/report/${publicId}/remind`, { telegram_id: Number(b.dataset.pipeRemind), role: b.dataset.role });
        b.textContent = "напомнили ✓";
        toast("Напоминание отправлено в Telegram.", "success");
      } catch (e) { toast(`Не удалось напомнить: ${e.message}`, "error"); b.disabled = false; }
    }));
    const dueEls = sheet.querySelectorAll("[data-due-tid]");
    if (dueEls.length) {
      const paintDue = personal => dueEls.forEach(el => {
        const own = personal[el.dataset.dueTid];
        el.textContent = "";
        el.classList.remove("late");
        if (own === "-") return;
        const raw = own || detail.deadline;
        const m = String(raw || "").match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2}))?/);
        if (!m) return;
        const endMs = Date.parse(`${m[1]}-${m[2]}-${m[3]}T${m[4] ? `${m[4]}:${m[5]}:00` : "23:59:59"}+03:00`);
        const days = Math.floor((Date.now() - endMs) / 86400000);
        if (Date.now() > endMs) {
          el.textContent = days >= 1 ? `просрочено ${days} дн.` : "просрочено";
          el.classList.add("late");
        } else el.textContent = `до ${m[3]}.${m[2]}`;
        if (own) el.title = "Личный срок";
      });
      paintDue({});
      if (state.isAdmin) apiGet(`/report/${publicId}/personal-deadlines`).then(r => paintDue(r.items || {})).catch(() => {});
    }
    const advanceBtn = sheet.querySelector("#btn-pipeline-advance");
    if (advanceBtn && (canEdit || detail.can_advance)) advanceBtn.addEventListener("click", async () => {
      const userSel = sheet.querySelector("#pipeline-next-user");
      const waiting = Number(advanceBtn.dataset.waiting || 0);
      if (waiting && !(await askConfirm(`Ещё не сдали: ${waiting}. Передать этап дальше всё равно?`, { yes: "Передать" }))) return;
      advanceBtn.disabled = true;
      try {
        const nextUser = userSel && userSel.value ? Number(userSel.value) : null;
        const res = await apiPost(`/report/${publicId}/pipeline/advance`, { telegram_id: nextUser });
        if (res.advanced) { toast(`Передано: ${res.role}.`); await render(); }
        else { toast(res.detail || "Не удалось передать.", "error"); advanceBtn.disabled = false; }
      } catch (e) { toast(`Не удалось передать этап: ${e.message}`, "error"); advanceBtn.disabled = false; }
    });
    sheet.querySelector("#checklist-new")?.addEventListener("keydown", e => {
      if (e.key === "Enter" && !e.isComposing) { e.preventDefault(); sheet.querySelector("#checklist-add")?.click(); }
    });
    sheet.querySelector("#checklist-add")?.addEventListener("click", async () => {
      const input = sheet.querySelector("#checklist-new");
      const text = input.value.trim();
      if (!text) return;
      try {
        await apiPost(`/report/${publicId}/checklist`, { text });
        await render();
      } catch (e) { toast(`Не удалось добавить пункт: ${e.message}`, "error"); }
    });
    const notesSortBtn = sheet.querySelector("#notes-sort");
    if (notesSortBtn) notesSortBtn.addEventListener("click", async () => {
      notesByTime = !notesByTime;
      await render();
    });
    wireAttachments(sheet);
    const setNoteFile = file => {
      if (file && tooBig(file)) return;
      pendingNoteFile = file;
      const pending = sheet.querySelector("#note-pending");
      if (pending) renderPending(pending, file, () => setNoteFile(null));
    };
    if (canEdit) renderPending(sheet.querySelector("#note-pending"), pendingNoteFile, () => setNoteFile(null));
    sheet.querySelector("#note-attach")?.addEventListener("click", async () => {
      const file = await pickFile("image/*");
      if (file) setNoteFile(file);
    });
    sheet.querySelector("#note-new")?.addEventListener("paste", e => {
      const file = pastedFile(e);
      if (file) { e.preventDefault(); setNoteFile(file); }
    });
    sheet.querySelectorAll("[data-raw-dl]").forEach(btn => btn.addEventListener("click", () => {
      const path = btn.dataset.rawId
        ? `report/${publicId}/raws/files/${btn.dataset.rawId}/file`
        : btn.dataset.rawLegacy === "1"
          ? `report/${publicId}/raws/legacy/${btn.dataset.rawDl}/${btn.dataset.rawCharacter}/file`
          : `report/${publicId}/raws/${btn.dataset.rawDl}/file`;
      downloadAttachment(path, btn.dataset.rawName, btn);
    }));
    sheet.querySelectorAll("[data-raw-delete]").forEach(btn => btn.addEventListener("click", async () => {
      const label = btn.dataset.fileName || "файл";
      const lid = trashWobble(btn);
      if (!await askConfirm(`Удалить «${label}» из отчёта?`)) { lid(); return; }
      btn.disabled = true;
      const path = btn.dataset.rawId
        ? `/report/${publicId}/raws/files/${btn.dataset.rawId}/delete`
        : `/report/${publicId}/raws/legacy/${btn.dataset.rawKind}/${btn.dataset.rawCharacter}/delete`;
      try {
        await apiPost(path, {});
        await collapseRow(btn.closest(".raw-row"));
        toast("Файл удалён.", "success");
        await render();
      } catch (err) {
        toast(`Не удалось удалить файл: ${err.message}`, "error");
        btn.disabled = false;
      }
    }));
    sheet.querySelectorAll("[data-source-delete]").forEach(btn => btn.addEventListener("click", async () => {
      const label = btn.dataset.fileName || "исходник";
      const lid = trashWobble(btn);
      if (!await askConfirm(`Удалить общий исходник «${label}» для этой серии?`)) { lid(); return; }
      btn.disabled = true;
      try {
        await apiPost(`/report/${publicId}/sources/files/${btn.dataset.sourceDelete}/delete`, {});
        await collapseRow(btn.closest(".raw-row"));
        toast("Исходник удалён.", "success");
        await render();
      } catch (err) {
        toast(`Не удалось удалить исходник: ${err.message}`, "error");
        btn.disabled = false;
      }
    }));
    sheet.querySelector("#report-file-add")?.addEventListener("click", async e => {
      const btn = e.currentTarget;
      const filesToAdd = await pickFiles("*/*");
      if (!filesToAdd.length) return;
      btn.disabled = true;
      let uploaded = 0;
      let failure = null;
      const live = liveStart(publicId, "upload", filesToAdd[0].name);
      for (const [i, file] of filesToAdd.entries()) {
        live.update(filesToAdd.length > 1 ? `${file.name} (${i + 1} из ${filesToAdd.length})` : file.name, filesToAdd.length > 1 ? i / filesToAdd.length : null);
        try {
          await apiUpload(`/report/${publicId}/files/upload`, file);
          uploaded += 1;
        } catch (err) {
          failure = `${file.name}: ${err.message}`;
          break;
        }
      }
      live.end();
      await render();
      if (failure) toast(uploaded ? `Добавлено ${uploaded} из ${filesToAdd.length}. Не загрузился файл ${failure}` : `Не удалось загрузить: ${failure}`, "error");
      else toast(`Добавлено файлов: ${uploaded}.`, "success");
    });
    sheet.querySelector("#report-post")?.addEventListener("click", () => {
      import("./channel-post.js").then(m => m.openChannelPostSheet());
    });
    sheet.querySelector("#report-watermark")?.addEventListener("click", () => (detail.title_id
      ? openTitleAdminDetail(detail.title_id, undefined, "watermark")
      : import("./watermark-editor.js").then(m => m.openStudioWatermark())));
    if (sheet.querySelector("#report-assemble")) startAssemblyWatch(publicId, overlay, false);
    startLiveWatch(publicId, overlay);
    const startNyaa = async () => {
      let query = String(detail.title || "").split(/\s[—–-]\s/)[0].trim();
      const episode = (String(detail.title || "").match(/(?:Серия|серия|Episode|EP)\s*(\d+)/) || [])[1];
      try {
        if (detail.title_id) {
          const plan = await apiGet(`/titles/${detail.title_id}/work-plan`);
          if (plan && plan.nyaa_query_default) query = plan.nyaa_query_default;
        }
      } catch (_) { }
      if (episode) query = `${query} ${String(episode).padStart(2, "0")}`.trim();
      const { openNyaaForReport } = await import("./nyaa.js");
      overlay.remove();
      openNyaaForReport(publicId, query);
    };
    sheet.querySelector("#report-nyaa")?.addEventListener("click", () => dangerZoneWarning(startNyaa));
    sheet.querySelector("#report-assemble")?.addEventListener("click", async e => {
      const btn = e.currentTarget;
      btn.disabled = true;
      try {
        const { openAssembleDialog } = await import("./assemble-dialog.js");
        const started = await openAssembleDialog(publicId, {
          label: (() => { const p = seriesParts(detail); return [p.name, p.ep].filter(Boolean).join(" · "); })(),
          titleId: detail.title_id,
          episode: Number(detail.episode) || Number((seriesParts(detail).ep.match(/\d+/) || [])[0]) || null,
          pipeline: detail.pipeline || [],
        });
        if (!started) return;
        track("action", started.local ? "assemble.start_local" : "assemble.start_server", publicId);
        if (started.local) {
          const { runLocalRender } = await import("./local-render.js");
          runLocalRender(publicId, started.selection, overlay, () => startAssemblyWatch(publicId, overlay, true, "", !!started.post));
          return;
        }
        toast(started === "post" ? "Сборка запущена — по готовности откроется редактор поста." : "Сборка запущена — ход виден в карточке ниже.", "success");
        startAssemblyWatch(publicId, overlay, true, "", started === "post");
      } catch (err) {
        toast(`Не удалось запустить сборку: ${err.message}`, "error");
      } finally {
        btn.disabled = false;
      }
    });
    sheet.querySelectorAll("[data-raw-add]").forEach(btn => btn.addEventListener("click", async () => {
      const kind = btn.dataset.rawAdd;
      const filesToAdd = await pickFiles("*/*");
      if (!filesToAdd.length) return;
      btn.disabled = true;
      let uploaded = 0;
      let failure = null;
      for (const file of filesToAdd) {
        try {
          await apiUpload(`/report/${publicId}/raws/${kind}`, file);
          uploaded += 1;
        } catch (e) {
          failure = `${file.name}: ${e.message}`;
          break;
        }
      }
      await render();
      if (failure) toast(uploaded ? `Добавлено ${uploaded} из ${filesToAdd.length}. Не загрузился файл ${failure}` : `Не удалось загрузить: ${failure}`, "error");
      else toast(`Добавлено файлов: ${uploaded}.`, "success");
    }));
    sheet.querySelectorAll("[data-source-dl]").forEach(btn => btn.addEventListener("click", () => {
      downloadAttachment(`report/${publicId}/sources/files/${btn.dataset.sourceDl}/file`, btn.dataset.sourceName, btn);
    }));
    sheet.querySelectorAll("[data-source-add]").forEach(btn => btn.addEventListener("click", async () => {
      const kind = btn.dataset.sourceAdd;
      const filesToAdd = await pickFiles("*/*");
      if (!filesToAdd.length) return;
      btn.disabled = true;
      let uploaded = 0;
      let failure = null;
      for (const file of filesToAdd) {
        try {
          await apiUpload(`/report/${publicId}/sources/${kind}`, file);
          uploaded += 1;
        } catch (e) {
          failure = `${file.name}: ${e.message}`;
          break;
        }
      }
      await render();
      if (failure) toast(uploaded ? `Добавлено ${uploaded} из ${filesToAdd.length}. Не загрузился файл ${failure}` : `Не удалось загрузить: ${failure}`, "error");
      else toast(`Добавлено файлов: ${uploaded}.`, "success");
    }));
    if (noteDraft) {
      const ta = sheet.querySelector("#note-new");
      const timeInput = sheet.querySelector("#note-time");
      if (ta) {
        ta.value = noteDraft.text;
        if (timeInput) timeInput.value = noteDraft.time;
        if (noteDraft.focused) {
          ta.focus({ preventScroll: true });
          ta.setSelectionRange(noteDraft.caret ?? ta.value.length, noteDraft.caret ?? ta.value.length);
        }
      }
    }
    async function addNote() {
      const ta = sheet.querySelector("#note-new");
      const timeInput = sheet.querySelector("#note-time");
      const text = ta.value.trim();
      const file = pendingNoteFile;
      if (!text && !file) {
        toast("Напишите текст заметки.", "error");
        ta.focus();
        return;
      }
      const seconds = secondsFromTimeInput(timeInput.value);
      if (seconds === null) {
        toast("Время — в формате 04:12 или 1:02:03.", "error");
        timeInput.focus();
        return;
      }
      const payload = timeInput.value.trim() ? noteTimePrefix(seconds) + text : text;
      try {
        if (file) await apiUpload(`/report/${publicId}/notes/attach`, file, { text: payload });
        else await apiPost(`/report/${publicId}/notes`, replyTo ? { text: payload, parent_id: replyTo.id } : { text: payload });
        pendingNoteFile = null;
        replyTo = null;
        ta.value = "";
        timeInput.value = "";
        await render();
      } catch (e) { toast(`Не удалось добавить заметку: ${e.message}`, "error"); }
    }
    sheet.querySelector("#note-add")?.addEventListener("click", addNote);
    const noteTa = sheet.querySelector("#note-new");
    if (noteTa) {
      const grow = () => { noteTa.style.height = "auto"; noteTa.style.height = `${Math.min(noteTa.scrollHeight, 220)}px`; };
      noteTa.addEventListener("input", grow);
      requestAnimationFrame(grow);
    }
    sheet.querySelector("#note-reply-cancel")?.addEventListener("click", () => { replyTo = null; render(); });
    sheet.querySelector("#notes-list")?.addEventListener("click", async e => {
      const tc = e.target.closest("[data-seek]");
      if (tc) {
        const sec = Number(tc.dataset.seek);
        if (!player) sheet.querySelector("[data-play-file]")?.click();
        if (player) { player.seekTo(Math.max(0, sec - 1)); player.el.scrollIntoView({ behavior: "smooth", block: "center" }); }
        else toast("К серии ещё не загружена дорожка — перематывать нечего.");
        return;
      }
      const act = e.target.closest("[data-note-act]");
      if (!act) return;
      const item = act.closest(".note-item");
      const id = Number(item.dataset.noteId);
      const kind = act.dataset.noteAct;
      const n = notes.notes.find(x => x.id === id);
      if (!n) return;
      try {
        if (kind === "reply") {
          replyTo = { id: n.parent_id && noteIds.has(n.parent_id) ? n.parent_id : n.id, author: n.author };
          await render();
          sheet.querySelector("#note-new")?.focus();
        } else if (kind === "resolve") {
          await apiPost(`/report/${publicId}/notes/${id}/resolve`, { resolved: !n.resolved_at });
          await render();
        } else if (kind === "edit") {
          editingNote = id;
          await render();
          const ta = sheet.querySelector(`.note-item[data-note-id="${id}"] .note-edit textarea`);
          if (ta) { ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); }
        } else if (kind === "cancel") {
          editingNote = null;
          await render();
        } else if (kind === "save") {
          const text = item.querySelector(".note-edit textarea").value.trim();
          if (!text) { toast("Пустая заметка — лучше удалите её.", "error"); return; }
          await apiPost(`/report/${publicId}/notes/${id}/edit`, { text });
          editingNote = null;
          await render();
        } else if (kind === "delete") {
          if (!(await askConfirm("Удалить заметку? Её не будет ни здесь, ни в боте. Ответы на неё останутся."))) return;
          await apiPost(`/report/${publicId}/notes/${id}/delete`, {});
          await render();
        }
      } catch (err) { toast(`Не получилось: ${err.message}`, "error"); }
    });
    sheet.querySelectorAll(".note-edit textarea").forEach(ta => ta.addEventListener("keydown", e => {
      if ((e.ctrlKey || e.metaKey) && e.key === "Enter") { e.preventDefault(); ta.closest(".note-item").querySelector('[data-note-act="save"]').click(); }
      else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); ta.closest(".note-item").querySelector('[data-note-act="cancel"]').click(); }
    }));
    sheet.querySelector("#note-new")?.addEventListener("keydown", e => {
      if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
        e.preventDefault();
        addNote();
      }
    });
    sheet.querySelector("#btn-qc-track")?.addEventListener("click", async () => {
      const picked = await pickInputFile([{ name: "Аудио/видео", extensions: QC_EXTENSIONS }]);
      if (!picked) return;
      await runQcAnalysis(picked, { reportId: publicId });
    });
    sheet.querySelectorAll("[data-media-send]").forEach(btn => {
      btn.addEventListener("click", () => openSendFileSheet(publicId, "", btn.dataset.fileName, btn.dataset.mediaSend, btn));
    });
    sheet.querySelectorAll("[data-send-file]").forEach(btn => {
      btn.addEventListener("click", () => openSendFileSheet(publicId, btn.dataset.sendFile, btn.dataset.fileName, "", btn));
    });
    sheet.querySelectorAll("[data-count-lines]").forEach(btn => {
      btn.addEventListener("click", async () => {
        if (!detail.title_id) { toast("Серия не привязана к тайтлу — неоткуда взять персонажей и дабберов.", "error"); return; }
        btn.disabled = true;
        try {
          const [title, users, blob] = await Promise.all([
            apiGet(`/titles/${detail.title_id}`), loadAssignable(),
            apiBlob(btn.dataset.countLines.replace("{id}", publicId)),
          ]);
          const text = decodeSubs(await blob.arrayBuffer());
          const post = canEdit ? async note => { await apiPost(`/report/${publicId}/notes`, { text: note }); await render(); } : null;
          loadAvatars(showDubberLines(title.characters || [], users, { name: btn.dataset.fileName || "subs.ass", text }, post, roster.aliases || {}, latestTally(notes.notes, noteCtx.roster)));
        } catch (err) {
          toast(`Не удалось посчитать реплики: ${err.message || err}`, "error");
        } finally { btn.disabled = false; }
      });
    });
    sheet.querySelectorAll("[data-mark-dubbers]").forEach(btn => {
      btn.addEventListener("click", async () => {
        if (!detail.title_id) { toast("Серия не привязана к тайтлу — неоткуда взять персонажей и дабберов.", "error"); return; }
        btn.disabled = true;
        try {
          const [title, users, blob] = await Promise.all([
            apiGet(`/titles/${detail.title_id}`), loadAssignable(),
            apiBlob(`/report/${publicId}/files/${btn.dataset.markDubbers}/download`),
          ]);
          if (!(title.characters || []).length) { toast("У тайтла нет персонажей — подтяните их в карточке тайтла (Shikimori/AniList).", "error"); return; }
          const text = decodeSubs(await blob.arrayBuffer());
          const attach = can("reports.files") ? async (name, content) => {
            await apiUpload(`/report/${publicId}/files/upload`, new File([content], name, { type: "text/plain" }));
            document.dispatchEvent(new CustomEvent("report-file-uploaded", { detail: { publicId } }));
          } : null;
          await markAssWithDubbers(title.characters, users, { name: btn.dataset.fileName || "subs.ass", text }, attach);
        } catch (err) {
          toast(`Не удалось открыть субтитры: ${err.message || err}`, "error");
        } finally { btn.disabled = false; }
      });
    });
    sheet.querySelectorAll("[data-download-file]").forEach(btn => {
      btn.addEventListener("click", async () => {
        const fileId = btn.dataset.downloadFile;
        const savePath = await pickOutputFile(btn.dataset.fileName);
        if (!savePath) return;
        btn.disabled = true;
        try {
          const ok = await downloadWithCard({ command: "download_report_file", args: { reportId: publicId, fileId }, savePath, name: btn.dataset.fileName || "файл", button: btn });
          if (!ok && await askConfirm(`Не удалось скачать «${btn.dataset.fileName || "файл"}» на компьютер.

Прислать его через бота в Telegram? Бот возьмёт файл из архива.`)) {
            try {
              const res = await apiPost(`/report/${publicId}/files/${fileId}/send`, { to: ["me"] });
              toast(res.sent?.length ? "Бот прислал файл вам в Telegram." : "Бот не смог прислать файл — напишите боту /start.", res.sent?.length ? "success" : "error");
            } catch (err) {
              toast(`Бот не смог прислать файл: ${err.message}`, "error");
            }
          }
        } finally {
          btn.disabled = false;
        }
      });
    });
    sheet.querySelectorAll("[data-delete-file]").forEach(btn => {
      btn.addEventListener("click", async () => {
        const label = btn.dataset.fileName || "файл";
        const lid = trashWobble(btn);
        if (!await askConfirm(`Удалить файл «${label}» из отчёта?`)) { lid(); return; }
        btn.disabled = true;
        try {
          await apiPost(`/report/${publicId}/files/${btn.dataset.deleteFile}/delete`, {});
          await collapseRow(btn.closest(".file-item"));
          toast("Файл удалён.");
          await render();
        } catch (e) {
          toast(`Не удалось удалить файл: ${e.message}`, "error");
          btn.disabled = false;
        }
      });
    });
    const audioFiles = files.files.filter(isAudioFile);
    const playerHost = sheet.querySelector("#rd-player-host");
    if (player && playerHost) {
      playerHost.appendChild(player.el);
      player.setFiles(audioFiles);
      player.setNotes(notes.notes);
      player.refresh();
    }
    sheet.querySelectorAll("[data-play-file]").forEach(btn => {
      btn.addEventListener("click", () => {
        if (!player) {
          player = createPlayer({
            publicId,
            readOnly: !canEdit,
            onAddNote: async (seconds, text) => {
              await apiPost(`/report/${publicId}/notes`, { text: noteTimePrefix(seconds) + text });
              await render();
            },
            onClose: () => { player = null; },
          });
        }
        playerHost.appendChild(player.el);
        player.setFiles(audioFiles);
        player.setNotes(notes.notes);
        player.open(Number(btn.dataset.playFile));
        player.el.scrollIntoView({ behavior: "smooth", block: "start" });
      });
    });
    if (canEdit) sheet.querySelectorAll("[data-qc-file]").forEach(btn => {
      btn.addEventListener("click", async () => {
        const fileId = btn.dataset.qcFile;
        btn.disabled = true;
        btn.classList.add("busy");
        try {
          const res = await apiPost(`/report/${publicId}/files/${fileId}/qc`, {});
          const resultEl = sheet.querySelector(`#qc-result-${fileId}`);
          const result = res.result || {};
          const issues = result.issues || [];
          resultEl.innerHTML = issues.length
            ? issues.map(i => `<div class="qc-finding warn"><span class="tag">${esc(QC_FINDING_LABELS_RU[i.kind] || i.kind || "?")}</span><div><div class="time">${formatRange(i.start, i.end)}</div><div>${esc(i.detail || "")}</div></div></div>`).join("")
            : `<div style="color:var(--s-done); font-size:12px;">✓ Замечаний не найдено</div>`;
          if (result.error) {
            resultEl.innerHTML += `<div style="color:var(--s-stop); font-size:12px; margin-top:6px;">${esc(result.error)}</div>`;
          }
        } catch (e) {
          toast(`AI-проверка не удалась: ${e.message}`, "error");
        } finally {
          btn.disabled = false;
          btn.classList.remove("busy");
        }
      });
    });
  }

  await render();
}

function checklistItemHtml(item, editable = true) {
  return `<div class="checklist-item ${item.done ? "done" : ""}" data-id="${item.id}">
    ${editable ? `<input type="checkbox" ${item.done ? "checked" : ""} tabindex="-1">` : `<span class="rd-check-readonly" aria-label="${item.done ? "Готово" : "Не готово"}">${item.done ? "✓" : "○"}</span>`}
    <span style="flex:1;">${esc(item.text)}</span>
    ${editable ? `<button class="icon-btn" data-checklist-del="${item.id}" title="Удалить">✕</button>` : ""}
  </div>`;
}

const NOTE_INLINE_TC = /(^|[^\w:/.])(\d{1,2}:[0-5]\d(?::[0-5]\d)?)(?![\w:])/g;
const NOTE_INLINE_AT = /(^|[^\w@])@([A-Za-z][A-Za-z0-9_]{3,31})\b/g;
function decorateNote(escapedHtml) {
  return String(escapedHtml).split(/(<a [^>]*>.*?<\/a>)/).map(part => part.startsWith("<a ") ? part : part
    .replace(NOTE_INLINE_TC, (_, pre, tc) => `${pre}<span class="note-time inline" role="button" data-seek="${tc.split(":").reduce((acc, x) => acc * 60 + Number(x), 0)}" title="Перемотать дорожку на ${tc}">${tc}</span>`)
    .replace(NOTE_INLINE_AT, (_, pre, nick) => `${pre}<span class="note-mention" title="упоминание — человеку придёт уведомление">@${nick}</span>`)).join("");
}

const TALLY_RE = /([^\s—–\-:\d,;][^—–\n]*?)\s*[—–-]\s*(\d+)(?=[\s,;]|$)/g;
const TALLY_FILLER_RE = /\s+(?:вместе|хором|все|together)\s*$/i;
const TALLY_JOIN_RE = /\s*(?:[;,/&+]|\s(?:и|and)\s)\s*/i;
function rosterPeople(assignees = [], users = []) {
  const seen = new Map();
  for (const u of [...(assignees || []), ...(users || [])]) {
    const id = String(u.telegram_id || "");
    if (!id || seen.has(id)) continue;
    seen.set(id, { id, name: u.first_name || u.display_name || u.name || u.username || "", names: [u.first_name, u.display_name, u.name, u.username].filter(Boolean) });
  }
  return [...seen.values()];
}
const rosterKey = name => String(name || "").split(/\s+/).filter(Boolean).join(" ").toLowerCase().split("ё").join("е").slice(0, 60);
function rosterMatch(name, roster) {
  if (!roster) return null;
  const key = rosterKey(name);
  const byId = id => roster.people.find(p => p.id === String(id)) || { id: String(id), name: "" };
  const bound = roster.aliases[key];
  if (bound != null) return byId(bound);
  // "Трагик вместе" / "трагик (хором)" — a bound alias as a whole word of the name.
  const words = key.split(/[^a-zа-я0-9_]+/i).filter(Boolean);
  const viaAlias = [...new Set(Object.entries(roster.aliases).filter(([a]) => words.includes(a)).map(([, id]) => String(id)))];
  if (viaAlias.length === 1) return byId(viaAlias[0]);
  const norm = roster.people.map(p => ({ p, ks: p.names.map(rosterKey) }));
  const pick = test => { const hit = norm.filter(({ ks }) => ks.some(test)); return hit.length === 1 ? hit[0].p : null; };
  const prefix = (a, b) => { let i = 0; while (i < a.length && a[i] === b[i]) i++; return i; };
  return pick(k => k === key)
    || pick(k => k.startsWith(key) || key.startsWith(k) && k.length >= 3)
    || pick(k => k.split(/[_\s.-]+/).includes(key))
    || pick(k => prefix(k, key) >= 3);
}

const castArtCache = new Map();
/** telegram_id → images of every character they voice in this title, in the title's order. Cached per title. */
function titleCastArt(titleId) {
  if (!castArtCache.has(titleId)) {
    castArtCache.set(titleId, apiGet(`/titles/${titleId}`).then(t => {
      const art = new Map();
      for (const c of t.characters || []) {
        const tid = c.voiced_by && String(c.voiced_by.telegram_id || "");
        if (tid && c.image_url && !c.image_url.includes("/missing")) art.set(tid, [...(art.get(tid) || []), c.image_url]);
      }
      return art;
    }).catch(() => { castArtCache.delete(titleId); return null; }));
  }
  return castArtCache.get(titleId);
}

/** The episode's roll: an .ass among raws or report files, preferring names with "роли"/"роспись", never "надписи". */
function rollFilePath(publicId, raws, files) {
  const cands = [];
  for (const r of (raws && raws.raws) || []) {
    for (const f of r.files || []) if (ASS_NAME_RE.test(f.name || "")) cands.push({ name: f.name, path: rawFilePath(r.kind, f) });
  }
  for (const f of (files && files.files) || []) {
    if (ASS_NAME_RE.test(f.file_name || "")) cands.push({ name: f.file_name, path: `/report/{id}/files/${f.id}/download` });
  }
  const ok = cands.filter(c => !SIGNS_NAME_RE.test(c.name));
  const best = ok.find(c => /рол|роспис|role|cast/i.test(c.name)) || ok[0];
  return best ? best.path.replace("{id}", publicId) : null;
}

const rollArtCache = new Map();
/** telegram_id → images of the characters they voice in the roll, most lines first. Cached per roll file. */
function rollArt(publicId, titleId, raws, files, aliases) {
  const path = rollFilePath(publicId, raws, files);
  if (!path) return Promise.resolve(null);
  if (!rollArtCache.has(path)) {
    rollArtCache.set(path, Promise.all([apiGet(`/titles/${titleId}`), loadAssignable(), apiBlob(path)]).then(async ([title, users, blob]) => {
      const r = countDubberLines(decodeSubs(await blob.arrayBuffer()), title.characters || [], users, aliases);
      const art = new Map();
      for (const p of r.people) {
        const urls = p.characters.map(c => c.image_url).filter(u => u && !u.includes("/missing"));
        if (urls.length) art.set(String(p.telegram_id), urls);
      }
      return art.size ? art : null;
    }).catch(() => { rollArtCache.delete(path); return null; }));
  }
  return rollArtCache.get(path);
}

// Newest note that is a tally ("Имя - 12, ..."), names resolved to people for comparing with the file.
function latestTally(list, roster) {
  const note = (list || []).filter(n => tallyHtml(n.text || "")).sort((a, b) => String(b.created_at || "").localeCompare(String(a.created_at || "")))[0];
  if (!note) return null;
  const rows = [...String(note.text).matchAll(TALLY_RE)].map(m => {
    const name = m[1].trim();
    const parts = name.split(TALLY_JOIN_RE).map(x => x.replace(TALLY_FILLER_RE, "").trim()).filter(Boolean);
    const bound = roster && roster.aliases && roster.aliases[rosterKey(name)] != null;
    if (parts.length > 1 && !bound) {
      const ids = parts.map(part => rosterMatch(part, roster)).map(w => (w && w.id ? String(w.id) : ""));
      return { name, n: Number(m[2]), telegram_id: "", group: ids.every(Boolean) ? [...new Set(ids)].sort() : null };
    }
    const who = rosterMatch(name, roster);
    return { name, n: Number(m[2]), telegram_id: who && who.id ? who.id : "" };
  });
  return { author: note.author_name || note.author || "", when: note.created_at ? relTime(note.created_at) : "", rows };
}

function tallyHtml(text, roster = null) {
  const rows = [...String(text).matchAll(TALLY_RE)].map(m => ({ name: m[1].trim(), n: Number(m[2]) }));
  if (rows.length < 2) return null;
  if (String(text).replace(TALLY_RE, "").replace(/[\s,;]/g, "")) return null;
  const max = Math.max(...rows.map(r => r.n)) || 1;
  const sum = rows.reduce((acc, r) => acc + r.n, 0);
  const tile = r => {
    const parts = String(r.name).split(TALLY_JOIN_RE).map(x => x.replace(TALLY_FILLER_RE, "").trim()).filter(Boolean);
    const bound = roster && roster.aliases[rosterKey(r.name)] != null;
    const group = parts.length > 1 && !bound ? parts.map(part => ({ part, who: rosterMatch(part, roster) })) : null;
    const who = group ? (group.every(g => g.who) ? { id: "", name: group.map(g => g.who.name || g.part).join(", ") } : null) : rosterMatch(r.name, roster);
    const tipLine = (w, label) => w ? `${label}|${(w.names || [w.name]).find(x => x && rosterKey(x) !== rosterKey(label)) || ""}` : `${label}|не узнали${roster && roster.canBind ? " · нажмите" : ""}`;
    const canBind = roster && roster.canBind;
    const bubble = (w, label) => `<span class="avatar-bubble${w ? "" : " unk"}"${w && w.id ? ` data-avatar-for="${esc(w.id)}"` : ""}>${w ? esc(initials(w.name || label)) : "?"}</span>`;
    const avatars = group
      ? `<span class="nt-avs">${(group.length > 3 ? group.slice(0, 2) : group).map(g => bubble(g.who, g.part)).join("")}${group.length > 3 ? `<span class="avatar-bubble nt-more">+${group.length - 2}</span>` : ""}</span>`
      : bubble(who, r.name);
    // Hover the stacked faces → they fan out into a list (bottom = first person), click a row to bind that one.
    const fan = group ? `<div class="nt-fan" style="--n:${group.length}">${group.map((g, i) => {
      const [, sub] = tipLine(g.who, g.part).split("|");
      return `<div class="nt-fan-row${g.who ? "" : " unk"}" style="--i:${i}"${canBind ? ` role="button" tabindex="0" data-roster-bind="${esc(g.part)}"` : ""}>
        <span class="avatar-bubble${g.who ? "" : " unk"}"${g.who && g.who.id ? ` data-avatar-for="${esc(g.who.id)}"` : ""}>${g.who ? esc(initials(g.who.name || g.part)) : "?"}</span>
        <span class="nt-fan-txt"><b>${esc(g.part)}</b>${sub ? `<small>${esc(sub)}</small>` : ""}</span>
      </div>`;
    }).join("")}</div>` : "";
    const bind = group && canBind ? ` role="button" tabindex="0" data-roster-bind="" data-roster-parts="${esc(parts.join("~~"))}" title="Нажмите, чтобы привязать кого-то из них"` : roster && roster.canBind ? ` role="button" tabindex="0" data-roster-bind="${esc(r.name)}" title="${who ? `${esc(who.name || "привязан")} — нажмите, чтобы привязать к другому` : "Не узнали — нажмите, чтобы привязать к человеку"}"` : (who ? ` title="${esc(who.name)}"` : "");
    const artId = who && who.id ? who.id : group ? (group.find(g => g.who && g.who.id && roster.art && roster.art.has(g.who.id)) || {}).who?.id : "";
    const arts = artId && roster && roster.art ? roster.art.get(String(artId)) || [] : [];
    return `<div class="nt-tile${who ? "" : " unknown"}${group ? " group" : ""}${arts.length ? " art" : ""}"${bind}>${artSlidesHtml(arts.map(imgProxy))}
      ${avatars}${fan}
      <span class="nt-name" title="${esc(r.name)}">${esc(group ? parts.join(", ") : r.name)}</span>
      ${!group && who && who.id ? voiceSlotHtml(who.id, { mini: true }) : ""}
      <b>${r.n}</b>
      <small>${Math.round(r.n / sum * 100)}%</small>
      <span class="nt-bar"><i style="width:${(r.n / max * 100).toFixed(1)}%"></i></span>
    </div>`;
  };
  return `<div class="note-tally tiles">${rows.map(tile).join("")}<div class="nt-sum">всего ${sum}</div></div>`;
}

function bindChoices(people) {
  const team = new Set((state.users || []).map(u => String(u.telegram_id)));
  return team.size ? people.filter(p => team.has(p.id)) : people;
}
function rosterPartsDialog(parts, people, onDone) {
  const overlay = openSheet(`<h2>Кого привязать?</h2>
    <p class="sheet-sub">В этой строке несколько человек — выберите одного.</p>
    <div class="rb-list">${parts.map(part => `<button type="button" class="rb-row" data-rp="${esc(part)}">${esc(part)}</button>`).join("")}</div>
    <div class="sheet-actions"><button class="btn" data-close>Отмена</button></div>`);
  const sheet = overlay.querySelector(".sheet");
  sheet.querySelectorAll("[data-rp]").forEach(b => b.addEventListener("click", () => { overlay.remove(); rosterBindDialog(b.dataset.rp, people, onDone); }));
  sheet.querySelector("[data-close]").addEventListener("click", () => overlay.remove());
}

function rosterBindDialog(name, people, onDone) {
  const overlay = openSheet(`<h2>«${esc(name)}» — это кто?</h2>
    <p class="sheet-sub">Привязка запомнится для всех росписей. Реплики будут считаться этому человеку.</p>
    <input class="field-input" id="rb-q" placeholder="Поиск по имени или нику" autocomplete="off">
    <div class="rb-list">${people.map(p => `<button type="button" class="rb-row" data-rb="${esc(p.id)}" data-q="${esc(p.names.join(" ").toLowerCase())}"><span class="avatar-bubble" data-avatar-for="${esc(p.id)}">${esc(initials(p.name))}</span>${esc(p.name)}</button>`).join("")}</div>
    <div class="sheet-actions"><button class="btn ghost" data-rb-clear>Отвязать</button><button class="btn" data-close>Отмена</button></div>`);
  const sheet = overlay.querySelector(".sheet");
  loadAvatars(sheet);
  const save = async telegramId => {
    try {
      await apiPost("/roster/alias", { name, telegram_id: telegramId });
      overlay.remove();
      onDone();
    } catch (e) { toast(`Не удалось привязать: ${e.message}`, "error"); }
  };
  sheet.querySelector("#rb-q").addEventListener("input", e => {
    const q = e.target.value.trim().toLowerCase();
    sheet.querySelectorAll(".rb-row").forEach(b => { b.hidden = !!q && !b.dataset.q.includes(q); });
  });
  sheet.querySelectorAll("[data-rb]").forEach(b => b.addEventListener("click", () => save(b.dataset.rb)));
  sheet.querySelector("[data-rb-clear]").addEventListener("click", () => save(null));
  sheet.querySelector("[data-close]").addEventListener("click", () => overlay.remove());
  sheet.querySelector("#rb-q").focus();
}

function noteHtml(n, ctx = {}) {
  const t = parseNoteTime(n.text);
  const autoCaption = n.attach && n.text === `📎 ${n.attach.name}`;
  const body = autoCaption ? "" : (t ? t.rest : n.text);
  const who = (state.users || []).find(u => String(u.telegram_id) === String(n.author_telegram_id));
  const role = who && who.roles && who.roles.length ? who.roles.join(", ") : "";
  const mine = n.author_telegram_id && String(n.author_telegram_id) === String(ctx.me);
  const editing = ctx.editing === n.id;
  const tally = body && !editing ? tallyHtml(body, ctx.roster) : null;
  const text = editing
    ? `<div class="note-edit"><textarea rows="2">${esc(n.text)}</textarea><div class="note-edit-act"><button type="button" class="btn ghost" data-note-act="cancel">Отмена</button><button type="button" class="btn" data-note-act="save">Сохранить</button></div></div>`
    : tally || (body ? `<span class="note-text">${decorateNote(linkifyProject(esc(body)))}</span>` : "");
  const canDelete = n.can_delete !== undefined ? !!n.can_delete : (ctx.canEdit && (mine || ctx.owner));
  const acts = !editing && (ctx.canEdit || canDelete) ? `<span class="note-acts">
      ${ctx.canEdit ? `<button type="button" data-note-act="reply">Ответить</button>
      ${n.parent_id ? "" : `<button type="button" data-note-act="resolve" title="${n.resolved_at ? "Вернуть в открытые правки" : "Отметить правку исправленной"}">${n.resolved_at ? "Вернуть" : "✓ Исправлено"}</button>`}
      ${mine || ctx.owner ? `<button type="button" data-note-act="edit">Изменить</button>` : ""}` : ""}
      ${canDelete ? `<button type="button" class="danger" data-note-act="delete">Удалить</button>` : ""}
    </span>` : "";
  return `<div class="note-item${t ? " timed" : ""}${n.resolved_at ? " resolved" : ""}${n.parent_id ? " reply" : ""}" data-note-id="${n.id}">
    <div class="meta">
      <span class="avatar-bubble note-av"${n.author_telegram_id ? ` data-avatar-for="${esc(n.author_telegram_id)}"` : ""}>${esc(initials(n.author || "?"))}</span>
      <b class="note-author">${esc(n.author)}</b>${role ? `<span class="note-role">${esc(role)}</span>` : ""}
      <time title="${esc(formatWhen(n.created_at))}">${esc(relTime(n.created_at))}</time>${n.edited_at ? `<span class="note-edited" title="${esc(formatWhen(n.edited_at))}">· изменено</span>` : ""}
      ${n.resolved_at ? `<span class="note-res" title="${esc(formatWhen(n.resolved_at))}">✓ исправлено${n.resolved_by ? ` · ${esc(n.resolved_by)}` : ""}</span>` : ""}
      ${acts}
    </div>
    <div class="note-body">
      ${t ? `<button type="button" class="note-time" data-seek="${t.seconds}" title="Перемотать дорожку на ${esc(t.label)}">${esc(t.label)}</button>` : ""}
      ${text}
    </div>
    ${n.attach ? `<div class="note-att">${attachHtml(n.attach)}</div>` : ""}
  </div>`;
}

function pipelineAdvanceHtml(pipeline, assignable, canEdit = true, canAdvance = false, assignees = []) {
  if (!pipeline || !pipeline.length) return "";
  if (!canEdit && !canAdvance) return "";
  const curIdxs = pipeline.map((s, i) => (s.current ? i : -1)).filter(i => i !== -1);
  if (!curIdxs.length) return "";
  const lastCur = curIdxs[curIdxs.length - 1];
  if (lastCur >= pipeline.length - 1) return "";
  const shown = new Map((assignees || []).map(a => [String(a.telegram_id), a.first_name || a.username || ""]));
  const nameOf = s => (s.telegram_id && shown.get(String(s.telegram_id))) || s.user_name || "";
  const waiting = curIdxs.filter(i => !pipeline[i].submitted_at);
  const who = (waiting.length ? waiting : curIdxs).map(i => `<b>${esc(nameOf(pipeline[i]) || pipeline[i].role)}</b>`).join(", ");
  const next = pipeline[lastCur + 1];
  const picker = canEdit
    ? `<select id="pipeline-next-user" class="field-input people-pick">${userOptionsHtml(assignable, next.telegram_id || null)}</select>`
    : next.telegram_id ? `<b>${esc(nameOf(next))}</b>` : "";
  const many = curIdxs.length > 1;
  const label = !waiting.length ? (many ? "Все сдали — передать дальше" : "Передать дальше")
    : many ? `Передать дальше · сдали ${curIdxs.length - waiting.length} из ${curIdxs.length}` : "Передать дальше без отметки о сдаче";
  return `<div class="rd-pass">
      <span>${waiting.length ? `Ждём: ${who}.` : `Сдано: ${who}.`} Дальше — <b>${esc(next.role)}</b>${next.telegram_id ? "" : " (никто не выбран)"}:</span>
      ${picker}
      <button class="btn ${waiting.length ? "ghost" : "primary"}" id="btn-pipeline-advance" data-waiting="${waiting.length}">${esc(label)}</button>
    </div>`;
}

const STATUS_PATH = [["draft", "Черновик"], ["review", "Озвучка"], ["working", "В работе"], ["completed", "Готово"]];

function pipelineGroups(pipeline, parallel) {
  const key = role => { const k = String(role || "").trim().toLowerCase().split("ё").join("е"); return k.startsWith("даббер") ? "даббер" : k; };
  const groups = [];
  pipeline.forEach((s, i) => {
    const last = groups[groups.length - 1];
    if (last && (parallel || key(pipeline[last[0]].role) === key(s.role))) last.push(i);
    else groups.push([i]);
  });
  return groups;
}

function submittedWhen(at) {
  const d = new Date(String(at).replace(" ", "T") + "Z");
  if (Number.isNaN(d.getTime())) return "";
  const time = d.toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" });
  return d.toDateString() === new Date().toDateString() ? time : `${d.toLocaleDateString("ru-RU", { day: "numeric", month: "short" })} ${time}`;
}

const fmtDay = v => { const m = String(v || "").match(/^(\d{4})-(\d{2})-(\d{2})(?: (\d{2}:\d{2}))?/); return m ? `${m[3]}.${m[2]}${m[4] ? ` ${m[4]}` : ""}` : String(v || ""); };

export function personalDeadlineDialog(publicId, tid, name, current, onDone) {
  const m = String(current && current !== "-" ? current : "").match(/^(\d{4}-\d{2}-\d{2})(?: (\d{2}:\d{2}))?/);
  const overlay = openSheet(`
    <h2>Срок для ${esc(name || "исполнителя")}</h2>
    <p class="ar-hint" style="margin-top:0;">Меняется только у этого человека. Общий срок отчёта и остальные исполнители остаются как есть.</p>
    <div class="row deadline-fields">
      <label class="deadline-field">Дата<input type="date" id="pd-date" value="${esc(m?.[1] || "")}"></label>
      <label class="deadline-field">Время (МСК)<input type="time" id="pd-time" value="${esc(m?.[2] || "")}" step="60"></label>
    </div>
    <div class="sheet-actions">
      ${current ? `<button class="btn ghost" id="pd-reset">Как у отчёта</button>` : ""}
      <button class="btn ghost" id="pd-waive">Снять просрочку</button>
      <button class="btn ghost" data-close>Отмена</button>
      <button class="btn primary" id="pd-save">Сохранить срок</button>
    </div>`);
  const send = async (deadline, msg) => {
    try {
      await apiPost(`/report/${publicId}/personal-deadline`, { telegram_id: Number(tid), deadline });
      toast(msg, "success");
      overlay.remove();
      if (onDone) await onDone();
    } catch (e) { toast(`Не удалось изменить срок: ${e.message}`, "error"); }
  };
  overlay.querySelector("[data-close]").addEventListener("click", () => overlay.remove());
  overlay.querySelector("#pd-waive").addEventListener("click", () => send("-", `Просрочка снята: ${name}. У остальных срок прежний.`));
  overlay.querySelector("#pd-reset")?.addEventListener("click", () => send(null, `${name}: срок снова как у отчёта.`));
  overlay.querySelector("#pd-save").addEventListener("click", () => {
    const d = overlay.querySelector("#pd-date").value;
    const t = overlay.querySelector("#pd-time").value;
    if (!d) { toast("Выберите дату.", "info"); return; }
    send(t ? `${d} ${t}` : d, `${name}: свой срок ${fmtDay(t ? `${d} ${t}` : d)}.`);
  });
}

function pipelineEntryActs(s, i, canManage) {
  const inStage = s.current || s.submitted_at;
  if (!inStage) return "";
  const extra = !s.submitted_at && s.current ? `<span class="rd-tl-due" data-due-tid="${esc(s.telegram_id || "")}"></span>${canManage && s.telegram_id && !s.mine ? `<button type="button" class="pf-link rd-tl-remind" data-pipe-remind="${esc(s.telegram_id)}" data-role="${esc(s.role || "")}">напомнить</button>` : ""}` : "";
  if (s.submitted_at) {
    const undo = s.mine || canManage ? `<button type="button" class="pf-link rd-tl-undo" data-pipe-undo="${i}">снять</button>` : "";
    return `<div class="rd-tl-ok">✓ Сдано · ${esc(submittedWhen(s.submitted_at))}${s.submitted_by && s.submitted_by !== s.user_name ? ` · кто отметил: ${esc(s.submitted_by)}` : ""} ${undo}</div>`;
  }
  if (s.mine) return `<div class="rd-tl-acts">${extra}<button type="button" class="btn primary rd-tl-sub" data-pipe-submit="${i}">Отметить сдачу</button></div>`;
  return extra || canManage ? `<div class="rd-tl-acts">${extra}${canManage ? `<button type="button" class="pf-link rd-tl-mark" data-pipe-submit="${i}">отметить сдачу</button>` : ""}</div>` : "";
}

function pipelineTimelineHtml(pipeline, parallel = false, canManage = false, assignees = []) {
  const shown = new Map((assignees || []).map(a => [String(a.telegram_id), a.first_name || a.username || ""]));
  const who = s => {
    const name = (s.telegram_id && shown.get(String(s.telegram_id))) || s.user_name;
    if (!name) return "не выбран";
    return name !== s.user_name && s.user_name ? `<span title="${esc(s.user_name)}">${esc(name)}</span>` : esc(name);
  };
  const plain = s => (s.telegram_id && shown.get(String(s.telegram_id))) || s.user_name || "";
  const avatar = s => `<span class="avatar-bubble"${s.telegram_id ? ` data-avatar-for="${esc(s.telegram_id)}"` : ""}>${esc(initials(plain(s) || "?"))}</span>`;
  const groups = pipelineGroups(pipeline, parallel);
  const curGroup = groups.findIndex(g => g.some(i => pipeline[i].current));
  const at = curGroup !== -1 ? curGroup : groups.filter(g => g.every(i => pipeline[i].done)).length;
  const p = groups.length > 1 ? Math.min(at, groups.length - 1) / (groups.length - 1) : 0;
  return `<div class="rd-timeline" style="--n:${groups.length};--p:${p}">${groups.map((g, gi) => {
    const done = g.every(i => pipeline[i].done);
    const cur = g.some(i => pipeline[i].current);
    const marked = g.filter(i => pipeline[i].submitted_at).length;
    return `
    <div class="rd-tl${done ? " done" : ""}${cur ? " cur" : ""}">
      <span class="rd-tl-dot">${done ? `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>` : gi + 1}</span>
      <div class="rd-tl-ents${g.length > 1 ? " many" : ""}">${g.map(i => `<div class="rd-tl-ent${pipeline[i].submitted_at ? " sub" : ""}">${avatar(pipeline[i])}<div class="rd-tl-p">${who(pipeline[i])}</div><div class="rd-tl-t">${esc(pipeline[i].role)}</div>${pipelineEntryActs(pipeline[i], i, canManage)}</div>`).join("")}</div>
      ${g.length > 1 ? `<div class="rd-tl-par">одновременно${(cur || marked) && groups.length > 1 ? ` · сдали ${marked} из ${g.length}<span class="rd-tl-bar"><i style="width:${Math.round(marked / g.length * 100)}%"></i></span>` : ""}</div>` : ""}
    </div>`;
  }).join("")}</div>`;
}


async function fillLogPanel(panel, publicId, kind) {
  if (panel.dataset.loaded) return;
  panel.dataset.loaded = "1";
  panel.innerHTML = dialogSkeletonHtml(4);
  let res;
  try {
    res = await apiGet(`/report/${publicId}/${kind}`, { offset: 0, page_size: kind === "notifications" ? 100 : 20 });
  } catch (e) {
    panel.innerHTML = `<div class="no-assignee">Не удалось загрузить: ${esc(e.message)}</div>`;
    delete panel.dataset.loaded;
    return;
  }
  const evs = res.events || [];
  if (kind === "notifications") { renderNotifications(panel, publicId, res); return; }
  panel.innerHTML = `<div class="pf-acts">${evs.map(ev => `
    <div class="pf-act"><i></i><div>
      <div class="a">${kind === "history" ? esc(ev.new_status_label || "") + (ev.comment ? ` <span>· ${esc(ev.comment)}</span>` : "") : esc(actionLabel(ev.action)) + (ev.detail ? ` <span>· ${esc(ev.detail)}</span>` : "")}</div>
      <div class="m">${[ev.actor || "бот", formatWhen(ev.created_at)].filter(Boolean).map(esc).join(" · ")}</div>
    </div></div>`).join("") || `<div class="pf-quiet">Пока пусто</div>`}</div>
    ${res.has_more ? `<button class="pf-link" data-log-more style="margin-top:10px;">показать всё →</button>` : ""}`;
  panel.querySelector("[data-log-more]")?.addEventListener("click", () => openReportLogSheet(publicId, kind));
}

function renderNotifications(panel, publicId, res) {
  const evs = res.events || [];
  const sorted = [...evs.filter(ev => !ev.ok), ...evs.filter(ev => ev.ok)];
  panel.innerHTML = `${res.total ? `<div class="rd-nt-sum"><span class="ok">✓ доставлено ${res.total - res.failed}</span>${res.failed ? `<span class="bad">✗ не доставлено ${res.failed}</span>` : ""}</div>` : ""}
    <div class="rd-nt">${sorted.map(ev => `
    <div class="rd-nt-row ${ev.ok ? "ok" : "bad"}"><i aria-hidden="true">${ev.ok ? "✓" : "✗"}</i><div>
      <div class="a">${esc(ev.title || "Уведомление")}</div>
      <div class="m">${ev.to ? `→ ${esc(ev.to)}` : "→ никому"}${ev.ok ? " · доставлено" : ` · <b>${esc(ev.error || "не доставлено")}</b>`}</div>
      <div class="t">${esc(formatWhen(ev.created_at))}${ev.source ? ` · через ${esc(ev.source)}` : ""}</div>
    </div></div>`).join("") || `<div class="pf-quiet">Уведомлений по этому отчёту ещё не было. Они появятся здесь, когда кто-то сменит статус, загрузит файл, оставит заметку или подойдёт срок.</div>`}</div>
    ${res.has_more ? `<button class="pf-link" data-nt-more style="margin-top:10px;">показать ещё →</button>` : ""}`;
  panel.querySelector("[data-nt-more]")?.addEventListener("click", async e => {
    e.currentTarget.disabled = true;
    try {
      const more = await apiGet(`/report/${publicId}/notifications`, { offset: evs.length, page_size: 100 });
      renderNotifications(panel, publicId, { ...more, events: evs.concat(more.events || []) });
    } catch (err) { toast(`Не удалось загрузить: ${err.message}`, "error"); e.currentTarget.disabled = false; }
  });
}


function productionHtml(detail, fileList, pipeInner = "", rawSubs = 0) {
  if (!can("reports.assemble") && !can("reports.files")) return "";
  const list = fileList || [];
  const { hasFinal, hasVideo, hasSubs: ownSubs, hasAudio } = classifyFiles(list);
  const hasSubs = ownSubs || rawSubs > 0;
  const released = detail.status === "completed";
  const pipe = detail.pipeline || [];
  const pipeDone = pipe.filter(s => s.done || s.submitted_at).length;
  const pipeLeft = pipe.length && !pipe.every(s => s.done) ? `сдали ${pipeDone} из ${pipe.length}` : "";
  const sendFile = [...list].reverse().find(isFinalFile) || [...list].reverse().find(isVideoFile);
  const sendBtn = sendFile ? `<button class="rd-add" data-send-file="${sendFile.id}" data-file-name="${esc(sendFile.file_name || "видео")}" title="Бот перешлёт видео выбранным людям">${iconHtml("mail")}Прислать…</button>` : "";
  const nyaa = can("reports.files") && !detail.dub_only && !hasVideo ? `<button class="rd-add rd-nyaa" id="report-nyaa" title="Сервер скачивает видео целиком — это долго и нагружает канал">${iconHtml("download")}<span>Скачать с Nyaa<small>качает сервер</small></span></button>` : "";
  const missing = [pipeLeft ? "озвучку" : "", !hasVideo ? "видео" : ""].filter(Boolean);
  const ready = hasVideo && !hasFinal && !pipeLeft && (detail.pipeline_roles || []).length;
  const assemble = can("reports.assemble") ? `<button class="rd-add${ready ? " primary" : hasVideo ? "" : " idle"}" id="report-assemble"${missing.length && !hasFinal ? ` title="Ждёт: ${esc(missing.join(" и "))}"` : ""}>${iconHtml("film")}${hasFinal ? "Собрать заново" : "Собрать финал"}</button>` : "";
  const post = can("posts.manage") && hasFinal ? `<button class="rd-add" id="report-post">${iconHtml("megaphone")}Пост в канал</button>` : "";
  const now = detail.dub_only && !hasVideo ? null : productionNow({ hasVideo, hasFinal, pipeLeft, released, hasPipeline: !!(detail.pipeline_roles && detail.pipeline_roles.length), canAssemble: can("reports.assemble"), canPost: can("posts.manage") });
  const nowAttr = now ? (now.act.jump ? `data-rd-jump="${now.act.jump}"` : `data-rd-click="${now.act.click}"`) : "";
  const nowHtml = now ? `<div class="rd-now ${now.tone}">
      <span class="rd-now-ic">${iconHtml(now.tone === "go" ? "checkcircle" : "hourglass")}</span>
      <div class="rd-now-t"><b>${now.title}</b>${now.sub ? `<small>${now.sub}</small>` : ""}</div>
      <button type="button" class="rd-now-go" ${nowAttr}>${now.label}</button>
    </div>` : "";
  const dots = pipe.length ? `<span class="rd-fs-dots">${pipe.map(s => `<i class="${s.done || s.submitted_at ? "on" : ""}" title="${esc((s.user_name || "") + " · " + (s.role || ""))}"></i>`).join("")}</span>` : "";
  const voiceBody = `<div class="rd-fs-lines">
      <span class="${hasSubs ? "ok" : ""}"${!ownSubs && rawSubs ? ` title="Файл субтитров лежит в «Равках и субтитрах» — сборка возьмёт его оттуда"` : ""}>Субтитры ${hasSubs ? (ownSubs ? "✓" : "✓ из равок") : "—"}</span>
      ${pipe.length ? `<span class="${pipeLeft ? "" : "ok"}">Озвучка ${pipeDone}/${pipe.length} ${dots}</span>` : `<span class="${hasAudio ? "ok" : ""}">Звук ${hasAudio ? "✓" : "—"}</span>`}
    </div>`;
  const voiceState = pipeLeft ? "todo" : hasSubs || hasAudio || pipe.length ? "done" : "opt";
  const steps = [
    { title: "Субтитры и звук", state: voiceState, label: voiceState === "opt" ? "необязательно" : "", body: voiceBody, f: pipe.length ? pipeDone / pipe.length : hasSubs || hasAudio ? 1 : 0 },
    { title: "Видео", state: hasVideo ? "done" : pipeLeft ? "wait" : "todo", label: hasFinal ? "финал есть" : hasVideo ? "прикреплено" : pipeLeft ? "после озвучки" : "нужно добавить", body: sendBtn + nyaa, f: hasVideo ? 1 : 0 },
    { title: "Сборка", state: hasFinal ? "done" : hasVideo && !pipeLeft ? "todo" : "wait", label: hasFinal ? "финал собран" : missing.length ? `ждёт ${missing.join(" и ")}` : "можно собирать", body: assemble, f: hasFinal ? 1 : 0 },
    { title: "Пост", state: released ? "done" : hasFinal ? "todo" : "wait", label: released ? "серия выпущена" : hasFinal ? "можно готовить" : "после сборки", body: post, f: released ? 1 : 0 },
  ];
  const cur = released ? -1 : steps.findIndex(x => x.state === "todo");
  const doneCount = steps.filter(x => x.state === "done").length;
  const CHECK = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
  const stepHtml = (x, i) => `<li class="rd-fs ${x.state}${i === cur ? " cur" : ""}" style="--f:${Math.max(0, Math.min(1, x.f)).toFixed(3)}">
      <div class="rd-fs-rail"><span class="rd-fs-n">${x.state === "done" ? CHECK : i + 1}</span>${i < steps.length - 1 ? `<i class="rd-fs-line"></i>` : ""}</div>
      <b>${x.title}</b>
      ${x.label ? `<small>${x.label}</small>` : ""}
      ${x.body ? `<div class="rd-fs-act">${x.body}</div>` : ""}
    </li>`;
  return `<div class="rd-sec rd-prod" id="rd-prod">
    <h3>Производство финала <span class="n">${released ? "серия выпущена" : `готово ${doneCount} из ${steps.length}`}</span></h3>
    ${nowHtml}
    <ol class="rd-flow">${steps.map(stepHtml).join("")}</ol>
    <div id="rd-prod-asm"></div>
    <div id="rd-live" class="rd-live"></div>
    ${pipeInner ? `<div class="rd-pipe">${pipeInner}</div>` : ""}
  </div>`;
}

const ASS_NAME_RE = /\.(ass|ssa)$/i;
const SIGNS_NAME_RE = /надпис|sign/i;
const rawFilePath = (kind, f) => f.id != null && !f.legacy
  ? `/report/{id}/raws/files/${f.id}/file`
  : `/report/{id}/raws/legacy/${kind}/${Number(f.character_id || 0)}/file`;

function rawKindsHtml(kinds, { canAdd, addAttr, dlAttr }) {
  const filled = kinds.filter(k => k.entries.length);
  const empty = kinds.filter(k => !k.entries.length);
  const row = (k, f) => dlAttr === "raw"
    ? `<div class="raw-row">
        <span class="raw-ic">${rawIcon(f.name)}</span>
        <span class="raw-name" title="${esc(f.name || "файл")}">${esc(f.name || "файл")}${f.character_name ? ` · ${esc(f.character_name)}` : (f.character_id ? ` · персонаж #${Number(f.character_id)}` : "")}</span>
        <span class="fi-acts">
        ${ASS_NAME_RE.test(f.name || "") && !SIGNS_NAME_RE.test(f.name || "") ? `<button class="icon-btn fi-act" data-count-lines="${esc(rawFilePath(k.kind, f))}" data-file-name="${esc(f.name || k.kind)}" title="Посчитать реплики по дабберам" aria-label="Посчитать реплики">${FILE_ACT_ICONS.lines}</button>` : ""}
        <button class="icon-btn fi-act" data-media-send="${f.id == null ? (f.legacy || f.id == null ? `raws/legacy/${esc(k.kind)}/${Number(f.character_id || 0)}` : `raws/${esc(k.kind)}`) : `raws/files/${esc(f.id)}`}" data-file-name="${esc(f.name || k.kind)}" title="Прислать кому-то" aria-label="Прислать кому-то">${FILE_ACT_ICONS.send}</button>
        <button class="icon-btn fi-act" data-raw-dl="${esc(k.kind)}" data-raw-id="${f.id == null ? "" : esc(f.id)}" data-raw-legacy="${f.legacy || f.id == null ? "1" : "0"}" data-raw-character="${Number(f.character_id || 0)}" data-raw-name="${esc(f.name || k.kind)}" title="Скачать" aria-label="Скачать">${FILE_ACT_ICONS.download}</button>
        ${f.can_delete ? `<button class="icon-btn fi-act fi-del" data-raw-delete data-raw-id="${f.id == null ? "" : esc(f.id)}" data-raw-kind="${esc(k.kind)}" data-raw-character="${Number(f.character_id || 0)}" data-file-name="${esc(f.name || k.kind)}" title="Удалить файл" aria-label="Удалить ${esc(f.name || k.kind)}">${FILE_ACT_ICONS.trash}</button>` : ""}
        </span>
      </div>`
    : `<div class="raw-row">
        <span class="raw-ic">${rawIcon(f.name)}</span>
        <span class="raw-name" title="${esc(f.name || "файл")}">${esc(f.name || "файл")}</span>
        <span class="fi-acts">
        <button class="icon-btn fi-act" data-media-send="sources/files/${esc(f.id)}" data-file-name="${esc(f.name || k.kind)}" title="Прислать кому-то" aria-label="Прислать кому-то">${FILE_ACT_ICONS.send}</button>
        <button class="icon-btn fi-act" data-source-dl="${esc(f.id)}" data-source-name="${esc(f.name || k.kind)}" title="Скачать" aria-label="Скачать">${FILE_ACT_ICONS.download}</button>
        ${f.can_delete ? `<button class="icon-btn fi-act fi-del" data-source-delete="${esc(f.id)}" data-file-name="${esc(f.name || k.kind)}" title="Удалить общий исходник" aria-label="Удалить ${esc(f.name || k.kind)}">${FILE_ACT_ICONS.trash}</button>` : ""}
        </span>
      </div>`;
  return `
  <div class="raw-list">${filled.map(k => `
    <section class="raw-kind">
      <div class="raw-kind-head">
        <span class="raw-label">${esc(k.label)}</span>
        <span class="raw-kind-count">${k.entries.length}</span>
        ${canAdd ? `<button class="rd-add" ${addAttr}="${esc(k.kind)}">+ Добавить файлы</button>` : ""}
      </div>
      ${k.entries.map(f => row(k, f)).join("")}
    </section>`).join("")}</div>
  ${empty.length ? `<div class="rd-chips">${empty.map(k => canAdd
    ? `<button class="rd-chip" ${addAttr}="${esc(k.kind)}" title="Добавить файлы: ${esc(k.label)}">+ ${esc(k.label)}</button>`
    : `<span class="rd-chip off">${esc(k.label)}</span>`).join("")}</div>` : ""}`;
}

function fileHtml(f, canEdit = true, sub = null, shownName = "") {
  const audioRe = AUDIO_RE;
  const isAudio = audioRe.test(f.file_type || "") || audioRe.test(f.file_name || "");
  const canDelete = f.can_delete === undefined ? canEdit : !!f.can_delete;
  const name = esc(f.file_name || f.file_type || "");
  return `<div class="file-item fi-compact">
    <div class="fi-main"><div class="fi-name">${esc(FILE_ICONS[f.file_type] || "📎")} <span>${esc(f.file_name || f.file_type)}</span> <span class="meta">${esc(prettySize(f.file_size_label))}</span></div>${f.uploaded_by ? `
      <span class="file-by"><span class="avatar-bubble" data-avatar-for="${esc(f.uploaded_by.telegram_id || "")}">${esc(initials(f.uploaded_by.name || "?"))}</span><b${shownName && shownName !== f.uploaded_by.name ? ` title="${esc(f.uploaded_by.name || "")}"` : ""}>${esc(shownName || f.uploaded_by.name || "")}</b>${f.created_at ? `<em>${esc(submittedWhen(f.created_at))}</em>` : ""}${sub ? `<span class="fi-sub" title="Этот человек отметил сдачу в пайплайне">✓ сдача · ${esc(sub)}</span>` : ""}</span>` : ""}</div>
    <div class="fi-acts">
    ${isAudio ? `<button class="icon-btn fi-act" data-play-file="${f.id}" title="Слушать" aria-label="Слушать">${FILE_ACT_ICONS.play}</button>` : ""}
    ${isAudio && canEdit ? `<button class="icon-btn fi-act" data-qc-file="${f.id}" title="AI-проверка звука" aria-label="AI-проверка">${FILE_ACT_ICONS.qc}</button>` : ""}
    ${ASS_NAME_RE.test(f.file_name || "") && !SIGNS_NAME_RE.test(f.file_name || "") ? `<button class="icon-btn fi-act" data-count-lines="/report/{id}/files/${f.id}/download" data-file-name="${name}" title="Посчитать реплики по дабберам" aria-label="Посчитать реплики">${FILE_ACT_ICONS.lines}</button>` : ""}
    ${/\.(ass|ssa)$/i.test(f.file_name || "") ? `<button class="icon-btn fi-act" data-mark-dubbers="${f.id}" data-file-name="${name}" title="Разметить дабберами: допишет к каждой реплике, кто озвучивает персонажа" aria-label="Разметить дабберами">${FILE_ACT_ICONS.dubbers}</button>` : ""}
    <button class="icon-btn fi-act" data-send-file="${f.id}" data-file-name="${name}" title="Прислать кому-то" aria-label="Прислать кому-то">${FILE_ACT_ICONS.send}</button>
    <button class="icon-btn fi-act" data-download-file="${f.id}" data-file-name="${esc(f.file_name || "")}" title="Скачать" aria-label="Скачать">${FILE_ACT_ICONS.download}</button>
    ${canDelete ? `<button class="icon-btn fi-act fi-del danger-zone" data-delete-file="${f.id}" data-file-name="${name}" title="Удалить файл" aria-label="Удалить файл">${FILE_ACT_ICONS.trash}</button>` : ""}
    </div>
    <div id="qc-result-${f.id}" style="width:100%;"></div>
  </div>`;
}

async function openReportLogSheet(publicId, kind) {
  const title = kind === "history" ? "🕓 История" : "📜 Активность";
  const overlay = openSheet(`<h2>${title}</h2>${dialogSkeletonHtml(5)}`);
  const sheet = overlay.querySelector(".sheet");

  let offset = 0;
  const pageSize = 20;
  let events = [];

  function eventLineHtml(ev) {
    if (kind === "history") {
      return `<div class="note-item">
        <div class="meta">${esc(ev.actor)} · ${esc(formatWhen(ev.created_at))}</div>
        <div>${esc(ev.new_status_label || "")}${ev.comment ? `: ${esc(ev.comment)}` : ""}</div>
      </div>`;
    }
    return `<div class="note-item">
      <div class="meta">${esc(ev.actor)} · ${esc(formatWhen(ev.created_at))}</div>
      <div>${esc(ev.action || "")}${ev.detail ? ` — ${esc(ev.detail)}` : ""}</div>
    </div>`;
  }

  async function loadMore() {
    const res = await apiGet(`/report/${publicId}/${kind}`, { offset, page_size: pageSize });
    events = events.concat(res.events || []);
    offset += (res.events || []).length;
    sheet.innerHTML = `
      <h2>${title}</h2>
      <div id="log-list">${events.map(eventLineHtml).join("") || `<div class="no-assignee">Пока пусто</div>`}</div>
      ${res.has_more ? `<div class="sheet-actions"><button class="btn" id="log-more">Показать ещё</button></div>` : ""}
      <div class="sheet-actions"><button class="btn" data-close>Закрыть</button></div>
    `;
    sheet.querySelectorAll("[data-close]").forEach(b => b.addEventListener("click", () => overlay.remove()));
    const moreBtn = sheet.querySelector("#log-more");
    if (moreBtn) moreBtn.addEventListener("click", async () => {
      moreBtn.disabled = true;
      moreBtn.textContent = "Загрузка…";
      try {
        await loadMore();
      } catch (e) {
        toast(`Не удалось загрузить ещё: ${e.message}`, "error");
        moreBtn.disabled = false;
        moreBtn.textContent = "Показать ещё";
      }
    });
  }

  try {
    await loadMore();
  } catch (e) {
    sheet.innerHTML = `<div style="color:var(--s-stop);">Не удалось загрузить: ${esc(e.message)}</div><div class="sheet-actions"><button class="btn" data-close>Закрыть</button></div>`;
    sheet.querySelector("[data-close]").addEventListener("click", () => overlay.remove());
  }
}
