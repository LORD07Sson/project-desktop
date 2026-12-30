import { state } from "./state.js";
import { openSheet, apiGet } from "./api.js";
import { $, esc } from "./utils.js";
import { switchTab, tabAllowed } from "./tabs.js";
import { openReportDetail } from "./report-detail.js";
import { recentReports, pruneRecentReports } from "./recent-reports.js";
import { parseProjectLink } from "./deeplink-core.js";
import { openAwardCollection } from "./award-cards.js";
import { toggleLofi } from "./lofi.js";
import { openTitleDetail } from "./titles.js";
import { openUserProfile } from "./profile.js";
import { loadAssignable } from "./titles-admin.js";

const ACTIONS = [
  { group: "Разделы", tab: "queue", label: "Моя очередь", icon: "☑", sub: "мои серии и сроки", kw: "queue задачи" },
  { group: "Разделы", tab: "overview", label: "Обзор", icon: "📊", kw: "overview главная" },
  { group: "Разделы", tab: "list", label: "Список", icon: "📋", sub: "все отчёты", kw: "list reports" },
  { group: "Разделы", tab: "board", label: "Доска", icon: "🗂", sub: "канбан", kw: "board kanban" },
  { group: "Разделы", tab: "titles", label: "Тайтлы", icon: "🗳️", sub: "сезоны и голосование", kw: "titles аниме" },
  { group: "Разделы", tab: "calendar", label: "Календарь", icon: "📅", sub: "сроки и эфиры", kw: "calendar" },
  { group: "Разделы", tab: "messages", label: "Сообщения", icon: "💬", kw: "messages чат" },
  { group: "Разделы", tab: "feed", label: "Лента", icon: "🕘", sub: "журнал изменений", kw: "feed журнал" },
  { group: "Разделы", tab: "nyaa", label: "Nyaa", icon: "🧲", sub: "раздачи и торренты", kw: "nyaa torrent торрент" },
  { group: "Разделы", tab: "a365", label: "Заливка", icon: "☁", sub: "Anime 365 · Kodik", kw: "a365 kodik кодик заливка" },
  { group: "Разделы", tab: "analytics", label: "Аналитика", icon: "📈", sub: "кого ждут серии, активность, голоса", kw: "analytics команда долги активность" },
  { group: "Разделы", tab: "team", label: "Команда", icon: "👥", kw: "team люди участники" },
  { group: "Разделы", tab: "services", label: "Сервисы", icon: "🛰", sub: "статус и сервер", kw: "services сервер" },
  { group: "Разделы", tab: "parser", label: "Парсер", icon: "⬇", sub: "загрузки и ссылки", kw: "parser парсер" },
  { group: "Разделы", tab: "luatools", label: "LuaProject", icon: "🎮", sub: "библиотека и моды", kw: "luatools игры steam" },
  { group: "Разделы", tab: "profile", label: "Я", icon: "👤", sub: "мой профиль", kw: "profile профиль" },
  { group: "Действия", label: "Коллекция наград", icon: "🏅", sub: "карточки достижений", kw: "awards награды", run: () => openAwardCollection() },
  { group: "Действия", label: "Смотреть", icon: "▶", sub: "плеер", kw: "watch player кино", run: () => $("#open-watch")?.click() },
  { group: "Действия", label: "Lofi-радио: играть / пауза", icon: "📻", kw: "lofi radio музыка", run: () => toggleLofi() },
  { group: "Действия", label: "Горячие клавиши", icon: "⌨", sub: "?", kw: "shortcuts клавиши", run: () => $("#open-shortcuts")?.click() },
  { group: "Действия", label: "Настройки", icon: "⚙️", kw: "settings параметры тема", run: () => $("#open-settings")?.click() },
  { group: "Действия", label: "Обновить", icon: "↻", kw: "refresh reload", run: () => $("#refresh-btn")?.click() },
];

let titlesCache = { at: 0, list: [] };
async function loadTitlesIndex() {
  if (Date.now() - titlesCache.at < 180_000 && titlesCache.list.length) return titlesCache.list;
  try {
    const { seasons = [] } = await apiGet("/public/seasons");
    const active = seasons.find(s => s.is_active) || seasons[0];
    if (!active) return titlesCache.list;
    const { titles = [] } = await apiGet(`/public/seasons/${active.id}/titles`);
    titlesCache = { at: Date.now(), list: titles.map(t => ({ id: t.id, name: t.name || "", season: active.name || "" })) };
  } catch (_) { }
  return titlesCache.list;
}

function markMatch(text, q) {
  const s = String(text || "");
  if (!q) return esc(s);
  const idx = s.toLowerCase().indexOf(q.toLowerCase());
  if (idx < 0) return esc(s);
  return `${esc(s.slice(0, idx))}<mark>${esc(s.slice(idx, idx + q.length))}</mark>${esc(s.slice(idx + q.length))}`;
}

function allowedActions() {
  return ACTIONS.filter(a => !a.tab || tabAllowed(a.tab)).map(a => ({
    group: a.group,
    label: a.label,
    icon: a.icon,
    sub: a.sub || "",
    kw: a.kw || "",
    run: a.run || (() => switchTab(a.tab)),
  }));
}

let searchDebounce = null;

export function openPalette() {
  const overlay = openSheet(`
    <div class="cmdk-input-row">
      <span class="cmdk-ic">🔎</span>
      <input id="cmdk-input" placeholder="Перейти, найти отчёт, тайтл, человека…" autocomplete="off">
      <span class="cmdk-spin" id="cmdk-spin" aria-hidden="true"></span>
      <button type="button" class="cmdk-clear" id="cmdk-clear" aria-label="Очистить" hidden>×</button>
    </div>
    <div id="cmdk-list" class="cmdk-list"></div>
    <div class="cmdk-foot"><span><kbd>↑</kbd><kbd>↓</kbd> выбор</span><span><kbd>Enter</kbd> открыть</span><span><kbd>Esc</kbd> закрыть</span></div>
  `);
  overlay.classList.add("cmdk-overlay");
  const input = overlay.querySelector("#cmdk-input");
  const list = overlay.querySelector("#cmdk-list");
  const spin = overlay.querySelector("#cmdk-spin");
  const clearBtn = overlay.querySelector("#cmdk-clear");
  const acts = allowedActions();
  let items = [];
  let selected = 0;
  let peopleList = [];
  let titlesList = [];

  overlay.addEventListener("sheet-dismissed", () => clearTimeout(searchDebounce));

  function renderList() {
    const q = input.value.trim();
    if (!items.length) {
      list.innerHTML = `<div class="cmdk-empty">Ничего не найдено</div>`;
      return;
    }
    let lastGroup = "";
    list.innerHTML = items.map((it, i) => {
      const hdr = it.group && it.group !== lastGroup ? `<div class="cmdk-group">${esc(it.group)}</div>` : "";
      lastGroup = it.group || lastGroup;
      return `${hdr}<div class="cmdk-item${i === selected ? " sel" : ""}" data-i="${i}">
        <span class="cmdk-ic">${esc(it.icon)}</span>
        <span class="cmdk-label">${markMatch(it.label, q)}</span>
        ${it.sub ? `<span class="cmdk-sub">${esc(it.sub)}</span>` : ""}
      </div>`;
    }).join("");
    list.querySelectorAll(".cmdk-item").forEach(el => {
      el.addEventListener("mouseenter", () => highlight(parseInt(el.dataset.i, 10), false));
      el.addEventListener("click", () => activate(parseInt(el.dataset.i, 10)));
    });
  }

  function highlight(i, scroll = true) {
    if (!items.length) { selected = 0; return; }
    selected = Math.max(0, Math.min(i, items.length - 1));
    let activeEl = null;
    list.querySelectorAll(".cmdk-item").forEach(el => {
      const on = Number(el.dataset.i) === selected;
      el.classList.toggle("sel", on);
      if (on) activeEl = el;
    });
    if (scroll && activeEl) activeEl.scrollIntoView({ block: "nearest" });
  }

  function activate(i) {
    const it = items[i];
    if (!it) return;
    clearTimeout(searchDebounce);
    overlay.remove();
    it.run();
  }

  function setItems(next) {
    items = next;
    selected = 0;
    renderList();
  }

  function recentItems(q = "") {
    const ql = q.toLowerCase();
    const raw = recentReports().filter(r => !ql || `${r.publicId} ${r.title || ""}`.toLowerCase().includes(ql));
    return (ql ? raw.slice(0, 6) : raw.slice(0, 5)).map(r => ({
      group: "Недавние",
      publicId: r.publicId,
      label: r.title ? `${r.publicId} · ${r.title}` : r.publicId,
      icon: "🕘",
      sub: "",
      run: () => openReportDetail(r.publicId),
    }));
  }

  function localMatches(q) {
    const ql = q.toLowerCase();
    const out = [];
    const plink = parseProjectLink(q);
    if (plink) out.push({ group: "Ссылка", label: `Открыть отчёт ${plink.id}`, icon: "🔗", sub: "project://", run: () => openReportDetail(plink.id) });
    if (!ql) {
      out.push(...recentItems(""));
      out.push(...acts);
      return out;
    }
    out.push(...recentItems(q));
    for (const t of titlesList) {
      if (t.name.toLowerCase().includes(ql)) {
        out.push({ group: "Тайтлы", label: t.name, icon: "🎬", sub: t.season, run: () => openTitleDetail(t.id) });
        if (out.filter(x => x.group === "Тайтлы").length >= 5) break;
      }
    }
    for (const u of peopleList) {
      const hay = `${u.name || ""} ${u.username || ""} ${(u.roles || []).join(" ")}`.toLowerCase();
      if (hay.includes(ql)) {
        out.push({ group: "Люди", label: u.name || u.username || `ID ${u.telegram_id}`, icon: "👤", sub: (u.roles || []).slice(0, 2).join(" · "), run: () => openUserProfile(u.telegram_id) });
        if (out.filter(x => x.group === "Люди").length >= 5) break;
      }
    }
    for (const a of acts) {
      if (`${a.label} ${a.sub} ${a.kw}`.toLowerCase().includes(ql)) out.push(a);
    }
    return out;
  }

  function onInput() {
    const q = input.value.trim();
    clearBtn.hidden = !q;
    const base = localMatches(q);
    setItems(base);

    clearTimeout(searchDebounce);
    spin.classList.remove("on");
    if (q.length < 2 || !state.isAdmin) return;
    spin.classList.add("on");
    searchDebounce = setTimeout(async () => {
      try {
        const res = await apiGet("/reports", { q, page_size: 6, sort: "new" });
        if (!overlay.isConnected || input.value.trim() !== q) return;
        const freshBase = localMatches(q);
        const recentIds = new Set(freshBase.filter(x => x.publicId).map(x => x.publicId));
        const reportItems = (res.reports || [])
          .filter(r => !recentIds.has(r.public_id))
          .map(r => ({
            group: "Отчёты",
            label: `${r.public_id} · ${r.title}`,
            icon: "📄",
            sub: r.status_label || "",
            run: () => openReportDetail(r.public_id),
          }));
        if (reportItems.length) {
          const insertAt = freshBase.findIndex(x => x.group !== "Ссылка" && x.group !== "Недавние");
          if (insertAt < 0) freshBase.push(...reportItems);
          else freshBase.splice(insertAt, 0, ...reportItems);
          setItems(freshBase);
        }
      } catch (_) {
      } finally {
        if (overlay.isConnected) spin.classList.remove("on");
      }
    }, 200);
  }

  clearBtn.addEventListener("click", () => {
    input.value = "";
    onInput();
    input.focus();
  });
  input.addEventListener("input", onInput);
  input.addEventListener("keydown", e => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      highlight(selected + 1);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      highlight(selected - 1);
    } else if (e.key === "Home") {
      e.preventDefault();
      highlight(0);
    } else if (e.key === "End") {
      e.preventDefault();
      highlight(items.length - 1);
    } else if (e.key === "Enter") {
      e.preventDefault();
      activate(selected);
    }
  });

  setItems(localMatches(""));
  input.focus();
  pruneRecentReports().then(changed => { if (changed && overlay.isConnected && !input.value.trim()) onInput(); }).catch(() => {});
  Promise.all([loadAssignable(), loadTitlesIndex()]).then(([users, titles]) => {
    peopleList = users || [];
    titlesList = titles || [];
    if (overlay.isConnected && input.value.trim()) onInput();
  }).catch(() => {});
}

document.addEventListener("keydown", e => {
  if ((e.ctrlKey || e.metaKey) && e.code === "KeyK") {
    e.preventDefault();
    if ($(".cmdk-overlay")) return;
    openPalette();
  }
});

$("#open-cmdk")?.addEventListener("click", () => { if (!$(".cmdk-overlay")) openPalette(); });
