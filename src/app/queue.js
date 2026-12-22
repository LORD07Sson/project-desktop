
import { rollText } from "./roll-digits.js";
import { state, can } from "./state.js";
import { apiGet, apiPost, tabSkeleton, toast, openSheet, dismissSheet } from "./api.js";
import { $, esc, plural } from "./utils.js";
import { imgProxy, titleArt } from "./title-page.js";
import { openReportDetail } from "./report-detail.js";
import { personLines, rosterPeople } from "./report-detail-view.js";
import { switchTab } from "./tabs.js";
import { seriesParts } from "./reports.js";
import { setBackdrop } from "./backdrop.js";
import { flip, pressDone, still } from "./motion.js";
import { daysLeft, dueText, isLate, leadHtml, lineHtml, rank, swapLead, untilDue } from "./queue-plan.js";

const DAY_MS = 86400000;
let skipStatusOpenUntil = 0;
let personal = null;

const COLUMNS = [
  { key: "hot", label: "Горит", hint: "просрочено, сегодня и завтра", test: (it, l) => !it.personal_submitted_by_deadline && l !== null && l <= 1 },
  { key: "week", label: "На неделе", hint: "2–7 дней", test: (it, l) => !it.personal_submitted_by_deadline && l !== null && l > 1 && l <= 7 },
  { key: "later", label: "Позже", hint: "дальше недели и без срока", test: (it, l) => !it.personal_submitted_by_deadline && (l === null || l > 7) },
  { key: "submitted", label: "Сдано вовремя", hint: "личная сдача до срока", test: it => it.personal_submitted_by_deadline },
];

const STATUS_PCT = { draft: 6, working: 45, revision: 60, review: 75, completed: 100 };
const WEEKDAYS = ["воскресенье", "понедельник", "вторник", "среда", "четверг", "пятница", "суббота"];
const MONTHS = ["января", "февраля", "марта", "апреля", "мая", "июня", "июля", "августа", "сентября", "октября", "ноября", "декабря"];
const pad2 = n => String(n).padStart(2, "0");
const cleanLabel = s => String(s || "").replace(/^[^\p{L}\p{N}]+/u, "");
const QUEUE_MODE_KEY = "project.queue.view";
let queueMode = "deadlines";
try { if (localStorage.getItem(QUEUE_MODE_KEY) === "statuses") queueMode = "statuses"; } catch (_) { }

function viewSwitch() {
  return `<div class="q-view-switch" role="tablist" aria-label="Вид очереди">
    <button type="button" class="qf-chip${queueMode === "deadlines" ? " active" : ""}" data-q-mode="deadlines">По срокам</button>
    <button type="button" class="qf-chip${queueMode === "statuses" ? " active" : ""}" data-q-mode="statuses">Мои статусы</button>
  </div>`;
}

function bindViewSwitch(root) {
  root.querySelectorAll("[data-q-mode]").forEach(button => button.addEventListener("click", () => {
    queueMode = button.dataset.qMode;
    try { localStorage.setItem(QUEUE_MODE_KEY, queueMode); } catch (_) { }
    loadQueue();
  }));
}

const linesOf = (it, aliases) => personLines(it.tally_notes, { people: rosterPeople(it.assignees), aliases }, state.telegramId);

function linesHtml(r) {
  if (!r) return "";
  return `<span class="kd-qr-ln" title="Ваши реплики по последнему подсчёту. Всего в серии ${r.total}"><b>${r.n}</b> ${plural(r.n, "реплика", "реплики", "реплик")}</span>`;
}

const MOVES = {
  "Очередь": { to: "В работе", label: "В работу", icon: "M5 12h13M12.5 6l6 6-6 6", done: "Взяли", title: "Отметить у себя, что серия в работе" },
  "В работе": { to: "Сдано", label: "Сдано", icon: "m5 12.5 4.5 4.5L19 7.5", done: "Сдано", title: "Отметить у себя, что серия сдана. Файл по-прежнему отправляется боту" },
};
const stepOf = (view, it) => view.steps.get(it.public_id)?.name || "Очередь";

function moveBtn(view, it, main) {
  const go = MOVES[stepOf(view, it)];
  if (!go || !view.columns[go.to] || it.personal_submitted_by_deadline) return "";
  return `<button type="button" class="btn${main ? " primary" : ""} q-do" data-q-do="${esc(it.public_id)}" title="${go.title}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="${go.icon}"/></svg>${go.label}</button>`;
}

function rowHtml(it, view) {
  const submitted = !!it.personal_submitted_by_deadline;
  const left = daysLeft(it.deadline, view.today);
  const src = it.poster_url ? imgProxy(it.poster_url) : null;
  const head = it.title_name || it.title;
  const ep = it.title_name ? it.episode : "";
  const pct = STATUS_PCT[it.status] ?? 0;
  const hot = !submitted && left !== null && left <= 1;
  const ticks = !submitted && left === 0;
  const step = view.steps.get(it.public_id);
  const since = step?.name === "В работе" ? doneAgo(step.at) : null;
  return `
    <div class="kd-gl kd-qr${hot ? " hot" : ""} q-open" data-q-open="${esc(it.public_id)}" role="button" tabindex="0" aria-label="Открыть отчёт ${esc(it.public_id)}">
      ${src ? `<img class="kd-qr-pc" src="${src}" alt="" loading="lazy">` : `<span class="kd-qr-pc kd-qr-ph"></span>`}
      <div class="kd-qr-t">
        <small>${esc(it.public_id)}${ep ? ` · ${esc(String(ep).toUpperCase())}` : ""}</small>
        <b>${esc(head)}</b>
        <span>${it.role ? `Моя роль — ${esc(it.role)}` : esc(cleanLabel(it.status_label))}</span>${linesHtml(linesOf(it, view.aliases))}${step?.name === "В работе" ? `<span class="q-step">в работе${since ? ` · ${esc(since.ago)}` : ""}</span>` : ""}
      </div>
      <div class="kd-qr-pr"><small><span>Готовность</span><span>${pct}%</span></small><span class="kd-track"><i style="width:${pct}%"></i></span></div>
      <div class="kd-qr-cd">
        <small>${submitted ? "Статус" : ticks ? (isLate(it.deadline) ? "Срок вышел" : "Осталось") : "Срок"}</small>
        <b ${ticks ? `data-q-cd="${esc(it.deadline)}"` : ""}>${submitted ? "Сдано вовремя" : ticks ? untilDue(it.deadline) : dueText(left)}</b>
      </div>
      <div class="kd-qr-ac">${moveBtn(view, it, false)}<button class="kd-link" type="button" data-q-view>Открыть отчёт</button></div>
    </div>`;
}

let tickTimer = null;

const clockText = () => {
  const d = new Date();
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
};

function startTicker(root) {
  clearTimeout(tickTimer);
  const tick = () => {
    if (!root.isConnected) return;
    rollText(root.querySelector("[data-q-clock]"), clockText());
    root.querySelectorAll("[data-q-cd]").forEach(el => rollText(el, untilDue(el.dataset.qCd)));
    tickTimer = setTimeout(tick, 1000 - (Date.now() % 1000) + 5);
  };
  tick();
}

async function fillNearest(root, today) {
  const box = root.querySelector(".q-near");
  const to = new Date(Date.parse(today) + 14 * DAY_MS).toISOString().slice(0, 10);
  let list;
  try { list = (await apiGet("/calendar/deadlines", { from: today, to })).reports || []; } catch (_) { return; }
  if (!box?.isConnected) return;
  list = list.filter(r => r.deadline && r.status !== "completed" && r.status !== "cancelled" && daysLeft(r.deadline, today) >= 0)
    .sort((a, b) => a.deadline.localeCompare(b.deadline));
  if (!list.length) return;
  const line = lineHtml(list, today, "data-q-near");
  list = list.slice(0, 6);
  box.innerHTML = `<div class="kd-sh"><h2>Ближайшее у команды</h2><span class="kd-label">сроки на две недели</span><span class="kd-orn"></span><button type="button" class="kd-link" data-q-cal>Календарь</button></div>
    ${line}
    <div class="q-near-grid">${list.map(r => {
      const left = daysLeft(r.deadline, today);
      const src = r.poster_url ? imgProxy(r.poster_url) : "";
      const name = r.title_name || String(r.title || r.public_id).replace(/\s*[,—–-]\s*сери[яи].*$/i, "");
      const ep = (/(\d+)$/.exec(seriesParts(r).ep) || [])[1];
      return `<button type="button" class="kd-gl q-near-card${left <= 1 ? " hot" : ""}" data-q-near="${esc(r.public_id)}">
        ${src ? `<img src="${esc(src)}" alt="" loading="lazy">` : `<span class="q-near-ph"></span>`}
        <span class="q-near-t"><b>${esc(name)}</b><small>${esc([ep && `${Number(ep)} серия`, r.public_id].filter(Boolean).join(" · "))}</small></span>
        <em>${dueText(left, r.deadline)}</em></button>`;
    }).join("")}</div>`;
  box.hidden = false;
  box.querySelector("[data-q-cal]").addEventListener("click", () => switchTab("calendar"));
  box.querySelectorAll("[data-q-near]").forEach(b => b.addEventListener("click", () => openReportDetail(b.dataset.qNear)));
}

export async function loadQueue() {
  if (queueMode === "statuses") return loadPersonalStatuses();
  const root = $("#queue-body");
  if (!root) return;
  tabSkeleton(root, `<div class="skeleton-wrap"><div class="skeleton-row"></div><div class="skeleton-row"></div><div class="skeleton-row"></div></div>`);
  let d, roster, board;
  try {
    [d, roster, board] = await Promise.all([apiGet("/me/queue"), apiGet("/roster/aliases").catch(() => ({})), apiGet("/me/board").catch(() => ({}))]);
  } catch (e) {
    root.innerHTML = `<div class="bento-empty">Не удалось загрузить очередь: ${esc(e.message)}</div>`;
    return false;
  }
  const view = {
    today: d.today,
    items: d.items || [],
    week: d.completed_week || 0,
    aliases: roster.aliases || {},
    columns: Object.fromEntries((board.columns || []).map(c => [c.name, c.id])),
    steps: new Map((board.items || []).map(it => [it.public_id, { name: it.column_name, at: it.moved_at }])),
    skip: 0,
  };
  const lead = view.items.find(it => it.title_id || it.poster_url);
  if (lead) setBackdrop(titleArt(lead.title_id, "banner", 1440), imgProxy(lead.poster_url));
  root.classList.remove("q-calm");
  paintQueue(root, view);
  refreshQueueBadge();
}

function sums(view) {
  const lefts = view.items.filter(it => !it.personal_submitted_by_deadline && it.deadline).map(it => ({ n: daysLeft(it.deadline, view.today), late: isLate(it.deadline) }));
  const overdue = lefts.filter(l => l.late).length;
  const nearest = lefts.length ? Math.min(...lefts.map(l => l.n)) : null;
  return { all: view.items.length, hot: lefts.filter(l => l.n <= 1).length, overdue, nearest, week: view.week };
}

function headHtml(view) {
  const now = new Date();
  const n = sums(view);
  return `
    <div class="page-header">
      <div>
        <span class="kd-label">Моё · ${WEEKDAYS[now.getDay()]}, ${now.getDate()} ${MONTHS[now.getMonth()]}</span>
        <h1>Моя очередь</h1>
        ${view.items.length && view.columns["Сдано"] ? `<div class="sub">Кнопки «В работу» и «Сдано» меняют только ваши личные статусы. Файлы сдаются боту.</div>` : ""}
      </div>
      <div class="kd-sum">
        <div class="kd-now"><small>Сейчас</small><b class="q-clock" data-q-clock></b></div>
        <div><small>Активные</small><b data-q-sum="all">${n.all}</b></div>
        <div><small>Горит</small><b class="${n.hot ? "hot" : ""}" data-q-sum="hot">${n.hot}</b></div>
        <div><small>${n.overdue ? "Просрочено" : "Ближайший срок"}</small><b class="${n.overdue ? "hot" : ""}">${n.overdue || (n.nearest === null ? "—" : dueText(n.nearest))}</b></div>
        <div><small>Сдано за неделю</small><b data-q-sum="week">${n.week}</b></div>
      </div>
    </div>`;
}

function paintQueue(root, view) {
  const { items, today } = view;
  if (!items.length) {
    clearTimeout(tickTimer);
    root.innerHTML = headHtml(view) + viewSwitch() + `
      <div class="q-empty">
        <div class="q-empty-ic">☕</div>
        <b>${view.cleared ? "Всё сдано" : "На руках пусто"}</b>
        <p>${view.cleared ? "Больше серий на вас нет. Можно выдохнуть или взять что-нибудь свободное." : "Когда вам назначат серию, она появится здесь с обратным отсчётом до срока."}</p>
        <div class="q-empty-acts">${can("reports.list") ? `<button class="btn primary" data-q-free>Серии без исполнителя</button>` : ""}<button class="btn" data-q-titles>Проголосовать за тайтлы</button></div>
      </div>
      <section class="q-near" hidden></section>`;
    bindViewSwitch(root);
    root.querySelector("[data-q-titles]").addEventListener("click", () => switchTab("titles"));
    root.querySelector("[data-q-free]")?.addEventListener("click", () => { switchTab("list"); document.querySelector("[data-qf=\"unassigned\"]")?.click(); });
    startTicker(root);
    fillNearest(root, today);
    return;
  }

  const groups = COLUMNS.map(col => {
    const list = items.filter(it => col.test(it, daysLeft(it.deadline, today)));
    if (!list.length) return "";
    return `
      <div class="kd-sh"><h2>${col.label}</h2><span class="kd-label">${list.length} · ${col.hint}</span><span class="kd-orn"></span></div>
      <div class="kd-qlist">${list.map(it => rowHtml(it, view)).join("")}</div>`;
  }).join("");
  root.innerHTML = headHtml(view) + viewSwitch() + `<div class="q-lead-box"></div>${items.length > 1 ? lineHtml(items.filter(it => !it.personal_submitted_by_deadline), today, "data-q-find") : ""}<div class="kd-queue">${groups}</div>`;
  bindViewSwitch(root);
  paintLead(root, view);
  startTicker(root);
  wireRows(root, view);
}

function paintLead(root, view, slide = false) {
  const box = root.querySelector(".q-lead-box");
  const list = rank(view.items.filter(it => !it.personal_submitted_by_deadline), view.today, it => stepOf(view, it), it => linesOf(it, view.aliases));
  if (list.length < 2) { box.innerHTML = ""; return; }
  const pick = list[view.skip % list.length];
  const html = leadHtml(pick, { many: list.length > 1, actions: `${moveBtn(view, pick.it, true)}<button type="button" class="btn" data-q-lead-open>Открыть отчёт</button>` });
  if (slide) swapLead(box, html); else box.innerHTML = html;
  const card = box.firstElementChild;
  card.querySelector("[data-q-lead-open]").addEventListener("click", () => openReportDetail(pick.it.public_id));
  card.querySelector("[data-q-other]")?.addEventListener("click", () => { view.skip++; paintLead(root, view, true); });
  card.querySelector("[data-q-do]")?.addEventListener("click", e => advance(root, view, e.currentTarget));
}

function wireRows(root, view) {
  const rows = [...root.querySelectorAll("[data-q-open]")];
  rows.forEach((el, i) => {
    const open = () => openReportDetail(el.dataset.qOpen);
    el.addEventListener("click", e => { if (!e.target.closest("button")) open(); });
    el.addEventListener("keydown", e => {
      if (e.target.closest("button")) return;
      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); open(); }
      const go = { ArrowDown: 1, ArrowUp: -1 }[e.key];
      if (go && rows[i + go]) { e.preventDefault(); rows[i + go].focus(); }
    });
    el.querySelector("[data-q-view]").addEventListener("click", open);
    el.querySelector("[data-q-do]")?.addEventListener("click", e => advance(root, view, e.currentTarget));
  });
  root.querySelectorAll("[data-q-find]").forEach(pin => pin.addEventListener("click", () => {
    const row = rows.find(r => r.dataset.qOpen === pin.dataset.qFind);
    if (!row) return;
    row.scrollIntoView({ block: "center", behavior: still() ? "auto" : "smooth" });
    row.focus({ preventScroll: true });
    row.classList.remove("q-flash");
    void row.offsetWidth;
    row.classList.add("q-flash");
  }));
}

async function sendMove(publicId, columnId) {
  await apiPost(`/me/board/items/${encodeURIComponent(publicId)}/move`, { column_id: Number(columnId) });
}

async function advance(root, view, btn) {
  const id = btn.dataset.qDo;
  const it = view.items.find(x => x.public_id === id);
  const go = it && MOVES[stepOf(view, it)];
  if (!go || view.busy) return;
  view.busy = true;
  btn.disabled = true;
  try {
    await sendMove(id, view.columns[go.to]);
  } catch (e) {
    view.busy = false;
    btn.disabled = false;
    toast(`Не удалось отметить: ${e.message}`, "error");
    return;
  }
  await pressDone(btn, go.done, 750);
  view.busy = false;
  if (!root.contains(btn)) return;
  view.steps.set(id, { name: go.to, at: new Date().toISOString().slice(0, 19).replace("T", " ") });
  const gone = go.to === "Сдано";
  root.classList.add("q-calm");
  if (gone) {
    const row = root.querySelector(`.kd-qr[data-q-open="${window.CSS.escape(id)}"]`);
    if (row && !still()) await row.animate([{ opacity: 1, transform: "none" }, { opacity: 0, transform: "translateX(48px)" }], { duration: 240, easing: "ease-in", fill: "forwards" }).finished.catch(() => { });
    view.items = view.items.filter(x => x !== it);
    view.week++;
    view.cleared = !view.items.length;
    toast("Отмечено у вас: сдано.", "success", { label: "Отменить", onClick: async () => {
      try { await sendMove(id, view.columns["В работе"]); await loadQueue(); } catch (e) { toast(`Не удалось вернуть: ${e.message}`, "error"); }
    } });
  }
  const top = root.scrollTop;
  view.skip = 0;
  flip(root, ".kd-qr", el => el.dataset.qOpen, () => paintQueue(root, view));
  root.scrollTop = top;
  refreshQueueBadge();
}

async function loadPersonalStatuses() {
  const root = $("#queue-body");
  if (!root) return;
  clearTimeout(tickTimer);
  tabSkeleton(root, `<div class="skeleton-wrap"><div class="skeleton-row"></div><div class="skeleton-row"></div><div class="skeleton-row"></div></div>`);
  try {
    personal = await apiGet("/me/board");
    personal.items ||= [];
    personal.columns ||= [];
    renderPersonalStatuses(root, personal);
  } catch (error) {
    root.innerHTML = `${viewSwitch()}<div class="bento-empty">Не удалось загрузить личные статусы: ${esc(error.message)}</div>`;
    bindViewSwitch(root);
  }
}

const STATUS_LOOK = {
  "Очередь": { tone: "queue", hint: "ещё не начато", empty: "Назначенные вам серии появятся здесь сами", next: "В работе", nextLabel: "→ В работу" },
  "В работе": { tone: "work", hint: "делаю сейчас", empty: "Перетащите сюда серию, за которую взялись", next: "Сдано", nextLabel: "✓ Сдано" },
  "Сдано": { tone: "done", hint: "отмечено сданным", empty: "Сюда попадут сданные серии" },
};

function doneAgo(movedAt) {
  const t = movedAt ? new Date(`${String(movedAt).slice(0, 19).replace(" ", "T")}Z`) : null;
  if (!t || isNaN(t)) return null;
  const s = Math.max(0, Math.round((Date.now() - t) / 1000));
  const ago = s < 60 ? "только что" : s < 3600 ? `${Math.floor(s / 60)} мин назад`
    : s < 86400 ? `${Math.floor(s / 3600)} ч назад` : `${Math.floor(s / 86400)} дн назад`;
  return { ago, full: t.toLocaleString("ru-RU", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) };
}

function dueChip(item) {
  if (item.is_done) {
    const when = doneAgo(item.moved_at);
    return when ? `<span class="psb-due done" title="Отмечено ${esc(when.full)}">сдано · ${esc(when.ago)}</span>` : `<span class="psb-due done">сдано</span>`;
  }
  if (item.submitted_by_deadline) return `<span class="psb-due done">сдано вовремя</span>`;
  if (!item.deadline) return `<span class="psb-due">без срока</span>`;
  const [y, m, d] = item.deadline.slice(0, 10).split("-").map(Number);
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const days = Math.round((new Date(y, m - 1, d) - today) / DAY_MS);
  const date = `${pad2(d)}.${pad2(m)}`;
  if (days < 0) return `<span class="psb-due hot" title="Срок ${date}">просрочено ${-days} дн</span>`;
  if (days === 0) return `<span class="psb-due hot" title="Срок ${date}">сегодня</span>`;
  if (days === 1) return `<span class="psb-due warn" title="Срок ${date}">завтра</span>`;
  if (days <= 7) return `<span class="psb-due warn" title="Срок ${date}">через ${days} дн</span>`;
  return `<span class="psb-due">до ${date}</span>`;
}

function renderPersonalStatuses(root, data) {
  const columns = data.columns || [];
  const items = data.items || [];
  const byColumn = Object.fromEntries(columns.map(column => [column.id, []]));
  items.forEach(item => { if (byColumn[item.column_id]) byColumn[item.column_id].push(item); });
  const done = items.filter(item => item.is_done).length;
  const overdue = items.filter(item => item.is_overdue).length;
  const working = columns.filter(c => (STATUS_LOOK[c.name] || {}).tone === "work").reduce((n, c) => n + (byColumn[c.id] || []).length, 0);
  const pct = items.length ? Math.round(done * 100 / items.length) : 0;
  const lead = items.find(item => item.title_id || item.poster_url);
  if (lead) setBackdrop(titleArt(lead.title_id, "banner", 1440), imgProxy(lead.poster_url));
  const columnByName = Object.fromEntries(columns.map(c => [c.name, c]));
  const head = `<div class="page-header psb-head">
    <div><span class="kd-label">Моё · видно только вам</span><h1>Мои статусы</h1>
      <div class="sub">Отмечайте, что взяли и что сдали. Общий статус серии в студии от этого не меняется.</div></div>
    ${items.length ? `<div class="kd-sum">
      <div><small>Мои серии</small><b>${items.length}</b></div>
      <div><small>В работе</small><b>${working}</b></div>
      <div><small>Сдано</small><b>${done}</b><i class="psb-sum-bar"><em style="width:${pct}%"></em></i></div>
      <div><small>Просрочено</small><b class="${overdue ? "hot" : ""}">${overdue}</b></div></div>` : ""}</div>`;
  const columnsHtml = columns.map(column => {
    const look = STATUS_LOOK[column.name] || { tone: column.is_done ? "done" : "queue", hint: "", empty: "Пока пусто" };
    const cards = byColumn[column.id] || [];
    const next = look.next && columnByName[look.next];
    const cardHtml = cards.map(item => {
      const poster = item.poster_url ? `<img class="psb-poster" src="${esc(imgProxy(item.poster_url))}" alt="" loading="lazy">` : `<span class="psb-poster psb-poster-empty">${esc(String(item.title_name || item.title || "?").slice(0, 1).toUpperCase())}</span>`;
      const title = item.title_name || item.title || "Без названия";
      const episode = item.title_name && item.episode ? String(item.episode) : "";
      return `<article class="psb-card${item.is_overdue ? " overdue" : ""}" data-q-status-open="${esc(item.public_id)}" tabindex="0" role="button" title="Открыть ${esc(item.public_id)}">
        ${poster}
        <div class="psb-body">
          <b class="psb-name">${esc(title)}</b>
          <span class="psb-sub">${esc([episode, item.role].filter(Boolean).join(" · ") || item.global_status || "")}</span>
          <div class="psb-foot">${dueChip(item)}<small class="psb-id">${esc(item.public_id)}</small></div>
        </div>
        <div class="psb-actions">
          ${next ? `<button type="button" class="psb-act primary" data-q-status-move="${esc(item.public_id)}" data-to="${next.id}">${esc(look.nextLabel)}</button>` : ""}
          ${look.tone === "work" && columnByName["Очередь"] ? `<button type="button" class="psb-act" data-q-status-move="${esc(item.public_id)}" data-to="${columnByName["Очередь"].id}" title="Вернуть в очередь">↩ В очередь</button>` : ""}
          ${look.tone === "done" && columnByName["В работе"] ? `<button type="button" class="psb-act" data-q-status-move="${esc(item.public_id)}" data-to="${columnByName["В работе"].id}" title="Снять отметку о сдаче">↩ Вернуть в работу</button>` : ""}
          ${item.is_manual ? `<button type="button" class="psb-act ghost" data-q-status-remove="${esc(item.public_id)}" title="Убрать только с моей доски">Убрать</button>` : ""}
        </div></article>`;
    }).join("");
    const empty = `<div class="psb-empty"><span>${esc(look.empty)}</span></div>`;
    return `<section class="psb-col tone-${look.tone}" data-q-status-col="${column.id}">
      <header class="psb-col-head"><i class="psb-dot"></i><b>${esc(column.name)}</b><span class="psb-count">${cards.length}</span><small>${esc(look.hint)}</small></header>
      <div class="psb-cards">${cardHtml || empty}</div></section>`;
  }).join("");
  const blank = `<div class="psb-blank"><b>Пока ничего нет</b><span>Серии, которые вам назначат, появятся здесь сами. Можно добавить и вручную.</span>
      <button type="button" class="btn primary" data-q-status-add>+ Добавить серию</button></div>`;
  root.innerHTML = `${head}<div class="psb-toolbar">${viewSwitch()}${items.length ? `<span class="psb-tip">Перетаскивайте карточки между колонками или жмите кнопки на них</span>
      <button type="button" class="btn primary" data-q-status-add>+ Добавить серию</button>` : ""}</div>
    ${!columns.length ? `<div class="q-empty">Групп пока нет.</div>` : items.length ? `<div class="psb-board">${columnsHtml}</div>` : blank}`;
  bindViewSwitch(root);
  root.querySelectorAll("[data-q-status-add]").forEach(button => button.addEventListener("click", openAvailableReports));
  root.querySelectorAll("[data-q-status-open]").forEach(card => {
    const open = () => openReportDetail(card.dataset.qStatusOpen);
    card.addEventListener("click", event => {
      if (Date.now() < skipStatusOpenUntil) { skipStatusOpenUntil = 0; return; }
      if (!event.target.closest("button")) open();
    });
    card.addEventListener("keydown", event => { if ((event.key === "Enter" || event.key === " ") && !event.target.closest("button")) { event.preventDefault(); open(); } });
    wireStatusDrag(card);
  });
  root.querySelectorAll("[data-q-status-move]").forEach(button => button.addEventListener("click", event => {
    event.stopPropagation();
    button.disabled = true;
    moveStatusCard(button.dataset.qStatusMove, button.dataset.to);
  }));
  root.querySelectorAll("[data-q-status-remove]").forEach(button => button.addEventListener("click", async event => {
    event.stopPropagation();
    try {
      await apiPost(`/me/board/items/${encodeURIComponent(button.dataset.qStatusRemove)}/remove`, {});
      toast("Карточка убрана с вашей доски.", "success");
      await loadQueue();
    } catch (error) { toast(`Не удалось убрать карточку: ${error.message}`, "error"); }
  }));
}

function wireStatusDrag(card) {
  card.addEventListener("pointerdown", down => {
    if (down.button !== 0 || down.target.closest("button")) return;
    const startX = down.clientX, startY = down.clientY;
    let ghost = null, overCol = null;
    card.setPointerCapture(down.pointerId);
    const move = e => {
      if (e.pointerId !== down.pointerId) return;
      if (!ghost) {
        if (Math.hypot(e.clientX - startX, e.clientY - startY) < 6) return;
        const rect = card.getBoundingClientRect();
        ghost = card.cloneNode(true);
        ghost.classList.add("board-card-ghost");
        ghost.style.width = `${rect.width}px`;
        document.body.appendChild(ghost);
        card.classList.add("dragging");
        document.body.style.cursor = "grabbing";
      }
      ghost.style.left = `${e.clientX + 14}px`;
      ghost.style.top = `${e.clientY + 14}px`;
      const under = document.elementFromPoint(e.clientX, e.clientY);
      const col = under && under.closest("[data-q-status-col]");
      if (col !== overCol) {
        overCol?.classList.remove("drag-over");
        overCol = col;
        overCol?.classList.add("drag-over");
      }
    };
    const up = e => {
      if (e.pointerId !== down.pointerId) return;
      card.removeEventListener("pointermove", move);
      card.removeEventListener("pointerup", up);
      card.removeEventListener("pointercancel", up);
      if (!ghost) return;
      ghost.remove();
      card.classList.remove("dragging");
      document.body.style.cursor = "";
      overCol?.classList.remove("drag-over");
      skipStatusOpenUntil = Date.now() + 500;
      const from = card.closest("[data-q-status-col]");
      if (e.type === "pointerup" && overCol && overCol !== from) moveStatusCard(card.dataset.qStatusOpen, overCol.dataset.qStatusCol);
    };
    card.addEventListener("pointermove", move);
    card.addEventListener("pointerup", up);
    card.addEventListener("pointercancel", up);
  });
}

async function openAvailableReports() {
  const overlay = openSheet(`<h2>Добавить серию</h2><p class="my-status-picker-hint">Серия появится в «Очереди» только на вашей доске. Общий статус и назначения не изменятся.</p><input class="my-status-picker-search" type="search" placeholder="Название или номер серии" aria-label="Поиск серии"><div class="my-status-picker-list"><div class="my-status-empty">Загружаю серии…</div></div>`, "wide");
  const input = overlay.querySelector(".my-status-picker-search");
  const list = overlay.querySelector(".my-status-picker-list");
  let timer;
  let request = 0;
  const render = async () => {
    const current = ++request;
    list.innerHTML = `<div class="my-status-empty">Загружаю серии…</div>`;
    try {
      const data = await apiGet(`/me/board/available?q=${encodeURIComponent(input.value.trim())}`);
      if (current !== request || !overlay.isConnected) return;
      const items = data.items || [];
      if (!items.length) {
        list.innerHTML = `<div class="my-status-empty">Нет доступных серий для добавления.</div>`;
        return;
      }
      list.innerHTML = items.map(item => {
        const poster = item.poster_url ? `<img src="${esc(imgProxy(item.poster_url))}" alt="" loading="lazy">` : `<span class="my-status-picker-poster"></span>`;
        return `<button type="button" class="my-status-picker-item" data-q-status-add-item="${esc(item.public_id)}">${poster}<span><small>${esc(item.public_id)}${item.deadline ? ` · срок ${esc(item.deadline.slice(8, 10))}.${esc(item.deadline.slice(5, 7))}` : " · без срока"}</small><b>${esc(item.title_name || item.title || "Без названия")}</b><span>${esc(item.title)}</span></span><strong>Добавить</strong></button>`;
      }).join("");
      list.querySelectorAll("[data-q-status-add-item]").forEach(button => button.addEventListener("click", async () => {
        button.disabled = true;
        try {
          await apiPost(`/me/board/items/${encodeURIComponent(button.dataset.qStatusAddItem)}/add`, {});
          dismissSheet(overlay);
          toast("Серия добавлена в «Очередь».", "success");
          await loadQueue();
        } catch (error) {
          button.disabled = false;
          toast(`Не удалось добавить серию: ${error.message}`, "error");
        }
      }));
    } catch (error) {
      if (current === request) list.innerHTML = `<div class="my-status-empty">Не удалось загрузить серии: ${esc(error.message)}</div>`;
    }
  };
  input.addEventListener("input", () => { clearTimeout(timer); timer = setTimeout(render, 180); });
  render();
}

async function moveStatusCard(publicId, columnId) {
  const root = $("#queue-body");
  const data = personal;
  const item = data?.items.find(x => x.public_id === publicId);
  const column = data?.columns.find(c => c.id === Number(columnId));
  if (!item || !column || item.column_id === column.id) return;
  const was = { ...item };
  const from = item.column_id;
  const place = (target, patch) => {
    Object.assign(item, patch);
    flip(root, ".psb-card", el => el.dataset.qStatusOpen, () => renderPersonalStatuses(root, data));
    if (!target) return;
    const card = root.querySelector(`.psb-card[data-q-status-open="${window.CSS.escape(publicId)}"]`);
    card?.classList.add("landed");
  };
  data.items = [item, ...data.items.filter(x => x !== item)];
  place(true, { column_id: column.id, column_name: column.name, is_done: !!column.is_done, is_overdue: column.is_done ? false : item.is_overdue, moved_at: new Date().toISOString().slice(0, 19).replace("T", " ") });
  try {
    await sendMove(publicId, column.id);
    toast(`Теперь «${column.name}». Общий статус серии не изменился.`, "success", { label: "Отменить", onClick: () => moveStatusCard(publicId, from) });
    refreshQueueBadge();
  } catch (error) {
    if (data === personal && root.querySelector(".psb-board")) place(false, was);
    toast(`Не удалось переместить серию: ${error.message}`, "error");
  }
}

export async function refreshQueueBadge() {
  const el = $("#queue-badge");
  if (!el) return;
  try {
    const d = await apiGet("/me/queue");
    const hot = (d.items || []).filter(it => {
      if (it.personal_submitted_by_deadline) return false;
      const l = daysLeft(it.deadline, d.today);
      return l !== null && l <= 1;
    }).length;
    el.textContent = String(hot);
    el.hidden = !hot;
  } catch (_) { el.hidden = true; }
}
