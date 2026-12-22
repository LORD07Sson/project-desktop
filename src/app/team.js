
import { flip } from "./motion.js";
import { apiGet, tabSkeleton, mediaUrl } from "./api.js";
import { can } from "./state.js";
import { $, esc, plural, relTime } from "./utils.js";
import { avatarHtml, loadAvatars, openUserProfile } from "./profile.js";
import { openRolesSheet } from "./roles.js";
import { switchTab } from "./tabs.js";
import { openDmWith } from "./messages.js";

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
  ["busy", "С серией"],
  ["free", "Свободны"],
  ["paused", "На паузе"],
];

let teamData = null;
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

function matches(u) {
  if (query && !`${u.name} ${u.username || ""} ${roleOf(u)}`.toLowerCase().includes(query)) return false;
  if (filter === "online") return u.online;
  if (filter === "busy") return u.assigned > 0;
  if (filter === "free") return !u.assigned && !u.paused_until;
  if (filter === "paused") return !!u.paused_until;
  return true;
}

function personHtml(u, maxLoad) {
  const roles = displayRolesOf(u);
  const load = maxLoad ? Math.round((u.assigned / maxLoad) * 100) : 0;
  const work = u.paused_until
    ? `<span class="tm-state paused">в отпуске до ${esc(fmtDay(u.paused_until))}</span>`
    : u.assigned
      ? `<span class="tm-state busy" title="${esc(u.current ? `${u.current}${u.assigned > 1 ? ` (всего ${u.assigned})` : ""}` : `Серий на руках: ${u.assigned}`)}">${u.current ? `<span>${esc(u.current)}</span>` : `на руках ${u.assigned}`}</span>`
      : `<span class="tm-state free">свободен</span>`;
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
        <div class="tm-seen">${u.online ? "сейчас в сети" : u.seen_at ? `в сети ${esc(relTime(new Date(u.seen_at * 1000).toISOString()))}` : "ещё не заходили"}</div>
      </div>
      ${work}
      <div class="tm-load" title="Серий на руках: ${u.assigned}"><i style="width:${load}%"></i></div>
      <div class="tm-foot">
        <span><b>${u.assigned}</b> сейчас</span>
        <span><b>${u.completed_total || 0}</b> закрыто</span>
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
  return [u.online ? 0 : 1, u.assigned ? 0 : 1, roleOf(u) ? 0 : 1, roleOf(u), u.name];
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
  const maxLoad = Math.max(1, ...(teamData.users || []).map(u => u.assigned || 0));
  const host = root.querySelector("#tm-groups");
  const noRole = roleFilter === "—" && can("roles.manage") ? `<div class="tm-hint">Роль видна на карточке и в пайплайне. <button class="pf-link" data-tm-roles>Назначить роли →</button></div>` : "";
  host.innerHTML = users.length
    ? `${noRole}<div class="tm-grid">${users.map(u => personHtml(u, maxLoad)).join("")}</div>`
    : `<div class="bento-empty">Никого не нашлось. Попробуйте другой фильтр.</div>`;
  loadAvatars(host);
  host.querySelectorAll("[data-open-user]").forEach(card => {
    card.addEventListener("click", () => openUserProfile(parseInt(card.dataset.openUser, 10)));
  });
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

function refilter(root) {
  flip(root.querySelector("#tm-groups"), ".tm-card", el => el.dataset.openUser, () => renderPeople(root));
}

function teamHtml(d) {
  const users = d.users || [];
  const online = users.filter(u => u.online).length;
  const busy = users.filter(u => u.assigned > 0).length;
  const paused = users.filter(u => u.paused_until).length;
  const free = users.filter(u => !u.assigned && !u.paused_until).length;
  const counts = { online, busy, free, paused };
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
      ${stat(users.length, "в команде")}
      ${stat(online, "в сети", "on")}
      ${stat(busy, "с серией на руках", "busy")}
      ${stat(free, "свободны", "free")}
      ${paused ? stat(paused, "на паузе", "paused") : ""}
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
    teamData = await apiGet("/team");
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
    refilter(root);
  }));
  root.querySelectorAll("[data-tm-role]").forEach(b => b.addEventListener("click", () => {
    roleFilter = roleFilter === b.dataset.tmRole ? "" : b.dataset.tmRole;
    root.querySelectorAll("[data-tm-role]").forEach(x => x.classList.toggle("active", x.dataset.tmRole === roleFilter));
    refilter(root);
  }));
  root.querySelector("#tm-search").addEventListener("input", e => {
    query = e.target.value.trim().toLowerCase();
    refilter(root);
  });
}
