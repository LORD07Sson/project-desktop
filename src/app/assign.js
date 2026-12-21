import { state } from "./state.js";
import { apiGet, apiPost, openSheet, toast } from "./api.js";
import { esc, plural } from "./utils.js";
import { fmtDay } from "./people.js";
import { personName } from "./people-names.js";
import { loadAvatars } from "./profile.js";
import { loadReports } from "./reports.js";

const TICK = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';

async function loadPeople() {
  const team = (await apiGet("/team").catch(() => null))?.users;
  const known = new Map((team || []).map(u => [String(u.telegram_id), u]));
  const base = state.users.length ? state.users : team || [];
  return base.map(u => ({ ...u, ...known.get(String(u.telegram_id)), id: String(u.telegram_id), name: personName(u.telegram_id, u.name) }));
}

async function loadCurrent(publicIds) {
  if (publicIds.length === 1) {
    const d = await apiGet(`/report/${publicIds[0]}`);
    const steps = new Map();
    for (const s of d.pipeline || []) {
      if (!s.telegram_id) continue;
      const id = String(s.telegram_id);
      steps.set(id, [...new Set([...(steps.get(id) || []), s.role])]);
    }
    return { subject: [d.title_name, d.title].filter(Boolean).join(" · "), steps, count: new Map((d.assignees || []).map(a => [String(a.telegram_id), 1])), extra: d.assignees || [] };
  }
  const rows = state.reports.filter(r => publicIds.includes(r.public_id));
  const count = new Map();
  for (const r of rows) for (const a of r.assignees || []) count.set(String(a.telegram_id), (count.get(String(a.telegram_id)) || 0) + 1);
  return { subject: "", steps: new Map(), count, extra: [] };
}

export async function assignDialog(publicIds, onDone) {
  const many = publicIds.length > 1;
  const total = publicIds.length;
  const overlay = openSheet(`
    <h2>Исполнители <span class="as-id">${many ? `${total} ${plural(total, "отчёт", "отчёта", "отчётов")}` : esc(publicIds[0])}</span></h2>
    <div class="as-sub" id="as-sub"></div>
    <input type="search" class="field-input assign-q" id="as-q" placeholder="Имя или роль…" aria-label="Найти человека">
    <div class="as-roles" id="as-roles"></div>
    <div class="as-list" id="as-list" aria-busy="true"><div class="as-empty">Загружаю людей…</div></div>
    <div class="as-foot">
      <span class="as-note" id="as-note"></span>
      <button type="button" class="btn ghost" data-close>Отмена</button>
      <button type="button" class="btn primary" id="as-apply" disabled>Сохранить</button>
    </div>`);
  overlay.querySelector(".sheet").classList.add("assign-sheet");
  const at = id => overlay.querySelector(`#${id}`);
  const list = at("as-list");
  const apply = at("as-apply");
  const search = at("as-q");
  overlay.querySelector("[data-close]").addEventListener("click", () => overlay.remove());
  search.focus();

  let people, current;
  try {
    [people, current] = await Promise.all([loadPeople(), loadCurrent(publicIds)]);
  } catch (e) {
    list.innerHTML = `<div class="as-empty">Не удалось загрузить: ${esc(e.message)}</div>`;
    return;
  }
  if (!overlay.isConnected) return;
  for (const a of current.extra) {
    const id = String(a.telegram_id);
    if (!people.some(p => p.id === id)) people.push({ id, name: personName(id, a.first_name || a.username || `ID ${id}`), roles: [] });
  }
  const inAll = p => (current.count.get(p.id) || 0) >= total;
  const before = new Set(people.filter(inAll).map(p => p.id));
  const picked = new Set(before);
  const locked = p => many && before.has(p.id);
  let role = "";
  let busy = false;

  at("as-sub").textContent = many ? "Человек добавится во все выбранные отчёты" : current.subject;
  const roles = [...new Set(people.flatMap(p => p.roles || []))].sort((a, b) => a.localeCompare(b, "ru"));
  if (roles.length > 1) {
    at("as-roles").innerHTML = ["", ...roles].map(r => `<button type="button" class="qchip${r ? "" : " on"}" data-role="${esc(r)}">${esc(r || "Все")}</button>`).join("");
  }

  const metaHtml = p => {
    const steps = current.steps.get(p.id);
    const has = current.count.get(p.id) || 0;
    const bits = [];
    if (steps) bits.push(`<span class="as-step">в очереди: ${esc(steps.join(", "))}</span>`);
    else if (p.roles?.length) bits.push(`<span>${esc(p.roles.join(", "))}</span>`);
    if (many && has) bits.push(`<span>${has >= total ? "уже во всех" : `уже в ${has} из ${total}`}</span>`);
    if (p.paused_until) bits.push(`<span class="as-pause">на паузе до ${esc(fmtDay(p.paused_until))}</span>`);
    return bits.join("");
  };
  const loadText = p => (Number.isFinite(p.assigned) ? (p.assigned ? `${p.assigned} в работе` : "свободно") : "");
  const rowHtml = p => `
    <button type="button" class="as-row" role="checkbox" aria-checked="${picked.has(p.id)}" data-id="${esc(p.id)}"${locked(p) ? " disabled" : ""}>
      <span class="as-av"><span class="avatar-bubble" data-avatar-for="${esc(p.id)}">${esc(p.name.charAt(0).toUpperCase())}</span>${p.online ? '<i title="В сети"></i>' : ""}</span>
      <span class="as-who"><b>${esc(p.name)}</b><span class="as-meta">${metaHtml(p)}</span></span>
      <span class="as-state"></span>
      <span class="as-load">${loadText(p)}</span>
      <span class="as-box">${TICK}</span>
    </button>`;
  const inSeries = people.filter(p => before.has(p.id));
  const rest = people.filter(p => !before.has(p.id));
  const groupHtml = (label, items) => (items.length ? `<div class="as-group"><div class="as-h">${label} <span>${items.length}</span></div>${items.map(rowHtml).join("")}</div>` : "");
  list.innerHTML = (groupHtml(many ? "Уже во всех" : "Сейчас в серии", inSeries) + groupHtml(inSeries.length ? "Можно добавить" : "Люди", rest) || `<div class="as-empty">Нет доступных исполнителей</div>`)
    + `<div class="as-empty" id="as-none" hidden>Никого не нашлось</div>`;
  list.removeAttribute("aria-busy");
  loadAvatars(list);

  const changes = () => ({ add: [...picked].filter(id => !before.has(id)), drop: [...before].filter(id => !picked.has(id)) });
  const sync = () => {
    const { add, drop } = changes();
    list.querySelectorAll(".as-row").forEach(row => {
      const { id } = row.dataset;
      row.setAttribute("aria-checked", String(picked.has(id)));
      row.querySelector(".as-state").textContent = add.includes(id) ? "добавится" : drop.includes(id) ? "снимется" : "";
      row.classList.toggle("is-drop", drop.includes(id));
    });
    apply.disabled = busy || !(add.length + drop.length);
    apply.textContent = add.length && drop.length ? "Сохранить" : drop.length ? `Снять${drop.length > 1 ? ` ${drop.length}` : ""}` : add.length ? `Назначить${add.length > 1 ? ` ${add.length}` : ""}` : "Сохранить";
    const queued = drop.some(id => current.steps.has(id));
    at("as-note").textContent = queued ? "Место в очереди сохранится" : add.length + drop.length ? "Придёт уведомление в Telegram" : "";
  };
  const filter = () => {
    const q = search.value.trim().toLowerCase();
    list.querySelectorAll(".as-row").forEach(row => {
      const p = people.find(x => x.id === row.dataset.id);
      const text = [p.name, p.username, ...(p.roles || []), ...(current.steps.get(p.id) || [])].join(" ").toLowerCase();
      row.hidden = !!(q && !text.includes(q)) || !!(role && !(p.roles || []).includes(role));
    });
    list.querySelectorAll(".as-group").forEach(g => {
      const n = g.querySelectorAll(".as-row:not([hidden])").length;
      g.hidden = !n;
      g.querySelector(".as-h span").textContent = n;
    });
    at("as-none").hidden = !people.length || !!list.querySelector(".as-row:not([hidden])");
  };
  const toggle = id => {
    if (busy) return;
    if (picked.has(id)) picked.delete(id); else picked.add(id);
    sync();
  };
  list.addEventListener("click", e => {
    const row = e.target.closest(".as-row");
    if (row && !row.disabled) toggle(row.dataset.id);
  });
  at("as-roles").addEventListener("click", e => {
    const chip = e.target.closest("[data-role]");
    if (!chip) return;
    role = role === chip.dataset.role ? "" : chip.dataset.role;
    at("as-roles").querySelectorAll("[data-role]").forEach(x => x.classList.toggle("on", x.dataset.role === role));
    filter();
  });
  search.addEventListener("input", filter);
  search.addEventListener("keydown", e => {
    if (e.key !== "Enter") return;
    e.preventDefault();
    const found = list.querySelectorAll(".as-row:not([hidden]):not(:disabled)");
    if (search.value.trim() && found.length === 1) { toggle(found[0].dataset.id); search.select(); }
  });
  filter();
  sync();

  apply.addEventListener("click", async () => {
    const { add, drop } = changes();
    if (busy || !(add.length + drop.length)) return;
    busy = true;
    apply.disabled = true;
    apply.textContent = "Сохраняю…";
    const nameOf = id => people.find(p => p.id === id)?.name || id;
    const refused = [];
    let added = 0, dropped = 0, failed = "";
    try {
      for (const id of add) {
        const body = { telegram_id: Number(id) };
        const res = many ? await apiPost("/reports/bulk/assign", { ...body, public_ids: publicIds }) : await apiPost(`/report/${publicIds[0]}/assign`, body);
        if (res?.changed) added++; else refused.push(nameOf(id));
        if (res?.changed) before.add(id);
      }
      for (const id of drop) {
        await apiPost(`/report/${publicIds[0]}/unassign`, { telegram_id: Number(id) });
        dropped++;
        before.delete(id);
      }
    } catch (e) {
      failed = e.message;
    }
    busy = false;
    const done = [added && `Назначено: ${added}`, dropped && `Снято: ${dropped}`].filter(Boolean).join(". ");
    if (failed) toast(`${done ? `${done}. ` : ""}Дальше не получилось: ${failed}`, "error");
    else if (refused.length) toast(`${done ? `${done}. ` : ""}Не назначено: ${refused.join(", ")}`, "error");
    else toast(`${done}.`, "success");
    if (failed) sync();
    else { overlay.remove(); state.selected.clear(); }
    await loadReports();
    if (onDone && (added || dropped)) await onDone();
  });
}
