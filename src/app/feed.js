
import { state } from "./state.js";
import { loadPeopleNames, humanizeEvents } from "./people-names.js";
import { apiGet, toast, dialogSkeletonHtml, mediaUrl, tabSkeleton } from "./api.js";
import { $, esc, relTime, STATUS_COLOR_VAR, plural } from "./utils.js";
import { openReportDetail } from "./report-detail.js";
import { markFeedSeen, getFeedLastSeen } from "./feed-badge.js";
import { loadAvatars } from "./profile.js";

const FEED_PAGE_SIZE = 60;
const AUTO_REFRESH_MS = 25_000;
const CHAIN_WINDOW_MS = 30 * 60 * 1000;
const GROUP_WINDOW_MS = 60 * 60 * 1000;
const GROUP_TYPES = new Set(["note", "file", "edit", "deadline", "pipeline"]);
let autoTimer = null;
let feedGen = 0;
let baseEvents = [];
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
const evKey = e => `${e.kind || ""}|${e.created_at || ""}|${e.public_id || ""}|${e.action || ""}|${e.detail || ""}|${e.actor || ""}`;

const ICONS = {
  status: '<path d="M4 12a8 8 0 0 1 13.7-5.7L20 8.5M20 4v4.5h-4.5M20 12a8 8 0 0 1-13.7 5.7L4 15.5M4 20v-4.5h4.5"/>',
  assign: '<circle cx="10" cy="8" r="3.5"/><path d="M3.5 20c0-3.6 2.9-6 6.5-6 1.5 0 2.8.4 3.9 1.1M17 14v6M14 17h6"/>',
  unassign: '<circle cx="10" cy="8" r="3.5"/><path d="M3.5 20c0-3.6 2.9-6 6.5-6 1.5 0 2.8.4 3.9 1.1M14 17h6"/>',
  create: '<path d="M12 5v14M5 12h14"/>',
  note: '<path d="M5 4h10l4 4v12H5zM15 4v4h4M8 12h8M8 16h5"/>',
  file: '<path d="M20 11.5 12.4 19a5 5 0 0 1-7-7L13 4.4a3.3 3.3 0 0 1 4.7 4.7l-7.6 7.6a1.7 1.7 0 0 1-2.4-2.4l7-7"/>',
  deadline: '<circle cx="12" cy="13" r="7.5"/><path d="M12 9.5V13l2.5 1.5M9.5 2.5h5"/>',
  overdue: '<path d="M12 4 2.8 19.5h18.4zM12 10v4M12 17h.01"/>',
  pipeline: '<path d="M5 5l7 7-7 7M12 5l7 7-7 7"/>',
  edit: '<path d="M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16v4zM13.5 6.5l4 4"/>',
  admin: '<path d="M12 3 5 6v5c0 4.5 3 8.3 7 10 4-1.7 7-5.5 7-10V6z"/>',
  dot: '<circle cx="12" cy="12" r="3"/>',
};

const EMOJI_RE = /[\p{Extended_Pictographic}\uFE0F\u200D]+/gu;

function stripIcons(s) {
  return String(s || "").replace(EMOJI_RE, "").replace(/\s{2,}/g, " ").trim();
}

function collapsePipelineText(s) {
  const clean = stripIcons(s);
  const parts = clean.split(/\s*→\s*/).map(x => x.trim()).filter(Boolean);
  if (parts.length < 3) return clean;
  const out = [];
  for (const p of parts) {
    const last = out[out.length - 1];
    if (last && last.k === p) last.n += 1;
    else out.push({ k: p, n: 1 });
  }
  return out.map(x => (x.n > 1 ? `${x.k} ×${x.n}` : x.k)).join(" → ");
}

function parseAction(ev) {
  const raw = stripIcons(ev.action);
  const m = raw.match(/^(.*?)\s+\((десктоп|мини-апп|бот|desktop|mini-app|miniapp|bot|телеграм|telegram)\)\s*$/i);
  const text = m ? m[1] : raw;
  const source = m ? m[2] : "";
  if (ev.kind === "admin") return { type: "admin", label: text.charAt(0).toLowerCase() + text.slice(1), source, color: "var(--s-stop)", kindTag: "" };
  const t = text.toLowerCase();
  const pick = (type, label, color, kindTag = "") => ({ type, label, source, color, kindTag });
  const rawMatch = text.match(/^(добавлена|удалена)\s+равка\s*:\s*(.+)$/i);
  if (rawMatch) return pick("file", `${rawMatch[1].toLowerCase()} равка`, "var(--s-review)", stripIcons(rawMatch[2]));
  if (t.includes("статус")) return pick("status", "смена статуса", "var(--fire)");
  if (t.includes("снят")) return pick("unassign", "снят исполнитель", "var(--ink-dim)");
  if (t.includes("назначен")) return pick("assign", "назначен исполнитель", "var(--s-review)");
  if (t.includes("создан")) return pick("create", "новый отчёт", "var(--s-done)");
  if (t.includes("просрочк")) return pick("overdue", "просрочка", "var(--s-stop)");
  if (t.includes("заметк")) return pick("note", "заметка", "var(--gold)");
  if (t.includes("файл") || t.includes("равк")) return pick("file", "файл", "var(--s-review)");
  if (t.includes("пайплайн")) return pick("pipeline", "пайплайн", "var(--ember)");
  if (t.includes("напоминан")) return pick("deadline", "напоминание о сроке", "var(--s-fix)");
  if (t.includes("дедлайн") || t.includes("срок")) return pick("deadline", "изменён срок", "var(--s-fix)");
  if (t.includes("изменён") || t.includes("изменен")) return pick("edit", "правка отчёта", "var(--ink-soft)");
  return pick("dot", text.charAt(0).toLowerCase() + text.slice(1), "var(--ink-dim)");
}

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

function parseTs(iso) {
  if (!iso) return new Date(NaN);
  return new Date(iso.replace(" ", "T") + (/[zZ]|[+-]\d\d:?\d\d$/.test(iso) ? "" : "Z"));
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

function collapse(events) {
  const out = [];
  for (const ev of events) {
    const a = parseAction(ev);
    const prev = out[out.length - 1];
    if (prev && a.type === "status" && prev.a.type === "status" && prev.ev.public_id === ev.public_id
      && prev.ev.actor === ev.actor && Math.abs(parseTs(prev.ev.created_at) - parseTs(ev.created_at)) <= CHAIN_WINDOW_MS) {
      prev.chain.unshift(ev.detail);
      continue;
    }
    if (prev && GROUP_TYPES.has(a.type) && (prev.group || GROUP_TYPES.has(prev.a.type)) && prev.ev.public_id === ev.public_id
      && prev.ev.actor === ev.actor && Math.abs(parseTs(prev.ev.created_at) - parseTs(ev.created_at)) <= GROUP_WINDOW_MS) {
      if (!prev.group) prev.group = [{ ev: prev.ev, a: prev.a }];
      // Одно и то же действие, записанное дважды подряд (повторная загрузка того же файла), показываем один раз.
      if (prev.group.some(g => g.a.label === a.label && (g.ev.detail || "") === (ev.detail || ""))) continue;
      prev.group.push({ ev, a });
      continue;
    }
    out.push({ ev, a, chain: a.type === "status" ? [ev.detail] : null });
  }
  return out;
}

function formatDetail(ev, a) {
  if (!ev.detail) return "";
  return a.type === "pipeline" ? collapsePipelineText(ev.detail) : stripIcons(ev.detail);
}

function resultHtml(item) {
  const { ev, a, chain } = item;
  if (chain) return chain.map(statusPill).join('<span class="fd-arrow">→</span>');
  if (a.type === "assign" || a.type === "unassign") return ev.detail ? personChip(ev.detail) : "";
  const text = formatDetail(ev, a);
  const tag = a.kindTag ? `<span class="fd-kind-pill">${esc(a.kindTag)}</span>` : "";
  if (tag || text) return `${tag}${text ? `<span class="fd-detail">${esc(text)}</span>` : ""}`;
  return "";
}

function posterHtml(ev) {
  const src = ev.poster_url ? mediaUrl("/img_proxy", { url: ev.poster_url }) : "";
  return src ? `<img class="fd-poster" src="${src}" alt="" loading="lazy">` : "";
}

function groupHtml(item, parentTime) {
  return `<div class="fd-group">${item.group.map(({ ev, a }) => {
    const subTime = hhmm(parseTs(ev.created_at));
    const text = formatDetail(ev, a);
    const tag = a.kindTag ? `<span class="fd-kind-pill">${esc(a.kindTag)}</span>` : "";
    return `
    <div class="fd-group-row"><span class="fd-group-dot" style="--c:${a.color}"></span><span class="fd-g-verb">${esc(a.label)}</span>${tag}${text ? `<span class="fd-detail">${esc(text)}</span>` : ""}${subTime !== parentTime ? `<time>${subTime}</time>` : ""}</div>`;
  }).join("")}</div>`;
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
  return `<span class="fd-tag">${esc(roles.length ? roles.join(" · ") : "без роли")}</span>`;
}

function rowHtml(item, lastSeen) {
  const { ev, a } = item;
  const d = parseTs(ev.created_at);
  const isNew = lastSeen && ev.created_at > lastSeen;
  const isDev = actorIsDev(ev);
  const openId = ev.public_id || (/^R-\d+$/.test(String(ev.detail || "").trim()) ? String(ev.detail).trim() : "");
  const linkable = !!openId;
  const result = resultHtml(item);
  return `
    <div class="fd-row${linkable ? " linkable" : ""}${a.type === "admin" ? " admin" : ""}${isNew ? " is-new" : ""}" data-fd-type="${a.type}" data-fd-actor="${esc(ev.actor || "")}"${linkable ? ` data-open="${esc(openId)}" tabindex="0" role="button"` : ""}>
      <span class="fd-av">
        <span class="avatar-bubble${ev.actor ? "" : " fd-sys"}" data-avatar-for="${ev.actor_telegram_id || ""}">${ev.actor ? esc(ev.actor.charAt(0).toUpperCase()) : `<svg class="fd-sys-ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15zM10 20a2 2 0 0 0 4 0"/></svg>`}</span>
        <span class="fd-badge" style="--c:${a.color}"><svg viewBox="0 0 24 24" aria-hidden="true">${ICONS[a.type] || ICONS.dot}</svg></span>
      </span>
      <div class="fd-main">
        <div class="fd-line">
          <b class="fd-actor${isDev ? " is-dev" : ""}">${esc(ev.actor || "система")}</b>
          ${actorRoleHtml(ev, isDev)}
          <span class="fd-verb">${item.group ? `${item.group.length} ${plural(item.group.length, "изменение", "изменения", "изменений")} в` : esc(a.label)}</span>
          ${posterHtml(ev)}
          ${ev.public_id ? `<span class="fd-rid">${esc(ev.public_id)}</span>` : ""}
          ${ev.title ? `<span class="fd-title">${esc(ev.title)}</span>` : ""}
          ${a.source ? `<span class="fd-tag">${esc(a.source)}</span>` : ""}
        </div>
        ${item.group ? groupHtml(item, hhmm(d)) : (result ? `<div class="fd-result">${result}</div>` : "")}
      </div>
      <time class="fd-time" title="${esc(relTime(ev.created_at))}">${isNew ? '<i class="fd-new-dot"></i>' : ""}${hhmm(d)}</time>
    </div>`;
}

function groupsHtml(items, lastSeen, lastDayKey) {
  let html = "";
  let current = lastDayKey;
  for (const it of items) {
    const d = parseTs(it.ev.created_at);
    const k = dayKey(d);
    if (k !== current) {
      if (current !== lastDayKey || html) html += `</div>`;
      const lbl = dayLabel(d);
      html += `<div class="fd-day" data-day="${k}"><div class="fd-day-head"><b>${esc(lbl.main)}</b>${lbl.sub ? `<span>${esc(lbl.sub)}</span>` : ""}</div>`;
      current = k;
    }
    html += rowHtml(it, lastSeen);
  }
  if (html) html += `</div>`;
  return { html, lastDayKey: current };
}

const FILTERS = [
  ["all", "Все"],
  ["status", "Статусы"],
  ["assign", "Назначения"],
  ["content", "Файлы и заметки"],
  ["mine", "Мои"],
  ["admin", "Администрирование"],
];
const FILTER_TYPES = {
  status: ["status"],
  assign: ["assign", "unassign"],
  content: ["note", "file", "create", "edit", "pipeline", "deadline"],
  admin: ["admin"],
};
let activeFilter = "all";
let query = "";
let person = "";

function applyFilters(root) {
  const q = query.trim().toLowerCase();
  const me = (state.name || "").toLowerCase();
  root.querySelectorAll(".fd-row").forEach(row => {
    let ok = activeFilter === "all"
      || (activeFilter === "mine" ? row.dataset.fdActor.toLowerCase() === me || row.querySelector(`[data-avatar-for="${state.telegramId}"]`) : (FILTER_TYPES[activeFilter] || []).includes(row.dataset.fdType));
    if (ok && person) ok = row.dataset.fdActor === person;
    if (ok && q) ok = row.textContent.toLowerCase().includes(q);
    row.hidden = !ok;
  });
  root.querySelectorAll(".fd-day").forEach(day => {
    day.hidden = !day.querySelector(".fd-row:not([hidden])");
  });
  const empty = root.querySelector("#fd-empty");
  if (empty) empty.hidden = !!root.querySelector(".fd-row:not([hidden])");
}

function summaryHtml(events) {
  const today = dayKey(new Date());
  const todays = events.filter(e => dayKey(parseTs(e.created_at)) === today);
  const count = types => todays.filter(e => types.includes(parseAction(e).type)).length;
  const weekAgo = Date.now() - 7 * 86400000;
  const byActor = new Map();
  for (const e of events) {
    if (!e.actor || parseTs(e.created_at) < weekAgo) continue;
    const cur = byActor.get(e.actor) || { e, n: 0 };
    cur.n++;
    byActor.set(e.actor, cur);
  }
  const active = [...byActor.values()].sort((x, y) => y.n - x.n).slice(0, 6);
  const top = Math.max(1, ...active.map(x => x.n));
  const stN = count(["status"]);
  const asN = count(["assign", "unassign"]);
  const fnN = count(["file", "note"]);
  return `
    <aside class="fd-side">
      <div class="bcell fd-side-card">
        <div class="fd-side-h">Сегодня</div>
        <div class="fd-today">
          <div class="${todays.length ? "" : "zero"}"><b>${todays.length}</b><span>${plural(todays.length, "событие", "события", "событий")}</span></div>
          <div class="${stN ? "" : "zero"}"><b>${stN}</b><span>смен статуса</span></div>
          <div class="${asN ? "" : "zero"}"><b>${asN}</b><span>назначений</span></div>
          <div class="${fnN ? "" : "zero"}"><b>${fnN}</b><span>файлов и заметок</span></div>
        </div>
      </div>
      <div class="bcell fd-side-card">
        <div class="fd-side-h">Кто активен <span>за неделю</span></div>
        ${active.length ? active.map(({ e, n }) => `
          <button type="button" class="fd-active${person === e.actor ? " on" : ""}" data-fd-person="${esc(e.actor)}" title="Показать только ${esc(e.actor)}">
            <span class="avatar-bubble" data-avatar-for="${e.actor_telegram_id || ""}">${esc(e.actor.charAt(0).toUpperCase())}</span>
            <span class="fd-active-n">${esc(e.actor)}</span>
            <span class="fd-active-bar"><i style="width:${Math.round((n / top) * 100)}%"></i></span>
            <em>${n}</em>
          </button>`).join("") : `<div class="fd-dim">за неделю тихо</div>`}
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
        <span class="kd-label">Команда · журнал изменений</span>
        <h1>Лента</h1>
      </div>
      <div class="page-header-actions">
        <select id="fd-person" class="fd-person-sel" aria-label="Человек"></select>
        <label class="fd-search">
          <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>
          <input type="search" id="fd-q" placeholder="Отчёт, человек, статус…" value="${esc(query)}" aria-label="Поиск по ленте">
        </label>
      </div>
    </div>
    <div class="chip-row fd-filters">
      ${FILTERS.filter(([k]) => k !== "admin" || isOwner).map(([k, l]) => `<button type="button" class="qchip${activeFilter === k ? " on" : ""}" data-fd-filter="${k}">${l}</button>`).join("")}
      <button type="button" class="qchip fd-person-chip" id="fd-person-chip" hidden title="Сбросить фильтр по человеку"></button>
    </div>`;
}

function wire(root) {
  root.querySelectorAll(".fd-row[data-open]:not([data-wired])").forEach(el => {
    el.dataset.wired = "1";
    el.addEventListener("click", () => openReportDetail(el.dataset.open));
    el.addEventListener("keydown", e => { if (e.key === "Enter") openReportDetail(el.dataset.open); });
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
  const first = groupsHtml(collapse(all), lastSeen, null);
  let lastDay = first.lastDayKey;
  root.innerHTML = headerHtml(d.is_owner) + `
    <div class="fd-wrap">
      <div class="fd-main-col">
        <span class="fd-live-spin" id="fd-live-spin" role="status" aria-label="Обновляю ленту" title="Обновляю ленту…"></span>
        <div class="fd-list" id="fd-list" data-count="${events.length}">${first.html}</div>
        <div class="empty-state" id="fd-empty" hidden>Под фильтр ничего не попало</div>
        ${d.has_more ? `<button class="btn feed-load-more" id="feed-loadmore">Показать ещё (${d.total - events.length})</button>` : ""}
      </div>
      <div id="fd-side-slot">${summaryHtml(sideEvents())}</div>
    </div>`;
  const sel = root.querySelector("#fd-person");
  const personChipBtn = root.querySelector("#fd-person-chip");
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
    root.querySelectorAll("[data-fd-person]").forEach(b => b.addEventListener("click", () => {
      setPerson(person === b.dataset.fdPerson ? "" : b.dataset.fdPerson);
    }));
  };
  const setPerson = next => {
    if (next === person) return;
    person = next;
    syncPersonUi();
    loadFeed();
  };
  wirePeople();
  personChipBtn?.addEventListener("click", () => setPerson(""));
  sel.addEventListener("change", () => setPerson(sel.value));
  wire(root);
  applyFilters(root);

  root.querySelectorAll("[data-fd-filter]").forEach(b => b.addEventListener("click", () => {
    activeFilter = b.dataset.fdFilter;
    root.querySelectorAll("[data-fd-filter]").forEach(x => x.classList.toggle("on", x === b));
    applyFilters(root);
  }));
  root.querySelector("#fd-q").addEventListener("input", e => { query = e.target.value; applyFilters(root); });

  let refreshing = false;
  const silentRefresh = async () => {
    if (gen !== feedGen || refreshing || document.hidden || state.activeTab !== "feed") return;
    const list = root.querySelector("#fd-list");
    if (!list || !list.isConnected) return;
    if (document.activeElement === sel) return;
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
        const extra = all.slice(FEED_PAGE_SIZE).filter(e => !freshKeys.has(evKey(e)));
        all = fresh.concat(extra);
        if (!person) baseEvents = all.slice();
        lastSeen = prevTop;
        markFeedSeen(fresh[0]?.created_at);
        const rebuilt = groupsHtml(collapse(all), lastSeen, null);
        lastDay = rebuilt.lastDayKey;
        list.innerHTML = rebuilt.html;
        list.dataset.count = String(all.length);
        const side = root.querySelector("#fd-side-slot");
        if (side) side.innerHTML = summaryHtml(sideEvents());
        const moreBtn = root.querySelector("#feed-loadmore");
        if (moreBtn) {
          const left = Math.max(0, (res.total || all.length) - all.length);
          if (left > 0) moreBtn.textContent = `Показать ещё (${left})`;
          else moreBtn.remove();
        }
        wirePeople();
        wire(root);
        applyFilters(root);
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
    const list = $("#fd-list");
    const offset = parseInt(list.dataset.count, 10) || 0;
    more.disabled = true;
    more.textContent = "Загрузка…";
    try {
      const res = await apiGet("/feed", feedParams(offset));
      if (gen !== feedGen) return;
      humanizeEvents(res?.events);
      rememberActors(res?.events);
      const fresh = res.events || [];
      all = all.concat(fresh);
      if (!person) baseEvents = all.slice();
      const next = groupsHtml(collapse(fresh), lastSeen, lastDay);
      const lastGroup = list.querySelector(".fd-day:last-child");
      const cut = next.html.indexOf('<div class="fd-day"');
      const tail = cut < 0 ? next.html.replace(/<\/div>$/, "") : next.html.slice(0, cut).replace(/<\/div>$/, "");
      if (lastGroup && tail) lastGroup.insertAdjacentHTML("beforeend", tail);
      if (cut >= 0) list.insertAdjacentHTML("beforeend", next.html.slice(cut));
      lastDay = next.lastDayKey;
      list.dataset.count = offset + fresh.length;
      root.querySelector("#fd-side-slot").innerHTML = summaryHtml(sideEvents());
      wirePeople();
      wire(root);
      applyFilters(root);
      if (res.has_more) {
        more.disabled = false;
        more.textContent = `Показать ещё (${res.total - offset - fresh.length})`;
      } else {
        more.remove();
      }
    } catch (e) {
      toast(`Не удалось загрузить ленту: ${e.message}`, "error");
      more.disabled = false;
    }
  });
}
