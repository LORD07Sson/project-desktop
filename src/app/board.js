
import { apiGet, apiPost, toast, dialogSkeletonHtml, openSheet, tabSkeleton, askConfirm } from "./api.js";
import { pipelinePct, plural, $, esc, initials, STATUS_DOT_CLASS, STATUS_COLOR_VAR, PRIORITY_LABELS } from "./utils.js";
import { invoke, pickInputFile } from "./tauri.js";
import { assigneesHtml, seriesParts, posterSrc } from "./reports.js";
import { openReportDetail } from "./report-detail.js";
import { state, can } from "./state.js";
import { ATTACH_EXTENSIONS } from "./file-drop.js";
import { loadAvatars } from "./profile.js";
import { doomState, doomPosterHtml, doomCardStyle, deadFxHtml, shatterHtml } from "./Crack.jsx";
import { enhanceSelects } from "./fancy-select.js";
import { playSfx } from "./ui-sfx.js";

function collapsedKey() { return `project_board_collapsed_${state.telegramId || "anon"}`; }
function readCollapsed() {
  try { return new Set(JSON.parse(localStorage.getItem(collapsedKey()) || "[]")); } catch (_) { return new Set(); }
}
function writeCollapsed(set) {
  try { localStorage.setItem(collapsedKey(), JSON.stringify([...set])); } catch (_) { }
}
function expandedKey() { return `project_board_expanded_${state.telegramId || "anon"}`; }
function readExpanded() {
  try { return new Set(JSON.parse(localStorage.getItem(expandedKey()) || "[]")); } catch (_) { return new Set(); }
}
function writeExpanded(set) {
  try { localStorage.setItem(expandedKey(), JSON.stringify([...set])); } catch (_) { }
}
function foldedKey() { return `project_board_folded_${state.telegramId || "anon"}`; }
function readFolded() {
  try { return new Set(JSON.parse(localStorage.getItem(foldedKey()) || "[]")); } catch (_) { return new Set(); }
}
function writeFolded(set) {
  try { localStorage.setItem(foldedKey(), JSON.stringify([...set])); } catch (_) { }
}
const autoCollapsed = col => (col.status === "cancelled" || !col.total) && !boardView.query;
function isCollapsed(col, collapsed, expanded) {
  return collapsed.has(col.status) || (autoCollapsed(col) && !expanded.has(col.status));
}

const STATUS_PROGRESS = { working: 40, review: 70, revision: 55, completed: 100 };
const DRAG_THRESHOLD_PX = 6;

const lastDragEndAt = new WeakMap();

const SORTS = [
  ["smart", "🔥 По срочности"],
  ["deadline", "📅 По сроку"],
  ["priority", "⚡ По приоритету"],
  ["age", "🕸 По давности"],
  ["none", "↕ Как на сервере"],
];
const WIP_LIMITS = { working: 8, review: 15, revision: 6 };
const STALE_AFTER_DAYS = 7;

function sortKey() { return `project_board_sort_${state.telegramId || "anon"}`; }
function readSort() {
  try { return localStorage.getItem(sortKey()) || "smart"; } catch (_) { return "smart"; }
}
function writeSort(value) {
  try { localStorage.setItem(sortKey(), value); } catch (_) { }
}

let lastSortOwner = null;
const boardView = { sort: readSort(), query: "", seasonId: 0, titleId: 0, month: "", quick: "" };
let boardLoadSeq = 0;
let boardRenderSeq = 0;

const isMine = c => (Array.isArray(c.assignees) ? c.assignees : []).some(a => String(a.telegram_id) === String(state.telegramId));
const QUICK_FILTERS = [
  ["mine", "Мои", isMine],
  ["overdue", "Просрочено", c => c.overdue],
  ["unassigned", "Без исполнителя", c => c.unassigned],
  ["stale", "Без движения", c => c.stale],
];
const URGENCY_GROUPS = [
  ["late", "Просрочено", c => c.overdue],
  ["soon", "Сегодня и завтра", c => c.daysLeft === 0 || c.daysLeft === 1],
  ["week", "На неделе", c => c.daysLeft != null && c.daysLeft >= 2 && c.daysLeft <= 7],
  ["later", "Позже", c => c.deadline != null],
  ["none", "Без срока", () => true],
];
const isClosedStatus = s => s === "completed" || s === "cancelled";
let lastBoardData = null;

let seasonsList = null;
const titlesBySeasonCache = new Map();

async function ensureSeasonsLoaded() {
  if (seasonsList) return seasonsList;
  try {
    const d = await apiGet("/public/seasons");
    seasonsList = d.seasons || [];
  } catch (_) {
    seasonsList = [];
  }
  return seasonsList;
}

async function ensureTitlesLoaded(seasonId) {
  if (!seasonId) return [];
  if (titlesBySeasonCache.has(seasonId)) return titlesBySeasonCache.get(seasonId);
  let titles = [];
  try {
    const d = await apiGet(`/public/seasons/${seasonId}/titles`);
    titles = d.titles || [];
  } catch (_) { }
  titlesBySeasonCache.set(seasonId, titles);
  return titles;
}

function todayMoscow() {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/Moscow", year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(new Date());
  const p = k => parts.find(x => x.type === k)?.value || "00";
  return `${p("year")}-${p("month")}-${p("day")}`;
}

function layoutRequest(columns) {
  return invoke("board_layout", {
    columns,
    view: {
      sort: boardView.sort,
      query: boardView.query,
      today: todayMoscow(),
      wipLimits: WIP_LIMITS,
      staleAfterDays: STALE_AFTER_DAYS,
    },
  });
}

function deadlineLabel(c) {
  if (c.deadline == null) return "без срока";
  if (c.daysLeft == null) return `до ${prettyDate(c.deadline)}`;
  if (c.daysLeft < -1) return `просрочено на ${-c.daysLeft} дн.`;
  if (c.daysLeft === -1) return "просрочено вчера";
  if (c.daysLeft === 0) return "сегодня";
  if (c.daysLeft === 1) return "завтра";
  if (c.daysLeft <= 14) return `через ${c.daysLeft} дн.`;
  return `до ${prettyDate(c.deadline)}`;
}

function prettyDate(iso) {
  const d = new Date(`${String(iso).slice(0, 10)}T00:00:00`);
  if (Number.isNaN(d.getTime())) return iso;
  const opts = { day: "numeric", month: "short" };
  if (d.getFullYear() !== new Date().getFullYear()) opts.year = "numeric";
  return d.toLocaleDateString("ru-RU", opts).replace(/\s*г\.$/, "");
}

const doomCardClass = st => ` doom${st.level >= 0.5 ? " dread" : ""}${st.gloom > 0.9 ? " flicker" : ""}${st.level >= 1 ? " dead" : ""}`;

function tickDoom() {
  if (document.hidden) return;
  for (const el of document.querySelectorAll(".kc-doom[data-doom]")) {
    const st = doomState(el.dataset.doom);
    const card = el.closest(".board-card");
    if (!st || !card || st.key === el.dataset.doomKey) continue;
    el.dataset.doomKey = st.key;
    el.innerHTML = doomPosterHtml(card.dataset.id, el.dataset.doomSrc, st);
    card.classList.remove("dread", "flicker", "dead");
    card.className += doomCardClass(st).replace(" doom", "");
    if (st.level >= 1 && !card.querySelector(".kc-dead-fx")) card.insertAdjacentHTML("afterbegin", deadFxHtml(card.dataset.id));
    for (const kv of doomCardStyle(st).split(";")) {
      const [k, v] = kv.split(":");
      card.style.setProperty(k, v);
    }
  }
}
setInterval(tickDoom, 20000);

let seriesById = new Map();
function rememberSeries(statuses) {
  seriesById = new Map();
  for (const col of statuses || []) for (const r of col.reports || []) seriesById.set(r.public_id, r);
}
const cleanLabel = s => String(s || "").replace(/^[^\p{L}\p{N}]+/u, "");

export function boardCardHtml(c, status) {
  const r = seriesById.get(c.publicId) || {};
  const parts = seriesParts({ ...r, title: c.title, public_id: c.publicId });
  const poster = posterSrc(r.poster_url);
  const roles = r.pipeline_roles || [];
  const stage = roles.length && r.pipeline_stage != null ? roles[Math.min(r.pipeline_stage, roles.length - 1)] : cleanLabel(r.status_label) || "";
  const closed = status === "completed" || status === "cancelled";
  const pct = status === "completed" ? 100
    : pipelinePct(r) ?? STATUS_PROGRESS[status] ?? 6;
  const pipeDone = status === "completed" ? roles.length : Math.min(r.pipeline_done ?? 0, roles.length);
  const waiting = (r.pipeline_waiting || []).join(", ");
  const pipe = roles.length && !closed
    ? `<span class="kc-pipe" title="${esc(`Пайплайн: ${roles.join(" → ")}${waiting ? `\nЖдём: ${waiting}` : ""}`)}">
        <span class="kc-pipe-seg">${roles.map((_, i) => `<i${i < pipeDone ? ` class="on"` : ""}></i>`).join("")}</span>
        <small><b>${pipeDone}/${roles.length}</b>${waiting ? ` · ждём: ${esc(waiting)}` : " сдали"}</small>
      </span>`
    : "";
  const overdue = c.overdue && !closed;
  const abandoned = overdue && Number.isFinite(c.daysLeft) && c.daysLeft <= -3;
  const hotDue = !closed && (overdue || c.daysLeft === 0 || c.daysLeft === 1);
  const doom = poster && !closed && c.deadline ? doomState(c.deadline) : null;
  const posterHtml = doom
    ? `<span class="kc-pc kc-doom" data-doom="${esc(c.deadline)}" data-doom-key="${doom.key}" data-doom-src="${esc(poster)}">${doomPosterHtml(c.publicId, poster, doom)}</span>`
    : poster ? `<img class="kc-pc" src="${poster}" alt="" loading="lazy">` : `<span class="kc-pc kc-pc-ph">${esc(initials(parts.name))}</span>`;
  return `
    <div class="board-card${overdue ? " is-overdue" : ""}${c.stale ? " is-stale" : ""}${(c.heat || 0) >= .7 ? " is-hot" : ""}${doom ? doomCardClass(doom) : ""}${abandoned ? " is-abandoned" : ""}"
         data-open="${esc(c.publicId)}" data-id="${esc(c.publicId)}" data-status="${esc(status)}"
         style="--accent-dot: var(${STATUS_COLOR_VAR[status] || "--s-draft"});${doom ? doomCardStyle(doom) : ""}">
      ${doom && doom.level >= 1 && !abandoned ? deadFxHtml(c.publicId) : ""}
      ${abandoned ? shatterHtml(c.publicId) : ""}
      ${c.priority === "urgent" && !closed ? `<i class="kc-flag" title="Срочно"></i>` : ""}
      ${posterHtml}
      <span class="kc-id">${esc(c.publicId)}${parts.ep ? ` · ${esc(parts.ep.replace("серия ", "EP "))}` : ""}</span>
      <b class="ttl">${esc(parts.name)}</b>
      <span class="kc-sg">${closed ? (status === "completed" ? "Завершена" : "Отменена") : `${stage ? `${esc(stage)} · ` : ""}<span class="${hotDue ? "hot" : ""}">${esc(deadlineLabel(c))}</span>`}${c.stale ? ` · без движения ${c.ageDays} дн.` : ""}</span>
      <span class="kc-ft">
        ${pipe || `<span class="board-card-progress-track" title="Готовность ${pct}%"><i data-target-width="${pct}"></i></span>`}
        ${c.unassigned ? `<span class="kc-none">не назначено</span>` : assigneesHtml(c.assignees)}
      </span>
    </div>`;
}

const LONG_PRESS_MS = 350;

function wireCardDrag(card) {
  card.addEventListener("pointerdown", downEvent => {
    if (downEvent.button !== 0) return;
    const startX = downEvent.clientX;
    const startY = downEvent.clientY;
    const boardEl = card.closest(".board");
    const byTouch = downEvent.pointerType !== "mouse";
    let mode = byTouch ? "pending" : "card";
    let dragging = false;
    let panned = false;
    let ghost = null;
    let overCol = null;
    let holdTimer = null;
    const startScroll = boardEl ? boardEl.scrollLeft : 0;

    card.setPointerCapture(downEvent.pointerId);

    function moveGhost(x, y) {
      ghost.style.left = `${x + 14}px`;
      ghost.style.top = `${y + 14}px`;
      const under = document.elementFromPoint(x, y);
      const col = under && under.closest(".board-col");
      if (col !== overCol) {
        if (overCol) overCol.classList.remove("drag-over");
        overCol = col;
        if (overCol) overCol.classList.add("drag-over");
      }
    }

    function beginCardDrag(x, y) {
      dragging = true;
      card.classList.add("dragging");
      const rect = card.getBoundingClientRect();
      ghost = card.cloneNode(true);
      ghost.classList.add("board-card-ghost");
      ghost.style.width = `${rect.width}px`;
      document.body.appendChild(ghost);
      document.body.style.cursor = "grabbing";
      moveGhost(x, y);
    }

    if (byTouch) {
      holdTimer = setTimeout(() => { // DevSkim: ignore DS172411
        holdTimer = null;
        if (mode !== "pending") return;
        mode = "card";
        card.style.touchAction = "none";
        beginCardDrag(startX, startY);
      }, LONG_PRESS_MS);
    }

    function endPanVisuals() {
      if (!boardEl) return;
      boardEl.classList.remove("panning");
      boardEl.style.scrollBehavior = "smooth";
    }

    function onMove(e) {
      if (e.pointerId !== downEvent.pointerId) return;
      const dx = e.clientX - startX;
      const dy = e.clientY - startY;

      if (mode === "pending") {
        if (Math.hypot(dx, dy) < DRAG_THRESHOLD_PX) return;
        clearTimeout(holdTimer);
        holdTimer = null;
        mode = "pan";
        if (boardEl) {
          boardEl.classList.add("panning");
          boardEl.style.scrollBehavior = "auto";
        }
      }

      if (mode === "pan") {
        if (!boardEl) return;
        panned = true;
        boardEl.scrollLeft = startScroll - dx;
        return;
      }

      if (!dragging) {
        if (Math.hypot(dx, dy) < DRAG_THRESHOLD_PX) return;
        beginCardDrag(e.clientX, e.clientY);
        return;
      }
      moveGhost(e.clientX, e.clientY);
    }

    async function onUp(e) {
      if (e.pointerId !== downEvent.pointerId) return;
      card.removeEventListener("pointermove", onMove);
      card.removeEventListener("pointerup", onUp);
      card.removeEventListener("pointercancel", onUp);
      if (holdTimer) { clearTimeout(holdTimer); holdTimer = null; }
      if (card.hasPointerCapture(downEvent.pointerId)) card.releasePointerCapture(downEvent.pointerId);
      card.style.touchAction = "";

      if (mode === "pan") {
        endPanVisuals();
        if (panned) lastDragEndAt.set(card, Date.now());
        return;
      }
      if (!dragging) return;
      lastDragEndAt.set(card, Date.now());
      card.classList.remove("dragging");
      document.body.style.cursor = "";
      if (ghost) ghost.remove();
      if (overCol) overCol.classList.remove("drag-over");

      const targetStatus = overCol && overCol.dataset.status;
      if (!targetStatus || targetStatus === card.dataset.status) return;
      try {
        const res = await apiPost(`/report/${encodeURIComponent(card.dataset.id)}/status`, { status: targetStatus });
        if (res.changed) { toast("Статус изменён."); await loadBoard(); }
        else if (res.detail) toast(res.detail, "error");
      } catch (e) {
        toast(`Не удалось перенести карточку: ${e.message}`, "error");
      }
    }

    card.addEventListener("pointermove", onMove);
    card.addEventListener("pointerup", onUp);
    card.addEventListener("pointercancel", onUp);
  });
}

function canScrollVertically(from, dy) {
  for (let el = from; el && el !== document.documentElement; el = el.parentElement) {
    const oy = getComputedStyle(el).overflowY;
    if ((oy === "auto" || oy === "scroll") && el.scrollHeight > el.clientHeight + 1) {
      if (dy > 0 ? el.scrollTop + el.clientHeight < el.scrollHeight - 1 : el.scrollTop > 0) return true;
    }
  }
  const page = document.scrollingElement;
  return !!page && (dy > 0 ? page.scrollTop + page.clientHeight < page.scrollHeight - 1 : page.scrollTop > 0);
}

function wireBoardScroll(boardEl) {
  if (!boardEl) return;
  boardEl.addEventListener("wheel", e => {
    if (e.deltaY === 0) return;
    if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
    if (boardEl.scrollWidth <= boardEl.clientWidth + 1) return;
    if (canScrollVertically(e.target, e.deltaY)) return;
    e.preventDefault();
    boardEl.scrollLeft += e.deltaY;
  }, { passive: false });

  let panning = false;
  let panPointerId = null;
  let startX = 0;
  let startScroll = 0;
  boardEl.addEventListener("pointerdown", e => {
    if (e.button !== 0 || e.target.closest(".board-card, .board-col-head, button")) return;
    panning = true;
    panPointerId = e.pointerId;
    startX = e.clientX;
    startScroll = boardEl.scrollLeft;
    boardEl.classList.add("panning");
    boardEl.style.scrollBehavior = "auto";
    boardEl.setPointerCapture(e.pointerId);
  });
  boardEl.addEventListener("pointermove", e => {
    if (!panning || e.pointerId !== panPointerId) return;
    boardEl.scrollLeft = startScroll - (e.clientX - startX);
  });
  function endPan(e) {
    if (e.pointerId !== panPointerId) return;
    panning = false;
    boardEl.classList.remove("panning");
    boardEl.style.scrollBehavior = "smooth";
    if (boardEl.hasPointerCapture(panPointerId)) boardEl.releasePointerCapture(panPointerId);
  }
  boardEl.addEventListener("pointerup", endPan);
  boardEl.addEventListener("pointercancel", endPan);
}

function wireBoardCards(root) {
  root.querySelectorAll(".board-card[data-open]:not([data-wired])").forEach(el => {
    el.dataset.wired = "1";
    el.addEventListener("click", () => {
      if (Date.now() - lastDragEndAt.get(el) < 50) return;
      openReportDetail(el.dataset.open);
    });
    wireCardDrag(el);
  });
}

function boardToolbarHtml() {
  const seasons = seasonsList || [];
  const titles = boardView.seasonId ? (titlesBySeasonCache.get(boardView.seasonId) || []) : [];
  return `
    <div class="board-toolbar">
      <label class="board-search">
        <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="6.5"/><path d="m20 20-4.2-4.2"/></svg>
        <input type="search" id="board-search" placeholder="Номер или название" value="${esc(boardView.query)}" autocomplete="off">
      </label>
      <select id="board-season" class="board-sort" title="Фильтр по сезону">
        <option value="0" ${boardView.seasonId ? "" : "selected"}>Все сезоны</option>
        ${seasons.map(s => `<option value="${s.id}" ${s.id === boardView.seasonId ? "selected" : ""}>${esc(s.name)}</option>`).join("")}
      </select>
      <select id="board-title" class="board-sort" title="Фильтр по тайтлу" ${boardView.seasonId ? "" : "disabled"}>
        <option value="0" ${boardView.titleId ? "" : "selected"}>Все тайтлы</option>
        ${titles.map(t => `<option value="${t.id}" ${t.id === boardView.titleId ? "selected" : ""}>${esc(t.name)}</option>`).join("")}
      </select>
      <select id="board-month" class="board-sort" title="Показать серии со сроком в этом месяце">${monthOptionsHtml(boardView.month)}</select>
      <select id="board-sort" class="board-sort" title="Порядок карточек в колонках">
        ${SORTS.map(([v, l]) => `<option value="${v}" ${v === boardView.sort ? "selected" : ""}>${esc(l)}</option>`).join("")}
      </select>
    </div>`;
}

const BOARD_GROUP_PAGE = 10;
const groupPages = new Map();
let renderedCols = new Map();

function boardGroupPagerHtml(pgKey, page, totalPages) {
  if (totalPages <= 1) return "";
  const nums = new Set([1, totalPages, page - 1, page, page + 1].filter(n => n >= 1 && n <= totalPages));
  const ordered = [...nums].sort((a, b) => a - b);
  let cells = "";
  let prev = 0;
  for (const n of ordered) {
    if (prev && n - prev > 1) cells += `<span class="bg-dots">…</span>`;
    cells += `<button type="button" class="bg-pg${n === page ? " on" : ""}" data-bg-key="${esc(pgKey)}" data-bg-page="${n}"${n === page ? ' aria-current="page"' : ""}>${n}</button>`;
    prev = n;
  }
  return `<div class="bg-pager" role="navigation" aria-label="Страницы группы">
    <button type="button" class="bg-pg bg-pg-arr" data-bg-key="${esc(pgKey)}" data-bg-page="${page - 1}"${page <= 1 ? " disabled" : ""} aria-label="Предыдущая страница">‹</button>
    ${cells}
    <button type="button" class="bg-pg bg-pg-arr" data-bg-key="${esc(pgKey)}" data-bg-page="${page + 1}"${page >= totalPages ? " disabled" : ""} aria-label="Следующая страница">›</button>
  </div>`;
}

function sliceGroupCards(status, key, cards) {
  const pgKey = `${status}:${key}`;
  const totalPages = Math.max(1, Math.ceil(cards.length / BOARD_GROUP_PAGE));
  const page = Math.max(1, Math.min(groupPages.get(pgKey) || 1, totalPages));
  if (totalPages > 1) groupPages.set(pgKey, page);
  const start = (page - 1) * BOARD_GROUP_PAGE;
  return { pgKey, page, totalPages, slice: cards.slice(start, start + BOARD_GROUP_PAGE) };
}

function cardsHtml(col, wide) {
  const plain = cards => cards.map(c => boardCardHtml(c, col.status)).join("");
  const flatPaged = cards => {
    const { pgKey, page, totalPages, slice } = sliceGroupCards(col.status, "all", cards);
    if (totalPages <= 1) return plain(slice);
    return `<div class="board-group flat" data-bg-head="${esc(pgKey)}" role="presentation"><span>Стр. ${page} из ${totalPages}</span><b>${cards.length}</b>${boardGroupPagerHtml(pgKey, page, totalPages)}</div><div class="board-group-page" data-bg-wrap="${esc(pgKey)}">${plain(slice)}</div>`;
  };
  if (!wide || isClosedStatus(col.status) || (boardView.sort !== "smart" && boardView.sort !== "deadline")) return flatPaged(col.cards);
  const groups = URGENCY_GROUPS.map(g => ({ g, cards: [] }));
  for (const c of col.cards) groups.find(x => x.g[2](c)).cards.push(c);
  const filled = groups.filter(x => x.cards.length);
  if (filled.length < 2) return flatPaged(col.cards);
  return filled.map(({ g: [key, label], cards }) => {
    const { pgKey, page, totalPages, slice } = sliceGroupCards(col.status, key, cards);
    return `<div class="board-group ${key}" data-bg-head="${esc(pgKey)}" role="presentation"><span>${label}</span><b>${cards.length}</b>${boardGroupPagerHtml(pgKey, page, totalPages)}</div><div class="board-group-page" data-bg-wrap="${esc(pgKey)}">${plain(slice)}</div>`;
  }).join("");
}

function quickFiltersHtml(counts) {
  return `<div class="quick-filters board-quick" role="group" aria-label="Быстрые фильтры доски">
      ${QUICK_FILTERS.map(([key, label]) => `<button type="button" class="qf-chip${boardView.quick === key ? " on" : ""}${counts[key] ? "" : " zero"}" data-board-quick="${key}" aria-pressed="${boardView.quick === key}">${label}<span class="n">${counts[key]}</span></button>`).join("")}
    </div>`;
}

function columnHtml(col, collapsed, expanded, folded) {
  const colorVar = STATUS_COLOR_VAR[col.status] || "--s-draft";
  const wide = col.cards.length >= 4;
  const isFolded = folded.has(col.status);
  const quickOn = !!boardView.quick;
  const count = quickOn ? col.cards.length : col.total;
  const rest = col.total - (col.loaded ?? col.cards.length);
  return `
    <div class="board-col ${isCollapsed(col, collapsed, expanded) ? "collapsed" : ""}${col.overWip ? " over-wip" : ""}${wide ? " wide" : ""}${isFolded ? " folded" : ""}"
         data-status="${esc(col.status)}" style="--col-accent: var(${colorVar});">
      <div class="board-col-head" data-fold="${esc(col.status)}" role="button" tabindex="0" aria-expanded="${isFolded ? "false" : "true"}" title="${isFolded ? "Показать карточки" : "Скрыть карточки"}">
        <svg class="board-col-fold" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>
        <span class="lb" title="${esc(cleanLabel(col.label))}"><span class="dot ${STATUS_DOT_CLASS[col.status] || "draft"}"></span>${esc(cleanLabel(col.label).split("/")[0])}</span>
        <span class="cnt${col.overWip && !quickOn ? " over" : ""}" title="${quickOn ? `По фильтру из ${col.total} в статусе` : col.overWip ? `Серий в этом статусе больше ${col.wipLimit}, команда может не успевать` : "Всего в статусе"}">${count}${quickOn ? `<span class="cnt-of"> из ${col.total}</span>` : col.overWip ? `<span class="cnt-wip"> · лимит ${col.wipLimit}</span>` : ""}</span>
        ${(col.status === "completed" || col.status === "cancelled") && col.total && can("reports.delete") ? `<button class="board-col-purge" data-purge="${esc(col.status)}" title="Удалить все серии из этой колонки" aria-label="Удалить все"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/></svg></button>` : ""}
        <button class="board-col-collapse" data-collapse="${esc(col.status)}" title="Свернуть/развернуть колонку" aria-label="Свернуть/развернуть колонку"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M15 6l-6 6 6 6"/></svg></button>
      </div>
      <div class="board-cards" data-count="${col.cards.length}">
        ${col.cards.length ? cardsHtml(col, wide) : `<div class="board-col-empty">${quickOn ? "нет по фильтру" : boardView.query ? "ничего не нашлось" : "пусто"}</div>`}
      </div>
      ${col.hasMore && rest > 0 ? `<button class="btn ghost board-col-more" data-loadmore="${esc(col.status)}">${quickOn ? `Загрузить остальные (${rest})` : `Показать ещё (${rest})`}</button>` : ""}
    </div>`;
}

function monthOptionsHtml(selected) {
  if (!/^\d{4}-\d{2}$/.test(selected || "")) selected = "";
  const now = new Date();
  const opts = [`<option value="">Все сроки</option>`];
  const values = [];
  for (let i = -1; i <= 6; i++) {
    const d = new Date(now.getFullYear(), now.getMonth() + i, 1);
    values.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`);
  }
  if (selected && !values.includes(selected)) values.push(selected);
  for (const v of values) {
    const [y, m] = v.split("-").map(Number);
    const label = new Date(y, m - 1, 1).toLocaleDateString("ru-RU", { month: "long", year: "numeric" }).replace(" г.", "");
    opts.push(`<option value="${esc(v)}"${v === selected ? " selected" : ""}>Срок: ${esc(label)}</option>`);
  }
  return opts.join("");
}

async function renderBoard(root) {
  if (!lastBoardData) return;
  const mySeq = ++boardRenderSeq;
  let layout;
  try {
    layout = await layoutRequest(lastBoardData.statuses);
  } catch (e) {
    if (mySeq !== boardRenderSeq) return;
    root.innerHTML = `<div class="bento-empty">Не удалось разложить доску: ${esc(e.message || e)}</div>`;
    return;
  }
  if (mySeq !== boardRenderSeq) return;
  if (!layout || !Array.isArray(layout.columns)) {
    root.innerHTML = `<div class="bento-empty">Доска вернулась в непонятном виде. Попробуйте обновить.</div>`;
    return;
  }
  const collapsed = readCollapsed();
  const expanded = readExpanded();
  const folded = readFolded();
  rememberSeries(lastBoardData.statuses);
  const activeCols = layout.columns.filter(c => !isClosedStatus(c.status));
  const active = activeCols.reduce((n, c) => n + (c.total || 0), 0);
  const quickCounts = Object.fromEntries(QUICK_FILTERS.map(([key, , fn]) => [key, activeCols.reduce((n, col) => n + col.cards.filter(fn).length, 0)]));
  const quick = QUICK_FILTERS.find(([key]) => key === boardView.quick);
  const columns = quick
    ? layout.columns.map(col => ({ ...col, loaded: col.cards.length, cards: col.cards.filter(quick[2]) }))
    : layout.columns;
  renderedCols = new Map(columns.map(col => [col.status, col]));
  const canCreateReport = can("reports.create");
  root.innerHTML = `
    <div class="page-header">
      <div>
        <span class="kd-label">Основное · ${active} ${plural(active, "активная серия", "активные серии", "активных серий")}</span>
        <h1>Доска</h1>
      </div>
      <div class="page-header-actions">
        ${canCreateReport ? `<button class="btn" id="board-import-btn">Импорт</button>
        <button class="btn primary" id="board-add-btn"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>Новый проект</button>` : ""}
      </div>
    </div>
    <div class="board-bar">${boardToolbarHtml()}${quickFiltersHtml(quickCounts)}</div>
    <div class="board">${columns.map(col => columnHtml(col, collapsed, expanded, folded)).join("")}</div>
  `;
  wireBoardCards(root);
  wireGroupPagers(root);
  loadAvatars(root);
  wireBoardScroll(root.querySelector(".board"));
  wireBoardToolbar(root);
  wireColumnButtons(root);
  wireBoardHeaderActions(root);
  playBoardCardsIntro(root);
}

function playBoardCardsIntro(root) {
  const bars = root.querySelectorAll(".board-card-progress-track i");
  bars.forEach(el => { el.style.background = "var(--accent-dot)"; });
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      bars.forEach(el => { el.style.width = `${el.dataset.targetWidth}%`; });
    });
  });
}

function getGroupCardsForKey(col, groupKey) {
  if (groupKey === "all") return col.cards;
  const groups = URGENCY_GROUPS.map(g => ({ g, cards: [] }));
  for (const c of col.cards) groups.find(x => x.g[2](c)).cards.push(c);
  const found = groups.find(x => x.g[0] === groupKey);
  return found ? found.cards : col.cards;
}

function wireGroupPagers(scope) {
  scope.querySelectorAll("[data-bg-key][data-bg-page]").forEach(btn => {
    btn.addEventListener("click", ev => {
      ev.stopPropagation();
      if (btn.disabled) return;
      const pgKey = btn.dataset.bgKey;
      const nextPage = Number(btn.dataset.bgPage);
      if (!pgKey || !nextPage) return;
      const [status, groupKey] = pgKey.split(":");
      const prevPage = groupPages.get(pgKey) || 1;
      if (nextPage === prevPage) return;
      const col = renderedCols.get(status);
      const colEl = btn.closest(".board-col");
      const wrapEl = colEl && colEl.querySelector(`[data-bg-wrap="${pgKey}"]`);
      const headEl = colEl && colEl.querySelector(`[data-bg-head="${pgKey}"]`);
      if (!col || !wrapEl || !headEl) return;

      const dir = nextPage > prevPage ? "next" : "prev";
      const allCards = getGroupCardsForKey(col, groupKey);
      groupPages.set(pgKey, nextPage);
      const { page, totalPages, slice } = sliceGroupCards(status, groupKey, allCards);
      playSfx("notebook", { volume: 0.3 });

      const pagerSlot = headEl.querySelector(".bg-pager");
      if (pagerSlot) {
        const tmp = document.createElement("div");
        tmp.innerHTML = boardGroupPagerHtml(pgKey, page, totalPages);
        if (tmp.firstElementChild) pagerSlot.replaceWith(tmp.firstElementChild);
        wireGroupPagers(headEl);
      }
      if (groupKey === "all") {
        const lbl = headEl.querySelector("span");
        if (lbl) lbl.textContent = `Стр. ${page} из ${totalPages}`;
      }

      const reduced = document.documentElement.dataset.motion === "off" || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
      const swap = () => {
        wrapEl.innerHTML = slice.map(c => boardCardHtml(c, col.status)).join("");
        wireBoardCards(wrapEl);
        loadAvatars(wrapEl);
        wrapEl.querySelectorAll(".board-card-progress-track i").forEach(el => {
          el.style.background = "var(--accent-dot)";
          el.style.width = `${el.dataset.targetWidth}%`;
        });
      };
      if (reduced) { swap(); return; }

      wrapEl.classList.remove("turn-in-next", "turn-in-prev", "turn-out-next", "turn-out-prev");
      void wrapEl.offsetWidth;
      wrapEl.classList.add(dir === "next" ? "turn-out-next" : "turn-out-prev");
      clearTimeout(wrapEl._turnTimer);
      wrapEl._turnTimer = setTimeout(() => {
        swap();
        wrapEl.classList.remove("turn-out-next", "turn-out-prev");
        void wrapEl.offsetWidth;
        wrapEl.classList.add(dir === "next" ? "turn-in-next" : "turn-in-prev");
        wrapEl._turnTimer = setTimeout(() => {
          wrapEl.classList.remove("turn-in-next", "turn-in-prev");
        }, 300);
      }, 130);
    });
  });
}

function wireBoardToolbar(root) {
  enhanceSelects(root);
  const search = root.querySelector("#board-search");
  const sort = root.querySelector("#board-sort");
  const season = root.querySelector("#board-season");
  const title = root.querySelector("#board-title");
  const month = root.querySelector("#board-month");
  root.querySelectorAll("[data-board-quick]").forEach(chip => chip.addEventListener("click", () => {
    boardView.quick = boardView.quick === chip.dataset.boardQuick ? "" : chip.dataset.boardQuick;
    groupPages.clear();
    renderBoard(root);
  }));
  if (month) month.addEventListener("change", async () => {
    boardView.month = /^\d{4}-\d{2}$/.test(month.value) ? month.value : "";
    groupPages.clear();
    await loadBoard();
  });
  if (sort) sort.addEventListener("change", () => {
    boardView.sort = sort.value;
    writeSort(boardView.sort);
    groupPages.clear();
    renderBoard(root);
  });
  if (season) season.addEventListener("change", async () => {
    boardView.seasonId = parseInt(season.value, 10) || 0;
    boardView.titleId = 0;
    if (boardView.seasonId) await ensureTitlesLoaded(boardView.seasonId);
    await loadBoard();
  });
  if (title) title.addEventListener("change", async () => {
    boardView.titleId = parseInt(title.value, 10) || 0;
    await loadBoard();
  });
  if (search) {
    let timer = null;
    search.addEventListener("input", () => {
      clearTimeout(timer);
      timer = setTimeout(async () => {
        if (!search.isConnected) return;
        boardView.query = search.value;
        await renderBoard(root);
        const again = root.querySelector("#board-search");
        if (again) { again.focus(); again.setSelectionRange(again.value.length, again.value.length); }
      }, 180);
    });
  }
}

function wireColumnButtons(root) {
  root.querySelectorAll("[data-fold]").forEach(head => {
    const toggle = () => {
      const colEl = head.closest(".board-col");
      if (colEl.classList.contains("collapsed")) return;
      const set = readFolded();
      const now = colEl.classList.toggle("folded");
      if (now) set.add(head.dataset.fold); else set.delete(head.dataset.fold);
      writeFolded(set);
      head.setAttribute("aria-expanded", now ? "false" : "true");
      head.title = now ? "Показать карточки" : "Скрыть карточки";
    };
    head.addEventListener("click", e => { if (!e.target.closest("button")) toggle(); });
    head.addEventListener("keydown", e => { if ((e.key === "Enter" || e.key === " ") && e.target === head) { e.preventDefault(); toggle(); } });
  });
  root.querySelectorAll("[data-collapse]").forEach(btn => {
    btn.addEventListener("click", e => {
      e.stopPropagation();
      const status = btn.dataset.collapse;
      const colEl = root.querySelector(`.board-col[data-status="${status}"]`);
      const set = readCollapsed(), open = readExpanded();
      const now = colEl.classList.toggle("collapsed");
      if (now) { set.add(status); open.delete(status); } else { set.delete(status); open.add(status); }
      writeCollapsed(set);
      writeExpanded(open);
    });
  });
  root.querySelectorAll("[data-purge]").forEach(btn => {
    btn.addEventListener("click", e => { e.stopPropagation(); purgeColumn(root, btn); });
    btn.addEventListener("keydown", e => e.stopPropagation());
  });
  root.querySelectorAll("[data-loadmore]").forEach(btn => {
    btn.addEventListener("click", async () => {
      const status = btn.dataset.loadmore;
      const column = lastBoardData.statuses.find(c => c.status === status);
      const offset = column ? column.reports.length : 0;
      btn.disabled = true;
      btn.textContent = "Загрузка…";
      try {
        const res = await apiGet(`/board/column/${status}`, {
          offset, limit: 60,
          season_id: boardView.seasonId || undefined,
          title_id: boardView.titleId || undefined,
          month: boardView.month || undefined,
        });
        if (column) {
          column.reports = column.reports.concat(res.reports);
          column.has_more = res.has_more;
          column.total = res.total ?? column.total;
        }
        await renderBoard(root);
      } catch (e) {
        toast(`Не удалось догрузить колонку: ${e.message}`, "error");
        btn.disabled = false;
        btn.textContent = "Показать ещё";
      }
    });
  });
}

// «Удалить все» в колонках «Завершено» / «Отменено»: берёт все серии колонки с учётом текущих фильтров (не только
// показанные), спрашивает подтверждение и удаляет по одной. Сервер кладёт каждую в корзину на 7 дней.
async function purgeColumn(root, btn) {
  const status = btn.dataset.purge;
  const filters = { season_id: boardView.seasonId || undefined, title_id: boardView.titleId || undefined, month: boardView.month || undefined };
  btn.disabled = true;
  let ids = [];
  try {
    for (let offset = 0; ; ) {
      const res = await apiGet(`/board/column/${status}`, { offset, limit: 100, ...filters });
      const page = (res.reports || []).map(r => r.public_id).filter(Boolean);
      ids = ids.concat(page);
      offset += page.length;
      if (!res.has_more || !page.length) break;
    }
  } catch (e) {
    toast(`Не удалось получить список серий: ${e.message}`, "error");
    btn.disabled = false;
    return;
  }
  btn.disabled = false;
  if (!ids.length) { toast("В колонке нечего удалять."); return; }
  const label = status === "completed" ? "завершённых" : "отменённых";
  const scoped = filters.season_id || filters.title_id || filters.month ? " (с учётом выбранных фильтров)" : "";
  const ok = await askConfirm(`Удалить все ${ids.length} ${label} серий${scoped}?

`
    + "Вместе с каждой серией удалятся её файлы, заметки, роли и чек-листы. "
    + "Удалённое 7 дней лежит в корзине, потом стирается навсегда.", { yes: `Удалить ${ids.length}`, danger: true });
  if (!ok) return;
  btn.disabled = true;
  let deleted = 0, pending = 0, failed = 0;
  try {
    for (const [i, id] of ids.entries()) {
      btn.title = `Удаляю ${i + 1} из ${ids.length}…`;
      try {
        const res = await apiPost(`/report/${encodeURIComponent(id)}/delete`, {});
        if (res.deleted) deleted++; else if (res.pending_approval) pending++; else failed++;
      } catch { failed++; }
    }
  } finally {
    btn.disabled = false;
  }
  const parts = [deleted && `удалено ${deleted}`, pending && `на подтверждение владельцу ${pending}`, failed && `не вышло ${failed}`].filter(Boolean);
  toast(`Готово: ${parts.join(", ")}.`, failed ? "error" : "success");
  await loadBoard();
}

function reportCreateFormHtml(filePicked) {
  const seasons = seasonsList || [];
  const fileName = filePicked ? filePicked.split(/[\\/]/).pop() : "";
  const guessedTitle = fileName ? fileName.replace(/\.[^.]+$/, "") : "";
  return `
    <h2>${filePicked ? "📥 Импорт файла" : "＋ Новый проект"}</h2>
    ${filePicked ? `<div class="sub" style="margin:-8px 0 12px;">Файл: ${esc(fileName)}</div>` : ""}
    <label class="field-label">Название</label>
    <input type="text" id="rc-title" class="input" placeholder="Название серии" value="${esc(guessedTitle)}" maxlength="200">
    <label class="field-label">Сезон</label>
    <select id="rc-season" class="input">
      <option value="0">Без сезона</option>
      ${seasons.map(s => `<option value="${s.id}">${esc(s.name)}</option>`).join("")}
    </select>
    <label class="field-label">Тайтл</label>
    <select id="rc-title-id" class="input" disabled>
      <option value="0">Сначала выберите сезон</option>
    </select>
    <label class="field-label">Приоритет</label>
    <select id="rc-priority" class="input">
      ${Object.entries(PRIORITY_LABELS).map(([v, l]) => `<option value="${v}" ${v === "normal" ? "selected" : ""}>${esc(l)}</option>`).join("")}
    </select>
    <label class="field-label">Срок (необязательно)</label>
    <input type="date" id="rc-deadline" class="input">
    <div class="sheet-actions">
      <button class="btn ghost" data-close>Отмена</button>
      <button class="btn primary" id="rc-submit">Создать</button>
    </div>`;
}

async function openCreateProjectDialog(filePicked) {
  await ensureSeasonsLoaded();
  const overlay = openSheet(reportCreateFormHtml(filePicked));
  const sheet = overlay.querySelector(".sheet");
  sheet.querySelector("[data-close]").addEventListener("click", () => overlay.remove());

  const seasonSel = sheet.querySelector("#rc-season");
  const titleSel = sheet.querySelector("#rc-title-id");
  seasonSel.addEventListener("change", async () => {
    const seasonId = parseInt(seasonSel.value, 10) || 0;
    if (!seasonId) {
      titleSel.innerHTML = `<option value="0">Сначала выберите сезон</option>`;
      titleSel.disabled = true;
      return;
    }
    titleSel.disabled = true;
    titleSel.innerHTML = `<option value="0">Загрузка…</option>`;
    const titles = await ensureTitlesLoaded(seasonId);
    titleSel.innerHTML = `<option value="0">Без привязки к тайтлу</option>${titles.map(t => `<option value="${t.id}">${esc(t.name)}</option>`).join("")}`;
    titleSel.disabled = false;
  });

  sheet.querySelector("#rc-submit").addEventListener("click", async () => {
    const title = sheet.querySelector("#rc-title").value.trim();
    if (!title) { toast("Название обязательно.", "error"); return; }
    const btn = sheet.querySelector("#rc-submit");
    btn.disabled = true;
    btn.textContent = "Создаю…";
    try {
      const res = await apiPost("/reports", {
        title,
        title_id: parseInt(titleSel.value, 10) || undefined,
        priority: sheet.querySelector("#rc-priority").value,
        deadline: sheet.querySelector("#rc-deadline").value || undefined,
      });
      if (filePicked) {
        try {
          await invoke("upload_report_file", { reportId: res.public_id, filePath: filePicked, initData: state.token || "" });
        } catch (e) {
          toast(`Проект создан (${res.public_id}), но файл не прикрепился: ${e}`, "error");
        }
      }
      toast(`Проект создан: ${res.public_id}`);
      overlay.remove();
      await loadBoard();
    } catch (e) {
      toast(`Не удалось создать проект: ${e.message}`, "error");
      btn.disabled = false;
      btn.textContent = "Создать";
    }
  });
}

function wireBoardHeaderActions(root) {
  const addBtn = root.querySelector("#board-add-btn");
  const importBtn = root.querySelector("#board-import-btn");
  if (addBtn) addBtn.addEventListener("click", () => openCreateProjectDialog(null));
  if (importBtn) importBtn.addEventListener("click", async () => {
    const filters = [{ name: "Медиа и документы", extensions: ATTACH_EXTENSIONS }];
    const picked = await pickInputFile(filters);
    if (picked) openCreateProjectDialog(picked);
  });
}

export async function loadBoard() {
  const mySeq = ++boardLoadSeq;
  const owner = state.telegramId || "anon";
  if (lastSortOwner !== owner) {
    lastSortOwner = owner;
    boardView.sort = readSort();
  }
  const root = $("#board-body");
  tabSkeleton(root, dialogSkeletonHtml(5, "cards"));
  await ensureSeasonsLoaded();
  if (mySeq !== boardLoadSeq) return false;
  try {
    const data = await apiGet("/board", {
      season_id: boardView.seasonId || undefined,
      title_id: boardView.titleId || undefined,
      month: boardView.month || undefined,
    });
    if (mySeq !== boardLoadSeq) return false;
    lastBoardData = data;
  } catch (e) {
    if (mySeq !== boardLoadSeq) return false;
    root.innerHTML = `<div class="bento-empty">Не удалось загрузить доску: ${esc(e.message)}</div>`;
    return false;
  }
  await renderBoard(root);
}
