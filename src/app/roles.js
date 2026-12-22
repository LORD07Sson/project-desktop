
import { flip } from "./motion.js";
import { apiGet, apiPost, openSheet, toast, dialogSkeletonHtml } from "./api.js";
import { esc, plural } from "./utils.js";
import { loadAvatars } from "./profile.js";

const RL_IC = {
  users: `<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="9" cy="8" r="3.5"/><path d="M3 19a6 6 0 0 1 12 0"/><path d="m16 11 2 2 4-4"/></svg>`,
  close: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>`,
  plus: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>`,
  search: `<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>`,
};

let filterRole = null;
let query = "";

function rolesOf(person) {
  return Array.isArray(person.roles) ? person.roles : (person.role ? [person.role] : []);
}

function peopleHtml(data, targetTelegramId = null) {
  const search = query.trim().toLowerCase();
  const people = data.people
    .filter(person => targetTelegramId === null || String(person.telegram_id) === String(targetTelegramId))
    .filter(person => filterRole === null || (filterRole === "" ? rolesOf(person).length === 0 : rolesOf(person).includes(filterRole)))
    .filter(person => !search || `${person.name} ${person.username || ""} ${rolesOf(person).join(" ")}`.toLowerCase().includes(search))
    .sort((a, b) => (rolesOf(a).length ? 0 : 1) - (rolesOf(b).length ? 0 : 1) || a.name.localeCompare(b.name, "ru"));
  if (!people.length) return `<div class="ta-empty"><b>Никого не найдено</b><p>Попробуйте изменить фильтр по роли или поисковый запрос.</p></div>`;
  return people.map(person => {
    const active = new Set(rolesOf(person));
    return `
      <div class="rl-person${active.size ? "" : " is-empty"}">
        <span class="avatar-bubble rl-av" data-avatar-for="${person.telegram_id}">${esc(person.name.charAt(0).toUpperCase())}</span>
        <span class="rl-person-name"><b>${esc(person.name)}</b>${person.username ? `<span>@${esc(person.username)}</span>` : ""}</span>
        <div class="rl-role-checks" aria-label="Специализации ${esc(person.name)}">
          ${data.roles.map(role => `<label class="rl-role-check${active.has(role.name) ? " on" : ""}"><input type="checkbox" data-rl-person="${person.telegram_id}" data-rl-role="${esc(role.name)}"${active.has(role.name) ? " checked" : ""}><span>${esc(role.name)}</span></label>`).join("") || `<span class="rl-empty">Сначала создайте роль</span>`}
        </div>
      </div>`;
  }).join("");
}

function rolesHtml(data) {
  const noRole = data.people.filter(person => rolesOf(person).length === 0).length;
  const chip = (value, label, count, warn = false) => `
    <button type="button" class="rl-role${filterRole === value ? " on" : ""}${warn && count ? " is-warn" : ""}" data-rl-filter="${value === null ? "*" : esc(value)}">
      <span>${esc(label)}</span><b>${count}</b>
    </button>`;
  return chip(null, "Все люди", data.people.length)
    + data.roles.map(role => chip(role.name, role.name, role.people)).join("")
    + chip("", "Без роли", noRole, true);
}

export async function openRolesSheet(targetTelegramId = null) {
  query = "";
  filterRole = null;
  const overlay = openSheet(`<div class="ta-loading"><h2>${targetTelegramId === null ? "Роли" : "Специализации участника"}</h2>${dialogSkeletonHtml(5)}</div>`, "wide");
  overlay.classList.add("ta-overlay");
  const sheet = overlay.querySelector(".sheet");
  sheet.classList.add("ta-sheet", "rl-sheet");
  let data;

  function render() {
    const targeted = targetTelegramId !== null;
    const noRole = data.people.filter(person => rolesOf(person).length === 0).length;
    const sub = targeted
      ? "Можно назначить несколько специализаций одному участнику"
      : `${data.people.length} ${plural(data.people.length, "участник", "участника", "участников")} · ${data.roles.length} ${plural(data.roles.length, "роль", "роли", "ролей")}${noRole ? ` · ${noRole} без роли` : ""}`;
    sheet.innerHTML = `
      <div class="ta-head">
        <div class="ta-head-main">
          <span class="ta-head-ic">${RL_IC.users}</span>
          <div class="ta-head-txt">
            <h2>${targeted ? "Специализации участника" : "Роли команды"}</h2>
            <p>${esc(sub)}</p>
          </div>
        </div>
        <button type="button" class="ta-close" data-close aria-label="Закрыть">${RL_IC.close}</button>
      </div>
      <div class="ta-body rl-body">
        <div class="rl-layout${targeted ? " targeted" : ""}">
          ${targeted ? "" : `<aside class="rl-roles">
            <div class="rl-roles-list">${rolesHtml(data)}</div>
            <form class="rl-create" id="rl-create">
              <input id="rl-new" class="ta-input" type="text" maxlength="40" placeholder="Новая роль…" aria-label="Название новой роли" autocomplete="off">
              <button class="btn primary ta-btn-ic" type="submit" aria-label="Создать роль">${RL_IC.plus}</button>
            </form>
          </aside>`}
          <div class="rl-people">
            ${targeted ? "" : `<div class="ta-search-wrap rl-search">
              ${RL_IC.search}
              <input type="search" id="rl-q" class="ta-search" placeholder="Найти человека или роль…" value="${esc(query)}" aria-label="Найти человека" autocomplete="off" spellcheck="false">
            </div>`}
            <div class="rl-people-list" id="rl-people">${peopleHtml(data, targetTelegramId)}</div>
          </div>
        </div>
      </div>
      <div class="ta-foot">
        <span class="ta-foot-hint">Можно назначить несколько ролей одному человеку, например «Даббер» и «Роспись»</span>
        <button type="button" class="btn" data-close>Закрыть</button>
      </div>`;
    sheet.querySelectorAll("[data-close]").forEach(b => b.addEventListener("click", () => overlay.remove()));
    loadAvatars(sheet);
    wirePeople();
    sheet.querySelectorAll("[data-rl-filter]").forEach(button => button.addEventListener("click", () => {
      const value = button.dataset.rlFilter;
      filterRole = value === "*" ? null : value;
      render();
    }));
    sheet.querySelector("#rl-q")?.addEventListener("input", event => {
      query = event.target.value;
      flip(sheet.querySelector("#rl-people"), ".rl-person", el => el.querySelector("[data-rl-person]")?.dataset.rlPerson, () => { sheet.querySelector("#rl-people").innerHTML = peopleHtml(data, targetTelegramId); });
      loadAvatars(sheet);
      wirePeople();
    });
    sheet.querySelector("#rl-create")?.addEventListener("submit", async event => {
      event.preventDefault();
      const name = sheet.querySelector("#rl-new").value.trim();
      if (!name) return;
      try {
        data = await apiPost("/roles", { name });
        toast(`Роль «${name}» создана.`);
        render();
      } catch (err) { toast(err.message, "error"); }
    });
  }

  let assignSeq = 0;
  function wirePeople() {
    sheet.querySelectorAll("[data-rl-person]").forEach(input => input.addEventListener("change", async () => {
      input.disabled = true;
      const seq = ++assignSeq;
      const personId = input.dataset.rlPerson;
      const roleName = input.dataset.rlRole;
      try {
        const res = await apiPost("/roles/assign", {
          telegram_id: Number(personId),
          role: roleName,
          enabled: input.checked,
        });
        const person = res.people.find(entry => String(entry.telegram_id) === personId);
        toast(`${person ? person.name : "Участник"}: ${roleName} ${input.checked ? "добавлена" : "снята"}`);
        if (seq === assignSeq) {
          data = res;
          const scroll = sheet.querySelector("#rl-people")?.scrollTop || 0;
          render();
          const list = sheet.querySelector("#rl-people");
          if (list) list.scrollTop = scroll;
        }
      } catch (err) {
        toast(err.message, "error");
        input.disabled = false;
        input.checked = !input.checked;
      }
    }));
  }

  try {
    data = await apiGet("/roles");
    render();
  } catch (err) {
    sheet.innerHTML = `
      <div class="ta-head"><div class="ta-head-main"><span class="ta-head-ic">${RL_IC.users}</span><div class="ta-head-txt"><h2>Роли команды</h2></div></div><button type="button" class="ta-close" data-close aria-label="Закрыть">${RL_IC.close}</button></div>
      <div class="ta-body"><div class="ta-empty is-err">Не удалось загрузить: ${esc(err.message)}</div></div>
      <div class="ta-foot"><span></span><button type="button" class="btn" data-close>Закрыть</button></div>`;
    sheet.querySelectorAll("[data-close]").forEach(b => b.addEventListener("click", () => overlay.remove()));
  }
}
