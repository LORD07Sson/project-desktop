import brandLogoUrl from "../assets/brand-logo.png";

import { invoke, listen, sendNotification } from "./tauri.js";
import { state, can } from "./state.js";
import { apiGet, apiPost, askConfirm, openSheet, toast, dismissSheet, API_BASE, mediaUrl } from "./api.js";
import { $, esc, plural } from "./utils.js";
import { applyTheme, applyLook, applyGlass, currentGlass, glassLens, GLASS_KINDS } from "./theme.js";
import { applyDensity, currentDensity } from "./density.js";
import { IDLE_CHOICES, idleSceneMinutes, setIdleSceneMinutes, showIdleScene } from "./idle-scene.js";
import { isDevModeOn, setDevModeOn } from "./devmode.js";
import { desktopNotifyEnabled, setDesktopNotifyEnabled, NOTIFY_KINDS, notifyKinds, setNotifyKind, quietHours, setQuietHours } from "./desktop-notify.js";
import { ACCENTS, SCALES, START_TABS, currentAccent, applyAccent, currentScale, applyScale, currentMotion, applyMotion, backdropOn, applyBackdrop, startTab, setStartTab, sfxOn, applySfx } from "./ui-prefs.js";
import { GROUPS as SHORTCUT_GROUPS } from "./shortcuts-help.js";
import { SEASONS, seasonPref, applySeason, seasonFxOn, applySeasonFx, HERO_KINDS, heroPref, applyHero, openPixelScene, festThemeOn, applyFestTheme, festNote, keepMyAccent } from "./season.js";
import { selectBarOn, setSelectBar } from "./select-bar.js";
import { ATMOS_MIX, atmosMix, setAtmosMix, refreshAppAtmos } from "./nyaa-atmos.js";
import { openNoticeEditor } from "./team-notice.js";
import { openTicketsSheet } from "./tickets.js";
import { openRolesSheet } from "./roles.js";
import { openBirthdaysSheet } from "./birthdays.js";
import { openChannelPostSheet } from "./channel-post.js";
import { openMentionsSheet } from "./mentions.js";
import { openAdminLogSheet } from "./admin-log.js";
import { openLockdownSheet, openTrashSheet } from "./lockdown.js";
import { mountAntivirus } from "./antivirus-ui.js";
import { switchTab } from "./tabs.js";
import { avatarHtml, loadAvatars } from "./profile.js";
import { previewOptionsHtml, setPreviewRole } from "./role-preview.js";
import { fetchPerson, openPauseDialog } from "./people.js";
import { openAdminPanel } from "./admin.js";
import { openPublishRequestsSheet, fetchPendingPublishCount } from "./publish-requests.js";
import { tagLogger } from "./applog.js";
import { trackingOn, setTracking } from "./telemetry.js";
import { currentTune, applyTune } from "./tune.js";
import { cacheSummary, clearCache } from "./audio-cache.js";
import { checkTool, checkEncoder, checkServer, checkStorage, checkNotify, summarize } from "./selfcheck-core.js";
import { TUNE_DEFAULT, TUNE_LIMITS } from "./tune-core.js";
import { availableTours, startTour, showWelcome, tourHintsEnabled, setTourHints, resetTourProgress } from "./tour.js";

const GLASS_ABOUT = { matte: "как сейчас, спокойный фон", clear: "фон виден и гнётся по краю", tint: "то же, но темнее, легче читать" };
const updateLog = tagLogger("updates");


const APP_VERSION = typeof __APP_VERSION__ === "string" ? __APP_VERSION__ : "dev";

function commitFromVersion(version) {
  const m = /\+([0-9a-f]{6,40})$/i.exec(version || "");
  return m ? m[1] : null;
}

function parseChanges(notes) {
  const all = [...String(notes || "").matchAll(/^[-*]\s+([0-9a-f]{7,40})\s+(.+)$/gim)].map(m => ({ sha: m[1].toLowerCase(), text: m[2].trim() }));
  const own = (commitFromVersion(APP_VERSION) || "").toLowerCase();
  const at = own ? all.findIndex(x => x.sha.startsWith(own) || own.startsWith(x.sha)) : -1;
  return { list: at >= 0 ? all.slice(0, at) : all, full: at >= 0 };
}

function changesHtml(notes, shown = 6) {
  const { list, full } = parseChanges(notes);
  if (!list.length) return "";
  const li = x => `<li>${esc(x.text)}</li>`;
  const rest = list.slice(shown);
  return `<b>Что изменится: ${full ? "" : "больше "}${list.length}</b><ul>${list.slice(0, shown).map(li).join("")}</ul>`
    + (rest.length ? `<details><summary>Показать ещё ${rest.length}</summary><ul>${rest.map(li).join("")}</ul></details>` : "");
}

const shortVersion = v => {
  const m = /-alpha\.(\d+)\+([0-9a-f]+)$/i.exec(v || "");
  return m ? `альфа ${m[1]} (${m[2].slice(0, 7)})` : String(v || "");
};

const SETTINGS_JP = {
  "st-acc": "アカウント",
  "st-look": "外観・テーマ",
  "st-notif": "通知設定",
  "st-behave": "動作・起動",
  "st-keys": "ショートカット",
  "st-update": "アップデート",
  "st-learn": "チュートリアル",
  "st-diag": "システム診断",
  "st-av": "セキュリティ",
  "st-mcp": "AIエージェント",
  "st-studio": "チーム管理",
  "st-assemble": "エンコード",
  "st-auto": "自動化ボット",
  "st-perms": "権限マトリクス",
};

let settingsBannerCache = null;

function domBannerUrls() {
  const seen = new Set();
  const list = [];
  document.querySelectorAll(".kd-slide-ban").forEach(img => {
    if (img.width < 800 || img.height < 200) return;
    let src = img.dataset.src;
    try {
      const u = new URL(src);
      if (u.searchParams.has("w")) u.searchParams.set("w", "2560");
      src = u.toString();
    } catch (_) {}
    if (!seen.has(src)) {
      seen.add(src);
      list.push(src);
    }
  });
  return list;
}

async function fetchStudioBanners() {
  if (settingsBannerCache && settingsBannerCache.length) return settingsBannerCache;
  const seen = new Set(domBannerUrls());
  try {
    const sRes = await apiGet("/public/seasons");
    const seasons = Array.isArray(sRes?.seasons) ? sRes.seasons.slice(0, 3) : [];
    const results = await Promise.all(
      seasons.map(s => apiGet(`/public/seasons/${s.id}/titles`).catch(() => null))
    );
    for (const r of results) {
      const titles = Array.isArray(r?.titles) ? r.titles : [];
      for (const t of titles) {
        if (t && t.id != null) {
          seen.add(mediaUrl(`/titles/${t.id}/art/banner`, { w: 2560 }));
        }
      }
    }
  } catch (_) {}
  const list = [...seen];
  if (list.length) settingsBannerCache = list;
  return list;
}

function shuffleList(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function preloadBanner(src) {
  return new Promise(resolve => {
    const im = new Image();
    im.onload = () => resolve(im.naturalWidth >= 800);
    im.onerror = () => resolve(false);
    im.src = src;
  });
}

let settingsOpening = false;
async function openSettings() {
  const shown = document.querySelector(".st-sheet")?.closest(".overlay");
  if (shown) {
    if (shown.nextElementSibling?.classList.contains("overlay")) document.body.appendChild(shown);
    return;
  }
  if (settingsOpening) return;
  settingsOpening = true;
  try { await buildSettings(); } finally { settingsOpening = false; }
}

async function buildSettings() {
  let autostartOn = false;
  let lastFfmpegCheck = null;
  try { autostartOn = await invoke("is_autostart"); } catch (_) {}
  let updateChannel = "stable";
  try { updateChannel = await invoke("get_update_channel"); } catch (_) {}
  let updateSource = "auto";
  try { updateSource = await invoke("get_update_source"); } catch (_) {}
  let closeAction = "tray";
  try {
    const v = await invoke("get_close_action");
    if (v === "tray" || v === "exit") closeAction = v;
  } catch (_) {}

  if (state.isDeveloper == null) {
    try { state.isDeveloper = !!(await apiGet("/me")).is_developer; } catch (_) { state.isDeveloper = false; }
  }

  const ic = d => `<span class="st-ic"><svg viewBox="0 0 24 24" aria-hidden="true">${d}</svg></span>`;
  const ICONS = {
    acc: '<circle cx="12" cy="8" r="4"/><path d="M4 20c0-4 3.6-6.5 8-6.5s8 2.5 8 6.5"/>',
    keys: '<rect x="2.5" y="6" width="19" height="12" rx="2"/><path d="M6 10h.01M10 10h.01M14 10h.01M18 10h.01M7 14h10"/>',
    palette: '<path d="M12 3.5a8.5 8.5 0 1 0 0 17c1.2 0 1.8-.9 1.4-1.9-.5-1.2.2-2.6 1.6-2.6h1.7a3.8 3.8 0 0 0 3.8-3.8C20.5 7.4 16.7 3.5 12 3.5Z"/><circle cx="7.5" cy="11" r="1"/><circle cx="10.5" cy="7.5" r="1"/><circle cx="15" cy="8" r="1"/>',
    scale: '<path d="M4 20h6M7 20V8M3 8h8M14 20h7M17.5 20V4M14 4h7"/>',
    motion: '<path d="M4 12h3l2-5 4 10 2-5h5"/>',
    backdrop: '<rect x="3" y="4" width="18" height="16" rx="2.5"/><circle cx="9" cy="10" r="2"/><path d="m21 16-5-5-9 9"/>',
    dot: '<circle cx="12" cy="12" r="3.2" fill="currentColor" stroke="none"/>',
    moon: '<path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5Z"/>',
    pause: '<rect x="6.5" y="5" width="3.5" height="14" rx="1"/><rect x="14" y="5" width="3.5" height="14" rx="1"/>',
    home: '<path d="M4 11 12 4l8 7v9H4zM10 20v-5h4v5"/>',
    server: '<rect x="3.5" y="4" width="17" height="7" rx="1.5"/><rect x="3.5" y="13" width="17" height="7" rx="1.5"/><path d="M7 7.5h.01M7 16.5h.01"/>',
    device: '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/>',
    phone: '<rect x="7" y="2.5" width="10" height="19" rx="2"/><path d="M11 18h2"/>',
    pencil: '<path d="M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/>',
    copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3"/>',
    search: '<circle cx="11" cy="11" r="6.5"/><path d="m20 20-4.2-4.2"/>',
    look: '<circle cx="12" cy="12" r="8.5"/><path d="M12 3.5v17M12 3.5a8.5 8.5 0 0 1 0 17" fill="currentColor" stroke="none" opacity=".35"/>',
    behave: '<path d="M4 7h10M18 7h2M4 17h4M12 17h8"/><circle cx="16" cy="7" r="2"/><circle cx="10" cy="17" r="2"/>',
    update: '<path d="M20 12a8 8 0 1 1-2.3-5.7M20 4v5h-5"/>',
    studio: '<path d="M4 20V9l8-5 8 5v11M9 20v-6h6v6"/>',
    film: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M7 5v14M17 5v14M3 10h4M3 14h4M17 10h4M17 14h4"/>',
    diag: '<path d="M3 12h4l3-7 4 14 3-7h4"/>',
    power: '<path d="M12 3v8M6.3 7.3a8 8 0 1 0 11.4 0"/>',
    bell: '<path d="M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15zM10 20a2 2 0 0 0 4 0"/>',
    focus: '<path d="M4 9V5h4M20 9V5h-4M4 15v4h4M20 15v4h-4"/><circle cx="12" cy="12" r="2.5"/>',
    dev: '<path d="M8 8l-4 4 4 4M16 8l4 4-4 4M13.5 5l-3 14"/>',
    density: '<path d="M4 6h16M4 10h16M4 14h16M4 18h16"/>',
    logs: '<path d="M6 3h9l4 4v14H6zM14 3v5h5M9 12h7M9 16h7"/>',
    bot: '<path d="M4 5h16v11H9l-5 4zM8 9h8M8 12h5"/>',
    perms: '<path d="M12 3 4.5 6v5.5c0 4.5 3.2 8 7.5 9.5 4.3-1.5 7.5-5 7.5-9.5V6z"/><path d="m9 12 2 2 4-4"/>',
    shield: '<path d="M12 3 4.5 6v5.5c0 4.5 3.2 8 7.5 9.5 4.3-1.5 7.5-5 7.5-9.5V6z"/><path d="M12 8v4M12 15.5h.01"/>',
    archive: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7zM12 11v5M9.5 13.5 12 16l2.5-2.5"/>',
    learn: '<path d="M2.5 9 12 4.5 21.5 9 12 13.5z"/><path d="M6.5 11v4.5c0 1.4 2.5 3 5.5 3s5.5-1.6 5.5-3V11M21.5 9v5"/>',
    hint: '<circle cx="12" cy="12" r="8.5"/><path d="M9.6 9.5a2.5 2.5 0 1 1 3.4 2.3c-.6.3-1 .8-1 1.5v.4M12 17h.01"/>',
  };
  const KIND_ICONS = {
    assign: '<circle cx="9" cy="8" r="3"/><path d="M3 20c0-3.3 2.7-5.5 6-5.5 1.5 0 2.9.4 4 1.2M16 14v6M13 17h6"/>',
    work: '<path d="M4 6h16M4 12h10M4 18h7M17 15l2 2 3-4"/>',
    at: '<circle cx="12" cy="12" r="4"/><path d="M16 12v1.5a2.5 2.5 0 0 0 5 0V12a9 9 0 1 0-3.5 7.1"/>',
    chat: '<path d="M4 5h16v11H9l-5 4z"/>',
    chatmsg: '<path d="M3 5h13v9H7l-4 3zM8 17v1h9l4 3V9h-2"/>',
    due: '<circle cx="12" cy="13" r="8"/><path d="M12 9v4l2.5 2.5M9 2h6"/>',
    team: '<path d="M4 21h16M5 21v-7h14v7M12 14V9M9 5c0 1.7 1.3 3 3 3s3-1.3 3-3c0-1.2-3-3-3-3S9 3.8 9 5Z"/>',
    parser: '<path d="M12 4v11M7.5 10.5 12 15l4.5-4.5M5 19h14"/>',
  };
  const TILES = [
    ["s-open-admin", "Админ-панель", "Доступ, заявки, система", '<circle cx="12" cy="8" r="3.5"/><path d="M4.5 20c0-4 3.4-6.5 7.5-6.5s7.5 2.5 7.5 6.5"/>'],
    ["s-tile-publish", "Заявки на заливку", "Kodik и Anime 365 от звукарей", '<path d="M12 16V4M7 9l5-5 5 5M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2"/>'],
    ["s-tile-notice", "Объявление", "Строка для всей команды", '<path d="M9 4h6l-1 5 3 3v2H7v-2l3-3zM12 14v6"/>'],
    ["s-tile-tickets", "Тикеты", "Поддержка, переписка", '<path d="M4 6h16v9H9l-5 4z"/>'],
    ["s-tile-roles", "Роли", "Пайплайны и люди", '<circle cx="9" cy="8" r="3"/><path d="M3 20c0-3.3 2.7-5.5 6-5.5s6 2.2 6 5.5M16 11l2 2 4-4"/>'],
    ["s-tile-bdays", "Дни рождения", "Бот поздравит сам", '<path d="M4 21h16M5 21v-7h14v7M12 14V9M9 5c0 1.7 1.3 3 3 3s3-1.3 3-3c0-1.2-3-3-3-3S9 3.8 9 5Z"/>'],
    ["s-tile-post", "Пост в канал", "Конструктор с превью", '<path d="M3 12l18-8-8 18-2-8-8-2Z"/>'],
    ["s-tile-mentions", "Упоминания", "Кого поднять в чате", '<circle cx="12" cy="12" r="4"/><path d="M16 12v1.5a2.5 2.5 0 0 0 5 0V12a9 9 0 1 0-3.5 7.1"/>'],
    ["s-tile-lockdown", "Аварийный режим", "«Саботаж»: заморозить удаление", '<path d="M12 3 2 20h20L12 3zM12 10v4M12 17h.01"/>'],
    ...(state.isDeveloper ? [["s-tile-trash", "Корзина", "Вернуть удалённое за 7 дней", '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6"/>']] : []),
    ...(state.isDeveloper ? [["s-tile-log", "Журнал действий", "Надзор за админами", '<path d="M6 3h9l4 4v14H6zM9 12h7M9 16h5"/>']] : []),
  ].filter(([id]) => ({
    "s-open-admin": can("access.requests") || can("publish.review") || state.isDeveloper,
    "s-tile-publish": can("publish.review"),
    "s-tile-notice": can("notice.manage"),
    "s-tile-tickets": can("tickets.manage"),
    "s-tile-roles": can("roles.manage"),
    "s-tile-bdays": can("birthdays.manage"),
    "s-tile-post": can("posts.manage"),
    "s-tile-mentions": can("posts.manage"),
    "s-tile-lockdown": state.isDeveloper || can("lockdown"),
  }[id] ?? true));
  const look = document.documentElement.dataset.look || "glow";
  const themeCard = look;
  const bannerArt = (document.querySelector(".tb-banner i.on")?.style.backgroundImage || "").replace(/'/g, "%27");
  const density = currentDensity();
  const accent = currentAccent();
  const scale = currentScale();
  const motion = currentMotion();
  const start = startTab();
  const kinds = notifyKinds();
  const quiet = quietHours();
  const sw = (id, on, extra = "") => `<label class="mn-switch st-switch"><input type="checkbox" id="${id}" ${on ? "checked" : ""} ${extra}><span></span></label>`;
  const seg = (attr, items, cur) => `<div class="seg-toggle" role="group">${items.map(([v, l]) => `<button type="button" class="seg-btn${String(v) === String(cur) ? " active" : ""}" ${attr}="${v}">${l}</button>`).join("")}</div>`;
  const row = (icon, title, sub, control, keywords = "") => `<div class="st-row" data-st-find="${esc(`${title} ${sub} ${keywords}`.toLowerCase())}">${ic(icon)}<div class="st-text"><b>${title}</b>${sub ? `<span>${sub}</span>` : ""}</div>${control}</div>`;
  const NAV = [
    ["Личное", [["st-acc", "Аккаунт", ICONS.acc, "Профиль и выход"], ["st-look", "Внешний вид", ICONS.look, "Тема, акцент, масштаб"], ["st-notif", "Уведомления", ICONS.bell, "Что и когда присылать"], ["st-behave", "Поведение", ICONS.behave, "Автозапуск, старт, фокус"], ["st-keys", "Горячие клавиши", ICONS.keys, "Все сочетания"]]],
    ["Приложение", [["st-update", "Обновления", ICONS.update, "Версия и канал"], ["st-learn", "Обучение", ICONS.learn, "Уроки и подсказки"], ["st-diag", "Диагностика", ICONS.diag, "Связь, кэш, логи"], ["st-av", "Антивирус", ICONS.shield, "Проверка ПК, карантин, базы"], ...(state.isDeveloper ? [["st-mcp", "Доступ для ИИ", ICONS.dev, "MCP: скриншоты и клики для агента"]] : [])]],
    ...(TILES.length || state.isDeveloper || can("reports.assemble") ? [["Команда", [...(TILES.length ? [["st-studio", "Команда", ICONS.studio, "Админ-инструменты студии"]] : []), ...(can("reports.assemble") ? [["st-assemble", "Сборка финала", ICONS.film, "Кодирование: формат, битрейт, кодек"]] : []), ...(state.isDeveloper ? [["st-auto", "Автоматизация", ICONS.bot, "Архивы, чаты бота, скорость, логи"], ["st-perms", "Права ролей", ICONS.perms, "Что разрешено каждой роли"]] : [])]]] : []),
  ];

  const overlay = openSheet(`
    <div class="st-layout">
      <nav class="st-nav" aria-label="Разделы настроек">
        <div class="st-nav-title">Настройки</div>
        <label class="st-find">${ic(ICONS.search)}<input type="search" id="st-find" placeholder="Найти настройку…" autocomplete="off"></label>
        ${NAV.map(([group, items]) => `<div class="st-nav-grp">${group}</div>` + items.map(([id, label, i], n) => `<button type="button" class="st-nav-btn${id === "st-acc" && n === 0 ? " on" : ""}" data-st-go="${id}">${ic(i)}<span>${label}</span></button>`).join("")).join("")}
      </nav>
      <div class="st-body" id="st-body">
        <button type="button" class="icon-btn st-close" data-close aria-label="Закрыть"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6 6 18"/></svg></button>
        <div class="st-home" id="st-home">
          ${NAV.map(([group, items]) => `<div class="st-home-grp">${group}</div><div class="st-tiles">${items.map(([id, label, i, desc]) => `<button type="button" class="st-tile" data-st-go="${id}">${ic(i)}<b>${label}</b><span>${desc}</span></button>`).join("")}</div>`).join("")}
        </div>
        <button type="button" class="st-back" id="st-back">← Все настройки</button>
        <div class="st-more-box" id="st-find-more" hidden></div>
        <div class="st-empty" id="st-find-empty" hidden>Ничего не нашлось. Попробуйте другое слово.</div>

        <section class="st-sec on" id="st-acc">
          <h3>Аккаунт</h3><p class="st-lead">Кто вы в команде и выход с этого компьютера.</p>
          <div class="st-group">
            <div class="st-acc" data-st-find="аккаунт профиль имя аватар">
              ${avatarHtml(state.telegramId, state.name || "?", "xl")}
              <div class="st-text"><b>${esc(state.name || "Без имени")}</b><span>${state.isAdmin ? "Администратор команды" : "Участник команды"}</span></div>
              <button type="button" class="btn" id="s-acc-profile">Открыть профиль</button>
            </div>
          </div>
          ${state.previewChoices ? `<div class="st-group">
            ${row(ICONS.perms, "Смотреть как роль", "Примерить права даббера, звукаря, админа или участника: те же вкладки, кнопки и запреты, что у них. Действует до закрытия программы", `<select id="s-acc-preview" aria-label="Смотреть как">${previewOptionsHtml()}</select>`, "предпросмотр роль даббер звукарь тест права смотреть как")}
          </div>` : ""}
          <div class="st-group" id="st-acc-devices-group" data-st-find="устройства сессии вход компьютеры токены завершить">
            <div class="st-group-h st-sess-h">
              <span>Устройства <span class="st-sess-cnt" id="s-sess-cnt"></span></span>
              <button type="button" class="btn danger st-sess-all" id="s-sess-kill-all" hidden>Завершить все остальные</button>
            </div>
            <div class="st-sess-list" id="s-acc-sessions">
              <div class="st-sess-empty">Загрузка устройств…</div>
            </div>
          </div>
          <div class="st-group">
            ${row(ICONS.power, "Выйти из аккаунта", "На этом компьютере. Для входа понадобится новый код из бота", `<button type="button" class="btn danger" id="s-acc-logout">Выйти</button>`, "logout выход")}
          </div>
        </section>

        <section class="st-sec" id="st-look">
          <h3>Внешний вид</h3><p class="st-lead">Изменения видны сразу, без перезапуска.</p>
          <div class="st-group" data-st-find="цветовая тема цвет акцент палитра оригинал янтарь сакура фиалка небо мята">
            <div class="st-group-h">Цветовая тема</div>
            <div class="st-palettes" style="--n:${Object.keys(ACCENTS).length}">
              ${Object.entries(ACCENTS).map(([k, a]) => `<button type="button" class="st-palette${k === accent ? " on" : ""}" data-st-accent="${k}">
                <span class="st-pal-prev" style="--p0:${a.sw[0]};--p1:${a.sw[1]};--p2:${a.sw[2]};--p3:${a.sw[3]}"><i></i><i></i><i></i><i></i></span>
                <b>${a.label}</b></button>`).join("")}
            </div>
            ${row(ICONS.look, "Цвета баннера", "Баннер сверху красит приложение своими цветами: полностью, пополам с цветовой темой или не красит", seg("data-st-mix", Object.entries(ATMOS_MIX), atmosMix()), "баннер атмосфера цвет смешать 50")}
          </div>
          <div class="st-group" data-st-find="тема тёмная светлая огонь золото свечение фон">
            <div class="st-group-h">Фон</div>
            <div class="st-cards st-cards-3">
              <button type="button" class="st-card${themeCard === "kadr" ? " on" : ""}" data-st-themecard="kadr"><span class="st-prev st-prev-kadr"><i></i><i></i><i></i></span><b>Матовое стекло</b><em>фон из кадра тайтла</em></button>
              <button type="button" class="st-card${themeCard === "fire" ? " on" : ""}" data-st-themecard="fire"><span class="st-prev st-prev-fire"><i></i><i></i><i></i></span><b>Свечение снизу</b><em>тёмный, тёплое зарево</em></button>
              <button type="button" class="st-card${themeCard === "glow" ? " on" : ""}" data-st-themecard="glow"><span class="st-prev st-prev-glow"><i></i><i></i><i></i></span><b>Свечение сверху</b><em>тёмный, светлые кромки</em></button>
            </div>
          </div>
          <div class="st-group" data-st-find="стекло жидкое прозрачное айфон преломление тонировка кнопки меню">
            <div class="st-group-h">Стекло кнопок и меню</div>
            <div class="st-cards st-cards-3">
              ${Object.entries(GLASS_KINDS).map(([k, name]) => `<button type="button" class="st-card${k === currentGlass() ? " on" : ""}" data-st-glass="${k}"><span class="st-prev st-glass-prev"${bannerArt ? ` style='background-image:${bannerArt}'` : ""}><span class="glass-demo" data-kind="${k}">Смотреть</span></span><b>${name}</b><em>${GLASS_ABOUT[k]}</em></button>`).join("")}
            </div>
          </div>
          <div class="st-group">
            ${row(ICONS.scale, "Масштаб интерфейса", "Для больших мониторов и 4K", seg("data-st-scale", SCALES.map(v => [v, `${v}%`]), scale), "размер шрифт крупнее")}
            ${row(ICONS.density, "Плотность таблиц", "Сколько строк влезает в «Список»", seg("data-st-density", [["comfortable", "Обычная"], ["compact", "Компактная"]], density))}
            ${row(ICONS.motion, "Анимации", "Выключите на слабом компьютере", seg("data-st-motion", [["on", "Включены"], ["off", "Выключены"]], motion), "движение плавность")}
            ${row(ICONS.bell, "Звуки и живые иконки", "Короткий отклик и микродвижение дуотон-иконок в меню и кнопках", sw("s-sfx", sfxOn()), "звуки иконки тактильный отклик клик")}
            ${row(ICONS.look, "Сезонное оформление", "Снег зимой, сакура весной, светлячки летом, листопад осенью", seg("data-st-season", Object.entries(SEASONS), seasonPref()), "сезон зима весна лето осень снег листья сакура светлячки")}
            ${row(ICONS.motion, "Эффекты сезона", "Живая гирлянда в верхней полосе, шар вокруг логотипа, снег и листья за окном", sw("s-season-fx", seasonFxOn()), "сезон эффекты частицы листья снег гирлянда")}
            ${row(ICONS.look, "Праздничная тема", `Один день празднует весь клиент: цвета, верхняя полоса, снегопад и поздравление. Наутро всё вернётся. ${esc(festNote())}`, sw("s-fest", festThemeOn()), "праздник тема новый год рождество хэллоуин танабата мацури день аниме цвет")}
            ${row(ICONS.look, "Пиксельный герой в углу", "Заглядывает ненадолго накануне и в сам праздник. По нажатию откроется сценка", `${seg("data-st-hero", Object.entries(HERO_KINDS), heroPref())}<button type="button" class="btn" id="s-px-scene">Сценка</button>`, "пиксель герой юи снеговик пугало заяц краб ёжик танец праздник сценка скример")}
            ${row(ICONS.motion, "Панелька при выделении", "Выделите текст, и рядом появятся «Копировать», «Искать на Nyaa», цитата в заметку и переход по таким же словам", sw("s-select-bar", selectBarOn()), "выделение текст панель копировать цитата найти")}
            ${row(ICONS.backdrop, "Фон из кадра тайтла", "Размытая обложка серии за интерфейсом", sw("s-backdrop", backdropOn()), "фон обложка размытие")}
          </div>
          <div class="st-group" data-st-find="своя тема размытие стекла скругления углы блюр">
            <div class="st-group-h">Своя тема</div>
            ${row(ICONS.backdrop, "Размытие стекла", "От чёткого фона до плотного матового", `<input type="range" class="st-range" id="s-tune-blur" min="${TUNE_LIMITS.blur[0]}" max="${TUNE_LIMITS.blur[1]}" value="${currentTune().blur}"><output class="st-range-val" id="s-tune-blur-val">${currentTune().blur} px</output>`, "блюр стекло")}
            ${row(ICONS.density, "Скругления", "Острые углы или мягкие, как у таблетки", `<input type="range" class="st-range" id="s-tune-round" min="${TUNE_LIMITS.round[0]}" max="${TUNE_LIMITS.round[1]}" value="${currentTune().round}"><output class="st-range-val" id="s-tune-round-val">${currentTune().round}%</output>`, "углы радиус")}
            ${row(ICONS.motion, "Сбросить", "Вернуть размытие и скругления по умолчанию", `<button type="button" class="btn" id="s-tune-reset">Сбросить</button>`)}
          </div>
          <select id="s-theme" hidden><option value="dark">Тёмная</option></select>
          <select id="s-density" hidden><option value="comfortable">Обычная</option><option value="compact">Компактная</option></select>
        </section>

        <section class="st-sec" id="st-notif">
          <h3>Уведомления</h3><p class="st-lead">Всплывашки Windows приходят, когда окно свёрнуто, в трее или за другими окнами. Колокольчик в шапке собирает всё в любом случае.</p>
          <div class="st-group">
            ${row(ICONS.bell, "Уведомления на рабочий стол", "Общий выключатель", sw("s-desktop-notify", desktopNotifyEnabled()), "windows всплывашки")}
            ${row(ICONS.bell, "Пробное уведомление", "Отправить всплывашку прямо сейчас, чтобы проверить, показывает ли их Windows", `<button type="button" class="btn" id="s-notify-test">Отправить</button>`, "проверить тест уведомление всплывашка windows фокусировка")}
          </div>
          <div class="st-group" id="st-kinds">
            <div class="st-group-h">Что показывать</div>
            ${Object.entries(NOTIFY_KINDS).map(([k, [t, sub]]) => row(KIND_ICONS[k] || ICONS.bell, t, sub, sw(`s-kind-${k}`, kinds[k], `data-st-kind="${k}"`), "уведомления")).join("")}
          </div>
          <div class="st-group">
            ${row(ICONS.moon, "Тихие часы", "В это время всплывашки не показываются", `<div class="st-quiet"><input type="time" id="s-quiet-from" value="${esc(quiet.from)}"><span>—</span><input type="time" id="s-quiet-to" value="${esc(quiet.to)}">${sw("s-quiet-on", quiet.on)}</div>`, "ночь не беспокоить")}
            ${row(ICONS.pause, "Пауза (отпуск или болезнь)", "Бот не напоминает о сроках и не пишет о просрочке", `<button type="button" class="btn" id="s-pause">Настроить</button>`, "отпуск пауза бот")}
          </div>
        </section>

        <section class="st-sec" id="st-behave">
          <h3>Поведение</h3><p class="st-lead">Запуск, ожидание и сбор статистики.</p>
          <div class="st-group">
            ${row(ICONS.power, "Запускать при старте системы", "Программа запускается в трее и следит за новыми назначениями", sw("s-autostart", autostartOn), "автозапуск windows")}
            ${row(ICONS.power, "При закрытии окна", "Крестик в углу либо сворачивает программу в трей, либо полностью завершает процесс", seg("data-st-close", [["tray", "Сворачивать в трей"], ["exit", "Выходить из приложения"]], closeAction), "закрыть крестик трей выход процесс сворачивать")}
            ${row(ICONS.home, "Стартовый раздел", "Какой раздел открывается при запуске", seg("data-st-start", Object.entries(START_TABS), start), "запуск вкладка")}
            ${row(ICONS.motion, "Экран ожидания", "Анимация луга после бездействия. Не появляется во время видео и когда окно свёрнуто", `${seg("data-st-idle", IDLE_CHOICES, idleSceneMinutes())}<button type="button" class="btn" id="s-idle-preview">Показать</button>`, "заставка ожидание трава простой")}
            ${row(ICONS.focus, "Телеметрия", "Какие разделы открываете и сколько в них работаете. Без текстов и файлов, видит только владелец", sw("s-telemetry", trackingOn()), "статистика телеметрия карта работы")}
            ${row(ICONS.trash || ICONS.focus, "Удалить мою статистику", "Стирает всю собранную о вас телеметрию", `<button type="button" class="btn" id="s-telemetry-forget">Удалить</button>`, "статистика телеметрия удалить")}
            ${state.isDeveloper ? `<div class="dev-pill-toggle">${row(ICONS.dev, "Режим разработчика", "Позволяет менять роли, профиль, дату вступления и награды коллег в их карточке", sw("s-dev-mode", isDevModeOn()))}</div>` : ""}
          </div>
        </section>

        <section class="st-sec" id="st-keys">
          <h3>Горячие клавиши</h3><p class="st-lead">То же, что по клавише <kbd>?</kbd> из любого места.</p>
          ${SHORTCUT_GROUPS.map(g => `<div class="st-group"><div class="st-group-h">${esc(g.title)}</div><div class="st-keylist">${g.rows.map(([k, d]) => `<div data-st-find="${esc(`${k} ${d}`.toLowerCase())}"><span class="st-kbd">${k.split(/\s*\+\s*/).map(x => `<kbd>${esc(x)}</kbd>`).join("")}</span><span>${esc(d)}</span></div>`).join("")}</div></div>`).join("")}
        </section>

        <section class="st-sec" id="st-update">
          <h3>Обновления</h3><p class="st-lead">Версия приложения, канал и откуда скачивать обновления.</p>
          <div class="st-group">
            <div class="st-version">
              <div class="st-version-logo"><img class="brand-img" src="${brandLogoUrl}" alt="" draggable="false"></div>
              <div class="st-text"><b>Project Desktop</b><span>версия ${esc(APP_VERSION)}</span><span id="s-upd-state">Проверяю обновления…</span></div>
              <button class="btn primary" id="s-check-update">Проверить обновления</button>
            </div>
            <div class="st-changes" id="s-upd-changes" hidden></div>
            ${row(ICONS.dev, "Канал обновлений", updateChannel === "alpha" ? "Новая сборка после каждого изменения. Может работать нестабильно, вернуться на прошлую нельзя" : "Стабильная сборка получает только официальные релизы", `<span class="st-ping">${updateChannel === "alpha" ? "Альфа" : "Стабильный"}</span>`, "альфа стабильный")}
            ${row(ICONS.server, "Источник обновлений", `<span id="s-upd-source-hint">${esc(UPDATE_SOURCE_HINT[updateSource] || UPDATE_SOURCE_HINT.auto)}</span>`,
              `<select id="s-upd-source" aria-label="Источник обновлений">${Object.entries(UPDATE_SOURCES).map(([k, v]) => `<option value="${k}"${k === updateSource ? " selected" : ""}>${v}</option>`).join("")}</select>`,
              "github сервер источник россия vpn зеркало")}
          </div>
          <details class="st-group st-fix">
            <summary>Если программа не обновляется</summary>
            ${row(ICONS.copy, "Копии программы", "Старые копии рядом (портативная папка, распакованный архив, прежняя установка) мешают обновлениям. Найдите и уберите их", `<button class="btn" id="s-installs">Найти копии</button>`, "копии старые папка портативная удалить переустановить")}
            ${row(ICONS.power, "Переустановить начисто", "Если программа не обновляется или папку переносили вручную, скачайте установщик и поставьте в обычное место. Настройки и вход сохранятся", `<button class="btn" id="s-reinstall">Переустановить</button>`, "переустановить починить зависло установка")}
          </details>
        </section>

        <section class="st-sec" id="st-learn">
          <h3>Обучение</h3><p class="st-lead">Уроки по каждому разделу, любой можно пройти снова.</p>
          <div class="st-learn-top">
            <div class="st-learn-prog"><b id="st-learn-count"></b><span>уроков пройдено</span><i><em id="st-learn-bar"></em></i></div>
            <button class="btn primary" id="s-learn-intro">Пройти знакомство</button>
          </div>
          <div class="st-learn-grid" id="st-learn-grid"></div>
          <div class="st-group">
            ${row(ICONS.hint, "Подсказки «Впервые в разделе?»", "При первом входе в раздел предложить его разбор: показать или пропустить", sw("s-learn-hints", tourHintsEnabled()), "обучение подсказки")}
            ${row(ICONS.update, "Начать обучение с нуля", "Снова покажет приветствие и все подсказки", `<button type="button" class="btn" id="s-learn-reset">Сбросить</button>`, "обучение сброс приветствие")}
          </div>
        </section>

        <section class="st-sec" id="st-av">
          <h3>Антивирус</h3>
          <div id="st-av-root"></div>
        </section>
        <section class="st-sec" id="st-diag">
          <h3>Диагностика</h3><p class="st-lead">Если что-то сломалось, отсюда проще всего рассказать, что именно.</p>
          <div class="st-group">
            ${row(ICONS.server, "Сервер команды", "Связь с сервером и время ответа", `<span class="st-ping" id="s-ping">проверяю…</span><button type="button" class="btn" id="s-ping-again">Проверить</button>`, "сеть сервер соединение")}
            ${row(ICONS.logs, "Файловые логи приложения", "Обновления, сборка у себя, скачивание файлов", `<button class="btn" id="s-open-logs">Открыть логи</button>`, "логи")}
            ${row(ICONS.shield, "Антивирус", "Проверка ПК на вирусы и майнеры, карантин, обновление баз", `<button type="button" class="btn primary" id="s-open-av">Открыть</button>`, "антивирус вирус майнер карантин проверка защита")}
            ${row(ICONS.server, "Проверить компьютер", "ffmpeg, связь с сервером, уведомления, место", `<button type="button" class="btn" id="s-selfcheck">Проверить</button>`, "диагностика проверка ffmpeg микрофон")}
            <div class="st-selfcheck" id="s-selfcheck-out" hidden></div>
            ${row(ICONS.logs, "Кеш дорожек", "Прослушанные дорожки хранятся здесь: открываются сразу и без связи с сервером", `<span class="st-ping" id="s-cache-info"></span><button type="button" class="btn" id="s-cache-clear">Очистить</button>`, "кеш звук оффлайн")}
            ${row(ICONS.backdrop, "Апскейл картинок", "Нейросеть и её модели (кнопка «✨ Апскейл» в тайтле). Можно удалить: при следующем апскейле они скачаются снова, а свои модели останутся", `<span class="st-ping" id="s-up-info"></span><button type="button" class="btn" id="s-up-clear">Удалить</button>`, "апскейл нейросеть модели место кеш")}
            ${row(ICONS.copy, "Отчёт для разработчика", "Версия, система, канал и связь с сервером одним текстом в буфер обмена", `<button class="btn" id="s-copy-report">Скопировать</button>`, "баг ошибка")}
          </div>
        </section>

        ${state.isDeveloper ? `
        <section class="st-sec" id="st-mcp">
          <h3>Доступ для ИИ (MCP)</h3>
          <p class="st-lead">Позволяет ИИ-агенту (Claude Code) смотреть на это окно: делать скриншоты, видеть кнопки и поля, кликать и вводить текст вместо догадок по коду.</p>
          <div class="st-group">
            ${row(ICONS.dev, "Отладочный порт", "Открывается только на этом компьютере (127.0.0.1) и только пока включено. Вступает в силу после перезапуска.", `<span class="st-ping" id="s-mcp-state">…</span>${sw("s-mcp-enable", false)}`, "mcp ии агент claude отладка порт cdp")}
            <div class="st-row" id="s-mcp-restart-row" hidden>${ic(ICONS.update)}<div class="st-text"><b>Нужен перезапуск</b><span>Изменение применится после перезапуска программы.</span></div><button type="button" class="btn primary" id="s-mcp-restart">Перезапустить</button></div>
            ${row(ICONS.hint, "Как подключить агента", "В Claude Code откройте папку проекта project-desktop: сервер подключится сам по файлу .mcp.json (инструменты desktop_screenshot, desktop_snapshot, desktop_click и другие). Подробности — tools/desktop-mcp/README.md.", "", "")}
            <div class="alpha-warn">Пока порт открыт, агент действует в вашей открытой сессии от вашего имени. Выключайте, когда он не нужен.</div>
          </div>
        </section>` : ""}

        ${can("reports.assemble") ? `
        <section class="st-sec" id="st-assemble">
          <h3>Сборка финала</h3>
          <div id="st-assemble-root"></div>
        </section>` : ""}

        ${TILES.length ? `<section class="st-sec" id="st-studio">
          <h3>Команда</h3><p class="st-lead">${state.isAdmin ? "Инструменты администратора." : "Инструменты, которые владелец открыл вашей роли."}</p>
          <div class="st-tiles">
            ${TILES.map(([id, title, sub, path]) => `<button type="button" class="st-tile" id="${id}" data-st-find="${esc(`${title} ${sub}`.toLowerCase())}">${ic(path)}<b>${title}</b><span>${sub}</span></button>`).join("")}
          </div>
        </section>` : ""}

        ${state.isDeveloper ? `
        <section class="st-sec" id="st-auto">
          <h3>Автоматизация</h3><p class="st-lead">Что бот делает сам: архивы серий, отчётов и документов, чаты, ограничения скорости, логи.</p>
          <div id="st-auto-root"></div>
        </section>
        <section class="st-sec" id="st-perms">
          <h3>Права ролей</h3>
          <div id="st-perms-root"></div>
        </section>` : ""}
      </div>
    </div>
  `, "wide");
  const headStages = [];
  for (const [group, items] of NAV) {
    for (const [id, , icon] of items) {
      const h = overlay.querySelector(`#${id} > h3`);
      if (!h) continue;
      const head = document.createElement("header");
      head.className = "st-sec-head";
      const jp = SETTINGS_JP[id] || "設定";
      head.dataset.jp = jp;
      head.innerHTML = `<div class="st-head-stage"><div class="st-head-layer on"></div><div class="st-head-layer"></div></div>${ic(icon)}<div class="st-sec-title"><small data-jp-sub="${jp}">${esc(group)}</small></div>`;
      h.before(head);
      const title = head.lastElementChild;
      const lead = h.nextElementSibling;
      title.append(h);
      if (lead && lead.classList.contains("st-lead")) title.append(lead);
      const layers = [...head.querySelectorAll(".st-head-layer")];
      headStages.push({ active: 0, layers });
    }
  }
  let bannerPool = settingsBannerCache ? settingsBannerCache.slice() : domBannerUrls();
  let bannerBag = shuffleList(bannerPool);
  let lastBannerSrc = "";
  const nextBanner = () => {
    if (!bannerPool.length) return "";
    if (!bannerBag.length) bannerBag = shuffleList(bannerPool);
    let pick = bannerBag.pop();
    if (bannerPool.length > 1 && pick === lastBannerSrc) {
      if (!bannerBag.length) bannerBag = shuffleList(bannerPool);
      const alt = bannerBag.pop();
      bannerBag.unshift(pick);
      pick = alt;
    }
    lastBannerSrc = pick;
    return pick;
  };
  const showBanner = src => {
    if (!src || !overlay.isConnected) return;
    const html = `<img class="st-head-layer-hd" src="${esc(src)}" alt="" draggable="false">`;
    headStages.forEach(s => {
      const nextIdx = s.active === 0 ? 1 : 0;
      const incoming = s.layers[nextIdx];
      const outgoing = s.layers[s.active];
      incoming.innerHTML = html;
      incoming.classList.remove("on");
      void incoming.offsetWidth;
      incoming.classList.add("on");
      outgoing.classList.remove("on");
      s.active = nextIdx;
    });
  };
  let bannerBusy = false;
  const rotateBanner = async () => {
    if (!overlay.isConnected) {
      clearInterval(bannerTimer);
      return;
    }
    if (bannerBusy) return;
    bannerBusy = true;
    try {
      let tries = Math.min(bannerPool.length, 10);
      while (tries-- > 0 && overlay.isConnected) {
        const src = nextBanner();
        if (!src) break;
        if (await preloadBanner(src)) {
          showBanner(src);
          break;
        }
        bannerPool = bannerPool.filter(x => x !== src);
        bannerBag = bannerBag.filter(x => x !== src);
        if (settingsBannerCache) settingsBannerCache = settingsBannerCache.filter(x => x !== src);
      }
    } finally {
      bannerBusy = false;
    }
  };
  if (bannerPool.length) rotateBanner();
  fetchStudioBanners().then(list => {
    if (!overlay.isConnected || !list.length) return;
    const hadShown = !!lastBannerSrc;
    bannerPool = list;
    bannerBag = shuffleList(bannerPool.filter(x => x !== lastBannerSrc));
    if (!hadShown) rotateBanner();
  });
  const bannerTimer = setInterval(rotateBanner, 60_000);
  overlay.addEventListener("sheet-dismissed", () => clearInterval(bannerTimer), { once: true });
  overlay.querySelector(".sheet").classList.add("st-sheet");
  overlay.querySelector("[data-close]").addEventListener("click", () => dismissSheet(overlay));
  overlay.querySelector("#s-theme").value = document.documentElement.dataset.theme || "dark";
  overlay.querySelector("#s-theme").addEventListener("change", () => applyTheme());
  overlay.querySelector("#s-density").value = currentDensity();
  overlay.querySelector("#s-density").addEventListener("change", e => applyDensity(e.target.value));
  overlay.querySelector("#s-telemetry").addEventListener("change", async e => {
    const box = e.currentTarget, want = box.checked;
    box.disabled = true;
    try { await setTracking(want); toast(want ? "Статистика для карты работы включена." : "Статистика выключена, ничего не собирается.", "info"); }
    catch (err) { box.checked = !want; toast(`Не удалось сохранить выбор: ${err.message}`, "error"); }
    finally { box.disabled = false; }
  });
  overlay.querySelector("#s-telemetry-forget").addEventListener("click", async e => {
    const btn = e.currentTarget;
    if (!await askConfirm("Удалить всю собранную о вас статистику? Экраны, нажатия, ошибки и замеры связи сотрутся с сервера насовсем, вернуть их будет нельзя. Сбор при этом останется как есть.")) return;
    btn.disabled = true;
    try {
      const r = await setTracking(trackingOn(), true);
      const n = r && Number(r.removed);
      toast(n ? `Статистика удалена: ${n} ${plural(n, "запись", "записи", "записей")}.` : "Статистика удалена, о вас ничего не хранится.", "success");
    }
    catch (err) { toast(`Не удалось удалить: ${err.message}`, "error"); }
    finally { btn.disabled = false; }
  });
  overlay.querySelector("#s-desktop-notify").addEventListener("change", e => setDesktopNotifyEnabled(e.target.checked));
  const tuneShow = () => {
    overlay.querySelector("#s-tune-blur-val").textContent = `${overlay.querySelector("#s-tune-blur").value} px`;
    overlay.querySelector("#s-tune-round-val").textContent = `${overlay.querySelector("#s-tune-round").value}%`;
  };
  const tuneNow = () => { applyTune({ blur: overlay.querySelector("#s-tune-blur").value, round: overlay.querySelector("#s-tune-round").value }); tuneShow(); };
  overlay.querySelector("#s-tune-blur").addEventListener("input", tuneNow);
  overlay.querySelector("#s-tune-round").addEventListener("input", tuneNow);
  overlay.querySelector("#s-tune-reset").addEventListener("click", () => {
    applyTune(TUNE_DEFAULT);
    overlay.querySelector("#s-tune-blur").value = TUNE_DEFAULT.blur;
    overlay.querySelector("#s-tune-round").value = TUNE_DEFAULT.round;
    tuneShow();
  });
  overlay.querySelector("#s-selfcheck").addEventListener("click", async e => {
    const btn = e.currentTarget, out = overlay.querySelector("#s-selfcheck-out");
    btn.disabled = true; btn.textContent = "Проверяю…";
    const [tools, encoders] = await Promise.all([
      invoke("mt_tool_status").catch(() => ({})),
      invoke("local_render_encoders").catch(() => ({})),
    ]);
    const estimate = await (navigator.storage?.estimate?.() ?? Promise.resolve(null)).catch(() => null);
    const results = [
      checkServer(lastPing), checkTool("ffmpeg", tools.ffmpeg), checkTool("ffprobe", tools.ffprobe),
      checkEncoder("NVENC H.264", !!encoders.nvenc_h264, encoders.nvenc_h264_error, !!encoders.soft_h264),
      checkEncoder("NVENC H.265", !!encoders.nvenc_h265, encoders.nvenc_h265_error, !!encoders.soft_h265),
      checkNotify(window.Notification ? window.Notification.permission : "default"), checkStorage(estimate),
    ];
    lastFfmpegCheck = [
      `FFmpeg: ${tools.ffmpeg || "не найден"}`,
      `FFprobe: ${tools.ffprobe || "не найден"}`,
      `NVENC H.264: ${encoders.nvenc_h264 ? "готов" : encoders.nvenc_h264_error || "не работает"}`,
      `NVENC H.265: ${encoders.nvenc_h265 ? "готов" : encoders.nvenc_h265_error || "не работает"}`,
    ];
    out.hidden = false;
    out.innerHTML = `<b>${esc(summarize(results))}</b>` + results.map(r => `<div class="sc-row ${r.status}"><i></i><span>${esc(r.label)}</span><em>${esc(r.detail)}</em></div>`).join("");
    btn.disabled = false; btn.textContent = "Проверить снова";
  });
  const cacheInfo = () => {
    const c = cacheSummary();
    overlay.querySelector("#s-cache-info").textContent = c.files ? `${c.files} · ${(c.bytes / 1048576).toFixed(0)} МБ` : "пусто";
  };
  cacheInfo();
  overlay.querySelector("#s-cache-clear").addEventListener("click", async () => { await clearCache(); cacheInfo(); });
  const mb = b => `${(b / 1048576).toFixed(b < 10485760 ? 1 : 0)} МБ`;
  const upInfo = s => {
    overlay.querySelector("#s-up-info").textContent = !s ? "" : s.engine_bytes
      ? `${mb(s.engine_bytes)}${s.custom_bytes ? ` · свои модели ${mb(s.custom_bytes)}` : ""}`
      : s.custom_bytes ? `не скачан · свои модели ${mb(s.custom_bytes)}` : "не скачан";
    overlay.querySelector("#s-up-clear").disabled = !s || !s.engine_bytes;
  };
  invoke("upscale_storage").then(upInfo).catch(() => upInfo(null));
  overlay.querySelector("#s-up-clear").addEventListener("click", async () => {
    try { upInfo(await invoke("upscale_clear")); toast("Движок апскейла удалён."); }
    catch (e) { toast(String(e), "error"); }
  });
  overlay.querySelector("#s-autostart").addEventListener("change", async e => {
    try {
      await invoke("set_autostart", { enabled: e.target.checked });
    } catch (err) {
      toast(`Не удалось изменить автозапуск: ${err}`, "error");
      e.target.checked = !e.target.checked;
    }
  });
  const devToggle = overlay.querySelector("#s-dev-mode");
  if (devToggle) devToggle.addEventListener("change", e => setDevModeOn(e.target.checked));
  overlay.querySelector("#s-check-update").addEventListener("click", async () => {
    await checkForUpdates(false);
    refreshUpdateState();
  });
  overlay.querySelector("#s-upd-source").addEventListener("change", async e => {
    const next = e.target.value;
    try {
      await invoke("set_update_source", { source: next });
      updateSource = next;
      const hint = overlay.querySelector("#s-upd-source-hint");
      if (hint) hint.textContent = UPDATE_SOURCE_HINT[next];
      toast(`Источник обновлений: ${UPDATE_SOURCES[next]}.`, "success");
    } catch (err) {
      e.target.value = updateSource;
      toast(`Не удалось сменить источник: ${err}`, "error");
    }
  });
  overlay.querySelector("#s-installs").addEventListener("click", () => openInstallsSheet());
  overlay.querySelector("#s-reinstall").addEventListener("click", () => reinstallApp());

  async function refreshUpdateState() {
    const stateEl = overlay.querySelector("#s-upd-state");
    const box = overlay.querySelector("#s-upd-changes");
    const btn = overlay.querySelector("#s-check-update");
    stateEl.className = "";
    stateEl.textContent = "Проверяю обновления…";
    try {
      const update = await invoke("check_for_update");
      const html = update ? changesHtml(update.notes) : "";
      box.innerHTML = html;
      box.hidden = !html;
      btn.textContent = update ? "Установить обновление" : "Проверить обновления";
      stateEl.className = update ? "st-upd" : "st-upd-ok";
      stateEl.textContent = update ? `Доступна новая: ${shortVersion(update.version)}` : "Последняя версия, проверено только что";
    } catch (e) {
      box.hidden = true;
      stateEl.className = "st-upd-bad";
      stateEl.textContent = `Не удалось проверить: ${e}`;
    }
  }
  refreshUpdateState();

  overlay.querySelector("#s-open-admin")?.addEventListener("click", openAdminPanel);
  const pubTile = overlay.querySelector("#s-tile-publish");
  if (pubTile) {
    pubTile.addEventListener("click", async () => {
      await openPublishRequestsSheet();
      fetchPendingPublishCount().then(n => {
        if (!pubTile.isConnected) return;
        let b = pubTile.querySelector(".adm-badge");
        if (n > 0) {
          if (!b) { b = document.createElement("span"); b.className = "adm-badge is-warn"; pubTile.appendChild(b); }
          b.textContent = String(n);
        } else b?.remove();
      });
    });
    fetchPendingPublishCount().then(n => {
      if (!n || !pubTile.isConnected) return;
      const b = document.createElement("span");
      b.className = "adm-badge is-warn";
      b.textContent = String(n);
      pubTile.appendChild(b);
    });
  }
  const mcpBox = overlay.querySelector("#s-mcp-enable");
  if (mcpBox) {
    const stateEl = overlay.querySelector("#s-mcp-state");
    const restartRow = overlay.querySelector("#s-mcp-restart-row");
    const paintMcp = async () => {
      try {
        const st = await invoke("debug_port_status");
        mcpBox.checked = !!st.enabled;
        stateEl.textContent = st.active ? `порт ${st.active} открыт` : "закрыт";
        restartRow.hidden = !!st.enabled === !!st.active;
      } catch (_) { stateEl.textContent = "недоступно"; mcpBox.disabled = true; }
    };
    mcpBox.addEventListener("change", async () => {
      try { await invoke("debug_port_set", { enabled: mcpBox.checked }); } catch (e) { toast(`Не удалось сохранить: ${e}`, "error"); }
      paintMcp();
    });
    overlay.querySelector("#s-mcp-restart").addEventListener("click", () => invoke("restart_app").catch(e => toast(`Не удалось перезапустить: ${e}`, "error")));
    paintMcp();
  }

  overlay.querySelector("#s-open-logs").addEventListener("click", async () => {
    try {
      await invoke("open_log_folder");
    } catch (err) {
      toast(`Не удалось открыть папку с логами: ${err}`, "error");
    }
  });

  const pick = (attr, sel, value) => {
    overlay.querySelectorAll(`[${attr}]`).forEach(b => b.classList.toggle(b.classList.contains("seg-btn") ? "active" : "on", b.getAttribute(attr) === value));
    if (sel) { const el = overlay.querySelector(sel); el.value = value; el.dispatchEvent(new window.Event("change")); }
  };
  overlay.querySelectorAll("[data-st-density]").forEach(b => b.addEventListener("click", () => pick("data-st-density", "#s-density", b.dataset.stDensity)));
  const tile = (id, fn) => { const el = overlay.querySelector(`#${id}`); if (el) el.addEventListener("click", fn); };
  tile("s-tile-notice", () => openNoticeEditor());
  tile("s-tile-tickets", () => openTicketsSheet());
  tile("s-tile-roles", () => openRolesSheet());
  tile("s-tile-bdays", () => openBirthdaysSheet());
  tile("s-tile-post", () => { dismissSheet(overlay); openChannelPostSheet(); });
  tile("s-tile-mentions", () => openMentionsSheet());
  tile("s-tile-log", () => openAdminLogSheet());
  tile("s-tile-lockdown", () => { dismissSheet(overlay); openLockdownSheet(); });
  tile("s-tile-trash", () => { dismissSheet(overlay); openTrashSheet(); });

  const renderLearn = () => {
    const tours = availableTours();
    const cards = tours.filter(t => t.id !== "intro");
    const done = tours.filter(t => t.done).length;
    overlay.querySelector("#st-learn-count").textContent = `${done} из ${tours.length}`;
    overlay.querySelector("#st-learn-bar").style.width = `${tours.length ? (done / tours.length) * 100 : 0}%`;
    overlay.querySelector("#st-learn-grid").innerHTML = cards.map(t => `
      <button type="button" class="st-lesson${t.done ? " done" : ""}" data-learn="${t.id}">
        <span class="st-lesson-ic">${t.icon}</span>
        <span class="st-lesson-t"><b>${esc(t.name)}</b><span title="${esc(t.about)}">${esc(t.about)}</span></span>
        <em>${t.done ? "✓ пройден" : `${t.steps} шаг.`}</em>
      </button>`).join("");
    overlay.querySelectorAll("[data-learn]").forEach(b => b.addEventListener("click", () => {
      dismissSheet(overlay);
      setTimeout(() => startTour(b.dataset.learn), 200);
    }));
  };
  renderLearn();
  overlay.querySelector("#s-learn-intro").addEventListener("click", () => { dismissSheet(overlay); setTimeout(() => startTour("intro"), 200); });
  overlay.querySelector("#s-learn-hints").addEventListener("change", e => setTourHints(e.target.checked));
  overlay.querySelector("#s-learn-reset").addEventListener("click", () => {
    resetTourProgress();
    dismissSheet(overlay);
    setTimeout(showWelcome, 200);
  });

  const autoRoot = overlay.querySelector("#st-auto-root");
  if (autoRoot) import("./automation.js").then(m => m.mountAutomation(autoRoot));
  const assembleRoot = overlay.querySelector("#st-assemble-root");
  if (assembleRoot) import("./assemble-settings.js").then(m => m.mountAssembleSettings(assembleRoot));
  const avRoot = overlay.querySelector("#st-av-root");
  if (avRoot) mountAntivirus(avRoot);
  overlay.querySelector("#s-open-av")?.addEventListener("click", () => showSection("st-av"));
  const permsRoot = overlay.querySelector("#st-perms-root");
  if (permsRoot) import("./permissions-ui.js").then(m => m.mountPermissions(permsRoot));

  const body = overlay.querySelector("#st-body");
  const layout = overlay.querySelector(".st-layout");
  const SECTION_KEY = "st-last-section";
  layout.classList.add("st-mode-list");
  const showSection = id => {
    layout.classList.remove("st-at-home");
    overlay.querySelectorAll(".st-sec").forEach(sec => sec.classList.toggle("on", sec.id === id));
    overlay.querySelectorAll(".st-nav-btn[data-st-go]").forEach(b => b.classList.toggle("on", b.dataset.stGo === id));
    body.scrollTop = 0;
    try { localStorage.setItem(SECTION_KEY, id); } catch (_) {}
  };
  overlay.querySelectorAll("[data-st-go]").forEach(b => b.addEventListener("click", () => {
    const find = overlay.querySelector("#st-find");
    if (find.value) { find.value = ""; applyFind(""); }
    showSection(b.dataset.stGo);
  }));

  const INNER = {
    "st-av": ".av-sw, .av-actions label",
    "st-assemble": ".ar-card h4, .ar-row, .ar-label, .as-adv summary",
    "st-auto": ".au-tabs button, .fl-t, .sp-card h4",
    "st-perms": ".pm-item",
  };
  const innerHits = q => Object.entries(INNER).flatMap(([id, sel]) => {
    const sec = overlay.querySelector(`#${id}`);
    if (!sec) return [];
    const name = sec.querySelector("h3")?.textContent.trim() || "";
    const out = name.toLowerCase().includes(q) ? [{ id, name, title: name, el: null }] : [];
    sec.querySelectorAll(sel).forEach(el => {
      const text = el.textContent.replace(/\s+/g, " ").trim();
      if (text.toLowerCase().includes(q)) out.push({ id, name, title: (el.querySelector("b")?.textContent || text).trim().slice(0, 80), el });
    });
    return out;
  });
  const paintInner = q => {
    const box = overlay.querySelector("#st-find-more");
    const hits = q.length > 1 ? innerHits(q) : [];
    box.hidden = !hits.length;
    box.innerHTML = hits.length ? `<div class="st-group-h">Внутри других вкладок</div>${hits.slice(0, 12).map((h, i) => `<button type="button" class="st-jump" data-jump="${i}"><b>${esc(h.title)}</b><span>${esc(h.title === h.name ? "открыть вкладку" : h.name)}</span></button>`).join("")}` : "";
    box.querySelectorAll("[data-jump]").forEach(b => b.addEventListener("click", () => {
      const hit = hits[Number(b.dataset.jump)];
      overlay.querySelector("#st-find").value = "";
      applyFind("");
      showSection(hit.id);
      if (!hit.el?.isConnected) return;
      if (hit.el.matches(".au-tabs button")) hit.el.click();
      hit.el.closest("details")?.setAttribute("open", "");
      hit.el.scrollIntoView({ block: "center" });
      hit.el.classList.add("st-flash");
      setTimeout(() => hit.el.classList.remove("st-flash"), 1600);
    }));
    return hits.length > 0;
  };

  const applyFind = q => {
    q = q.trim().toLowerCase();
    overlay.classList.toggle("st-finding", !!q);
    layout.classList.toggle("st-searching", !!q);
    let any = paintInner(q);
    overlay.querySelector(".st-fix").open = !!q;
    overlay.querySelectorAll(".st-sec").forEach(sec => {
      if (!q) { sec.querySelectorAll("[data-st-find]").forEach(el => { el.hidden = false; }); return; }
      const title = sec.querySelector("h3")?.textContent.toLowerCase() || "";
      let hit = 0;
      sec.querySelectorAll("[data-st-find]").forEach(el => {
        const ok = title.includes(q) || el.dataset.stFind.includes(q);
        el.hidden = !ok;
        if (ok) {
          hit++;
          let p = el.parentElement;
          while (p && p !== sec) {
            if (p.hasAttribute("data-st-find")) p.hidden = false;
            p = p.parentElement;
          }
        }
      });
      sec.classList.toggle("st-hit", hit > 0);
      if (hit) any = true;
    });
    overlay.querySelector("#st-find-empty").hidden = !q || any;
    if (!q) {
      showSection(overlay.querySelector(".st-nav-btn[data-st-go].on")?.dataset.stGo || "st-acc");
    }
  };
  const nav = overlay.querySelector(".st-nav");
  const navEdge = () => nav.classList.toggle("has-more", nav.scrollHeight - nav.scrollTop - nav.clientHeight > 6);
  nav.addEventListener("scroll", navEdge, { passive: true });
  new ResizeObserver(navEdge).observe(nav);
  overlay.querySelector("#st-find").addEventListener("input", e => applyFind(e.target.value));
  let last = "";
  try { last = localStorage.getItem(SECTION_KEY) || ""; } catch (_) {}
  if (/^st-[a-z-]+$/.test(last) && overlay.querySelector(`.st-sec#${last}`)) {
    showSection(last);
    overlay.querySelector(`.st-nav-btn[data-st-go="${last}"]`)?.scrollIntoView({ block: "nearest" });
  } else {
    showSection("st-acc");
  }

  overlay.querySelector("#s-acc-profile").addEventListener("click", () => {
    dismissSheet(overlay);
    switchTab("profile");
  });
  overlay.querySelector("#s-acc-preview")?.addEventListener("change", e => setPreviewRole(e.target.value || null));
  overlay.querySelector("#s-acc-logout").addEventListener("click", () => {
    dismissSheet(overlay);
    $("#logout-btn").click();
  });
  loadAvatars(overlay.querySelector(".st-acc"));

  const sessBox = overlay.querySelector("#s-acc-sessions");
  const sessCnt = overlay.querySelector("#s-sess-cnt");
  const sessKillAll = overlay.querySelector("#s-sess-kill-all");
  const fmtSessTime = iso => {
    if (!iso) return "";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "";
    const diffMin = Math.round((Date.now() - d.getTime()) / 60000);
    if (diffMin < 2) return "только что";
    if (diffMin < 60) return `${diffMin} мин назад`;
    const diffH = Math.round(diffMin / 60);
    if (diffH < 24) return `${diffH} ч назад`;
    return d.toLocaleString("ru-RU", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  };
  const fmtSessDate = iso => {
    if (!iso) return "";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "";
    return d.toLocaleDateString("ru-RU", { day: "numeric", month: "short", year: "numeric" });
  };
  const loadSessions = async () => {
    try {
      const dn = await invoke("device_name").catch(() => "");
      const data = await apiGet("/me/sessions", dn ? { device_name: dn } : undefined);
      const list = Array.isArray(data?.sessions) ? data.sessions : [];
      sessCnt.textContent = list.length ? String(list.length) : "";
      const othersCount = list.filter(s => !s.is_current).length;
      sessKillAll.hidden = othersCount === 0;
      if (!list.length) {
        sessBox.innerHTML = `<div class="st-sess-empty">Активных устройств нет.</div>`;
        return;
      }
      sessBox.innerHTML = list.map(s => {
        const meta = [];
        meta.push(s.is_current ? "Сейчас в сети" : `Активно ${fmtSessTime(s.last_used_at) || "недавно"}`);
        if (s.country && s.ip) meta.push(`${s.country} · ${s.ip}`);
        else if (s.ip) meta.push(s.ip);
        const created = fmtSessDate(s.created_at);
        if (created) meta.push(`Вход ${created}`);
        const isMobile = /android|iphone|ios|mobile/i.test(s.label || "");
        const name = s.label || "Desktop";
        return `<div class="st-row st-sess${s.is_current ? " st-sess-cur" : ""}" data-sess-row="${s.id}" data-sess-label="${esc(name)}" data-st-find="устройства сессии ${esc(name)} ${esc(s.ip || "")} ${esc(s.country || "")}">
          ${ic(isMobile ? ICONS.phone : ICONS.device)}
          <div class="st-text">
            <div class="st-sess-top">
              <b class="st-sess-name">${esc(name)}</b>
              ${s.is_current ? '<span class="st-sess-badge">Это устройство</span>' : ""}
              ${s.app_version ? `<span class="st-sess-ver">v${esc(s.app_version)}</span>` : ""}
            </div>
            <span>${esc(meta.join(" · "))}</span>
          </div>
          <div class="st-sess-acts">
            <button type="button" class="icon-btn st-sess-edit" data-sess-edit="${s.id}" title="Переименовать устройство" aria-label="Переименовать устройство"><svg viewBox="0 0 24 24" aria-hidden="true">${ICONS.pencil}</svg></button>
            ${s.is_current ? "" : `<button type="button" class="btn danger st-sess-kill" data-sess-id="${s.id}">Завершить</button>`}
          </div>
        </div>`;
      }).join("");
    } catch (_) {
      sessCnt.textContent = "";
      sessKillAll.hidden = true;
      sessBox.innerHTML = `<div class="st-sess-empty">Не удалось загрузить список устройств.</div>`;
    }
  };
  const startRename = rowEl => {
    const id = Number(rowEl.dataset.sessRow);
    const cur = rowEl.dataset.sessLabel || "";
    const top = rowEl.querySelector(".st-sess-top");
    if (!id || !top || top.querySelector(".st-sess-form")) return;
    const prevHtml = top.innerHTML;
    top.innerHTML = `<form class="st-sess-form"><input type="text" class="st-sess-inp" maxlength="60" value="${esc(cur)}" placeholder="Имя устройства"><button type="submit" class="btn st-sess-save">ОК</button><button type="button" class="btn st-sess-cancel">Отмена</button></form>`;
    const inp = top.querySelector(".st-sess-inp");
    const cancel = () => { top.innerHTML = prevHtml; };
    inp.focus();
    inp.select();
    inp.addEventListener("keydown", ev => { if (ev.key === "Escape") { ev.stopPropagation(); cancel(); } });
    top.querySelector(".st-sess-cancel").addEventListener("click", cancel);
    top.querySelector(".st-sess-form").addEventListener("submit", async ev => {
      ev.preventDefault();
      const label = inp.value.trim();
      if (!label) { cancel(); return; }
      if (label === cur) { cancel(); return; }
      inp.disabled = true;
      try {
        await apiPost(`/me/sessions/${id}/rename`, { label });
        toast("Название устройства обновлено", "ok");
        await loadSessions();
      } catch (err) {
        inp.disabled = false;
        toast(err?.message || "Не удалось переименовать", "err");
      }
    });
  };
  sessBox.addEventListener("click", async e => {
    const editBtn = e.target.closest(".st-sess-edit");
    if (editBtn) {
      const rowEl = editBtn.closest("[data-sess-row]");
      if (rowEl) startRename(rowEl);
      return;
    }
    const btn = e.target.closest(".st-sess-kill");
    if (!btn) return;
    const id = Number(btn.dataset.sessId);
    if (!id) return;
    const ok = await askConfirm("Завершить сессию? Это устройство сразу потеряет доступ и должно будет войти заново через /desktop.", { okText: "Завершить", danger: true });
    if (!ok) return;
    btn.disabled = true;
    try {
      await apiPost(`/me/sessions/${id}/revoke`);
      toast("Сессия завершена", "ok");
      await loadSessions();
    } catch (err) {
      btn.disabled = false;
      toast(err?.message || "Не удалось завершить сессию", "err");
    }
  });
  sessKillAll.addEventListener("click", async () => {
    const ok = await askConfirm("Завершить все остальные сессии? Все другие компьютеры потеряют доступ. Текущее устройство останется в сети.", { okText: "Завершить все", danger: true });
    if (!ok) return;
    sessKillAll.disabled = true;
    try {
      const res = await apiPost("/me/sessions/revoke-others");
      toast(`Завершено сессий: ${res?.revoked ?? 0}`, "ok");
      await loadSessions();
    } catch (err) {
      toast(err?.message || "Не удалось завершить сессии", "err");
    } finally {
      sessKillAll.disabled = false;
    }
  });
  loadSessions();

  overlay.querySelectorAll("[data-st-themecard]").forEach(b => b.addEventListener("click", () => {
    overlay.querySelectorAll("[data-st-themecard]").forEach(x => x.classList.toggle("on", x === b));
    const v = b.dataset.stThemecard;
    applyLook(v);
    applyTheme("dark");
  }));
  overlay.querySelectorAll("[data-st-glass]").forEach(b => b.addEventListener("click", () => {
    pick("data-st-glass", null, b.dataset.stGlass);
    applyGlass(b.dataset.stGlass);
  }));
  const demos = new window.ResizeObserver(list => { for (const e of list) glassLens(e.target); });
  overlay.querySelectorAll('.glass-demo:not([data-kind="matte"])').forEach(el => demos.observe(el));
  overlay.querySelectorAll("[data-st-accent]").forEach(b => b.addEventListener("click", () => {
    overlay.querySelectorAll("[data-st-accent]").forEach(x => x.classList.toggle("on", x === b));
    keepMyAccent();
    applyAccent(b.dataset.stAccent);
    refreshAppAtmos();
  }));
  overlay.querySelectorAll("[data-st-mix]").forEach(b => b.addEventListener("click", () => {
    pick("data-st-mix", null, b.dataset.stMix);
    setAtmosMix(b.dataset.stMix);
  }));
  overlay.querySelectorAll("[data-st-scale]").forEach(b => b.addEventListener("click", () => {
    pick("data-st-scale", null, b.dataset.stScale);
    applyScale(Number(b.dataset.stScale));
  }));
  overlay.querySelectorAll("[data-st-idle]").forEach(b => b.addEventListener("click", () => {
    pick("data-st-idle", null, b.dataset.stIdle);
    setIdleSceneMinutes(b.dataset.stIdle);
  }));
  overlay.querySelector("#s-idle-preview").addEventListener("click", () => showIdleScene());
  overlay.querySelectorAll("[data-st-motion]").forEach(b => b.addEventListener("click", () => {
    pick("data-st-motion", null, b.dataset.stMotion);
    applyMotion(b.dataset.stMotion);
  }));
  overlay.querySelectorAll("[data-st-season]").forEach(b => b.addEventListener("click", () => {
    pick("data-st-season", null, b.dataset.stSeason);
    applySeason(b.dataset.stSeason);
  }));
  overlay.querySelector("#s-backdrop").addEventListener("change", e => applyBackdrop(e.target.checked));
  overlay.querySelector("#s-season-fx").addEventListener("change", e => applySeasonFx(e.target.checked));
  overlay.querySelector("#s-fest").addEventListener("change", e => applyFestTheme(e.target.checked));
  overlay.querySelectorAll("[data-st-hero]").forEach(b => b.addEventListener("click", () => {
    pick("data-st-hero", null, b.dataset.stHero);
    applyHero(b.dataset.stHero);
  }));
  overlay.querySelector("#s-px-scene").addEventListener("click", openPixelScene);
  overlay.querySelector("#s-select-bar").addEventListener("change", e => setSelectBar(e.target.checked));
  overlay.querySelector("#s-sfx").addEventListener("change", e => applySfx(e.target.checked));

  overlay.querySelectorAll("[data-st-kind]").forEach(inp => inp.addEventListener("change", () => setNotifyKind(inp.dataset.stKind, inp.checked)));
  const kindsBox = overlay.querySelector("#st-kinds");
  const syncKinds = () => kindsBox.classList.toggle("st-off", !overlay.querySelector("#s-desktop-notify").checked);
  overlay.querySelector("#s-desktop-notify").addEventListener("change", syncKinds);
  overlay.querySelector("#s-notify-test").addEventListener("click", () => {
    sendNotification({ title: "Project", body: "Так выглядят уведомления программы" });
    toast("Отправлено. Если всплывашки нет, проверьте уведомления Windows и режим «Не беспокоить».", "info");
  });
  syncKinds();
  const saveQuiet = () => setQuietHours({
    on: overlay.querySelector("#s-quiet-on").checked,
    from: overlay.querySelector("#s-quiet-from").value || "23:00",
    to: overlay.querySelector("#s-quiet-to").value || "09:00",
  });
  ["#s-quiet-on", "#s-quiet-from", "#s-quiet-to"].forEach(sel => overlay.querySelector(sel).addEventListener("change", saveQuiet));
  overlay.querySelector("#s-pause").addEventListener("click", async () => {
    const p = await fetchPerson(state.telegramId);
    if (p) openPauseDialog(p, () => {});
    else toast("Не удалось загрузить ваш профиль.", "error");
  });

  overlay.querySelectorAll("[data-st-start]").forEach(b => b.addEventListener("click", () => {
    pick("data-st-start", null, b.dataset.stStart);
    setStartTab(b.dataset.stStart);
  }));
  overlay.querySelectorAll("[data-st-close]").forEach(b => b.addEventListener("click", async () => {
    const action = b.dataset.stClose;
    try {
      await invoke("set_close_action", { action });
      pick("data-st-close", null, action);
    } catch (e) {
      toast(e?.message || String(e), "error");
    }
  }));

  let lastPing = null;
  const ping = async () => {
    const el = overlay.querySelector("#s-ping");
    el.className = "st-ping";
    el.textContent = "проверяю…";
    const t0 = window.performance.now();
    try {
      await apiGet("/whoami");
      lastPing = Math.round(window.performance.now() - t0);
      el.textContent = `в сети · ${lastPing} мс`;
      el.classList.add(lastPing > 1500 ? "slow" : "ok");
    } catch (e) {
      lastPing = null;
      el.textContent = `нет связи: ${e.message}`;
      el.classList.add("bad");
    }
  };
  ping();
  overlay.querySelector("#s-ping-again").addEventListener("click", ping);
  overlay.querySelector("#s-copy-report").addEventListener("click", async () => {
    const lines = [
      `Project Desktop ${APP_VERSION}`,
      `Канал: ${updateChannel}`,
      `Система: ${navigator.userAgent}`,
      `Экран: ${window.screen.width}×${window.screen.height} @${window.devicePixelRatio}`,
      `Сервер: ${API_BASE} · ${lastPing == null ? "нет связи" : `${lastPing} мс`}`,
      `Роль: ${state.isAdmin ? "админ" : "участник"} · вкладка: ${state.activeTab}`,
      `Тема: ${document.documentElement.dataset.theme}/${document.documentElement.dataset.look} · масштаб ${currentScale()}%`,
      ...(lastFfmpegCheck || ["FFmpeg и NVENC: диагностика ещё не запускалась"]),
      `Время: ${new Date().toISOString()}`,
    ];
    try {
      await navigator.clipboard.writeText(lines.join("\n"));
      toast("Отчёт скопирован. Вставьте его в сообщение разработчику.");
    } catch (e) {
      toast(`Не удалось скопировать: ${e.message}`, "error");
    }
  });
}
$("#open-settings").addEventListener("click", openSettings);


const UPDATE_SOURCES = { auto: "Авто", github: "GitHub", server: "Сервер" };
const UPDATE_SOURCE_HINT = {
  auto: "Сначала GitHub, а если он не открывается, то сервер",
  github: "Только GitHub",
  server: "Только сервер, если GitHub у вас не открывается",
};
const SOURCE_LABEL = { github: "GitHub", server: "сервер" };

export async function openInstallsSheet() {
  const overlay = openSheet(`<h2>Копии программы</h2>
    <p class="inst-lead">Ищу Project Desktop на этом компьютере: в обычном месте, в папках пользователя и на дисках…</p>
    <div class="inst-list"><div class="skeleton-row"></div></div>
    <div class="sheet-actions"><button class="btn ghost" data-inst-reinstall>Переустановить начисто</button><button class="btn" data-close>Закрыть</button></div>`, "wide");
  overlay.querySelector("[data-close]").addEventListener("click", () => dismissSheet(overlay));
  overlay.querySelector("[data-inst-reinstall]").addEventListener("click", () => { dismissSheet(overlay); reinstallApp(); });
  const render = async () => {
    let list = [];
    try { list = await invoke("find_installs"); } catch (e) {
      overlay.querySelector(".inst-list").innerHTML = `<div class="inst-note bad">Не удалось поискать: ${esc(String(e))}</div>`;
      return;
    }
    const others = list.filter(it => !it.current);
    const current = list.find(it => it.current);
    overlay.querySelector(".inst-lead").textContent = others.length
      ? `Найдено копий: ${list.length}. Запущена отмеченная, остальные лишние: из-за них открывают не ту программу, а ярлык ведёт на старую.`
      : current && !current.standard
        ? "Других копий нет, но эта лежит не в обычном месте (папку переносили или это портативная копия), такая хуже обновляется. «Переустановить начисто» поставит программу как положено."
        : "Других копий нет, всё в порядке.";
    overlay.querySelector(".inst-list").innerHTML = list.map(it => `
      <div class="inst-row${it.current ? " cur" : ""}">
        <div class="inst-main">
          <b>${esc(it.version)}${it.channel === "alpha" ? " · альфа" : ""}</b>
          <span>${esc(it.path)}</span>
          <em>${it.current ? "запущена сейчас" : ""}${it.standard ? `${it.current ? " · " : ""}обычная установка` : it.portable ? `${it.current ? " · " : ""}портативная папка` : `${it.current ? " · " : ""}папка перенесена вручную`}</em>
        </div>
        ${it.current ? `<span class="inst-tag">эта</span>` : `<button class="btn ghost danger" data-inst-remove="${esc(it.path)}">Удалить</button>`}
      </div>`).join("") || `<div class="inst-note">Не нашлось ни одной копии. Похоже, программа запущена из папки разработки.</div>`;
    overlay.querySelectorAll("[data-inst-remove]").forEach(btn => btn.addEventListener("click", async () => {
      const path = btn.dataset.instRemove;
      if (!await askConfirm(`Удалить копию программы?\n\n${path}\n\nПапка удалится вместе с ярлыками, которые на неё ведут. Ваши настройки и вход общие для всех копий, они останутся.`, { yes: "Удалить" })) return;
      btn.disabled = true; btn.textContent = "Удаляю…";
      try {
        const shortcuts = await invoke("remove_install", { path });
        toast(`Копия удалена${shortcuts ? `, ярлыков убрано: ${shortcuts}` : ""}.`, "success");
      } catch (e) { toast(String(e), "error"); }
      render();
    }));
  };
  render();
}

export async function reinstallApp() {
  if (!await askConfirm("Переустановить программу начисто?\n\nСкачаю установщик (GitHub или сервер, как выбрано в «Источник обновлений»), программа закроется, установится в обычное место и откроется сама. Настройки и вход сохранятся.", { yes: "Переустановить" })) return;
  const overlay = openSheet(`<h2>Переустановка…</h2>
    <div class="update-progress-track"><div class="update-progress-fill" id="rei-fill"></div></div>
    <div id="rei-status" style="color:var(--ink-soft); font-size:12.5px;">Скачиваю установщик…</div>`);
  const fill = overlay.querySelector("#rei-fill");
  const status = overlay.querySelector("#rei-status");
  let from = "";
  const unSource = await listen("update-source", e => { from = e.payload; status.textContent = `Скачиваю установщик (${from})…`; });
  const unProgress = await listen("update-progress", e => {
    const pct = Math.max(0, Math.min(100, e.payload));
    fill.style.width = pct + "%";
    status.textContent = pct < 100 ? `Скачано ${pct}%${from ? ` · ${from}` : ""}` : "Запускаю установщик. Программа закроется и откроется снова…";
  });
  try {
    await invoke("reinstall_app");
  } catch (e) {
    unSource(); unProgress();
    status.textContent = `Не получилось: ${e}`;
    status.style.color = "var(--s-stop)";
    const actions = document.createElement("div");
    actions.className = "sheet-actions";
    actions.innerHTML = `<button type="button" class="btn" data-close>Закрыть</button>`;
    status.after(actions);
    actions.querySelector("[data-close]").addEventListener("click", () => dismissSheet(overlay));
  }
}

const INSTALLS_HINT_KEY = "project_installs_hint_at";
async function maybeHintInstalls() {
  try {
    if (Date.now() - Number(localStorage.getItem(INSTALLS_HINT_KEY) || 0) < 7 * 24 * 60 * 60 * 1000) return;
    localStorage.setItem(INSTALLS_HINT_KEY, String(Date.now()));
  } catch (_) { return; }
  let list = [];
  try { list = await invoke("find_installs"); } catch (_) { return; }
  const others = list.filter(it => !it.current).length;
  if (!others) return;
  const overlay = openSheet(`<h2>Найдены другие копии программы</h2>
    <p style="color:var(--ink-soft); font-size:13px;">На компьютере ещё ${others} ${others === 1 ? "копия" : "копии"} Project Desktop. Из-за них легко открыть старую версию, и она не обновится. Посмотрите список и уберите лишние.</p>
    <div class="sheet-actions"><button class="btn ghost" data-no>Не сейчас</button><button class="btn primary" data-yes>Показать копии</button></div>`);
  overlay.querySelector("[data-no]").addEventListener("click", () => dismissSheet(overlay));
  overlay.querySelector("[data-yes]").addEventListener("click", () => { dismissSheet(overlay); openInstallsSheet(); });
}


const AUTO_CHECK_THROTTLE_MS = 4 * 60 * 60 * 1000;
const AUTO_CHECK_STORAGE_KEY = "project_last_update_check_at";

async function reportFailedUpdate() {
  try {
    const msg = await invoke("update_failure");
    if (msg) toast(msg, "error");
  } catch (_) { }
}

export function maybeAutoCheckUpdates() {
  reportFailedUpdate();
  autoCheckIfDue();
  setTimeout(maybeHintInstalls, 20000); // DevSkim: ignore DS172411
}

function autoCheckIfDue() {
  let last = 0;
  try {
    last = Number(localStorage.getItem(AUTO_CHECK_STORAGE_KEY) || 0);
  } catch {
  }
  if (Date.now() - last < AUTO_CHECK_THROTTLE_MS) return;
  checkForUpdates(true).then(result => {
    if (result !== "none" && result !== "declined") return;
    try {
      localStorage.setItem(AUTO_CHECK_STORAGE_KEY, String(Date.now()));
    } catch {
    }
  });
}

setInterval(() => { if (document.visibilityState === "visible") autoCheckIfDue(); }, 30 * 60 * 1000);

const SIGNAL_KEY = "project_update_signal";
const versionKey = v => (/^(\d+)\.(\d+)\.(\d+)/.exec(v || "") || []).slice(1).map(Number);
let signalTries = 0;

export async function onUpdateSignal(version) {
  const next = versionKey(version), own = versionKey(APP_VERSION);
  const step = next.map((n, i) => n - own[i]).find(Boolean);
  if (!own.length || !(step > 0) || localStorage.getItem(SIGNAL_KEY) === version || signalTries >= 3) return;
  if (document.visibilityState !== "visible" || updateInstalling || document.querySelector(".overlay")) return;
  signalTries += 1;
  if (await checkForUpdates(true, true) === "declined") localStorage.setItem(SIGNAL_KEY, version);
}

export async function checkForUpdates(silent, force = !silent) {
  try {
    const update = await invoke("check_for_update", { force });
    if (!update) {
      if (!silent) toast("У вас уже последняя версия.");
      return "none";
    }
    const yes = await confirmUpdateSheet(update);
    if (!yes) return "declined";
    await installUpdate();
    return "installing";
  } catch (e) {
    if (!silent) toast(`Не удалось проверить обновления: ${e}`, "error");
    else updateLog.error(`тихая автопроверка при старте не удалась: ${e}`);
  }
}

function confirmUpdateSheet(update) {
  return new Promise(resolve => {
    const overlay = openSheet(`
      <h2>Доступно обновление ${esc(update.version)}</h2>
      ${update.source ? `<div style="color:var(--ink-dim); font-size:12px; margin:-4px 0 8px;">Скачается с: ${esc(SOURCE_LABEL[update.source] || update.source)}</div>` : ""}
      ${changesHtml(update.notes, 12) ? `<div class="st-changes in-sheet">${changesHtml(update.notes, 12)}</div>` : `<div style="color:var(--ink-soft); font-size:13px; white-space:pre-wrap; max-height:200px; overflow:auto; margin-bottom:6px;">${esc(update.notes || "Без описания изменений.")}</div>`}
      <div class="sheet-actions">
        <button class="btn ghost" data-no>Позже</button>
        <button class="btn primary" data-yes>Обновить и перезапустить</button>
      </div>
    `);
    overlay.querySelector("[data-no]").addEventListener("click", () => { overlay.remove(); resolve(false); });
    overlay.querySelector("[data-yes]").addEventListener("click", () => { overlay.remove(); resolve(true); });
    overlay.addEventListener("sheet-dismissed", () => resolve(false));
  });
}

let updateInstalling = false;

export async function installUpdate() {
  if (updateInstalling) { toast("Обновление уже скачивается, подождите.", "error"); return; }
  updateInstalling = true;
  const overlay = openSheet(`
    <h2>Устанавливаю обновление…</h2>
    <div class="update-progress-track"><div class="update-progress-fill" id="upd-fill"></div></div>
    <div id="upd-status" style="color:var(--ink-soft); font-size:12.5px;">Скачивание…</div>
  `);
  const fill = overlay.querySelector("#upd-fill");
  const statusEl = overlay.querySelector("#upd-status");
  const unlisten = await listen("update-progress", event => {
    const pct = Math.max(0, Math.min(100, event.payload));
    fill.style.width = pct + "%";
    statusEl.textContent = pct < 100 ? `Скачано ${pct}%` : "Устанавливаю…";
  });
  const unlistenRetry = await listen("update-retry", event => {
    const retry = event.payload;
    const attempt = typeof retry === "object" && retry ? retry.attempt : retry;
    const of = typeof retry === "object" && retry && retry.of ? retry.of : 6;
    const reason = typeof retry === "object" && retry ? retry.reason : "Временный сбой сети";
    fill.style.width = "0%";
    statusEl.textContent = `${reason}. Повторная попытка ${attempt}/${of}…`;
  });
  const unlistenSource = await listen("update-source", event => {
    fill.style.width = "0%";
    statusEl.textContent = `Скачиваю с: ${event.payload}…`;
  });
  try {
    await invoke("download_and_apply_update");
  } catch (e) {
    unlisten();
    unlistenRetry();
    unlistenSource();
    updateInstalling = false;
    statusEl.textContent = `Не удалось завершить обновление: ${e}`;
    statusEl.style.color = "var(--s-stop)";
    statusEl.style.whiteSpace = "pre-wrap";
    const actions = document.createElement("div");
    actions.className = "sheet-actions";
    actions.innerHTML = `<button type="button" class="btn primary" data-update-retry>Повторить скачивание</button>`
      + `<button type="button" class="btn" data-update-server>Скачать с сервера</button>`
      + `<button type="button" class="btn ghost" data-update-reinstall>Переустановить начисто</button>`
      + `<button type="button" class="btn" data-update-close>Закрыть</button>`;
    statusEl.after(actions);
    actions.querySelector("[data-update-retry]").addEventListener("click", () => {
      dismissSheet(overlay);
      installUpdate();
    });
    actions.querySelector("[data-update-server]").addEventListener("click", async () => {
      try { await invoke("set_update_source", { source: "server" }); } catch (_) { }
      dismissSheet(overlay);
      installUpdate();
    });
    actions.querySelector("[data-update-reinstall]").addEventListener("click", () => {
      dismissSheet(overlay);
      reinstallApp();
    });
    actions.querySelector("[data-update-close]").addEventListener("click", () => dismissSheet(overlay));
  }
}
