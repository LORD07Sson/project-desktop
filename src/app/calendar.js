
import { state, can } from "./state.js";
import { fetchReminders, openRemindersSheet } from "./reminders.js";
import { apiGet, dialogSkeletonHtml, mediaUrl } from "./api.js";
import { fetchTitleDetails, openTitleDetail } from "./titles.js";
import { $, esc, STATUS_COLOR_VAR } from "./utils.js";
import { openReportDetail } from "./report-detail.js";
import { seriesParts } from "./reports.js";
import { switchTab } from "./tabs.js";
import { openBirthdaysSheet } from "./birthdays.js";
import { clashOf, loadOf, slideWeek, turnPage, wireDrag, wireThreads } from "./calendar-threads.js";

const DAY_MS = 86400000;
const WEEKDAYS = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"];
const TITLE_HUES = ["#3b5bdb", "#9c36b5", "#c2255c", "#e8590c", "#2b8a3e", "#1098ad", "#5f3dc4", "#d9480f"];

const FILTER_KEY = () => `project_calendar_filters_${state.telegramId || "anon"}`;
const LAYERS = { episodes: "Серии", deadlines: "Дедлайны", birthdays: "Дни рождения", reminders: "Мои напоминания" };

let weekStart = startOfWeek(new Date());
let nowTimer = null;
let requestSeq = 0;

function startOfWeek(d) {
  const x = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const wd = (x.getDay() + 6) % 7;
  x.setDate(x.getDate() - wd);
  return x;
}
function addDays(d, n) { const x = new Date(d); x.setDate(x.getDate() + n); return x; }
function ymd(d) { return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; }
function sameDay(a, b) { return ymd(a) === ymd(b); }
function hhmm(d) { return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`; }
function hueFor(id) { return TITLE_HUES[Math.abs(Number(id) || 0) % TITLE_HUES.length]; }

function getFilters() {
  try {
    const v = JSON.parse(localStorage.getItem(FILTER_KEY()) || "null");
    if (v && typeof v === "object") return { episodes: v.episodes !== false, deadlines: v.deadlines !== false, birthdays: v.birthdays !== false, reminders: v.reminders !== false };
  } catch (_) { }
  return { episodes: true, deadlines: true, birthdays: true, reminders: true };
}
function setFilters(f) {
  try { localStorage.setItem(FILTER_KEY(), JSON.stringify(f)); } catch (_) { }
}


async function fetchAirings() {
  let seasons;
  try { seasons = (await apiGet("/public/seasons")).seasons || []; } catch (_) { return []; }
  if (!seasons.length) return [];
  const titles = [];
  for (const s of seasons.slice(0, 2)) {
    try { titles.push(...((await apiGet(`/public/seasons/${s.id}/titles`)).titles || [])); } catch (_) { }
  }
  const dets = await fetchTitleDetails(titles.map(t => t.id));
  return titles.filter(t => dets.get(t.id)?.next_episode_at).map(t => ({ title: t, det: dets.get(t.id) }));
}

async function fetchWork() {
  if (!can("reports.calendar")) return {};
  try { return (await apiGet("/work/episodes")).titles || {}; } catch (_) { return {}; }
}

function workPill(e, work, past) {
  const eps = work[String(e.id)];
  if (!eps) return "";
  const st = eps[String(e.num)];
  if (!st) return past ? `<em class="cal-work todo">не заведена</em>` : `<em class="cal-work">ждём выхода</em>`;
  if (st.completed >= st.total) return `<em class="cal-work done">готово</em>`;
  if (st.overdue) return `<em class="cal-work late">опаздываем · ${st.completed}/${st.total}</em>`;
  return `<em class="cal-work wip">в работе · ${st.completed}/${st.total}</em>`;
}

async function fetchDeadlines(from, to) {
  try {
    const d = await apiGet("/calendar/deadlines", { from, to });
    return { deadlines: d.reports || [], undated: d.undated || [] };
  } catch (_) { return { deadlines: [], undated: [] }; }
}

async function fetchBirthdays() {
  try { return (await apiGet("/birthdays")).birthdays || []; } catch (_) { }
  try { return (await apiGet("/overview")).birthdays || []; } catch (_) { return []; }
}


const RANGE_DAYS = 14;
const WD_SHORT = ["вс", "пн", "вт", "ср", "чт", "пт", "сб"];
const WD_LONG = ["воскресенье", "понедельник", "вторник", "среда", "четверг", "пятница", "суббота"];
const MONTHS_GEN = ["января", "февраля", "марта", "апреля", "мая", "июня", "июля", "августа", "сентября", "октября", "ноября", "декабря"];
const MONTHS_NOM = ["Январь", "Февраль", "Март", "Апрель", "Май", "Июнь", "Июль", "Август", "Сентябрь", "Октябрь", "Ноябрь", "Декабрь"];
const BDAY_COLOR = "#ff8fb0";
const REM_COLOR = "#78aefc";
const pad2 = n => String(n).padStart(2, "0");
const cleanLabel = s => String(s || "").replace(/^[^\p{L}\p{N}]+/u, "");
const dayDiff = (a, b) => Math.round((startOfDay(a) - startOfDay(b)) / DAY_MS);
function startOfDay(d) { return new Date(d.getFullYear(), d.getMonth(), d.getDate()); }
function parseDay(s) { const [y, m, d] = String(s).slice(0, 10).split("-").map(Number); return new Date(y, m - 1, d); }

let selected = startOfDay(new Date());
let monthCursor = new Date(selected.getFullYear(), selected.getMonth(), 1);
let showAllRows = false;
let showOverdue = false;
let keyListener = null;
const ROWS_SHOWN = 12;
const AIR_TOKENS = 2;

function workState(e, work) {
  const st = work[String(e.id)]?.[String(e.num)];
  if (!st) return "";
  if (st.completed >= st.total) return "done";
  return st.overdue ? "late" : "wip";
}

function airLaneHtml(days, data) {
  if (!getFilters().episodes) return "";
  const byDay = days.map(d => airingsBetween(data.airings, startOfDay(d), addDays(startOfDay(d), 1)).sort((a, b) => a.at - b.at));
  if (!byDay.some(list => list.length)) return "";
  const work = data.work || {};
  const workWord = { done: " · наша озвучка готова", late: " · наша озвучка опаздывает", wip: " · озвучиваем" };
  const cells = byDay.map((list, i) => {
    const tokens = list.slice(0, AIR_TOKENS).map(e => {
      const poster = e.poster ? mediaUrl("/img_proxy", { url: e.poster }) : "";
      const ws = workState(e, work);
      return `<button type="button" class="kcal-air-t${ws ? ` ${ws}` : ""}" data-tl="${e.id}" data-ep="${e.num}" data-day="${ymd(days[i])}" style="--c:${e.color}" title="${esc(`${e.name} · серия ${e.num} · ${hhmm(e.at)}${workWord[ws] || ""}`)}">${poster ? `<img src="${poster}" alt="" loading="lazy">` : ""}<b>${e.num}</b></button>`;
    }).join("");
    const more = list.length > AIR_TOKENS ? `<button type="button" class="kcal-air-more" data-day="${ymd(days[i])}" title="Ещё ${list.length - AIR_TOKENS}: ${esc(list.slice(AIR_TOKENS).map(e => `${e.name} · ${e.num}`).join(", "))}">+${list.length - AIR_TOKENS}</button>` : "";
    return `<div class="kcal-air-d">${tokens}${more}</div>`;
  }).join("");
  const total = byDay.reduce((n, list) => n + list.length, 0);
  return `<div class="kcal-r kcal-air"><div class="kcal-who"><span class="kcal-air-ic" aria-hidden="true">🎬</span><div><b>Выходы серий</b><span>${total} за две недели</span></div></div>${cells}</div>`;
}

function airingsBetween(airings, start, end) {
  const events = [];
  for (const { title, det } of airings) {
    const next = new Date(det.next_episode_at);
    if (Number.isNaN(next.getTime())) continue;
    const nextNum = (det.next_episode ?? ((det.episodes_aired || 0) + 1));
    const k0 = Math.floor((start - next) / (7 * DAY_MS));
    const k1 = Math.ceil((end - next) / (7 * DAY_MS));
    for (let k = k0; k <= k1; k++) {
      const at = new Date(next.getTime() + k * 7 * DAY_MS);
      if (at < start || at >= end) continue;
      const num = nextNum + k;
      if (num < 1 || (det.episodes_total && num > det.episodes_total)) continue;
      events.push({ kind: "episode", at, id: title.id, name: title.name, poster: title.poster_url, num, total: det.episodes_total, minutes: det.duration_min || 24, color: hueFor(title.id) });
    }
  }
  return events;
}

function dayEvents(date, data) {
  const f = getFilters();
  const key = ymd(date);
  const out = [];
  if (f.episodes) for (const e of airingsBetween(data.airings, startOfDay(date), addDays(startOfDay(date), 1))) out.push({ ...e, time: hhmm(e.at), sort: e.at.getHours() * 60 + e.at.getMinutes() });
  if (f.reminders) for (const r of data.reminders || []) if (r.date === key) out.push({ kind: "reminder", r, time: "—", sort: -1, color: REM_COLOR });
  if (f.birthdays) for (const b of data.birthdays) if (b.month === date.getMonth() + 1 && b.day === date.getDate()) out.push({ kind: "birthday", b, time: "весь день", sort: -2, color: BDAY_COLOR });
  if (f.deadlines) for (const r of data.deadlines) if (r.deadline.slice(0, 10) === key) out.push({ kind: "deadline", r, time: r.deadline.slice(11, 16) || "23:59", sort: 24 * 60, color: `var(${STATUS_COLOR_VAR[r.status] || "--s-draft"})` });
  return out.sort((a, b) => a.sort - b.sort);
}

function stageOf(r) {
  const roles = r.pipeline_roles || [];
  if (roles.length && r.pipeline_stage != null) return roles[Math.min(r.pipeline_stage, roles.length - 1)];
  return cleanLabel(r.status_label) || "";
}
function seriesName(r) { return r.title_name || String(r.title || "").replace(/\s*[,—–-]\s*сери[яи].*$/i, ""); }
function epOf(r) { const m = /(\d+)$/.exec(seriesParts(r).ep); return m ? Number(m[1]) : null; }
function daysWord(n) { const a = n % 10, b = n % 100; return a === 1 && b !== 11 ? "день" : a >= 2 && a <= 4 && (b < 12 || b > 14) ? "дня" : "дней"; }
function dueWords(n) { return n < 0 ? "просрочено" : n === 0 ? "сегодня" : n === 1 ? "завтра" : `через ${n} дн.`; }

function headerHtml() {
  const f = getFilters();
  return `
    <div class="page-header">
      <div>
        <span class="kd-label">Команда · ${MONTHS_NOM[selected.getMonth()].toLowerCase()} ${selected.getFullYear()}</span>
        <h1>Календарь</h1>
      </div>
      <div class="page-header-actions">
        <div class="kd-seg kcal-layers">${Object.entries(LAYERS).map(([k, label]) => `<button type="button" class="${f[k] ? "on" : ""}" data-cal-layer="${k}" aria-pressed="${f[k]}"><i aria-hidden="true"></i>${label}</button>`).join("")}</div>
        <button type="button" class="btn kcal-ib" data-cal-nav="-1" title="Назад на неделю (←)" aria-label="Назад"><svg viewBox="0 0 24 24"><path d="M15 6l-6 6 6 6"/></svg></button>
        <button type="button" class="btn" data-cal-nav="0">Сегодня</button>
        <button type="button" class="btn kcal-ib" data-cal-nav="1" title="Вперёд на неделю (→)" aria-label="Вперёд"><svg viewBox="0 0 24 24"><path d="M9 6l6 6-6 6"/></svg></button>
      </div>
    </div>
    <div class="kcal" id="cal-body">${dialogSkeletonHtml(3)}</div>`;
}

function overdueReports(data, today) {
  if (!getFilters().deadlines) return [];
  return (data.deadlines || [])
    .filter(r => r.status !== "cancelled" && r.status !== "completed" && dayDiff(parseDay(r.deadline), today) < 0)
    .sort((a, b) => a.deadline.localeCompare(b.deadline));
}

function ganttHtml(data) {
  const today = startOfDay(new Date());
  const days = Array.from({ length: RANGE_DAYS }, (_, i) => addDays(weekStart, i));
  const f = getFilters();
  const inCurrentWindow = dayDiff(today, days[0]) >= 0 && dayDiff(today, days[0]) < RANGE_DAYS;
  const overdueAll = f.deadlines && inCurrentWindow ? overdueReports(data, today) : [];
  const overdueIds = new Set(overdueAll.map(r => r.public_id));
  const upcomingRows = f.deadlines ? data.deadlines
    .filter(r => r.status !== "cancelled" && !overdueIds.has(r.public_id) && r.deadline >= ymd(days[0]) && r.deadline.slice(0, 10) <= ymd(days[RANGE_DAYS - 1]))
    .sort((a, b) => a.deadline.localeCompare(b.deadline)) : [];
  const urgent = new Set(upcomingRows.filter(r => r.status !== "completed" && [0, 1].includes(dayDiff(parseDay(r.deadline), today))).slice(0, 12));
  const shown = showAllRows ? upcomingRows : [...urgent, ...upcomingRows.filter(r => !urgent.has(r))].slice(0, Math.max(ROWS_SHOWN, urgent.size))
    .sort((a, b) => a.deadline.localeCompare(b.deadline));
  const undated = f.deadlines ? (showAllRows ? data.undated || [] : (data.undated || []).slice(0, Math.max(0, ROWS_SHOWN - shown.length))) : [];
  const hidden = upcomingRows.length - shown.length + (f.deadlines ? (data.undated || []).length - undated.length : 0);
  const overdueOpen = overdueAll.length > 0 && (showOverdue || (!shown.length && !undated.length));
  const load = loadOf([...upcomingRows, ...overdueAll]);
  const clash = d => (f.deadlines ? clashOf(load.get(ymd(d))) : "");
  const head = days.map((d) => {
    const evs = dayEvents(d, data).filter(e => e.kind === "birthday" || e.kind === "reminder");
    return `<button type="button" class="kcal-dc${sameDay(d, today) ? " td" : ""}${sameDay(d, selected) ? " pick" : ""}${d.getDay() % 6 === 0 ? " we" : ""}${clash(d) ? " clash" : ""}" data-day="${ymd(d)}"${clash(d) ? ` title="${esc(`В один день сдают больше одной серии. ${clash(d)}`)}"` : ""}>
      <small>${WD_SHORT[d.getDay()]}</small><b>${d.getDate()}</b><i>${evs.slice(0, 3).map(e => `<span style="background:${e.color}"></span>`).join("")}</i></button>`;
  }).join("");
  const cols = days.map(d => `<span class="${clash(d) ? "clash " : ""}${d.getDay() % 6 === 0 ? "we" : ""}${sameDay(d, selected) ? " pick" : ""}" data-col="${ymd(d)}"></span>`).join("");
  const mayMove = can("reports.manage");
  const rowHtml = r => {
    const dated = !!r.deadline;
    const nowCol = dayDiff(today, days[0]);
    const created = r.created_at ? dayDiff(parseDay(r.created_at), days[0]) : null;
    if (!dated && (nowCol < 0 || (created ?? 0) > RANGE_DAYS - 1)) return "";
    const due = dated ? Math.max(0, dayDiff(parseDay(r.deadline), days[0])) : 0;
    const st = Math.max(0, dated ? Math.min(created ?? due - 2, due) : Math.min(created ?? 0, RANGE_DAYS - 1));
    const end = dated ? due : Math.max(st, Math.min(nowCol + 3, RANGE_DAYS - 1));
    const left = dated ? dayDiff(parseDay(r.deadline), today) : null;
    const live = r.status !== "completed";
    const soon = live && (left === 0 || left === 1);
    const ep = epOf(r);
    const total = (r.pipeline_roles || []).length;
    const done = live ? Math.min(total, r.pipeline_done || 0) : total;
    const stage = `${stageOf(r)}${dated ? "" : ", без срока"}`;
    const poster = r.poster_url ? mediaUrl("/img_proxy", { url: r.poster_url }) : "";
    return `<div class="kcal-r"${r.title_id ? ` data-tl="${r.title_id}" data-ep="${ep ?? ""}"` : ""}>
      <div class="kcal-who">${poster ? `<img src="${poster}" alt="" loading="lazy">` : `<span class="kcal-ph"></span>`}<div><b title="${esc(`${seriesName(r)} · ${r.public_id}`)}">${esc(seriesName(r))}</b><span>${ep != null ? `Серия ${ep}` : esc(r.public_id)}</span></div></div>
      <button type="button" class="kcal-bar${dated ? "" : " open"}${(created ?? 0) < 0 ? " cut" : ""}${live && dated && left <= 1 ? " hot" : ""}" data-cal-report="${esc(r.public_id)}" data-from="${st}" data-to="${end}" style="--c:var(${STATUS_COLOR_VAR[r.status] || "--s-draft"}); --p:${total ? (done / total).toFixed(3) : 0}; --n:${total || 1}; grid-column:${st + 2} / ${end + 3}" title="${esc(`${r.title}. ${stage}${total ? `. Готово ролей: ${done} из ${total}` : ""}`)}"><i class="kcal-fill"></i><span>${esc(stage)}${total ? ` <u>${done}/${total}</u>` : ""}</span>${dated ? "<em></em>" : ""}${soon ? `<i class="kcal-late-lbl ${left === 0 ? "today" : "tmrw"}${end >= days.length - 3 ? " in" : ""}">${left === 0 ? "сдать сегодня" : "сдать завтра"}</i>` : ""}${mayMove && live ? `<i class="kcal-grab" title="${dated ? "Потяните, чтобы перенести срок" : "Потяните, чтобы поставить срок"}"></i>` : ""}</button>
    </div>`;
  };
  const body = shown.map(rowHtml).join("");
  const undatedBody = undated.map(rowHtml).join("");
  const maxLate = overdueAll.length ? -dayDiff(parseDay(overdueAll[0].deadline), today) : 0;
  const overdueBlock = overdueAll.length ? `
    <div class="kcal-od" id="kcal-od">
      <button type="button" class="kcal-od-bar" data-cal-overdue aria-expanded="${overdueOpen}">
        <span class="kcal-od-dot"></span>
        <b>Просрочено</b>
        <span class="kcal-od-cnt">${overdueAll.length}</span>
        <span class="kcal-od-sub">макс. ${maxLate} ${daysWord(maxLate)}</span>
        <span class="kcal-od-act">${overdueOpen ? "Свернуть" : "Показать"}<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg></span>
      </button>
      ${overdueOpen ? `<div class="kcal-od-grid">${overdueAll.map(r => {
        const late = -dayDiff(parseDay(r.deadline), today);
        const ep = epOf(r);
        const poster = r.poster_url ? mediaUrl("/img_proxy", { url: r.poster_url }) : "";
        return `<button type="button" class="kcal-od-it" data-cal-report="${esc(r.public_id)}" title="${esc(r.title)} · ${esc(stageOf(r))} · просрочено на ${late} ${daysWord(late)}">
          ${poster ? `<img src="${poster}" alt="" loading="lazy">` : `<span class="kcal-ph"></span>`}
          <span class="kcal-od-tx"><b>${esc(seriesName(r))}${ep != null ? ` <i>EP ${pad2(ep)}</i>` : ""}</b><small>${esc(r.public_id)} · ${esc(stageOf(r))}</small></span>
          <span class="kcal-od-late">−${late} дн.</span>
        </button>`;
      }).join("")}</div>` : ""}
    </div>` : "";
  const nowIdx = dayDiff(today, days[0]);
  const now = new Date();
  const frac = (now.getHours() + now.getMinutes() / 60) / 24;
  return `
    <section class="kd-gl kcal-gt">
      <div class="kcal-h"><span class="kd-label">Серия</span>${head}</div>
      <div class="kcal-body">
        <div class="kcal-cols">${cols}</div>
        ${airLaneHtml(days, data)}
        ${body + undatedBody || (overdueAll.length ? "" : `<div class="kcal-quiet">${f.deadlines ? "<b>В эти две недели сроков нет</b><span>Посмотрите соседние недели стрелками ← и →</span>" : `<b>Сроки скрыты фильтром</b><button type="button" class="btn sm" data-cal-show>Показать сроки</button>`}</div>`)}
        ${nowIdx >= 0 && nowIdx < RANGE_DAYS ? `<div class="kcal-now" id="cal-now" style="left:calc(var(--kcal-who) + (100% - var(--kcal-who)) * ${((nowIdx + frac) / RANGE_DAYS).toFixed(4)})"><i>${pad2(now.getHours())}:${pad2(now.getMinutes())}</i></div>` : ""}
      </div>
      ${overdueBlock}
      <div class="kcal-lg">${hidden > 0 ? `<button type="button" class="kcal-more" data-cal-more>ещё ${hidden}, показать все</button>` : showAllRows && upcomingRows.length + (data.undated || []).length > ROWS_SHOWN ? `<button type="button" class="kcal-more" data-cal-more>свернуть до ${ROWS_SHOWN}</button>` : ""}<span><i class="kcal-dia"></i>срок сдачи</span>${days.some(clash) ? `<span><i class="kcal-clk"></i>у кого-то две сдачи в день</span>` : ""}${f.birthdays ? `<span><i class="kcal-dot" style="background:${BDAY_COLOR}"></i>день рождения</span>` : ""}${f.reminders ? `<span><i class="kcal-dot" style="background:${REM_COLOR}"></i>напоминание</span>` : ""}</div>
    </section>`;
}

function nextEventDay(from, data) {
  for (let i = 1; i <= 30; i++) {
    const d = addDays(from, i);
    if (dayEvents(d, data).length) return d;
  }
  return null;
}

function agendaHtml(data) {
  const evs = dayEvents(selected, data);
  const today = startOfDay(new Date());
  const isToday = sameDay(selected, today);
  const hot = evs.some(e => e.kind === "deadline" && dayDiff(parseDay(e.r.deadline), today) <= 1);
  const overdueN = overdueReports(data, today).length;
  const word = n => (n === 1 ? "событие" : n >= 2 && n <= 4 ? "события" : "событий");
  const nextD = evs.length ? null : nextEventDay(selected, data);
  const clash = getFilters().deadlines ? clashOf(loadOf(data.deadlines).get(ymd(selected))) : "";
  const item = e => {
    if (e.kind === "episode") {
      const poster = e.poster ? mediaUrl("/img_proxy", { url: e.poster }) : "";
      const past = e.at.getTime() + e.minutes * 60000 < Date.now();
      return `<button type="button" class="kcal-ai" data-cal-title="${e.id}" data-tl="${e.id}"><time>${e.time}</time><span class="kcal-ad" style="--c:${e.color}"></span>
        <span class="kcal-ac">${poster ? `<img src="${poster}" alt="" loading="lazy">` : ""}<span><b>${esc(e.name)} · ${e.num}</b><span>Выход серии${e.total ? ` · ${e.num} из ${e.total}` : ""}</span>${workPill(e, data.work || {}, past)}</span></span></button>`;
    }
    if (e.kind === "deadline") {
      const poster = e.r.poster_url ? mediaUrl("/img_proxy", { url: e.r.poster_url }) : "";
      const n = dayDiff(parseDay(e.r.deadline), today);
      return `<button type="button" class="kcal-ai" data-cal-report="${esc(e.r.public_id)}"${e.r.title_id ? ` data-tl="${e.r.title_id}"` : ""}><time>${e.time}</time><span class="kcal-ad" style="--c:${n <= 1 ? "var(--amber)" : e.color}"></span>
        <span class="kcal-ac${n <= 1 ? " hot" : ""}">${poster ? `<img src="${poster}" alt="" loading="lazy">` : ""}<span><b>${esc(seriesName(e.r))}${epOf(e.r) != null ? ` · ${epOf(e.r)}` : ""}</b><span>Срок · ${esc(stageOf(e.r).toLowerCase())} · ${dueWords(n)}</span></span></span></button>`;
    }
    if (e.kind === "birthday") return `<button type="button" class="kcal-ai" data-cal-bday><time>${e.time}</time><span class="kcal-ad" style="--c:${e.color}"></span><span class="kcal-ac"><span class="kcal-ic">🎂</span><span><b>${esc(e.b.name)}</b><span>День рождения</span></span></span></button>`;
    return `<button type="button" class="kcal-ai" data-cal-rem><time>${e.time}</time><span class="kcal-ad" style="--c:${e.color}"></span><span class="kcal-ac"><span class="kcal-ic">🔔</span><span><b>${esc(e.r.text)}</b><span>Моё напоминание</span></span></span></button>`;
  };
  return `
    <div class="kcal-agh"><b>${pad2(selected.getDate())}</b><div><span>${MONTHS_GEN[selected.getMonth()]}</span><small>${WD_LONG[selected.getDay()]}${isToday ? " · сегодня" : ""}</small></div>
      <em class="chip${hot ? " hot" : ""}">${evs.length ? `${evs.length} ${word(evs.length)}` : "свободно"}</em></div>
    ${clash ? `<p class="kcal-clash">Больше одной сдачи в день. ${esc(clash)}</p>` : ""}
    <div class="kcal-al${evs.length ? "" : " free"}">${evs.length ? evs.map(item).join("") : `<div class="kcal-empty"><span>Свободный день, сроков и релизов нет</span>${nextD ? `<button type="button" class="kcal-next-btn" data-day="${ymd(nextD)}">Ближайшее: ${nextD.getDate()} ${MONTHS_GEN[nextD.getMonth()]} →</button>` : ""}</div>`}</div>
    ${isToday && overdueN ? `<button type="button" class="kcal-ag-od" data-cal-overdue-jump><span class="kcal-od-dot"></span><span>Просрочено серий: <b>${overdueN}</b></span><i>${showOverdue ? "свернуть" : "показать"}</i></button>` : ""}`;
}

function monthHtml(data) {
  const first = monthCursor;
  const gridStart = startOfWeek(first);
  const today = new Date();
  const cells = Array.from({ length: 42 }, (_, i) => addDays(gridStart, i));
  return `
    <div class="kcal-mmh"><b>${MONTHS_NOM[first.getMonth()]} ${first.getFullYear()}</b>
      <span><button type="button" data-mm-nav="-1" aria-label="Прошлый месяц"><svg viewBox="0 0 24 24"><path d="M15 6l-6 6 6 6"/></svg></button><button type="button" data-mm-nav="1" aria-label="Следующий месяц"><svg viewBox="0 0 24 24"><path d="M9 6l6 6-6 6"/></svg></button></span></div>
    <div class="kcal-mmg">${WEEKDAYS.map(w => `<small>${w}</small>`).join("")}${cells.map(d => `<button type="button" class="kcal-md${d.getMonth() !== first.getMonth() ? " out" : ""}${sameDay(d, today) ? " td" : ""}${sameDay(d, selected) ? " pick" : ""}${dayEvents(d, data).some(e => e.kind === "deadline" || e.kind === "birthday" || e.kind === "reminder") ? " ev" : ""}" data-day="${ymd(d)}">${d.getDate()}</button>`).join("")}</div>`;
}

function bodyHtml(data) {
  return `${ganttHtml(data)}<aside class="kcal-side"><section class="kd-gl kcal-ag" id="kcal-ag">${agendaHtml(data)}</section><section class="kd-gl kcal-mm" id="kcal-mm"><div class="kcal-page">${monthHtml(data)}</div></section></aside>`;
}

function placeNowLine(root) {
  const line = root.querySelector("#cal-now");
  if (!line) return;
  const now = new Date();
  const idx = dayDiff(now, weekStart);
  const frac = (now.getHours() + now.getMinutes() / 60) / 24;
  line.style.left = `calc(var(--kcal-who) + (100% - var(--kcal-who)) * ${((idx + frac) / RANGE_DAYS).toFixed(4)})`;
  line.firstElementChild.textContent = `${pad2(now.getHours())}:${pad2(now.getMinutes())}`;
}

let cache = null;
let cameFrom = 0;

function wireBody(body) {
  body.querySelectorAll("[data-cal-report]").forEach(b => b.addEventListener("click", () => openReportDetail(b.dataset.calReport)));
  body.querySelectorAll("[data-cal-rem]").forEach(b => b.addEventListener("click", () => openRemindersSheet(() => { cache = null; renderWeek(); })));
  body.querySelectorAll("[data-cal-bday]").forEach(b => b.addEventListener("click", () => openBirthdaysSheet(() => { cache = null; renderWeek(); })));
  body.querySelectorAll("[data-cal-title]").forEach(b => b.addEventListener("click", () => {
    switchTab("titles");
    const tid = Number(b.dataset.calTitle);
    if (tid) openTitleDetail(tid);
  }));
  wireDays(body);
  body.querySelector("[data-cal-show]")?.addEventListener("click", () => document.querySelector('[data-cal-layer="deadlines"]')?.click());
  body.querySelector("[data-cal-more]")?.addEventListener("click", () => { showAllRows = !showAllRows; renderWeek(); });
  body.querySelector("[data-cal-overdue]")?.addEventListener("click", () => { showOverdue = !showOverdue; renderWeek(); });
  body.querySelector("[data-cal-overdue-jump]")?.addEventListener("click", () => {
    showOverdue = !showOverdue;
    renderWeek().then(() => {
      if (showOverdue) document.querySelector("#kcal-od")?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    });
  });
}

function wireDays(box) {
  box.querySelectorAll("[data-day]").forEach(b => b.addEventListener("click", () => pickDay(parseDay(b.dataset.day))));
  box.querySelectorAll("[data-mm-nav]").forEach(b => b.addEventListener("click", () => turnMonth(Number(b.dataset.mmNav))));
}

async function turnMonth(dir) {
  const mm = document.querySelector("#kcal-mm");
  const was = mm.querySelector(".kcal-page").innerHTML;
  monthCursor = new Date(monthCursor.getFullYear(), monthCursor.getMonth() + dir, 1);
  const draw = () => {
    mm.innerHTML = `<div class="kcal-page">${monthHtml(cache)}</div>`;
    wireDays(mm);
  };
  draw();
  mm.closest("#cal-body").dataset.month = monthCursor.getTime();
  mm.querySelector(`[data-mm-nav="${dir}"]`).focus({ preventScroll: true });
  const [fresh] = await Promise.all([loadRange(), turnPage(mm, was, dir)]);
  if (!fresh || !mm.isConnected) return;
  const held = mm.contains(document.activeElement);
  draw();
  if (held) mm.querySelector(`[data-mm-nav="${dir}"]`).focus({ preventScroll: true });
}

function pickDay(d) {
  selected = startOfDay(d);
  if (selected.getMonth() !== monthCursor.getMonth() || selected.getFullYear() !== monthCursor.getFullYear()) monthCursor = new Date(selected.getFullYear(), selected.getMonth(), 1);
  const idx = dayDiff(selected, weekStart);
  if (idx < 0 || idx >= RANGE_DAYS) weekStart = startOfWeek(selected);
  renderWeek();
}

async function loadRange() {
  const seq = ++requestSeq;
  const monthEnd = new Date(monthCursor.getFullYear(), monthCursor.getMonth() + 1, 0);
  const fromD = monthCursor < weekStart ? startOfWeek(monthCursor) : weekStart;
  const toD = addDays(weekStart, RANGE_DAYS - 1) > monthEnd ? addDays(weekStart, RANGE_DAYS - 1) : addDays(startOfWeek(monthEnd), 6);
  const from = ymd(fromD);
  const to = ymd(toD);
  if (!cache) {
    const [airings, birthdays, rem, work] = await Promise.all([fetchAirings(), fetchBirthdays(), fetchReminders(), fetchWork()]);
    cache = { airings, birthdays, reminders: rem ? rem.reminders : [], work, deadlines: [], undated: [], from: null, to: null };
  }
  if (cache.from !== from || cache.to !== to) {
    const [cur, past] = await Promise.all([fetchDeadlines(from, to), fetchDeadlines(ymd(addDays(fromD, -60)), ymd(addDays(fromD, -1)))]);
    const seen = new Set(cur.deadlines.map(r => r.public_id));
    Object.assign(cache, cur, { deadlines: [...cur.deadlines, ...past.deadlines.filter(r => !seen.has(r.public_id))] });
    cache.from = from; cache.to = to;
  }
  return seq === requestSeq;
}

async function renderWeek() {
  const root = $("#calendar-body");
  const body = root.querySelector("#cal-body");
  if (!await loadRange() || !body.isConnected) return;
  const page = body.querySelector("#kcal-mm > .kcal-page"), was = page?.innerHTML, wasMonth = Number(body.dataset.month);
  body.innerHTML = bodyHtml(cache);
  wireBody(body);
  body.dataset.month = monthCursor.getTime();
  if (page && wasMonth && wasMonth !== monthCursor.getTime()) turnPage(body.querySelector("#kcal-mm"), was, monthCursor.getTime() > wasMonth ? 1 : -1);
  const gantt = body.querySelector(".kcal-gt");
  const show = wireThreads(gantt, body.querySelector("#kcal-ag"));
  if (can("reports.manage")) {
    wireDrag(gantt, {
      days: Array.from({ length: RANGE_DAYS }, (_, i) => addDays(weekStart, i)),
      reports: [...cache.deadlines, ...cache.undated],
      today: dayDiff(new Date(), weekStart),
      hush: () => show(""),
      onSaved: () => { cache = null; renderWeek(); },
    });
  }
  slideWeek(gantt, cameFrom);
  cameFrom = 0;
  const label = root.querySelector(".page-header .kd-label");
  if (label) label.textContent = `Команда · ${MONTHS_NOM[selected.getMonth()].toLowerCase()} ${selected.getFullYear()}`;
}

function renderShell() {
  const root = $("#calendar-body");
  root.innerHTML = headerHtml();
  root.querySelectorAll("[data-cal-nav]").forEach(b => b.addEventListener("click", () => {
    const dir = Number(b.dataset.calNav);
    if (dir === 0) { weekStart = startOfWeek(new Date()); pickDay(new Date()); return; }
    cameFrom = dir;
    weekStart = addDays(weekStart, dir * 7);
    selected = addDays(selected, dir * 7);
    monthCursor = new Date(selected.getFullYear(), selected.getMonth(), 1);
    renderWeek();
  }));
  keyListener?.abort();
  keyListener = new AbortController();
  document.addEventListener("keydown", e => {
    if (!root.isConnected) { keyListener?.abort(); return; }
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    if (!root.offsetParent || e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return;
    if (e.target.closest?.("input, textarea, select, [contenteditable]") || document.querySelector(".overlay")) return;
    e.preventDefault();
    root.querySelector(`[data-cal-nav="${e.key === "ArrowLeft" ? -1 : 1}"]`)?.click();
  }, { signal: keyListener.signal });
  root.querySelectorAll("[data-cal-layer]").forEach(b => b.addEventListener("click", () => {
    const f = getFilters();
    f[b.dataset.calLayer] = !f[b.dataset.calLayer];
    setFilters(f);
    b.classList.toggle("on", f[b.dataset.calLayer]);
    b.setAttribute("aria-pressed", String(f[b.dataset.calLayer]));
    renderWeek();
  }));
  return renderWeek();
}

export async function loadCalendar() {
  cache = null;
  window.clearInterval(nowTimer);
  nowTimer = window.setInterval(() => {
    const body = document.querySelector("#cal-body");
    if (!body || !body.isConnected) { window.clearInterval(nowTimer); return; }
    placeNowLine(body);
  }, 60000);
  try {
    await renderShell();
  } catch (e) {
    const body = document.querySelector("#cal-body");
    if (body) body.innerHTML = `<div class="bento-empty">Не удалось загрузить календарь: ${esc(e.message)}</div>`;
    return false;
  }
}
