
import { apiGet, openSheet, dialogSkeletonHtml } from "./api.js";
import { esc, relTime } from "./utils.js";
import { loadAvatars } from "./profile.js";
import { openReportDetail } from "./report-detail.js";
import { enhanceSelects } from "./fancy-select.js";

const PAGE_SIZE = 50;
const AL_IC = {
  log: `<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="3" width="16" height="18" rx="2"/><path d="M8 8h8M8 12h8M8 16h5"/></svg>`,
  close: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>`,
  search: `<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>`,
};
const ACTION_LABELS = {
  a365_enqueue: "Очередь Anime 365",
  a365_upload: "Загрузка на Anime 365",
  a365_reupload: "Перезаливка на Anime 365",
  a365_reupload_enqueue: "Очередь перезаливки A365",
  kodik_upload: "Загрузка на Kodik",
  graffiti: "Граффити",
  remind: "Напоминание",
  voice_sample: "Голосовая проба",
};
const TYPE_META = {
  delete_report: { c: "var(--s-stop)", ic: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/>' },
  revoke_access: { c: "var(--s-fix)", ic: '<circle cx="12" cy="12" r="8.5"/><path d="M6 6l12 12"/>' },
  grant_access: { c: "var(--s-done)", ic: '<path d="M5 12.5l4.5 4.5L19 7.5"/>' },
  approve_request: { c: "var(--s-review)", ic: '<circle cx="10" cy="8" r="3.5"/><path d="M3.5 20c0-3.6 2.9-6 6.5-6M15 17l2 2 4-4"/>' },
  a365_upload: { c: "var(--s-done)", ic: '<path d="M12 19V5M7 10l5-5 5 5"/>' },
  a365_enqueue: { c: "var(--s-review)", ic: '<circle cx="12" cy="12" r="8"/><path d="M12 8v4l2.5 2"/>' },
  kodik_upload: { c: "var(--amber)", ic: '<path d="M12 19V5M7 10l5-5 5 5"/>' },
};
const stripEmoji = s => String(s || "").replace(/^(?:[\p{Extended_Pictographic}️‍]\s*)+/u, "").trim();
const niceAction = (key, raw) => ACTION_LABELS[key] || ACTION_LABELS[stripEmoji(raw)] || stripEmoji(raw) || key || "";

function fmtWhen(iso) {
  const d = new Date(String(iso).replace(" ", "T") + (/[zZ]|[+-]\d\d:?\d\d$/.test(iso) ? "" : "Z"));
  if (isNaN(d)) return esc(iso);
  return `${d.toLocaleDateString("ru-RU", { day: "numeric", month: "short" })}, ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

function squash(list) {
  const out = [];
  for (const e of list) {
    const p = out.at(-1);
    if (p && ["actor_telegram_id", "action_type", "target", "detail"].every(k => p[k] === e[k])) p.times++;
    else out.push({ ...e, times: 1 });
  }
  return out;
}

function rowHtml(e) {
  const m = TYPE_META[e.action_type] || { c: "var(--ink-dim)", ic: '<circle cx="12" cy="12" r="3"/>' };
  const isReport = /^R-\d+$/.test(e.target || "") && e.action_type !== "delete_report";
  const label = niceAction(e.action_type, e.action);
  const hay = `${e.actor || ""} ${label} ${e.target || ""} ${e.detail || ""}`.toLowerCase();
  return `
    <tr data-al-q="${esc(hay)}">
      <td class="al-when" title="${esc(relTime(e.created_at))}">${fmtWhen(e.created_at)}</td>
      <td class="al-actor"><span class="avatar-bubble al-av" data-avatar-for="${e.actor_telegram_id || ""}">${esc(String(e.actor).charAt(0).toUpperCase())}</span>${esc(e.actor)}</td>
      <td><span class="al-action" style="--c:${m.c}"><svg viewBox="0 0 24 24" aria-hidden="true">${m.ic}</svg>${esc(label)}</span>${e.times > 1 ? `<span class="al-times" title="Одинаковых записей подряд: ${e.times}">×${e.times}</span>` : ""}</td>
      <td class="al-target" title="${esc(e.target || "")}">${e.target ? (isReport ? `<button type="button" class="al-rid" data-al-report="${esc(e.target)}">${esc(e.target)}</button>` : esc(e.target)) : ""}</td>
      <td class="al-detail" title="${esc(e.detail || "")}">${esc(e.detail || "")}</td>
    </tr>`;
}

export async function openAdminLogSheet() {
  const overlay = openSheet(`<div class="ta-loading"><h2>Журнал действий</h2>${dialogSkeletonHtml(6)}</div>`, "wide");
  overlay.classList.add("ta-overlay");
  const sheet = overlay.querySelector(".sheet");
  sheet.classList.add("ta-sheet", "al-sheet");
  let page = 0;
  let type = "";
  let searchQ = "";
  let reqId = 0;

  async function load() {
    const id = ++reqId;
    const body = sheet.querySelector("#al-body");
    if (body) body.style.opacity = ".5";
    sheet.querySelectorAll("[data-al-type], [data-al-page]").forEach(b => { b.disabled = true; });
    let d;
    try {
      d = await apiGet("/admin-log", { page, page_size: PAGE_SIZE, action_type: type });
    } catch (e) {
      if (id !== reqId || !overlay.isConnected) return;
      sheet.innerHTML = `
        <div class="ta-head"><div class="ta-head-main"><span class="ta-head-ic">${AL_IC.log}</span><div class="ta-head-txt"><h2>Журнал действий</h2></div></div><button type="button" class="ta-close" data-close aria-label="Закрыть">${AL_IC.close}</button></div>
        <div class="ta-body"><div class="ta-empty is-err">Не удалось загрузить: ${esc(e.message)}</div></div>
        <div class="ta-foot"><span></span><button type="button" class="btn" data-close>Закрыть</button></div>`;
      sheet.querySelectorAll("[data-close]").forEach(b => b.addEventListener("click", () => overlay.remove()));
      return;
    }
    if (id !== reqId || !overlay.isConnected) return;
    const types = (d.types || []).map(t => ({ ...t, nice: niceAction(t.value, t.label) }));
    const all = types.reduce((s, t) => s + t.count, 0);
    const nonZero = types.filter(t => t.count > 0).sort((a, b) => b.count - a.count);
    const quick = nonZero.slice(0, 5);
    if (type && !quick.some(t => t.value === type)) {
      const cur = types.find(t => t.value === type);
      if (cur) quick.push(cur);
    }
    const from = d.entries.length ? page * PAGE_SIZE + 1 : 0;
    const to = d.entries.length ? Math.min(d.total, page * PAGE_SIZE + d.entries.length) : 0;
    sheet.innerHTML = `
      <div class="ta-head">
        <div class="ta-head-main">
          <span class="ta-head-ic">${AL_IC.log}</span>
          <div class="ta-head-txt">
            <h2>Журнал действий</h2>
            <p>Надзор за админами и событиями сервера · всего ${all} записей</p>
          </div>
        </div>
        <button type="button" class="ta-close" data-close aria-label="Закрыть">${AL_IC.close}</button>
      </div>
      <div class="ta-body al-body">
        <div class="al-controls">
          <div class="ta-search-wrap al-search">
            ${AL_IC.search}
            <input type="search" id="al-q" class="ta-search" value="${esc(searchQ)}" placeholder="Фильтр по странице: кто, цель, детали…" autocomplete="off" spellcheck="false">
          </div>
          <select id="al-type-sel" class="field-input al-type-sel" aria-label="Тип действия">
            <option value=""${type === "" ? " selected" : ""}>Все события (${all})</option>
            ${nonZero.map(t => `<option value="${esc(t.value)}"${type === t.value ? " selected" : ""}>${esc(t.nice)} (${t.count})</option>`).join("")}
          </select>
        </div>
        <div class="ta-filters al-quick">
          <button type="button" class="ta-filt${type === "" ? " on" : ""}" data-al-type="">Все<b>${all}</b></button>
          ${quick.map(t => `<button type="button" class="ta-filt${type === t.value ? " on" : ""}" data-al-type="${esc(t.value)}">${esc(t.nice)}<b>${t.count}</b></button>`).join("")}
        </div>
        <div class="al-wrap" id="al-body">
          ${d.entries.length ? `
          <table class="al-table">
            <thead><tr><th>Когда</th><th>Кто</th><th>Действие</th><th>Что</th><th>Подробности</th></tr></thead>
            <tbody>${squash(d.entries).map(rowHtml).join("")}</tbody>
          </table>` : `<div class="ta-empty"><b>Записей нет</b><p>По выбранному фильтру событий не найдено.</p></div>`}
        </div>
      </div>
      <div class="ta-foot al-pager">
        <span class="al-range">${from}–${to} из ${d.total}</span>
        <div class="tn-foot-acts">
          <button type="button" class="btn" data-al-page="-1"${page === 0 ? " disabled" : ""}>← Новее</button>
          <button type="button" class="btn" data-al-page="1"${to >= d.total ? " disabled" : ""}>Старее →</button>
          <button type="button" class="btn" data-close>Закрыть</button>
        </div>
      </div>`;
    enhanceSelects(sheet, "#al-type-sel");
    sheet.querySelectorAll("[data-close]").forEach(b => b.addEventListener("click", () => overlay.remove()));
    loadAvatars(sheet);
    const applySearch = () => {
      const needle = searchQ.trim().toLowerCase();
      sheet.querySelectorAll("[data-al-q]").forEach(tr => {
        tr.hidden = !!needle && !(tr.dataset.alQ || "").includes(needle);
      });
    };
    applySearch();
    sheet.querySelector("#al-q")?.addEventListener("input", ev => {
      searchQ = ev.target.value;
      applySearch();
    });
    sheet.querySelector("#al-type-sel")?.addEventListener("change", ev => {
      type = ev.target.value;
      page = 0;
      load();
    });
    sheet.querySelectorAll("[data-al-type]").forEach(b => b.addEventListener("click", () => { type = b.dataset.alType; page = 0; load(); }));
    sheet.querySelectorAll("[data-al-page]").forEach(b => b.addEventListener("click", () => { page = Math.max(0, page + Number(b.dataset.alPage)); load(); }));
    sheet.querySelectorAll("[data-al-report]").forEach(b => b.addEventListener("click", () => openReportDetail(b.dataset.alReport)));
  }

  await load();
}
