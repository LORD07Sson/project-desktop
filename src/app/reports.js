
import { state, can } from "./state.js";
import { epRanges, pipelinePct, plural } from "./utils.js";
import { personName, loadPeopleNames } from "./people-names.js";
import { assignDialog } from "./assign.js";
import { apiGet, apiPost, openSheet, toast, mediaUrl } from "./api.js";
import { $, $all, esc, initials, isOverdue, STATUS_DOT_CLASS, STATUS_COLOR_VAR, PRIORITY_LABELS, showContextMenu } from "./utils.js";
import { openReportDetail } from "./report-detail.js";
import { isFavorite, toggleFavorite, favoriteIds } from "./favorites.js";
import { loadAvatars } from "./profile.js";
import { applyDensity } from "./density.js";
import { enhanceSelects } from "./fancy-select.js";
import { liquidShow } from "./motion.js";
import { rollText } from "./roll-digits.js";

export const PAGE_SIZE = 100;
const AUTO_PAGES = 10;
let listPage = 0;

export function currentFilters(page = 0, quick = state.quickFilter) {
  const params = {
    q: $("#search-input").value.trim(),
    status: $("#status-filter").value,
    priority: $("#priority-filter").value,
    sort: "new",
    page_size: PAGE_SIZE,
  };
  const assignee = $("#assignee-filter").value;
  if (quick === "mine") params.assignee = "me";
  else if (assignee) params.assignee = assignee;
  if (quick === "overdue") params.overdue = 1;
  if (quick === "unassigned") params.unassigned = 1;
  const titleId = $("#title-filter").value;
  const seasonId = $("#season-filter").value;
  if (titleId) params.title_id = titleId;
  else if (seasonId) params.season_id = seasonId;
  if (page) params.page = page;
  return params;
}


function fillAssigneeFilter() {
  const sel = $("#assignee-filter");
  const current = sel.value;
  if (sel.options.length - 1 === state.users.length) return;
  sel.innerHTML = `<option value="">Все исполнители</option>` +
    state.users.map(u => `<option value="${u.telegram_id}">${esc(u.name)}</option>`).join("");
  sel.value = current;
}

let seasonsLoaded = false;
async function fillSeasonFilter() {
  if (seasonsLoaded) return;
  try {
    const d = await apiGet("/public/seasons");
    const sel = $("#season-filter");
    const current = sel.value;
    sel.innerHTML = `<option value="">Все сезоны</option>` +
      (d.seasons || []).map(x => `<option value="${x.id}">${esc(x.name)}</option>`).join("");
    sel.value = current;
    seasonsLoaded = true;
  } catch (_) { }
}

async function fillTitleFilter(seasonId, selectedTitleId = "") {
  const sel = $("#title-filter");
  sel.innerHTML = `<option value="">Все тайтлы</option>`;
  sel.disabled = !seasonId;
  if (!seasonId) return;
  try {
    const d = await apiGet(`/public/seasons/${seasonId}/titles`);
    sel.innerHTML = `<option value="">Все тайтлы</option>` +
      (d.titles || []).map(t => `<option value="${t.id}">${esc(t.name)}</option>`).join("");
    sel.value = selectedTitleId;
  } catch (_) { }
}


function presetsKey() { return `project_list_presets_${state.telegramId || "anon"}`; }
function loadPresets() {
  try { return JSON.parse(localStorage.getItem(presetsKey()) || "[]"); } catch (_) { return []; }
}
function savePresets(list) {
  try { localStorage.setItem(presetsKey(), JSON.stringify(list)); } catch (_) { }
}

const LIST_VIEW_COLUMNS = [
  ["status", "Статус"], ["stage", "Этап"], ["deadline", "Срок"],
  ["progress", "Готовность"], ["team", "Команда"], ["actions", "Быстрые действия"],
];
const DEFAULT_LIST_VIEW = {
  visibleColumns: ["select", "series", ...LIST_VIEW_COLUMNS.map(([key]) => key).filter(key => key !== "stage")],
  density: "compact",
  groupByTitle: true,
};
const LIST_SORT_FIELDS = new Set(["public_id", "status", "pipeline_stage", "deadline"]);

function listViewKey(version = 3) { return `project_list_view${version}_${state.telegramId || "anon"}`; }
function normalizeListView(view = {}) {
  const available = new Set(["select", "series", ...LIST_VIEW_COLUMNS.map(([key]) => key)]);
  const requested = Array.isArray(view.visibleColumns) ? view.visibleColumns : DEFAULT_LIST_VIEW.visibleColumns;
  const visibleColumns = [...new Set(["select", "series", ...requested.filter(key => available.has(key))])];
  return { visibleColumns, density: view.density === "compact" ? "compact" : "comfortable", groupByTitle: !!view.groupByTitle };
}
function loadListView() {
  try {
    const saved = JSON.parse(localStorage.getItem(listViewKey()) || "null");
    if (saved) return normalizeListView(saved);
    const legacy = JSON.parse(localStorage.getItem(listViewKey(2)) || "null");
    return normalizeListView(legacy ? { ...legacy, groupByTitle: true } : DEFAULT_LIST_VIEW);
  } catch (_) { return normalizeListView(DEFAULT_LIST_VIEW); }
}
function saveListView(view) {
  const normalized = normalizeListView(view);
  try { localStorage.setItem(listViewKey(), JSON.stringify(normalized)); } catch (_) { }
  return normalized;
}
function applyListView(view = loadListView()) {
  const normalized = normalizeListView(view);
  const table = $(".tab-panel[data-panel='list'] .content table");
  if (!table) return;
  table.dataset.density = normalized.density;
  const visible = new Set(normalized.visibleColumns);
  table.querySelectorAll("[data-list-col]").forEach(cell => {
    cell.hidden = !visible.has(cell.dataset.listCol);
  });
}

window.addEventListener("project:density", e => {
  const d = e.detail === "compact" ? "compact" : "comfortable";
  const cur = loadListView();
  if (cur.density !== d) applyListView(saveListView({ ...cur, density: d }));
});

function listViewDialog() {
  const current = loadListView();
  const visible = new Set(current.visibleColumns);
  let density = current.density;
  const overlay = openSheet(`
    <div class="lv-head">
      <div><h2>Вид списка</h2><p class="list-view-hint">Сохраняется локально для текущего аккаунта.</p></div>
      <button type="button" class="icon-btn" data-close aria-label="Закрыть">✕</button>
    </div>
    <div class="lv-sec-lbl">Столбцы таблицы</div>
    <div class="list-view-options">
      ${LIST_VIEW_COLUMNS.map(([key, label]) => `
        <label class="list-view-option"><input type="checkbox" data-view-column="${key}" ${visible.has(key) ? "checked" : ""}><i class="lv-chk" aria-hidden="true"></i><span>${label}</span></label>
      `).join("")}
    </div>
    <div class="lv-sec-lbl">Отображение</div>
    <label class="list-view-option list-view-group"><input type="checkbox" id="list-view-group" ${current.groupByTitle ? "checked" : ""}><i class="lv-chk" aria-hidden="true"></i><span>Группировать по тайтлу<small>сводка и сворачивание серий по каждому тайтлу</small></span></label>
    <div class="lv-density-row">
      <span>Плотность строк</span>
      <div class="lv-seg" role="radiogroup" aria-label="Плотность строк">
        <button type="button" data-lv-density="compact" class="${density === "compact" ? "on" : ""}">Компактная</button>
        <button type="button" data-lv-density="comfortable" class="${density === "comfortable" ? "on" : ""}">Обычная</button>
      </div>
    </div>
    <div class="sheet-actions list-view-actions">
      <button class="btn ghost" id="list-view-reset">Сбросить</button>
      <button class="btn ghost" data-close>Отмена</button>
      <button class="btn primary" id="list-view-apply">Применить</button>
    </div>
  `);
  const close = () => overlay.remove();
  overlay.querySelectorAll("[data-close]").forEach(b => b.addEventListener("click", close));
  overlay.querySelectorAll("[data-lv-density]").forEach(b => b.addEventListener("click", () => {
    density = b.dataset.lvDensity;
    overlay.querySelectorAll("[data-lv-density]").forEach(x => x.classList.toggle("on", x === b));
  }));
  overlay.querySelector("#list-view-apply").addEventListener("click", () => {
    const next = {
      visibleColumns: ["select", "series", ...[...overlay.querySelectorAll("[data-view-column]:checked")].map(input => input.dataset.viewColumn)],
      density,
      groupByTitle: overlay.querySelector("#list-view-group").checked,
    };
    applyListView(saveListView(next));
    if (next.density !== current.density) applyDensity(next.density);
    if (next.groupByTitle !== current.groupByTitle) renderReports();
    close();
    toast("Вид списка сохранён.", "success");
  });
  overlay.querySelector("#list-view-reset").addEventListener("click", () => {
    applyListView(saveListView(DEFAULT_LIST_VIEW));
    applyDensity(DEFAULT_LIST_VIEW.density);
    renderReports();
    close();
    toast("Настройки вида сброшены.", "success");
  });
}

function filterSnapshot() {
  return {
    q: $("#search-input").value.trim(),
    status: $("#status-filter").value,
    priority: $("#priority-filter").value,
    assignee: $("#assignee-filter").value,
    seasonId: $("#season-filter").value,
    titleId: $("#title-filter").value,
    quick: state.quickFilter,
    sort: { ...state.sort },
    view: loadListView(),
  };
}

async function applySnapshot(f) {
  $("#search-input").value = f.q || "";
  $("#status-filter").value = f.status || "";
  $("#priority-filter").value = f.priority || "";
  $("#assignee-filter").value = f.assignee || "";
  $("#season-filter").value = f.seasonId || "";
  await fillTitleFilter(f.seasonId || "", f.titleId || "");
  setQuickFilter(f.quick || null);
  if (f.sort && LIST_SORT_FIELDS.has(f.sort.field)) {
    state.sort = { field: f.sort.field, dir: f.sort.dir === "desc" ? "desc" : "asc" };
    updateSortHeaders();
  }
  if (f.view) applyListView(saveListView(f.view));
  await loadReports();
}

function deletePreset(id) {
  savePresets(loadPresets().filter(p => p.id !== id));
  renderPresetChips();
}

export function renderPresetChips() {
  const root = $("#preset-chips");
  if (!root) return;
  root.innerHTML = loadPresets().map(p => `
    <span class="qf-chip preset-chip" data-preset="${esc(p.id)}" title="Применить фильтр «${esc(p.name)}» · правый клик — удалить">
      <span class="preset-chip-name">${esc(p.name)}</span>
      <button type="button" class="preset-chip-del" data-preset-del="${esc(p.id)}" title="Удалить фильтр" aria-label="Удалить фильтр «${esc(p.name)}»">×</button>
    </span>`).join("");
  root.querySelectorAll("[data-preset]").forEach(chip => {
    const preset = loadPresets().find(p => p.id === chip.dataset.preset);
    if (!preset) return;
    chip.addEventListener("click", e => {
      if (e.target.closest("[data-preset-del]")) return;
      applySnapshot(preset.filters);
      toast(`Фильтр «${preset.name}» применён.`);
    });
    chip.addEventListener("contextmenu", e => {
      e.preventDefault();
      showContextMenu(e.clientX, e.clientY, [
        { label: "Применить", icon: "checkcircle", action: () => applySnapshot(preset.filters) },
        { label: "Удалить", icon: "trash", danger: true, action: () => deletePreset(preset.id) },
      ]);
    });
  });
  root.querySelectorAll("[data-preset-del]").forEach(btn => {
    btn.addEventListener("click", e => {
      e.stopPropagation();
      deletePreset(btn.dataset.presetDel);
    });
  });
}

function savePresetDialog() {
  const overlay = openSheet(`
    <h2>Сохранить фильтр</h2>
    <label class="field-label" for="dlg-preset-name">Название</label>
    <div class="row"><input type="text" id="dlg-preset-name" maxlength="40" placeholder="Например: мои срочные"></div>
    <div class="sheet-actions">
      <button class="btn ghost" data-close>Отмена</button>
      <button class="btn primary" id="dlg-apply">Сохранить</button>
    </div>
  `);
  const input = overlay.querySelector("#dlg-preset-name");
  input.focus();
  const save = () => {
    const name = input.value.trim();
    if (!name) { toast("Введите название фильтра.", "error"); return; }
    const list = loadPresets().filter(p => p.name !== name);
    list.push({ id: String(Date.now()), name, filters: filterSnapshot() });
    savePresets(list);
    renderPresetChips();
    overlay.remove();
    toast(`Фильтр «${name}» сохранён.`, "success");
  };
  overlay.querySelector("[data-close]").addEventListener("click", () => overlay.remove());
  overlay.querySelector("#dlg-apply").addEventListener("click", save);
  input.addEventListener("keydown", e => { if (e.key === "Enter") save(); });
}

export function listNeighbors(publicId) {
  if (state.activeTab !== "list") return null;
  const idx = state.reports.findIndex(r => r.public_id === publicId);
  if (idx === -1) return null;
  return {
    prev: idx > 0 ? state.reports[idx - 1].public_id : null,
    next: idx < state.reports.length - 1 ? state.reports[idx + 1].public_id : null,
  };
}

const EP_FORMS = [
  /^(.*?)[,\s—–-]+(?:серия|эп\.?|ep\.?)\s*(\d+)\s*$/i,
  /^(.*?)\s[—–-]\s*(\d+)\s*$/,
  /^()(\d+)(?:-?я)?\s*серия\s*$/i,
  /^()(?:серия|эп\.?|ep\.?)\s*(\d+)\s*$/i,
];
export function seriesParts(r) {
  const raw = String(r.title || "").trim();
  const m = EP_FORMS.map(re => raw.match(re)).find(Boolean);
  const num = m ? Number(m[2]) : null;
  if (r.title_name) {
    const ep = r.episode ? `серия ${r.episode}` : m ? `серия ${num}` : "";
    const sub = m ? "" : raw;
    return { name: r.title_name, ep, sub: sub && sub !== r.title_name ? sub : "" };
  }
  if (m && m[1].trim()) return { name: m[1].trim(), ep: `серия ${num}`, sub: "" };
  return { name: raw || r.public_id, ep: "", sub: "" };
}

const dayShift = n => { const d = new Date(); d.setDate(d.getDate() + n); return d.toLocaleDateString("sv"); };
export const daysTo = iso => Math.round((new Date(`${String(iso).slice(0, 10)}T00:00`) - new Date(`${dayShift(0)}T00:00`)) / 864e5);
export async function nearDeadlines() {
  const d = can("reports.calendar") ? await apiGet("/calendar/deadlines", { from: dayShift(-46), to: dayShift(16) }).catch(() => null) : null;
  return [...(d?.reports || []), ...(d?.undated || [])].filter(r => r.status !== "cancelled");
}
export function dueText(r) {
  if (!r.deadline) return ["", "без срока"];
  const n = daysTo(r.deadline);
  if (n < 0) return ["late", `опоздание ${-n} ${plural(-n, "день", "дня", "дней")}`];
  return n === 0 ? ["soon", "сдать сегодня"] : n === 1 ? ["soon", "сдать завтра"] : ["", `через ${n} ${plural(n, "день", "дня", "дней")}`];
}

export function posterSrc(url) {
  return url ? mediaUrl("/img_proxy", { url }) : "";
}

export function priorityFlagHtml(p) {
  if (p === "urgent") return `<span class="ls-prio urgent" title="Срочный">🔥 срочно</span>`;
  if (p === "high") return `<span class="ls-prio high" title="Высокий приоритет">🔥</span>`;
  if (p === "low") return `<span class="ls-prio low" title="Низкий приоритет">низкий</span>`;
  return "";
}

const STATUS_PCT = { draft: 6, working: 45, revision: 60, review: 75, completed: 100, cancelled: 0 };
const cleanStatus = s => String(s || "").replace(/^[^\p{L}\p{N}]+/u, "");
function stageLabel(r) {
  const roles = r.pipeline_roles || [];
  if (!roles.length) return "—";
  return r.status === "completed" ? "Готово" : roles[Math.min(r.pipeline_stage ?? 0, roles.length - 1)];
}
function progressPct(r) {
  const roles = r.pipeline_roles || [];
  if (r.status === "completed") return 100;
  const pct = roles.length ? pipelinePct(r) : null;
  return pct ?? STATUS_PCT[r.status] ?? 0;
}

export function deadlineCellHtml(r, overdue) {
  if (!r.deadline) return `<span class="ls-dl-none is-empty" title="Без срока">—</span>`;
  const deadline = String(r.deadline);
  const dateKey = deadline.slice(0, 10);
  const time = deadline.match(/[ T](\d{2}:\d{2})/);
  const now = new Date();
  const todayParts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/Moscow", year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(now);
  const todayPart = key => todayParts.find(part => part.type === key)?.value || "00";
  const todayKey = `${todayPart("year")}-${todayPart("month")}-${todayPart("day")}`;
  const today = Date.parse(`${todayKey}T00:00:00Z`);
  const days = Math.round((Date.parse(`${dateKey}T00:00:00Z`) - today) / 86400000);
  const date = `${dateKey.slice(8, 10)}.${dateKey.slice(5, 7)}${time ? ` · ${time[1]} МСК` : ""}`;
  if (r.status === "completed" || r.status === "cancelled") return `<span class="ls-dl-none">${date}</span>`;
  const dueAt = time
    ? Date.parse(`${dateKey}T${time[1]}:00+03:00`)
    : Date.parse(`${dateKey}T23:59:59+03:00`);
  const lateDays = time ? Math.floor((Date.now() - dueAt) / 86400000) : -days;
  const [txt, cls] = overdue ? [lateDays > 0 ? `просрочено ${lateDays} дн.` : "просрочено", "late"]
    : days < 0 ? ["срок снят", "ok"]
    : days === 0 ? ["сегодня", "late"] : days === 1 ? ["завтра", "soon"] : days <= 3 ? [`через ${days} дн.`, "soon"] : [`через ${days} дн.`, "ok"];
  const short = overdue ? (lateDays > 0 ? `−${lateDays} дн.` : "просрочено") : txt;
  return `<span class="ls-dl-pill ${cls}" title="Срок: ${date}${overdue ? ` · ${txt}` : ""}">${short}</span><span class="ls-dl-date">${dateKey.slice(8, 10)}.${dateKey.slice(5, 7)}</span>`;
}

const lateMs = r => {
  if (!isOverdue(r)) return 0;
  const m = String(r.deadline || "").match(/^(\d{4}-\d{2}-\d{2})(?:[ T](\d{2}:\d{2}))?/);
  return m ? Math.max(1, Date.now() - Date.parse(`${m[1]}T${m[2] || "23:59"}:00+03:00`)) : 1;
};

function waitingFor(r) {
  if (isClosed(r)) return [];
  return (r.waiting_for || []).map(w => ({ ...w, name: w.telegram_id ? personName(w.telegram_id, w.name) : w.name }));
}

function waitHtml(r) {
  if (isClosed(r)) return "";
  const people = waitingFor(r);
  const names = people.map(w => w.name || w.role);
  if (!names.length) {
    const stage = stageLabel(r);
    return stage === "—" ? "" : `<span class="ls-wait">${esc(stage)}</span>`;
  }
  const shown = names.slice(0, 2);
  const title = people.map(w => (w.name ? `${w.name} (${w.role})` : w.role)).join(", ");
  return `<span class="ls-wait" title="Ждём: ${esc(title)}"><i>ждём</i> ${esc(shown.join(", "))}${names.length > 2 ? ` <i>+${names.length - 2}</i>` : ""}</span>`;
}

function idleHtml(r) {
  if (!r.stuck) return "";
  const d = r.idle_days;
  if (!d) return `<span class="ls-stuck">застряло</span>`;
  const level = d >= 14 ? " is-long" : d >= 7 ? " is-mid" : "";
  return `<span class="ls-stuck${level}" title="Без сдач и смены статуса ${d} ${plural(d, "день", "дня", "дней")}">стоит ${d} дн.</span>`;
}

function nextOf(items) {
  const num = r => Number(seriesParts(r).ep.replace(/\D/g, "")) || Infinity;
  return items.filter(r => !isClosed(r)).sort((a, b) =>
    String(a.deadline || "9999").localeCompare(String(b.deadline || "9999")) || num(a) - num(b) || String(a.public_id).localeCompare(String(b.public_id)))[0] || null;
}

async function fetchReports(quick) {
  const first = await apiGet("/reports", currentFilters(0, quick));
  const list = first.reports || [];
  const pages = Math.min(AUTO_PAGES, Math.ceil((first.total || 0) / PAGE_SIZE));
  let last = 0;
  if (pages > 1) {
    const rest = await Promise.all(Array.from({ length: pages - 1 }, (_, i) => apiGet("/reports", currentFilters(i + 1, quick)).catch(() => null)));
    const known = new Set(list.map(r => r.public_id));
    for (const page of rest) {
      if (!page) break;
      last++;
      for (const r of page.reports || []) if (!known.has(r.public_id)) { known.add(r.public_id); list.push(r); }
    }
  }
  return { reports: list, total: first.total || 0, page: last };
}

let reportsLoadSeq = 0;

export async function loadReports() {
  const mySeq = ++reportsLoadSeq;
  const statusbar = $("#statusbar");
  const skeleton = $("#skeleton");
  const table = $(".content table");
  // DevSkim: ignore DS172411
  const skeletonTimer = setTimeout(() => {
    skeleton.hidden = false;
    requestAnimationFrame(() => skeleton.classList.add("visible"));
  }, 100);
  table.classList.add("loading");
  fillAssigneeFilter();
  fillSeasonFilter();
  renderPresetChips();
  listPage = 0;
  let ok = true;
  try {
    const [r] = await Promise.all([fetchReports(state.quickFilter), loadPeopleNames()]);
    if (mySeq !== reportsLoadSeq) return false;
    listPage = r.page;
    let reports = r.reports;
    let total = r.total || 0;
    const local = localQuickFilter();
    if (local) {
      reports = reports.filter(local);
      total = reports.length;
    }
    state.reports = reports;
    state.total = total;
    sortLocally();
    renderReports();
    refreshQuickCounts(SERVER_QUICK.has(state.quickFilter) ? null : r.reports);
  } catch (e) {
    if (mySeq !== reportsLoadSeq) return false;
    ok = false;
    toast(`Не удалось загрузить список: ${e.message}`, "error");
    statusbar.textContent = "Ошибка загрузки.";
  } finally {
    clearTimeout(skeletonTimer);
    if (mySeq === reportsLoadSeq) {
      skeleton.classList.remove("visible");
      setTimeout(() => { skeleton.hidden = true; }, 180); // DevSkim: ignore DS172411
      table.classList.remove("loading");
    }
  }
  return ok;
}

export async function loadMoreReports() {
  const btn = $("#list-more");
  const prevText = btn.textContent;
  btn.disabled = true;
  btn.textContent = "Загрузка…";
  try {
    const r = await apiGet("/reports", currentFilters(listPage + 1));
    listPage += 1;
    const known = new Set(state.reports.map(x => x.public_id));
    let fresh = (r.reports || []).filter(x => !known.has(x.public_id));
    const local = localQuickFilter();
    if (local) fresh = fresh.filter(local);
    state.reports = state.reports.concat(fresh);
    state.total = r.total || state.total;
    sortLocally();
    renderReports();
  } catch (e) {
    btn.textContent = prevText;
    toast(`Не удалось догрузить список: ${e.message}`, "error");
  } finally {
    btn.disabled = false;
  }
}

export function sortLocally() {
  const { field, dir } = state.sort;
  const mul = dir === "asc" ? 1 : -1;
  const closed = r => r.status === "completed" || r.status === "cancelled";
  state.reports.sort((a, b) => {
    if (field === "public_id" && dir === "asc" && closed(a) !== closed(b)) return closed(a) ? 1 : -1;
    const av = a[field], bv = b[field];
    const aEmpty = av == null || av === "";
    const bEmpty = bv == null || bv === "";
    if (aEmpty && bEmpty) return 0;
    if (aEmpty) return 1;
    if (bEmpty) return -1;
    if (av < bv) return -1 * mul;
    if (av > bv) return 1 * mul;
    return 0;
  });
}

function updateSortHeaders() {
  $all("thead th[data-sort]").forEach(th => {
    const active = th.dataset.sort === state.sort.field;
    th.classList.toggle("sorted", active);
    th.classList.toggle("asc", active && state.sort.dir === "asc");
  });
}

export function assigneesHtml(list, max = 3) {
  if (!list || !list.length) return `<span class="no-assignee">не назначен</span>`;
  const shown = list.slice(0, max);
  const bubbles = shown.map(a => `<span class="avatar-bubble" data-avatar-for="${a.telegram_id}" title="${esc(a.name)}">${esc(initials(a.name))}</span>`).join("");
  const more = list.length > max ? `<span class="avatar-more">+${list.length - max}</span>` : "";
  return `<span class="avatar-stack">${bubbles}</span>${more}`;
}

let lastCheckedIndex = null;

let kbFocusId = null;
const groupKeyOf = r => (r.title_id ? `t${r.title_id}` : `n${seriesParts(r).name}`);
const isClosed = r => r.status === "completed" || r.status === "cancelled";
const seriesCount = n => `${n} ${n % 10 === 1 && n % 100 !== 11 ? "серия" : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? "серии" : "серий"}`;

const FOLD_KEY = "project_list_folds";
let folds = null;
function foldState() {
  if (!folds) {
    try { folds = JSON.parse(localStorage.getItem(FOLD_KEY) || "{}") || {}; } catch (_) { folds = {}; }
  }
  return folds;
}
function isFolded(key, fallback) {
  const v = foldState()[key];
  return typeof v === "boolean" ? v : fallback;
}
function setFolded(key, on) {
  foldState()[key] = on;
  try { localStorage.setItem(FOLD_KEY, JSON.stringify(folds)); } catch (_) { }
}

function groupedByTitle(list) {
  const groups = new Map();
  for (const r of list) {
    const key = groupKeyOf(r);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(r);
  }
  return groups;
}

function urgencyOrder(a, b) {
  const late = Math.max(...b.items.map(lateMs)) - Math.max(...a.items.map(lateMs));
  if (late) return late;
  const due = g => String(nextOf(g.items)?.deadline || "9999");
  return due(a).localeCompare(due(b)) || Math.max(...b.items.map(r => r.idle_days || 0)) - Math.max(...a.items.map(r => r.idle_days || 0));
}

function arrangeSections(list, grouping) {
  if (grouping) {
    const filtered = hasActiveFilters();
    const groups = [...groupedByTitle(list).entries()].map(([key, items]) => {
      const open = items.filter(r => !isClosed(r));
      const closed = items.filter(isClosed);
      const foldDone = open.length > 0 && closed.length > 0;
      return { kind: "group", key, items: [...open, ...closed], allClosed: !open.length, doneAt: foldDone ? closed[0].public_id : "", doneFolded: foldDone && !filtered && isFolded(`${key}:done`, true) };
    });
    const active = groups.filter(g => !g.allClosed);
    if (state.sort.field === "public_id" && state.sort.dir === "asc") active.sort(urgencyOrder);
    return [...active, ...groups.filter(g => g.allClosed)]
      .map(g => ({ ...g, folded: isFolded(g.key, g.allClosed) }));
  }
  const open = list.filter(r => !isClosed(r));
  const closed = list.filter(isClosed);
  if (!open.length || !closed.length) return [{ kind: "plain", items: list, folded: false }];
  return [
    { kind: "plain", items: open, folded: false },
    { kind: "closed", key: "closed", items: closed, folded: isFolded("closed", true) },
  ];
}

let sections = [];
const rowHidden = (sec, r) => !!(sec.folded || (sec.doneFolded && isClosed(r)));

function syncFolds() {
  const byKey = new Map(sections.map(sec => [sec.key, sec]));
  const byId = new Map(state.reports.map(r => [r.public_id, r]));
  $all("#reports-body tr[data-group]").forEach(row => {
    const sec = byKey.get(row.dataset.group);
    if (!sec) return;
    row.classList.remove("row-in");
    row.hidden = row.dataset.publicId ? rowHidden(sec, byId.get(row.dataset.publicId)) : sec.folded;
  });
  $all("#reports-body tr[data-group-head]").forEach(tr => {
    const sec = byKey.get(tr.dataset.groupHead);
    tr.classList.toggle("is-open", !sec.folded);
    tr.querySelector(".ls-g").setAttribute("aria-expanded", String(!sec.folded));
  });
  $all("#reports-body tr[data-done-head]").forEach(tr => {
    tr.querySelector(".ls-g").setAttribute("aria-expanded", String(!byKey.get(tr.dataset.group).doneFolded));
  });
  syncFoldAllButton();
}

function toggleSection(sec) {
  sec.folded = !sec.folded;
  setFolded(sec.key, sec.folded);
  syncFolds();
}

const CHEVRON = '<svg class="ls-g-chev" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>';

function episodesText(items) {
  const eps = items.map(r => Number(seriesParts(r).ep.replace(/\D/g, "")));
  if (!eps.every(Boolean)) return "";
  const nums = [...new Set(eps)];
  return `${nums.length > 1 ? "серии" : "серия"} ${epRanges(nums)}`;
}

function sectionHeaderRow(sec) {
  const tr = document.createElement("tr");
  tr.className = sec.kind === "group" ? "ls-group" : "ls-group ls-closed";
  tr.classList.toggle("is-open", !sec.folded);
  tr.dataset.groupHead = sec.key;
  const items = sec.items;
  const done = items.filter(r => r.status === "completed").length;
  const cancelled = items.filter(r => r.status === "cancelled").length;
  const late = items.filter(isOverdue).length;
  const open = items.length - done - cancelled;
  if (sec.kind === "group") {
    const t = seriesParts(items[0]);
    const poster = posterSrc(items[0].poster_url);
    const pct = Math.round(done / items.length * 100);
    const next = nextOf(items);
    const people = next ? waitingFor(next).filter(w => w.telegram_id) : [];
    const ep = next ? seriesParts(next).ep || next.public_id : "";
    const meta = [
      `<span class="ls-g-stat" title="В списке ${seriesCount(items.length)}">${episodesText(items) || seriesCount(items.length)}</span>`,
      open ? `<span class="ls-g-stat">в работе ${open}</span>` : `<span class="ls-g-stat">все закрыты</span>`,
      late ? `<span class="ls-g-late">просрочено ${late}</span>` : "",
    ].filter(Boolean).join("");
    tr.innerHTML = `
      <td class="col-check" data-list-col="select"><input type="checkbox" class="ls-g-check" aria-label="Выбрать все серии: ${esc(t.name)}" title="Выбрать все серии"></td>
      <td class="ls-series" data-list-col="series"><button type="button" class="ls-g" aria-expanded="${!sec.folded}">
        ${CHEVRON}<span class="ls-g-poster"${poster ? ` style="background-image:url('${esc(poster)}')"` : ""}></span>
        <span class="ls-g-text"><b title="${esc(t.name)}">${esc(t.name)}</b><span class="ls-g-meta">${meta}</span></span>
      </button></td>
      <td class="ls-now" data-list-col="status">${next ? `<div class="ls-now-in ls-next"><span class="ls-ep" title="Ближайшая серия, ${esc(next.public_id)}">${esc(ep)}</span>${waitHtml(next)}${idleHtml(next)}</div>` : ""}</td>
      <td data-list-col="stage"></td>
      <td class="ls-dl" data-list-col="deadline">${next ? `<span class="ls-next">${deadlineCellHtml(next, isOverdue(next))}</span>` : ""}</td>
      <td class="ls-prog" data-list-col="progress" title="Готово ${done} из ${items.length}"><span class="kd-track"><i style="width:${pct}%; background:var(--s-done)"></i></span><b class="ls-pct">${done}/${items.length}</b></td>
      <td data-list-col="team">${people.length ? `<span class="ls-next">${assigneesHtml(people, 5)}</span>` : ""}</td>
      <td data-list-col="actions"></td>`;
    const check = tr.querySelector(".ls-g-check");
    check.addEventListener("click", e => e.stopPropagation());
    check.addEventListener("change", () => {
      const on = check.checked;
      for (const r of items) toggleSelected(r.public_id, on);
    });
    tr.addEventListener("click", () => toggleSection(sec));
    return tr;
  }
  const meta = [
    done ? `<span class="ls-g-stat">завершено ${done}</span>` : "",
    cancelled ? `<span class="ls-g-stat">отменено ${cancelled}</span>` : "",
  ].filter(Boolean).join("");
  tr.innerHTML = `<td colspan="8"><button type="button" class="ls-g" aria-expanded="${!sec.folded}">${CHEVRON}<b>Закрытые серии</b><span class="ls-g-meta">${meta}</span></button></td>`;
  tr.querySelector(".ls-g").addEventListener("click", () => toggleSection(sec));
  return tr;
}

function doneHeaderRow(sec) {
  const closed = sec.items.filter(isClosed);
  const done = closed.filter(r => r.status === "completed").length;
  const cancelled = closed.length - done;
  const which = episodesText(closed);
  const tr = document.createElement("tr");
  tr.className = "ls-done";
  tr.dataset.group = sec.key;
  tr.dataset.doneHead = "1";
  tr.hidden = sec.folded;
  tr.innerHTML = `<td colspan="8"><button type="button" class="ls-g" aria-expanded="${!sec.doneFolded}">${CHEVRON}<b>${[done ? `готово ${done}` : "", cancelled ? `отменено ${cancelled}` : ""].filter(Boolean).join(", ")}</b><span class="ls-g-meta">${which}</span></button></td>`;
  tr.querySelector(".ls-g").addEventListener("click", () => {
    sec.doneFolded = !sec.doneFolded;
    setFolded(`${sec.key}:done`, sec.doneFolded);
    syncFolds();
  });
  return tr;
}

function syncChecks() {
  const all = state.reports.length > 0 && state.reports.every(r => state.selected.has(r.public_id));
  $("#select-all").checked = all;
  const byKey = new Map(sections.map(sec => [sec.key, sec]));
  $all("#reports-body tr[data-group-head]").forEach(tr => {
    const check = tr.querySelector(".ls-g-check");
    if (!check) return;
    const { items } = byKey.get(tr.dataset.groupHead);
    const n = items.filter(r => state.selected.has(r.public_id)).length;
    check.checked = n === items.length;
    check.indeterminate = n > 0 && n < items.length;
  });
}

function hasActiveFilters() {
  return Boolean(
    $("#search-input").value.trim()
    || $("#status-filter").value
    || $("#priority-filter").value
    || $("#assignee-filter").value
    || $("#season-filter").value
    || $("#title-filter").value
    || state.quickFilter,
  );
}

function syncFilterReset() {
  const btn = $("#list-filters-reset");
  if (btn) btn.hidden = !hasActiveFilters();
}

function syncFoldAllButton() {
  const btn = $("#list-fold-all");
  if (!btn) return;
  const heads = $all("#reports-body tr.ls-group .ls-g");
  btn.hidden = heads.length < 2;
  if (btn.hidden) return;
  const anyOpen = heads.some(b => b.getAttribute("aria-expanded") === "true");
  btn.textContent = anyOpen ? "Свернуть все" : "Развернуть все";
  btn.dataset.foldAction = anyOpen ? "collapse" : "expand";
}

const SERVER_QUICK = new Set(["mine", "overdue", "unassigned"]);
function localQuickFilter() {
  if (state.quickFilter === "favorites") {
    const favs = favoriteIds();
    return r => favs.has(r.public_id);
  }
  if (state.quickFilter === "stuck") return r => !!r.stuck;
  return null;
}

let countsSeq = 0;
let quickCounts = {};
async function refreshQuickCounts(baseList) {
  const seq = ++countsSeq;
  const totalOf = quick => apiGet("/reports", { ...currentFilters(0, quick), page_size: 1 }).then(d => d.total || 0).catch(() => null);
  const base = baseList || fetchReports(null).then(d => d.reports).catch(() => null);
  const [mine, overdue, unassigned, list] = await Promise.all([totalOf("mine"), totalOf("overdue"), totalOf("unassigned"), base]);
  if (seq !== countsSeq) return;
  const favs = favoriteIds();
  quickCounts = {
    mine, overdue, unassigned,
    stuck: list ? list.filter(r => r.stuck).length : null,
    favorites: list ? list.filter(r => favs.has(r.public_id)).length : null,
  };
  renderQuickCounts();
}

function renderQuickCounts() {
  $all("#quick-filters .qf-chip[data-qf]").forEach(chip => {
    const n = quickCounts[chip.dataset.qf];
    let el = chip.querySelector(".n");
    chip.classList.toggle("zero", n === 0);
    if (n == null) { el?.remove(); return; }
    if (!el) {
      el = document.createElement("span");
      el.className = "n";
      chip.appendChild(el);
    }
    el.textContent = String(n);
  });
}

function syncGroupToggle() {
  const on = loadListView().groupByTitle;
  const btn = $("#list-group-toggle");
  btn.classList.toggle("active", on);
  btn.setAttribute("aria-pressed", String(on));
}

function keyboardRows() {
  return $all("#reports-body tr[data-public-id]").filter(tr => !tr.hidden);
}

function focusKeyboardRow(tr) {
  $all("#reports-body tr.kb-focus").forEach(x => x.classList.remove("kb-focus"));
  if (!tr) { kbFocusId = null; return; }
  tr.classList.add("kb-focus");
  kbFocusId = tr.dataset.publicId;
  tr.scrollIntoView({ block: "nearest" });
}

export function renderReports() {
  const tbody = $("#reports-body");
  tbody.innerHTML = "";
  sortLocally();
  syncGroupToggle();
  sections = arrangeSections(state.reports, loadListView().groupByTitle);
  state.reports = sections.flatMap(sec => sec.items);
  const sectionOf = new Map(sections.flatMap(sec => sec.items.map(r => [r.public_id, sec])));
  const headAt = new Map(sections.filter(sec => sec.kind !== "plain").map(sec => [sec.items[0].public_id, sec]));
  const isGrouped = sections.some(sec => sec.kind === "group");
  tbody.classList.toggle("grouped", isGrouped);
  const tableEl = $(".tab-panel[data-panel='list'] .content table");
  if (tableEl) tableEl.classList.toggle("is-grouped", isGrouped);
  syncFilterReset();
  const empty = $("#empty-state");
  empty.hidden = state.reports.length > 0;
  if (!empty.hidden) {
    const textEl = empty.querySelector(".empty-state-text");
    const icEl = empty.querySelector(".empty-state-ic");
    if (state.quickFilter === "favorites") {
      icEl.textContent = "★";
      textEl.textContent = "Пока нет избранного. Нажмите ☆ у номера отчёта в списке, чтобы отметить нужные.";
    } else if (state.quickFilter === "overdue") {
      icEl.textContent = "🎉";
      textEl.textContent = "Просроченных нет, всё по срокам.";
    } else if (state.quickFilter === "unassigned") {
      icEl.textContent = "✅";
      textEl.textContent = "Без исполнителя ничего не осталось.";
    } else if (state.quickFilter === "stuck") {
      icEl.textContent = "✅";
      textEl.textContent = "Застрявших нет, все серии движутся.";
    } else if (state.quickFilter === "mine") {
      icEl.textContent = "🗂️";
      textEl.textContent = "На вас пока ничего не назначено.";
    } else {
      icEl.textContent = "🗂️";
      textEl.textContent = "Ничего не найдено. Попробуйте другой фильтр.";
    }
  }

  state.reports.forEach((r, i) => {
    const tr = document.createElement("tr");
    tr.dataset.publicId = r.public_id;
    const sec = sectionOf.get(r.public_id);
    if (headAt.has(r.public_id)) tbody.appendChild(sectionHeaderRow(sec));
    if (sec.doneAt === r.public_id) tbody.appendChild(doneHeaderRow(sec));
    if (sec.kind !== "plain") {
      tr.dataset.group = sec.key;
      tr.hidden = rowHidden(sec, r);
    }
    if (state.selected.has(r.public_id)) tr.classList.add("selected");
    if (isClosed(r)) tr.classList.add("is-closed-row");
    tr.classList.add("row-in");
    tr.style.animationDelay = `${Math.min(i, 18) * 22}ms`;
    const dotClass = STATUS_DOT_CLASS[r.status] || "draft";
    const overdue = isOverdue(r);
    const fav = isFavorite(r.public_id);
    const t = seriesParts(r);
    tr.innerHTML = `
      <td class="col-check" data-list-col="select"><input type="checkbox" class="row-check" ${state.selected.has(r.public_id) ? "checked" : ""}></td>
      <td class="ls-series" data-list-col="series">
        <div class="ls-series-in">
          <span class="ls-poster"${posterSrc(r.poster_url) ? ` style="background-image:url('${esc(posterSrc(r.poster_url))}')"` : ""}>${posterSrc(r.poster_url) ? "" : esc(initials(t.name))}</span>
          <div class="ls-names">
            <div class="ls-name"><span class="ls-name-t" title="${esc(t.name)}${t.sub ? ` · ${esc(t.sub)}` : ""}">${esc(t.name)}</span>${t.ep ? `<span class="ls-ep">${esc(t.ep)}</span>` : ""}${priorityFlagHtml(r.priority)}<span class="ls-id">${esc(r.public_id)}${r.files_count ? ` · 📎${r.files_count}` : ""}${r.notes_count ? ` · 💬${r.notes_count}` : ""}</span><button class="fav-star ${fav ? "on" : ""}" data-fav title="${fav ? "Убрать из избранного" : "В избранное"}">${fav ? "★" : "☆"}</button></div>
          </div>
        </div>
      </td>
      <td class="ls-now" data-list-col="status"><div class="ls-now-in"><span class="chip status-chip" style="--chip-accent: var(${STATUS_COLOR_VAR[r.status] || "--s-draft"})"><span class="dot ${dotClass}"></span>${esc(cleanStatus(r.status_label))}</span>${waitHtml(r)}${idleHtml(r)}</div></td>
      <td class="ls-stage" data-list-col="stage">${esc(stageLabel(r))}</td>
      <td class="ls-dl" data-list-col="deadline">${deadlineCellHtml(r, overdue)}</td>
      <td class="ls-prog" data-list-col="progress"><span class="kd-track"><i style="width:${progressPct(r)}%; background:var(${STATUS_COLOR_VAR[r.status] || "--s-draft"})"></i></span><b class="ls-pct">${progressPct(r)}%</b></td>
      <td data-list-col="team">${assigneesHtml(r.assignees, 5)}</td>
      <td class="row-actions" data-list-col="actions">
        <button class="icon-btn ls-act-btn" data-quick-assign title="Назначить" aria-label="Назначить"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10" cy="8" r="3.5"/><path d="M3.5 20c0-3.6 2.9-6 6.5-6 1.5 0 2.8.4 3.9 1.1M17 14v6M14 17h6"/></svg></button>
        <button class="icon-btn ls-act-btn" data-quick-status title="Сменить статус" aria-label="Сменить статус"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg></button>
      </td>
    `;
    tr.querySelector(".row-check").addEventListener("click", e => {
      e.stopPropagation();
      if (e.shiftKey && lastCheckedIndex !== null) {
        const from = Math.min(lastCheckedIndex, i);
        const to = Math.max(lastCheckedIndex, i);
        const on = e.target.checked;
        for (let j = from; j <= to; j++) {
          const rep = state.reports[j];
          if (!rep || rowHidden(sectionOf.get(rep.public_id), rep)) continue;
          if (on) state.selected.add(rep.public_id); else state.selected.delete(rep.public_id);
        }
        renderReports();
      } else {
        toggleSelected(r.public_id, e.target.checked);
      }
      lastCheckedIndex = i;
    });
    const applyFavToggle = btnEl => {
      const on = toggleFavorite(r.public_id);
      if (btnEl) {
        btnEl.classList.toggle("on", on);
        btnEl.textContent = on ? "★" : "☆";
        btnEl.title = on ? "Убрать из избранного" : "В избранное";
      }
      if (typeof quickCounts.favorites === "number") {
        quickCounts.favorites = Math.max(0, quickCounts.favorites + (on ? 1 : -1));
        renderQuickCounts();
      }
      if (state.quickFilter === "favorites" && !on) {
        state.reports = state.reports.filter(x => x.public_id !== r.public_id);
        state.total = state.reports.length;
        renderReports();
      } else if (!btnEl && state.activeTab === "list") {
        renderReports();
      }
    };
    tr.querySelector("[data-fav]").addEventListener("click", e => {
      e.stopPropagation();
      applyFavToggle(e.target);
    });
    tr.querySelector("[data-quick-assign]").addEventListener("click", e => {
      e.stopPropagation();
      assignDialog([r.public_id], () => loadReports());
    });
    tr.querySelector("[data-quick-status]").addEventListener("click", e => {
      e.stopPropagation();
      changeStatusDialog([r.public_id], () => loadReports(), r.status);
    });
    tr.addEventListener("click", () => openReportDetail(r.public_id));
    tr.addEventListener("contextmenu", e => {
      e.preventDefault();
      const favNow = isFavorite(r.public_id);
      showContextMenu(e.clientX, e.clientY, [
        { label: "Открыть карточку", icon: "expand", action: () => openReportDetail(r.public_id) },
        { label: favNow ? "Убрать из избранного" : "В избранное", icon: "star", action: () => applyFavToggle(null) },
        { label: "Сменить статус", icon: "queue", action: () => changeStatusDialog([r.public_id], () => loadReports(), r.status) },
        { label: "Назначить исполнителя", icon: "team", action: () => assignDialog([r.public_id], () => loadReports()) },
        { label: "Приоритет", icon: "flag", action: () => priorityDialog(r.public_id, () => loadReports(), r.priority) },
        { label: "Срок", icon: "clock", action: () => deadlineDialog(r.public_id, r.deadline, () => loadReports()) },
        { label: "Скопировать номер", icon: "copy", action: () => {
          navigator.clipboard.writeText(r.public_id)
            .then(() => toast(`${r.public_id} скопирован.`))
            .catch(() => toast("Не удалось скопировать.", "error"));
        } },
      ]);
    });
    tbody.appendChild(tr);
  });
  applyListView();
  syncFoldAllButton();
  if (kbFocusId) {
    const again = keyboardRows().find(tr => tr.dataset.publicId === kbFocusId);
    if (again) again.classList.add("kb-focus"); else kbFocusId = null;
  }

  const truncated = !localQuickFilter() && state.total > state.reports.length;
  const moreBtn = $("#list-more");
  moreBtn.hidden = !truncated;
  if (truncated) {
    const left = state.total - state.reports.length;
    moreBtn.textContent = left > PAGE_SIZE ? `Показать ещё ${PAGE_SIZE} (осталось ${left})` : `Показать оставшиеся ${left}`;
  }
  const closedN = state.reports.filter(isClosed).length;
  const openN = state.reports.length - closedN;
  const lateN = state.reports.filter(isOverdue).length;
  $("#statusbar").textContent = [
    truncated ? `Показаны ${state.reports.length} из ${state.total}` : `Серий: ${state.reports.length}`,
    openN && closedN ? `в работе ${openN}` : "",
    lateN ? `просрочено ${lateN}` : "",
    openN && closedN ? `закрыто ${closedN}` : "",
  ].filter(Boolean).join(" · ");

  syncChecks();
  updateBulkBar();
  loadAvatars(tbody);
}

export function toggleSelected(publicId, on) {
  if (on) state.selected.add(publicId);
  else state.selected.delete(publicId);
  const tr = $all("#reports-body tr").find(t => t.dataset.publicId === publicId);
  if (tr) {
    tr.classList.toggle("selected", on);
    tr.querySelector(".row-check").checked = on;
  }
  syncChecks();
  updateBulkBar();
}

$("#select-all").addEventListener("change", e => {
  const on = e.target.checked;
  for (const r of state.reports) {
    if (on) state.selected.add(r.public_id); else state.selected.delete(r.public_id);
  }
  renderReports();
});

function updateBulkBar() {
  const bar = $("#bulk-bar");
  const n = state.selected.size;
  if (n) rollText($("#bulk-count"), n);
  liquidShow(bar, n > 0);
}

$("#bulk-clear").addEventListener("click", () => {
  state.selected.clear();
  renderReports();
});

let searchDebounce = null;
$("#search-input").addEventListener("input", () => {
  clearTimeout(searchDebounce);
  searchDebounce = setTimeout(loadReports, 320); // DevSkim: ignore DS172411
});
$("#search-input").addEventListener("keydown", e => { if (e.key === "Enter") { clearTimeout(searchDebounce); loadReports(); } });
enhanceSelects(document, ".tab-panel[data-panel=\"list\"] .toolbar select");
$("#status-filter").addEventListener("change", loadReports);
$("#priority-filter").addEventListener("change", loadReports);
$("#assignee-filter").addEventListener("change", loadReports);
$("#season-filter").addEventListener("change", async () => {
  await fillTitleFilter($("#season-filter").value);
  loadReports();
});
$("#title-filter").addEventListener("change", loadReports);
$("#list-more").addEventListener("click", loadMoreReports);
$("#preset-save").addEventListener("click", savePresetDialog);
$("#list-view-settings").addEventListener("click", listViewDialog);
$("#list-group-toggle").addEventListener("click", () => {
  const view = loadListView();
  saveListView({ ...view, groupByTitle: !view.groupByTitle });
  renderReports();
});
$("#list-fold-all")?.addEventListener("click", () => {
  const collapse = $("#list-fold-all").dataset.foldAction === "collapse";
  for (const sec of sections) {
    if (sec.kind === "plain") continue;
    sec.folded = collapse;
    setFolded(sec.key, collapse);
  }
  syncFolds();
});
$("#list-filters-reset")?.addEventListener("click", async () => {
  $("#search-input").value = "";
  $("#status-filter").value = "";
  $("#priority-filter").value = "";
  $("#assignee-filter").value = "";
  $("#season-filter").value = "";
  await fillTitleFilter("", "");
  setQuickFilter(null);
  loadReports();
});
renderPresetChips();
document.addEventListener("keydown", e => {
  if (state.activeTab !== "list" || e.ctrlKey || e.altKey || e.metaKey) return;
  if (!["ArrowDown", "ArrowUp", "Enter", " "].includes(e.key)) return;
  if (e.target.closest?.("input, textarea, select, [contenteditable]") || document.querySelector(".overlay")) return;
  if ((e.key === "Enter" || e.key === " ") && e.target.closest?.("button, a")) return;
  const rows = keyboardRows();
  if (!rows.length) return;
  const cur = rows.findIndex(tr => tr.classList.contains("kb-focus"));
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    e.preventDefault();
    const next = cur === -1 ? 0 : Math.max(0, Math.min(rows.length - 1, cur + (e.key === "ArrowDown" ? 1 : -1)));
    focusKeyboardRow(rows[next]);
  } else if (cur !== -1) {
    e.preventDefault();
    if (e.key === "Enter") openReportDetail(rows[cur].dataset.publicId);
    else rows[cur].querySelector(".row-check")?.click();
  }
});

export function setQuickFilter(key) {
  state.quickFilter = key;
  $all(".qf-chip").forEach(c => c.classList.toggle("active", c.dataset.qf === key));
}

$all(".qf-chip[data-qf]").forEach(chip => {
  chip.addEventListener("click", () => {
    const key = chip.dataset.qf;
    setQuickFilter(state.quickFilter === key ? null : key);
    loadReports();
  });
});

document.addEventListener("keydown", e => {
  if (!(e.ctrlKey || e.metaKey) || e.code !== "KeyF") return;
  if (state.activeTab !== "list" || document.querySelector(".overlay")) return;
  e.preventDefault();
  $("#search-input").focus();
  $("#search-input").select();
});

$all("thead th[data-sort]").forEach(th => {
  th.addEventListener("click", () => {
    const field = th.dataset.sort;
    if (state.sort.field === field) {
      state.sort.dir = state.sort.dir === "asc" ? "desc" : "asc";
    } else {
      state.sort = { field, dir: "asc" };
    }
    updateSortHeaders();
    sortLocally();
    renderReports();
  });
});


function pickListHtml(name, options, selected, color) {
  return `<div class="pick-list" role="radiogroup">${options.map(([v, label]) => `
    <label><input type="radio" name="${name}" value="${esc(v)}"${v === selected ? " checked" : ""}><i style="--c:var(${color(v)})"></i><span>${esc(label)}</span>${v === selected ? "<small>сейчас</small>" : ""}</label>`).join("")}</div>`;
}

export function changeStatusDialog(publicIds, onDone, currentStatus) {
  const overlay = openSheet(`
    <h2>Статус <span class="as-id">${publicIds.length > 1 ? `${publicIds.length} ${plural(publicIds.length, "отчёт", "отчёта", "отчётов")}` : esc(publicIds[0])}</span></h2>
    ${pickListHtml("dlg-status", state.statusOptions, publicIds.length === 1 ? currentStatus : undefined, v => STATUS_COLOR_VAR[v] || "--s-draft")}
    <div class="sheet-actions">
      <button class="btn ghost" data-close>Отмена</button>
      <button class="btn primary" id="dlg-apply">Применить</button>
    </div>
  `);
  overlay.querySelector("[data-close]").addEventListener("click", () => overlay.remove());
  overlay.querySelector("#dlg-apply").addEventListener("click", async () => {
    const status = overlay.querySelector("[name=dlg-status]:checked")?.value;
    if (!status) { toast("Выберите статус.", "error"); return; }
    try {
      if (publicIds.length === 1) {
        await apiPost(`/report/${publicIds[0]}/status`, { status, comment: "" });
      } else {
        await apiPost("/reports/bulk/status", { public_ids: publicIds, status });
      }
      toast("Статус обновлён.", "success");
      overlay.remove();
      state.selected.clear();
      await loadReports();
      if (onDone) await onDone();
    } catch (e) {
      toast(`Не удалось сменить статус: ${e.message}`, "error");
    }
  });
}

export function priorityDialog(publicId, onDone, current) {
  const overlay = openSheet(`
    <h2>Приоритет <span class="as-id">${esc(publicId)}</span></h2>
    ${pickListHtml("dlg-priority", Object.entries(PRIORITY_LABELS), current, v => ({ urgent: "--s-stop", high: "--amber", normal: "--s-review" })[v] || "--s-draft")}
    <div class="sheet-actions">
      <button class="btn ghost" data-close>Отмена</button>
      <button class="btn primary" id="dlg-apply">Применить</button>
    </div>
  `);
  overlay.querySelector("[data-close]").addEventListener("click", () => overlay.remove());
  overlay.querySelector("#dlg-apply").addEventListener("click", async () => {
    try {
      await apiPost(`/report/${publicId}/details`, { priority: overlay.querySelector("[name=dlg-priority]:checked")?.value || current });
      toast("Приоритет обновлён.", "success");
      overlay.remove();
      await loadReports();
      if (onDone) await onDone();
    } catch (e) { toast(`Не удалось изменить приоритет: ${e.message}`, "error"); }
  });
}

export function deadlineMenu(anchor, publicId, current, onDone) {
  const [, day = "", time = ""] = String(current || "").trim().match(/^(\d{4}-\d{2}-\d{2})(?:[ T](\d{2}:\d{2}))?/) || [];
  const today = new Date(`${new Date().toLocaleDateString("sv", { timeZone: "Europe/Moscow" })}T12:00:00Z`);
  const shift = n => new Date(today.getTime() + n * 864e5);
  const until = wd => { const n = (wd - today.getUTCDay() + 7) % 7; return n < 2 ? n + 7 : n; };
  const key = d => d.toISOString().slice(0, 10);
  const hint = d => d.toLocaleDateString("ru", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" }).replace(".", "");
  const save = async (deadline, text, back) => {
    try {
      await apiPost(`/report/${publicId}/details`, deadline ? { deadline } : { clear_deadline: true });
      toast(text, "success", back ? { label: "Вернуть", onClick: () => save(...back) } : null);
      await loadReports();
      if (onDone) await onDone();
    } catch (e) { toast(`Не удалось изменить срок: ${e.message}`, "error"); }
  };
  const back = [day ? `${day}${time ? ` ${time}` : ""}` : "", day ? "Прежний срок вернулся." : "Срок снова не стоит."];
  const picks = new Map();
  for (const [n, label] of [[0, "Сегодня"], [1, "Завтра"], [until(5), "В пятницу"], [until(1), "В понедельник"], [7, "Через неделю"]]) if (!picks.has(n)) picks.set(n, label);
  const items = [...picks].sort((a, b) => a[0] - b[0]).map(([n, label]) => {
    const d = shift(n);
    return { label, hint: hint(d), on: key(d) === day, action: () => { if (key(d) !== day) save(`${key(d)}${time ? ` ${time}` : ""}`, `Срок: ${label.toLowerCase()}, ${hint(d)}${time ? `, ${time} МСК` : ""}.`, back); } };
  });
  items.push({ label: "Своя дата…", hint: time ? `${time} МСК` : "", action: () => deadlineDialog(publicId, current, onDone) });
  if (day) items.push({ label: "Убрать срок", danger: true, action: () => save("", "Срок убран.", back) });
  const r = anchor.getBoundingClientRect();
  showContextMenu(r.left, r.bottom + 8, items);
}

export function deadlineDialog(publicId, current, onDone) {
  const match = String(current || "").trim().match(/^(\d{4}-\d{2}-\d{2})(?:[ T](\d{2}:\d{2}))?/);
  const currentDate = match?.[1] || "";
  const currentTime = match?.[2] || "";
  const overlay = openSheet(`
    <h2>Срок <span class="as-id">${esc(publicId)}</span></h2>
    <div class="row deadline-fields">
      <label class="deadline-field">Дата
        <input type="date" id="dlg-deadline-date" value="${esc(currentDate)}">
      </label>
      <label class="deadline-field">Время (МСК)
        <input type="time" id="dlg-deadline-time" value="${esc(currentTime)}" step="60">
      </label>
    </div>
    <div class="deadline-note">Если время не указано, срок действует до конца дня по Москве.</div>
    <div class="sheet-actions">
      <button class="btn ghost" id="dlg-clear">Убрать срок</button>
      <button class="btn ghost" data-close>Отмена</button>
      <button class="btn primary" id="dlg-apply">Сохранить</button>
    </div>
  `);
  overlay.querySelector("[data-close]").addEventListener("click", () => overlay.remove());
  overlay.querySelector("#dlg-clear").addEventListener("click", async () => {
    try {
      await apiPost(`/report/${publicId}/details`, { clear_deadline: true });
      toast("Срок убран.", "success");
      overlay.remove();
      await loadReports();
      if (onDone) await onDone();
    } catch (e) { toast(`Не удалось убрать срок: ${e.message}`, "error"); }
  });
  overlay.querySelector("#dlg-apply").addEventListener("click", async () => {
    const date = overlay.querySelector("#dlg-deadline-date").value;
    const time = overlay.querySelector("#dlg-deadline-time").value;
    if (!date) return;
    const val = time ? `${date} ${time}` : date;
    try {
      await apiPost(`/report/${publicId}/details`, { deadline: val });
      toast("Срок обновлён.", "success");
      overlay.remove();
      await loadReports();
      if (onDone) await onDone();
    } catch (e) { toast(`Не удалось изменить срок: ${e.message}`, "error"); }
  });
}

$("#bulk-status").addEventListener("click", () => changeStatusDialog([...state.selected]));
$("#bulk-assign").addEventListener("click", () => assignDialog([...state.selected]));
