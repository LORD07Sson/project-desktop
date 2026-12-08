
import { state } from "./state.js";
import { openSheet, apiGet } from "./api.js";
import { $, esc } from "./utils.js";
import { switchTab } from "./tabs.js";
import { openReportDetail } from "./report-detail.js";
import { recentReports, pruneRecentReports } from "./recent-reports.js";
import { parseProjectLink } from "./deeplink-core.js";
import { openAwardCollection } from "./award-cards.js";
import { toggleLofi } from "./lofi.js";

const ACTIONS = [
  { label: "Моя очередь", icon: "☑", sub: "мои серии и сроки", run: () => switchTab("queue") },
  { label: "Обзор", icon: "📊", run: () => switchTab("overview") },
  { label: "Список", icon: "📋", run: () => switchTab("list") },
  { label: "Доска", icon: "🗂", run: () => switchTab("board") },
  { label: "Тайтлы", icon: "🗳️", run: () => switchTab("titles") },
  { label: "Календарь", icon: "📅", run: () => switchTab("calendar") },
  { label: "Сообщения", icon: "💬", run: () => switchTab("messages") },
  { label: "Лента", icon: "🕘", run: () => switchTab("feed") },
  { label: "Аналитика", icon: "📈", run: () => switchTab("analytics") },
  { label: "Команда", icon: "👥", run: () => switchTab("team") },
  { label: "Я", icon: "👤", run: () => switchTab("profile") },
  { label: "Коллекция наград", icon: "🏅", sub: "карточки достижений", run: () => openAwardCollection() },
  { label: "Смотреть", icon: "▶", run: () => $("#open-watch").click() },
  { label: "Lofi-радио: играть / пауза", icon: "📻", run: () => toggleLofi() },
  { label: "Горячие клавиши", icon: "⌨", sub: "?", run: () => $("#open-shortcuts").click() },
  { label: "Настройки", icon: "⚙️", run: () => $("#open-settings").click() },
  { label: "Обновить", icon: "↻", run: () => $("#refresh-btn").click() },
];

let searchDebounce = null;

export function openPalette() {
  const overlay = openSheet(`
    <div class="cmdk-input-row">
      <span class="cmdk-ic">🔎</span>
      <input id="cmdk-input" placeholder="Перейти, найти отчёт, выполнить действие…" autocomplete="off">
    </div>
    <div id="cmdk-list" class="cmdk-list"></div>
  `);
  overlay.classList.add("cmdk-overlay");
  const input = overlay.querySelector("#cmdk-input");
  const list = overlay.querySelector("#cmdk-list");
  let items = [];
  let selected = 0;

  function renderList() {
    list.innerHTML = items.map((it, i) => `
      <div class="cmdk-item${i === selected ? " sel" : ""}" data-i="${i}">
        <span class="cmdk-ic">${esc(it.icon)}</span>
        <span class="cmdk-label">${esc(it.label)}</span>
        ${it.sub ? `<span class="cmdk-sub">${esc(it.sub)}</span>` : ""}
      </div>
    `).join("") || `<div class="cmdk-empty">Ничего не найдено</div>`;
    list.querySelectorAll(".cmdk-item").forEach(el => {
      el.addEventListener("mouseenter", () => highlight(parseInt(el.dataset.i, 10)));
      el.addEventListener("click", () => activate(parseInt(el.dataset.i, 10)));
    });
  }

  function highlight(i) {
    selected = i;
    list.querySelectorAll(".cmdk-item").forEach(el => {
      el.classList.toggle("sel", Number(el.dataset.i) === selected);
    });
  }

  function activate(i) {
    const it = items[i];
    if (!it) return;
    overlay.remove();
    it.run();
  }

  function setItems(next) {
    items = next;
    selected = 0;
    renderList();
  }

  function recentItems() {
    return recentReports().map(r => ({
      label: r.title ? `${r.publicId} · ${r.title}` : r.publicId,
      icon: "🕘",
      sub: "недавнее",
      run: () => openReportDetail(r.publicId),
    }));
  }

  async function onInput() {
    const q = input.value.trim();
    const staticMatches = q
      ? ACTIONS.filter(a => a.label.toLowerCase().includes(q.toLowerCase()))
      : ACTIONS;
    const base = staticMatches.map(a => ({ label: a.label, icon: a.icon, run: a.run }));
    const plink = parseProjectLink(q);
    if (plink) base.unshift({ label: `Открыть отчёт ${plink.id}`, icon: "🔗", sub: "ссылка project://", run: () => openReportDetail(plink.id) });
    setItems(q ? base : [...recentItems(), ...base]);

    clearTimeout(searchDebounce);
    if (q.length < 2) return;
    searchDebounce = setTimeout(async () => {
      try {
        const res = state.isAdmin ? await apiGet("/reports", { q, page_size: 6, sort: "new" }) : { reports: [] };
        const reportItems = (res.reports || []).map(r => ({
          label: `${r.public_id} · ${r.title}`,
          icon: "📄",
          sub: r.status_label,
          run: () => openReportDetail(r.public_id),
        }));
        if (input.value.trim() === q) setItems([...(plink ? [base[0]] : []), ...reportItems, ...staticMatches.map(a => ({ label: a.label, icon: a.icon, run: a.run }))]);
      } catch (_) { }
    }, 200); // DevSkim: ignore DS172411
  }

  input.addEventListener("input", onInput);
  input.addEventListener("keydown", e => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      highlight(Math.min(selected + 1, items.length - 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      highlight(Math.max(selected - 1, 0));
    } else if (e.key === "Enter") {
      e.preventDefault();
      activate(selected);
    }
  });

  setItems([...recentItems(), ...ACTIONS.map(a => ({ label: a.label, icon: a.icon, sub: a.sub, run: a.run }))]);
  input.focus();
  pruneRecentReports().then(changed => { if (changed && overlay.isConnected && !input.value.trim()) onInput(); }).catch(() => {});
}

document.addEventListener("keydown", e => {
  if ((e.ctrlKey || e.metaKey) && e.code === "KeyK") {
    e.preventDefault();
    if ($(".cmdk-overlay")) return;
    openPalette();
  }
});

$("#open-cmdk")?.addEventListener("click", () => { if (!$(".cmdk-overlay")) openPalette(); });
