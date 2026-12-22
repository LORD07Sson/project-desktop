
import { apiGet, tabSkeleton, mediaUrl } from "./api.js";
import { can } from "./state.js";
import { $, esc, plural, relTime } from "./utils.js";
import { avatarHtml, loadAvatars, openUserProfile } from "./profile.js";
import { openRolesSheet } from "./roles.js";
import { switchTab } from "./tabs.js";
import { openDmWith } from "./messages.js";
import { openReportDetail } from "./report-detail.js";
import { seriesParts } from "./reports.js";

const displayRolesOf = u => {
  const roles = Array.isArray(u.roles) ? u.roles : (u.role ? [u.role] : []);
  const clean = roles.filter(role => role && role.toLowerCase() !== "user");
  return clean.length ? clean : (u.is_owner ? ["DEV"] : []);
};
const rolesOf = u => {
  const roles = displayRolesOf(u);
  return u.is_owner && !roles.includes("DEV") ? [...roles, "DEV"] : roles;
};
const roleOf = u => rolesOf(u).join(", ");

const FILTERS = [
  ["all", "Все"],
  ["online", "В сети"],
  ["busy", "Ждём"],
  ["late", "Просрочили"],
  ["free", "Свободны"],
  ["paused", "На паузе"],
];

let teamData = null;
let tasks = new Map();
let filter = "all";
let query = "";
let roleFilter = "";

function roleChipsHtml(users) {
  const counts = new Map();
  for (const u of users) {
    const roles = rolesOf(u);
    if (!roles.length) counts.set("—", (counts.get("—") || 0) + 1);
    else for (const role of roles) counts.set(role, (counts.get(role) || 0) + 1);
  }
  const keys = [...counts.keys()].sort((a, b) => (a === "—") - (b === "—") || a.localeCompare(b, "ru"));
  return keys.map(k => `<button class="tm-rchip${k === roleFilter ? " active" : ""}${k === "—" ? " none" : ""}" data-tm-role="${esc(k)}">${k === "—" ? "без роли" : esc(k)} <span>${counts.get(k)}</span></button>`).join("");
}

function fmtDay(iso) {
  const [, m, d] = String(iso).slice(0, 10).split("-");
  return d && m ? `${d}.${m}` : iso;
}

const owes = u => u.waiting ?? u.assigned ?? 0;
const isFree = u => !owes(u) && !u.paused_until;
const dayShift = n => { const d = new Date(); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
const daysTo = iso => Math.round((new Date(`${String(iso).slice(0, 10)}T00:00`) - new Date(`${dayShift(0)}T00:00`)) / 864e5);

async function loadTasks() {
  const d = can("reports.calendar") ? await apiGet("/calendar/deadlines", { from: dayShift(-46), to: dayShift(16) }).catch(() => null) : null;
  tasks = new Map();
  for (const r of [...(d?.reports || []), ...(d?.undated || [])]) {
    if (r.status === "completed" || r.status === "cancelled") continue;
    for (const id of new Set((r.waiting_for || []).map(w => w.telegram_id).filter(Boolean))) {
      if (!tasks.has(id)) tasks.set(id, []);
      tasks.get(id).push(r);
    }
  }
}

function nextTask(u) {
  const list = tasks.get(u.telegram_id) || [], dated = list.filter(r => r.deadline).sort((a, b) => a.deadline.localeCompare(b.deadline));
  return dated.find(r => daysTo(r.deadline) >= 0) || dated.at(-1) || list[0] || null;
}

function dueText(r) {
  if (!r.deadline) return ["", "без срока"];
  const n = daysTo(r.deadline);
  if (n < 0) return ["late", `опоздание ${-n} ${plural(-n, "день", "дня", "дней")}`];
  return n === 0 ? ["soon", "сдать сегодня"] : n === 1 ? ["soon", "сдать завтра"] : ["", `через ${n} ${plural(n, "день", "дня", "дней")}`];
}

function taskHtml(u) {
  if (u.paused_until) return `<div class="tm-task off"><b>В отпуске</b><span>до ${esc(fmtDay(u.paused_until))}</span></div>`;
  if (!owes(u)) return `<div class="tm-task off"><b>Сейчас ничего не ждём</b><span>${u.assigned ? `впереди ${u.assigned} ${plural(u.assigned, "серия", "серии", "серий")}` : "ничего не назначено"}</span></div>`;
  const r = nextTask(u);
  if (!r) return `<div class="tm-task off"><b>${esc(u.current || "Есть работа")}</b><span>${owes(u)} ${plural(owes(u), "серия", "серии", "серий")} на руках</span></div>`;
  const ep = /(\d+)$/.exec(seriesParts(r).ep)?.[1], [cls, due] = dueText(r), poster = r.poster_url ? mediaUrl("/img_proxy", { url: r.poster_url }) : "";
  return `<button type="button" class="tm-task" data-tm-report="${esc(r.public_id)}" title="${esc(r.title_name || r.title)}">${poster ? `<img src="${poster}" alt="" loading="lazy">` : "<i></i>"}<span><b>${esc(r.title_name || r.title)}</b><span>${ep ? `${Number(ep)} серия, ` : ""}<em class="${cls}">${due}</em></span></span></button>`;
}

function loadBarHtml(u, maxLoad) {
  const late = Math.min(owes(u), u.waiting_overdue || 0), soon = (tasks.get(u.telegram_id) || []).filter(r => r.deadline && daysTo(r.deadline) >= 0 && daysTo(r.deadline) <= 3).length, rest = Math.max(0, owes(u) - late - soon);
  const part = (n, cls) => (n ? `<i class="${cls}" style="flex-basis:${(n / maxLoad * 100).toFixed(1)}%"></i>` : "");
  return `<div class="tm-load" title="${esc(`Просрочено: ${late}, сдать за три дня: ${soon}, остальное: ${rest}`)}">${part(late, "late")}${part(soon, "soon")}${part(rest, "")}</div>`;
}

function matches(u) {
  if (query && !`${u.name} ${u.username || ""} ${roleOf(u)}`.toLowerCase().includes(query)) return false;
  if (filter === "online") return u.online;
  if (filter === "busy") return owes(u) > 0;
  if (filter === "late") return u.waiting_overdue > 0;
  if (filter === "free") return isFree(u);
  if (filter === "paused") return !!u.paused_until;
  return true;
}

function personHtml(u, maxLoad) {
  const roles = displayRolesOf(u);
  const banSrc = u.has_banner ? mediaUrl(`/banner/${encodeURIComponent(u.telegram_id)}`) : "";
  const banPos = Math.min(100, Math.max(0, Number(u.banner_pos_y ?? 50) || 0));
  const ban = banSrc ? `<div class="tm-ban" style="background-image:url('${esc(banSrc)}');background-position:50% ${banPos}%"></div>` : "";
  return `
    <div class="tm-card${u.online ? " on" : ""}${u.paused_until ? " paused" : ""}${ban ? " has-ban" : ""}" data-open-user="${u.telegram_id}">
      ${ban}
      <span class="tm-av">${avatarHtml(u.telegram_id, u.name, "xl")}${u.online ? `<i class="tm-dot" title="В сети"></i>` : ""}</span>
      <div class="tm-who">
        <div class="tm-name">${u.is_owner ? `<span class="tm-name-dev">${esc(u.name)}</span><span class="dev-pill">DEV</span>` : esc(u.name)}</div>
        <div class="tm-role${roles.length ? "" : " none"}">${roles.length ? roles.map(esc).join(" · ") : "без роли"}</div>
        <div class="tm-seen">${u.online ? "в сети" : u.seen_at ? `в сети ${esc(relTime(new Date(u.seen_at * 1000).toISOString()))}` : "ещё не было в сети"}</div>
      </div>
      ${taskHtml(u)}
      ${loadBarHtml(u, maxLoad)}
      <div class="tm-foot">
        <span title="Серии, которые сейчас ждут именно этого человека"><b>${owes(u)}</b>ждём</span>
        <span${u.waiting_overdue ? ` class="late"` : ""}><b>${u.waiting_overdue || 0}</b>просрочено</span>
        <span><b>${u.completed_total || 0}</b>закрыто</span>
      </div>
      <div class="tm-actions">
        <button class="tm-act" data-tm-msg="${u.telegram_id}" title="Написать в «Сообщения»">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5h16v11H8l-4 4V5Z"/></svg></button>
        <button class="tm-act" data-tm-open="${u.telegram_id}" title="Профиль">
          <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="8" r="4"/><path d="M4 21c0-4 3.6-6.5 8-6.5s8 2.5 8 6.5"/></svg></button>
      </div>
    </div>`;
}

function rank(u) {
  return [u.online ? 0 : 1, -(u.waiting_overdue || 0), -owes(u), roleOf(u) ? 0 : 1, u.name];
}
function byRank(a, b) {
  const ra = rank(a), rb = rank(b);
  for (let i = 0; i < ra.length; i++) {
    if (ra[i] < rb[i]) return -1;
    if (ra[i] > rb[i]) return 1;
  }
  return 0;
}

function renderPeople(root) {
  const users = (teamData.users || []).filter(u => matches(u) && (!roleFilter || (roleFilter === "—" ? !rolesOf(u).length : rolesOf(u).includes(roleFilter)))).sort(byRank);
  const maxLoad = Math.max(1, ...(teamData.users || []).map(owes));
  const host = root.querySelector("#tm-groups");
  const noRole = roleFilter === "—" && can("roles.manage") ? `<div class="tm-hint">Роль видна на карточке и в пайплайне. <button class="pf-link" data-tm-roles>Назначить роли →</button></div>` : "";
  host.innerHTML = users.length
    ? `${noRole}<div class="tm-grid">${users.map(u => personHtml(u, maxLoad)).join("")}</div>`
    : `<div class="bento-empty">Никого не нашлось. Попробуйте другой фильтр.</div>`;
  loadAvatars(host);
  host.querySelectorAll("[data-open-user]").forEach(card => {
    card.addEventListener("click", () => openUserProfile(parseInt(card.dataset.openUser, 10)));
  });
  host.querySelectorAll("[data-tm-report]").forEach(b => b.addEventListener("click", e => {
    e.stopPropagation();
    openReportDetail(b.dataset.tmReport);
  }));
  host.querySelectorAll("[data-tm-open]").forEach(b => b.addEventListener("click", e => {
    e.stopPropagation();
    openUserProfile(parseInt(b.dataset.tmOpen, 10));
  }));
  host.querySelectorAll("[data-tm-msg]").forEach(b => b.addEventListener("click", e => {
    e.stopPropagation();
    openDmWith(parseInt(b.dataset.tmMsg, 10));
    switchTab("messages");
  }));
  host.querySelector("[data-tm-roles]")?.addEventListener("click", openRolesSheet);
}

function teamHtml(d) {
  const users = d.users || [];
  const online = users.filter(u => u.online).length;
  const busy = users.filter(u => owes(u) > 0).length;
  const late = users.filter(u => u.waiting_overdue > 0).length;
  const lateAll = new Set([...tasks.values()].flat().filter(r => r.deadline && daysTo(r.deadline) < 0).map(r => r.public_id)).size;
  const soonAll = new Set([...tasks.values()].flat().filter(r => r.deadline && [0, 1].includes(daysTo(r.deadline))).map(r => r.public_id)).size;
  const paused = users.filter(u => u.paused_until).length;
  const free = users.filter(isFree).length;
  const counts = { online, busy, late, free, paused };
  const stat = (n, l, cls) => `<div class="tm-stat ${cls || ""}"><b>${n}</b><span>${l}</span></div>`;
  return `
    <div class="page-header">
      <div>
        <span class="kd-label">Команда · ${users.length} ${plural(users.length, "человек", "человека", "человек")}</span>
        <h1>Команда</h1>
      </div>
      <div class="page-header-actions">
        <button class="btn" id="team-roles-btn"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="9" cy="8" r="3"/><path d="M3 20c0-3.3 2.7-5.5 6-5.5s6 2.2 6 5.5M16 11l2 2 4-4"/></svg>Роли</button>
      </div>
    </div>
    <div class="tm-stats">
      ${stat(online, `из ${users.length} в сети`, "on")}
      ${tasks.size ? stat(soonAll, `${plural(soonAll, "серия", "серии", "серий")} сдать до завтра`, soonAll ? "soon" : "") : ""}
      ${tasks.size ? stat(lateAll, `${plural(lateAll, "серия просрочена", "серии просрочены", "серий просрочено")}`, lateAll ? "late" : "") : ""}
      ${stat(free, plural(free, "свободен", "свободны", "свободны"), "free")}
    </div>
    <div class="tm-bar">
      <div class="tm-chips">${FILTERS.map(([k, l]) => `<button class="qf-chip${k === filter ? " active" : ""}" data-tm-filter="${k}">${l}<span class="n">${counts[k] ?? users.length}</span></button>`).join("")}</div>
      <label class="tm-search"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="6.5"/><path d="m20 20-4.2-4.2"/></svg><input id="tm-search" type="search" placeholder="Имя или роль…" aria-label="Поиск по команде" value="${esc(query)}"></label>
    </div>
    <div class="tm-roles">${roleChipsHtml(users)}</div>
    <div id="tm-groups"></div>
  `;
}

export async function loadTeam() {
  const root = $("#team-body");
  tabSkeleton(root, `<div class="skeleton-wrap"><div class="skeleton-row"></div><div class="skeleton-row"></div><div class="skeleton-row"></div></div>`);
  try {
    [teamData] = await Promise.all([apiGet("/team"), loadTasks()]);
  } catch (e) {
    root.innerHTML = `<div class="bento-empty">Не удалось загрузить команду: ${esc(e.message)}</div>`;
    return false;
  }
  if (roleFilter) {
    const users = teamData.users || [];
    const hasRole = roleFilter === "—"
      ? users.some(u => !rolesOf(u).length)
      : users.some(u => rolesOf(u).includes(roleFilter));
    if (!hasRole) roleFilter = "";
  }
  root.innerHTML = teamHtml(teamData);
  renderPeople(root);
  const rolesBtn = root.querySelector("#team-roles-btn");
  if (can("roles.manage")) rolesBtn.addEventListener("click", openRolesSheet); else rolesBtn.remove();
  root.querySelectorAll("[data-tm-filter]").forEach(b => b.addEventListener("click", () => {
    filter = b.dataset.tmFilter;
    root.querySelectorAll("[data-tm-filter]").forEach(x => x.classList.toggle("active", x === b));
    renderPeople(root);
  }));
  root.querySelectorAll("[data-tm-role]").forEach(b => b.addEventListener("click", () => {
    roleFilter = roleFilter === b.dataset.tmRole ? "" : b.dataset.tmRole;
    root.querySelectorAll("[data-tm-role]").forEach(x => x.classList.toggle("active", x.dataset.tmRole === roleFilter));
    renderPeople(root);
  }));
  root.querySelector("#tm-search").addEventListener("input", e => {
    query = e.target.value.trim().toLowerCase();
    renderPeople(root);
  });
}
