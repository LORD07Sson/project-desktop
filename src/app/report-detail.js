
import { hydrateVoice } from "./voice-sample.js";
import { dlButton, trashWobble, collapseRow } from "./dl-button.js";
import { liveStart } from "./live-share.js";
import { apiGet, apiPost, apiUpload, apiBlob, openSheet, dismissSheet, toast, dialogSkeletonHtml, askConfirm } from "./api.js";
import { track } from "./telemetry.js";
import { wireAttachments, downloadAttachment, pickFile, pickFiles, pastedFile, renderPending, tooBig, CLIP_ICON } from "./attachments.js";
import { can, state } from "./state.js";
import { loadPeopleNames, nameByUsername, actionLabel, cleanDetail } from "./people-names.js";
import { devModeActive, fillReportDevPanel } from "./devmode.js";
import { overviewKpis } from "./report-overview-core.js";
import { pickOutputFile, pickInputFile, pinReportWindow, openExternal } from "./tauri.js";
import { esc, initials, STATUS_DOT_CLASS, STATUS_COLOR_VAR, isOverdue, parseNoteTime, secondsFromTimeInput, noteTimePrefix, formatRange, formatWhen } from "./utils.js";
import { runQcAnalysis, QC_EXTENSIONS } from "./qc.js";
import { changeStatusDialog, assignDialog, priorityDialog, deadlineDialog, loadReports, listNeighbors, seriesParts, priorityFlagHtml, posterSrc } from "./reports.js";
import { loadRoles, loadAssignable, userOptionsHtml, openTitleAdminDetail, markAssWithDubbers, showDubberLines } from "./titles-admin.js";
import { decodeSubs } from "./subs-core.js";
import { enhanceSelects } from "./fancy-select.js";
import { setDropTarget } from "./file-drop.js";
import { downloadWithCard } from "./download-card.js";
import { recordRecentReport, forgetRecentReport } from "./recent-reports.js";
import { loadAvatars } from "./profile.js";
import { createPlayer, isAudioFile } from "./player.js";
import { titleArt } from "./title-page.js";
import { iconHtml } from "./icons.js";
import { openTitleDetail } from "./titles.js";
import { openChannelPostSheet } from "./channel-post.js";
import { openStudioWatermark } from "./watermark-editor.js";
import { openNyaaForReport } from "./nyaa.js";

const QC_FINDING_LABELS_RU = { clip: "Клиппинг", noise: "Шум", silence_long: "Долгая тишина", no_speech: "Речь не найдена" };
import { RAW_SUBS_RE, STATUS_PATH, checklistItemHtml, rosterPeople, titleCastArt, rollArt, rollCount, tallyFit, latestTally, findTallyRepeat, tallyHtml, bindChoices, rosterPartsDialog, rosterBindDialog, noteHtml, pipelineAdvanceHtml, personalDeadlineDialog, pipelineTimelineHtml, fillLogPanel, productionHtml, rawKindsHtml, fileHtml } from "./report-detail-view.js";
export { personalDeadlineDialog };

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
const assemblyDoneNotified = new Map();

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
      card.innerHTML = `<b>🎬 Сборка финала</b><span class="rd-asm-step">Жду подтверждения в боте. Откройте карточку и нажмите «Собрать».</span>
        ${botName ? `<button type="button" class="btn primary rd-asm-cancel" data-asm-open>📲 Открыть бота в Telegram</button>` : ""}`;
      card.querySelector("[data-asm-open]")?.addEventListener("click", () => {
        openExternal(`tg://resolve?domain=${botName}`).catch(() => openExternal(`https://t.me/${botName}`).catch(() => toast("Откройте бота в Telegram, карточка сборки ждёт в чате.", "info")));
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
        const doneKey = `${st.started || ""}|${st.post_id || ""}|${st.message || ""}`;
        if (assemblyDoneNotified.get(publicId) !== doneKey) {
          assemblyDoneNotified.set(publicId, doneKey);
          toast(postWanted.has(publicId) && st.post_id ? "Финал собран, открываю редактор поста. Публикуете вы сами." : "Финал собран и прикреплён к отчёту.", "success");
          if (postWanted.has(publicId) && st.post_id && !postOpened) {
            postWanted.delete(publicId);
            postOpened = true;
            openChannelPostSheet(st.post_id);
          }
          document.dispatchEvent(new CustomEvent("report-file-uploaded", { detail: { publicId } }));
        }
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
  const overlay = openSheet(`<h2>Кому прислать?</h2><p class="bc-hint">${esc(fileName || "файл")} есть в отчёте, бот перешлёт его выбранным людям.</p>${dialogSkeletonHtml(3)}`);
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
    <p class="bc-hint">${esc(fileName || "файл")} есть в отчёте, бот перешлёт его выбранным людям в личку.</p>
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
    <p class="dz-text">Пожалуйста, не нагружайте сервер просто так, вы должны это понимать.</p>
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
    const noteCtx = { canEdit, me: state.telegramId, owner: !!(state.isDeveloper || state.isOwner), editing: editingNote,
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
    const canStatus = canEdit && !detail.dub_only;
    const steps = STATUS_PATH.map(([st, lbl], i) => {
      const curIdx = STATUS_PATH.findIndex(([s]) => s === detail.status);
      const cls = st === detail.status ? " cur" : curIdx > i ? " done" : "";
      return `<button class="rd-step${cls}" data-set-status="${st}" style="--c:var(${STATUS_COLOR_VAR[st]});"${canStatus ? "" : ` disabled title="${detail.dub_only ? "Менять статус даббер не может" : "Только просмотр"}"`}><i></i>${lbl}</button>`;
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
                <label class="bc-feature" style="margin-top:10px;" title="Все этапы открыты сразу: даббер, звукарь, тайминг и остальные работают одновременно, никто никого не ждёт"><input type="checkbox" id="pipeline-parallel" ${pipelineParallel ? "checked" : ""}><span><b>Без очереди:</b> все этапы одновременно, не нужно ждать предыдущего</span></label>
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
          <button class="rd-step-side${side === "revision" ? " on" : ""}" data-set-status="revision" style="--c:var(--s-fix);"${canEdit ? "" : " disabled title=\"Только просмотр\""}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 12a9 9 0 1 0 3-6.7L3 8m0-5v5h5"/></svg><span>На перезапись</span></button>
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
          ${prodHtml || hasPipe ? `<button type="button" data-rd-jump="${prodHtml ? "#rd-prod" : "#rd-pipe-sec"}">${prodHtml ? "Выпуск" : "Пайплайн"}</button>` : ""}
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
              ${detail.is_sound ? `<div class="no-assignee" style="margin:8px 0;">🎚 Сдача звукаря: загрузите итоговый файл (видео с новым звуком или готовую дорожку). Админ сразу получит уведомление «Дорожка сдана».</div>` : ""}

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
              ${canStatus ? `<button class="rd-meta-btn" id="chip-status"><span class="chip status-chip" style="--chip-accent: var(${STATUS_COLOR_VAR[detail.status] || "--s-draft"})"><span class="dot ${dotClass}"></span>${esc(detail.status_label)}</span></button>` : `<div class="rd-meta-btn" aria-disabled="true"><span class="chip status-chip" style="--chip-accent: var(${STATUS_COLOR_VAR[detail.status] || "--s-draft"})"><span class="dot ${dotClass}"></span>${esc(detail.status_label)}</span></div>`}</div>
              <div class="rd-dl"><span>Создан</span><span>${esc(authorName)} · ${esc(formatWhen(detail.created_at))}</span></div>
              ${detail.title_id ? "" : `<div class="rd-dl"><span>Тайтл</span><span class="rd-dl-off">не привязан</span></div>`}
            </div>
            <div class="rd-recent" id="rd-recent"${detail.dub_only ? " hidden" : ""}><div class="rd-recent-head"><h4>Последняя активность</h4><span class="rd-recent-cnt" hidden></span></div><div class="rd-recent-list"><div class="pf-quiet">Загружаем…</div></div></div>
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
    if (canStatus) sheet.querySelectorAll("[data-set-status]").forEach(b => b.addEventListener("click", async () => {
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
      const cnt = sheet.querySelector("#rd-recent .rd-recent-cnt");
      if (!box) return;
      const evs = (r && r.events) || [];
      if (cnt && (r?.total || evs.length)) { cnt.textContent = r?.total || evs.length; cnt.hidden = false; }
      if (!evs.length) { box.innerHTML = '<div class="pf-quiet">Пока пусто</div>'; return; }
      const stripIcons = s => String(s ?? "").replace(/[\p{Extended_Pictographic}\uFE0F\u200D]/gu, "").replace(/\s+/g, " ").trim();
      const evVisual = ev => {
        const key = `${ev.action || ""} ${actionLabel(ev.action) || ""}`.toLowerCase();
        if (/overdue|просроч|delete|удал|cancel|отмен|fail|error|ошиб/.test(key)) {
          return {
            tone: "bad",
            svg: `<svg viewBox="0 0 24 24" width="13" height="13" aria-hidden="true"><path d="M12 4 3 20h18L12 4Z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/><path d="M12 10v4M12 17.2h.01" stroke="currentColor" stroke-width="2.1" stroke-linecap="round"/></svg>`,
          };
        }
        if (/done|сдал|complet|заверш|approve|одобр|ready|готов|publish|опублик/.test(key)) {
          return {
            tone: "ok",
            svg: `<svg viewBox="0 0 24 24" width="13" height="13" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
          };
        }
        if (/pipeline|пайплайн|маршрут|этап|step/.test(key)) {
          return {
            tone: "pipe",
            svg: `<svg viewBox="0 0 24 24" width="13" height="13" aria-hidden="true"><circle cx="5" cy="12" r="2.2" fill="none" stroke="currentColor" stroke-width="2"/><circle cx="19" cy="7" r="2.2" fill="none" stroke="currentColor" stroke-width="2"/><circle cx="19" cy="17" r="2.2" fill="none" stroke="currentColor" stroke-width="2"/><path d="M7.2 12h4.2l5.4-4M11.4 12l5.4 4" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
          };
        }
        if (/raw|равк|file|файл|upload|загруз|source|audio|дорожк|торрент|torrent|сборк|render/.test(key)) {
          return {
            tone: "file",
            svg: `<svg viewBox="0 0 24 24" width="13" height="13" aria-hidden="true"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8Z" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round"/><path d="M14 3v5h5M9 14h6M9 17.5h4" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/></svg>`,
          };
        }
        if (/note|заметк|comment|коммент|таймкод/.test(key)) {
          return {
            tone: "note",
            svg: `<svg viewBox="0 0 24 24" width="13" height="13" aria-hidden="true"><path d="M4 5.5A2.5 2.5 0 0 1 6.5 3h11A2.5 2.5 0 0 1 20 5.5v9a2.5 2.5 0 0 1-2.5 2.5H10l-4.5 3.5V17H6.5A2.5 2.5 0 0 1 4 14.5Z" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round"/><path d="M8 8.5h8M8 12h5" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/></svg>`,
          };
        }
        if (/status|статус/.test(key)) {
          return {
            tone: "status",
            svg: `<svg viewBox="0 0 24 24" width="13" height="13" aria-hidden="true"><path d="M5 8h13l-3.5-3.5M19 16H6l3.5 3.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
          };
        }
        if (/assign|назнач|исполнител|снят|участник/.test(key)) {
          return {
            tone: "team",
            svg: `<svg viewBox="0 0 24 24" width="13" height="13" aria-hidden="true"><circle cx="12" cy="8" r="3.5" fill="none" stroke="currentColor" stroke-width="2"/><path d="M5 19.5c.8-3.4 3.4-5.2 7-5.2s6.2 1.8 7 5.2" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>`,
          };
        }
        if (/remind|напомин|deadline|срок|warn|priority|приоритет/.test(key)) {
          return {
            tone: "warn",
            svg: `<svg viewBox="0 0 24 24" width="13" height="13" aria-hidden="true"><circle cx="12" cy="12" r="8" fill="none" stroke="currentColor" stroke-width="2"/><path d="M12 8v4l2.8 1.8" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>`,
          };
        }
        return {
          tone: "status",
          svg: `<svg viewBox="0 0 24 24" width="13" height="13" aria-hidden="true"><path d="M4 12h4l2.5-5.5L14 17.5 16.5 12H20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
        };
      };
      const formatEv = (ev, tone) => {
        let title = stripIcons(actionLabel(ev.action));
        let src = "";
        const sm = title.match(/\s*\(([^)]+)\)\s*$/);
        if (sm) { src = sm[1]; title = title.slice(0, sm.index).trim(); }
        let det = stripIcons(cleanDetail(ev.detail || ""));
        const colIdx = title.indexOf(":");
        if (colIdx > 0) {
          const tail = title.slice(colIdx + 1).trim();
          title = title.slice(0, colIdx).trim();
          if (!det) det = tail;
          else if (tail && !det.toLowerCase().includes(tail.toLowerCase()) && !/^равка\s+для\s+озвучки$/i.test(tail)) det = `${tail} · ${det}`;
        }
        let detHtml = "";
        if (det) {
          if (tone === "status") {
            detHtml = `<span class="rd-ev-pill rd-ev-pill--status">${esc(det)}</span>`;
          } else if (tone === "pipe" && det.includes("→")) {
            const parts = det.split(/\s*→\s*/).filter(Boolean);
            const grouped = [];
            for (const p of parts) {
              const prev = grouped[grouped.length - 1];
              if (prev && prev.name === p) prev.n++;
              else grouped.push({ name: p, n: 1 });
            }
            detHtml = `<div class="rd-ev-flow">${grouped.map(g => `<span class="rd-ev-step">${esc(g.name)}${g.n > 1 ? `<em>×${g.n}</em>` : ""}</span>`).join('<span class="rd-ev-arr" aria-hidden="true">→</span>')}</div>`;
          } else if (tone === "file") {
            detHtml = `<span class="rd-ev-file" title="${esc(det)}">${esc(det)}</span>`;
          } else {
            detHtml = `<p class="rd-ev-note" title="${esc(det)}">${esc(det)}</p>`;
          }
        }
        return { title, src, detHtml };
      };
      const itemsHtml = evs.map((ev, idx) => {
        const v = evVisual(ev);
        const f = formatEv(ev, v.tone);
        const actor = ev.actor ? nameByUsername(ev.actor) : "бот";
        const ini = initials(actor) || "•";
        return `<div class="rd-ev" data-ev-idx="${idx}" data-ev-tone="${v.tone}" style="--i:${idx}">
          <span class="rd-ev-ic rd-ev-ic--${v.tone}" aria-hidden="true">${v.svg}</span>
          <div class="rd-ev-body">
            <div class="rd-ev-top"><b>${esc(f.title)}</b>${f.src ? `<span class="rd-ev-src">${esc(f.src)}</span>` : ""}</div>
            ${f.detHtml}
            <div class="rd-ev-meta"><span class="rd-ev-actor"><i aria-hidden="true">${esc(ini)}</i>${esc(actor)}</span><time>${esc(formatWhen(ev.created_at))}</time></div>
          </div>
        </div>`;
      }).join("");
      box.innerHTML = `<div class="rd-act" data-tone="${evVisual(evs[0]).tone}">
        <div class="rd-spine" aria-hidden="true"><div class="rd-spine-fill"></div></div>
        <div class="rd-ev-hl" aria-hidden="true"></div>
        <div class="rd-act-items">${itemsHtml}</div>
      </div><button type="button" class="rd-recent-all" data-rd-all-activity><span>Вся активность</span><svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg></button>`;

      const tl = box.querySelector(".rd-act");
      const spine = box.querySelector(".rd-spine");
      const hl = box.querySelector(".rd-ev-hl");
      const fill = box.querySelector(".rd-spine-fill");
      const rows = [...box.querySelectorAll(".rd-ev")];
      const syncSpine = () => {
        if (!spine || rows.length < 2) { if (spine) spine.hidden = true; return; }
        spine.hidden = false;
        const firstY = rows[0].offsetTop + 23;
        const lastY = rows[rows.length - 1].offsetTop + 23;
        spine.style.top = `${firstY}px`;
        spine.style.height = `${Math.max(0, lastY - firstY)}px`;
      };
      const focusRow = idx => {
        const row = rows[idx];
        if (!row || !tl || !hl || !fill) return;
        syncSpine();
        rows.forEach((el, i) => el.classList.toggle("is-active", i === idx));
        tl.dataset.tone = row.dataset.evTone || "status";
        const top = row.offsetTop;
        const h = row.offsetHeight;
        hl.style.transform = `translateY(${top}px)`;
        hl.style.height = `${h}px`;
        hl.style.opacity = "1";
        fill.style.height = `${Math.max(0, top - rows[0].offsetTop)}px`;
      };
      requestAnimationFrame(() => focusRow(0));
      rows.forEach((row, idx) => {
        row.addEventListener("pointerenter", () => focusRow(idx), { passive: true });
        row.addEventListener("click", () => focusRow(idx));
      });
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
    if (canStatus) sheet.querySelector("#chip-status")?.addEventListener("click", () => changeStatusDialog([publicId], render, detail.status));
    if (canEdit) {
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
        : `<div class="no-assignee">Пока пусто. Добавьте первый этап</div>`;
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
        toast(undo ? "Отметка снята." : res.advanced ? `Все сдали, этап передан дальше: ${res.role}.` : res.complete ? "Все сдали, пайплайн пройден." : res.left ? `Отмечено. Ждём ещё: ${res.left}.` : "Отмечено.", "success");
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
    sheet.querySelectorAll("[data-pipe-remind-all]").forEach(b => b.addEventListener("click", async () => {
      let targets = [];
      try { targets = JSON.parse(b.dataset.remindList || "[]"); } catch (_) { targets = []; }
      if (!targets.length) return;
      if (!await askConfirm(`Отправить напоминание в Telegram всем, кто ещё не сдал (${targets.length} чел.)?`, { yes: "Отправить" })) return;
      b.disabled = true;
      let ok = 0;
      let failed = 0;
      for (const item of targets) {
        try {
          await apiPost(`/report/${publicId}/remind`, { telegram_id: item.id, role: item.role });
          ok += 1;
          const rowBtn = sheet.querySelector(`[data-pipe-remind="${item.id}"]`);
          if (rowBtn) { rowBtn.disabled = true; rowBtn.textContent = "напомнили ✓"; }
        } catch (_) { failed += 1; }
      }
      if (ok) b.textContent = `Напомнили (${ok}) ✓`;
      else b.disabled = false;
      toast(failed ? `Отправлено: ${ok}, ошибок: ${failed}.` : `Напоминаний отправлено: ${ok}.`, failed ? "error" : "success");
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
      openChannelPostSheet();
    });
    sheet.querySelector("#report-watermark")?.addEventListener("click", () => (detail.title_id
      ? openTitleAdminDetail(detail.title_id, undefined, "watermark")
      : openStudioWatermark()));
    if (sheet.querySelector("#report-assemble")) startAssemblyWatch(publicId, overlay, false);
    const pubSlot = sheet.querySelector("#rd-prod-pub");
    if (pubSlot && (can("publish.request") || can("publish.review"))) {
      const pubLabel = (() => { const p = seriesParts(detail); return [p.name, p.ep].filter(Boolean).join(" · ") || publicId; })();
      import("./publish-requests.js").then(m => m.renderReportPublishStrip(pubSlot, publicId, pubLabel)).catch(() => {});
    }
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
        toast(started === "post" ? "Сборка запущена. По готовности откроется редактор поста." : "Сборка запущена, ход виден в карточке ниже.", "success");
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
    async function saveNote(text) {
      const fresh = tallyHtml(text) ? await apiGet(`/report/${publicId}/notes`) : null;
      const repeat = fresh && findTallyRepeat(text, fresh.notes, noteCtx.roster);
      if (!repeat) {
        await apiPost(`/report/${publicId}/notes`, { text });
        return "added";
      }
      const by = [repeat.author, repeat.when].filter(Boolean).join(", ");
      if (repeat.same) {
        toast(`Такой подсчёт уже есть в заметках (${by}).`, "info");
        return "same";
      }
      const roll = await rollCount(publicId, detail.title_id, raws, files, roster.aliases || {});
      const oldFit = tallyFit(roll, repeat.old), newFit = tallyFit(roll, repeat.next);
      if (oldFit === "ok" && newFit === "first") {
        toast(`В заметках уже верный подсчёт (${by}): ${repeat.oldTotal}. В новом ${repeat.newTotal}, потеряна первая строка файла, поэтому он не добавлен.`, "info");
        return "same";
      }
      const verdict = oldFit === "ok" ? " С файлом сходится старый." : newFit === "ok" ? " С файлом сходится новый." : "";
      const ok = await askConfirm(`В заметках уже есть подсчёт этой серии (${by}): всего ${repeat.oldTotal}, в новом ${repeat.newTotal}.${verdict} Заменить старый новым?`, { yes: "Заменить", danger: false });
      if (!ok) return "cancelled";
      await apiPost(`/report/${publicId}/notes/${repeat.note.id}/edit`, { text });
      return "replaced";
    }
    let noteBusy = false;
    async function addNote() {
      if (noteBusy) return;
      noteBusy = true;
      try { await submitNote(); } finally { noteBusy = false; }
    }
    async function submitNote() {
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
        toast("Укажите время в формате 04:12 или 1:02:03.", "error");
        timeInput.focus();
        return;
      }
      const payload = timeInput.value.trim() ? noteTimePrefix(seconds) + text : text;
      try {
        if (file) await apiUpload(`/report/${publicId}/notes/attach`, file, { text: payload });
        else if (replyTo) await apiPost(`/report/${publicId}/notes`, { text: payload, parent_id: replyTo.id });
        else if (await saveNote(payload) === "cancelled") return;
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
        else toast("К серии ещё не загружена дорожка, перематывать нечего.");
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
          if (!text) { toast("Пустая заметка. Лучше удалите её.", "error"); return; }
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
        if (!detail.title_id) { toast("Серия не привязана к тайтлу, неоткуда взять персонажей и дабберов.", "error"); return; }
        btn.disabled = true;
        try {
          const [title, users, blob] = await Promise.all([
            apiGet(`/titles/${detail.title_id}`), loadAssignable(),
            apiBlob(btn.dataset.countLines.replace("{id}", publicId)),
          ]);
          const text = decodeSubs(await blob.arrayBuffer());
          const post = canEdit ? async note => { const result = await saveNote(note); if (result === "added" || result === "replaced") await render(); return result; } : null;
          loadAvatars(showDubberLines(title.characters || [], users, { name: btn.dataset.fileName || "subs.ass", text }, post, roster.aliases || {}, latestTally(notes.notes, noteCtx.roster)));
        } catch (err) {
          toast(`Не удалось посчитать реплики: ${err.message || err}`, "error");
        } finally { btn.disabled = false; }
      });
    });
    sheet.querySelectorAll("[data-mark-dubbers]").forEach(btn => {
      btn.addEventListener("click", async () => {
        if (!detail.title_id) { toast("Серия не привязана к тайтлу, неоткуда взять персонажей и дабберов.", "error"); return; }
        btn.disabled = true;
        try {
          const [title, users, blob] = await Promise.all([
            apiGet(`/titles/${detail.title_id}`), loadAssignable(),
            apiBlob(`/report/${publicId}/files/${btn.dataset.markDubbers}/download`),
          ]);
          if (!(title.characters || []).length) { toast("У тайтла нет персонажей. Подтяните их в карточке тайтла (Shikimori/AniList).", "error"); return; }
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
              toast(res.sent?.length ? "Бот прислал файл вам в Telegram." : "Бот не смог прислать файл. Напишите боту /start.", res.sent?.length ? "success" : "error");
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

