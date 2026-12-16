
import { apiGet, apiPost, toast, askConfirm } from "./api.js";
import { esc } from "./utils.js";

const ALWAYS = "always";
const ANY_REPORT = ["reports.feed", "reports.board", "reports.overview", "reports.list", "reports.calendar", "reports.analytics", "reports.manage"];
const PREVIEW = [
  ["Вкладки", [
    ["Очередь", ALWAYS], ["Чат", ALWAYS], ["Команда", ALWAYS], ["Профиль", ALWAYS],
    ["Лента", "reports.feed"], ["Доска", "reports.board"], ["Обзор", "reports.overview"], ["Список", "reports.list"],
    ["Календарь", "reports.calendar"], ["Аналитика", "reports.analytics"], ["Тайтлы", "titles.view"], ["Релизы (Nyaa)", "nyaa.view"],
    ["Заливка (365 / Kodik)", ["a365.view", "a365.upload", "kodik.view", "kodik.upload"]],
    ["Загрузчик", "parser.use"], ["LuaProject", "luaproject.use"], ["Сервисы", "services.view"],
  ]],
  ["Отчёты", [
    ["Открывать любые отчёты", ANY_REPORT], ["Свои задачи и файлы к ним", ALWAYS],
    ["Создавать отчёты", "reports.create"], ["Менять статус, сроки, исполнителей", "reports.manage"],
    ["Загружать и удалять файлы", "reports.files"], ["Собирать финал", "reports.assemble"], ["Удалять отчёты", "reports.delete"],
  ]],
  ["Релизы", [["Искать раздачи и отправлять файлы", "nyaa.view"]]],
  ["Тайтлы", [
    ["Видеть тайтлы", "titles.view"], ["Создавать тайтлы", "titles.create"], ["Править тайтлы", "titles.edit"],
    ["Менять состав", "titles.crew"], ["Брать в работу", "titles.work"], ["Удалять тайтлы и сезоны", "titles.delete"],
  ]],
  ["Публикации", [["Пост в канал и упоминания", "posts.manage"], ["Объявление для команды", "notice.manage"]]],
  ["Площадки (365 и Kodik)", [
    ["Anime 365: смотреть", "a365.view"], ["Anime 365: заливать", "a365.upload"],
    ["Kodik: смотреть", "kodik.view"], ["Kodik: заливать", "kodik.upload"],
    ["Подавать заявку на заливку", "publish.request"], ["Проверять заявки на заливку", "publish.review"],
  ]],
  ["Команда", [
    ["Профили людей", "people.view"], ["Роли людей", "roles.manage"], ["Заявки на доступ", "access.requests"],
    ["Тикеты", "tickets.manage"], ["Дни рождения", "birthdays.manage"],
  ]],
  ["Сообщения", [
    ["Личные переписки и общий чат", ALWAYS], ["Создавать каналы", "chat.channels"],
    ["Закреплять в общих беседах", "chat.pin"], ["Удалять чужие сообщения", "chat.moderate"],
  ]],
  ["Настройки", [
    ["Личное и приложение", ALWAYS],
    ["Раздел «Команда»", ["access.requests", "publish.review", "notice.manage", "tickets.manage", "roles.manage", "birthdays.manage", "posts.manage", "lockdown"]],
    ["Сборка финала", "reports.assemble"],
  ]],
  ["Безопасность", [["Аварийный режим", "lockdown"]]],
  ["Инструменты", [["Загрузчик видео", "parser.use"], ["LuaProject", "luaproject.use"], ["Статус сервисов", "services.view"]]],
];

export function previewGroups(permissions) {
  const groups = PREVIEW.map(([title, rows]) => [title, rows.slice()]);
  const covered = new Set(groups.flatMap(([, rows]) => rows.flatMap(([, need]) => [].concat(need))));
  for (const p of permissions || []) {
    if (covered.has(p.key)) continue;
    let g = groups.find(([title]) => title === p.group);
    if (!g) groups.push(g = [p.group, []]);
    g[1].push([p.label, p.key]);
    covered.add(p.key);
  }
  return groups;
}
const allows = (need, have) => need === ALWAYS || (Array.isArray(need) ? need.some(k => have.has(k)) : have.has(need));

const DEP_RULES = [
  ["titles.view", ["titles.create", "titles.edit", "titles.crew", "titles.work", "titles.delete"], "Видеть тайтлы", "тайтлов"],
  ["a365.view", ["a365.upload"], "Anime 365: смотреть", "Anime 365"],
  ["kodik.view", ["kodik.upload"], "Kodik: смотреть", "Kodik"],
];
function withDependencies(next, changedKey, turnedOn) {
  for (const [base, children, baseLabel, scope] of DEP_RULES) {
    if (turnedOn && children.includes(changedKey) && !next.has(base)) {
      next.add(base);
      return `Вместе с ним включено «${baseLabel}», без него остальные права ${scope} не работают.`;
    }
    if (!turnedOn && changedKey === base) {
      let dropped = false;
      for (const k of children) if (next.delete(k)) dropped = true;
      if (dropped) return `Сняты и зависимые права ${scope}: без «${baseLabel}» они не работают.`;
    }
  }
  return null;
}

export async function mountPermissions(root) {
  if (!root) return;
  let data = null;
  let current = null;
  let query = "";
  let filterMode = "all";
  let previewOpen = false;
  let creating = false;
  let before = null;
  let beforeRole = null;
  let savedAt = 0;
  let saveChain = Promise.resolve();

  const granted = key => new Set(data.grants[key] || []);

  function save(role, perms, okText) {
    const nextList = [...perms];
    const prevList = data.grants[role] ? [...data.grants[role]] : [];
    before = new Set(prevList);
    beforeRole = role;
    data.grants[role] = nextList;
    paint();
    saveChain = saveChain.then(async () => {
      try {
        data = await apiPost("/permissions", { role, permissions: nextList });
        savedAt = Date.now();
        if (okText) toast(okText, "success");
      } catch (e) {
        data.grants[role] = prevList;
        toast(e.message, "error");
      }
      paint();
      before = null;
      beforeRole = null;
    });
    return saveChain;
  }

  function previewHtml(have) {
    const pvGroups = previewGroups(data.permissions);
    let shown = 0, total = 0;
    const body = pvGroups.map(([title, rows]) => `
      <div class="pm-pv-group"><small>${esc(title)}</small><div class="pm-pv-chips">
        ${rows.map(([label, need]) => {
          total++;
          const on = allows(need, have);
          if (on) shown++;
          const was = before && beforeRole === current ? allows(need, before) : on;
          return `<span class="pm-pv${on ? " on" : ""}${was !== on ? " chg" : ""}" title="${on ? "видно" : "скрыто"}"><i class="pm-dot"></i>${esc(label)}</span>`;
        }).join("")}
      </div></div>`).join("");
    return `<details class="pm-preview"${previewOpen ? " open" : ""} aria-label="Что увидит человек с этой ролью">
      <summary><b>Что увидит человек с этой ролью</b><span>видно ${shown} из ${total}</span><em class="pm-chev" aria-hidden="true">›</em></summary>
      <div class="pm-pv-body">${body}</div>
    </details>`;
  }

  function paint() {
    const scroller = root.closest(".sheet") || root.parentElement;
    const prevScroll = scroller ? scroller.scrollTop : 0;
    const roles = data.roles;
    if (!roles.some(r => r.key === current)) current = roles[0] ? roles[0].key : null;
    const role = roles.find(r => r.key === current);
    const total = data.permissions.length;
    const have = role ? granted(role.key) : new Set();
    const q = query.trim().toLowerCase();

    const groups = [];
    for (const p of data.permissions) {
      if (filterMode === "on" && !have.has(p.key)) continue;
      if (filterMode === "off" && have.has(p.key)) continue;
      if (q && !(`${p.label} ${p.desc} ${p.group}`).toLowerCase().includes(q)) continue;
      let g = groups.find(x => x.name === p.group);
      if (!g) groups.push(g = { name: p.group, items: [] });
      g.items.push(p);
    }

    root.innerHTML = `
    <div class="pm">
      <p class="pm-lead">Человек получает права всех своих ролей вместе; владелец может всё, изменения применяются у команды в течение минуты.</p>
      <div class="pm-layout">
        <nav class="pm-roles" aria-label="Роли">
          ${roles.map(r => {
            const n = granted(r.key).size;
            return `<button class="pm-role${r.key === current ? " on" : ""}" data-pm-role="${esc(r.key)}">
              <span class="pm-role-row"><span class="pm-role-name">${esc(r.name)}</span><span class="pm-role-count">${n}/${total}</span></span>
              <i style="--w:${total ? Math.round(n / total * 100) : 0}%"></i>
            </button>`;
          }).join("")}
          ${creating ? `
          <form class="pm-new" id="pm-new-form">
            <input class="field-input" id="pm-new-name" maxlength="40" placeholder="Название роли" autocomplete="off">
            <select class="field-input" id="pm-new-copy" title="Взять за основу права другой роли">
              <option value="">Без прав (настрою сам)</option>
              ${roles.map(r => `<option value="${esc(r.key)}">Права как у «${esc(r.name)}»</option>`).join("")}
            </select>
            <div class="pm-new-actions"><button type="submit" class="btn primary">Создать</button><button type="button" class="btn" id="pm-new-cancel">Отмена</button></div>
            <small>Не используйте «,» и «:». Роль выдаётся в Команда → Роли.</small>
          </form>` : `<button type="button" class="pm-role pm-add" id="pm-new-open">+ Новая роль</button>`}
        </nav>
        <div class="pm-main">
          ${role ? `
          <div class="pm-head">
            <div class="pm-head-top">
              <div>
                <h3>${esc(role.name)}</h3>
                <span>${have.size} из ${total} прав включено${role.kind === "role" ? ` · людей: ${role.members || 0}` : ""}${Date.now() - savedAt < 4000 ? ` · <em class="pm-saved">сохранено ✓</em>` : ""}</span>
              </div>
              <div class="pm-head-acts">
                <button class="btn sm" id="pm-all">Включить всё</button>
                <button class="btn sm" id="pm-none">Снять всё</button>
                ${role.kind === "role" ? `<button class="btn danger sm" id="pm-delete" title="${role.members ? `Роль назначена людям: ${role.members}` : "Удалить роль"}">Удалить</button>` : ""}
              </div>
            </div>
            <div class="pm-tools">
              <input class="field-input" id="pm-search" placeholder="Найти право…" value="${esc(query)}">
              <div class="pm-seg" role="group" aria-label="Фильтр прав">
                ${[["all", "Все"], ["on", "Вкл"], ["off", "Выкл"]].map(([k, l]) => `<button type="button" class="${filterMode === k ? "on" : ""}" data-pm-filter="${k}">${l}</button>`).join("")}
              </div>
              <select class="field-input" id="pm-copy" title="Скопировать набор прав с другой роли">
                <option value="">Скопировать с роли…</option>
                ${roles.filter(r => r.key !== role.key).map(r => `<option value="${esc(r.key)}">${esc(r.name)}</option>`).join("")}
              </select>
            </div>
          </div>
          ${previewHtml(have)}
          ${groups.length ? groups.map(g => {
            const on = g.items.filter(p => have.has(p.key)).length;
            return `
            <section class="pm-group">
              <header>
                <b>${esc(g.name)}</b>
                <span>${on} из ${g.items.length}</span>
                <button class="pm-link" data-pm-group="${esc(g.name)}" data-pm-set="${on === g.items.length ? "off" : "on"}">${on === g.items.length ? "Снять группу" : "Включить группу"}</button>
              </header>
              ${g.items.map(p => `
              <label class="pm-item">
                <span class="pm-item-text"><b>${esc(p.label)}</b><small>${esc(p.desc)}</small></span>
                <span class="ar-switch"><input type="checkbox" data-pm-perm="${esc(p.key)}" ${have.has(p.key) ? "checked" : ""}><i></i></span>
              </label>`).join("")}
            </section>`;
          }).join("") : `<div class="ar-empty">Ничего не найдено.</div>`}
          ` : `<div class="ar-empty">Ролей нет.</div>`}
          <section class="pm-owner">
            <b>Только владелец</b>
            <span>Эти права не выдаются ролям:</span>
            <div>${data.owner_only.map(o => `<em>${esc(o.label)}</em>`).join("")}</div>
          </section>
        </div>
      </div>
    </div>`;

    if (scroller) scroller.scrollTop = prevScroll;
    root.querySelector(".pm-preview")?.addEventListener("toggle", e => { previewOpen = e.currentTarget.open; });
    root.querySelectorAll("[data-pm-filter]").forEach(b => b.addEventListener("click", () => { filterMode = b.dataset.pmFilter; paint(); }));
    root.querySelectorAll("[data-pm-role]").forEach(b => b.addEventListener("click", () => { current = b.dataset.pmRole; paint(); }));
    const search = root.querySelector("#pm-search");
    search?.addEventListener("input", e => {
      query = e.target.value;
      const pos = e.target.selectionStart;
      paint();
      const again = root.querySelector("#pm-search");
      again.focus();
      again.setSelectionRange(pos, pos);
    });
    root.querySelectorAll("input[data-pm-perm]").forEach(box => box.addEventListener("change", () => {
      const next = granted(role.key);
      if (box.checked) next.add(box.dataset.pmPerm); else next.delete(box.dataset.pmPerm);
      const depMsg = withDependencies(next, box.dataset.pmPerm, box.checked);
      save(role.key, next, depMsg);
    }));
    root.querySelectorAll("[data-pm-group]").forEach(b => b.addEventListener("click", () => {
      const next = granted(role.key);
      for (const p of data.permissions.filter(x => x.group === b.dataset.pmGroup)) {
        if (b.dataset.pmSet === "on") next.add(p.key); else next.delete(p.key);
      }
      save(role.key, next);
    }));
    root.querySelector("#pm-new-open")?.addEventListener("click", () => { creating = true; paint(); root.querySelector("#pm-new-name")?.focus(); });
    root.querySelector("#pm-new-cancel")?.addEventListener("click", () => { creating = false; paint(); });
    root.querySelector("#pm-new-form")?.addEventListener("submit", async e => {
      e.preventDefault();
      const name = root.querySelector("#pm-new-name").value.trim();
      if (!name) { toast("Введите название роли.", "error"); return; }
      try {
        data = await apiPost("/permissions/role", { name, copy_from: root.querySelector("#pm-new-copy").value || "" });
        creating = false;
        const made = data.roles.find(r => r.name === name);
        if (made) current = made.key;
        toast(`Роль «${name}» создана. Отметьте её права.`, "success");
      } catch (err) { toast(err.message, "error"); }
      paint();
    });
    root.querySelector("#pm-delete")?.addEventListener("click", async () => {
      if (role.members) { toast(`Роль «${role.name}» назначена людям (${role.members}). Сначала снимите её в Команда → Роли.`, "error"); return; }
      if (!await askConfirm(`Удалить роль «${role.name}»? Её права тоже пропадут.`)) return;
      try {
        data = await apiPost("/permissions/role/delete", { name: role.name });
        toast(`Роль «${role.name}» удалена.`, "success");
      } catch (err) { toast(err.message, "error"); }
      paint();
    });
    root.querySelector("#pm-all")?.addEventListener("click", async () => await askConfirm(`Включить роли «${role.name}» все права сразу?`) && save(role.key, data.permissions.map(p => p.key), "Все права включены."));
    root.querySelector("#pm-none")?.addEventListener("click", async () => await askConfirm(`Снять у роли «${role.name}» все права?`) && save(role.key, [], "Права сняты."));
    root.querySelector("#pm-copy")?.addEventListener("change", e => {
      const from = roles.find(r => r.key === e.target.value);
      if (from) save(role.key, granted(from.key), `Права скопированы с роли «${from.name}».`);
    });
  }

  root.innerHTML = `<div class="no-assignee">Загружаю…</div>`;
  try {
    data = await apiGet("/permissions");
    paint();
  } catch (e) {
    root.innerHTML = `<div class="no-assignee">Не удалось загрузить: ${esc(e.message)}</div>`;
  }
}
