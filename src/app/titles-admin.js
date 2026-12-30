
import { voiceSlotHtml, hydrateVoice, retargetVoiceSlot, openVoicePicker } from "./voice-sample.js";
import { apiGet, apiPost, apiUpload, openSheet, toast, dialogSkeletonHtml, mediaUrl, askConfirm, askText } from "./api.js";
import { pickFile } from "./attachments.js";
import { pauseSuffix } from "./people.js";
import { esc, plural } from "./utils.js";
import { enhanceSelects } from "./fancy-select.js";
import { loadWatermark, watermarkSectionHtml, wireWatermarkSection } from "./watermark-editor.js";
import { invoke, pickOutputFile } from "./tauri.js";
import { decodeSubs } from "./subs-core.js";
import { assActors, planImport, applyDubbers, countDubberLines, assSkippedLines, assTimedLines, compareTally, rollIssues } from "./subs-actors-core.js";
import { avatarHtml, loadAvatars } from "./profile.js";
import { hdPosterAttrs, episodesHtml } from "./title-page.js";
import { fetchTitleDetails, nextText } from "./titles.js";
import { nearDeadlines, daysTo } from "./reports.js";
import { openReportDetail } from "./report-detail.js";
import { pressDone, still } from "./motion.js";

const TA_IC = {
  close: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>`,
  back: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 6l-6 6 6 6"/></svg>`,
  chev: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>`,
  edit: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>`,
  trash: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-13M9 7V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v3"/></svg>`,
  plus: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>`,
  search: `<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>`,
  link: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10 13a5 5 0 0 0 7.07 0l2.12-2.12a5 5 0 0 0-7.07-7.07L10.7 5.22"/><path d="M14 11a5 5 0 0 0-7.07 0L4.8 13.12a5 5 0 0 0 7.07 7.07l1.41-1.41"/></svg>`,
  film: `<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="M7 4v16M17 4v16M3 9h4M17 9h4M3 15h4M17 15h4"/></svg>`,
  layers: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m12 3 9 4.5-9 4.5-9-4.5L12 3Z"/><path d="m3 12 9 4.5 9-4.5M3 16.5 12 21l9-4.5"/></svg>`,
  headphones: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 13a8 8 0 0 1 16 0"/><rect x="3" y="13" width="4" height="7" rx="1.8"/><rect x="17" y="13" width="4" height="7" rx="1.8"/></svg>`,
  users: `<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="9" cy="8" r="3.5"/><path d="M3 19a6 6 0 0 1 12 0"/><circle cx="17" cy="9" r="2.5"/><path d="M16.5 14.2A4.5 4.5 0 0 1 21 19"/></svg>`,
  download: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4v11M8 11l4 4 4-4M4 19h16"/></svg>`,
  autumn: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M19 5c-6.5 0-12 4.5-12 11 0 1.4.3 2.5.8 3.2C9.5 19 15 16.5 17 12c1.2-2.6 2-5.2 2-7Z"/><path d="M5 19c2.5-2.5 5.5-5 9-7"/></svg>`,
  winter: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v18M4.2 7.5l15.6 9M19.8 7.5l-15.6 9M9.5 5 12 7.5 14.5 5M9.5 19 12 16.5 14.5 19"/></svg>`,
  spring: `<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="2.6"/><path d="M12 3.5c2 0 3.5 1.8 3.5 3.6 0 1.3-.9 2.3-2 2.7 1.2-.2 2.8.1 3.8 1.2 1.2 1.3.9 3.3-.4 4.3-1 .8-2.4.8-3.4.2.7 1 .8 2.6-.2 3.7-1.1 1.3-3.1 1.3-4.2 0-1-1.1-.9-2.7-.2-3.7-1 .6-2.4.6-3.4-.2-1.3-1-1.6-3-.4-4.3 1-1.1 2.6-1.4 3.8-1.2-1.1-.4-2-1.4-2-2.7C8.5 5.3 10 3.5 12 3.5Z"/></svg>`,
  summer: `<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 3v2.5M12 18.5V21M3 12h2.5M18.5 12H21M5.6 5.6l1.8 1.8M16.6 16.6l1.8 1.8M18.4 5.6l-1.8 1.8M7.4 16.6l-1.8 1.8"/></svg>`,
};

const voicedText = (n, total) => (n === total ? "у всех персонажей есть голос" : `голоса назначены ${n} из ${total} персонажам`);
const CHAR_ROLE_LABEL = { main: "Главная", supporting: "Второстепенная", background: "Эпизод" };

function seasonBadge(name) {
  const s = String(name || "").toLowerCase();
  if (/осен|autumn|fall/.test(s)) return { cls: "is-autumn", ic: TA_IC.autumn };
  if (/зим|winter/.test(s)) return { cls: "is-winter", ic: TA_IC.winter };
  if (/весн|spring/.test(s)) return { cls: "is-spring", ic: TA_IC.spring };
  if (/лет|summer/.test(s)) return { cls: "is-summer", ic: TA_IC.summer };
  return { cls: "is-other", ic: TA_IC.layers };
}

function fmtShortDate(raw) {
  if (!raw) return "";
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(raw));
  return m ? `${m[3]}.${m[2]}.${m[1]}` : String(raw);
}

function imgProxy(url) {
  return url ? mediaUrl("/img_proxy", { url }) : "";
}

function shelfHtml(titles) {
  const list = (titles || []).filter(t => t.poster_url).slice(0, 14);
  return list.length ? `<div class="ta-shelf" aria-hidden="true">${list.map(t => `<span><img ${hdPosterAttrs(t.id, t.poster_url, 110)} alt="" decoding="async"><img ${hdPosterAttrs(t.id, t.poster_url, 110)} alt="" decoding="async"></span>`).join("")}</div>` : "";
}

const SEASON_NAMES = ["Зима", "Весна", "Лето", "Осень"];
function nextSeasons(seasons) {
  const have = new Set(seasons.map(s => String(s.name).trim().toLowerCase())), now = new Date(), out = [];
  for (let i = Math.floor(now.getMonth() / 3), year = now.getFullYear(), k = 0; k < 6 && out.length < 2; k++, i++) {
    const name = `${SEASON_NAMES[i % 4]} ${year + Math.floor(i / 4)}`;
    if (!have.has(name.toLowerCase())) out.push(name);
  }
  return out;
}

let META_ROLES_CACHE = null;
export async function loadRoles() {
  if (META_ROLES_CACHE) return META_ROLES_CACHE;
  try { META_ROLES_CACHE = (await apiGet("/meta")).roles || []; } catch (_) { META_ROLES_CACHE = []; }
  return META_ROLES_CACHE;
}

let ASSIGNABLE_CACHE = null;
export async function loadAssignable() {
  if (ASSIGNABLE_CACHE) return ASSIGNABLE_CACHE;
  try { ASSIGNABLE_CACHE = (await apiGet("/assignable-users")).users || []; } catch (_) { ASSIGNABLE_CACHE = []; }
  return ASSIGNABLE_CACHE;
}

export function clearDirectoryCache() {
  META_ROLES_CACHE = null;
  ASSIGNABLE_CACHE = null;
}

export function userOptionsHtml(users, selectedTelegramId) {
  const label = u => {
    const name = String(u.name || "").trim();
    if (!u.username) return name;
    return !name || name.toLowerCase() === String(u.username).toLowerCase() ? String(u.username) : `${name} (@${u.username})`;
  };
  const sorted = [...users].sort((a, b) => label(a).localeCompare(label(b), "ru", { sensitivity: "base" }));
  return `<option value="">— не назначен —</option>` + sorted.map(u =>
    `<option value="${u.telegram_id}" ${String(u.telegram_id) === String(selectedTelegramId) ? "selected" : ""}>${esc(label(u))}${esc(pauseSuffix(u))}</option>`
  ).join("");
}

export async function openSeasonsAdminSheet(onClose) {
  const overlay = openSheet(`<div class="ta-loading"><h2>Управление тайтлами</h2>${dialogSkeletonHtml(4)}</div>`, "wide");
  overlay.classList.add("ta-overlay");
  const sheet = overlay.querySelector(".sheet");
  sheet.classList.add("ta-sheet", "ta-seasons-sheet");

  if (onClose) {
    new MutationObserver((_muts, obs) => {
      if (!overlay.isConnected) { obs.disconnect(); onClose(); }
    }).observe(document.body, { childList: true });
  }

  async function render() {
    let d;
    try {
      d = await apiGet("/seasons");
    } catch (e) {
      sheet.innerHTML = `
        <div class="ta-head">
          <div class="ta-head-main">
            <span class="ta-head-ic">${TA_IC.layers}</span>
            <div class="ta-head-txt"><h2>Управление тайтлами</h2><p>Не удалось загрузить данные</p></div>
          </div>
          <button type="button" class="ta-close" data-close aria-label="Закрыть">${TA_IC.close}</button>
        </div>
        <div class="ta-body"><div class="ta-empty is-err">Не удалось загрузить: ${esc(e.message)}</div></div>
        <div class="ta-foot"><button type="button" class="btn" data-close>Закрыть</button></div>`;
      sheet.querySelectorAll("[data-close]").forEach(b => b.addEventListener("click", () => overlay.remove()));
      return;
    }
    const seasons = d.seasons || [];
    const covers = await Promise.all(seasons.slice(0, 6).map(s => apiGet(`/public/seasons/${s.id}/titles`).then(r => r.titles || []).catch(() => [])));
    const totalTitles = seasons.reduce((a, s) => a + (Number(s.titles_count) || 0), 0);
    const subText = seasons.length
      ? `${seasons.length} ${plural(seasons.length, "сезон", "сезона", "сезонов")} · ${totalTitles} ${plural(totalTitles, "тайтл", "тайтла", "тайтлов")}`
      : "Создайте первый эфир-сезон, чтобы добавить тайтлы";
    const rows = seasons.map((s, i) => {
      const badge = seasonBadge(s.name);
      const count = Number(s.titles_count) || 0;
      const faces = (covers[i] || []).filter(t => t.poster_url).slice(0, 4);
      return `
        <div class="ta-season-card" data-open-season="${s.id}" role="button" tabindex="0">
          <span class="ta-season-ic ${badge.cls}">${badge.ic}</span>
          <div class="ta-season-info">
            <div class="ta-season-name">${esc(s.name)}</div>
            <div class="ta-season-meta">${count ? `${count} ${plural(count, "тайтл", "тайтла", "тайтлов")}: состав, серии, интро` : "Пусто. Откройте и добавьте тайтлы"}</div>
          </div>
          ${faces.length ? `<span class="ta-mini" aria-hidden="true">${faces.map(t => `<img ${hdPosterAttrs(t.id, t.poster_url, 40)} alt="" loading="lazy">`).join("")}</span>` : ""}
          <div class="ta-row-acts">
            <button type="button" class="ta-act-btn" data-rename-season="${s.id}" data-season-name="${esc(s.name)}" title="Переименовать" aria-label="Переименовать">${TA_IC.edit}</button>
            <button type="button" class="ta-act-btn is-danger" data-delete-season="${s.id}" title="Удалить сезон" aria-label="Удалить сезон">${TA_IC.trash}</button>
          </div>
          <span class="ta-chev" aria-hidden="true">${TA_IC.chev}</span>
        </div>`;
    }).join("");
    sheet.innerHTML = `
      <div class="ta-banner">
        ${shelfHtml(covers.find(c => c.length))}
        <button type="button" class="ta-close" data-close aria-label="Закрыть">${TA_IC.close}</button>
        <div class="ta-banner-txt">
          <h2>Управление тайтлами</h2>
          <p>${esc(subText)}</p>
        </div>
      </div>
      <div class="ta-body">
        <p class="ta-lead">Сезон это список аниме, за которые голосует команда. Откройте сезон, чтобы добавить тайтл, назначить состав или завести серии.</p>
        <div class="ta-seasons-list">${rows || `<div class="ta-empty"><span class="ta-empty-ic">${TA_IC.layers}</span><b>Сезонов пока нет</b><p>Добавьте новый сезон ниже, и он сразу появится у команды.</p></div>`}</div>
        <div class="ta-dock">
          <label class="ta-dock-lbl" for="season-new">Новый сезон</label>
          <div class="ta-fast">${nextSeasons(seasons).map(n => `<button type="button" data-season-fast="${esc(n)}">${esc(n)}</button>`).join("")}<span>нажмите, чтобы подставить название</span></div>
          <div class="ta-dock-row">
            <input id="season-new" class="ta-input" placeholder="Название сезона" autocomplete="off">
            <button type="button" class="btn primary ta-btn-ic" id="season-add">${TA_IC.plus}<span>Создать сезон</span></button>
          </div>
        </div>
      </div>
`;
    sheet.querySelectorAll("[data-close]").forEach(b => b.addEventListener("click", () => overlay.remove()));
    sheet.querySelectorAll("[data-season-fast]").forEach(b => b.addEventListener("click", () => {
      const input = sheet.querySelector("#season-new");
      input.value = b.dataset.seasonFast;
      input.focus();
    }));
    const openRow = row => openSeasonDetailAdmin(parseInt(row.dataset.openSeason, 10), () => render());
    sheet.querySelectorAll("[data-open-season]").forEach(row => {
      row.addEventListener("click", ev => {
        if (ev.target.closest("[data-rename-season],[data-delete-season]")) return;
        openRow(row);
      });
      row.addEventListener("keydown", ev => {
        if (ev.target !== row) return;
        if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); openRow(row); }
      });
    });
    sheet.querySelectorAll("[data-rename-season]").forEach(btn => {
      btn.addEventListener("click", async ev => {
        ev.stopPropagation();
        const name = await askText("Новое название сезона", btn.dataset.seasonName, { placeholder: "Например, «Лето 2026»" });
        if (!name) return;
        try {
          await apiPost(`/seasons/${btn.dataset.renameSeason}/rename`, { name });
          toast("Переименовано.");
          await render();
        } catch (e) { toast(`Не удалось переименовать: ${e.message}`, "error"); }
      });
    });
    sheet.querySelectorAll("[data-delete-season]").forEach(btn => {
      btn.addEventListener("click", async ev => {
        ev.stopPropagation();
        if (!await askConfirm("Удалить сезон? Это возможно только если в нём нет тайтлов.")) return;
        try {
          await apiPost(`/seasons/${btn.dataset.deleteSeason}/delete`, {});
          toast("Сезон удалён.");
          await render();
        } catch (e) { toast(`Не удалось удалить: ${e.message}`, "error"); }
      });
    });
    const addSeason = async () => {
      const input = sheet.querySelector("#season-new");
      const name = input.value.trim();
      if (!name) return;
      const btn = sheet.querySelector("#season-add");
      btn.disabled = true;
      try {
        await apiPost("/seasons", { name });
        input.value = "";
        toast("Сезон создан.");
        await render();
      } catch (e) {
        toast(`Не удалось создать: ${e.message}`, "error");
        btn.disabled = false;
      }
    };
    sheet.querySelector("#season-add").addEventListener("click", addSeason);
    sheet.querySelector("#season-new").addEventListener("keydown", ev => {
      if (ev.key === "Enter") { ev.preventDefault(); addSeason(); }
    });
  }

  await render();
}

async function openSeasonDetailAdmin(seasonId, onChanged) {
  const overlay = openSheet(`<div class="ta-loading">${dialogSkeletonHtml(5)}</div>`, "wide");
  overlay.classList.add("ta-overlay");
  const sheet = overlay.querySelector(".sheet");
  sheet.classList.add("ta-sheet", "ta-season-sheet");
  let searchQ = "";
  let filterMode = "all";
  let dirty = false;

  if (onChanged) {
    new MutationObserver((_muts, obs) => {
      if (!overlay.isConnected) { obs.disconnect(); if (dirty) onChanged(); }
    }).observe(document.body, { childList: true });
  }

  async function render() {
    let d;
    try {
      d = await apiGet(`/seasons/${seasonId}`);
    } catch (e) {
      sheet.innerHTML = `
        <div class="ta-head">
          <div class="ta-head-main"><div class="ta-head-txt"><h2>Сезон</h2></div></div>
          <button type="button" class="ta-close" data-close aria-label="Закрыть">${TA_IC.close}</button>
        </div>
        <div class="ta-body"><div class="ta-empty is-err">Не удалось загрузить: ${esc(e.message)}</div></div>
        <div class="ta-foot"><button type="button" class="btn" data-close>Закрыть</button></div>`;
      sheet.querySelectorAll("[data-close]").forEach(b => b.addEventListener("click", () => overlay.remove()));
      return;
    }
    const titles = d.titles || [];
    const badge = seasonBadge(d.name);
    const work = (await nearDeadlines()).filter(r => r.status !== "completed" && titles.some(t => t.id === r.title_id));
    const details = await fetchTitleDetails(titles.map(t => t.id)).catch(() => new Map());
    const lateOf = new Map(), waited = new Set();
    let lateAll = 0, soonAll = 0;
    for (const r of work) {
      const left = r.deadline ? daysTo(r.deadline) : null;
      if (left != null && left < 0) { lateAll++; lateOf.set(r.title_id, (lateOf.get(r.title_id) || 0) + 1); }
      if (left != null && left >= 0 && left <= 3) soonAll++;
      for (const w of r.waiting_for || []) if (w.telegram_id) waited.add(w.telegram_id);
    }
    const doneOf = t => Math.round((Number(t.pct) || 0) * (Number(t.episodes_count) || 0) / 100);
    const totalEps = titles.reduce((a, t) => a + (Number(t.episodes_count) || 0), 0), readyEps = titles.reduce((a, t) => a + doneOf(t), 0);
    titles.sort((a, b) => (lateOf.get(b.id) || 0) - (lateOf.get(a.id) || 0));

    const filterDefs = [
      { key: "all", label: "Все", count: titles.length },
      { key: "late", label: "С просрочкой", count: titles.filter(t => lateOf.has(t.id)).length },
      { key: "nocrew", label: "Без состава", count: titles.filter(t => !t.crew_count).length },
      { key: "done", label: "Готовы", count: titles.filter(t => t.pct === 100).length },
    ].filter(f => f.key === "all" || f.count);
    if (!filterDefs.some(f => f.key === filterMode)) filterMode = "all";

    const cardHtml = t => {
      const total = Number(t.episodes_count) || 0, done = doneOf(t), late = Math.min(lateOf.get(t.id) || 0, total - done);
      const crewCount = Number(t.crew_count) || 0;
      const air = nextText(details.get(t.id)) || (t.episodes_total ? `вышло ${t.episodes_aired ?? 0} из ${t.episodes_total}` : "");
      const state = !total ? "серий ещё нет" : done === total ? `<b>${done} из ${total}</b> <span class="ok">всё готово</span>` : `<b>${done} из ${total}</b> готово${late ? `, <em>${late} ${plural(late, "просрочена", "просрочены", "просрочено")}</em>` : ""}`;
      const posterAttrs = t.poster_url ? hdPosterAttrs(t.id, t.poster_url, 72) : "";
      return `
        <div class="ta-title-card" data-open-title="${t.id}" data-title-name="${esc(String(t.name || "").toLowerCase())}" data-late="${late ? "1" : "0"}" data-no-crew="${crewCount ? "0" : "1"}" data-is-done="${t.pct === 100 ? "1" : "0"}" role="button" tabindex="0">
          ${posterAttrs ? `<img class="ta-t-poster" ${posterAttrs} alt="" loading="lazy" decoding="async">` : `<span class="ta-t-poster ta-t-poster-ph">${TA_IC.film}</span>`}
          <div class="ta-t-body">
            <div class="ta-t-name" title="${esc(t.name)}">${esc(t.name)}</div>
            <span class="tl-prog-seg">${Array.from({ length: Math.min(total, 26) }, (_, k) => { const n = k * Math.max(1, total / 26); return `<i${n < done ? ` class="on"` : n < done + late ? ` class="late"` : ""}></i>`; }).join("") || "<i></i>"}</span>
            <div class="ta-t-meta">${state}</div>
            <div class="ta-t-meta">${esc([air, crewCount ? `в составе ${crewCount} ${plural(crewCount, "человек", "человека", "человек")}` : ""].filter(Boolean).join(" · "))}</div>
          </div>
          <span class="ta-chev" aria-hidden="true">${TA_IC.chev}</span>
        </div>`;
    };

    sheet.innerHTML = `
      <div class="ta-head ta-head-season ta-banner">
        ${shelfHtml(titles)}
        <div class="ta-head-top">
          <button type="button" class="ta-back-btn" data-close>${TA_IC.back}<span>Сезоны</span></button>
          <div class="ta-head-acts">
            <button type="button" class="ta-act-btn" id="ta-season-rename" title="Переименовать сезон" aria-label="Переименовать сезон">${TA_IC.edit}</button>
            <button type="button" class="ta-close" data-close aria-label="Закрыть">${TA_IC.close}</button>
          </div>
        </div>
        <div class="ta-head-main">
          <span class="ta-season-ic lg ${badge.cls}">${badge.ic}</span>
          <div class="ta-head-txt">
            <h2>${esc(d.name)}</h2>
            <p>${titles.length ? `${titles.length} ${plural(titles.length, "тайтл", "тайтла", "тайтлов")} в сезоне` : "В сезоне пока нет тайтлов"}</p>
          </div>
        </div>
        <div class="ta-kpis">
          <div class="ta-kpi"><span>Готово серий</span><b>${readyEps}<small> из ${totalEps}</small></b></div>
          <div class="ta-kpi${lateAll ? " is-late" : ""}"><span>Просрочено</span><b>${lateAll}</b></div>
          <div class="ta-kpi${soonAll ? " is-warn" : ""}"><span>Сдать за три дня</span><b>${soonAll}</b></div>
          <div class="ta-kpi"><span>Ждём людей</span><b>${waited.size}</b></div>
        </div>
      </div>
      <div class="ta-body">
        <form class="ta-addone" id="ta-add">
          <label for="title-add-in">Добавить тайтл</label>
          <div class="ta-dock-row">
            <input id="title-add-in" class="ta-input" placeholder="Ссылка на страницу Shikimori или просто название" autocomplete="off" spellcheck="false">
            <button type="submit" class="btn primary" data-add-go disabled>Добавить</button>
          </div>
          <p data-add-hint></p>
        </form>
        ${titles.length >= 2 ? `
          <div class="ta-toolbar">
            <div class="ta-search-wrap">
              ${TA_IC.search}
              <input id="ta-title-search" class="ta-search" type="search" value="${esc(searchQ)}" placeholder="Найти тайтл в сезоне…" autocomplete="off" spellcheck="false">
            </div>
            <div class="ta-filters">
              ${filterDefs.map(f => `<button type="button" class="ta-filt${filterMode === f.key ? " on" : ""}" data-ta-filt="${f.key}">${esc(f.label)}<b>${f.count}</b></button>`).join("")}
            </div>
          </div>` : ""}
        <div class="ta-titles-grid" id="ta-titles-grid">
          ${titles.length ? titles.map(cardHtml).join("") : `<div class="ta-empty"><span class="ta-empty-ic">${TA_IC.film}</span><b>Тайтлов пока нет</b><p>Вставьте ссылку Shikimori или название в поле выше.</p></div>`}
        </div>
        <div class="ta-empty" id="ta-titles-no-match" hidden><b>Ничего не нашлось</b><p>Попробуйте сбросить фильтр или изменить запрос.</p></div>
      </div>
      <div class="ta-foot">
        <span class="ta-foot-hint">Клик по карточке открывает состав, персонажей, серии и водяной знак</span>
        <button type="button" class="btn" data-close>Закрыть</button>
      </div>`;

    const applyFilter = () => {
      const needle = searchQ.trim().toLowerCase();
      let shown = 0;
      sheet.querySelectorAll("[data-open-title]").forEach(card => {
        const matchQ = !needle || (card.dataset.titleName || "").includes(needle);
        const matchF = filterMode === "all"
          || (filterMode === "late" && card.dataset.late === "1")
          || (filterMode === "nocrew" && card.dataset.noCrew === "1")
          || (filterMode === "done" && card.dataset.isDone === "1");
        const visible = matchQ && matchF;
        card.hidden = !visible;
        if (visible) shown++;
      });
      const noMatch = sheet.querySelector("#ta-titles-no-match");
      if (noMatch) noMatch.hidden = !titles.length || shown > 0;
    };
    applyFilter();

    sheet.querySelectorAll("[data-close]").forEach(b => b.addEventListener("click", () => overlay.remove()));
    sheet.querySelector("#ta-season-rename")?.addEventListener("click", async () => {
      const name = await askText("Новое название сезона", d.name, { placeholder: "Например, «Лето 2026»" });
      if (!name) return;
      try {
        await apiPost(`/seasons/${seasonId}/rename`, { name });
        dirty = true;
        toast("Переименовано.");
        await render();
      } catch (e) { toast(`Не удалось переименовать: ${e.message}`, "error"); }
    });
    sheet.querySelector("#ta-title-search")?.addEventListener("input", ev => {
      searchQ = ev.target.value;
      applyFilter();
    });
    sheet.querySelectorAll("[data-ta-filt]").forEach(btn => {
      btn.addEventListener("click", () => {
        filterMode = btn.dataset.taFilt;
        sheet.querySelectorAll("[data-ta-filt]").forEach(b => b.classList.toggle("on", b === btn));
        applyFilter();
      });
    });
    const openTitle = card => openTitleAdminDetail(parseInt(card.dataset.openTitle, 10), () => { dirty = true; render(); });
    sheet.querySelectorAll("[data-open-title]").forEach(card => {
      card.addEventListener("click", () => openTitle(card));
      card.addEventListener("keydown", ev => {
        if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); openTitle(card); }
      });
    });
    const add = sheet.querySelector("#ta-add"), field = add.querySelector("input"), go = add.querySelector("[data-add-go]"), hint = add.querySelector("[data-add-hint]");
    let byName = false;
    const readAdd = () => {
      const raw = field.value.trim(), id = byName ? null : parseShikimoriId(raw), foreign = !id && !byName && /^https?:\/\/|^www\.|shikimori\./i.test(raw);
      go.disabled = !raw || foreign;
      go.textContent = !raw || foreign ? "Добавить" : id ? "Добавить с Shikimori" : "Создать пустой";
      hint.innerHTML = !raw ? "По ссылке постер, описание, расписание и персонажи заполнятся сами. По названию создастся пустая карточка, данные добавите позже."
        : foreign ? `<em>Это не страница аниме на Shikimori. Нужен адрес вида shikimori.one/animes/59193</em>`
          : id ? `Возьму аниме № ${id}: постер, описание, расписание и персонажи заполнятся сами.${/^\d+$/.test(raw) ? ` <button type="button" data-add-name>«${esc(raw)}» это название</button>` : ""}`
            : `Создам пустую карточку «${esc(raw)}» без постера и персонажей. Их можно подтянуть потом внутри тайтла.`;
      return { raw, id, foreign };
    };
    readAdd();
    field.addEventListener("input", () => { byName = false; readAdd(); });
    hint.addEventListener("click", ev => {
      if (!ev.target.closest("[data-add-name]")) return;
      byName = true;
      readAdd();
      field.focus();
    });
    add.addEventListener("submit", async ev => {
      ev.preventDefault();
      const { raw, id, foreign } = readAdd();
      if (!raw || foreign || add.dataset.busy) return;
      add.dataset.busy = "1";
      go.disabled = true;
      go.textContent = "Добавляю…";
      try {
        if (id) {
          const res = await apiPost(`/seasons/${seasonId}/titles/from-shikimori`, { url: String(id) });
          toast(`Тайтл добавлен: ${res.name}${res.characters_count ? ` · ${res.characters_count} ${plural(res.characters_count, "персонаж", "персонажа", "персонажей")}` : ""}`);
        } else {
          await apiPost(`/seasons/${seasonId}/titles`, { name: raw });
          toast(`Тайтл «${raw}» создан.`);
        }
        dirty = true;
        await render();
      } catch (e) {
        toast(`Не удалось добавить: ${e.message}`, "error");
        delete add.dataset.busy;
        readAdd();
      }
    });
  }

  await render();
}

export function parseShikimoriId(input) {
  const raw = String(input || "").trim();
  if (!raw) return null;
  const bare = /^z?(\d+)(?:-[\w-]*)?$/i.exec(raw);
  if (bare) return Number(bare[1]);
  let url;
  try {
    url = new URL(/^[a-z]+:\/\//i.test(raw) ? raw : `https://${raw}`);
  } catch (_) {
    return null;
  }
  if (!/(^|\.)shikimori\.[a-z]+$/i.test(url.hostname)) return null;
  const m = /\/animes\/z?(\d+)/i.exec(url.pathname);
  return m ? Number(m[1]) : null;
}

export async function openTitleAdminDetail(titleId, onClose, section) {
  const overlay = openSheet(`<div class="ta-loading">${dialogSkeletonHtml(6)}</div>`, "wide");
  overlay.classList.add("ta-overlay");
  const sheet = overlay.querySelector(".sheet");
  sheet.classList.add("ta-sheet", "ta-detail-sheet");
  let activeTab = section === "watermark" ? "media" : "main";
  let charSearch = "";
  let charFilter = "all";

  if (onClose) {
    new MutationObserver((_muts, obs) => {
      if (!overlay.isConnected) { obs.disconnect(); onClose(); }
    }).observe(document.body, { childList: true });
  }

  async function render() {
    const prevScroll = sheet.querySelector(".ta-detail-scroll")?.scrollTop || 0;
    let d, roles, assignable, work, wm, intro;
    try {
      [d, roles, assignable, work] = await Promise.all([apiGet(`/titles/${titleId}`), loadRoles(), loadAssignable(), nearDeadlines()]);
      wm = await loadWatermark(titleId);
      intro = await apiGet(`/titles/${titleId}/intro`).catch(() => ({ has: false, name: null }));
    } catch (e) {
      sheet.innerHTML = `
        <div class="ta-head">
          <div class="ta-head-main"><div class="ta-head-txt"><h2>Тайтл</h2></div></div>
          <button type="button" class="ta-close" data-close aria-label="Закрыть">${TA_IC.close}</button>
        </div>
        <div class="ta-body"><div class="ta-empty is-err">Не удалось загрузить: ${esc(e.message)}</div></div>
        <div class="ta-foot"><button type="button" class="btn" data-close>Закрыть</button></div>`;
      sheet.querySelectorAll("[data-close]").forEach(b => b.addEventListener("click", () => overlay.remove()));
      return;
    }

    const posterSrc = imgProxy(d.poster_url);
    const posterAttrs = d.poster_url ? hdPosterAttrs(d.id, d.poster_url, 110) : "";
    const posterHtml = posterAttrs
      ? `<img class="ta-hero-poster" ${posterAttrs} alt="">`
      : `<div class="ta-hero-poster ta-t-poster-ph">${TA_IC.film}</div>`;

    const crew = d.crew || [];
    const chars = d.characters || [];
    const episodes = d.episode_groups || [];
    const voicedCount = chars.filter(c => c.voiced_by).length;
    const voicedPct = chars.length ? Math.round((voicedCount / chars.length) * 100) : 0;

    const crewRows = crew.map(c => `
      <div class="ta-crew-chip">
        ${avatarHtml(c.telegram_id, c.name || "?", "sm")}
        <div class="ta-crew-txt">
          <span class="ta-crew-role">${esc(c.role)}</span>
          <b class="ta-crew-name">${esc(c.name || "не назначен")}</b>
        </div>
        <button type="button" class="ta-chip-rm" data-crew-remove="${esc(c.role)}" title="Убрать роль" aria-label="Убрать роль">${TA_IC.close}</button>
      </div>
    `).join("");

    const charRows = chars.map(c => {
      const img = imgProxy(c.image_url);
      const hasPortrait = img && !String(c.image_url || "").includes("/missing");
      const roleLabel = CHAR_ROLE_LABEL[c.role] || "";
      const isVoiced = !!(c.voiced_by && c.voiced_by.telegram_id);
      const initial = String(c.name || "?").trim().slice(0, 1).toUpperCase() || "?";
      return `
        <div class="ta-char-row${isVoiced ? " is-voiced" : ""}" data-char="${c.id}" data-char-q="${esc(`${c.name || ""} ${c.original_va_name || ""} ${c.voiced_by?.name || ""}`.toLowerCase())}" data-voiced="${isVoiced ? "1" : "0"}">
          ${hasPortrait
            ? `<img class="ta-char-av" src="${img}" alt="" loading="lazy" decoding="async">`
            : `<span class="ta-char-av is-ph">${esc(initial)}</span>`}
          <div class="ta-char-info">
            <div class="ta-char-top">
              <span class="ta-char-name" title="${esc(c.name)}">${esc(c.name)}</span>
              ${roleLabel ? `<span class="ta-role-tag${c.role === "main" ? " is-main" : ""}">${esc(roleLabel)}</span>` : ""}
            </div>
            ${c.original_va_name ? `<div class="ta-char-va">Сэйю: ${esc(c.original_va_name)}</div>` : ""}
          </div>
          <div class="ta-char-ctl">
            <select class="field-input people-pick ta-char-sel" data-char-voice="${c.id}">${userOptionsHtml(assignable, c.voiced_by ? c.voiced_by.telegram_id : null)}</select>
            ${voiceSlotHtml(c.voiced_by ? c.voiced_by.telegram_id : "", { mini: true })}
            <button type="button" class="ta-act-btn" data-char-listen="${c.id}" title="Выбрать, прослушав голоса" aria-label="Прослушать голоса">${TA_IC.headphones}</button>
            <button type="button" class="ta-act-btn is-danger" data-char-delete="${c.id}" title="Удалить персонажа" aria-label="Удалить персонажа">${TA_IC.trash}</button>
          </div>
        </div>`;
    }).join("");

    const episodeRows = episodes.length ? episodesHtml(episodes, work.filter(r => r.title_id === titleId)) : "";

    sheet.innerHTML = `
      <header class="ta-hero">
        <div class="ta-hero-bg${posterSrc ? "" : " is-empty"}"${posterSrc ? ` style="background-image:url('${posterSrc}')"` : ""}></div>
        <div class="ta-hero-inner">
          ${posterHtml}
          <div class="ta-hero-info">
            <div class="ta-hero-top">
              <div class="ta-eyebrow">
                ${d.season_name ? `<span class="ta-eyebrow-pill">${esc(d.season_name)}</span>` : ""}
                ${d.created_at ? `<span class="ta-eyebrow-dim">Создан ${esc(fmtShortDate(d.created_at))}</span>` : ""}
              </div>
              <div class="ta-head-acts">
                <button type="button" class="ta-act-btn" id="btn-rename-title" title="Переименовать тайтл" aria-label="Переименовать тайтл">${TA_IC.edit}</button>
                <button type="button" class="ta-close" data-close aria-label="Закрыть">${TA_IC.close}</button>
              </div>
            </div>
            <h2>${esc(d.name)}</h2>
            <div class="ta-hero-stats">
              ${chars.length ? `<span id="ta-hero-voiced">${voicedText(voicedCount, chars.length)}</span>` : ""}
              <span>${intro.has ? "интро загружено" : "интро нет"}</span>
              <span>${wm.has ? "логотип свой" : "логотип студии"}</span>
            </div>
            <div class="ta-meta-bar">
              <span class="ta-meta-ic">${TA_IC.search}</span>
              <input id="meta-search-q" class="ta-meta-input" aria-label="Название для поиска на Shikimori и AniList" value="${esc(d.name)}" autocomplete="off">
              <button type="button" class="btn primary sm" id="meta-search-btn">${chars.length ? "Обновить данные" : "Подтянуть данные"}</button>
            </div>
            <p class="ta-meta-hint">Найдёт это название на Shikimori и AniList и предложит заменить постер, описание и персонажей.</p>
          </div>
        </div>
        <div id="meta-candidates" class="ta-cands"></div>
      </header>

      <nav class="ta-tabs" role="tablist">
        <button type="button" class="ta-tab${activeTab === "main" ? " on" : ""}" data-ta-tab="main" role="tab">
          ${TA_IC.users}<span>Состав и персонажи</span><em class="ta-tab-n">${chars.length}</em>
        </button>
        <button type="button" class="ta-tab${activeTab === "episodes" ? " on" : ""}" data-ta-tab="episodes" role="tab">
          ${TA_IC.film}<span>Серии</span><em class="ta-tab-n">${episodes.length}</em>
        </button>
        <button type="button" class="ta-tab${activeTab === "media" ? " on" : ""}" data-ta-tab="media" role="tab">
          <span>Интро и логотип</span>${intro.has || wm.has ? `<i class="ta-tab-dot"></i>` : ""}
        </button>
      </nav>

      <div class="ta-detail-scroll">
        <div class="ta-panel" data-ta-panel="main"${activeTab === "main" ? "" : " hidden"}>
          <section class="ta-card">
            <div class="ta-sec-head">
              <h3>Состав команды</h3>
              ${crew.length ? `<span class="ta-sec-n">${crew.length}</span>` : ""}
            </div>
            <div id="crew-list" class="ta-crew-grid">${crewRows || `<div class="ta-quiet">Состав пока пуст. Выберите роль и участника ниже.</div>`}</div>
            <div class="ta-assign-row">
              <select id="crew-role-new" class="field-input"><option value="">Роль</option>${roles.map(r => `<option value="${esc(r)}">${esc(r)}</option>`).join("")}</select>
              <select id="crew-user-new" class="field-input people-pick">${userOptionsHtml(assignable, null)}</select>
              <button type="button" class="btn primary" id="crew-add">Назначить</button>
            </div>
          </section>

          <section class="ta-card">
            <div class="ta-sec-head ta-char-head">
              <div class="ta-char-head-l">
                <h3>Персонажи</h3>
                <span class="ta-sec-n" id="ta-char-progress">${voicedCount} / ${chars.length}</span>
                ${chars.length ? `<span class="ta-prog ta-prog-inline${voicedPct === 100 ? " is-done" : ""}"><i id="ta-char-bar" style="width:${voicedPct}%"></i></span>` : ""}
              </div>
              ${chars.length ? `<div class="ta-char-tools">
                <button type="button" class="btn sm" id="char-import-ass" title="Взять пары «персонаж — даббер» из поля Actor и назначить дабберов">${TA_IC.download}<span>Импорт .ass</span></button>
                <button type="button" class="btn sm" id="char-mark-ass" title="Проставить дабберов в поле Actor каждой реплики и сохранить копию файла">${TA_IC.edit}<span>Разметить .ass</span></button>
              </div>` : ""}
            </div>
            ${chars.length ? `
              <div class="ta-toolbar ta-char-toolbar">
                <div class="ta-search-wrap">
                  ${TA_IC.search}
                  <input id="ta-char-search" class="ta-search" type="search" value="${esc(charSearch)}" placeholder="Поиск по имени, сэйю или дабберу…" autocomplete="off" spellcheck="false">
                </div>
                <div class="ta-filters">
                  <button type="button" class="ta-filt${charFilter === "all" ? " on" : ""}" data-char-filt="all">Все<b id="ta-cf-all">${chars.length}</b></button>
                  <button type="button" class="ta-filt${charFilter === "unvoiced" ? " on" : ""}" data-char-filt="unvoiced">Без голоса<b id="ta-cf-unv">${chars.length - voicedCount}</b></button>
                  <button type="button" class="ta-filt${charFilter === "voiced" ? " on" : ""}" data-char-filt="voiced">Озвучены<b id="ta-cf-voi">${voicedCount}</b></button>
                </div>
              </div>` : ""}
            <div id="char-list" class="ta-char-list">${charRows || `<div class="ta-empty"><span class="ta-empty-ic">${TA_IC.users}</span><b>Персонажей пока нет</b><p>Найдите тайтл на Shikimori или AniList в шапке выше и подтвердите.</p></div>`}</div>
            <div class="ta-empty" id="ta-char-no-match" hidden><b>Персонажи не найдены</b><p>Сбросьте фильтр или уточните запрос.</p></div>
            ${chars.length ? `<div class="ta-card-foot"><button type="button" class="btn ghost danger-text" id="char-delete-all">Удалить всех персонажей</button></div>` : ""}
          </section>
        </div>

        <div class="ta-panel" data-ta-panel="episodes"${activeTab === "episodes" ? "" : " hidden"}>
          <section class="ta-card">
            <div class="ta-sec-head">
              <h3>Серии тайтла</h3>
              ${episodes.length ? `<span class="ta-sec-n">${episodes.length}</span>` : ""}
            </div>
            ${episodeRows || `<div class="ta-empty"><span class="ta-empty-ic">${TA_IC.film}</span><b>Серий пока нет</b><p>Создайте первую серию ниже, и отчёты по ролям заведутся автоматически.</p></div>`}
            <div class="ta-dock">
              <label class="ta-dock-lbl" for="ep-label-new">Новая серия</label>
              <div class="ta-dock-row ta-ep-dock">
                <input id="ep-label-new" class="ta-input" placeholder="Номер или название, например «Серия 5»…" autocomplete="off">
                <input id="ep-deadline-new" class="ta-input ta-date" type="date">
                <button type="button" class="btn primary" id="ep-add">Создать</button>
              </div>
            </div>
          </section>
        </div>

        <div class="ta-panel" data-ta-panel="media"${activeTab === "media" ? "" : " hidden"}>
          <section class="ta-card">
            <div class="ta-sec-head">
              <h3>Интро</h3>
              <span class="ta-sec-n${intro.has ? " is-ok" : ""}">${intro.has ? "Загружено" : "Нет"}</span>
            </div>
            <p class="ta-card-desc">Короткое видео, которое ставится в начало финала при сборке (до 500 МБ). Новое заменяет прежнее.</p>
            <div class="ta-intro-row">
              <span class="ta-intro-file">${TA_IC.film}<span>${intro.has ? esc(intro.name || "интро") : "Интро не загружено, финал соберётся без него"}</span></span>
              <div class="ta-intro-acts">
                <button type="button" class="btn${intro.has ? "" : " primary"}" id="intro-pick">${intro.has ? "Заменить интро" : "Загрузить интро"}</button>
                ${intro.has ? `<button type="button" class="btn ghost" id="intro-clear">Убрать</button>` : ""}
              </div>
            </div>
          </section>
          <section class="ta-card ta-wm-card">
            ${watermarkSectionHtml(titleId, wm)}
          </section>
        </div>
      </div>

      <div class="ta-foot">
        <button type="button" class="btn danger" id="btn-delete-title">Удалить тайтл</button>
        <button type="button" class="btn" data-close>Закрыть</button>
      </div>`;

    loadAvatars(sheet);
    sheet.querySelectorAll("[data-close]").forEach(b => b.addEventListener("click", () => overlay.remove()));

    sheet.querySelectorAll("[data-tpg-report]").forEach(b => b.addEventListener("click", () => openReportDetail(b.dataset.tpgReport)));
    const switchTab = tab => {
      activeTab = tab;
      sheet.querySelectorAll("[data-ta-tab]").forEach(b => b.classList.toggle("on", b.dataset.taTab === tab));
      sheet.querySelectorAll("[data-ta-panel]").forEach(p => { p.hidden = p.dataset.taPanel !== tab; });
      if (tab === "media") window.dispatchEvent(new window.Event("resize"));
    };
    sheet.querySelectorAll("[data-ta-tab]").forEach(b => b.addEventListener("click", () => switchTab(b.dataset.taTab)));

    const runMetaSearch = async () => {
      const q = sheet.querySelector("#meta-search-q").value.trim();
      if (!q) return;
      const box = sheet.querySelector("#meta-candidates");
      box.innerHTML = `<div class="ta-cands-state">Ищу совпадения…</div>`;
      try {
        const res = await apiPost(`/titles/${titleId}/meta/search`, { query: q });
        const candidates = res.candidates || [];
        box.innerHTML = candidates.length ? `<div class="ta-cands-list">${candidates.map(c => `
          <div class="ta-cand">
            ${imgProxy(c.poster_url) ? `<img src="${imgProxy(c.poster_url)}" alt="" class="ta-cand-img">` : `<span class="ta-cand-img is-ph">${TA_IC.film}</span>`}
            <div class="ta-cand-txt">
              <b>${esc(c.name)}</b>
              <span class="ta-cand-src">${esc(c.source)}</span>
            </div>
            <button type="button" class="btn primary sm" data-confirm-candidate data-source="${esc(c.source)}" data-source-id="${esc(c.source_id)}" data-poster="${esc(c.poster_url || "")}">Выбрать</button>
          </div>
        `).join("")}</div>` : `<div class="ta-cands-state">Ничего не найдено</div>`;
        box.querySelectorAll("[data-confirm-candidate]").forEach(btn => {
          btn.addEventListener("click", async () => {
            const { source, sourceId } = btn.dataset;
            btn.disabled = true;
            btn.textContent = "Обновляю…";
            try {
              await apiPost(`/titles/${titleId}/meta/confirm`, { source, source_id: sourceId, poster_url: btn.dataset.poster || null });
              toast("Подтверждено, постер и персонажи обновлены.");
              await render();
            } catch (e) {
              toast(`Не удалось подтвердить: ${e.message}`, "error");
              btn.disabled = false;
              btn.textContent = "Выбрать";
            }
          });
        });
      } catch (e) { box.innerHTML = `<div class="ta-cands-state is-err">Ошибка поиска: ${esc(e.message)}</div>`; }
    };
    sheet.querySelector("#meta-search-btn").addEventListener("click", runMetaSearch);
    sheet.querySelector("#meta-search-q").addEventListener("keydown", ev => {
      if (ev.key === "Enter") { ev.preventDefault(); runMetaSearch(); }
    });

    enhanceSelects(sheet, "select.people-pick, #crew-role-new");
    sheet.querySelectorAll("[data-crew-remove]").forEach(btn => {
      btn.addEventListener("click", async () => {
        try {
          await apiPost(`/titles/${titleId}/crew/remove`, { role: btn.dataset.crewRemove });
          await render();
        } catch (e) { toast(`Не удалось убрать роль: ${e.message}`, "error"); }
      });
    });
    sheet.querySelector("#crew-add").addEventListener("click", async () => {
      const role = sheet.querySelector("#crew-role-new").value;
      const rawUser = sheet.querySelector("#crew-user-new").value;
      const telegram_id = rawUser ? Number(rawUser) : null;
      if (!role) { toast("Выберите роль.", "error"); return; }
      try {
        await apiPost(`/titles/${titleId}/crew`, { role, telegram_id });
        toast("Состав обновлён.");
        await render();
      } catch (e) { toast(`Не удалось назначить: ${e.message}`, "error"); }
    });

    const applyCharFilter = () => {
      const needle = charSearch.trim().toLowerCase();
      let shown = 0;
      let vCount = 0;
      const rowsEl = sheet.querySelectorAll("[data-char]");
      rowsEl.forEach(row => {
        const isV = row.dataset.voiced === "1";
        if (isV) vCount++;
        const matchQ = !needle || (row.dataset.charQ || "").includes(needle);
        const matchF = charFilter === "all"
          || (charFilter === "voiced" && isV)
          || (charFilter === "unvoiced" && !isV);
        const vis = matchQ && matchF;
        row.hidden = !vis;
        if (vis) shown++;
      });
      const total = rowsEl.length;
      const noMatch = sheet.querySelector("#ta-char-no-match");
      if (noMatch) noMatch.hidden = !total || shown > 0;
      const progEl = sheet.querySelector("#ta-char-progress");
      if (progEl) progEl.textContent = `${vCount} / ${total}`;
      const barEl = sheet.querySelector("#ta-char-bar");
      if (barEl) {
        const p = total ? Math.round((vCount / total) * 100) : 0;
        barEl.style.width = `${p}%`;
        barEl.parentElement?.classList.toggle("is-done", p === 100);
      }
      const heroV = sheet.querySelector("#ta-hero-voiced");
      if (heroV) {
        heroV.textContent = voicedText(vCount, total);
      }
      const cfAll = sheet.querySelector("#ta-cf-all");
      const cfUnv = sheet.querySelector("#ta-cf-unv");
      const cfVoi = sheet.querySelector("#ta-cf-voi");
      if (cfAll) cfAll.textContent = String(total);
      if (cfUnv) cfUnv.textContent = String(total - vCount);
      if (cfVoi) cfVoi.textContent = String(vCount);
    };
    applyCharFilter();

    sheet.querySelector("#ta-char-search")?.addEventListener("input", ev => {
      charSearch = ev.target.value;
      applyCharFilter();
    });
    sheet.querySelectorAll("[data-char-filt]").forEach(btn => {
      btn.addEventListener("click", () => {
        charFilter = btn.dataset.charFilt;
        sheet.querySelectorAll("[data-char-filt]").forEach(b => b.classList.toggle("on", b === btn));
        applyCharFilter();
      });
    });

    hydrateVoice(sheet);
    sheet.querySelectorAll("[data-char-listen]").forEach(btn => btn.addEventListener("click", () => {
      const sel = sheet.querySelector(`[data-char-voice="${btn.dataset.charListen}"]`);
      const name = btn.closest("[data-char]")?.querySelector(".ta-char-name")?.textContent?.trim() || "персонажа";
      openVoicePicker({
        users: assignable, selectedId: sel.value, title: `Кто озвучит: ${name}`,
        onPick: id => { if (sel.value !== id) { sel.value = id; sel.dispatchEvent(new window.Event("change")); } },
      });
    }));
    sheet.querySelectorAll("[data-char-voice]").forEach(sel => {
      sel.addEventListener("change", async () => {
        const row = sel.closest("[data-char]");
        const slot = row?.querySelector("[data-voice-slot]");
        retargetVoiceSlot(slot, sel.value);
        try {
          await apiPost(`/titles/${titleId}/characters/${sel.dataset.charVoice}/voice`, { telegram_id: sel.value ? Number(sel.value) : null });
          if (row) {
            const isV = !!sel.value;
            row.dataset.voiced = isV ? "1" : "0";
            row.classList.toggle("is-voiced", isV);
            const selectedText = sel.options[sel.selectedIndex]?.textContent || "";
            const baseName = row.querySelector(".ta-char-name")?.textContent || "";
            const vaText = row.querySelector(".ta-char-va")?.textContent || "";
            row.dataset.charQ = `${baseName} ${vaText} ${isV ? selectedText : ""}`.toLowerCase();
            applyCharFilter();
          }
          toast("Актёр озвучки обновлён.");
        } catch (e) { toast(`Не удалось назначить: ${e.message}`, "error"); }
      });
    });
    sheet.querySelectorAll("[data-char-delete]").forEach(btn => {
      btn.addEventListener("click", async () => {
        if (!await askConfirm("Удалить этого персонажа?")) return;
        try {
          await apiPost(`/titles/${titleId}/characters/delete`, { ids: [parseInt(btn.dataset.charDelete, 10)] });
          await render();
        } catch (e) { toast(`Не удалось удалить: ${e.message}`, "error"); }
      });
    });
    sheet.querySelector("#char-import-ass")?.addEventListener("click", () => importActorsFromAss(titleId, d.characters, assignable, render));
    sheet.querySelector("#char-mark-ass")?.addEventListener("click", () => markAssWithDubbers(d.characters, assignable));
    sheet.querySelector("#char-delete-all")?.addEventListener("click", async () => {
      if (!await askConfirm("Удалить ВСЕХ персонажей тайтла?")) return;
      try {
        await apiPost(`/titles/${titleId}/characters/delete`, { all: true });
        await render();
      } catch (e) { toast(`Не удалось удалить: ${e.message}`, "error"); }
    });

    const addEpisode = async () => {
      const episode_label = sheet.querySelector("#ep-label-new").value.trim();
      const deadline = sheet.querySelector("#ep-deadline-new").value || null;
      if (!episode_label) { toast("Укажите номер или название серии.", "error"); return; }
      try {
        const res = await apiPost(`/titles/${titleId}/episodes`, { episode_label, deadline });
        toast(`Создано отчётов: ${res.created.length}.`);
        await render();
      } catch (e) { toast(`Не удалось создать серию: ${e.message}`, "error"); }
    };
    sheet.querySelector("#ep-add").addEventListener("click", addEpisode);
    sheet.querySelector("#ep-label-new").addEventListener("keydown", ev => {
      if (ev.key === "Enter") { ev.preventDefault(); addEpisode(); }
    });

    wireWatermarkSection(sheet, titleId, wm, render);

    sheet.querySelector("#intro-pick").addEventListener("click", async () => {
      const file = await pickFile("video/*");
      if (!file) return;
      const btn = sheet.querySelector("#intro-pick");
      btn.disabled = true;
      btn.textContent = "Загружаю…";
      try {
        await apiUpload(`/titles/${titleId}/intro`, file, {});
        toast("Интро загружено, оно будет в начале финала.", "success");
        await render();
      } catch (e) {
        toast(`Не удалось загрузить интро: ${e.message}`, "error");
        btn.disabled = false;
        btn.textContent = "Загрузить интро";
      }
    });
    sheet.querySelector("#intro-clear")?.addEventListener("click", async () => {
      if (!await askConfirm("Убрать интро у тайтла? Финал будет собираться без него.")) return;
      try {
        await apiPost(`/titles/${titleId}/intro/delete`, {});
        await render();
      } catch (e) { toast(`Не удалось убрать: ${e.message}`, "error"); }
    });
    sheet.querySelector("#btn-rename-title").addEventListener("click", async () => {
      const name = await askText("Новое название тайтла", d.name);
      if (!name) return;
      try {
        await apiPost(`/titles/${titleId}/rename`, { name });
        toast("Переименовано.");
        await render();
      } catch (e) { toast(`Не удалось переименовать: ${e.message}`, "error"); }
    });
    sheet.querySelector("#btn-delete-title").addEventListener("click", async () => {
      if (!await askConfirm(`Удалить тайтл «${d.name}»? Возможно только если у него нет серий.`)) return;
      try {
        await apiPost(`/titles/${titleId}/delete`, {});
        toast("Тайтл удалён.");
        overlay.remove();
      } catch (e) { toast(`Не удалось удалить: ${e.message}`, "error"); }
    });

    const scrollBox = sheet.querySelector(".ta-detail-scroll");
    if (scrollBox && prevScroll) scrollBox.scrollTop = prevScroll;
  }

  await render();
  if (section === "watermark") {
    const sec = sheet.querySelector("#ta-watermark");
    if (sec) {
      sec.scrollIntoView({ block: "start", behavior: "smooth" });
      sec.animate([{ boxShadow: "0 0 0 2px var(--fire)" }, { boxShadow: "0 0 0 2px transparent" }], { duration: 1600, easing: "ease-out" });
    }
  }
}

// ---------- Actor field of .ass ↔ characters and dubbers ----------

const personName = u => String((u && (u.name || u.username)) || "").trim();

async function readAssFile() {
  const file = await pickFile(".ass,.ssa");
  if (!file) return null;
  const text = decodeSubs(await file.arrayBuffer());
  return { name: file.name, text };
}

async function importActorsFromAss(titleId, characters, users, onDone) {
  const file = await readAssFile();
  if (!file) return;
  const { total, empty, actors } = assActors(file.text);
  if (!total) { toast("В файле нет реплик .ass с полем Actor.", "error"); return; }
  if (!actors.length) { toast("В поле Actor пусто у всех реплик, импортировать нечего.", "error"); return; }
  const plan = planImport(actors, characters, users);
  const overlay = openSheet(`
    <h2>Импорт актёров из «${esc(file.name)}»</h2>
    <div class="no-assignee">Реплик: ${total} · без актёра: ${empty} · разных значений Actor: ${actors.length}</div>
    ${plan.pairs.length ? `<div class="detail-section"><h3>Назначить (${plan.pairs.length})</h3>${plan.pairs.map((p, i) => {
      const cur = p.character.voiced_by && p.character.voiced_by.telegram_id;
      const same = cur && String(cur) === String(p.user.telegram_id);
      return `<label class="mini-row u-ptr"><input type="checkbox" data-pair="${i}" ${same ? "" : "checked"}>
        <span class="name">${esc(p.character.name)}</span>
        <span class="val">→ ${esc(personName(p.user))}${same ? " · уже назначен" : cur ? ` · было: ${esc(p.character.voiced_by.name || "")}` : ""} · ${p.lines} реплик</span></label>`;
    }).join("")}</div>` : `<div class="no-assignee">Пар «персонаж — даббер» не найдено. Ожидается Actor вида «Персонаж (Даббер)», «Персонаж - Даббер» или «Персонаж | Даббер».</div>`}
    ${plan.unknownDubbers.length ? `<div class="detail-section"><h3>Даббер не найден в команде (${plan.unknownDubbers.length})</h3><div class="no-assignee">${plan.unknownDubbers.map(u => esc(u.actor)).join(" · ")}</div></div>` : ""}
    ${plan.unknownCharacters.length ? `<div class="detail-section"><h3>Нет такого персонажа в тайтле (${plan.unknownCharacters.length})</h3><div class="no-assignee">${plan.unknownCharacters.slice(0, 40).map(esc).join(" · ")}${plan.unknownCharacters.length > 40 ? " …" : ""}</div></div>` : ""}
    <div class="sheet-actions">
      <button class="btn" data-close>Отмена</button>
      ${plan.pairs.length ? `<button class="btn primary" id="ass-import-apply">Назначить отмеченных</button>` : ""}
    </div>`, "wide");
  const sheet = overlay.querySelector(".sheet");
  sheet.querySelectorAll("[data-close]").forEach(b => b.addEventListener("click", () => overlay.remove()));
  sheet.querySelector("#ass-import-apply")?.addEventListener("click", async e => {
    const btn = e.currentTarget;
    const chosen = [...sheet.querySelectorAll("[data-pair]:checked")].map(c => plan.pairs[Number(c.dataset.pair)]);
    if (!chosen.length) { toast("Ничего не отмечено.", "error"); return; }
    btn.disabled = true;
    let ok = 0;
    for (const p of chosen) {
      try { await apiPost(`/titles/${titleId}/characters/${p.character.id}/voice`, { telegram_id: Number(p.user.telegram_id) }); ok++; }
      catch (err) { toast(`${p.character.name}: ${err.message}`, "error"); }
    }
    toast(`Назначено дабберов: ${ok} из ${chosen.length}.`, ok ? "success" : "error");
    overlay.remove();
    if (ok) await onDone();
  });
}

/** file: {name, text} or null to pick one; attach(name, text): optional "attach to report" action. */
export async function markAssWithDubbers(characters, users, file = null, attach = null) {
  file = file || await readAssFile();
  if (!file) return;
  const byTid = new Map(users.map(u => [String(u.telegram_id), u]));
  const named = characters.map(c => {
    if (!c.voiced_by) return c;
    const u = byTid.get(String(c.voiced_by.telegram_id));
    return { ...c, voiced_by: { ...c.voiced_by, name: personName(u) || c.voiced_by.name } };
  });
  let mode = "both";
  const overlay = openSheet(`<h2>Разметить «${esc(file.name)}» дабберами</h2><div id="ass-mark-body"></div>`, "wide");
  const sheet = overlay.querySelector(".sheet");
  const paint = () => {
    const r = applyDubbers(file.text, named, mode);
    sheet.querySelector("#ass-mark-body").innerHTML = `
      <div class="detail-section">
        <label class="mini-row u-ptr"><input type="radio" name="ass-mode" value="both" ${mode === "both" ? "checked" : ""}> <span class="name">Персонаж (Даббер)</span></label>
        <label class="mini-row u-ptr"><input type="radio" name="ass-mode" value="dubber" ${mode === "dubber" ? "checked" : ""}> <span class="name">Только даббер</span></label>
      </div>
      <div class="detail-section"><h3>Что получится</h3>
        <div class="mini-row"><span class="name">Реплик размечено</span><span class="val">${r.changed}</span></div>
        <div class="mini-row"><span class="name">Реплик без персонажа в Actor</span><span class="val">${r.noActor}</span></div>
        ${r.unvoiced.length ? `<div class="mini-row"><span class="name">Персонажам не назначен даббер</span><span class="val">${r.unvoiced.map(esc).join(", ")}</span></div>` : ""}
        ${r.unknownActors.length ? `<div class="mini-row"><span class="name">Нет в тайтле</span><span class="val">${r.unknownActors.slice(0, 30).map(esc).join(", ")}${r.unknownActors.length > 30 ? " …" : ""}</span></div>` : ""}
      </div>
      <div class="sheet-actions">
        <button class="btn" data-close>Отмена</button>
        <button class="btn${attach ? "" : " primary"}" id="ass-mark-save" ${r.changed ? "" : "disabled"}>Сохранить копию…</button>
        ${attach ? `<button class="btn primary" id="ass-mark-attach" ${r.changed ? "" : "disabled"}>Прикрепить к отчёту</button>` : ""}
      </div>`;
    sheet.querySelectorAll('[name="ass-mode"]').forEach(i => i.addEventListener("change", () => { mode = i.value; paint(); }));
    sheet.querySelectorAll("[data-close]").forEach(b => b.addEventListener("click", () => overlay.remove()));
    sheet.querySelector("#ass-mark-save").addEventListener("click", async () => {
      const stem = file.name.replace(/\.(ass|ssa)$/i, "");
      const out = await pickOutputFile(`${stem}.dubbers.ass`, [{ name: "Субтитры", extensions: ["ass"] }]);
      if (!out) return;
      try {
        await invoke("write_text_file", { path: out, content: r.text });
        toast(`Сохранено: размечено ${r.changed} реплик.`, "success");
        overlay.remove();
      } catch (err) { toast(`Не удалось сохранить: ${err.message || err}`, "error"); }
    });
    sheet.querySelector("#ass-mark-attach")?.addEventListener("click", async e => {
      const btn = e.currentTarget;
      btn.disabled = true;
      const stem = file.name.replace(/\.(ass|ssa)$/i, "");
      try {
        await attach(`${stem}.dubbers.ass`, r.text);
        toast(`Прикреплено к отчёту: размечено ${r.changed} реплик.`, "success");
        overlay.remove();
      } catch (err) { toast(`Не удалось прикрепить: ${err.message || err}`, "error"); btn.disabled = false; }
    });
  };
  paint();
}

/**
 * Window with dialogue lines per dubber, character art behind each tile.
 * file: {name, text}; post(text): optional "post to notes" action, gets a tally note ("Имя - 12, ...").
 */
/**
 * tally (optional): the latest tally note of this episode, { author, when, rows: [{ name, n, telegram_id }] },
 * telegram_id resolved by the caller (roster). Differences are listed with each person's numbered lines,
 * so whoever counted by hand can see where their count drifted.
 */
function fmtSpeechDur(sec) {
  const s = Math.round(sec || 0);
  if (s <= 0) return "";
  if (s < 60) return `~${s} с`;
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return rem >= 15 ? `~${m}м ${rem}с` : `~${m} мин`;
}

function dlIssuesHtml(issues, r) {
  const n = secs => secs.toFixed(1).replace(".", ",");
  const role = (l, p) => (p.characters.find(c => (c.actors || []).includes(l.actor)) || {}).name || l.actor;
  const jump = (l, p) => `data-dl-jump="${l.lineNo}" data-dl-who="${esc(p.telegram_id)}"`;
  const clash = issues.overlaps.filter(x => !x.same), timing = issues.overlaps.filter(x => x.same);
  const rows = [
    ...r.typos.map(t => `<div class="dl-iss-row"><b>Опечатка в нике</b><span>«${esc(t.nick)}» похоже на «${esc(t.right)}», ${t.lines} ${plural(t.lines, "реплика засчитана", "реплики засчитаны", "реплик засчитано")}: ${esc(t.person)}</span></div>`),
    ...issues.split.map(v => `<div class="dl-iss-row"><b>${esc(v.name)}: ${v.by.length} ${plural(v.by.length, "голос", "голоса", "голосов")}</b><span>${v.by.map(x => `${esc(x.person.name)} ${x.lines}`).join(", ")}</span></div>`),
    ...clash.map(x => `<button type="button" class="dl-iss-row" ${jump(x.a, x.person)}><b>${esc(x.a.start)} · ${esc(x.person.name)}</b><span>${esc(role(x.a, x.person))} и ${esc(role(x.b, x.person))} говорят одновременно ${n(x.secs)} с, нужны два дубля</span></button>`),
  ];
  const soft = [
    ...timing.map(x => `<button type="button" class="dl-iss-row" ${jump(x.a, x.person)}><b>${esc(x.a.start)} · ${esc(role(x.a, x.person))}</b><span>две реплики одной роли накладываются на ${n(x.secs)} с</span></button>`),
    ...issues.fast.slice(0, 12).map(x => `<button type="button" class="dl-iss-row" ${jump(x.line, x.person)}><b>${esc(x.line.start)} · ${esc(x.person.name)}</b><span>быстрый текст, ${Math.round(x.cps)} ${plural(Math.round(x.cps), "буква", "буквы", "букв")} в секунду: «${esc(x.line.text)}»</span></button>`),
  ];
  if (!rows.length && !soft.length) return "";
  return `${rows.length ? `<section class="dl-sec dl-iss"><div class="ar-label">Проверьте в росписи <span class="dl-sec-n">${rows.length}</span></div>${rows.join("")}</section>` : ""}
    ${soft.length ? `<details class="dl-sec dl-skip dl-iss"${rows.length || soft.length > 6 ? "" : " open"}><summary class="ar-label">Тайминг <span class="dl-sec-n">${soft.length}</span></summary>${soft.join("")}</details>` : ""}`;
}

export function showDubberLines(characters, users, file, post = null, aliases = {}, tally = null) {
  const r = countDubberLines(file.text, characters, users, aliases);
  const timed = assTimedLines(file.text);
  const issues = rollIssues(r, timed, characters);
  const clash = new Map(issues.overlaps.flatMap(x => [[x.a.lineNo, x], [x.b.lineNo, x]]));
  const quick = new Set(issues.fast.map(x => x.line.lineNo));
  const castFor = new Map(issues.recast.map(x => [x.id, x.cast]));
  const counted = r.total - r.signs - r.empty;
  const voiced = r.total - r.signs;
  const max = Math.max(1, ...r.people.map(p => p.lines));
  const share = n => { const v = counted ? n / counted * 100 : 0; return v > 0 && v < 1 ? "<1%" : `${Math.round(v)}%`; };
  const team = new Set((users || []).map(u => String(u.telegram_id)));
  const totalDur = r.dur;
  const partners = p => r.groups.filter(g => g.members.some(m => m.telegram_id === p.telegram_id))
    .map(g => `с ${g.members.filter(m => m.telegram_id !== p.telegram_id).map(m => m.name || "?").join(", ")}: ${g.lines}`);
  const roleArt = c => (c && c.image_url && !c.image_url.includes("/missing") ? imgProxy(c.image_url) : "");
  const face = (c, k) => `<i class="dl-face" style="--k:${k};background-image:url('${esc(roleArt(c))}')" title="${esc(c.name)}"></i>`;
  const rowHtml = (key, e, { who, title, sub, faces = "", chips = "" }) => {
    const durTxt = fmtSpeechDur(e.dur);
    return `<article class="dl-row" data-dl-row="${key}" style="--f:${(e.lines / max).toFixed(3)}">
      <button type="button" class="dl-row-h" data-dl-pick="${key}" aria-expanded="false">
        ${who}
        <span class="dl-row-t"><b>${esc(title)}</b><small>${sub}</small></span>
        <span class="dl-row-chips">${chips}</span>
        <span class="dl-faces">${faces}</span>
        <span class="dl-row-n"><b>${e.lines}</b><small>${share(e.lines)}${durTxt ? ` · ${durTxt}` : ""}</small></span>
        <svg class="dl-row-c" viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9.5 6 6 6-6"/></svg>
      </button>
      <div class="dl-row-b" hidden></div>
    </article>`;
  };
  const personRow = (p, idx) => {
    const arts = p.characters.filter(roleArt);
    const named = p.characters.slice(0, 3).map(c => esc(c.name)).join(", ");
    return rowHtml(`p:${idx}`, p, {
      who: dlAvatar(p.telegram_id, p.name),
      title: p.name || "без имени",
      sub: p.characters.length ? `${named}${p.characters.length > 3 ? ` и ещё ${p.characters.length - 3}` : ""}` : p.joint ? "только вместе с другими" : "без роли",
      faces: arts.slice(0, 4).map(face).join("") + (arts.length > 4 ? `<i class="dl-face more" style="--k:4">+${arts.length - 4}</i>` : ""),
      chips: (team.has(p.telegram_id) ? "" : `<span class="dl-chip dim" title="В Actor указан человек, которого нет в команде">не в команде</span>`)
        + (p.joint ? `<span class="dl-chip" title="${esc(`Уже в счёте, вместе ${partners(p).join(" · ")}`)}">из них ${p.joint} вместе</span>` : ""),
    });
  };
  const unknownLines = r.unknown.reduce((a, u) => a + u.lines, 0);
  const noteName = n => String(n || "").replace(/[,;/&+\-–—]/g, " ").replace(/\s+/g, " ").trim();
  const note = r.people.map(p => `${noteName(p.name)} - ${p.lines}`).join(", ");
  const emptyText = !r.total
    ? "В файле нет ни одной строки с репликами (Dialogue). Похоже, это не субтитры или файл пустой."
    : !counted && (r.signs || /надпис|sign/i.test(file.name))
      ? `Это файл надписей: в нём ${r.signs || r.total} ${plural(r.signs || r.total, "надпись", "надписи", "надписей")} и ни одной реплики для озвучки. Реплики считаются по файлу росписи: обычно он называется «… - Роли.ass» или «… - Роспись.ass».`
      : !counted
        ? `У всех ${r.empty} ${plural(r.empty, "строки", "строк", "строк")} пустое поле Actor (Name), неизвестно, кто их озвучивает. Распишите роли в Aegisub: в поле Actor укажите «Даббер - Персонаж».`
        : `Не узнали, кто озвучивает: ${unknownLines} ${plural(unknownLines, "реплика", "реплики", "реплик")} без знакомых имён. В поле Actor пишут «Даббер - Персонаж», «Персонаж (Даббер)» или только персонажа, если в тайтле ему назначен даббер. Ники, которых нет в команде, можно привязать к людям в заметке с подсчётом.`;
  const any = r.people.length;
  const stylesTip = (r.styles || []).map(s => `${s.name}: ${s.lines}`).join(" · ");
  const stats = any || unknownLines ? `<div class="dl-stats">
      <span class="dl-stat"><b>${voiced}</b> ${plural(voiced, "реплика", "реплики", "реплик")}</span>
      <span class="dl-stat"><b>${r.people.length}</b> ${plural(r.people.length, "даббер", "даббера", "дабберов")}</span>
      ${totalDur > 0 ? `<span class="dl-stat dim" title="Суммарная длительность реплик по таймингам">${fmtSpeechDur(totalDur)}</span>` : ""}
      ${r.styles && r.styles.length ? `<span class="dl-stat dim" title="${esc(stylesTip)}"><b>${r.styles.length}</b> ${plural(r.styles.length, "стиль", "стиля", "стилей")}</span>` : ""}
      ${r.joint ? `<span class="dl-stat" title="Общие реплики посчитаны каждому, кто их говорит"><b>${r.joint}</b> вместе</span>` : ""}
      ${r.signs ? `<span class="dl-stat dim"><b>${r.signs}</b> ${plural(r.signs, "надпись", "надписи", "надписей")}</span>` : ""}
      ${r.nonSpeech ? `<span class="dl-stat dim" title="Рисунки (\\p1), FX/караоке и пустые строки без текста"><b>${r.nonSpeech}</b> служебн.</span>` : ""}
      ${r.empty ? `<span class="dl-stat warn"><b>${r.empty}</b> без Actor</span>` : ""}
      ${unknownLines ? `<span class="dl-stat bad"><b>${unknownLines}</b> не узнали</span>` : ""}
    </div>` : "";
  const check = compareTally(r, tally, timed);
  const okHtml = check && check.same ? `<div class="dl-ok">${DL_OK_ICON}<span>Совпадает с заметкой${tally.author ? ` ${esc(tally.author)}` : ""}${tally.when ? ` · ${esc(tally.when)}` : ""}</span></div>` : "";
  const lostText = check && check.lost ? `первую строку файла (${esc(check.lost.name)}, ${esc(check.lost.line.start)}: «${esc(check.lost.line.text)}»)` : "";
  const firstOnlyHtml = check && check.firstOnly ? `<div class="dl-ok">${DL_OK_ICON}<span>По файлу ${check.fileSum}, в заметке${tally.author ? ` ${esc(tally.author)}` : ""} ${check.noteSum}. Всё сходится, если не считать ${lostText}: внешние счётчики её теряют.</span></div>` : "";
  const checkHtml = check && !check.same && !check.firstOnly ? tallyCheckHtml(check, tally, timed) : "";
  const unknownHtml = r.unknown.length || r.partial.length ? `<section class="dl-sec">
      <div class="ar-label">Не узнали <span class="dl-sec-n">${unknownLines}</span></div>
      <div class="dl-unk">${r.unknown.slice(0, 60).map(u => `<div class="dl-unk-row"><span class="dl-unk-a">${esc(u.actor)}</span><span class="dl-unk-n">${u.lines}</span>
        <small>${u.reason === "unvoiced" ? `персонажу «${esc(u.character)}» не назначен даббер` : u.reason === "nodub" ? "указана только роль, без даббера" : "нет такого даббера или персонажа"}</small></div>`).join("")}
        ${r.partial.map(u => `<div class="dl-unk-row part"><span class="dl-unk-a">${esc(u.actor)}</span><span class="dl-unk-n">${u.lines}</span><small>из «${esc(u.of)}» (сама реплика засчитана)</small></div>`).join("")}
      </div>
      <div class="dl-sec-hint">Ники, которых нет в команде, привязываются к людям в заметке с подсчётом.</div>
    </section>` : "";
  const skipped = assSkippedLines(file.text, r.unknown);
  const WHY = { empty: "без Actor", sign: "надпись", unknown: "не узнали", unvoiced: "нет даббера", nodub: "нет даббера" };
  const skippedHtml = skipped.length ? `<details class="dl-sec dl-skip"${skipped.length <= 8 ? " open" : ""}>
      <summary class="ar-label">Не в счёте <span class="dl-sec-n">${skipped.length}</span></summary>
      <div class="dl-skip-list">${skipped.slice(0, 200).map(x => `<div class="dl-skip-row ${x.reason}">
        <button type="button" class="dl-tc" data-tc="${esc(x.start)}">${esc(x.start)}</button><span class="dl-skip-why">${WHY[x.reason]}${x.actor && x.reason !== "empty" ? ` · ${esc(x.actor)}` : ""}</span>
        <span class="dl-skip-txt">${esc(x.text) || "—"}</span></div>`).join("")}${skipped.length > 200 ? `<div class="no-assignee">и ещё ${skipped.length - 200}</div>` : ""}</div>
    </details>` : "";
  const defaultSide = checkHtml + dlIssuesHtml(issues, r) + unknownHtml + skippedHtml;
  const overlay = openSheet(`<div class="dl-head"><h2>Реплики <small class="ad-h-sub">${esc(file.name)}</small></h2><button type="button" class="icon-btn" data-close aria-label="Закрыть">✕</button></div>
    <div class="dl-grid${defaultSide ? "" : " solo"}" id="dl-grid">
      <div class="dl-main">
        ${stats}
        ${okHtml}${firstOnlyHtml}
        ${any ? `<div class="dl-rows">${r.people.map(personRow).join("")}</div>` : `<div class="no-assignee">${emptyText}</div>`}
      </div>
      <aside class="dl-side" id="dl-side"${defaultSide ? "" : " hidden"}>${defaultSide}</aside>
    </div>
    <div class="sheet-actions">
      ${any ? `<button class="btn dl-copy-btn" id="dl-copy">Скопировать роспись</button>` : ""}
      <button class="btn" data-close>Закрыть</button>
      ${post && r.people.length >= 2 ? `<button class="btn primary" id="dl-post">Опубликовать в заметки</button>` : ""}
    </div>`, "wide");
  overlay.classList.add("ta-overlay");
  const sheet = overlay.querySelector(".sheet");
  sheet.classList.add("dl-sheet");
  if (defaultSide) sheet.classList.add("dl-wide");
  const mainEl = sheet.querySelector(".dl-main");
  const sideEl = sheet.querySelector("#dl-side");
  let opened = "";

  const sift = box => {
    const list = box.querySelector(".dl-skip-list");
    if (!list) return;
    const q = (box.querySelector("[data-dl-search]")?.value || "").trim().toLowerCase(), role = list.dataset.roleFilter || "";
    list.querySelectorAll(".dl-skip-row").forEach(x => { x.hidden = (!!role && x.dataset.role !== role) || (!!q && !x.textContent.toLowerCase().includes(q)); });
  };
  sheet.addEventListener("input", e => {
    const box = e.target.matches("[data-dl-search]") && e.target.closest(".dl-dp-all, .dl-row-b");
    if (box) sift(box);
  });

  const fill = (key, body) => {
    const entry = r.people[Number(key.split(":")[1])], shared = new Set(entry.jointActors);
    const roleOf = new Map((entry.characters || []).flatMap((c, k) => (c.actors || []).map(a => [a, k])));
    const own = new Set(entry.actors || []), lines = timed.filter(l => own.has(l.actor)), roles = entry.characters || [];
    const mark = l => (clash.has(l.lineNo) ? `<i class="dl-tag">${clash.get(l.lineNo).same ? "накладка" : "два дубля"}</i>` : "") + (quick.has(l.lineNo) ? `<i class="dl-tag soft">быстро</i>` : "") + (shared.has(l.actor) ? `<i class="dl-tag soft" title="${esc(l.actor)}">вместе</i>` : "");
    const pill = (c, k) => {
      const art = roleArt(c), cast = castFor.get(c.id);
      return `<button type="button" class="dl-role${art ? "" : " bare"}" data-dl-role="${k}"${cast ? ` title="По составу тайтла роль за ${esc(cast)}"` : ""}>${art ? `<i style="background-image:url('${esc(art)}')"></i>` : ""}<span>${esc(c.name)}${cast ? `<small>вместо ${esc(cast)}</small>` : ""}</span><b>${c.lines}</b></button>`;
    };
    body.innerHTML = `<div class="dl-row-in">
        ${roles.length > 1 || roles.some(c => castFor.has(c.id)) ? `<div class="dl-roles">${roles.map(pill).join("")}</div>` : ""}
        ${lines.length > 10 ? `<input type="search" class="field-input dl-search" data-dl-search placeholder="Поиск по репликам…" aria-label="Поиск по репликам">` : ""}
        <div class="dl-skip-list">${lines.map((l, n) => `<div class="dl-skip-row dl-say" data-role="${roleOf.has(l.actor) ? roleOf.get(l.actor) : ""}" data-line="${l.lineNo}"><span class="dl-skip-n">${n + 1}</span><button type="button" class="dl-tc" data-tc="${esc(l.start)}" title="Скопировать таймкод">${esc(l.start)}</button><span class="dl-skip-txt">${esc(l.text) || "—"}${mark(l)}</span>${roles.length > 1 && roleOf.has(l.actor) ? `<small>${esc(roles[roleOf.get(l.actor)].name)}</small>` : ""}</div>`).join("")}</div>
      </div>`;
  };
  const slide = (body, show) => {
    body.getAnimations().forEach(a => a.cancel());
    body.hidden = false;
    if (still()) { body.hidden = !show; return; }
    const h = body.offsetHeight, from = { height: "0px", opacity: 0 }, to = { height: `${h}px`, opacity: 1 };
    const a = body.animate(show ? [from, to] : [to, from], { duration: show ? 300 : 200, easing: "cubic-bezier(.25,.9,.3,1)" });
    a.finished.then(() => { if (!show) body.hidden = true; }, () => {});
  };
  const openRow = (key, focus = 0) => {
    const at = k => sheet.querySelector(`[data-dl-row="${k}"]`);
    const set = (k, on) => {
      const el = at(k), body = el.querySelector(".dl-row-b");
      el.classList.toggle("on", on);
      el.querySelector(".dl-row-h").setAttribute("aria-expanded", String(on));
      if (on && !body.firstChild) fill(k, body);
      slide(body, on);
    };
    const same = opened === key;
    if (opened && !(same && focus)) set(opened, false);
    if (same && !focus) { opened = ""; return; }
    if (!same) set(key, true);
    opened = key;
    const el = at(key), list = el.querySelector(".dl-skip-list"), spot = focus && el.querySelector(`[data-line="${focus}"]`);
    el.querySelectorAll(".spot").forEach(x => x.classList.remove("spot"));
    if (spot) {
      if (list.dataset.roleFilter) { delete list.dataset.roleFilter; el.querySelectorAll(".dl-role.on").forEach(x => x.classList.remove("on")); }
      const find = el.querySelector("[data-dl-search]");
      if (find) find.value = "";
      sift(el.querySelector(".dl-row-b"));
      spot.classList.add("spot");
      list.scrollTop = spot.offsetTop - list.clientHeight / 2;
    }
    setTimeout(() => { if (el.isConnected) el.scrollIntoView({ block: "nearest", behavior: still() ? "auto" : "smooth" }); }, still() ? 0 : 310);
  };

  mainEl.addEventListener("click", e => {
    const head = e.target.closest("[data-dl-pick]");
    if (head) { openRow(head.dataset.dlPick); return; }
    const role = e.target.closest("[data-dl-role]");
    if (!role) return;
    const box = role.closest(".dl-row-b"), on = !role.classList.contains("on");
    box.querySelectorAll(".dl-role").forEach(x => x.classList.toggle("on", x === role && on));
    box.querySelector(".dl-skip-list").dataset.roleFilter = on ? role.dataset.dlRole : "";
    sift(box);
  });
  sideEl.addEventListener("click", e => {
    const go = e.target.closest("[data-dl-jump]");
    if (go) openRow(`p:${r.people.findIndex(p => p.telegram_id === go.dataset.dlWho)}`, Number(go.dataset.dlJump));
  });
  sheet.querySelectorAll("[data-close]").forEach(b => b.addEventListener("click", () => overlay.remove()));
  sheet.querySelector("#dl-copy")?.addEventListener("click", async e => {
    const btn = e.currentTarget;
    if (btn.classList.contains("pd-ok")) return;
    try { await navigator.clipboard.writeText(note); }
    catch (_) { toast("Не удалось скопировать.", "error"); return; }
    await pressDone(btn, "Скопировано", 1300);
    btn.classList.remove("pd-ok");
    btn.style.minWidth = "";
    btn.textContent = "Скопировать роспись";
  });
  sheet.addEventListener("click", async e => {
    const tc = e.target.closest("[data-tc]");
    if (!tc || !tc.dataset.tc) return;
    try { await navigator.clipboard.writeText(tc.dataset.tc); toast(`Таймкод ${tc.dataset.tc} скопирован.`, "success"); }
    catch (_) { toast("Не удалось скопировать таймкод.", "error"); }
  });
  sheet.querySelector("#dl-post")?.addEventListener("click", async e => {
    const btn = e.currentTarget;
    btn.disabled = true;
    try {
      const result = await post(note);
      if (result === "cancelled") { btn.disabled = false; return; }
      if (result !== "same") toast(result === "replaced" ? "Подсчёт в заметках обновлён." : "Подсчёт реплик добавлен в заметки.", "success");
      overlay.remove();
    }
    catch (err) { toast(`Не удалось добавить заметку: ${err.message || err}`, "error"); btn.disabled = false; }
  });
  return overlay;
}

const DL_OK_ICON = `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>`;
const dlAvatar = (id, name) => `<span class="avatar-bubble" ${String(id).startsWith("name:") ? "" : `data-avatar-for="${esc(id)}"`}>${esc((name || "?").slice(0, 1).toUpperCase())}</span>`;
const dlSigned = d => (d > 0 ? `+${d}` : `${d}`);

function dlGuessCtx(ctx) {
  if (!ctx || !ctx.text) return "";
  const short = String(ctx.actor || "").includes(" - ") ? String(ctx.actor).split(" - ").slice(1).join(" - ").trim() : String(ctx.actor || "").trim();
  const lead = ctx.kind === "overlap"
    ? `перехлёст${short ? ` с ${short}` : ""} (${ctx.start})`
    : ctx.kind === "cont_mid" || ctx.kind === "cont"
      ? `после ${ctx.start}`
      : `рядом ${ctx.start}`;
  const full = `${lead}: «${ctx.text}»`;
  return `<span class="dl-guess-ctx" title="${esc(full)}">${esc(lead)}: «${esc(ctx.text)}»</span>`;
}

function tallyCheckHtml(c, tally, timed) {
  const who = [tally.author, tally.when].filter(Boolean).map(esc).join(" · ");
  const delta = c.fileSum - c.noteSum;
  const person = x => {
    const own = new Set(x.actors);
    const lines = timed.filter(l => own.has(l.actor));
    const picked = new Set((x.candidates || []).map(cd => cd.line));
    const guess = x.candidates && x.candidates.length ? `<div class="dl-guess">
        <div class="dl-guess-h">${x.sure ? "Скорее всего пропущено" : "Возможно, пропущено"}</div>
        ${x.candidates.map((cd, k) => `<button type="button" class="dl-guess-row${x.sure && k < x.d ? " top" : ""}" data-tc="${esc(cd.line.start)}" title="Скопировать таймкод">
          <b>${esc(cd.line.start)}</b><span class="dl-guess-txt">«${esc(cd.line.text) || "—"}»</span><small>${cd.why.map(w => `<i>${esc(w)}</i>`).join("")}</small>${dlGuessCtx(cd.ctx)}</button>`).join("")}
      </div>` : "";
    const hint = x.hint ? `<div class="dl-dp-hint">${esc(x.hint)}</div>` : "";
    return `<details class="dl-dp"${guess || hint ? " open" : ""}>
      <summary>${dlAvatar(x.p.telegram_id, x.p.name)}<b>${esc(x.p.name || "?")}</b><span class="dl-dp-n">${x.was} → ${x.now}</span><span class="dl-delta">${dlSigned(x.now - x.was)}</span></summary>
      ${hint}${guess}
      <details class="dl-dp-all">
        <summary>Все реплики по порядку · ${lines.length}</summary>
        <input type="search" class="field-input dl-search" data-dl-search placeholder="Фильтр по тексту…" aria-label="Фильтр по тексту">
        <div class="dl-skip-list">${lines.map((l, i) => `<div class="dl-skip-row${picked.has(l) ? " sus" : ""}"><span class="dl-skip-n">${i + 1}</span><button type="button" class="dl-tc" data-tc="${esc(l.start)}">${esc(l.start)}</button><span class="dl-skip-txt" title="${esc(l.text)}">${esc(l.text) || "—"}</span></div>`).join("")}</div>
      </details>
    </details>`;
  };
  const row = (name, text) => `<div class="dl-dp-row"><b>${esc(name)}</b><span>${text}</span></div>`;
  return `<section class="dl-sec dl-check">
    <div class="ar-label">Сверка с заметкой${who ? ` <span class="dl-sec-who">${who}</span>` : ""}</div>
    <div class="dl-check-sum">
      <span><small>в заметке</small><b>${c.noteSum}</b></span>
      <i>→</i>
      <span><small>по файлу</small><b>${c.fileSum}</b></span>
      ${delta ? `<span class="dl-delta">${dlSigned(delta)}</span>` : ""}
    </div>
    ${c.apart ? `<div class="dl-sec-hint">В заметке общие реплики записаны отдельной строкой «вместе», сравниваю так же.</div>` : ""}
    ${c.lost ? `<div class="dl-sec-hint">Заметка потеряла первую строку файла: ${esc(c.lost.name)}, ${esc(c.lost.line.start)}, «${esc(c.lost.line.text)}». Ниже то, что ещё не сходится.</div>` : ""}
    ${c.diffs.map(person).join("")}
    ${c.groupDiffs.map(g => row(`${g.name} вместе`, `в заметке ${g.was} → по файлу ${g.now}`)).join("")}
    ${c.extra.map(x => row(x.p.name, `нет в заметке, по файлу ${x.now}`)).join("")}
    ${c.absent.map(x => row(x.name, `в заметке ${x.n}, в файле реплик нет`)).join("")}
    ${c.unmatched.length ? row("В заметке не узнали", c.unmatched.map(x => `${esc(x.name)} — ${x.n}`).join(", ")) : ""}
    <div class="dl-sec-hint">Номера идут по порядку реплик человека в файле. Таймкод копируется по клику.</div>
  </section>`;
}
