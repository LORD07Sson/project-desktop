
import { state } from "./state.js";
import { loadPeopleNames, humanizeEvents, personName } from "./people-names.js";
import { apiGet, toast, dialogSkeletonHtml, mediaUrl, tabSkeleton } from "./api.js";
import { $, esc, relTime, STATUS_COLOR_VAR, plural } from "./utils.js";
import { openReportDetail } from "./report-detail.js";
import { markFeedSeen, getFeedLastSeen } from "./feed-badge.js";
import { loadAvatars } from "./profile.js";
import { enhanceSelects } from "./fancy-select.js";
import { buildStories, countKinds, eventMs, plainText } from "./feed-core.js";
import { flip, slideOn } from "./motion.js";
import { glide, roll } from "../pulse/motion.js";

const FEED_PAGE_SIZE = 60;
const AUTO_REFRESH_MS = 25_000;
let autoTimer = null;
let feedGen = 0;
let baseEvents = [];
let week = [];
const actorTids = new Map();
const sharedNames = new Set();

function rememberTid(name, tid) {
  const known = actorTids.get(name);
  if (known && known !== tid) sharedNames.add(name);
  actorTids.set(name, tid);
}

function rememberTeam(names) {
  for (const [key, name] of names || []) if (/^\d+$/.test(key) && name) rememberTid(name, Number(key));
}

function rememberActors(events) {
  for (const e of events || []) if (e.actor && e.actor_telegram_id) rememberTid(e.actor, Number(e.actor_telegram_id));
}

function feedParams(offset) {
  const params = { offset, page_size: FEED_PAGE_SIZE };
  const tid = person && !sharedNames.has(person) && actorTids.get(person);
  if (tid) params.actor = tid;
  return params;
}
function takeWeek(rows) {
  if (!rows?.length) return;
  week = rows.map(p => ({ ...p, name: personName(p.telegram_id, p.name) }));
  week.forEach(p => rememberTid(p.name, Number(p.telegram_id)));
}

const evKey = e => `${e.kind || ""}|${e.created_at || ""}|${e.public_id || ""}|${e.action || ""}|${e.detail || ""}|${e.actor || ""}`;

const ICONS = {
  submit: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  undo: '<path d="M9 14 4 9l5-5M4 9h10a6 6 0 0 1 0 12h-3"/>',
  status: '<path d="M4 12a8 8 0 0 1 13.7-5.7L20 8.5M20 4v4.5h-4.5M20 12a8 8 0 0 1-13.7 5.7L4 15.5M4 20v-4.5h4.5"/>',
  people: '<circle cx="10" cy="8" r="3.5"/><path d="M3.5 20c0-3.6 2.9-6 6.5-6 1.5 0 2.8.4 3.9 1.1M17 14v6M14 17h6"/>',
  note: '<path d="M5 4h10l4 4v12H5zM15 4v4h4M8 12h8M8 16h5"/>',
  file: '<path d="M20 11.5 12.4 19a5 5 0 0 1-7-7L13 4.4a3.3 3.3 0 0 1 4.7 4.7l-7.6 7.6a1.7 1.7 0 0 1-2.4-2.4l7-7"/>',
  remind: '<path d="M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15zM10 20a2 2 0 0 0 4 0"/>',
  overdue: '<path d="M12 4 2.8 19.5h18.4zM12 10v4M12 17h.01"/>',
  pipeline: '<path d="M5 5l7 7-7 7M12 5l7 7-7 7"/>',
  report: '<path d="M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16v4zM13.5 6.5l4 4"/>',
  publish: '<path d="M12 16V4M7 9l5-5 5 5M5 20h14"/>',
  admin: '<path d="M12 3 5 6v5c0 4.5 3 8.3 7 10 4-1.7 7-5.5 7-10V6z"/>',
};

const COLORS = {
  submit: "var(--s-done)", status: "var(--fire)", people: "var(--s-review)", note: "var(--ink-soft)", file: "var(--s-review)",
  remind: "var(--ink-dim)", overdue: "var(--s-stop)", pipeline: "var(--ember)", report: "var(--ink-soft)", publish: "var(--fire)", admin: "var(--ink-dim)",
};
const TONES = { ok: "var(--s-done)", bad: "var(--s-stop)", warn: "var(--amber)" };

const icon = kind => `<svg viewBox="0 0 24 24" aria-hidden="true">${ICONS[kind] || ICONS.report}</svg>`;

function statusFromLabel(label) {
  const clean = String(label || "").replace(/^(?:[\p{Extended_Pictographic}️‍]\s*)+/u, "").trim();
  const hit = state.statusOptions.find(([, l]) => l.toLowerCase() === clean.toLowerCase());
  return { key: hit ? hit[0] : null, label: clean };
}

function statusPill(label) {
  const s = statusFromLabel(label);
  const v = s.key ? STATUS_COLOR_VAR[s.key] : "--ink-dim";
  return `<span class="fd-pill" style="--c: var(${v})"><i></i>${esc(s.label)}</span>`;
}

let usersById = null;
async function ensureUsers() {
  if (usersById) return;
  usersById = new Map();
  try {
    const d = await apiGet("/assignable-users");
    for (const u of d.users || []) usersById.set(Number(u.id), u);
  } catch (_) { }
}
function personChip(detail) {
  const m = String(detail || "").match(/^U-0*(\d+)$/);
  const u = m && usersById ? usersById.get(Number(m[1])) : null;
  const name = u ? u.name : String(detail || "");
  const tid = u ? u.telegram_id : "";
  return `<span class="fd-person"><span class="avatar-bubble fd-mini-av" data-avatar-for="${tid}">${esc(name.charAt(0).toUpperCase() || "?")}</span>${esc(name)}</span>`;
}

function hhmm(d) { return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`; }
function dayKey(d) { return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`; }
function dayLabel(d) {
  const today = new Date();
  const y = new Date(today); y.setDate(today.getDate() - 1);
  const long = d.toLocaleDateString("ru-RU", { weekday: "long", day: "numeric", month: "long" });
  if (dayKey(d) === dayKey(today)) return { main: "Сегодня", sub: long };
  if (dayKey(d) === dayKey(y)) return { main: "Вчера", sub: long };
  return { main: long.charAt(0).toUpperCase() + long.slice(1), sub: d.getFullYear() !== today.getFullYear() ? String(d.getFullYear()) : "" };
}

const dayOf = ms => dayKey(new Date(ms));

function placeHtml(ev, withId = true) {
  const name = plainText(ev.title_name);
  const title = plainText(ev.title);
  const own = name && title.toLowerCase().includes(name.toLowerCase());
  const episode = name && !own ? title : "";
  return `<b class="fd-name">${esc(own ? title : name || title || ev.public_id)}</b>${episode ? `<span class="fd-ep">${esc(episode)}</span>` : ""}${withId ? `<span class="fd-rid">${esc(ev.public_id)}</span>` : ""}`;
}

function posterHtml(ev) {
  const src = ev.poster_url ? mediaUrl("/img_proxy", { url: ev.poster_url }) : "";
  return src ? `<img class="fd-poster" src="${src}" alt="" loading="lazy">` : `<span class="fd-poster is-none"></span>`;
}

function lineHtml(l) {
  let body = "";
  if (l.chain) body = l.chain.map(statusPill).join('<span class="fd-arrow">→</span>');
  else if (l.tally) body = `<span class="fd-detail">${l.tally.people} ${plural(l.tally.people, "человек", "человека", "человек")} · ${l.tally.total} ${plural(l.tally.total, "реплика", "реплики", "реплик")}</span>`;
  else if (l.persons?.length) body = l.persons.map(personChip).join("");
  else if (l.texts?.length) {
    const shown = l.texts.slice(0, l.kind === "note" || l.texts.slice(0, 2).join("").length > 60 ? 1 : 2);
    const rest = l.texts.length - shown.length;
    body = `<span class="fd-detail" title="${esc(l.texts.join("\n"))}">${shown.map(t => esc(t)).join('<i class="fd-sep">,</i> ')}</span>${rest ? `<span class="fd-more">ещё ${rest}</span>` : ""}`;
  }
  return `<div class="fd-ln${l.kind === "note" && l.texts?.length ? " is-note" : ""}" data-k="${l.kind}" style="--c:${TONES[l.tone] || COLORS[l.kind]}"><span class="fd-ln-ic">${icon(l.kind === "submit" && l.tone === "bad" ? "undo" : l.kind)}</span><span class="fd-ln-v">${esc(l.verb)}</span>${body}</div>`;
}

function actorIsDev(ev) {
  return Boolean(ev.actor_is_owner || (ev.actor_telegram_id && (state.isOwner || state.isDeveloper) && String(ev.actor_telegram_id) === String(state.telegramId)));
}

function actorRoleHtml(ev, isDev) {
  if (!ev.actor_telegram_id) return "";
  const roles = Array.isArray(ev.actor_roles) ? ev.actor_roles.filter(Boolean) : [];
  if (isDev) {
    const pill = `<span class="dev-pill note-dev-pill"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 9l-4 3 4 3M16 9l4 3-4 3M13.5 6l-3 12"/></svg>DEV</span>`;
    return roles.length ? `${pill}<span class="fd-tag">${esc(roles.join(" · "))}</span>` : pill;
  }
  return roles.length ? `<span class="fd-tag">${esc(roles.join(" · "))}</span>` : "";
}

function rowTime(story, isNew) {
  const from = hhmm(new Date(story.from));
  const to = hhmm(new Date(story.at));
  return `<time class="fd-time" title="${esc(relTime(story.ev.created_at))}">${isNew ? '<i class="fd-new-dot"></i>' : ""}${from === to ? to : `${from}–${to}`}</time>`;
}

function botRowHtml(story, isNew) {
  const line = story.lines[0];
  const chips = story.reports.map(({ ev, text }) => ev.public_id
    ? `<button type="button" class="fd-rep" data-open="${esc(ev.public_id)}" title="${esc(ev.public_id)}">${placeHtml(ev, false)}${text ? `<em>${esc(text)}</em>` : ""}</button>`
    : text ? `<span class="fd-detail">${esc(text)}</span>` : "").join("");
  return `
    <div class="fd-row is-bot${isNew ? " is-new" : ""}" data-fd-kinds="${[...story.kinds].join(" ")}" data-fd-actor="" style="--c:${TONES[line.tone] || COLORS[line.kind]}">
      <span class="fd-bot-ic">${icon(line.kind)}</span>
      <div class="fd-main"><div class="fd-bot-v">${esc(line.verb)}</div><div class="fd-reps">${chips}</div></div>
      ${rowTime(story, isNew)}
    </div>`;
}

function rowHtml(story, lastSeen) {
  const { ev } = story;
  const isNew = !!lastSeen && ev.created_at > lastSeen;
  if (story.bot) return botRowHtml(story, isNew);
  const isDev = actorIsDev(ev);
  const id = ev.public_id;
  const tone = story.lines.find(l => l.kind === story.main)?.tone;
  return `
    <div class="fd-row${id ? " linkable" : ""}${isNew ? " is-new" : ""}" data-fd-kinds="${[...story.kinds].join(" ")}" data-fd-actor="${esc(ev.actor || "")}" data-fd-tid="${esc(story.actor)}"${id ? ` data-open="${esc(id)}" tabindex="0" role="button"` : ""}>
      <span class="fd-av">
        <span class="avatar-bubble" data-avatar-for="${ev.actor_telegram_id || ""}">${esc((ev.actor || "?").charAt(0).toUpperCase())}</span>
        <span class="fd-badge" style="--c:${TONES[tone] || COLORS[story.main]}">${icon(story.main)}</span>
      </span>
      <div class="fd-main">
        <div class="fd-line">
          <b class="fd-actor${isDev ? " is-dev" : ""}">${esc(ev.actor || "")}</b>
          ${actorRoleHtml(ev, isDev)}
        </div>
        ${id ? `<div class="fd-place">${placeHtml(ev)}</div>` : ""}
        <div class="fd-lines">${story.lines.map(lineHtml).join("")}</div>
      </div>
      ${rowTime(story, isNew)}
      ${id ? posterHtml(ev) : ""}
    </div>`;
}

function listHtml(events, lastSeen) {
  let html = "";
  let current = null;
  for (const story of buildStories(events, dayOf)) {
    if (story.day !== current) {
      if (current) html += "</div>";
      const lbl = dayLabel(new Date(story.at));
      html += `<div class="fd-day" data-day="${story.day}"><div class="fd-day-head"><b>${esc(lbl.main)}</b>${lbl.sub ? `<span>${esc(lbl.sub)}</span>` : ""}</div>`;
      current = story.day;
    }
    html += rowHtml(story, lastSeen);
  }
  return current ? `${html}</div>` : "";
}

const FILTERS = [
  ["all", "Все"],
  ["mine", "Мои"],
  ["submit", "Сдачи"],
  ["status", "Статусы"],
  ["file", "Файлы"],
  ["note", "Заметки"],
  ["team", "Команда"],
  ["due", "Сроки"],
  ["publish", "Заливка"],
  ["admin", "Настройки"],
];
const FILTER_KINDS = {
  submit: ["submit"],
  status: ["status", "report"],
  file: ["file"],
  note: ["note"],
  team: ["people", "pipeline"],
  due: ["remind", "overdue"],
  publish: ["publish"],
  admin: ["admin"],
};
const OWNER_FILTERS = new Set(["publish", "admin"]);
let activeFilter = "all";
let query = "";
let person = "";

function applyFilters(root) {
  const q = query.trim().toLowerCase();
  const kinds = FILTER_KINDS[activeFilter];
  root.querySelectorAll(".fd-row").forEach(row => {
    let ok = true;
    if (activeFilter === "mine") ok = row.dataset.fdTid === String(state.telegramId || "-") || !!row.querySelector(`.fd-person [data-avatar-for="${state.telegramId}"]`);
    else if (kinds) ok = row.dataset.fdKinds.split(" ").some(k => kinds.includes(k));
    if (ok && person) ok = row.dataset.fdActor === person;
    if (ok && q) ok = row.textContent.toLowerCase().includes(q);
    row.hidden = !ok;
    const lines = [...row.querySelectorAll(".fd-ln")];
    const match = kinds ? lines.filter(l => kinds.includes(l.dataset.k)) : [];
    lines.forEach(l => { l.hidden = match.length > 0 && !match.includes(l); });
  });
  root.querySelectorAll(".fd-day").forEach(day => {
    day.hidden = !day.querySelector(".fd-row:not([hidden])");
  });
  const empty = root.querySelector("#fd-empty");
  if (empty) empty.hidden = !!root.querySelector(".fd-row:not([hidden])");
}

const lastToday = [];
function rollToday(root) {
  root.querySelectorAll(".fd-num").forEach((el, i) => {
    const n = Number(el.dataset.n) || 0;
    roll(el, lastToday[i] || 0);
    lastToday[i] = n;
    roll(el, n);
  });
}

const rowKey = el => el.dataset.k;
function stampRows(list) {
  const seen = new Map();
  for (const el of [...list.querySelectorAll(".fd-row")].reverse()) {
    const own = `${el.dataset.fdTid || "bot"}|${el.dataset.open || el.dataset.fdKinds}|${el.closest(".fd-day").dataset.day}`;
    const n = seen.get(own) || 0;
    seen.set(own, n + 1);
    el.dataset.k = `${own}|${n}`;
  }
}

function weekPeople(events) {
  if (week.length) return week;
  const since = Date.now() - 7 * 86400000;
  const byActor = new Map();
  for (const e of events) {
    if (!e.actor_telegram_id || eventMs(e.created_at) < since) continue;
    const cur = byActor.get(e.actor) || { name: e.actor, telegram_id: e.actor_telegram_id, n: 0 };
    cur.n++;
    byActor.set(e.actor, cur);
  }
  return [...byActor.values()].sort((x, y) => y.n - x.n).slice(0, 8);
}

function summaryHtml(events, hasMore) {
  const today = dayKey(new Date());
  const todays = events.filter(e => dayOf(eventMs(e.created_at)) === today);
  const plus = hasMore && todays.length && todays.length === events.length ? "+" : "";
  const n = countKinds(todays);
  const tiles = [
    [n.submit || 0, ["сдача", "сдачи", "сдач"], "submit"],
    [n.file || 0, ["файл", "файла", "файлов"], "file"],
    [n.status || 0, ["смена статуса", "смены статуса", "смен статуса"], "status"],
    [n.note || 0, ["заметка", "заметки", "заметок"], "note"],
  ];
  const active = weekPeople(events);
  const top = Math.max(1, ...active.map(x => x.n));
  return `
    <aside class="fd-side">
      <div class="bcell fd-side-card">
        <div class="fd-side-h">Сегодня</div>
        <div class="fd-today">
          ${tiles.map(([v, w, k]) => `<button type="button" class="${v ? "" : "zero"}${activeFilter === k ? " on" : ""}" data-fd-tile="${k}"><b><span class="fd-num" data-n="${v}">${v}</span>${v ? plus : ""}</b><span>${plural(v, ...w)}</span><i style="--c:${COLORS[k]}">${icon(k)}</i></button>`).join("")}
        </div>
      </div>
      <div class="bcell fd-side-card">
        <div class="fd-side-h">Кто активен <span>за неделю</span></div>
        ${active.length ? `<div class="fd-people">${active.map(p => `
          <button type="button" class="fd-active${person === p.name ? " on" : ""}" data-fd-person="${esc(p.name)}" title="Показать только ${esc(p.name)}">
            <span class="avatar-bubble" data-avatar-for="${p.telegram_id || ""}">${esc(p.name.charAt(0).toUpperCase())}</span>
            <span class="fd-active-n">${esc(p.name)}</span>
            <span class="fd-active-bar"><i style="width:${Math.round((p.n / top) * 100)}%"></i></span>
            <em>${p.n}</em>
          </button>`).join("")}</div>` : `<div class="fd-dim">за неделю тихо</div>`}
      </div>
    </aside>`;
}

function personOptions(events) {
  const names = [...new Set([...actorTids.keys(), ...events.map(e => e.actor)].filter(Boolean))].sort((a, b) => a.localeCompare(b, "ru"));
  return `<option value="">Все люди</option>${names.map(n => `<option value="${esc(n)}"${person === n ? " selected" : ""}>${esc(n)}</option>`).join("")}`;
}

function headerHtml(isOwner) {
  return `
    <div class="page-header">
      <div>
        <span class="kd-label">Команда · что происходит с сериями</span>
        <h1>Лента</h1>
      </div>
      <div class="page-header-actions">
        <select id="fd-person" class="fd-person-sel" aria-label="Человек"></select>
        <label class="fd-search">
          <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>
          <input type="search" id="fd-q" placeholder="Тайтл, человек, файл…" value="${esc(query)}" aria-label="Поиск по ленте">
        </label>
      </div>
    </div>
    <div class="chip-row fd-filters">
      ${FILTERS.filter(([k]) => isOwner || !OWNER_FILTERS.has(k)).map(([k, l]) => `<button type="button" class="qchip${activeFilter === k ? " on" : ""}" data-fd-filter="${k}">${l}</button>`).join("")}
      <button type="button" class="qchip fd-person-chip" id="fd-person-chip" hidden title="Сбросить фильтр по человеку"></button>
    </div>`;
}

function wire(root) {
  root.querySelectorAll(".fd-list [data-open]:not([data-wired])").forEach(el => {
    el.dataset.wired = "1";
    el.addEventListener("click", () => openReportDetail(el.dataset.open));
    if (el.tagName !== "BUTTON") el.addEventListener("keydown", e => { if (e.key === "Enter") openReportDetail(el.dataset.open); });
  });
  loadAvatars(root);
}

export async function loadFeed() {
  const gen = ++feedGen;
  if (autoTimer) { clearInterval(autoTimer); autoTimer = null; }
  const root = $("#feed-body");
  tabSkeleton(root, dialogSkeletonHtml(6));
  let d;
  try {
    const early = person ? null : apiGet("/feed", feedParams(0));
    early?.catch(() => {});
    const [, team] = await Promise.all([ensureUsers(), loadPeopleNames()]);
    rememberTeam(team);
    d = await (early || apiGet("/feed", feedParams(0)));
    humanizeEvents(d?.events);
    rememberActors(d?.events);
    takeWeek(d?.week);
  } catch (e) {
    root.innerHTML = `<div class="bento-empty">Не удалось загрузить ленту: ${esc(e.message)}</div>`;
    return false;
  }
  if (gen !== feedGen) return;
  const events = d.events || [];
  let lastSeen = getFeedLastSeen();
  markFeedSeen(events[0]?.created_at);

  if (!events.length && person) {
    root.innerHTML = headerHtml(d.is_owner) + `<div class="empty-state">У ${esc(person)} пока нет событий<div class="sub" style="margin-top:8px;"><button type="button" class="btn" id="fd-person-reset">Показать всех</button></div></div>`;
    root.querySelector("#fd-person-reset")?.addEventListener("click", () => { person = ""; loadFeed(); });
    return;
  }

  if (!events.length) {
    root.innerHTML = headerHtml(d.is_owner) + `<div class="empty-state">Пока тихо<div class="sub" style="margin-top:4px;">как только кто-то что-то сделает с отчётом, это появится здесь</div></div>`;
    return;
  }

  let all = events.slice();
  if (!person) baseEvents = all.slice();
  const sideEvents = () => (person && baseEvents.length ? baseEvents : all);
  let offset = all.length;
  let hasMore = d.has_more;
  root.innerHTML = headerHtml(d.is_owner) + `
    <div class="fd-wrap">
      <div class="fd-main-col">
        <span class="fd-live-spin" id="fd-live-spin" role="status" aria-label="Обновляю ленту" title="Обновляю ленту…"></span>
        <div class="fd-list" id="fd-list">${listHtml(all, lastSeen)}</div>
        <div class="empty-state" id="fd-empty" hidden>Под фильтр ничего не попало</div>
        ${d.has_more ? `<button class="btn feed-load-more" id="feed-loadmore">Показать ещё</button>` : ""}
      </div>
      <div id="fd-side-slot">${summaryHtml(sideEvents(), hasMore)}</div>
    </div>`;
  const sel = root.querySelector("#fd-person");
  const personChipBtn = root.querySelector("#fd-person-chip");
  enhanceSelects(root, "#fd-person");
  const syncPersonUi = () => {
    sel.value = person;
    root.querySelectorAll("[data-fd-person]").forEach(x => x.classList.toggle("on", x.dataset.fdPerson === person));
    if (personChipBtn) {
      personChipBtn.hidden = !person;
      if (person) personChipBtn.innerHTML = `<span>${esc(person)}</span><i>×</i>`;
    }
  };
  const wirePeople = () => {
    sel.innerHTML = personOptions(sideEvents());
    syncPersonUi();
    rollToday(root);
    glide(root.querySelector(".fd-people"), ".fd-active");
    root.querySelectorAll("[data-fd-person]").forEach(b => b.addEventListener("click", () => {
      setPerson(person === b.dataset.fdPerson ? "" : b.dataset.fdPerson);
    }));
    root.querySelectorAll("[data-fd-tile]").forEach(b => b.addEventListener("click", () => setFilter(activeFilter === b.dataset.fdTile ? "all" : b.dataset.fdTile)));
  };
  const setPerson = next => {
    if (next === person) return;
    person = next;
    syncPersonUi();
    loadFeed();
  };
  const refilter = () => flip(root.querySelector("#fd-list"), ".fd-row", rowKey, () => applyFilters(root));
  const setFilter = next => {
    activeFilter = next;
    slideOn(root.querySelector(".fd-filters"), ".qchip.on", () => root.querySelectorAll("[data-fd-filter]").forEach(x => x.classList.toggle("on", x.dataset.fdFilter === next)));
    root.querySelectorAll("[data-fd-tile]").forEach(x => x.classList.toggle("on", x.dataset.fdTile === next));
    refilter();
  };
  const redraw = () => {
    const list = root.querySelector("#fd-list");
    list.classList.add("is-still");
    flip(list, ".fd-row", rowKey, () => {
      list.innerHTML = listHtml(all, lastSeen);
      stampRows(list);
      applyFilters(root);
    });
    root.querySelector("#fd-side-slot").innerHTML = summaryHtml(sideEvents(), hasMore);
    wirePeople();
    wire(root);
  };
  stampRows(root.querySelector("#fd-list"));
  wirePeople();
  personChipBtn?.addEventListener("click", () => setPerson(""));
  sel.addEventListener("change", () => setPerson(sel.value));
  wire(root);
  applyFilters(root);

  root.querySelectorAll("[data-fd-filter]").forEach(b => b.addEventListener("click", () => setFilter(b.dataset.fdFilter)));
  root.querySelector("#fd-q").addEventListener("input", e => { query = e.target.value; refilter(); });

  let refreshing = false;
  const silentRefresh = async () => {
    if (gen !== feedGen || refreshing || document.hidden || state.activeTab !== "feed") return;
    const list = root.querySelector("#fd-list");
    if (!list || !list.isConnected) return;
    if (document.querySelector(".fsel-pop")) return;
    refreshing = true;
    const spin = root.querySelector("#fd-live-spin");
    const started = Date.now();
    if (spin) spin.classList.add("on");
    try {
      const res = await apiGet("/feed", feedParams(0));
      if (gen !== feedGen || !list.isConnected) return;
      humanizeEvents(res?.events);
      rememberActors(res?.events);
      const fresh = res.events || [];
      if (!fresh.length) return;
      const oldHead = all.slice(0, fresh.length).map(evKey).join("\n");
      const newHead = fresh.map(evKey).join("\n");
      if (oldHead !== newHead) {
        const prevTop = all[0]?.created_at || lastSeen;
        const freshKeys = new Set(fresh.map(evKey));
        const edge = fresh[fresh.length - 1].created_at;
        const extra = all.filter(e => e.created_at <= edge && !freshKeys.has(evKey(e)));
        all = fresh.concat(extra);
        if (!person) baseEvents = all.slice();
        lastSeen = prevTop;
        markFeedSeen(fresh[0]?.created_at);
        offset = all.length;
        takeWeek(res.week);
        redraw();
      }
    } catch (_) {
    } finally {
      const wait = Math.max(0, 420 - (Date.now() - started));
      setTimeout(() => {
        if (spin && spin.isConnected) spin.classList.remove("on");
        refreshing = false;
      }, wait);
    }
  };
  autoTimer = setInterval(silentRefresh, AUTO_REFRESH_MS);

  const more = $("#feed-loadmore");
  if (more) more.addEventListener("click", async () => {
    more.disabled = true;
    more.textContent = "Загрузка…";
    try {
      const res = await apiGet("/feed", feedParams(offset));
      if (gen !== feedGen) return;
      humanizeEvents(res?.events);
      rememberActors(res?.events);
      const fresh = res.events || [];
      offset += fresh.length;
      hasMore = res.has_more;
      const have = new Set(all.map(evKey));
      all = all.concat(fresh.filter(e => !have.has(evKey(e))));
      if (!person) baseEvents = all.slice();
      redraw();
      if (res.has_more) {
        more.disabled = false;
        more.textContent = "Показать ещё";
      } else {
        more.remove();
      }
    } catch (e) {
      toast(`Не удалось загрузить ленту: ${e.message}`, "error");
      more.disabled = false;
    }
  });
}
