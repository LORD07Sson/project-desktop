
import { invoke, listen, openExternal, pickInputFiles, pickInputFile, pickOutputFile, revealInFolder } from "./tauri.js";
import { $, plural } from "./utils.js";
import { toast, clientHeaders, apiGet } from "./api.js";
import {
  ltSearchSteam, ltFeatured, ltCheckSources, ltGameDetails,
  ltIsLoggedIn, ltSession, ltSaveSession, ltClearSession,
  ltManifestDownloadUrl, ltUsage, ltDlcGenerateUrl, ltDenuvoDownloadUrl, ltDenuvoListings, ltDenuvoFixes,
  ltSetApiConfig, ltTakeLegacySession, ltOnSessionChange, ltFetchUser, ltDepotInfo, ltRedeemBotCode, ltPkceStart, ltPkceExchange, ltEnsureFresh } from "./luatools-api.js";
import { setLuatoolsDropHandler } from "./file-drop.js";
import { parseLua, setDepotLocked, setDepotEnabled, setDepotManifest } from "./luatools-parser.js";

const errMsg = e => (e && typeof e === "object" && e.message) ? e.message : String(e ?? "Ошибка");
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
function md(src) {
  if (!src) return "";
  let html = esc(src)
    .replace(/^### (.+)$/gm, "<h4>$1</h4>")
    .replace(/^## (.+)$/gm, "<h3>$1</h3>")
    .replace(/^# (.+)$/gm, "<h3>$1</h3>")
    .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
    .replace(/\*(.+?)\*/g, "<em>$1</em>")
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>')
    .replace(/^- (.+)$/gm, "<li>$1</li>")
    .replace(/(<li>.+<\/li>\n?)+/g, m => "<ul>" + m.replace(/\n/g, "") + "</ul>")
    .replace(/\n\n+/g, "</p><p>")
    .replace(/(<\/h[34]>|<\/ul>)\n/g, "$1")
    .replace(/\n/g, "<br>");
  return "<p>" + html + "</p>";
}
const fmtSize = b => b > 1073741824 ? (b / 1073741824).toFixed(1) + " GB" : b > 1048576 ? (b / 1048576).toFixed(1) + " MB" : (b / 1024).toFixed(1) + " KB";
const fmtDate = ts => ts ? new Date(ts * 1000).toLocaleDateString() : "—";

let loaded = false;
let steamInfo = null;
let installedList = [];
let pluginStatus = null;
let currentPage = "home";
let onboardingDone = false;
let hardwareAppIds = new Set();
let ltConfig = {};
let gameNames = {};

const DL_HISTORY_KEY = "lt_dl_history";
const dlQueue = { items: [], history: loadDlHistory() };
let dlIdCounter = 0;
const retryFns = new Map();
const inflight = new Set();

function loadDlHistory() {
  try { return JSON.parse(localStorage.getItem(DL_HISTORY_KEY) || "[]").slice(0, 20); } catch { return []; }
}
function saveDlHistory() {
  try {
    const slim = dlQueue.history.slice(0, 20).map(({ id, label, appId, status, error, startTime }) => ({ id, label, appId, status, error, startTime }));
    localStorage.setItem(DL_HISTORY_KEY, JSON.stringify(slim));
  } catch { }
}

function queueAdd(label, appId) {
  const item = { id: ++dlIdCounter, label, appId, status: "pending", progress: 0, error: null, startTime: Date.now() };
  dlQueue.items.push(item);
  syncNavBadges();
  return item;
}
const outdatedGames = new Set();
function syncNavBadges() {
  const body = $("#luatools-body");
  if (!body?.querySelector(".lt-sidebar")) return;
  const put = (page, text, cls, title) => {
    const nav = body.querySelector(`.lt-nav[data-page="${page}"]`);
    if (!nav) return;
    let b = nav.querySelector(".lt-nav-badge");
    if (!text) { b?.remove(); return; }
    if (!b) { b = document.createElement("span"); nav.append(b); }
    b.className = `lt-nav-badge${cls ? ` ${cls}` : ""}`;
    b.textContent = text;
    b.title = title || "";
  };
  const active = dlQueue.items.length;
  put("downloads", active ? String(active) : "", "is-run", active ? `В очереди и в работе: ${active}` : "");
  const n = installedList.length, old = [...outdatedGames].filter(id => installedList.some(i => i.app_id === id)).length;
  put("manage", n ? String(n) : "", old ? "is-warn" : "", old ? `Устаревшие манифесты у ${old} из ${n} игр` : `Игр с lua: ${n}`);
  const upd = modeUpdate();
  put("mode", upd ? "↑" : "", "is-warn", upd ? `Доступно обновление ${upd.mode.title} ${upd.latest}` : "");
  put("plugin", pluginStatus && !pluginStatus.installed ? "!" : "", "is-bad", "Плагин не установлен");
}
function scanOutdated() {
  forEachOutdated(installedList.map(i => i.app_id), (id, list) => {
    if (list.length) outdatedGames.add(id); else outdatedGames.delete(id);
    syncNavBadges();
  });
}
function queueDone(item, ok, err) {
  item.status = ok ? "done" : "error";
  item.error = err || null;
  item.progress = 100;
  dlQueue.items = dlQueue.items.filter(i => i.id !== item.id);
  dlQueue.history.unshift(item);
  dlQueue.history.length = Math.min(dlQueue.history.length, 20);
  saveDlHistory();
  syncNavBadges();
  if (currentPage === "downloads") renderPage("downloads");
  queuePump();
}
function queuePump() {
  if (dlQueue.items.some(i => i.status === "downloading" || i.status === "installing")) return;
  const next = dlQueue.items.find(i => i.status === "pending" && i._go);
  if (next) { const go = next._go; next._go = null; go(); }
}
function queueTurn(item) {
  return new Promise((resolve, reject) => {
    item._go = resolve;
    item._cancel = () => reject(new Error("cancelled"));
    queuePump();
  });
}
function queueCancel(id) {
  const item = dlQueue.items.find(i => i.id === id && i.status === "pending");
  if (!item) return;
  item._cancel?.();
  queueDone(item, false, "Отменено");
}
function queueMove(id, dir) {
  const idx = dlQueue.items.findIndex(i => i.id === id);
  const to = idx + dir;
  if (idx < 0 || to < 0 || to >= dlQueue.items.length) return;
  if (dlQueue.items[to].status !== "pending" || dlQueue.items[idx].status !== "pending") return;
  [dlQueue.items[idx], dlQueue.items[to]] = [dlQueue.items[to], dlQueue.items[idx]];
  if (currentPage === "downloads") renderPage("downloads");
}
async function confirmOverwrite(appId) {
  if (!installedList.some(i => i.app_id === appId)) return true;
  return confirmAction(`Lua для ${gameName(appId)} уже установлен. Заменить его? Текущий файл сохранится в пресетах (auto).`);
}

function queueStatus(item, status, progress) {
  item.status = status;
  if (progress != null) item.progress = progress;
  if (currentPage === "downloads") renderPage("downloads");
}

async function withBusy(btn, fn) {
  if (!btn || btn.disabled) return;
  btn.disabled = true;
  try { return await fn(); } finally { if (btn.isConnected) btn.disabled = false; }
}


let _namesLoading = null;
function gameName(appId) { return gameNames[appId] || String(appId); }

async function loadGameNames() {
  if (Object.keys(gameNames).length) return;
  if (_namesLoading) return _namesLoading;
  _namesLoading = (async () => {
    try {
      const raw = await invoke("lt_applist_mirror");
      const data = JSON.parse(raw);
      const apps = Array.isArray(data) ? data : (data?.applist?.apps || data?.apps || []);
      for (const a of apps) if (a.appid && a.name) gameNames[a.appid] = a.name;
    } catch { }
    try {
      invoke("lt_gamelist_sync").catch(() => {});
      const kinds = ["games", "dlc", "hardware", "software", "videos"];
      const lists = await Promise.all(kinds.map(kind => invoke("lt_gamelist_read_kind", { kind }).then(JSON.parse).catch(() => [])));
      lists.forEach((list, i) => {
        const nonGame = i >= 2;
        for (const a of list) {
          if (!a.appid) continue;
          if (a.name) gameNames[a.appid] = a.name;
          if (nonGame) hardwareAppIds.add(a.appid);
        }
      });
    } catch { }
    if (Object.keys(gameNames).length && ["home", "builds", "manage"].includes(currentPage)) renderPage(currentPage);
    _namesLoading = null;
  })();
  return _namesLoading;
}


export function openDetailFromDeepLink(appId, kind) {
  if (kind === "game" || kind === "install") openDetail(appId);
}

export async function loadLuatools() {
  const body = $("#luatools-body");
  if (!body) return;
  if (!loaded) {
    body.innerHTML = shell();
    attachGlobal(body);
    loaded = true;
  }
  await refreshAll(body);
}

function shell() {
  return `<div class="lt-shell">
  <nav class="lt-sidebar">
    <div class="lt-sidebar-top">
      <button class="lt-nav active" data-page="home"><svg class="lt-icon" viewBox="0 0 24 24"><path d="M3 12l2-2m0 0l7-7 7 7M5 10v10a1 1 0 001 1h3m10-11l2 2m-2-2v10a1 1 0 01-1 1h-3m-4 0a1 1 0 01-1-1v-4a1 1 0 011-1h2a1 1 0 011 1v4a1 1 0 01-1 1h-2z"/></svg> Главная</button>
      <button class="lt-nav" data-page="add"><svg class="lt-icon" viewBox="0 0 24 24"><path d="M12 4v16m8-8H4"/></svg> Добавить</button>
      <button class="lt-nav" data-page="manage"><svg class="lt-icon" viewBox="0 0 24 24"><path d="M3 7v10a2 2 0 002 2h14a2 2 0 002-2V9a2 2 0 00-2-2h-6l-2-2H5a2 2 0 00-2 2z"/></svg> Управление</button>
      <button class="lt-nav" data-page="tools"><svg class="lt-icon" viewBox="0 0 24 24"><path d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.066 2.573c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.573 1.066c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.066-2.573c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.573-1.066z"/><circle cx="12" cy="12" r="3"/></svg> Инструменты</button>
      <button class="lt-nav" data-page="mode"><svg class="lt-icon" viewBox="0 0 24 24"><path d="M4 6h16M4 12h16m-7 6h7"/></svg> Режим</button>
      <button class="lt-nav" data-page="fixes"><svg class="lt-icon" viewBox="0 0 24 24"><path d="M11 4H4a2 2 0 00-2 2v14a2 2 0 002 2h14a2 2 0 002-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 013 3L12 15l-4 1 1-4 9.5-9.5z"/></svg> Фиксы</button>
      <button class="lt-nav" data-page="plugin"><svg class="lt-icon" viewBox="0 0 24 24"><path d="M13 10V3L4 14h7v7l9-11h-7z"/></svg> Плагин</button>
      <button class="lt-nav" data-page="library"><svg class="lt-icon" viewBox="0 0 24 24"><path d="M4 6h16M4 10h16M4 14h16M4 18h16"/></svg> Библиотека</button>
      <button class="lt-nav" data-page="profiles"><svg class="lt-icon" viewBox="0 0 24 24"><path d="M17 21v-2a4 4 0 00-4-4H5a4 4 0 00-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 00-3-3.87m-4-12a4 4 0 010 7.75"/></svg> Профили</button>
    </div>
    <div class="lt-sidebar-bottom">
      <button class="lt-nav lt-nav-action" id="lt-restart-steam"><svg class="lt-icon" viewBox="0 0 24 24"><path d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15"/></svg> Перезапустить Steam</button>
      <button class="lt-nav" data-page="downloads"><svg class="lt-icon" viewBox="0 0 24 24"><path d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4"/></svg> Загрузки</button>
      <button class="lt-nav" data-page="settings"><svg class="lt-icon" viewBox="0 0 24 24"><path d="M12 6V4m0 2a2 2 0 100 4m0-4a2 2 0 110 4m-6 8a2 2 0 100-4m0 4a2 2 0 110-4m0 4v2m0-6V4m6 6v10m6-2a2 2 0 100-4m0 4a2 2 0 110-4m0 4v2m0-6V4"/></svg> Настройки</button>
    </div>
    <div class="lt-sidebar-ver" id="lt-sidebar-ver"></div>
  </nav>
  <main class="lt-main"><div class="lt-page-content" id="lt-page-content"></div></main>
</div>`;
}

function attachDropZone(body) {
  body.addEventListener("dragover", e => {
    if (e.target.closest(".lt-drop-zone")) { e.preventDefault(); e.dataTransfer.dropEffect = "copy"; }
  });
  body.addEventListener("dragenter", e => {
    const zone = e.target.closest(".lt-drop-zone");
    if (zone) zone.classList.add("lt-drop-active");
  });
  body.addEventListener("dragleave", e => {
    const zone = e.target.closest(".lt-drop-zone");
    if (zone && !zone.contains(e.relatedTarget)) zone.classList.remove("lt-drop-active");
  });
  body.addEventListener("drop", async e => {
    const zone = e.target.closest(".lt-drop-zone");
    if (!zone) return;
    e.preventDefault();
    zone.classList.remove("lt-drop-active");

    const text = e.dataTransfer.getData("text/plain");
    if (text) {
      const m = text.match(/(?:store\.steampowered\.com\/app|steamdb\.info\/app)\/(\d+)/);
      if (m) { openDetail(parseInt(m[1], 10)); return; }
    }

  });

  setLuatoolsDropHandler(paths => installPaths(paths, body));
}

async function installPaths(paths, body) {
  const validExt = /\.(lua|manifest|zip)$/i;
  {
    const files = paths.filter(p => validExt.test(p));
    if (!files.length) { toast("Неподдерживаемый формат файла (нужен .lua, .manifest или .zip)", "warn"); return; }
    for (const path of files) {
      const name = path.split(/[\\/]/).pop();
      const appIdMatch = name.match(/^(\d+)[._]/);
      const appId = appIdMatch ? parseInt(appIdMatch[1], 10) : 0;
      try {
        await invoke("lt_install_file", { path, appId, autoUpdate: false });
        toast(`Установлено: ${name}`, "ok");
      } catch (err) { toast(`${name}: ${errMsg(err)}`, "error"); }
    }
    refreshAll(body);
  }
}

const HEADER_KEY = "lt_header_urls";
let headerUrls = {};
try { headerUrls = JSON.parse(localStorage.getItem(HEADER_KEY) || "{}") || {}; } catch { headerUrls = {}; }
const imgCache = new Map();
function headerImageFor(appId) {
  if (!imgCache.has(appId)) imgCache.set(appId, ltGameDetails(String(appId)).then(d => {
    if (d?.name && !gameNames[appId]) gameNames[appId] = d.name;
    const url = d?.header_image || null;
    if (url) {
      headerUrls[appId] = url;
      try { localStorage.setItem(HEADER_KEY, JSON.stringify(headerUrls)); } catch { }
    }
    return url;
  }).catch(() => null));
  return imgCache.get(appId);
}
function attachImageFallback(body) {
  body.addEventListener("error", async e => {
    const img = e.target;
    if (img?.tagName !== "IMG") return;
    if (img.classList.contains("lt-ach-icon")) { img.style.visibility = "hidden"; return; }
    if (!img.dataset?.ltImg) return;
    const stage = img.dataset.ltStage || "";
    if (!stage) {
      img.dataset.ltStage = "details";
      const url = await headerImageFor(img.dataset.ltImg);
      if (url && url !== img.src) { img.src = url; return; }
    }
    img.dataset.ltStage = "dead";
    img.removeAttribute("src");
    img.classList.add("lt-img-missing");
  }, true);
}

function attachGlobal(body) {
  attachDropZone(body);
  attachImageFallback(body);
  listen("lt-store-add", ev => handleStoreAdd(Number(ev.payload)));
  listen("lt-download-progress", ev => {
    const { url, percent } = ev.payload || {};
    const active = dlQueue.items.find(i => i._url === url);
    if (active) { active.progress = percent; if (currentPage === "downloads") renderPage("downloads"); }
  });
  listen("renpy-tl-progress", ev => {
    const p = ev.payload || {};
    if (p.key && p.state) {
      renpyTlProgress.set(p.key, p.state);
      for (const fn of renpyTlListeners) {
        try { fn(p.key, p.state); } catch { }
      }
    }
  });
  body.addEventListener("click", e => {
    const link = e.target.closest('a[target="_blank"][href^="http"]');
    if (link) { e.preventDefault(); openExternal(link.href).catch(err => toast(errMsg(err), "error")); return; }

    const nav = e.target.closest("[data-page]:not(#lt-page-content)");
    if (nav) { switchPage(nav.dataset.page); return; }
    if (e.target.closest("#lt-restart-steam")) { doRestartSteam(); return; }
    if (e.target.closest("#lt-back-btn")) { goBackPlace("home"); return; }
    if (e.target.closest("#lt-login-btn")) { doLogin(); return; }
    if (e.target.closest("#lt-code-btn")) { doCodeLogin(); return; }
    if (e.target.closest("#lt-logout-btn")) {
      ltClearSession();
      invoke("lt_config_set", { key: "session_enc", value: null }).catch(() => {});
      updateAuthUI();
      return;
    }

    const mv = e.target.closest("[data-dl-move]");
    if (mv) { const [id, dir] = mv.dataset.dlMove.split(":").map(Number); queueMove(id, dir); return; }
    const cancel = e.target.closest("[data-dl-cancel]");
    if (cancel) { queueCancel(Number(cancel.dataset.dlCancel)); return; }
    const retry = e.target.closest("[data-dl-retry]");
    if (retry) {
      const fn = retryFns.get(parseInt(retry.dataset.dlRetry, 10));
      if (fn) { retry.disabled = true; fn(); }
      return;
    }

    const dl = e.target.closest("[data-dl-source]");
    if (dl) { doDownload(parseInt(dl.dataset.appid, 10), dl.dataset.dlSource, dl.dataset.gameName || ""); return; }

    const alt = e.target.closest("[data-dl-alt]");
    if (alt) { doAltDownload(parseInt(alt.dataset.appid, 10), alt.dataset.dlAlt, alt.dataset.gameName || ""); return; }

    const rm = e.target.closest("[data-remove-appid]");
    if (rm) { e.stopPropagation(); doRemove(parseInt(rm.dataset.removeAppid, 10)); return; }

    const lockBtn = e.target.closest("[data-lock-depot]");
    if (lockBtn) { doToggleLock(parseInt(lockBtn.dataset.lockAppid, 10), parseInt(lockBtn.dataset.lockDepot, 10), lockBtn.dataset.lockAction === "lock"); return; }

    const enableBtn = e.target.closest("[data-enable-depot]");
    if (enableBtn) { doToggleEnable(parseInt(enableBtn.dataset.enableAppid, 10), parseInt(enableBtn.dataset.enableDepot, 10), enableBtn.dataset.enableAction === "enable"); return; }

    const card = e.target.closest("[data-appid]:not([data-dl-source]):not([data-remove-appid])");
    if (card) {
      const id = parseInt(card.dataset.appid, 10);
      if (currentPage === "manage" && card.classList.contains("lt-gc")) openGameDrawer(id);
      else openDetail(id);
    }
  });
}

function switchPage(page) {
  currentPage = page;
  const body = $("#luatools-body");
  if (!body) return;
  body.querySelectorAll(".lt-nav[data-page]").forEach(b => b.classList.toggle("active", b.dataset.page === page));
  scrollMainTop();
  return renderPage(page);
}
function scrollMainTop() { $("#luatools-body .lt-main")?.scrollTo(0, 0); }

// «Назад» из карточки игры или фикса — на ту же страницу и то же место списка.
let backPlace = null;
function rememberPlace() {
  if (currentPage === "detail") return;
  backPlace = { page: currentPage, y: $("#luatools-body .lt-main")?.scrollTop || 0 };
}
async function goBackPlace(fallback) {
  const p = backPlace || { page: fallback, y: 0 };
  backPlace = null;
  await switchPage(p.page || fallback);
  const put = () => $("#luatools-body .lt-main")?.scrollTo(0, p.y);
  put(); requestAnimationFrame(put); setTimeout(put, 250);
}

async function renderPage(page) {
  const el = $("#lt-page-content");
  if (!el) return;
  const renderers = { home: renderHome, builds: renderBuilds, add: renderAdd, manage: renderManage, tools: renderTools, mode: renderMode, fixes: renderFixes, plugin: renderPlugin, downloads: renderDownloads, settings: renderSettings, library: renderLibrary, profiles: renderProfiles };
  const fn = renderers[page];
  el.dataset.page = page;
  if (fn) await fn(el);
  syncNavBadges();
}

async function refreshAll(body) {
  try { steamInfo = await invoke("lt_steam_info"); } catch { steamInfo = null; }
  try { pluginStatus = await invoke("lt_plugin_status"); } catch { pluginStatus = null; }
  try { installedList = await invoke("lt_list_installed"); } catch { installedList = []; }
  try { ltConfig = await invoke("lt_config_get") || {}; } catch { ltConfig = {}; }
  if (ltConfig.api_base) ltSetApiConfig({ api_base: ltConfig.api_base, manifest_backend_url: ltConfig.manifest_backend_url });
  await restoreEncryptedSession();
  await ltEnsureFresh().catch(() => {});
  if (ltConfig.store_button) invoke("lt_store_button_state").catch(() => {});
  if (ltConfig.filter_hardware !== false) {
    invoke("lt_hardware_appids").then(ids => { for (const id of ids) hardwareAppIds.add(id); }).catch(() => {});
  }
  loadGameNames();
  syncNavBadges();
  scanOutdated();
  checkModeUpdates();
  const ver = body.querySelector("#lt-sidebar-ver");
  if (ver) {
    const v = pluginStatus?.installed ? `v${String(pluginStatus.version || "?").replace(/^v/i, "")}` : "";
    ver.textContent = [v, ltIsLoggedIn() ? "Выполнен вход" : ""].filter(Boolean).join(" · ");
  }

  try { onboardingDone = !!localStorage.getItem("lt_onboarded"); } catch { onboardingDone = true; }
  if (!onboardingDone) {
    renderOnboarding($("#lt-page-content"));
    return;
  }
  renderPage(currentPage);
}

function updateAuthUI() {
  for (const el of document.querySelectorAll(".lt-auth-area")) {
    if (el.dataset.variant === "row") {
      const u = ltSession()?.user;
      const who = u?.user_metadata?.full_name || u?.user_metadata?.name || u?.email || "";
      el.innerHTML = ltIsLoggedIn()
        ? `<span>Выполнен вход${who ? ` как ${esc(who)}` : ""}</span><button id="lt-logout-btn" class="lt-btn lt-btn-sm lt-hi-action">Выйти</button>`
        : `<span class="lt-muted">Вход в lua.tools не выполнен</span><button id="lt-login-btn" class="lt-btn lt-btn-sm lt-hi-action">Войти</button><button id="lt-code-btn" class="lt-btn lt-btn-sm lt-hi-action">Код от бота</button>`;
      continue;
    }
    if (ltIsLoggedIn()) {
      const u = ltSession()?.user;
      el.innerHTML = `<span class="lt-user">👤 ${esc(u?.user_metadata?.full_name || u?.email || "logged in")}</span> <button id="lt-logout-btn" class="lt-btn lt-btn-sm">Выйти</button>`;
    } else {
      el.innerHTML = `<button id="lt-login-btn" class="lt-btn lt-btn-primary lt-btn-sm">Войти</button>`;
    }
  }
}


function renderOnboarding(el) {
  el.innerHTML = `<div class="lt-onboarding">
    <h2>Добро пожаловать в LuaProject <span class="lt-beta">Beta</span></h2>
    <p>Для работы необходим установленный Steam и плагин (BetterSteamTools или stplug-in).</p>
    <div class="lt-onboard-steps">
      <div class="lt-onboard-step ${steamInfo?.path ? 'lt-ok' : 'lt-error'}">
        ${steamInfo?.path ? '✅' : '❌'} Steam ${steamInfo?.path ? 'обнаружен' : 'не найден'}
      </div>
      <div class="lt-onboard-step ${pluginStatus?.installed ? 'lt-ok' : 'lt-warn'}">
        ${pluginStatus?.installed ? '✅' : '⚠'} Плагин ${pluginStatus?.installed ? `(${pluginStatus.mode})` : 'не установлен'}
      </div>
    </div>
    ${!pluginStatus?.installed ? '<p>Перейдите в раздел <strong>Режим</strong> чтобы установить плагин автоматически.</p>' : ''}
    <div class="lt-section" style="margin-top:16px"><h3>Настройки</h3>
      <div class="lt-settings-list">
        <label class="lt-info-row"><input type="checkbox" id="lt-ob-hw" ${ltConfig.filter_hardware !== false ? "checked" : ""}> Скрывать железо/софт в поиске</label>
        <label class="lt-info-row"><input type="checkbox" id="lt-ob-doh" ${ltConfig.use_doh ? "checked" : ""}> DNS-over-HTTPS (если lua.tools или GitHub не открываются)</label>
      </div>
      <div class="lt-row-gap" style="margin-top:10px">${ltIsLoggedIn() ? '<span class="lt-ok">Вход в lua.tools выполнен</span>' : '<button class="lt-btn" id="lt-login-btn">Войти в lua.tools</button><button class="lt-btn" id="lt-code-btn">Код от бота</button>'}</div>
    </div>
    <div style="margin-top:20px;display:flex;gap:8px">
      ${!pluginStatus?.installed ? '<button class="lt-btn lt-btn-primary" data-page="mode">Установить плагин</button>' : ''}
      <button class="lt-btn" id="lt-onboard-skip">Продолжить</button>
    </div>
  </div>`;
  el.querySelector("#lt-onboard-skip")?.addEventListener("click", async () => {
    for (const [id, key] of [["#lt-ob-hw", "filter_hardware"], ["#lt-ob-doh", "use_doh"]]) {
      const v = !!el.querySelector(id)?.checked;
      ltConfig[key] = v;
      await invoke("lt_config_set", { key, value: v }).catch(() => {});
    }
    try { localStorage.setItem("lt_onboarded", "1"); } catch {}
    onboardingDone = true;
    switchPage("home");
  });
}


const BUILDS_PER_PAGE = 24;

async function renderBuilds(el) {
  el.innerHTML = '<div class="lt-skeleton-row"><span class="lt-skeleton lt-skeleton-h24 lt-skeleton-w40"></span><span class="lt-skeleton lt-skeleton-card"></span><span class="lt-skeleton lt-skeleton-card"></span></div>';
  try { installedList = await invoke("lt_list_installed"); } catch { installedList = []; }
  await loadGameNames();

  if (!installedList.length) {
    el.innerHTML = '<h2 class="lt-page-title">Сборки</h2><div class="lt-empty">Нет установленных lua-файлов. Добавьте игру через «Добавить».</div>';
    return;
  }

  let filter = "";
  let page = 0;

  const render = () => {
    const q = filter.toLowerCase();
    const filtered = q
      ? installedList.filter(i => String(i.app_id).includes(q) || gameName(i.app_id).toLowerCase().includes(q))
      : installedList;
    const totalPages = Math.max(1, Math.ceil(filtered.length / BUILDS_PER_PAGE));
    if (page >= totalPages) page = totalPages - 1;
    const slice = filtered.slice(page * BUILDS_PER_PAGE, (page + 1) * BUILDS_PER_PAGE);

    el.innerHTML = `<div class="lt-builds-header">
        <h2 class="lt-page-title">Сборки</h2>
        <div class="lt-builds-bar">
          <input type="text" class="lt-input" id="lt-builds-search" placeholder="Поиск по названию или AppID…" value="${esc(filter)}">
          <span class="lt-muted">${filtered.length} игр</span>
        </div>
      </div>
      <div class="lt-builds-grid" id="lt-builds-grid">
        ${slice.map(i => `<div class="lt-build-tile" data-appid="${i.app_id}">
          <img data-lt-img="${i.app_id}" src="${esc(steamHeader(i.app_id))}" alt="" loading="lazy">
          <div class="lt-build-info">
            <span class="lt-build-name">${esc(gameName(i.app_id))}</span>
            <span class="lt-build-meta">${i.app_id} · ${fmtDate(i.modified)}</span>
          </div>
        </div>`).join("")}
      </div>
      ${totalPages > 1 ? `<div class="lt-builds-pager">
        <button class="lt-btn lt-btn-sm" id="lt-builds-prev" ${page === 0 ? "disabled" : ""}>← Назад</button>
        <span class="lt-muted">${page + 1} / ${totalPages}</span>
        <button class="lt-btn lt-btn-sm" id="lt-builds-next" ${page >= totalPages - 1 ? "disabled" : ""}>Далее →</button>
      </div>` : ""}`;

    el.querySelector("#lt-builds-search")?.addEventListener("input", e => { filter = e.target.value.trim(); page = 0; render(); });
    el.querySelector("#lt-builds-prev")?.addEventListener("click", () => { page--; render(); });
    el.querySelector("#lt-builds-next")?.addEventListener("click", () => { page++; render(); });
  };
  render();
}


const HOME_ICONS = {
  steam: '<svg viewBox="0 0 24 24"><rect x="2" y="6" width="20" height="12" rx="6"/><path d="M6 12h4M8 10v4"/><circle cx="15.5" cy="11" r=".6"/><circle cx="17.5" cy="13" r=".6"/></svg>',
  user: '<svg viewBox="0 0 24 24"><circle cx="12" cy="8" r="4"/><path d="M5 20c1.5-3.5 4-5 7-5s5.5 1.5 7 5"/></svg>',
  mode: '<svg viewBox="0 0 24 24"><path d="M4 7h10M18 7h2M4 17h4M12 17h8"/><circle cx="16" cy="7" r="2"/><circle cx="10" cy="17" r="2"/></svg>',
  warn: '<svg viewBox="0 0 24 24"><path d="M12 4l9 16H3z"/><path d="M12 10v4M12 17v.5"/></svg>',
  drop: '<svg viewBox="0 0 24 24"><path d="M12 4v11M7 10l5 5 5-5M5 20h14"/></svg>',
  folder: '<svg viewBox="0 0 24 24"><path d="M3 7a2 2 0 012-2h4l2 2h8a2 2 0 012 2v8a2 2 0 01-2 2H5a2 2 0 01-2-2z"/></svg>',
};

async function renderHome(el) {
  const ps = pluginStatus;
  const ver = ps?.version ? ` · v${esc(String(ps.version).replace(/^v/i, ""))}` : "";
  el.innerHTML = `
    <div class="lt-home-head">
      <h2 class="lt-page-title">Добро пожаловать в LuaProject <span class="lt-beta">Beta</span></h2>
      <button class="lt-btn lt-btn-sm lt-btn-ghost lt-home-refresh" id="lt-home-refresh" title="Перечитать Steam, плагин и список игр">${UI_ICONS.refresh} Обновить</button>
    </div>
    <div class="lt-hs">
      <button class="lt-hs-card lt-hs-link" data-page="manage" title="Открыть «Управление»">
        <span class="lt-hs-num">${installedList.length}</span>
        <span class="lt-hs-label">Lua на борту</span>
        <span class="lt-hs-go">Управление ${UI_ICONS.chevR}</span>
      </button>
      <div class="lt-hs-card lt-hs-link" data-page="${ps?.installed ? "plugin" : "mode"}" role="button" tabindex="0" title="${ps?.installed ? "Открыть «Плагин»" : "Открыть «Режим»"}">
        <span class="lt-hs-label">Статус плагина</span>
        <span class="lt-hs-status ${ps?.installed ? "is-ok" : ""}">${ps?.installed ? `Установлено${ver}` : "Не установлено"}</span>
        ${ps?.installed ? `<span class="lt-hs-go">Плагин ${UI_ICONS.chevR}</span>` : '<button class="lt-btn lt-hs-btn" data-page="mode">Установить</button>'}
      </div>
    </div>
    <div class="lt-hi">
      <div class="lt-hi-row">${HOME_ICONS.steam}${steamInfo?.path
        ? `<span>Steam обнаружен · ${esc(steamInfo.path)}</span>
           <span class="lt-hi-acts">
             <button class="lt-btn lt-btn-sm lt-btn-ghost" data-home="folder" title="Открыть папку Steam">${HOME_ICONS.folder} Папка</button>
             <button class="lt-btn lt-btn-sm lt-btn-ghost" data-home="restart" title="Steam перечитает lua при запуске">${UI_ICONS.refresh} Перезапустить</button>
           </span>`
        : '<span class="lt-error">Steam не найден</span>'}</div>
      ${ps?.mode ? `<button class="lt-hi-row lt-hi-link" data-page="mode">${HOME_ICONS.mode}<span>Режим · ${esc(ps.mode)}${modeUpdate() ? ` · <span class="lt-warn">доступно обновление ${esc(modeUpdate().latest)}</span>` : ""}</span><span class="lt-hi-chev">${UI_ICONS.chevR}</span></button>` : ""}
      ${steamInfo?.running && !ps?.installed ? `<div class="lt-hi-row lt-hi-warn">${HOME_ICONS.warn}<span>Steam запущен — установка плагина его перезапустит</span></div>` : ""}
      <button class="lt-hi-row lt-hi-warn lt-hi-link" id="lt-home-outdated" data-page="manage" hidden></button>
      ${ltIsLoggedIn() ? "" : `<div class="lt-hi-row">${HOME_ICONS.user}<span class="lt-muted">Вход в lua.tools не выполнен — без него недоступен основной источник</span><button class="lt-btn lt-btn-sm lt-hi-action" id="lt-login-btn">Войти</button></div>`}
    </div>
    <div class="lt-drop-zone lt-hd" id="lt-drop-home">
      <span class="lt-hd-icon">${HOME_ICONS.drop}</span>
      <div class="lt-hd-text">
        <strong>Перетащите сюда файлы .lua, .manifest или .zip</strong>
        <span class="lt-muted">…или перетащите сюда ссылку SteamDB / магазина Steam, чтобы добавить эту игру.</span>
        <button class="lt-btn lt-btn-sm lt-hd-browse" id="lt-browse-files">${HOME_ICONS.folder} Обзор файлов…</button>
      </div>
    </div>
    <section class="lt-section"><div class="lt-section-head"><h3>Недавно добавленные</h3>${installedList.length > 8 ? `<button class="lt-link-btn" data-page="manage">Все ${installedList.length} ${UI_ICONS.chevR}</button>` : ""}</div><div class="lt-grid" id="lt-recent-grid"></div></section>
    <section class="lt-section"><h3>Популярное</h3><div class="lt-grid lt-grid-featured" id="lt-featured-grid"><div class="lt-loading">Загружаю…</div></div></section>`;
  el.querySelector("#lt-browse-files")?.addEventListener("click", e => withBusy(e.currentTarget, async () => {
    try {
      const paths = await pickInputFiles({ multiple: true, filters: [{ name: "LuaProject", extensions: ["lua", "manifest", "zip"] }] });
      if (paths?.length) await installPaths(paths, $("#luatools-body"));
    } catch (err) { toast(errMsg(err), "error"); }
  }));
  el.querySelector("#lt-home-refresh")?.addEventListener("click", e => withBusy(e.currentTarget, async () => {
    try { steamInfo = await invoke("lt_steam_info"); } catch { steamInfo = null; }
    try { pluginStatus = await invoke("lt_plugin_status"); } catch { pluginStatus = null; }
    try { installedList = await invoke("lt_list_installed"); } catch { installedList = []; }
    if (currentPage === "home") await renderHome(el);
    toast("Обновлено", "ok");
  }));
  el.querySelector('[data-home="folder"]')?.addEventListener("click", () => revealInFolder(steamInfo.path).catch(err => toast(errMsg(err), "error")));
  el.querySelector('[data-home="restart"]')?.addEventListener("click", () => doRestartSteam());
  el.querySelector('.lt-hs-link[role="button"]')?.addEventListener("keydown", e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); e.currentTarget.click(); } });
  updateAuthUI();
  renderRecentCards();
  loadFeaturedStrip();
  let games = 0, depots = 0;
  forEachOutdated(installedList.map(i => i.app_id), (id, list) => {
    if (!list.length) return;
    games++; depots += list.length;
    const row = el.querySelector("#lt-home-outdated");
    if (!row) return;
    row.innerHTML = `${HOME_ICONS.warn}<span>Устаревшие манифесты: ${games} ${games === 1 ? "игра" : games < 5 ? "игры" : "игр"} (${depots} депо закреплены на старой версии) — открыть «Управление»</span>`;
    row.hidden = false;
  });
}

function renderRecentCards() {
  const grid = $("#lt-recent-grid");
  if (!grid) return;
  if (!installedList.length) { grid.innerHTML = '<div class="lt-empty">Пока ничего не установлено</div>'; return; }
  grid.innerHTML = installedList.slice(0, 8).map(i => `
    <button class="lt-card" data-appid="${i.app_id}">
      <img data-lt-img="${i.app_id}" src="${esc(steamHeader(i.app_id))}" alt="" loading="lazy">
      <div class="lt-card-info"><span class="lt-card-name">${esc(gameName(i.app_id))}</span><span class="lt-card-date">${i.app_id} · ${fmtDate(i.modified)}</span></div>
    </button>`).join("");
  for (const i of installedList.slice(0, 8)) {
    if (gameNames[i.app_id]) continue;
    headerImageFor(i.app_id).then(() => {
      const name = gameNames[i.app_id];
      const el = name && grid.querySelector(`.lt-card[data-appid="${i.app_id}"] .lt-card-name`);
      if (el) el.textContent = name;
    });
  }
}

async function loadFeaturedStrip() {
  const grid = $("#lt-featured-grid");
  if (!grid) return;
  try {
    const topSellers = dropHardware((await ltFeatured()).topSellers);
    if (!topSellers.length) { grid.innerHTML = '<div class="lt-empty">—</div>'; return; }
    grid.innerHTML = topSellers.slice(0, 8).map(i => `
      <button class="lt-card lt-card-featured" data-appid="${i.appId}">
        <span class="lt-cf-img"><img src="${esc(i.image)}" alt="" loading="lazy"><span class="lt-cf-cta">${UI_ICONS.plus} Подробнее и добавить</span></span>
        <div class="lt-card-info"><span class="lt-card-name">${esc(i.name)}</span>${i.discount ? `<span class="lt-discount">-${i.discount}%</span>` : ""}</div>
      </button>`).join("");
  } catch { grid.innerHTML = ''; }
}


const UI_ICONS = {
  search: '<svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="6"/><path d="M20 20l-4.5-4.5"/></svg>',
  refresh: '<svg viewBox="0 0 24 24"><path d="M20 12a8 8 0 11-2.34-5.66M20 4v4h-4"/></svg>',
  filter: '<svg viewBox="0 0 24 24"><path d="M4 6h16M7 12h10M10 18h4"/></svg>',
  download: '<svg viewBox="0 0 24 24"><path d="M12 4v11M7 10l5 5 5-5M5 20h14"/></svg>',
  manage: '<svg viewBox="0 0 24 24"><rect x="3" y="7" width="18" height="10" rx="5"/><path d="M8 12h3M9.5 10.5v3"/><circle cx="16" cy="12" r=".8"/></svg>',
  check: '<svg viewBox="0 0 24 24"><path d="M5 12l5 5 9-10"/></svg>',
  rename: '<svg viewBox="0 0 24 24"><path d="M4 7h16M4 17h16M9 4v16"/></svg>',
  edit: '<svg viewBox="0 0 24 24"><path d="M4 20h4L19 9l-4-4L4 16z"/></svg>',
  trash: '<svg viewBox="0 0 24 24"><path d="M5 7h14M10 7V5h4v2M7 7l1 13h8l1-13"/></svg>',
  wrench: '<svg viewBox="0 0 24 24"><path d="M14 6a4 4 0 005 5l-8 8a2 2 0 01-3-3z"/></svg>',
  cloud: '<svg viewBox="0 0 24 24"><path d="M7 18a4 4 0 010-8 6 6 0 0111 2 3 3 0 010 6z"/></svg>',
  star: '<svg viewBox="0 0 24 24"><path d="M12 4l2.4 5 5.6.6-4.2 3.8 1.2 5.6L12 16.3 7 19l1.2-5.6L4 9.6l5.6-.6z"/></svg>',
  puzzle: '<svg viewBox="0 0 24 24"><path d="M9 4h3v3a2 2 0 104 0V4h4v6h-3a2 2 0 100 4h3v6h-6v-3a2 2 0 10-4 0v3H4v-6h3a2 2 0 100-4H4V4z"/></svg>',
  plus: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8"/><path d="M12 8v8M8 12h8"/></svg>',
  tag: '<svg viewBox="0 0 24 24"><path d="M4 4h7l9 9-7 7-9-9z"/><circle cx="8" cy="8" r="1"/></svg>',
  ok: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8"/><path d="M8.5 12l2.5 2.5 4.5-5"/></svg>',
  no: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8"/><path d="M9.5 9.5l5 5M14.5 9.5l-5 5"/></svg>',
  chevL: '<svg viewBox="0 0 24 24"><path d="M14 6l-6 6 6 6"/></svg>',
  chevR: '<svg viewBox="0 0 24 24"><path d="M10 6l6 6-6 6"/></svg>',
};

const steamHeader = id => headerUrls[id] || `https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/${id}/header.jpg`;

const isHardware = i => hardwareAppIds.has(i.appId) || hardwareAppIds.has(String(i.appId))
  || /^(Steam (Controller|Deck|Frame|Machine|Link|Index)|Valve Index)\b/i.test(i.name || "");
const dropHardware = items => ltConfig.filter_hardware !== false ? items.filter(i => !isHardware(i)) : items;

function pagerHtml(page, pages, perPage, sizes = [12, 24, 48], total = Infinity) {
  if (total <= sizes[0]) return "";
  let nums = "";
  if (pages > 1) {
    const set = new Set([0, pages - 1, page - 1, page, page + 1].filter(p => p >= 0 && p < pages));
    let prev = -1;
    for (const p of [...set].sort((a, b) => a - b)) {
      if (prev >= 0 && p - prev > 1) nums += '<span class="lt-pg-gap">…</span>';
      nums += `<button class="lt-pg-num ${p === page ? "is-active" : ""}" data-pg="${p}">${p + 1}</button>`;
      prev = p;
    }
  }
  return `<div class="lt-pg">
    <div class="lt-pg-nums">${pages > 1 ? `<button class="lt-pg-arrow" data-pg="${page - 1}" ${page === 0 ? "disabled" : ""}>${UI_ICONS.chevL}</button>${nums}<button class="lt-pg-arrow" data-pg="${page + 1}" ${page >= pages - 1 ? "disabled" : ""}>${UI_ICONS.chevR}</button>` : ""}</div>
    <label class="lt-pg-size">Результатов на странице
      <select class="lt-select" data-pg-size>${sizes.map(n => `<option ${n === perPage ? "selected" : ""}>${n}</option>`).join("")}</select>
    </label>
  </div>`;
}
function bindPager(root, onPage, onSize) {
  root.querySelectorAll("[data-pg]").forEach(b => b.addEventListener("click", () => onPage(parseInt(b.dataset.pg, 10))));
  root.querySelector("[data-pg-size]")?.addEventListener("change", e => onSize(parseInt(e.target.value, 10)));
}

function bindStripArrows(strip) {
  const wrap = strip.parentElement;
  if (!wrap?.classList.contains("lt-strip-wrap")) return;
  wrap.querySelectorAll(".lt-strip-nav").forEach(b => b.remove());
  const mk = (dir, icon) => {
    const b = document.createElement("button");
    b.className = `lt-strip-nav lt-strip-nav-${dir < 0 ? "l" : "r"}`;
    b.setAttribute("aria-label", dir < 0 ? "Назад" : "Вперёд");
    b.innerHTML = icon;
    b.addEventListener("click", () => strip.scrollBy({ left: dir * strip.clientWidth * 0.8, behavior: "smooth" }));
    wrap.appendChild(b);
    return b;
  };
  const l = mk(-1, UI_ICONS.chevL), r = mk(1, UI_ICONS.chevR);
  const sync = () => {
    l.hidden = strip.scrollLeft <= 2;
    r.hidden = strip.scrollLeft + strip.clientWidth >= strip.scrollWidth - 2;
  };
  strip.addEventListener("scroll", sync, { passive: true });
  requestAnimationFrame(sync);
}

const outdatedCache = new Map();
function outdatedDepots(appId) {
  if (!outdatedCache.has(appId)) outdatedCache.set(appId, (async () => {
    const [text, info] = await Promise.all([invoke("lt_read_lua", { appId }).catch(() => ""), ltDepotInfo(appId)]);
    if (!text || !info) return [];
    const lua = parseLua(text, appId);
    return lua.entries.filter(e => e.manifestId && info.depots[e.id]?.gid && info.depots[e.id].gid !== e.manifestId)
      .map(e => ({ id: e.id, have: e.manifestId, latest: info.depots[e.id].gid }));
  })().catch(() => []));
  return outdatedCache.get(appId);
}
async function forEachOutdated(appIds, fn, limit = 4) {
  const queue = [...appIds];
  await Promise.all(Array.from({ length: Math.min(limit, queue.length) }, async () => {
    while (queue.length) { const id = queue.shift(); fn(id, await outdatedDepots(id)); }
  }));
}
function markOutdatedCards(root) {
  const cards = [...root.querySelectorAll(".lt-gc[data-appid]")];
  forEachOutdated(cards.map(c => parseInt(c.dataset.appid, 10)), (id, list) => {
    if (!list.length) return;
    const card = root.querySelector(`.lt-gc[data-appid="${id}"]`);
    if (!card || card.querySelector(".lt-gc-badge")) return;
    card.insertAdjacentHTML("beforeend", `<span class="lt-gc-badge" title="Закреплённые депо отстают от Steam">Устарело: ${list.length}</span>`);
  });
}

function gameCardHtml({ appId, name, img, sub, sub2, tags }) {
  return `<button class="lt-gc" data-appid="${appId}">
    <span class="lt-gc-media"><img data-lt-img="${appId}" src="${esc(img || steamHeader(appId))}" alt="" loading="lazy"></span>
    <span class="lt-gc-body"><span class="lt-gc-name">${esc(name)}</span>
    ${sub ? `<span class="lt-gc-sub">${sub}</span>` : ""}${sub2 ? `<span class="lt-gc-sub2">${sub2}</span>` : ""}${tags ? `<span class="lt-gc-tags">${tags}</span>` : ""}</span>
  </button>`;
}

function dropZoneHtml() {
  return `<div class="lt-drop-zone lt-hd">
    <span class="lt-hd-icon">${HOME_ICONS.drop}</span>
    <div class="lt-hd-text">
      <strong>Перетащите сюда файлы .lua, .manifest или .zip</strong>
      <span class="lt-muted">…или перетащите сюда ссылку SteamDB / магазина Steam, чтобы добавить эту игру.</span>
      <button class="lt-btn lt-btn-sm lt-hd-browse" data-browse-files>${HOME_ICONS.folder} Обзор файлов…</button>
    </div>
  </div>`;
}
function bindBrowse(el) {
  el.querySelectorAll("[data-browse-files]").forEach(b => b.addEventListener("click", () => withBusy(b, async () => {
    try {
      const paths = await pickInputFiles({ multiple: true, filters: [{ name: "LuaProject", extensions: ["lua", "manifest", "zip"] }] });
      if (paths?.length) await installPaths(paths, $("#luatools-body"));
    } catch (err) { toast(errMsg(err), "error"); }
  })));
}


function renderAdd(el) {
  el.innerHTML = `<div class="lt-narrow">
    <h2 class="lt-page-title lt-title-tight">Погнали за Lua™!</h2>
    <p class="lt-page-sub">Введите App ID, вставьте ссылку Steam или выполните поиск по названию игры</p>
    <label class="lt-search">${UI_ICONS.search}<input type="text" id="lt-search" placeholder="Введите App ID или найдите игры…" autocomplete="off"></label>
    <div id="lt-results" class="lt-add-results" hidden></div>
    <div id="lt-add-strips">
      <h3 class="lt-strip-title" id="lt-strip-top-title">Бестселлеры</h3><div class="lt-strip-wrap"><div class="lt-strip" id="lt-strip-top"><div class="lt-loading">Загружаю…</div></div></div>
      <h3 class="lt-strip-title">Новинки</h3><div class="lt-strip-wrap"><div class="lt-strip" id="lt-strip-new"></div></div>
    </div>
    <h3 class="lt-strip-title">Уже есть файлы?</h3>
    ${dropZoneHtml()}
  </div>`;
  bindBrowse(el);

  const strip = (items, id) => {
    const box = el.querySelector(id);
    if (!box) return;
    items = dropHardware(items);
    box.innerHTML = items.length
      ? items.map(i => gameCardHtml({ appId: i.appId, name: i.name, img: i.image })).join("")
      : '<div class="lt-empty">—</div>';
    bindStripArrows(box);
  };
  ltFeatured().then(({ topSellers, newReleases }) => {
    const deals = topSellers.filter(i => i.discount);
    strip(deals.length >= 4 ? deals : topSellers, "#lt-strip-top");
    const title = el.querySelector("#lt-strip-top-title");
    if (title && deals.length >= 4) title.textContent = "Скидки";
    strip(newReleases, "#lt-strip-new");
  });

  const input = el.querySelector("#lt-search");
  const results = el.querySelector("#lt-results");
  const strips = el.querySelector("#lt-add-strips");
  let seq = 0, timer = null;
  const doSearch = async () => {
    const q = input.value.trim();
    const my = ++seq;
    if (!q) { results.hidden = true; strips.hidden = false; return; }
    const link = q.match(/(?:store\.steampowered\.com\/app|steamdb\.info\/app)\/(\d+)/);
    if (link) { openDetail(parseInt(link[1], 10)); return; }
    results.hidden = false; strips.hidden = true;
    results.innerHTML = '<div class="lt-loading">Ищу…</div>';
    try {
      let items = /^\d+$/.test(q)
        ? [await ltGameDetails(q)].filter(Boolean).map(d => ({ appId: parseInt(q, 10), name: d.name, icon: d.header_image }))
        : await ltSearchSteam(q);
      if (my !== seq) return;
      items = dropHardware(items);
      results.innerHTML = items.length
        ? `<div class="lt-gc-grid">${items.map(i => gameCardHtml({ appId: i.appId, name: i.name, img: steamHeader(i.appId), sub: `App ID: ${i.appId}` })).join("")}</div>`
        : '<div class="lt-empty">Ничего не нашлось</div>';
    } catch (e) { if (my === seq) results.innerHTML = `<div class="lt-error">${esc(errMsg(e))}</div>`; }
  };
  input.addEventListener("input", () => { clearTimeout(timer); timer = setTimeout(doSearch, 350); });
  input.addEventListener("keydown", e => { if (e.key === "Enter") { clearTimeout(timer); doSearch(); } });
  input.focus();
}


const MANAGE_KEY = "lt_manage_view";
const MANAGE_FILTERS = [
  ["all", "Все"], ["disk", "На диске"], ["missing", "Не скачаны"], ["outdated", "Устарели"], ["renpy", "Ren'Py"],
];
const MANAGE_SORTS = ["added", "name", "appid", "size"];
const manageState = (() => {
  const ms = { q: "", page: 0, perPage: 24, sort: "added", filter: "all", selecting: false, sel: new Set() };
  try {
    const saved = JSON.parse(localStorage.getItem(MANAGE_KEY) || "{}") || {};
    if (MANAGE_SORTS.includes(saved.sort)) ms.sort = saved.sort;
    if (MANAGE_FILTERS.some(([id]) => id === saved.filter)) ms.filter = saved.filter;
    if ([12, 24, 48].includes(saved.perPage)) ms.perPage = saved.perPage;
  } catch { }
  return ms;
})();
function saveManageView() {
  const { sort, filter, perPage } = manageState;
  try { localStorage.setItem(MANAGE_KEY, JSON.stringify({ sort, filter, perPage })); } catch { }
}
let manageLib = new Map();
let drawerOrder = [];

async function updateOutdatedPins(appId) {
  const list = await outdatedDepots(appId);
  if (!list.length) return 0;
  let text = await invoke("lt_read_lua", { appId });
  for (const d of list) text = setDepotManifest(text, d.id, d.latest);
  await invoke("lt_write_lua", { appId, content: text });
  outdatedCache.delete(appId);
  outdatedGames.delete(appId);
  await ensureManifests(appId);
  return list.length;
}

function manageTags(appId) {
  const g = manageLib.get(appId);
  const tags = [g
    ? `<span class="lt-gc-tag is-ok" title="${esc(g.install_dir)}">На диске${g.size_on_disk ? ` · ${fmtSize(g.size_on_disk)}` : ""}</span>`
    : '<span class="lt-gc-tag" title="Lua есть, но игра не скачана в Steam">Не скачана</span>'];
  if (g?.renpy === 2) tags.push('<span class="lt-gc-tag is-violet" title="Мод подсказок к выборам включён">Подсказки</span>');
  else if (g?.renpy === 1) tags.push(`<span class="lt-gc-tag" title="Ren'Py-игра: можно включить подсказки к выборам">Ren'Py</span>`);
  return tags.join("");
}

async function renderManage(el) {
  const [inst, lib] = await Promise.all([
    invoke("lt_list_installed").catch(() => []),
    invoke("lt_scan_library").catch(() => null),
  ]);
  installedList = inst;
  if (lib) manageLib = new Map(lib.map(g => [g.app_id, g]));
  await loadGameNames();
  const ms = manageState;
  ms.sel = new Set([...ms.sel].filter(id => installedList.some(i => i.app_id === id)));
  el.innerHTML = `<div class="lt-head">
      <h2 class="lt-page-title">Управление</h2>
      <div class="lt-head-actions">
        <button class="lt-btn lt-btn-ghost" id="lt-manage-upd-all" hidden>${UI_ICONS.refresh} Обновить все устаревшие</button>
        <button class="lt-btn lt-btn-ghost ${ms.selecting ? "is-active" : ""}" id="lt-manage-select">${UI_ICONS.check} ${ms.selecting ? "Готово" : "Выбрать"}</button>
        <button class="lt-btn lt-btn-ghost" id="lt-manage-refresh">${UI_ICONS.refresh} Обновить</button>
      </div>
    </div>
    <div class="lt-toolbar">
      <label class="lt-search lt-grow">${UI_ICONS.search}<input type="text" id="lt-manage-search" placeholder="Поиск по имени или App ID…" value="${esc(ms.q)}"></label>
      <label class="lt-btn lt-btn-ghost lt-filter-btn">${UI_ICONS.filter} Сортировка
        <select id="lt-manage-sort" class="lt-filter-select">
          <option value="added" ${ms.sort === "added" ? "selected" : ""}>Сначала новые</option>
          <option value="name" ${ms.sort === "name" ? "selected" : ""}>По названию</option>
          <option value="appid" ${ms.sort === "appid" ? "selected" : ""}>По App ID</option>
          <option value="size" ${ms.sort === "size" ? "selected" : ""}>По размеру на диске</option>
        </select>
      </label>
    </div>
    <div class="lt-manage-sum">
      <div class="lt-chips" id="lt-manage-filters"></div>
      <span class="lt-muted" id="lt-manage-disk"></span>
    </div>
    <div class="lt-bulk" id="lt-bulk" ${ms.selecting ? "" : "hidden"}>
      <span id="lt-bulk-count"></span>
      <button class="lt-btn lt-btn-sm lt-btn-ghost" id="lt-bulk-all">Выбрать все</button>
      <button class="lt-btn lt-btn-sm" id="lt-bulk-update">${UI_ICONS.refresh} Обновить манифесты</button>
      <button class="lt-btn lt-btn-sm lt-btn-danger" id="lt-bulk-remove">${UI_ICONS.trash} Удалить lua</button>
    </div>
    <div id="lt-manage-grid"></div>
    <div id="lt-manage-pager"></div>`;

  let visible = [];
  const outdatedIds = new Set();
  const matches = {
    all: () => true,
    disk: i => manageLib.has(i.app_id),
    missing: i => !manageLib.has(i.app_id),
    outdated: i => outdatedIds.has(i.app_id),
    renpy: i => (manageLib.get(i.app_id)?.renpy || 0) > 0,
  };
  const syncBulk = () => {
    const n = ms.sel.size;
    const c = el.querySelector("#lt-bulk-count");
    if (c) c.textContent = n ? `Выбрано: ${n}` : "Отметьте игры";
    el.querySelectorAll("#lt-bulk-update, #lt-bulk-remove").forEach(b => { b.disabled = !n; });
  };
  const drawSummary = () => {
    const box = el.querySelector("#lt-manage-filters");
    if (!box) return;
    box.innerHTML = MANAGE_FILTERS.map(([id, label]) => {
      const n = installedList.filter(matches[id]).length;
      if (!n && id !== "all" && ms.filter !== id) return "";
      return `<button class="lt-chip2 ${ms.filter === id ? "is-active" : ""}" data-mf="${id}">${label} <b>${n}</b></button>`;
    }).join("");
    const bytes = installedList.reduce((sum, i) => sum + (manageLib.get(i.app_id)?.size_on_disk || 0), 0);
    el.querySelector("#lt-manage-disk").textContent = bytes ? `Занимают на диске: ${fmtSize(bytes)}` : "";
  };
  const draw = () => {
    const q = ms.q.toLowerCase();
    let list = q ? installedList.filter(i => String(i.app_id).includes(q) || gameName(i.app_id).toLowerCase().includes(q)) : [...installedList];
    list = list.filter(matches[ms.filter] || matches.all);
    if (ms.sort === "name") list.sort((a, b) => gameName(a.app_id).localeCompare(gameName(b.app_id)));
    else if (ms.sort === "appid") list.sort((a, b) => a.app_id - b.app_id);
    else if (ms.sort === "size") list.sort((a, b) => (manageLib.get(b.app_id)?.size_on_disk ?? -1) - (manageLib.get(a.app_id)?.size_on_disk ?? -1));
    else list.sort((a, b) => b.modified - a.modified);
    visible = list;
    drawerOrder = list.map(i => i.app_id);
    const pages = Math.max(1, Math.ceil(list.length / ms.perPage));
    ms.page = Math.min(ms.page, pages - 1);
    const slice = list.slice(ms.page * ms.perPage, (ms.page + 1) * ms.perPage);
    const grid = el.querySelector("#lt-manage-grid");
    const emptyText = !installedList.length ? "Нет установленных lua-файлов. Добавьте игру через «Добавить»."
      : q ? "Ничего не нашлось"
      : { outdated: "Устаревших нет — всё актуально", missing: "Все игры скачаны в Steam", disk: "Ни одна игра пока не скачана в Steam", renpy: "Ren'Py-игр среди скачанных нет" }[ms.filter] || "Ничего не нашлось";
    grid.innerHTML = list.length
      ? `<div class="lt-gc-grid ${ms.selecting ? "is-selecting" : ""}">${slice.map(i => gameCardHtml({
        appId: i.app_id, name: gameName(i.app_id),
        sub: `App ID: ${i.app_id}`, sub2: `Добавлено ${fmtDate(i.modified)}`, tags: manageTags(i.app_id),
      }).replace('<button class="lt-gc"', `<button class="lt-gc ${ms.sel.has(i.app_id) ? "is-selected" : ""}"`)).join("")}</div>`
      : `<div class="lt-empty">${emptyText}</div>`;
    const pg = el.querySelector("#lt-manage-pager");
    pg.innerHTML = pagerHtml(ms.page, pages, ms.perPage, undefined, list.length);
    bindPager(pg, p => { ms.page = p; draw(); }, n => { ms.perPage = n; ms.page = 0; saveManageView(); draw(); });
    markOutdatedCards(grid);
    drawSummary();
    syncBulk();
  };
  draw();
  forEachOutdated(installedList.map(i => i.app_id), (id, list) => {
    if (!list.length) return;
    outdatedIds.add(id);
    outdatedGames.add(id);
    syncNavBadges();
    const b = el.querySelector("#lt-manage-upd-all");
    if (b) { b.hidden = false; b.innerHTML = `${UI_ICONS.refresh} Обновить все устаревшие (${outdatedIds.size})`; }
    if (ms.filter === "outdated") draw(); else drawSummary();
  });

  el.querySelector("#lt-manage-filters").addEventListener("click", e => {
    const chip = e.target.closest("[data-mf]");
    if (!chip) return;
    ms.filter = ms.filter === chip.dataset.mf ? "all" : chip.dataset.mf;
    ms.page = 0;
    saveManageView();
    draw();
  });
  el.querySelector("#lt-manage-grid").addEventListener("click", e => {
    if (!ms.selecting) return;
    const card = e.target.closest(".lt-gc[data-appid]");
    if (!card) return;
    e.stopPropagation();
    const id = parseInt(card.dataset.appid, 10);
    if (ms.sel.has(id)) ms.sel.delete(id); else ms.sel.add(id);
    card.classList.toggle("is-selected", ms.sel.has(id));
    syncBulk();
  });
  el.querySelector("#lt-manage-select").addEventListener("click", () => { ms.selecting = !ms.selecting; if (!ms.selecting) ms.sel.clear(); renderManage(el); });
  el.querySelector("#lt-bulk-all").addEventListener("click", () => { visible.forEach(i => ms.sel.add(i.app_id)); draw(); });

  const bulkUpdate = async ids => {
    let games = 0, depots = 0;
    for (const id of ids) {
      try { const n = await updateOutdatedPins(id); if (n) { games++; depots += n; } }
      catch (err) { toast(`${gameName(id)}: ${errMsg(err)}`, "error"); }
    }
    toast(depots ? `Обновлено: ${games} ${games === 1 ? "игра" : "игр"}, ${depots} депо` : "Закреплённые депо уже актуальны", "ok");
    renderManage(el);
  };
  el.querySelector("#lt-manage-upd-all").addEventListener("click", e => withBusy(e.currentTarget, () => bulkUpdate([...outdatedIds])));
  el.querySelector("#lt-bulk-update").addEventListener("click", e => withBusy(e.currentTarget, () => bulkUpdate([...ms.sel])));
  el.querySelector("#lt-bulk-remove").addEventListener("click", e => withBusy(e.currentTarget, async () => {
    const ids = [...ms.sel];
    if (!await confirmAction(`Удалить lua у ${ids.length} игр? Они пропадут из библиотеки Steam после перезапуска. Файлы останутся в истории версий.`)) return;
    let ok = 0;
    for (const id of ids) { try { await invoke("lt_remove_lua", { appId: id }); ok++; ms.sel.delete(id); } catch (err) { toast(`${gameName(id)}: ${errMsg(err)}`, "error"); } }
    toast(`Удалено: ${ok}`, "ok");
    renderManage(el);
  }));

  el.querySelector("#lt-manage-search").addEventListener("input", e => { ms.q = e.target.value.trim(); ms.page = 0; draw(); });
  el.querySelector("#lt-manage-sort").addEventListener("change", e => { ms.sort = e.target.value; saveManageView(); draw(); });
  el.querySelector("#lt-manage-refresh").addEventListener("click", e => withBusy(e.currentTarget, () => { outdatedCache.clear(); return renderManage(el); }));
}


const toolsState = { appId: null, q: "", page: 0, perPage: 10, tab: "depots", depotQ: "", preset: "" };

async function renderTools(el) {
  try { installedList = await invoke("lt_list_installed"); } catch { installedList = []; }
  await loadGameNames();
  if (!installedList.length) {
    el.innerHTML = '<h2 class="lt-page-title">Инструменты</h2><div class="lt-empty">Нет установленных lua-файлов. Добавьте игру через «Добавить».</div>';
    return;
  }
  if (!installedList.some(i => i.app_id === toolsState.appId)) toolsState.appId = installedList[0].app_id;

  el.innerHTML = `<div class="lt-tools">
    <aside class="lt-tl">
      <label class="lt-search">${UI_ICONS.search}<input type="text" id="lt-tl-search" placeholder="Поиск по имени или App ID…" value="${esc(toolsState.q)}"></label>
      <div class="lt-tl-list" id="lt-tl-list"></div>
      <div class="lt-tl-pager" id="lt-tl-pager"></div>
    </aside>
    <section class="lt-tr" id="lt-tr"></section>
  </div>`;

  const drawList = () => {
    const q = toolsState.q.toLowerCase();
    const list = q ? installedList.filter(i => String(i.app_id).includes(q) || gameName(i.app_id).toLowerCase().includes(q)) : installedList;
    const pages = Math.max(1, Math.ceil(list.length / toolsState.perPage));
    toolsState.page = Math.min(toolsState.page, pages - 1);
    const slice = list.slice(toolsState.page * toolsState.perPage, (toolsState.page + 1) * toolsState.perPage);
    el.querySelector("#lt-tl-list").innerHTML = slice.map(i => `<button class="lt-tl-item ${i.app_id === toolsState.appId ? "is-active" : ""}" data-tl-app="${i.app_id}">
        <img data-lt-img="${i.app_id}" src="${steamHeader(i.app_id)}" alt="" loading="lazy">
        <span><span class="lt-tl-name">${esc(gameName(i.app_id))}</span><span class="lt-tl-sub">${i.app_id}</span></span>
      </button>`).join("") || '<div class="lt-empty">Ничего не нашлось</div>';
    el.querySelectorAll("[data-tl-app]").forEach(b => b.addEventListener("click", () => {
      toolsState.appId = parseInt(b.dataset.tlApp, 10); toolsState.preset = ""; toolsState.depotQ = "";
      drawList(); drawRight();
    }));
    const pg = el.querySelector("#lt-tl-pager");
    if (list.length <= 10) { pg.innerHTML = ""; return; }
    pg.innerHTML = `<div class="lt-tl-pg">
        <button class="lt-pg-arrow" data-pg="${toolsState.page - 1}" ${toolsState.page === 0 ? "disabled" : ""}>${UI_ICONS.chevL}</button>
        <span>Страница ${toolsState.page + 1} из ${pages}</span>
        <button class="lt-pg-arrow" data-pg="${toolsState.page + 1}" ${toolsState.page >= pages - 1 ? "disabled" : ""}>${UI_ICONS.chevR}</button>
      </div>
      <label class="lt-pg-size">Результатов на странице <select class="lt-select" data-pg-size>${[10, 20, 50].map(n => `<option ${n === toolsState.perPage ? "selected" : ""}>${n}</option>`).join("")}</select></label>`;
    bindPager(pg, p => { toolsState.page = p; drawList(); }, n => { toolsState.perPage = n; toolsState.page = 0; drawList(); });
  };

  const drawRight = async () => {
    const right = el.querySelector("#lt-tr");
    const appId = toolsState.appId;
    right.innerHTML = '<div class="lt-loading">Загружаю…</div>';
    let text = "", lua = null, variants = [];
    try { text = await invoke("lt_read_lua", { appId }); lua = parseLua(text, appId); } catch { }
    try { variants = await invoke("lt_list_variants", { appId }); } catch { }
    if (appId !== toolsState.appId) return;
    const curHash = text ? shortHash(text) : null;
    const activeVariant = variants.find(v => v.hash === curHash);
    if (!toolsState.preset || !variants.some(v => v.name === toolsState.preset)) toolsState.preset = activeVariant?.name || "";
    const sel = variants.find(v => v.name === toolsState.preset);
    const presetMeta = v => v ? `${v.depot_count} депо · ${v.dlc_count} DLC · ${v.is_pinned ? "Закреплена" : "Авто-обновление"}`
      : (lua ? `${lua.depotCount} депо · ${lua.dlcCount} DLC · ${lua.hasActivePins ? "Закреплена" : "Авто-обновление"}` : "");

    right.innerHTML = `<div class="lt-head">
        <div><h2 class="lt-page-title lt-title-tight">${esc(gameName(appId))}</h2>
        <p class="lt-page-sub">App ID: ${appId}</p></div>
        <div class="lt-head-actions">
          <button class="lt-btn lt-btn-ghost" id="lt-tr-download">${UI_ICONS.download} Скачать</button>
          <button class="lt-btn lt-btn-ghost" id="lt-tr-detail">${UI_ICONS.manage} Управление</button>
          <button class="lt-btn lt-btn-ghost" id="lt-tr-refresh">${UI_ICONS.refresh} Обновить</button>
        </div>
      </div>
      <nav class="lt-tabs">
        <button class="lt-tab ${toolsState.tab === "depots" ? "is-active" : ""}" data-tab="depots">Депо</button>
        <button class="lt-tab ${toolsState.tab === "achievements" ? "is-active" : ""}" data-tab="achievements">Достижения</button>
        <button class="lt-tab ${toolsState.tab === "stats" ? "is-active" : ""}" data-tab="stats">Статистика</button>
        <button class="lt-tab ${toolsState.tab === "launch" ? "is-active" : ""}" data-tab="launch">Параметры запуска</button>
        <button class="lt-tab ${toolsState.tab === "playtime" ? "is-active" : ""}" data-tab="playtime">Время в игре</button>
        <button class="lt-tab ${toolsState.tab === "dlcunlock" ? "is-active" : ""}" data-tab="dlcunlock">DLC-анлокер</button>
        <button class="lt-tab ${toolsState.tab === "saves" ? "is-active" : ""}" data-tab="saves">Сохранения</button>
      </nav>
      <div id="lt-tr-body"></div>`;
    right.querySelectorAll("[data-tab]").forEach(b => b.addEventListener("click", () => { toolsState.tab = b.dataset.tab; drawRight(); }));
    right.querySelector("#lt-tr-download").addEventListener("click", () => openDetail(appId));
    right.querySelector("#lt-tr-detail").addEventListener("click", () => openDetail(appId));
    right.querySelector("#lt-tr-refresh").addEventListener("click", () => drawRight());
    const body = right.querySelector("#lt-tr-body");

    if (toolsState.tab === "achievements" || toolsState.tab === "stats") {
      body.innerHTML = '<div class="lt-loading">Читаю данные Steam…</div>';
      let data = null;
      try { data = await invoke("lt_game_stats", { appId }); } catch (e) { body.innerHTML = `<div class="lt-error">${esc(errMsg(e))}</div>`; return; }
      if (appId !== toolsState.appId) return;
      const iconUrl = f => f ? (/^https?:/i.test(f) ? f : `https://shared.akamai.steamstatic.com/community_assets/images/apps/${appId}/${encodeURIComponent(f)}`) : "";
      const renderAch = (list) => {
        const total = list.length, done = list.filter(a => a.got).length;
        if (!total) { body.innerHTML = '<div class="lt-empty">У этой игры нет достижений.</div>'; return; }
        body.innerHTML = `<div class="lt-ach-head">
            <div class="lt-ach-sum"><strong>${done}</strong> из ${total} получено
              <div class="lt-usage-bar"><div class="lt-usage-fill" style="width:${Math.round(done / total * 100)}%"></div></div></div>
            <span class="lt-muted lt-ach-note">Только просмотр — данные из кэша Steam</span>
          </div>
          <label class="lt-search">${UI_ICONS.search}<input type="text" id="lt-ach-search" placeholder="Поиск достижений"></label>
          <div id="lt-ach-list"></div>`;
        const draw = q => {
          q = (q || "").toLowerCase();
          const rows = list.filter(a => !q || a.name.toLowerCase().includes(q) || a.desc.toLowerCase().includes(q));
          body.querySelector("#lt-ach-list").innerHTML = rows.length ? rows.map(a => `<div class="lt-ach ${a.got ? "is-got" : ""}">
              <img class="lt-ach-icon" src="${esc(iconUrl(a.icon))}" alt="" loading="lazy">
              <div class="lt-ach-main">
                <div class="lt-ach-name">${esc(a.name)}</div>
                ${a.desc ? `<div class="lt-ach-desc">${esc(a.desc)}</div>` : ""}
                <div class="lt-ach-meta">${a.hidden ? '<span class="lt-ach-hidden">Скрытое достижение</span>' : ""}${a.got ? `<span>Получено ${a.time ? esc(new Date(a.time * 1000).toLocaleString([], { dateStyle: "short", timeStyle: "short" })) : ""}</span>` : ""}</div>
              </div>
              <span class="lt-switch ${a.got ? "is-on" : ""} is-static" aria-label="${a.got ? "Получено" : "Не получено"}"></span>
            </div>`).join("") : '<div class="lt-empty">Ни одно достижение не подходит под поиск.</div>';
        };
        draw("");
        body.querySelector("#lt-ach-search").addEventListener("input", e => draw(e.target.value.trim()));
      };

      const root = data.schema ? Object.values(data.schema)[0] : null;
      const stats = root?.stats || null;
      if (!stats) {
        if (toolsState.tab === "achievements") {
          let web = null;
          try { web = await invoke("lt_game_stats_web", { appId, lang: "russian" }); } catch (_) { /* profile private / offline */ }
          if (Array.isArray(web) && web.length) { renderAch(web); return; }
        }
        body.innerHTML = `<div class="lt-empty">Steam ещё не скачал список достижений этой игры. Откройте игру в Steam (или запустите её) и нажмите «Обновить».</div>`;
        return;
      }
      const progress = data.user?.cache || {};
      const loc = v => (v && typeof v === "object") ? (v.russian || v.english || Object.values(v).find(x => typeof x === "string") || "") : String(v ?? "");
      const isAchType = t => String(t).toUpperCase() === "ACHIEVEMENTS" || String(t) === "4" || String(t).toUpperCase() === "GROUPACHIEVEMENTS" || String(t) === "5";

      if (toolsState.tab === "achievements") {
        const list = [];
        for (const [statId, st] of Object.entries(stats)) {
          if (!st.bits) continue;
          const mask = (progress[statId]?.data ?? 0) >>> 0;
          const times = progress[statId]?.AchievementTimes || {};
          for (const [bit, a] of Object.entries(st.bits)) {
            const n = parseInt(bit, 10);
            const got = ((mask >>> n) & 1) === 1;
            const d = a.display || {};
            list.push({
              name: loc(d.name) || a.name, desc: loc(d.desc), hidden: String(d.hidden) === "1",
              icon: got ? d.icon : (d.icon_gray || d.icon), got, time: times[bit] || 0,
            });
          }
        }
        renderAch(list);
        return;
      }

      const f32 = i => { const dv = new DataView(new ArrayBuffer(4)); dv.setInt32(0, i | 0, true); return dv.getFloat32(0, true); };
      const rows = Object.entries(stats).filter(([, st]) => !st.bits && !isAchType(st.type)).map(([id, st]) => {
        const type = String(st.type).toUpperCase();
        const isFloat = type === "FLOAT" || type === "AVGRATE" || type === "2" || type === "3";
        const raw = progress[id]?.data;
        const val = raw == null ? (st.default ?? 0) : (isFloat ? f32(raw) : raw);
        return { id, name: loc(st.display?.name) || st.name || `Stat ${id}`, api: st.name || "", val: isFloat ? Number(val).toFixed(2) : val, type };
      });
      body.innerHTML = rows.length ? `<p class="lt-muted lt-ach-note">Только просмотр — значения из кэша Steam.</p>
        <table class="lt-table"><thead><tr><th>Статистика</th><th>API-имя</th><th>Тип</th><th>Значение</th></tr></thead><tbody>
        ${rows.map(r => `<tr><td>${esc(r.name)}</td><td><code>${esc(r.api)}</code></td><td>${esc(r.type)}</td><td><strong>${esc(r.val)}</strong></td></tr>`).join("")}
        </tbody></table>` : '<div class="lt-empty">У этой игры нет статистики (кроме достижений).</div>';
      return;
    }

    if (toolsState.tab === "playtime") {
      body.innerHTML = '<div class="lt-loading">Читаю localconfig.vdf…</div>';
      let pt;
      try { pt = await invoke("lt_get_playtime", { appId }); } catch (e) { body.innerHTML = `<div class="lt-error">${esc(errMsg(e))}</div>`; return; }
      if (appId !== toolsState.appId) return;
      const hours = pt.minutes != null ? pt.minutes / 60 : 0;
      body.innerHTML = `<div class="lt-panel">
          <div class="lt-panel-title">Время в игре</div>
          ${pt.known ? `<div class="lt-pt-now"><strong>${pt.minutes != null ? `${hours.toLocaleString(undefined, { maximumFractionDigits: 1 })} ч` : "Steam ещё не записал время для этой игры"}</strong>
            ${pt.last_played ? `<span class="lt-muted">последний запуск ${esc(new Date(pt.last_played * 1000).toLocaleString([], { dateStyle: "short", timeStyle: "short" }))}</span>` : ""}</div>
          <div class="lt-row-gap">
            <input type="number" class="lt-input lt-pt-input" id="lt-pt-hours" min="0" step="0.1" value="${hours ? Number(hours.toFixed(1)) : 0}">
            <span class="lt-pt-unit">часов</span>
            <button class="lt-btn lt-btn-accent" id="lt-pt-save">Сохранить</button>
          </div>
          <p class="lt-muted lt-pt-note">Steam читает время в игре только при запуске${pt.steam_running ? " — он будет закрыт и открыт заново" : ""}. Перед записью делается копия localconfig.vdf.ltbak.</p>`
          : '<p class="lt-muted">Steam ещё не записал данные об этой игре. Запустите её хотя бы раз — после этого время можно будет поменять.</p>'}
        </div>`;
      body.querySelector("#lt-pt-save")?.addEventListener("click", e => withBusy(e.currentTarget, async () => {
        const h = parseFloat(body.querySelector("#lt-pt-hours").value);
        if (!Number.isFinite(h) || h < 0) { toast("Введите число часов", "warn"); return; }
        const minutes = Math.round(h * 60);
        if (pt.steam_running && !await confirmAction("Чтобы записать время, Steam будет закрыт и запущен снова. Продолжить?")) return;
        try { await invoke("lt_set_playtime", { appId, minutes }); toast(`Время в игре: ${h} ч`, "ok"); drawRight(); }
        catch (err) { toast(errMsg(err), "error"); }
      }));
      return;
    }

    if (toolsState.tab === "launch") {
      const game = await invoke("lt_game_install_path", { appId }).catch(() => ({ installed: false }));
      const current = await invoke("lt_get_launch_options", { appId }).catch(() => null);
      const saved = (ltConfig.launch_saved || {})[appId];
      const drift = saved != null && (current ?? "") !== saved;
      body.innerHTML = `<div class="lt-panel">
        <div class="lt-panel-title">Параметры запуска</div>
        <p class="lt-muted">${game.installed ? `Игра установлена: ${esc(game.path)}` : "Игра не установлена на диск — Steam предложит её скачать."}</p>
        ${drift ? `<p class="lt-warn">Steam сбросил параметры (сейчас: «${esc(current || "пусто")}»). <button class="lt-btn lt-btn-sm" id="lt-launch-reapply">Вернуть «${esc(saved)}»</button></p>` : ""}
        <div class="lt-row-gap"><input type="text" class="lt-input lt-grow" id="lt-launch-args" placeholder="Например: -windowed -nointro" value="${esc(current ?? "")}">
        <button class="lt-btn" id="lt-launch-save">Сохранить в Steam</button>
        <button class="lt-btn lt-btn-accent" id="lt-launch-go">▶ Запустить</button></div>
        <p class="lt-muted lt-pt-note">«Сохранить» пишет параметры в свойства игры в Steam (Steam будет перезапущен). «Запустить» применяет их только к одному запуску.</p>
      </div>`;
      const save = async value => {
        await invoke("lt_set_launch_options", { appId, value });
        const map = { ...(ltConfig.launch_saved || {}) };
        if (value) map[appId] = value; else delete map[appId];
        ltConfig.launch_saved = map;
        await invoke("lt_config_set", { key: "launch_saved", value: map });
        toast("Параметры сохранены в Steam", "ok");
        renderTools(el);
      };
      body.querySelector("#lt-launch-save").addEventListener("click", e => withBusy(e.currentTarget, () =>
        save(body.querySelector("#lt-launch-args").value.trim()).catch(err => toast(errMsg(err), "error"))));
      body.querySelector("#lt-launch-reapply")?.addEventListener("click", e => withBusy(e.currentTarget, () =>
        save(saved).catch(err => toast(errMsg(err), "error"))));
      body.querySelector("#lt-launch-go").addEventListener("click", async () => {
        try { await invoke("lt_launch_game", { appId, args: body.querySelector("#lt-launch-args").value.trim() }); toast("Запуск через Steam…", "ok"); }
        catch (e) { toast(errMsg(e), "error"); }
      });
      return;
    }

    if (toolsState.tab === "dlcunlock") {
      const hasSmokeApi = await invoke("lt_smokeapi_status", { appId }).catch(() => false);
      body.innerHTML = `<div class="lt-panel">
        <div class="lt-panel-title">DLC-анлокер (SmokeAPI)</div>
        <p class="lt-muted">SmokeAPI подменяет steam_api.dll в папке игры для разблокировки DLC. Оригинальные файлы сохраняются в .bak.</p>
        <div class="lt-row-gap">
          <button class="lt-btn ${hasSmokeApi ? "lt-btn-dangertext" : "lt-btn-accent"}" id="lt-smoke-toggle">${hasSmokeApi ? "Удалить SmokeAPI" : "Установить SmokeAPI"}</button>
          <button class="lt-btn lt-btn-ghost" id="lt-cream-install">Запустить CreamInstaller</button>
        </div>
        ${hasSmokeApi ? '<div class="lt-ok" style="margin-top:8px">SmokeAPI установлен (steam_api.dll.bak найден)</div>' : ""}
      </div>`;
      body.querySelector("#lt-smoke-toggle").addEventListener("click", e => withBusy(e.currentTarget, async () => {
        try {
          if (hasSmokeApi) {
            await invoke("lt_smokeapi_uninstall", { appId });
            toast("SmokeAPI удалён, оригинальные файлы восстановлены", "ok");
          } else {
            toast(await invoke("lt_smokeapi_install", { appId }), "ok");
          }
          drawRight();
        } catch (err) { toast(errMsg(err), "error"); }
      }));
      body.querySelector("#lt-cream-install").addEventListener("click", e => withBusy(e.currentTarget, async () => {
        try { toast(await invoke("lt_creamapi_install", { appId }), "ok"); } catch (err) { toast(errMsg(err), "error"); }
      }));
      return;
    }

    if (toolsState.tab === "saves") {
      body.innerHTML = '<div class="lt-loading">Загружаю…</div>';
      const stamps = await invoke("lt_save_backup_list", { appId }).catch(() => []);
      body.innerHTML = `<div class="lt-panel">
        <div class="lt-panel-title">Бэкапы сохранений</div>
        <p class="lt-muted">Локальные копии сохранений из Steam/userdata. Храните резерв перед обновлениями.</p>
        <button class="lt-btn lt-btn-accent" id="lt-save-create" style="margin-bottom:12px">${UI_ICONS.download} Создать бэкап</button>
        ${stamps.length ? `<div class="lt-save-list">${stamps.map(ts => {
          const d = new Date(ts * 1000);
          return `<div class="lt-row-gap lt-save-row"><span>${d.toLocaleString()}</span><button class="lt-btn lt-btn-sm" data-restore="${ts}">Восстановить</button></div>`;
        }).join("")}</div>` : '<div class="lt-empty">Бэкапов пока нет</div>'}
      </div>`;
      body.querySelector("#lt-save-create").addEventListener("click", e => withBusy(e.currentTarget, async () => {
        try { const path = await invoke("lt_save_backup_create", { appId }); toast(`Бэкап создан: ${path}`, "ok"); drawRight(); }
        catch (err) { toast(errMsg(err), "error"); }
      }));
      body.querySelectorAll("[data-restore]").forEach(btn => btn.addEventListener("click", e => withBusy(e.currentTarget, async () => {
        if (!await confirmAction("Восстановить сохранения из бэкапа? Текущие файлы будут перезаписаны.")) return;
        try { await invoke("lt_save_backup_restore", { appId, timestamp: parseInt(btn.dataset.restore, 10) }); toast("Сохранения восстановлены", "ok"); }
        catch (err) { toast(errMsg(err), "error"); }
      })));
      return;
    }

    if (!lua) { body.innerHTML = '<div class="lt-empty">Lua-файл не найден</div>'; return; }
    body.innerHTML = `<div class="lt-panel">
        <div class="lt-panel-title">Активный пресет</div>
        <label class="lt-preset">
          <span class="lt-preset-main"><strong>${esc(sel ? sel.name : "Текущий файл")}</strong><span class="lt-muted">${esc(presetMeta(sel))}</span></span>
          ${(!sel || sel === activeVariant) ? '<span class="lt-badge lt-badge-ok">АКТИВНА</span>' : ""}
          <select id="lt-preset-select" class="lt-preset-select">
            <option value="" ${!toolsState.preset ? "selected" : ""}>Текущий файл</option>
            ${variants.map(v => `<option value="${esc(v.name)}" ${v.name === toolsState.preset ? "selected" : ""}>${esc(v.name)}${v === activeVariant ? " — активен" : ""}</option>`).join("")}
          </select>
        </label>
        <div class="lt-preset-actions">
          <button class="lt-btn lt-btn-ghost" id="lt-pr-apply" ${!sel || sel === activeVariant ? "disabled" : ""}>${UI_ICONS.check} Применить</button>
          <button class="lt-btn lt-btn-ghost" id="lt-pr-rename" ${sel ? "" : "disabled"}>${UI_ICONS.rename} Переименовать</button>
          <button class="lt-btn lt-btn-ghost" id="lt-pr-save">${UI_ICONS.edit} ${sel ? "Перезаписать" : "Сохранить как пресет"}</button>
          <button class="lt-btn lt-btn-ghost lt-btn-dangertext" id="lt-pr-del" ${sel ? "" : "disabled"}>${UI_ICONS.trash} Удалить</button>
        </div>
      </div>
      <label class="lt-search">${UI_ICONS.search}<input type="text" id="lt-depot-search" placeholder="Поиск депо по названию, ID или типу…" value="${esc(toolsState.depotQ)}"></label>
      <div id="lt-depots"></div>`;


    body.querySelector("#lt-preset-select").addEventListener("change", e => { toolsState.preset = e.target.value; drawRight(); });
    body.querySelector("#lt-pr-apply").addEventListener("click", e => withBusy(e.currentTarget, async () => {
      try { await invoke("lt_load_variant", { appId, name: sel.name }); toast(`Пресет «${sel.name}» применён`, "ok"); drawRight(); }
      catch (err) { toast(errMsg(err), "error"); }
    }));
    body.querySelector("#lt-pr-rename").addEventListener("click", async () => {
      const to = await promptName("Новое имя пресета", sel.name);
      if (!to) return;
      try { await invoke("lt_rename_variant", { appId, from: sel.name, to }); toolsState.preset = to.replace(/[^\p{L}\p{N}_-]/gu, "_"); drawRight(); }
      catch (err) { toast(errMsg(err), "error"); }
    });
    body.querySelector("#lt-pr-save").addEventListener("click", async () => {
      const name = sel ? sel.name : await promptName("Имя нового пресета");
      if (!name) return;
      if (sel && !await confirmAction(`Перезаписать пресет «${sel.name}» текущим файлом?`)) return;
      try { await invoke("lt_save_variant", { appId, name }); toolsState.preset = name.replace(/[^\p{L}\p{N}_-]/gu, "_"); toast("Пресет сохранён", "ok"); drawRight(); }
      catch (err) { toast(errMsg(err), "error"); }
    });
    body.querySelector("#lt-pr-del").addEventListener("click", async () => {
      if (!await confirmAction(`Удалить пресет «${sel.name}»? Текущий lua-файл не изменится.`)) return;
      try { await invoke("lt_delete_variant", { appId, name: sel.name }); toolsState.preset = ""; drawRight(); }
      catch (err) { toast(errMsg(err), "error"); }
    });

    const all = [...lua.entries.map(e => ({ ...e, disabled: false })), ...lua.disabledEntries.map(e => ({ ...e, disabled: true }))];
    ltDepotInfo(appId).then(info => {
      if (!info || toolsState.appId !== appId) return;
      for (const e of all) {
        const d = info.depots[e.id];
        if (!d) continue;
        if (!e.comment && d.name) e.comment = d.name;
        if (!e.sizeOnDisk && d.size) e.sizeOnDisk = d.size;
        e.latestGid = d.gid;
      }
      if (body.isConnected && body.querySelector("#lt-depots")) drawDepots();
    });
    const typeOf = e => (e.id === (lua.baseAppId || appId) ? "ИГРА" : e.hasKey ? "ДЕПО" : "DLC");
    const drawDepots = () => {
      const q = toolsState.depotQ.toLowerCase();
      const list = q ? all.filter(e => String(e.id).includes(q) || (e.comment || "").toLowerCase().includes(q) || typeOf(e).toLowerCase().includes(q)) : all;
      body.querySelector("#lt-depots").innerHTML = `<div class="lt-dp-group">В lua <span class="lt-muted">(${all.length})</span></div>` + list.map(e => {
        const mf = e.manifestId || e.commentedManifestId;
        return `<div class="lt-dp ${e.disabled ? "is-off" : ""}">
          <button class="lt-switch ${e.disabled ? "" : "is-on"}" data-dp-toggle="${e.id}" ${e.id === lua.baseAppId ? "disabled title=\"Основное приложение\"" : ""} aria-label="Включить/выключить"></button>
          <div class="lt-dp-main">
            <div class="lt-dp-title">${esc(e.comment || `Depot ${e.id}`)} <span class="lt-chip lt-chip-${typeOf(e) === "DLC" ? "dlc" : typeOf(e) === "ИГРА" ? "game" : "depot"}">${typeOf(e)}</span></div>
            <div class="lt-dp-sub">${e.id}${e.sizeOnDisk ? ` · ${fmtSize(e.sizeOnDisk)}` : ""}</div>
            ${mf ? `<div class="lt-dp-mf">манифест ${esc(mf)}${e.latestGid && mf !== e.latestGid
              ? (e.manifestId ? ` <span class="lt-warn">· в Steam новее: ${esc(e.latestGid)}</span>` : ` <span class="lt-muted">· в Steam новее — обновится автоматически</span>`)
              : ""}</div>` : ""}
          </div>
          ${e.manifestId && e.latestGid && e.manifestId !== e.latestGid && !e.disabled ? `<button class="lt-btn lt-btn-sm" data-dp-update="${e.id}" title="Закрепить на актуальном манифесте и скачать его">${UI_ICONS.refresh} Обновить</button>` : ""}
          ${mf && !e.disabled ? `<label class="lt-dp-lock"><input type="checkbox" data-dp-lock="${e.id}" ${e.manifestId ? "checked" : ""}> Закрепить</label>` : ""}
        </div>`;
      }).join("");
      body.querySelectorAll("[data-dp-toggle]").forEach(b => b.addEventListener("click", async () => {
        const id = parseInt(b.dataset.dpToggle, 10);
        const entry = all.find(x => x.id === id);
        try {
          const t = await invoke("lt_read_lua", { appId });
          await invoke("lt_write_lua", { appId, content: setDepotEnabled(t, id, entry.disabled) });
          drawRight();
        } catch (err) { toast(errMsg(err), "error"); }
      }));
      body.querySelectorAll("[data-dp-update]").forEach(b => b.addEventListener("click", () => withBusy(b, async () => {
        const id = parseInt(b.dataset.dpUpdate, 10);
        const entry = all.find(x => x.id === id);
        try {
          const t = await invoke("lt_read_lua", { appId });
          await invoke("lt_write_lua", { appId, content: setDepotManifest(t, id, entry.latestGid) });
          outdatedCache.delete(appId);
          await ensureManifests(appId);
          toast(`Депо ${id}: манифест обновлён`, "ok");
          drawRight();
        } catch (err) { toast(errMsg(err), "error"); }
      })));
      body.querySelectorAll("[data-dp-lock]").forEach(c => c.addEventListener("change", async () => {
        const id = parseInt(c.dataset.dpLock, 10);
        try {
          const t = await invoke("lt_read_lua", { appId });
          await invoke("lt_write_lua", { appId, content: setDepotLocked(t, id, c.checked) });
          drawRight();
        } catch (err) { c.checked = !c.checked; toast(errMsg(err), "error"); }
      }));
    };
    drawDepots();
    body.querySelector("#lt-depot-search").addEventListener("input", e => { toolsState.depotQ = e.target.value.trim(); drawDepots(); });
  };

  drawList();
  drawRight();
  el.querySelector("#lt-tl-search").addEventListener("input", e => { toolsState.q = e.target.value.trim(); toolsState.page = 0; drawList(); });
}


const MODES = [
  { key: "bst", mode: "BetterSteamTools", title: "BetterSteamTools", badges: ["rec", "cloud"], repo: "madoiscool/BetterSteamTools",
    desc: "Форк OpenSteamTool с открытым кодом, активно поддерживается — исправления и новые функции." },
  { key: "ost", mode: "stplug-in", title: "OpenSteamTool (Nightly)", badges: ["exp"], repo: "madoiscool/OST-Nightly",
    desc: "Nightly-сборки upstream OpenSteamTool. Свежие изменения раньше всех, но может быть нестабильным." },
  { key: "ltsp", mode: "LTSP", title: "LTSP", badges: [], repo: "madoiscool/LTSP",
    desc: "Альтернативный анлокер (madoiscool/LTSP). Используйте, если BST и OST не работают." },
  { key: "lumacore", mode: "LumaCore", title: "LumaCore", badges: [], repo: "KoriaPolis/LumaCore",
    desc: "Преемник GreenLuma — DLL-инжектор для разблокировки. Старые файлы GreenLuma будут удалены автоматически." },
];
const MODE_CHECK_KEY = "lt_mode_latest";
const MODE_CHECK_TTL = 6 * 3600e3;
const modeLatest = {};
let modeCheckedAt = 0;
let modeCheckRun = null;
let modeInstalling = "";
try {
  const c = JSON.parse(localStorage.getItem(MODE_CHECK_KEY) || "null");
  if (c?.at && c.tags && typeof c.tags === "object") { Object.assign(modeLatest, c.tags); modeCheckedAt = Number(c.at) || 0; }
} catch { }
function checkModeUpdates(force = false) {
  if (!force && Date.now() - modeCheckedAt < MODE_CHECK_TTL) return Promise.resolve(false);
  if (modeCheckRun) return modeCheckRun;
  modeCheckRun = Promise.all(MODES.map(m => invoke("lt_check_mode_update", { mode: m.key })
    .then(v => { if (v?.latest_tag) modeLatest[m.key] = v.latest_tag; }).catch(() => {})))
    .then(() => {
      modeCheckedAt = Date.now();
      try { localStorage.setItem(MODE_CHECK_KEY, JSON.stringify({ at: modeCheckedAt, tags: modeLatest })); } catch { }
      syncNavBadges();
      return true;
    })
    .finally(() => { modeCheckRun = null; });
  return modeCheckRun;
}
const bareVer = v => String(v || "").trim().replace(/^v/i, "");
function modeUpdate() {
  if (!pluginStatus?.installed || !pluginStatus.version) return null;
  const m = MODES.find(x => x.mode === pluginStatus.mode);
  const latest = m && modeLatest[m.key];
  if (!latest || bareVer(latest) === bareVer(pluginStatus.version)) return null;
  return { mode: m, latest };
}
function agoText(ts) {
  if (!ts) return "";
  const min = Math.floor((Date.now() - ts) / 60e3);
  if (min < 1) return "только что";
  if (min < 60) return `${min} мин. назад`;
  const h = Math.floor(min / 60);
  return h < 24 ? `${h} ч. назад` : new Date(ts).toLocaleDateString("ru-RU");
}
const BADGE = {
  active: `<span class="lt-badge2 is-ok">${UI_ICONS.check} АКТИВЕН</span>`,
  rec: `<span class="lt-badge2 is-blue">${UI_ICONS.star} РЕКОМЕНДУЕТСЯ</span>`,
  cloud: `<span class="lt-badge2 is-violet">${UI_ICONS.cloud} ПОДДЕРЖКА CLOUDREDIRECT</span>`,
  exp: '<span class="lt-badge2 is-warn">ЭКСПЕРИМЕНТАЛЬНЫЙ</span>',
};
function modeHeroHtml() {
  const ps = pluginStatus;
  const known = MODES.find(m => m.mode === ps?.mode);
  const upd = modeUpdate();
  const ver = ps?.version ? `v${esc(bareVer(ps.version))}` : "";
  const checked = modeCheckedAt ? `проверено ${agoText(modeCheckedAt)}` : "обновления ещё не проверялись";
  const steamNote = steamInfo?.running ? `<span class="lt-warn">Steam запущен — установка его перезапустит</span>` : "";
  let title, line, action = "";
  if (!ps?.installed) {
    title = "Плагин не установлен";
    line = "Без плагина игры из LuaProject не появятся в Steam. Начните с BetterSteamTools — он рекомендуется.";
    action = `<button class="lt-btn lt-hs-btn" data-install-mode="bst">Установить BetterSteamTools</button>`;
  } else if (!known) {
    title = `Свой анлокер · ${esc(ps.mode || "")}`;
    line = "LuaProject не управляет этим анлокером и не проверяет его обновления.";
  } else if (upd) {
    title = `${esc(known.title)} ${ver}`;
    line = `<span class="lt-warn">Доступно обновление ${esc(upd.latest)}</span>`;
    action = `<button class="lt-btn lt-hs-btn" data-install-mode="${known.key}">Обновить до ${esc(upd.latest)}</button>`;
  } else {
    title = `${esc(known.title)} ${ver}`;
    line = modeLatest[known.key] && ps.version ? `<span class="lt-ok">Последняя версия</span>` : "Версию сравнить не с чем — нажмите «Проверить обновления»";
  }
  return `<div class="lt-mhero${upd ? " is-update" : !ps?.installed ? " is-missing" : ""}">
    <span class="lt-mhero-ic">${UI_ICONS.puzzle}</span>
    <div class="lt-mhero-main">
      <span class="lt-mhero-k">Сейчас работает</span>
      <strong>${title}</strong>
      <span class="lt-mhero-line">${line}</span>
      <span class="lt-mhero-meta">${[checked, steamNote].filter(Boolean).join(" · ")}</span>
    </div>
    ${action}
  </div>`;
}

async function renderMode(el) {
  const current = pluginStatus?.installed ? pluginStatus.mode : null;
  const curVer = bareVer(pluginStatus?.version);
  const anyKnown = MODES.some(m => m.mode === current);
  const busy = !!modeInstalling;
  el.innerHTML = `<div class="lt-narrow lt-narrow-wide">
    <div class="lt-head">
      <div><h2 class="lt-page-title lt-title-tight">Режим</h2>
      <p class="lt-page-sub">Переключите бэкенд, используемый для разблокировки игр, добавленных через LuaProject.</p></div>
      <button class="lt-btn lt-btn-ghost" id="lt-mode-check">${UI_ICONS.refresh} Проверить обновления</button>
    </div>
    ${modeHeroHtml()}
    ${MODES.map(m => {
      const active = current === m.mode;
      const latest = modeLatest[m.key];
      const fresh = active && latest && curVer && bareVer(latest) !== curVer;
      const status = active
        ? [curVer ? `Установлено v${esc(curVer)}` : "Установлено", fresh ? `<span class="lt-warn">доступно ${esc(latest)}</span>` : latest && curVer ? `<span class="lt-ok">актуально</span>` : ""].filter(Boolean).join(" · ")
        : (latest ? `Последняя версия: ${esc(latest)}` : "Неактивен");
      const label = modeInstalling === m.key ? "Устанавливаю…" : fresh ? `Обновить до ${esc(latest)}` : active ? "Переустановить" : "Переключиться на этот";
      return `<div class="lt-mcard${active ? " is-active" : ""}">
        <div class="lt-mcard-main">
          <div class="lt-mcard-title">${UI_ICONS.wrench}<strong>${m.title}</strong>${active ? BADGE.active : ""}${m.badges.map(b => BADGE[b]).join("")}</div>
          <p class="lt-mcard-desc">${m.desc}</p>
          <div class="lt-mcard-status">${status}</div>
        </div>
        <div class="lt-mcard-acts">
          <button class="lt-btn lt-btn-ghost lt-btn-sm" data-mode-rel="${esc(m.repo)}" title="Список версий и изменений на GitHub">Релизы ↗</button>
          <button class="lt-btn ${fresh ? "lt-hs-btn" : "lt-btn-ghost"}" data-install-mode="${m.key}"${busy ? " disabled" : ""}>${label}</button>
        </div>
      </div>`;
    }).join("")}
    <div class="lt-mcard">
      <div class="lt-mcard-main">
        <div class="lt-mcard-title">${UI_ICONS.wrench}<strong>Свой анлокер</strong>${current && !anyKnown ? BADGE.active : ""}</div>
        <p class="lt-mcard-desc">Используйте своё решение для разблокировки — мы в него не вмешиваемся. Плагины, установленные этим приложением, будут удалены.</p>
        <div class="lt-mcard-status">${current && !anyKnown ? `Активен · ${esc(current)}` : "Неактивен"}</div>
      </div>
      <button class="lt-btn lt-btn-ghost" data-install-mode="custom"${busy ? " disabled" : ""}>${modeInstalling === "custom" ? "Устанавливаю…" : "Переключиться на этот"}</button>
    </div>
    <div class="lt-sep"></div>
    <div id="lt-cr-card"></div>
  </div>`;

  el.querySelectorAll("[data-mode-rel]").forEach(btn => btn.addEventListener("click", () => {
    openExternal(`https://github.com/${btn.dataset.modeRel}/releases`).catch(err => toast(errMsg(err), "error"));
  }));
  el.querySelectorAll("[data-install-mode]").forEach(btn => btn.addEventListener("click", async () => {
    if (modeInstalling) return;
    const mode = btn.dataset.installMode;
    const msg = mode === "custom" ? "Удалить установленный этим приложением плагин и перейти на свой анлокер? Steam будет перезапущен."
      : "Установка перезапустит Steam. Продолжить?";
    if (!await confirmAction(msg)) return;
    modeInstalling = mode;
    if (currentPage === "mode") renderMode(el);
    try {
      toast(await invoke("lt_install_mode", { mode }), "ok");
      pluginStatus = await invoke("lt_plugin_status");
    } catch (e) { toast(errMsg(e), "error"); }
    modeInstalling = "";
    try { steamInfo = await invoke("lt_steam_info"); } catch { }
    syncNavBadges();
    if (currentPage === "mode") renderMode(el);
  }));

  el.querySelector("#lt-mode-check").addEventListener("click", e => withBusy(e.currentTarget, async () => {
    await checkModeUpdates(true);
    if (currentPage === "mode") renderMode(el);
  }));
  if (Date.now() - modeCheckedAt >= MODE_CHECK_TTL) checkModeUpdates().then(ran => { if (ran && currentPage === "mode") renderMode(el); });

  try {
    const cr = await invoke("lt_cloud_redirect_state");
    const box = el.querySelector("#lt-cr-card");
    if (!box) return;
    let crVer = "";
    try { const info = await invoke("lt_tool_info", { tool: "cloudredirect" }); if (info?.version) crVer = info.version; } catch { /* not installed */ }
    let crStatus;
    if (cr.conflict === "lumacore") {
      crStatus = '<span class="lt-warn">Конфликт: в папке Steam остались файлы LumaCore — CloudRedirect не развернётся, пока они там. Переключитесь на BetterSteamTools выше, он их уберёт.</span>';
    } else if (cr.conflict === "no_bst" || !cr.supported) {
      crStatus = '<span class="lt-warn">Нужен BetterSteamTools — выберите его в списке режимов выше.</span>';
    } else if (!cr.dll_deployed) {
      crStatus = 'Готов к установке — откройте «Управление» и нажмите Deploy DLL.';
    } else if (cr.enabled) {
      crStatus = '<span class="lt-ok">Включён</span> — не забудьте перезапустить Steam после изменений.';
    } else {
      crStatus = 'Установлен, но выключен.';
    }
    const crCanToggle = cr.supported && !cr.conflict;
    box.innerHTML = `<div class="lt-mcard">
      <div class="lt-mcard-main">
        <div class="lt-mcard-title lt-cr-title">${UI_ICONS.cloud}<strong>CloudRedirect</strong>${crVer ? `<span class="lt-muted">${esc(crVer)}</span>` : ""}</div>
        <p class="lt-mcard-desc">Возвращает Steam Cloud для разблокированных игр через сторонние хранилища — Google Drive, OneDrive, Cloudflare R2, S3, WebDAV и локальную папку. Работает только с BetterSteamTools; после включения перезапустите Steam.</p>
        <div class="lt-mcard-status">${crStatus}</div>
      </div>
      <div class="lt-row-gap">
        <button class="lt-btn lt-btn-ghost" id="lt-cr-manage" title="Настройка облачных хранилищ (CloudRedirect.exe)">Управление</button>
        <button class="lt-btn lt-btn-ghost" id="lt-cr-toggle" ${crCanToggle ? "" : "disabled"}>${cr.enabled ? "Выключить" : "Включить"}</button>
      </div>
    </div>`;
    box.querySelector("#lt-cr-manage").addEventListener("click", e => withBusy(e.currentTarget, async () => {
      await launchTool("cloudredirect", "CloudRedirect");
      // CloudRedirect.exe deploys the DLL after the user clicks Deploy inside it;
      // refresh the card when our window regains focus so the state reflects it.
      const onFocus = () => { window.removeEventListener("focus", onFocus); if (currentPage === "mode") renderMode(el); };
      window.addEventListener("focus", onFocus);
    }));
    box.querySelector("#lt-cr-toggle").addEventListener("click", e => withBusy(e.currentTarget, async () => {
      try {
        await invoke("lt_cloud_redirect_toggle", { enable: !cr.enabled });
        toast(cr.enabled ? "CloudRedirect выключен" : "CloudRedirect включён — перезапустите Steam", "ok");
        renderMode(el);
      } catch (err) { toast(errMsg(err), "error"); }
    }));
  } catch { }
}


let fixesCache = null;
const fixState = { q: "", tag: null, mine: false, page: 0, perPage: 24 };

async function renderFixes(el, force = false) {
  el.innerHTML = `<div class="lt-head">
      <h2 class="lt-page-title">Фиксы</h2>
      <div class="lt-head-actions">
        <button class="lt-btn lt-btn-ghost" id="lt-fix-onlinefix">🌐 Online-Fix.me</button>
        <button class="lt-btn lt-btn-ghost" id="lt-fix-refresh">${UI_ICONS.refresh} Обновить</button>
      </div>
    </div>
    <label class="lt-search">${UI_ICONS.search}<input type="text" id="lt-fix-search" placeholder="Поиск по имени или App ID…" value="${esc(fixState.q)}"></label>
    <div class="lt-chips" id="lt-fix-tags"></div>
    <div id="lt-fixes-list"><div class="lt-loading">Загружаю…</div></div>
    <div id="lt-fix-pager"></div>`;
  el.querySelector("#lt-fix-refresh").addEventListener("click", () => renderFixes(el, true));
  el.querySelector("#lt-fix-onlinefix").addEventListener("click", () => { openExternal("https://online-fix.me"); });

  if (!fixesCache || force) {
    const data = await ltDenuvoListings();
    fixesCache = Array.isArray(data) ? [...data].sort((a, b) => (b.fixCount || 0) - (a.fixCount || 0)) : [];
  }
  if (currentPage !== "fixes") return;

  const tags = new Map();
  fixesCache.forEach(g => (g.tags || []).forEach(t => tags.set(t.id || t, t.name || t)));
  const tagBox = el.querySelector("#lt-fix-tags");
  const drawTags = () => {
    tagBox.innerHTML = `<button class="lt-chip2 ${fixState.mine ? "is-active" : ""}" data-mine>Мои игры</button>`
      + [...tags.entries()].sort((a, b) => String(a[1]).localeCompare(String(b[1])))
        .map(([id, nm]) => `<button class="lt-chip2 ${fixState.tag === id ? "is-active" : ""}" data-tag="${esc(id)}">${esc(nm)}</button>`).join("");
    tagBox.querySelector("[data-mine]").addEventListener("click", () => { fixState.mine = !fixState.mine; fixState.page = 0; drawTags(); draw(); });
    tagBox.querySelectorAll("[data-tag]").forEach(b => b.addEventListener("click", () => {
      fixState.tag = fixState.tag === b.dataset.tag ? null : b.dataset.tag; fixState.page = 0; drawTags(); draw();
    }));
  };

  const draw = () => {
    const q = fixState.q.toLowerCase();
    const mine = new Set(installedList.map(i => String(i.app_id)));
    const list = fixesCache.filter(g =>
      (!q || (g.name || "").toLowerCase().includes(q) || String(g.appid).includes(q))
      && (!fixState.mine || mine.has(String(g.appid)))
      && (!fixState.tag || (g.tags || []).some(t => (t.id || t) === fixState.tag)));
    const pages = Math.max(1, Math.ceil(list.length / fixState.perPage));
    fixState.page = Math.min(fixState.page, pages - 1);
    const slice = list.slice(fixState.page * fixState.perPage, (fixState.page + 1) * fixState.perPage);
    const box = el.querySelector("#lt-fixes-list");
    box.innerHTML = slice.length
      ? `<div class="lt-gc-grid">${slice.map(g => gameCardHtml({ appId: g.appid, name: g.name || `App ${g.appid}`, img: g.header_image, sub: `Фиксов: ${g.fixCount ?? "?"}` }).replace('data-appid=', 'data-fixappid=')).join("")}</div>`
      : '<div class="lt-empty">Нет фиксов</div>';
    box.querySelectorAll("[data-fixappid]").forEach(b => b.addEventListener("click", () => openFixDetail(parseInt(b.dataset.fixappid, 10))));
    const pg = el.querySelector("#lt-fix-pager");
    pg.innerHTML = pagerHtml(fixState.page, pages, fixState.perPage, undefined, list.length);
    bindPager(pg, p => { fixState.page = p; draw(); el.closest(".lt-main")?.scrollTo?.(0, 0); }, n => { fixState.perPage = n; fixState.page = 0; draw(); });
  };
  drawTags();
  draw();
  el.querySelector("#lt-fix-search").addEventListener("input", e => { fixState.q = e.target.value.trim(); fixState.page = 0; draw(); });
}


async function renderPlugin(el) {
  try { pluginStatus = await invoke("lt_plugin_status"); } catch { }
  const ps = pluginStatus;
  const ver = ps?.version ? `v${String(ps.version).replace(/^v/i, "")}` : "—";
  const loaderOk = !!ps?.dll_path;
  const row = (ok, label, value) => `<div class="lt-st-row">${ok ? `<span class="lt-st-ok">${UI_ICONS.ok}</span>` : `<span class="lt-st-no">${UI_ICONS.no}</span>`}<span class="lt-st-label">${label}</span><span class="lt-st-val">${value}</span></div>`;
  el.innerHTML = `<div class="lt-narrow lt-narrow-wide">
    <h2 class="lt-page-title lt-title-tight">Плагин</h2>
    <p class="lt-page-sub">Анлокер Steam, через который работают игры, добавленные в LuaProject.</p>
    <div class="lt-panel lt-st">
      <div class="lt-st-head">${UI_ICONS.puzzle}<strong>Статус</strong></div>
      <div class="lt-st-row"><span class="lt-st-tag">${UI_ICONS.tag}</span><span class="lt-st-label">Установленная версия</span><span class="lt-st-val"><strong>${esc(ver)}</strong></span></div>
      ${row(!!ps?.installed, "Режим", esc(ps?.mode || "Не установлен"))}
      ${row(loaderOk, "Загрузчик", loaderOk ? `<code>${esc(ps.dll_path)}</code>` : "Не установлено")}
      ${row(!!steamInfo?.path, "Steam", steamInfo?.path ? esc(steamInfo.path) : "Не найден")}
      <div class="lt-st-actions">
        ${ps?.installed
          ? `<button class="lt-btn lt-hs-btn" data-page="mode">Проверить обновления</button>
             <button class="lt-btn lt-btn-ghost" data-page="mode" title="Переустановка перезапускает Steam">Переустановить</button>`
          : '<button class="lt-btn lt-hs-btn" data-page="mode">Установить</button>'}
      </div>
    </div>
    <div class="lt-feat-title">Ключевые возможности</div>
    <div class="lt-feat"><span class="lt-feat-ic">${UI_ICONS.plus}</span>Игры из lua-файлов появляются в библиотеке Steam и скачиваются как обычные</div>
    <div class="lt-feat"><span class="lt-feat-ic">${UI_ICONS.refresh}</span>Манифесты обновляются автоматически, если депо не закреплены</div>
    <div class="lt-feat"><span class="lt-feat-ic">${UI_ICONS.cloud}</span>CloudRedirect — сохранения в облаке для разблокированных игр (BetterSteamTools)</div>
    <p class="lt-footnote">Плагин устанавливается в папку Steam. Переустановка и смена режима перезапускают Steam.</p>
  </div>`;
}



function catalogizeUtilities(el) {
  const grid = el.querySelector(".lt-tools-grid");
  if (!grid) return;
  grid.classList.add("lt-catalog");
  for (const card of [...grid.querySelectorAll(":scope > .lt-tool-card")]) {
    const det = document.createElement("details");
    det.className = "lt-tool-card lt-cat-item";
    const sum = document.createElement("summary");
    const h = card.querySelector(":scope > h3");
    const d = card.querySelector(":scope > p.lt-muted");
    sum.innerHTML = `<span class="lt-cat-name">${h ? h.innerHTML : ""}</span>${d ? `<span class="lt-cat-desc">${d.innerHTML}</span>` : ""}<span class="lt-cat-chev">›</span>`;
    h?.remove(); d?.remove();
    det.appendChild(sum);
    const body = document.createElement("div");
    body.className = "lt-cat-body";
    while (card.firstChild) body.appendChild(card.firstChild);
    det.appendChild(body);
    card.replaceWith(det);
  }
}

async function renderUtilities(el) {
  el.innerHTML = `<h3 class="lt-utils-title">Утилиты</h3>
    <div class="lt-tools-grid">
      <div class="lt-tool-card"><h3>🎮 DLC Генератор</h3><p class="lt-muted">Генерация DLC-записей</p>
        <div class="lt-tool-form"><input type="text" class="lt-input" id="lt-dlc-appid" placeholder="AppID"><button class="lt-btn lt-btn-primary" id="lt-dlc-gen">Сгенерировать</button></div>
        <div id="lt-dlc-result"></div>
      </div>
      <div class="lt-tool-card"><h3>📊 Лимиты API</h3><p class="lt-muted">Использование за сегодня</p><div id="lt-usage-info" class="lt-loading">Загружаю…</div></div>
      <div class="lt-tool-card"><h3>📦 Варианты / Пресеты</h3><p class="lt-muted">Сохранённые lua-конфигурации</p>
        <div class="lt-tool-form"><input type="text" class="lt-input" id="lt-var-appid" placeholder="AppID"><button class="lt-btn" id="lt-var-list">Показать</button></div>
        <div id="lt-var-result"></div>
      </div>
      <div class="lt-tool-card"><h3>⬇ DepotDownloaderMod</h3><p class="lt-muted">Прямая скачка депо без Steam</p>
        <div id="lt-ddm-info" class="lt-loading">Проверяю…</div>
        <div class="lt-tool-form" style="margin-top:8px">
          <input type="text" class="lt-input" id="lt-ddm-appid" placeholder="AppID"><input type="text" class="lt-input" id="lt-ddm-depot" placeholder="DepotID">
        </div>
        <div class="lt-tool-form"><button class="lt-btn" id="lt-ddm-install">Установить/Обновить</button><button class="lt-btn lt-btn-primary" id="lt-ddm-run">Скачать</button></div>
        <pre id="lt-ddm-out" class="lt-muted" style="font-size:.75rem;max-height:200px;overflow:auto;margin-top:8px"></pre>
      </div>
      <div class="lt-tool-card"><h3>🔑 Hubcap</h3><p class="lt-muted">Альтернативный источник манифестов</p>
        <div class="lt-tool-form"><input type="text" class="lt-input" id="lt-hubcap-key" placeholder="API-ключ"><button class="lt-btn" id="lt-hubcap-save">Сохранить</button></div>
        <div id="lt-hubcap-status"></div>
      </div>
      <div class="lt-tool-card"><h3>🎮 KerneLua</h3><p class="lt-muted">kernelos.org — источник через Discord</p>
        <div id="lt-kernelua-status">${ltConfig.kernelua_token ? '<span class="lt-ok">Подключено</span>' : '<span class="lt-muted">Не авторизован</span>'}</div>
        <div class="lt-tool-form" style="margin-top:8px">
          <button class="lt-btn lt-btn-sm" id="lt-kernelua-open">Открыть сайт</button>
          <input type="text" class="lt-input" id="lt-kernelua-token" placeholder="Токен (из localStorage)" style="flex:1">
          <button class="lt-btn" id="lt-kernelua-save">Сохранить</button>
        </div>
        <p class="lt-muted" style="font-size:.7rem;margin-top:4px">Авторизуйтесь на сайте → DevTools (F12) → Console → <code>localStorage.getItem('kernelua_token')</code></p>
      </div>
      <div class="lt-tool-card"><h3>🌐 DNS-over-HTTPS</h3><p class="lt-muted">Обход блокировок через 1.1.1.1</p>
        <div class="lt-tool-form"><input type="text" class="lt-input" id="lt-doh-host" value="lua.tools"><button class="lt-btn" id="lt-doh-resolve">Resolve</button></div>
        <div id="lt-doh-result"></div>
      </div>
      <div class="lt-tool-card"><h3>🔓 Steamless</h3><p class="lt-muted">Снятие SteamStub DRM с exe</p>
        <div id="lt-steamless-status" class="lt-loading">Проверяю…</div>
        <div class="lt-tool-form" style="margin-top:8px">
          <input type="text" class="lt-input" id="lt-steamless-appid" placeholder="AppID" style="max-width:110px">
          <button class="lt-btn" id="lt-steamless-find">Найти exe</button>
        </div>
        <div class="lt-tool-form">
          <input type="text" class="lt-input" id="lt-steamless-exe" placeholder="Путь к .exe игры" list="lt-steamless-exes">
          <datalist id="lt-steamless-exes"></datalist>
        </div>
        <div class="lt-tool-form">
          <button class="lt-btn" id="lt-steamless-install-btn">Установить / Обновить</button>
          <button class="lt-btn lt-btn-primary" id="lt-steamless-run-btn">Снять DRM</button>
        </div>
        <pre id="lt-steamless-out" class="lt-muted" style="font-size:.75rem;max-height:200px;overflow:auto;margin-top:8px"></pre>
      </div>
      <div class="lt-tool-card"><h3>🧩 SteamAutoCrack</h3><p class="lt-muted">Эмулятор Steam API (Goldberg) для запуска без Steam. Скачивается с GitHub в папку приложения.</p>
        <div id="lt-sac-status" class="lt-muted">—</div>
        <div class="lt-tool-form"><button class="lt-btn lt-btn-primary" id="lt-sac-run">Запустить</button></div>
      </div>
    </div>`;
  catalogizeUtilities(el);

  el.querySelector("#lt-dlc-gen").addEventListener("click", async () => {
    const appId = el.querySelector("#lt-dlc-appid").value.trim();
    const aid = parseInt(appId, 10);
    const r = el.querySelector("#lt-dlc-result");
    if (!/^\d+$/.test(appId) || !aid) { r.innerHTML = '<span class="lt-warn">Введите числовой AppID</span>'; return; }
    r.innerHTML = '<div class="lt-loading">Генерирую…</div>';
    try {
      const url = ltDlcGenerateUrl(appId, appId, "");
      const filePath = await cachedDownload(`dlc:${aid}`, url, `${gameName(aid)} · DLC`);
      await invoke("lt_install_file", { path: filePath, appId: aid, autoUpdate: false });
      r.innerHTML = '<span class="lt-ok">✅ DLC установлены</span>';
    } catch (e) { r.innerHTML = `<span class="lt-error">${esc(errMsg(e))}</span>`; }
  });

  el.querySelector("#lt-var-list").addEventListener("click", async () => {
    const rawId = el.querySelector("#lt-var-appid").value.trim(); if (!rawId) return;
    const aid = parseInt(rawId, 10); if (!Number.isFinite(aid)) return;
    const r = el.querySelector("#lt-var-result");
    try {
      const variants = await invoke("lt_list_variants", { appId: aid });
      if (!variants.length) { r.innerHTML = '<div class="lt-empty">Нет сохранённых вариантов</div>'; return; }
      r.replaceChildren();
      for (const v of variants) {
        const row = document.createElement("div");
        row.className = "lt-var-row";
        row.innerHTML = `<span><strong></strong> · ${v.depot_count} депо, ${v.dlc_count} DLC${v.is_pinned ? ' 📌' : ''}</span><span class="lt-muted"></span><button class="lt-btn lt-btn-sm lt-var-load">Загрузить</button><button class="lt-btn lt-btn-sm lt-btn-danger lt-var-del">✕</button>`;
        row.querySelector("strong").textContent = v.name;
        row.querySelector(".lt-muted").textContent = v.hash;
        row.querySelector(".lt-var-load").addEventListener("click", e => withBusy(e.currentTarget, async () => {
          try { await invoke("lt_load_variant", { appId: aid, name: v.name }); toast(`Вариант «${v.name}» загружен`, "ok"); }
          catch (err) { toast(errMsg(err), "error"); }
        }));
        row.querySelector(".lt-var-del").addEventListener("click", e => withBusy(e.currentTarget, async () => {
          if (!await confirmAction(`Удалить вариант «${v.name}»?`)) return;
          try { await invoke("lt_delete_variant", { appId: aid, name: v.name }); toast("Удалён", "ok"); el.querySelector("#lt-var-list").click(); }
          catch (err) { toast(errMsg(err), "error"); }
        }));
        r.appendChild(row);
      }
    } catch (e) { r.innerHTML = `<span class="lt-error">${esc(errMsg(e))}</span>`; }
  });

  if (ltIsLoggedIn()) {
    const usage = await ltUsage();
    const u = el.querySelector("#lt-usage-info");
    if (usage) { u.innerHTML = `<div class="lt-usage-bar"><div class="lt-usage-fill" style="width:${Math.min(100, usage.used / usage.limit * 100)}%"></div></div><span>${usage.used} / ${usage.limit}</span>`; }
    else { u.innerHTML = '<span class="lt-muted">Нет данных</span>'; }
  } else { el.querySelector("#lt-usage-info").innerHTML = '<span class="lt-warn">Войдите</span>'; }

  invoke("lt_depot_downloader_info").then(info => {
    const e = el.querySelector("#lt-ddm-info"); if (!e) return;
    e.innerHTML = info.installed ? `<span class="lt-ok">Установлен</span> · <span class="lt-muted">${esc(info.exe_path || '')}</span>` : '<span class="lt-warn">Не установлен</span>';
    if (info.latest_tag) e.innerHTML += ` · Последняя: <strong>${esc(info.latest_tag)}</strong>`;
  }).catch(e => { const r = el.querySelector("#lt-ddm-info"); if (r) r.innerHTML = `<span class="lt-error">${esc(errMsg(e))}</span>`; });
  el.querySelector("#lt-ddm-install")?.addEventListener("click", async () => {
    try { toast("Скачиваю DepotDownloaderMod…", "info"); const path = await invoke("lt_depot_downloader_install"); toast("Установлено: " + path, "ok"); renderUtilities(el); }
    catch (e) { toast(errMsg(e), "error"); }
  });
  el.querySelector("#lt-ddm-run")?.addEventListener("click", async () => {
    const appId = el.querySelector("#lt-ddm-appid").value.trim();
    const depot = el.querySelector("#lt-ddm-depot").value.trim();
    if (!/^\d+$/.test(appId) || !/^\d+$/.test(depot)) { toast("Укажите числовые AppID и DepotID", "warn"); return; }
    const out = el.querySelector("#lt-ddm-out"); out.textContent = "Скачиваю… (может занять долго)";
    await withBusy(el.querySelector("#lt-ddm-run"), async () => {
      try {
        out.textContent = await invoke("lt_depot_downloader_run", { appId: Number(appId), depotId: Number(depot) });
      } catch (e) { out.textContent = errMsg(e); }
    });
  });

  invoke("lt_config_get").then(cfg => {
    const existing = cfg?.hubcap_key; if (existing) el.querySelector("#lt-hubcap-key").value = existing;
  }).catch(() => {});
  el.querySelector("#lt-hubcap-save")?.addEventListener("click", e => withBusy(e.currentTarget, async () => {
    const key = el.querySelector("#lt-hubcap-key").value.trim();
    const s = el.querySelector("#lt-hubcap-status"); s.innerHTML = '<div class="lt-loading">Проверяю ключ…</div>';
    try {
      const res = await invoke("lt_hubcap_validate", { apiKey: key });
      await invoke("lt_config_set", { key: "hubcap_key", value: key });
      ltConfig.hubcap_key = key;
      const used = res?.daily_usage ?? res?.usage ?? res?.used;
      const limit = res?.daily_limit ?? res?.limit;
      const expRaw = res?.api_key_expires_at ?? res?.expires_at ?? res?.expiry;
      const exp = expRaw ? (isNaN(Date.parse(expRaw)) ? expRaw : new Date(expRaw).toLocaleDateString()) : null;
      const extra = [
        used != null && limit ? `сегодня ${esc(used)} / ${esc(limit)}` : "",
        exp ? `до ${esc(exp)}` : "",
      ].filter(Boolean).join(" · ");
      s.innerHTML = `<span class="lt-ok">✅ Ключ принят${extra ? ` · ${extra}` : ""}</span>`;
    } catch (err) { s.innerHTML = `<span class="lt-error">${esc(errMsg(err))}</span>`; }
  }));

  if (ltConfig.kernelua_token) {
    const inp = el.querySelector("#lt-kernelua-token");
    if (inp) inp.value = ltConfig.kernelua_token;
  }
  el.querySelector("#lt-kernelua-open")?.addEventListener("click", () => {
    openExternal("https://kernelos.org/games/");
  });
  el.querySelector("#lt-kernelua-save")?.addEventListener("click", e => withBusy(e.currentTarget, async () => {
    const token = el.querySelector("#lt-kernelua-token").value.trim();
    const s = el.querySelector("#lt-kernelua-status");
    if (!token) { s.innerHTML = '<span class="lt-error">Введите токен</span>'; return; }
    s.innerHTML = '<div class="lt-loading">Проверяю…</div>';
    try {
      await invoke("lt_kernelua_validate", { token });
      await invoke("lt_config_set", { key: "kernelua_token", value: token });
      ltConfig.kernelua_token = token;
      s.innerHTML = '<span class="lt-ok">Токен принят</span>';
      toast("KerneLua подключён", "ok");
    } catch (err) { s.innerHTML = `<span class="lt-error">${esc(errMsg(err))}</span>`; }
  }));

  el.querySelector("#lt-doh-resolve")?.addEventListener("click", async () => {
    const host = el.querySelector("#lt-doh-host").value.trim(); if (!host) return;
    const r = el.querySelector("#lt-doh-result"); r.innerHTML = '<div class="lt-loading">…</div>';
    try { const ips = await invoke("lt_doh_resolve", { host }); r.innerHTML = ips.length ? ips.map(ip => `<code>${esc(ip)}</code>`).join(" ") : '<span class="lt-muted">Нет ответа</span>'; }
    catch (e) { r.innerHTML = `<span class="lt-error">${esc(errMsg(e))}</span>`; }
  });

  invoke("lt_tool_info", { tool: "steamautocrack" }).then(i => {
    const s = el.querySelector("#lt-sac-status");
    if (s) s.textContent = i.installed ? `Установлено · ${i.version || "?"}` : "Не установлено — скачается при запуске (~37 МБ)";
  }).catch(() => {});
  el.querySelector("#lt-sac-run")?.addEventListener("click", e => withBusy(e.currentTarget, () => launchTool("steamautocrack", "SteamAutoCrack")));
  el.querySelector("#lt-steamless-find")?.addEventListener("click", async () => {
    const aid = parseInt(el.querySelector("#lt-steamless-appid").value, 10);
    if (!aid) { toast("Введите AppID", "warn"); return; }
    try {
      const exes = await invoke("lt_find_game_exes", { appId: aid });
      if (!exes.length) { toast("Exe не найден", "warn"); return; }
      el.querySelector("#lt-steamless-exe").value = exes[0];
      el.querySelector("#lt-steamless-exes").innerHTML = exes.map(x => `<option value="${esc(x)}"></option>`).join("");
    } catch (err) { toast(errMsg(err), "error"); }
  });
  invoke("lt_steamless_info").then(info => {
    const s = el.querySelector("#lt-steamless-status");
    if (s) s.innerHTML = info.installed ? `<span class="lt-ok">Установлено${info.version ? ` · ${esc(info.version)}` : ''}</span>` : '<span class="lt-muted">Не установлено</span>';
  }).catch(() => { const s = el.querySelector("#lt-steamless-status"); if (s) s.textContent = "—"; });

  el.querySelector("#lt-steamless-install-btn")?.addEventListener("click", async () => {
    const s = el.querySelector("#lt-steamless-status"); s.innerHTML = '<div class="lt-loading">Скачиваю…</div>';
    try { const v = await invoke("lt_steamless_install"); s.innerHTML = `<span class="lt-ok">Установлено · ${esc(v)}</span>`; toast("Steamless установлен", "ok"); }
    catch (e) { s.innerHTML = `<span class="lt-error">${esc(errMsg(e))}</span>`; }
  });

  el.querySelector("#lt-steamless-run-btn")?.addEventListener("click", async () => {
    const exe = el.querySelector("#lt-steamless-exe").value.trim();
    if (!exe) { toast("Укажите путь к exe", "warn"); return; }
    const out = el.querySelector("#lt-steamless-out"); out.textContent = "Обрабатываю…";
    try { const r = await invoke("lt_steamless_run", { exePath: exe }); out.textContent = r; toast("DRM снят", "ok"); }
    catch (e) { out.textContent = String(e); toast("Ошибка Steamless", "error"); }
  });
}

async function openFixDetail(appId) {
  rememberPlace();
  const el = $("#lt-page-content");
  el.innerHTML = '<div class="lt-loading">Загружаю фиксы…</div>';
  try {
    const fixes = await ltDenuvoFixes(String(appId));
    const hasBackup = await invoke("lt_has_fix_backup", { appId });
    const gameInfo = await invoke("lt_game_install_path", { appId });
    const game = fixesCache?.find(g => Number(g.appid || g.appId) === appId);
    const name = game?.name || game?.game || `App ${appId}`;

    el.innerHTML = `<button class="lt-btn lt-btn-sm" id="lt-back-fix">← Назад к фиксам</button>
      <div class="lt-detail" style="margin-top:12px">
        <div class="lt-detail-header">
          <img data-lt-img="${appId}" src="${esc(steamHeader(appId))}" class="lt-detail-img" alt="">
          <div class="lt-detail-meta">
            <h3>${esc(name)}</h3><span class="lt-card-id">AppID: ${appId}</span>
            <div style="margin-top:8px">${gameInfo.installed ? `<span class="lt-ok">Установлена: ${esc(gameInfo.path)}</span>` : '<span class="lt-warn">Игра не установлена на диск</span>'}</div>
            ${hasBackup ? '<div style="margin-top:6px"><span class="lt-warn">⚠ Есть применённый фикс</span> <button class="lt-btn lt-btn-sm lt-btn-danger" id="lt-revert-fix">Откатить</button></div>' : ''}
          </div>
        </div>
        <h4 style="margin-top:16px">Доступные фиксы (${fixes?.length || 0})</h4>
        <div class="lt-fix-list" id="lt-fix-items">${!fixes?.length ? '<div class="lt-empty">Нет фиксов</div>' : fixes.map(f => `
          <div class="lt-fix-item">
            <div class="lt-fix-item-head"><strong>${esc(f.title || f.name || 'Fix')}</strong><span class="lt-muted">${esc(f.created_at ? new Date(f.created_at).toLocaleDateString() : '')}</span></div>
            ${f.description ? `<div class="lt-md lt-muted">${md(f.description)}</div>` : ''}
            <div class="lt-fix-item-tags">${(f.tags || []).map(t => `<span class="lt-tag lt-tag-sm">${esc(t.name || t)}</span>`).join("")}</div>
            <div class="lt-fix-item-actions">
              ${f.has_manifest || f.manifest_filename ? `<button class="lt-btn lt-btn-sm lt-btn-primary" data-fix-manifest="${esc(f.id || '')}" data-fix-appid="${appId}">📥 Манифест</button>` : ''}
              ${(f.has_fix || f.fix_filename) && gameInfo.installed ? `<button class="lt-btn lt-btn-sm" data-fix-apply="${esc(f.id || '')}" data-fix-appid="${appId}">🔧 Применить фикс</button>` : ''}
              ${(f.has_fix || f.fix_filename) && !gameInfo.installed ? '<span class="lt-muted lt-btn-sm">Игра не установлена</span>' : ''}
            </div>
          </div>`).join("")}
        </div>
      </div>`;

    el.querySelector("#lt-back-fix")?.addEventListener("click", () => { goBackPlace("fixes"); });
    el.querySelector("#lt-revert-fix")?.addEventListener("click", async e => {
      const btn = e.currentTarget;
      if (!await confirmAction("Откатить фикс? Оригинальные файлы будут восстановлены.")) return;
      btn.disabled = true;
      try {
        const n = await invoke("lt_revert_fix", { appId });
        toast(`Откачено ${n} файлов`, "ok");
        openFixDetail(appId);
      } catch (e) { toast(errMsg(e), "error"); btn.disabled = false; }
    });

    el.querySelectorAll("[data-fix-manifest]").forEach(b => b.addEventListener("click", () => withBusy(b, async () => {
      const fixId = b.dataset.fixManifest;
      toast("Скачиваю манифест…", "info");
      try {
        const url = ltDenuvoDownloadUrl(fixId, "manifest");
        const filePath = await cachedDownload(`fixman:${cacheKeyPart(fixId)}`, url, `${gameName(appId)} · манифест фикса`);
        await invoke("lt_install_file", { path: filePath, appId, autoUpdate: true });
        toast("Манифест установлен", "ok");
      } catch (e) { toast(errMsg(e), "error"); }
    })));

    el.querySelectorAll("[data-fix-apply]").forEach(b => b.addEventListener("click", () => withBusy(b, async () => {
      if (!await confirmAction("Применить фикс? Оригинальные файлы будут забэкаплены.")) return;
      const fixId = b.dataset.fixApply;
      toast("Скачиваю фикс…", "info");
      try {
        const url = ltDenuvoDownloadUrl(fixId, "fix");
        const zipPath = await cachedDownload(`fix:${cacheKeyPart(fixId)}`, url, `${gameName(appId)} · Denuvo-фикс`);
        const result = await invoke("lt_apply_fix", { appId, zipPath });
        toast(`Фикс применён: ${result.files_extracted} файлов${result.backup_created ? ' (бэкап создан)' : ''}`, "ok");
        openFixDetail(appId);
      } catch (e) { toast(errMsg(e), "error"); }
    })));
  } catch (e) { el.innerHTML = `<button class="lt-btn lt-btn-sm" id="lt-back-fix">← Назад</button><div class="lt-error" style="margin-top:12px">${esc(errMsg(e))}</div>`; el.querySelector("#lt-back-fix")?.addEventListener("click", () => { goBackPlace("fixes"); }); }
}


function humanDlError(e) {
  const t = String(e || "");
  if (/отмен/i.test(t)) return "Отменено";
  if (/404|not found|нет в|нет на сервере/i.test(t)) return t.replace(/:?s*HTTP 404 Not Found/i, "").trim() || "Нет в источнике";
  if (/401|403|unauthor|forbidden/i.test(t)) return "Нет доступа — проверьте вход или ключ";
  if (/timed? ?out|таймаут|network|сеть|dns/i.test(t)) return "Сеть недоступна — попробуйте DNS-over-HTTPS";
  return t;
}

async function renderLibrary(el) {
  el.innerHTML = '<h2 class="lt-page-title">Библиотека</h2><div class="lt-loading">Сканирую папки Steam…</div>';
  let games;
  try { games = await invoke("lt_scan_library"); } catch (e) {
    el.innerHTML = `<h2 class="lt-page-title">Библиотека</h2><div class="lt-empty lt-error">${esc(errMsg(e))}</div>`;
    return;
  }
  if (currentPage !== "library") return;
  let filter = "";
  let onlyLua = false;
  let manual = [];
  const manualTl = new Map();
  const loadManualTl = async () => {
    manualTl.clear();
    await Promise.all(manual.filter(m => m.exists).map(async m => {
      try { manualTl.set(m.path, await invoke("lt_renpy_tl_state", { path: m.path })); } catch { }
    }));
  };
  try { manual = await invoke("lt_renpy_manual_list"); await loadManualTl(); } catch { }
  const reloadManual = async () => {
    try { manual = await invoke("lt_renpy_manual_list"); await loadManualTl(); } catch { }
    if (currentPage === "library") draw();
  };
  const manualHtml = () => `<section class="lt-gd-sec" id="lt-lib-manual">
      <div class="lt-builds-bar">
        <h3 class="lt-strip-title">Игры вне Steam</h3>
        <button class="lt-btn lt-btn-sm" id="lt-manual-add" title="Выберите папку игры на Ren'Py, Unity или Unreal Engine">Добавить папку…</button>
      </div>
      <p class="lt-muted">Translate (EN → RU) для игр на Ren'Py, Unity и Unreal Engine из архивов, itch.io и других мест. Для Ren'Py также доступны подсказки к выборам.</p>
      ${manual.length ? `<div class="lt-dl-block">${manual.map((m, i) => {
        const tl = manualTl.get(m.path);
        const isRenpy = !m.engine || m.engine === "renpy";
        const isUnity = m.engine === "unity";
        const pct = tl?.total ? Math.min(100, Math.round((tl.translated / tl.total) * 100)) : 0;
        const tlLabel = tl?.running
          ? (tl.phase === "extracting" ? (isUnity ? "установка…" : "извлечение…") : `перевод ${tl.translated}/${tl.total} (${pct}%)`)
          : tl?.error
            ? tl.error
            : isUnity && tl?.enabled
              ? (tl.translated ? `Translate вкл · ${tl.translated} строк` : "Translate вкл")
              : tl?.total
                ? `перевод ${tl.translated}/${tl.total} (${pct}%)${tl.enabled ? "" : " · выкл"}`
                : "";
        const tlCls = tl?.running ? "lt-warn" : tl?.error ? "lt-err" : tl?.enabled ? "lt-ok" : "";
        const engText = isRenpy ? (m.version ? `Ren'Py ${m.version}` : "Ren'Py") : (m.engine_label || m.engine || "");
        const hintsText = isRenpy ? ` · ${m.enabled ? '<span class="lt-ok">подсказки вкл</span>' : "подсказки выкл"}` : "";
        const startText = isUnity
          ? (tl?.enabled ? "Обновить RU" : "Установить RU")
          : (tl?.total && tl.translated < tl.total ? "Продолжить RU" : tl?.total ? "Обновить RU" : "Перевести RU");
        return `<div class="lt-dl-card lt-manual-tl">
          <div class="lt-dl-main">
            <div class="lt-dl-title">${esc(m.name)}</div>
            <div class="lt-dl-sub lt-muted" title="${esc(m.path)}">${esc(m.path)}${engText ? ` · ${esc(engText)}` : ""}${!m.exists ? ' · <span class="lt-err">папка не найдена</span>' : hintsText}${tlLabel ? ` · <span class="${tlCls}">${esc(tlLabel)}</span>` : ""}</div>
          </div>
          ${m.exists ? (tl?.running
            ? `<button class="lt-btn lt-btn-sm lt-btn-ghost" data-manual="tl-cancel" data-i="${i}">Пауза</button>`
            : `<button class="lt-btn lt-btn-sm lt-btn-accent" data-manual="tl-start" data-i="${i}">${startText}</button>`) : ""}
          ${m.exists && (tl?.total || (isUnity && tl?.enabled)) && !tl.running ? `<button class="lt-btn lt-btn-sm lt-btn-ghost" data-manual="tl-toggle" data-i="${i}">${tl.enabled ? "RU выкл" : "RU вкл"}</button>` : ""}
          ${m.exists && (tl?.total || (isUnity && tl?.enabled)) && !tl.running ? `<button class="lt-btn lt-btn-sm lt-btn-ghost lt-btn-dangertext" data-manual="tl-clear" data-i="${i}" title="Удалить файлы перевода из игры">Сбросить RU</button>` : ""}
          ${m.exists && isRenpy ? `<button class="lt-btn lt-btn-sm lt-btn-ghost" data-manual="toggle" data-i="${i}">${m.enabled ? "Подсказки выкл" : "Подсказки вкл"}</button>` : ""}
          <button class="lt-btn lt-btn-sm lt-btn-ghost" data-manual="remove" data-i="${i}" title="Убрать из списка">${UI_ICONS.trash}</button>
          ${tl?.running ? `<div class="lt-tl-bar"><div class="lt-tl-fill" style="width:${pct}%"></div></div>` : ""}
        </div>`;
      }).join("")}</div>` : ""}
    </section>`;
  const bindManual = () => {
    el.querySelector("#lt-manual-add")?.addEventListener("click", e => withBusy(e.currentTarget, async () => {
      try {
        const added = await invoke("lt_renpy_manual_add");
        if (added) {
          const msg = added.engine === "renpy"
            ? `Добавлена игра «${added.name}» (Ren'Py) — подсказки включены`
            : `Добавлена игра «${added.name}» (${added.engine_label || added.engine}) — можно запускать Translate`;
          toast(msg, "ok");
          await reloadManual();
        }
      } catch (err) { toast(errMsg(err), "error"); }
    }));
    el.querySelectorAll("[data-manual]").forEach(b => b.addEventListener("click", e => withBusy(e.currentTarget, async () => {
      const m = manual[Number(b.dataset.i)];
      if (!m) return;
      try {
        const act = b.dataset.manual;
        if (act === "remove") {
          if (!await confirmAction(`Убрать «${m.name}» из списка? Файлы перевода и подсказок из игры удалятся.`)) return;
          await invoke("lt_renpy_manual_remove", { path: m.path });
          toast("Папка и моды удалены", "ok");
        } else if (act === "tl-clear") {
          if (!await confirmAction(`Удалить файлы перевода из «${m.name}»? Общая память переводов сохранится.`)) return;
          await invoke("lt_renpy_tl_clear", { path: m.path });
          toast("Файлы перевода удалены из игры", "ok");
        } else if (act === "tl-start") {
          const cur = manualTl.get(m.path);
          const reextract = Boolean(cur?.total && cur.translated >= cur.total);
          const st = await invoke("lt_renpy_tl_start", { path: m.path, reextract });
          manualTl.set(m.path, st);
          toast(`Перевод «${m.name}» запущен`, "info");
        } else if (act === "tl-cancel") {
          await invoke("lt_renpy_tl_cancel", { path: m.path });
          toast("Перевод поставлен на паузу", "info");
        } else if (act === "tl-toggle") {
          const cur = manualTl.get(m.path);
          await invoke("lt_renpy_tl_set", { path: m.path, enable: !cur?.enabled });
          toast(cur?.enabled ? "Перевод выключен" : "Перевод включён", "ok");
        } else {
          await invoke("lt_renpy_manual_set", { path: m.path, enable: !m.enabled });
          toast(m.enabled ? "Подсказки выключены" : "Подсказки включены — перезапустите игру", "ok");
        }
        await reloadManual();
      } catch (err) { toast(errMsg(err), "error"); }
    })));
  };
  let manualTlTimer = null;
  const onManualTl = (key, st) => {
    if (currentPage !== "library" || !el.isConnected) { renpyTlListeners.delete(onManualTl); return; }
    const hit = manual.find(m => {
      const p = m.path.toLowerCase();
      return key === p || key.startsWith(`${p}\\`) || key.startsWith(`${p}/`);
    });
    if (!hit) return;
    manualTl.set(hit.path, st);
    if (!manualTlTimer) {
      manualTlTimer = setTimeout(() => { manualTlTimer = null; if (currentPage === "library" && el.isConnected) draw(); }, 250);
    }
  };
  renpyTlListeners.add(onManualTl);
  const draw = () => {
    const q = filter.toLowerCase();
    const list = games.filter(g => (!onlyLua || g.has_lua) && (!q || String(g.app_id).includes(q) || String(g.name).toLowerCase().includes(q)));
    const total = games.reduce((s, g) => s + (g.size_on_disk || 0), 0);
    const renpyGames = games.filter(g => g.renpy);
    const renpyAllOn = renpyGames.length > 0 && renpyGames.every(g => g.renpy === 2);
    el.innerHTML = `<div class="lt-head">
        <div>
          <h2 class="lt-page-title lt-title-tight">Библиотека</h2>
          <p class="lt-page-sub">${list.length} из ${games.length} · ${fmtSize(total)}</p>
        </div>
        ${renpyGames.length ? `<div class="lt-head-actions"><button class="lt-btn lt-btn-ghost" id="lt-lib-renpy" title="Мод подсказок к выборам для всех установленных Ren'Py-игр (${renpyGames.length})">${renpyAllOn ? "Выключить подсказки во всех Ren'Py" : `Подсказки во всех Ren'Py (${renpyGames.length})`}</button></div>` : ""}
      </div>
      <div class="lt-toolbar lt-lib-bar">
        <label class="lt-search lt-grow">${UI_ICONS.search}<input type="text" id="lt-lib-search" placeholder="Поиск по названию или App ID…" value="${esc(filter)}"></label>
        <label class="lt-chip2 lt-lib-toggle ${onlyLua ? "is-active" : ""}"><input type="checkbox" id="lt-lib-lua" ${onlyLua ? "checked" : ""}><span>Только с Lua</span></label>
      </div>
      ${list.length ? `<div class="lt-builds-grid">${list.map(g => {
        const pills = [];
        if (g.has_lua) pills.push('<span class="lt-gc-tag is-ok">Lua</span>');
        if (g.needs_manifest) pills.push('<span class="lt-gc-tag is-bad">Нужен манифест</span>');
        if (g.renpy === 2) pills.push('<span class="lt-gc-tag is-accent" title="Мод подсказок к выборам включён">Подсказки</span>');
        else if (g.renpy === 1) pills.push('<span class="lt-gc-tag" title="Можно включить подсказки к выборам">Ren\'Py</span>');
        return `<div class="lt-build-tile" data-appid="${g.app_id}" title="${esc(g.install_dir)}">
          <span class="lt-gc-media"><img data-lt-img="${g.app_id}" src="${esc(steamHeader(g.app_id))}" alt="" loading="lazy"></span>
          <div class="lt-build-info">
            <span class="lt-build-name">${esc(g.name || gameName(g.app_id))}</span>
            <span class="lt-build-meta">${g.app_id} · ${fmtSize(g.size_on_disk || 0)}</span>
            ${pills.length ? `<span class="lt-gc-tags">${pills.join("")}</span>` : ""}
          </div>
        </div>`;
      }).join("")}</div>` : '<div class="lt-empty">Ничего не найдено</div>'}
      ${manualHtml()}`;
    bindManual();
    const search = el.querySelector("#lt-lib-search");
    search.addEventListener("input", e => { filter = e.target.value.trim(); draw(); el.querySelector("#lt-lib-search")?.focus(); });
    search.setSelectionRange(filter.length, filter.length);
    el.querySelector("#lt-lib-lua").addEventListener("change", e => { onlyLua = e.target.checked; draw(); });
    el.querySelector("#lt-lib-renpy")?.addEventListener("click", e => withBusy(e.currentTarget, async () => {
      try {
        const r = await invoke("lt_renpy_hints_all", { enable: !renpyAllOn });
        toast(renpyAllOn ? `Подсказки выключены в ${r.changed} играх` : `Подсказки включены в ${r.changed} из ${r.games} Ren'Py-игр`, "ok");
        games = await invoke("lt_scan_library");
        if (currentPage === "library") draw();
      } catch (err) { toast(errMsg(err), "error"); }
    }));
  };
  draw();
  // Games removed or installed in Steam meanwhile: rescan when the window
  // regains focus, while this page is open.
  if (libraryFocusHandler) window.removeEventListener("focus", libraryFocusHandler);
  libraryFocusHandler = async () => {
    if (currentPage !== "library" || !el.isConnected) {
      window.removeEventListener("focus", libraryFocusHandler);
      libraryFocusHandler = null;
      return;
    }
    try {
      const fresh = await invoke("lt_scan_library");
      try { manual = await invoke("lt_renpy_manual_list"); } catch { }
      const sig = l => l.map(g => `${g.app_id}:${g.renpy}:${g.has_lua}`).join(",");
      if (sig(fresh) === sig(games)) return;
      games = fresh;
      if (currentPage === "library") draw();
    } catch { }
  };
  window.addEventListener("focus", libraryFocusHandler);
}
let libraryFocusHandler = null;

async function renderProfiles(el) {
  let profiles;
  try { profiles = await invoke("lt_list_profiles"); } catch (e) {
    el.innerHTML = `<h2 class="lt-page-title">Профили</h2><div class="lt-empty lt-error">${esc(errMsg(e))}</div>`;
    return;
  }
  if (currentPage !== "profiles") return;
  el.innerHTML = `<h2 class="lt-page-title">Профили</h2>
    <p class="lt-muted">Профиль — снимок текущего набора lua-файлов. Можно держать несколько наборов и переключаться между ними. После смены набора перезапустите Steam.</p>
    <div class="lt-builds-bar">
      <input type="text" class="lt-input" id="lt-prof-name" placeholder="Имя нового профиля" maxlength="60">
      <button class="lt-btn lt-btn-primary" id="lt-prof-save">Сохранить текущий набор (${installedList.length} lua)</button>
    </div>
    ${profiles.length ? `<div class="lt-dl-block">${profiles.map(p => `<div class="lt-dl-card">
        <div class="lt-dl-main"><div class="lt-dl-title">${esc(p.name)}</div><div class="lt-dl-sub lt-muted">${p.file_count} lua · ${fmtDate(p.timestamp)}</div></div>
        <button class="lt-btn lt-btn-sm" data-prof="load" data-name="${esc(p.name)}" title="Заменить текущие lua этим набором">Включить</button>
        <button class="lt-btn lt-btn-sm lt-btn-ghost" data-prof="merge" data-name="${esc(p.name)}" title="Добавить недостающие lua, текущие не трогать">Добавить к текущим</button>
        <button class="lt-btn lt-btn-sm lt-btn-ghost" data-prof="delete" data-name="${esc(p.name)}" title="Удалить профиль">${UI_ICONS.trash}</button>
      </div>`).join("")}</div>` : '<div class="lt-empty">Профилей пока нет</div>'}`;
  const reloadInstalled = async () => { try { installedList = await invoke("lt_list_installed"); } catch { } };
  el.querySelector("#lt-prof-save").addEventListener("click", e => withBusy(e.currentTarget, async () => {
    const name = el.querySelector("#lt-prof-name").value.trim();
    if (!name) { toast("Введите имя профиля", "error"); return; }
    if (profiles.some(p => p.name === name) && !await confirmAction(`Профиль «${name}» уже есть. Перезаписать?`)) return;
    try { await invoke("lt_save_profile", { name }); toast("Профиль сохранён", "ok"); renderProfiles(el); } catch (err) { toast(errMsg(err), "error"); }
  }));
  el.querySelectorAll("[data-prof]").forEach(btn => btn.addEventListener("click", () => withBusy(btn, async () => {
    const name = btn.dataset.name;
    try {
      if (btn.dataset.prof === "load") {
        if (!await confirmAction(`Включить «${name}»? Текущие lua-файлы будут заменены набором профиля.`)) return;
        const n = await invoke("lt_load_profile", { name });
        await reloadInstalled();
        toast(`Включено: ${n} lua. Перезапустите Steam.`, "ok");
      } else if (btn.dataset.prof === "merge") {
        const n = await invoke("lt_merge_profile", { name });
        await reloadInstalled();
        toast(n ? `Добавлено ${n} lua. Перезапустите Steam.` : "Новых lua в профиле нет", "ok");
      } else {
        if (!await confirmAction(`Удалить профиль «${name}»? Сами игры не затрагиваются.`)) return;
        await invoke("lt_delete_profile", { name });
        toast("Профиль удалён", "ok");
      }
      renderProfiles(el);
    } catch (err) { toast(errMsg(err), "error"); }
  })));
}

async function renderDownloads(el) {
  const ST = { pending: "В очереди", downloading: "Скачиваю", installing: "Устанавливаю" };
  const hist = [];
  for (const i of dlQueue.history.slice(0, 20)) {
    const last = hist[hist.length - 1];
    if (last && last.label === i.label && last.status === i.status && (last.error || "") === (i.error || "")) last.times++;
    else hist.push({ ...i, times: 1 });
  }
  const cover = appId => appId ? `<img class="lt-dl-cover" data-lt-img="${appId}" src="${esc(steamHeader(appId))}" alt="" loading="lazy">` : '<span class="lt-dl-cover"></span>';
  el.innerHTML = `<div class="lt-head"><h2 class="lt-page-title">Загрузки</h2>
      ${hist.length ? '<button class="lt-btn lt-btn-ghost" id="lt-dl-clear">' + UI_ICONS.trash + ' Очистить историю</button>' : ""}</div>
    <section class="lt-dl-block"><h3 class="lt-strip-title">Активные</h3>
      ${dlQueue.items.length ? dlQueue.items.map(i => `<div class="lt-dl-card">
        ${cover(i.appId)}
        <div class="lt-dl-main"><div class="lt-dl-title">${esc(i.label)}</div>
          <div class="lt-usage-bar"><div class="lt-usage-fill" style="width:${i.progress}%"></div></div>
          <div class="lt-dl-sub">${esc(ST[i.status] || i.status)}${i.status === "downloading" && i.progress ? ` · ${i.progress}%` : ""}</div></div>
        ${i.status === "pending" ? `<div class="lt-dl-actions"><button class="lt-btn lt-btn-sm" data-dl-move="${i.id}:-1" title="Выше">▲</button><button class="lt-btn lt-btn-sm" data-dl-move="${i.id}:1" title="Ниже">▼</button><button class="lt-btn lt-btn-sm" data-dl-cancel="${i.id}">Отмена</button></div>` : ""}
      </div>`).join("") : '<div class="lt-empty lt-empty-sm">Нет активных загрузок</div>'}
    </section>
    <section class="lt-dl-block"><h3 class="lt-strip-title">История</h3>
      ${hist.length ? hist.map(i => `<div class="lt-dl-card ${i.status === "done" ? "is-ok" : "is-bad"}">
        ${cover(i.appId)}
        <div class="lt-dl-main"><div class="lt-dl-title">${esc(i.label)}${i.times > 1 ? ` <span class="lt-muted">×${i.times}</span>` : ""}</div>
          <div class="lt-dl-sub">${i.status === "done" ? `<span class="lt-ok">${UI_ICONS.check} Готово</span>` : `<span class="lt-error">${esc(humanDlError(i.error))}</span>`}
          ${i.startTime ? ` · ${esc(new Date(i.startTime).toLocaleString([], { dateStyle: "short", timeStyle: "short" }))}` : ""}</div></div>
        <div class="lt-dl-actions">
          ${i.status !== "done" && retryFns.has(i.id) ? `<button class="lt-btn lt-btn-sm" data-dl-retry="${i.id}">Повторить</button>` : ""}
          ${i.appId ? `<button class="lt-btn lt-btn-sm lt-btn-ghost" data-appid="${i.appId}">Открыть</button>` : ""}
        </div>
      </div>`).join("") : '<div class="lt-empty lt-empty-sm">Пусто</div>'}
    </section>
    <section class="lt-dl-block"><h3 class="lt-strip-title">Манифесты в depotcache</h3><div id="lt-manifests" class="lt-loading">Загружаю…</div></section>`;
  el.querySelector("#lt-dl-clear")?.addEventListener("click", () => { dlQueue.history = []; saveDlHistory(); renderDownloads(el); });

  try {
    const manifests = await invoke("lt_list_manifests");
    const m = el.querySelector("#lt-manifests");
    if (!m) return;
    m.classList.remove("lt-loading");
    if (!manifests.length) { m.innerHTML = '<div class="lt-empty lt-empty-sm">Нет манифестов</div>'; return; }
    m.innerHTML = `<table class="lt-table lt-mf-table"><thead><tr><th>Файл</th><th>Депо</th><th class="lt-num">Размер</th><th class="lt-num">Дата</th></tr></thead><tbody>
      ${manifests.slice(0, 50).map(m => `<tr><td><code>${esc(m.name)}</code></td><td>${m.depot_id}</td><td class="lt-num">${fmtSize(m.size)}</td><td class="lt-num">${fmtDate(m.modified)}</td></tr>`).join("")}</tbody></table>
      ${manifests.length > 50 ? `<div class="lt-muted">…и ещё ${manifests.length - 50}</div>` : ""}`;
  } catch (e) { const m = el.querySelector("#lt-manifests"); if (m) m.innerHTML = `<div class="lt-error">${esc(errMsg(e))}</div>`; }
}


async function renderSettings(el) {
  let cfg = {};
  try { cfg = await invoke("lt_config_get") || {}; } catch {}
  el.innerHTML = `<h2 class="lt-page-title">Настройки</h2>
    <div class="lt-section"><h3>Steam</h3>
    <div class="lt-settings-list">
      <div class="lt-info-row"><strong>Путь:</strong> ${steamInfo?.path ? `<code>${esc(steamInfo.path)}</code>` : '<span class="lt-error">Не найден</span>'}</div>
      <div class="lt-info-row"><strong>stplug-in:</strong> ${steamInfo?.stplugin_dir ? `<code>${esc(steamInfo.stplugin_dir)}</code>` : '—'}</div>
      <div class="lt-info-row"><strong>depotcache:</strong> ${steamInfo?.depotcache_dir ? `<code>${esc(steamInfo.depotcache_dir)}</code>` : '—'}</div>
      <div class="lt-info-row"><strong>Steam запущен:</strong> ${steamInfo?.running ? '<span class="lt-ok">Да</span>' : '<span class="lt-muted">Нет</span>'}</div>
      <label class="lt-info-row"><input type="checkbox" id="lt-cfg-block-updates"> Блокировать обновления Steam (steam.cfg)</label>
      <div class="lt-muted lt-note lt-note-indent">Создаёт steam.cfg с BootStrapperInhibitAll=enable. Снимите флажок, чтобы удалить файл.</div>
    </div></div>

    <div class="lt-section"><h3>Аккаунт lua.tools</h3>
    <div class="lt-settings-list">
      <div class="lt-info-row lt-auth-area" data-variant="row"></div>
      <div class="lt-info-row lt-muted">Без входа загрузки берутся из кэша студии; вход нужен, только если файла там нет.</div>
    </div></div>

    <div class="lt-section"><h3>Общие</h3>
    <div class="lt-settings-list">
      <label class="lt-info-row"><input type="checkbox" id="lt-cfg-hardfilter" ${cfg.filter_hardware !== false ? 'checked' : ''}> Скрывать железо и софт Steam (Deck, Controller, Frame…) в поиске и подборках</label>
    </div></div>

    <div class="lt-section"><h3>Источники</h3>
    <div class="lt-settings-list">
      <label class="lt-info-row"><input type="checkbox" id="lt-src-hubcap" ${cfg.src_hubcap ? 'checked' : ''}> Hubcap
        <span class="lt-src-state ${cfg.hubcap_key ? "is-ok" : "is-warn"}">${cfg.hubcap_key ? "ключ задан" : "нет API-ключа — задайте в «Утилиты → Hubcap»"}</span></label>
      <label class="lt-info-row"><input type="checkbox" id="lt-src-kernelua" ${cfg.src_kernelua ? 'checked' : ''}> KerneLua
        <span class="lt-src-state ${cfg.kernelua_token ? "is-ok" : "is-warn"}">${cfg.kernelua_token ? "Discord подключён" : "не подключён — «Утилиты → KerneLua»"}</span></label>
    </div></div>

    <div class="lt-section"><h3>Магазин Steam</h3>
    <div class="lt-settings-list">
      <label class="lt-info-row"><input type="checkbox" id="lt-cfg-store" ${cfg.store_button ? 'checked' : ''}> Кнопка «Добавить в LuaProject» на страницах игр в магазине Steam</label>
      <div class="lt-muted lt-note lt-note-indent" id="lt-store-state">Steam перезапустится с отладкой CEF (порт 8080, только localhost).</div>
    </div></div>

    <div class="lt-section"><h3>Сеть</h3>
    <div class="lt-settings-list">
      <label class="lt-info-row"><input type="checkbox" id="lt-cfg-doh" ${cfg.use_doh ? 'checked' : ''}> DNS-over-HTTPS (1.1.1.1) — если провайдер блокирует lua.tools или GitHub</label>
    </div></div>

    <div class="lt-section"><h3>API-сервер</h3>
    <div class="lt-settings-list">
      <div class="lt-row-gap"><input type="text" class="lt-input lt-grow" id="lt-cfg-apibase" value="${esc(cfg.api_base || '')}" placeholder="https://lua.tools (по умолчанию)" aria-label="Base URL">
        <button class="lt-btn lt-btn-sm" id="lt-cfg-apibase-save">Сохранить</button></div>
      <span class="lt-muted lt-note">Оставьте пустым для lua.tools</span>
    </div></div>

    <div class="lt-section"><h3>CEF интеграция</h3>
    <p class="lt-muted">Подключение к отладочному порту Steam-клиента (8080) для инъекции в магазин.</p>
    <div style="display:flex;gap:8px;margin-top:8px">
      <button class="lt-btn lt-btn-sm" id="lt-cef-check">Проверить CEF</button>
      <button class="lt-btn lt-btn-sm" id="lt-cef-dismiss">Сбросить загруженные</button>
    </div>
    <pre id="lt-cef-out" class="lt-muted" style="font-size:.75rem;max-height:150px;overflow:auto;margin-top:8px"></pre>
    </div>

    <div class="lt-section"><h3>Бэкап и перенос</h3>
      <p class="lt-muted lt-note">Все lua вместе с их манифестами в один zip — для переустановки Steam, Windows или переноса на другой ПК.</p>
      <div class="lt-row-gap">
        <button class="lt-btn lt-btn-sm lt-btn-primary" id="lt-backup-export">Сохранить бэкап…</button>
        <button class="lt-btn lt-btn-sm" id="lt-backup-import">Восстановить из бэкапа…</button>
        <button class="lt-btn lt-btn-sm lt-btn-ghost" id="lt-reset-onboard">Сбросить onboarding</button>
      </div>
    </div>

    <div class="lt-section"><h3>opensteamtool.toml</h3>
    <p class="lt-muted">Конфигурация OpenSteamTool / BetterSteamTools. Секции: [manifest], [stats], [inject], [lua], [donate], [remote], [log].</p>
    <textarea id="lt-ost-editor" class="lt-input" style="width:100%;min-height:200px;font-family:monospace;font-size:.8rem;resize:vertical" placeholder="Загружаю…"></textarea>
    <div class="lt-ost-status" id="lt-ost-status"></div>
    <div style="display:flex;gap:8px;margin-top:8px">
      <button class="lt-btn lt-btn-sm" id="lt-ost-reload">Перечитать</button>
      <button class="lt-btn lt-btn-sm lt-btn-primary" id="lt-ost-save">Сохранить</button>
      <button class="lt-btn lt-btn-sm" id="lt-ost-undo" hidden>Откатить к прошлой версии</button>
    </div>
    </div>`;
  updateAuthUI();
  const utils = document.createElement("div");
  utils.className = "lt-section lt-utils";
  el.appendChild(utils);
  renderUtilities(utils);
  const saveOn = (id, key, boolVal = true) => el.querySelector(id)?.addEventListener("change", async e => {
    const v = boolVal ? e.target.checked : e.target.value;
    try { await invoke("lt_config_set", { key, value: v }); ltConfig[key] = v; toast("Сохранено", "ok"); } catch (err) { toast(errMsg(err), "error"); }
  });
  saveOn("#lt-cfg-hardfilter", "filter_hardware");
  saveOn("#lt-src-hubcap", "src_hubcap");
  saveOn("#lt-src-kernelua", "src_kernelua");
  saveOn("#lt-cfg-doh", "use_doh");
  invoke("lt_steam_update_blocked").then(blocked => {
    const cb = el.querySelector("#lt-cfg-block-updates");
    if (cb) cb.checked = blocked;
  }).catch(() => {});
  el.querySelector("#lt-cfg-block-updates")?.addEventListener("change", async e => {
    try {
      await invoke("lt_steam_update_set_blocked", { blocked: e.target.checked });
      toast(e.target.checked ? "Обновления Steam заблокированы" : "Блокировка обновлений снята", "ok");
    } catch (err) { e.target.checked = !e.target.checked; toast(errMsg(err), "error"); }
  });
  el.querySelector("#lt-cfg-store")?.addEventListener("change", async e => {
    const on = e.target.checked;
    try {
      await invoke("lt_store_button_set", { enabled: on });
      ltConfig.store_button = on;
      toast(on ? "Кнопка в магазине включена" : "Кнопка в магазине выключена", "ok");
    } catch (err) { e.target.checked = !on; toast(errMsg(err), "error"); }
  });
  invoke("lt_store_button_state").then(st => {
    const n = el.querySelector("#lt-store-state");
    if (n && st.enabled) n.textContent = st.cef_debug ? "Работает: Steam доступен по CEF." : "Включено, но Steam запущен без отладки CEF — перезапустите Steam из LuaProject.";
  }).catch(() => {});
  el.querySelector("#lt-cfg-apibase-save")?.addEventListener("click", async () => {
    const v = el.querySelector("#lt-cfg-apibase").value.trim();
    try {
      await invoke("lt_config_set", { key: "api_base", value: v || "" });
      if (v) ltSetApiConfig({ api_base: v }); else ltSetApiConfig(null);
      toast("API-сервер обновлён", "ok");
    } catch (e) { toast(String(e), "error"); }
  });
  el.querySelector("#lt-backup-export")?.addEventListener("click", e => withBusy(e.currentTarget, async () => {
    try {
      const d = new Date(), pad = n => String(n).padStart(2, "0");
      const dest = await pickOutputFile(`luaproject-backup-${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}.zip`, [{ name: "Zip", extensions: ["zip"] }]);
      if (!dest) return;
      const r = await invoke("lt_backup_export", { dest });
      toast(`Бэкап сохранён: ${r.lua_count} lua, ${r.manifest_count} манифестов`, "ok");
      invoke("reveal_in_folder", { path: r.path }).catch(() => {});
    } catch (err) { toast(errMsg(err), "error"); }
  }));
  el.querySelector("#lt-backup-import")?.addEventListener("click", e => withBusy(e.currentTarget, async () => {
    try {
      const path = await pickInputFile([{ name: "Zip", extensions: ["zip"] }]);
      if (!path) return;
      if (!await confirmAction("Установить все lua и манифесты из бэкапа? Совпадающие lua будут заменены (старые версии останутся в истории).")) return;
      const r = await invoke("lt_install_file", { path, appId: 0, autoUpdate: false });
      outdatedCache.clear();
      toast(`Восстановлено${r.manifest_count ? `: ${r.manifest_count} манифестов` : ""}${r.failed?.length ? ` · ошибок: ${r.failed.length}` : ""}. Перезапустите Steam.`, r.failed?.length ? "warn" : "ok");
      installedList = await invoke("lt_list_installed");
    } catch (err) { toast(errMsg(err), "error"); }
  }));
  el.querySelector("#lt-reset-onboard")?.addEventListener("click", () => { try { localStorage.removeItem("lt_onboarded"); } catch {} toast("Onboarding сброшен", "ok"); });
  el.querySelector("#lt-cef-check")?.addEventListener("click", async () => {
    const out = el.querySelector("#lt-cef-out"); out.textContent = "Подключаюсь…";
    try {
      const targets = await invoke("lt_cef_targets");
      const arr = Array.isArray(targets) ? targets : [];
      out.textContent = arr.length ? arr.map(t => `${t.title || t.url || "?"}`).join("\n") : "Нет открытых вкладок";
    } catch (e) { out.textContent = String(e); }
  });
  invoke("lt_mfg_ping").then(ok => {
    const b = el.querySelector("#lt-cef-dismiss");
    if (b && !ok) { b.disabled = true; b.title = "Нужен запущенный MFG-плагин (127.0.0.1:6767)"; }
  }).catch(() => {});
  el.querySelector("#lt-cef-dismiss")?.addEventListener("click", async () => {
    try { const r = await invoke("lt_cef_dismiss_loaded_apps"); toast(r, "ok"); } catch (e) { toast(String(e), "error"); }
  });

  const ostEditor = el.querySelector("#lt-ost-editor");
  const ostStatus = el.querySelector("#lt-ost-status");
  const ostUndo = el.querySelector("#lt-ost-undo");
  const BACKUP_KEY = "lt_ost_backup";
  const backup = () => { try { return localStorage.getItem(BACKUP_KEY); } catch { return null; } };
  ostUndo.hidden = backup() == null;
  const check = () => {
    const errs = tomlProblems(ostEditor.value);
    ostStatus.className = `lt-ost-status ${errs.length ? "is-bad" : "is-ok"}`;
    ostStatus.textContent = errs.length ? errs.slice(0, 3).join(" · ") : (ostEditor.value.trim() ? "Синтаксис в порядке" : "");
    return errs;
  };
  const loadOstConfig = async () => {
    try { ostEditor.value = await invoke("lt_ost_config_read"); } catch (e) { ostEditor.value = ""; ostEditor.placeholder = String(e); }
    check();
  };
  loadOstConfig();
  ostEditor.addEventListener("input", check);
  el.querySelector("#lt-ost-reload")?.addEventListener("click", async () => { await loadOstConfig(); toast("Перечитано", "ok"); });
  el.querySelector("#lt-ost-save")?.addEventListener("click", e => withBusy(e.currentTarget, async () => {
    if (check().length) { toast("В конфиге ошибки — плагин не сможет его прочитать. Исправьте перед сохранением.", "error"); return; }
    try {
      const prev = await invoke("lt_ost_config_read").catch(() => null);
      await invoke("lt_ost_config_write", { content: ostEditor.value });
      if (prev != null && prev !== ostEditor.value) { try { localStorage.setItem(BACKUP_KEY, prev); } catch { } ostUndo.hidden = false; }
      toast("opensteamtool.toml сохранён", "ok");
    } catch (err) { toast(errMsg(err), "error"); }
  }));
  ostUndo.addEventListener("click", e => withBusy(e.currentTarget, async () => {
    const prev = backup();
    if (prev == null || !await confirmAction("Вернуть opensteamtool.toml к версии до последнего сохранения?")) return;
    try { await invoke("lt_ost_config_write", { content: prev }); ostEditor.value = prev; check(); toast("Конфиг откатан", "ok"); }
    catch (err) { toast(errMsg(err), "error"); }
  }));
}

function tomlProblems(src) {
  const errs = [];
  const seenSections = new Set();
  let keys = new Set(), section = "", multi = null, depth = 0;
  src.split(/\r?\n/).forEach((raw, i) => {
    const n = i + 1;
    if (multi) { if (raw.includes(multi)) multi = null; return; }
    if (depth > 0) { depth += (raw.match(/\[/g) || []).length - (raw.match(/\]/g) || []).length; return; }
    const line = raw.replace(/^\s+|\s+$/g, "");
    if (!line || line.startsWith("#")) return;
    const sec = line.match(/^\[\[?\s*([A-Za-z0-9_.\-"' ]+?)\s*\]\]?\s*(#.*)?$/);
    if (sec) {
      const arr = line.startsWith("[[");
      if (!arr && seenSections.has(sec[1])) errs.push(`строка ${n}: секция [${sec[1]}] повторяется`);
      seenSections.add(sec[1]); section = sec[1]; keys = new Set();
      return;
    }
    if (line.startsWith("[")) { errs.push(`строка ${n}: неверный заголовок секции`); return; }
    const kv = line.match(/^([A-Za-z0-9_\-."']+)\s*=\s*(.*)$/);
    if (!kv) { errs.push(`строка ${n}: ожидается «ключ = значение»`); return; }
    const full = `${section}.${kv[1]}`;
    if (keys.has(full)) errs.push(`строка ${n}: ключ ${kv[1]} повторяется`);
    keys.add(full);
    const v = kv[2].replace(/\s+#[^"']*$/, "");
    if (!v) { errs.push(`строка ${n}: пустое значение`); return; }
    for (const q of ['"""', "'''"]) if (v.startsWith(q) && v.indexOf(q, 3) < 0) { multi = q; return; }
    const stripped = v.replace(/"(?:[^"\\]|\\.)*"|'[^']*'/g, "");
    if (/["']/.test(stripped)) { errs.push(`строка ${n}: незакрытая кавычка`); return; }
    const bal = (stripped.match(/[[{]/g) || []).length - (stripped.match(/[\]}]/g) || []).length;
    if (bal > 0 && stripped.trim().startsWith("[")) depth = bal;
    else if (bal !== 0) errs.push(`строка ${n}: несбалансированные скобки`);
    else if (!/^(".*"|'.*'|\[.*\]|\{.*\}|true|false|[+-]?(\d[\d_]*(\.\d+)?([eE][+-]?\d+)?|0x[0-9a-fA-F]+|inf|nan)|\d{4}-\d\d-\d\d.*)$/.test(stripped.trim() ? v.trim() : v))
      errs.push(`строка ${n}: непонятное значение «${v.trim().slice(0, 24)}»`);
  });
  if (multi) errs.push("незакрытая многострочная строка");
  if (depth > 0) errs.push("незакрытый массив");
  return errs;
}


async function runDiagnostics(box, appId, lua) {
  if (!box) return;
  const ps = await invoke("lt_plugin_status").catch(() => pluginStatus);
  const steam = await invoke("lt_steam_info").catch(() => steamInfo);
  const manifests = await invoke("lt_list_manifests").catch(() => []);
  const have = new Set(manifests.map(m => m.name));
  const pins = Object.entries(lua.activePins || {});
  const missing = pins.filter(([depot, gid]) => !have.has(`${depot}_${gid}.manifest`)).map(([d]) => d);
  const baseOn = lua.entries.some(e => e.id === (lua.baseAppId || appId));
  const outdated = await outdatedDepots(appId);
  const rows = [
    [!!steam?.path, "Steam найден", steam?.path ? esc(steam.path) : "Steam не найден — установите его"],
    [!!ps?.installed, "Плагин установлен", ps?.installed ? `${esc(ps.mode)}${ps.version ? ` · v${esc(String(ps.version).replace(/^v/i, ""))}` : ""}` : "Без плагина Steam не видит lua", ps?.installed ? "" : '<button class="lt-btn lt-btn-sm" data-page="mode">Установить</button>'],
    [true, "Lua на месте", `${lua.depotCount} депо, ${lua.dlcCount} DLC`],
    [baseOn, "Основное приложение включено", baseOn ? "addappid для игры активен" : "Строка игры выключена — включите её в «Инструменты → Депо»", baseOn ? "" : '<button class="lt-btn lt-btn-sm" data-diag="tools">Открыть</button>'],
    [!missing.length, "Манифесты скачаны", !pins.length ? "Депо не закреплены — Steam возьмёт актуальные" : missing.length ? `Нет манифестов для депо ${missing.map(esc).join(", ")}` : `${pins.length} из ${pins.length}`, missing.length ? '<button class="lt-btn lt-btn-sm" data-diag="fetch">Догрузить</button>' : ""],
    [!outdated.length, "Закреплённые версии актуальны", outdated.length ? `${outdated.length} депо отстают от Steam — игра может не обновиться` : "Совпадают со Steam или не закреплены", outdated.length ? '<button class="lt-btn lt-btn-sm" data-diag="tools">Обновить</button>' : ""],
    [null, "Steam перезапущен после добавления", "Steam читает lua только при запуске. Нет игры в библиотеке — перезапустите его.", '<button class="lt-btn lt-btn-sm" data-diag="restart">Перезапустить Steam</button>'],
  ];
  box.innerHTML = rows.map(([ok, title, sub, act = ""]) => `<div class="lt-diag-row">
      <span class="lt-diag-ic ${ok === true ? "is-ok" : ok === false ? "is-bad" : "is-info"}">${ok === true ? UI_ICONS.ok : ok === false ? UI_ICONS.no : HOME_ICONS.warn}</span>
      <div class="lt-diag-main"><strong>${title}</strong><span class="lt-muted">${sub}</span></div>${act}
    </div>`).join("");
  if (box.dataset.bound) return;
  box.dataset.bound = "1";
  box.addEventListener("click", e => {
    const b = e.target.closest("[data-diag]");
    if (!b) return;
    const act = b.dataset.diag;
    if (act === "tools") { toolsState.appId = appId; toolsState.tab = "depots"; toolsState.preset = ""; switchPage("tools"); return; }
    withBusy(b, async () => {
      if (act === "fetch") { await ensureManifests(appId); runDiagnostics(box, appId, lua); }
      else if (act === "restart") await doRestartSteam();
    });
  });
}

async function openDetail(appId) {
  rememberPlace();
  currentPage = "detail";
  scrollMainTop();
  const el = $("#lt-page-content");
  el.innerHTML = '<div class="lt-loading">Загружаю…</div>';

  try {
    const [details, sources, gameInfo] = await Promise.all([
      ltGameDetails(String(appId)),
      ltCheckSources(String(appId)),
      invoke("lt_game_install_path", { appId }),
    ]);

    let luaText = null, luaInfo = null;
    try { luaText = await invoke("lt_read_lua", { appId }); luaInfo = parseLua(luaText, appId); } catch {}

    const name = details?.name || `App ${appId}`;
    const img = details?.header_image || steamHeader(appId);
    const sourceList = Object.entries(sources).filter(([, v]) => v === "available").map(([k]) => k);

    let variants = [];
    try { variants = await invoke("lt_list_variants", { appId }); } catch {}
    const currentHash = luaText ? shortHash(luaText) : null;

    let vaultHistory = [];
    try { vaultHistory = await invoke("lt_vault_history", { appId }); } catch {}

    const inst = installedList.find(i => i.app_id === appId);
    const genres = (details?.genres || []).map(g => g.description).filter(Boolean).slice(0, 5);
    const devs = (details?.developers || []).join(", ");
    const released = details?.release_date?.date || "";
    const desc = (details?.short_description || "").replace(/<[^>]+>/g, "");
    const SRC_INFO = {
      server: ["Кэш студии", "Копия, которую уже скачивал кто-то из команды"],
      hubcap: ["Hubcap", "Альтернативный источник манифестов"],
      kernelua: ["KerneLua", "kernelos.org через Discord"],
    };
    const srcCard = (attr, title, sub, badgeId, known) => `<div class="lt-src-card">
        <div class="lt-src-main"><strong>${esc(title)}</strong><span class="lt-muted">${esc(sub)}</span></div>
        <span class="lt-src-badge" id="${badgeId}">${known ? '<span class="lt-ok">есть</span>' : '<span class="lt-muted">проверяю…</span>'}</span>
        <button class="lt-btn lt-btn-sm" ${attr} data-appid="${appId}" data-game-name="${esc(name)}">${UI_ICONS.download} Скачать</button>
      </div>`;
    el.innerHTML = `
      <button class="lt-btn lt-btn-sm lt-btn-ghost" id="lt-back-btn">${UI_ICONS.chevL} Назад</button>
      <div class="lt-detail lt-gd">
        <div class="lt-gd-hero">
          <div class="lt-gd-bg" style="background-image:url('${esc(img)}')"></div>
          <img src="${esc(img)}" data-lt-img="${appId}" class="lt-gd-img" alt="">
          <div class="lt-gd-info">
            <h2 class="lt-gd-title">${esc(name)}</h2>
            <div class="lt-gd-meta">App ID ${appId}${released ? ` · ${esc(released)}` : ""}${devs ? ` · ${esc(devs)}` : ""}</div>
            ${genres.length ? `<div class="lt-drawer-tags">${genres.map(g => `<span class="lt-chip2">${esc(g)}</span>`).join("")}</div>` : ""}
            ${desc ? `<p class="lt-gd-desc">${esc(desc)}</p>` : ""}
            <div class="lt-gd-pills">
              ${luaInfo ? `<span class="lt-pill is-ok">${UI_ICONS.check} Lua: ${luaInfo.depotCount} депо, ${luaInfo.dlcCount} DLC · ${luaInfo.hasActivePins ? "закреплено" : "авто-обновление"}</span>` : '<span class="lt-pill">Lua не установлен</span>'}
              ${gameInfo.installed ? `<span class="lt-pill is-ok" title="${esc(gameInfo.path)}">На диске${gameInfo.size_on_disk ? ` · ${fmtSize(gameInfo.size_on_disk)}` : ""}</span>` : '<span class="lt-pill">Не скачана в Steam</span>'}
              ${inst ? `<span class="lt-pill">Добавлено ${fmtDate(inst.modified)}</span>` : ""}
              <button class="lt-pill is-warn lt-pill-link" id="lt-gd-fix" hidden></button>
            </div>
            <div class="lt-gd-actions">
              <button class="lt-btn lt-hs-btn lt-gd-primary" id="lt-gd-add">${UI_ICONS.download} ${luaInfo ? "Обновить lua" : "Добавить в LuaProject"}</button>
              ${gameInfo.installed ? `<button class="lt-btn" id="lt-launch-btn">▶ Запустить</button>
                <input type="text" class="lt-input lt-gd-args" id="lt-launch-args" placeholder="Параметры запуска">` : ""}
              <button class="lt-btn lt-btn-ghost" id="lt-d-copy">App ID</button>
              <a class="lt-btn lt-btn-ghost" target="_blank" href="https://steamdb.info/app/${appId}/">SteamDB</a>
              ${luaInfo ? '<button class="lt-btn lt-btn-ghost" id="lt-d-reveal">Показать lua</button>' : ""}
              ${gameInfo.installed ? '<button class="lt-btn lt-btn-ghost" id="lt-d-drm" title="Steamless: снять SteamStub с exe игры">Снять DRM</button>' : ""}
            </div>
          </div>
        </div>

        <section class="lt-gd-sec" id="lt-tl-sec" hidden><h3 class="lt-strip-title">Translate</h3><div id="lt-tl-slot"></div></section>

        <section class="lt-gd-sec" id="lt-renpy-sec" hidden><h3 class="lt-strip-title">Подсказки в игре</h3><div id="lt-renpy-card"></div></section>

        <section class="lt-gd-sec"><h3 class="lt-strip-title">Источники</h3>
          <div class="lt-src-grid">
            ${sourceList.map(s => srcCard(`data-dl-source="${esc(s)}"`, s, "lua.tools", `lt-src-lt-${esc(s)}`, true)).join("")}
            ${!ltIsLoggedIn() ? '<div class="lt-src-card is-off"><div class="lt-src-main"><strong>lua.tools</strong><span class="lt-muted">Основной источник — нужен вход</span></div><button class="lt-btn lt-btn-sm" id="lt-login-btn">Войти</button></div>' : ""}
            ${srcCard('data-dl-alt="server"', ...SRC_INFO.server, "lt-server-badge")}
            ${ltConfig.src_hubcap && ltConfig.hubcap_key ? srcCard('data-dl-alt="hubcap"', ...SRC_INFO.hubcap, "lt-hubcap-badge") : ""}
            ${ltConfig.src_kernelua && ltConfig.kernelua_token ? srcCard('data-dl-alt="kernelua"', ...SRC_INFO.kernelua, "lt-kernelua-badge") : ""}
          </div>
        </section>

        ${luaInfo ? '<section class="lt-gd-sec"><h3 class="lt-strip-title">Диагностика — почему игры может не быть в Steam</h3><div class="lt-diag" id="lt-diag"><div class="lt-loading">Проверяю…</div></div></section>' : ""}

        ${variants.length ? `<div class="lt-section"><h4>Варианты (${variants.length})</h4>
          <div class="lt-var-list">${variants.map(v => `<div class="lt-var-row ${v.hash === currentHash ? 'lt-var-active' : ''}">
            <span><strong>${esc(v.name)}</strong> · ${v.depot_count}d ${v.dlc_count}dlc${v.is_pinned ? ' 📌' : ''} · <span class="lt-muted">${esc(v.hash)}</span></span>
            <button class="lt-btn lt-btn-sm lt-var-load-d" data-vn="${esc(v.name)}">Загрузить</button>
          </div>`).join("")}</div></div>` : ''}

        ${luaInfo ? `<div class="lt-section"><div style="display:flex;gap:8px;align-items:center;margin-bottom:8px">
          <h4 style="margin:0">Сохранить как вариант</h4>
          <input type="text" class="lt-input" id="lt-save-var-name" placeholder="Имя" style="max-width:200px">
          <button class="lt-btn lt-btn-sm" id="lt-save-var-btn">💾 Сохранить</button>
        </div></div>` : ''}

        ${vaultHistory.length ? `<div class="lt-section"><h4>История версий (${vaultHistory.length})</h4>
          <div class="lt-vault-list">${vaultHistory.slice(0, 10).map(v => `<div class="lt-vault-row">
            <div class="lt-vault-meta">
              <code>${v.hash.slice(0, 12)}…</code>
              <span class="lt-muted">${fmtDate(v.timestamp)} · ${v.source} · ${v.depot_count}d ${v.dlc_count}dlc${v.is_pinned ? ' 📌' : ''}</span>
            </div>
            <button class="lt-btn lt-btn-sm lt-vault-restore-btn" data-vault-hash="${esc(v.hash)}">Восстановить</button>
          </div>`).join("")}
          ${vaultHistory.length > 10 ? `<span class="lt-muted">…и ещё ${vaultHistory.length - 10}</span>` : ''}</div></div>` : ''}

        ${luaInfo ? renderLuaEntries(luaInfo, appId) : ""}
      </div>`;

    el.querySelector("#lt-save-var-btn")?.addEventListener("click", e => withBusy(e.currentTarget, async () => {
      const n = el.querySelector("#lt-save-var-name").value.trim();
      if (!n) { toast("Введите имя", "warn"); return; }
      try { await invoke("lt_save_variant", { appId, name: n }); toast(`Вариант «${n}» сохранён`, "ok"); openDetail(appId); }
      catch (err) { toast(errMsg(err), "error"); }
    }));
    el.querySelectorAll(".lt-var-load-d").forEach(b => b.addEventListener("click", () => withBusy(b, async () => {
      try { await invoke("lt_load_variant", { appId, name: b.dataset.vn }); toast(`Загружен: ${b.dataset.vn}`, "ok"); openDetail(appId); }
      catch (err) { toast(errMsg(err), "error"); }
    })));
    el.querySelectorAll(".lt-vault-restore-btn").forEach(b => b.addEventListener("click", () => withBusy(b, async () => {
      const hash = b.dataset.vaultHash;
      if (!await confirmAction("Восстановить эту версию? Текущий файл будет сохранён в историю.")) return;
      try { await invoke("lt_vault_restore", { appId, hash }); toast("Версия восстановлена", "ok"); openDetail(appId); }
      catch (err) { toast(errMsg(err), "error"); }
    })));
    const srcState = {};
    for (const src of sourceList) srcState[`lt:${src}`] = Promise.resolve(true);
    const badge = (id, key, check) => {
      if (!el.querySelector(id)) return;
      srcState[key] = check().then(ok => !!ok, () => null);
      srcState[key].then(ok => {
        const b = el.querySelector(id);
        if (!b) return;
        b.innerHTML = ok === true ? '<span class="lt-ok">есть</span>' : ok === false ? '<span class="lt-error">нет</span>' : '<span class="lt-muted">не проверить</span>';
        b.closest(".lt-src-card")?.classList.toggle("is-off", ok === false);
      });
    };
    badge("#lt-server-badge", "server", () => apiGet("/lua-cache/has", { appid: appId }).then(r => !!r?.available));
    badge("#lt-hubcap-badge", "hubcap", () => invoke("lt_hubcap_status", { appId, apiKey: ltConfig.hubcap_key })
      .then(st => !!st && (st.status === "available" || st.manifest_file_exists === true)));
    badge("#lt-kernelua-badge", "kernelua", () => invoke("lt_kernelua_status", { appId, token: ltConfig.kernelua_token }));
    el.querySelector("#lt-gd-add")?.addEventListener("click", e => withBusy(e.currentTarget, async () => {
      for (const [key, p] of Object.entries(srcState)) {
        if (await p !== true) continue;
        if (key.startsWith("lt:")) return doDownload(appId, key.slice(3), name);
        return doAltDownload(appId, key, name);
      }
      toast(ltIsLoggedIn() ? "Ни в одном источнике этой игры нет" : "Ни в одном источнике нет — войдите в lua.tools, там выбор больше", "warn");
    }));
    (async () => {
      if (!fixesCache) {
        const data = await ltDenuvoListings().catch(() => null);
        if (Array.isArray(data)) fixesCache = [...data].sort((x, y) => (y.fixCount || 0) - (x.fixCount || 0));
      }
      const g = fixesCache?.find(x => Number(x.appid || x.appId) === appId);
      const pill = el.querySelector("#lt-gd-fix");
      if (!g || !pill) return;
      pill.hidden = false;
      pill.innerHTML = `${UI_ICONS.wrench} Есть фиксы: ${g.fixCount ?? "?"} — открыть`;
      pill.addEventListener("click", () => { currentPage = "fixes"; openFixDetail(appId); });
    })();
    if (luaInfo) runDiagnostics(el.querySelector("#lt-diag"), appId, luaInfo);
    if (gameInfo.installed) {
      renderRenpyTlCard(el.querySelector("#lt-tl-slot"), appId, el.querySelector("#lt-tl-sec"));
      renderRenpyHints(el.querySelector("#lt-renpy-sec"), appId);
    }
    el.querySelector("#lt-d-copy")?.addEventListener("click", () => {
      navigator.clipboard.writeText(String(appId)).then(() => toast("AppID скопирован", "ok"), () => toast("Буфер обмена недоступен", "error"));
    });
    el.querySelector("#lt-d-reveal")?.addEventListener("click", async () => {
      try {
        const info = await invoke("lt_steam_info");
        await invoke("reveal_in_folder", { path: `${info.path}\\config\\stplug-in\\${appId}.lua` });
      } catch (err) { toast(errMsg(err), "error"); }
    });
    el.querySelector("#lt-d-drm")?.addEventListener("click", e => withBusy(e.currentTarget, async () => {
      try {
        const exes = await invoke("lt_find_game_exes", { appId });
        if (!exes.length) { toast("Exe игры не найден", "warn"); return; }
        if (!await confirmAction(`Снять SteamStub DRM с ${exes[0]}? Оригинал сохранится как .exe.bak.`)) return;
        if (!(await invoke("lt_steamless_info")).installed) { toast("Скачиваю Steamless…", "info"); await invoke("lt_steamless_install"); }
        await invoke("lt_steamless_run", { exePath: exes[0] });
        toast("DRM снят", "ok");
      } catch (err) { toast(errMsg(err), "error"); }
    }));
    el.querySelector("#lt-launch-btn")?.addEventListener("click", async () => {
      const args = el.querySelector("#lt-launch-args")?.value?.trim() || "";
      try { await invoke("lt_launch_game", { appId, args }); toast("Запуск через Steam…", "ok"); }
      catch (e) { toast(`Ошибка: ${e}`, "error"); }
    });
  } catch (e) { el.innerHTML = `<button class="lt-btn lt-btn-sm" id="lt-back-btn">← Назад</button><div class="lt-error" style="margin-top:12px">${esc(errMsg(e))}</div>`; }
}

const EXTRA_LABELS = { token: "AccessToken", appTicket: "AppTicket", eTicket: "ETicket", stat: "SteamID (stats)", cdKey: "CD-Key" };

function renderLuaEntries(lua, appId) {
  const all = [...lua.entries.map(e => ({ ...e, disabled: false })), ...lua.disabledEntries.map(e => ({ ...e, disabled: true }))];
  if (!all.length && !lua.extras?.length) return "";

  let html = `<div class="lt-entries"><h4>Содержимое lua (${all.length})</h4>
    <table class="lt-table"><thead><tr><th>ID</th><th>Тип</th><th>Комментарий</th><th>Манифест</th><th></th></tr></thead><tbody>
    ${all.map(e => {
      const hasMf = e.manifestId || e.commentedManifestId;
      return `<tr class="${e.disabled ? 'lt-row-disabled' : ''}">
        <td>${e.id}</td>
        <td>${e.id === (lua.baseAppId || appId) ? "Base" : e.hasKey ? "Депо" : "DLC"}</td>
        <td>${esc(e.comment || "")}</td>
        <td>${e.manifestId ? `<code>${e.manifestId}</code>` : (e.commentedManifestId ? `<code class="lt-muted">${e.commentedManifestId}</code>` : "—")}</td>
        <td class="lt-td-actions">
          ${!e.disabled ? `<button class="lt-btn lt-btn-sm lt-btn-danger" data-enable-depot="${e.id}" data-enable-appid="${appId}" data-enable-action="disable" title="Отключить">⊘</button>` : `<button class="lt-btn lt-btn-sm" data-enable-depot="${e.id}" data-enable-appid="${appId}" data-enable-action="enable" title="Включить">✓</button>`}
          ${hasMf && !e.disabled ? (e.manifestId ? `<button class="lt-btn lt-btn-sm" data-lock-depot="${e.id}" data-lock-appid="${appId}" data-lock-action="unlock" title="Открепить">🔓</button>` : `<button class="lt-btn lt-btn-sm" data-lock-depot="${e.id}" data-lock-appid="${appId}" data-lock-action="lock" title="Закрепить">🔒</button>`) : ''}
        </td></tr>`;
    }).join("")}</tbody></table>`;

  if (lua.extras?.length) {
    html += `<h4 style="margin-top:16px">Расширенные записи OST (${lua.extras.length})</h4>
      <table class="lt-table"><thead><tr><th>AppID</th><th>Тип</th><th>Значение</th><th></th></tr></thead><tbody>
      ${lua.extras.map(ex => `<tr class="${ex.disabled ? 'lt-row-disabled' : ''}">
        <td>${ex.appId}</td>
        <td>${esc(EXTRA_LABELS[ex.kind] || ex.kind)}</td>
        <td><code class="lt-extra-val">${esc(ex.value.length > 40 ? ex.value.slice(0, 40) + "…" : ex.value)}</code></td>
        <td>${ex.disabled ? '<span class="lt-muted">выкл</span>' : ''}</td>
      </tr>`).join("")}</tbody></table>`;
  }

  return html + "</div>";
}


function shortHash(text) {
  let h = 0;
  for (let i = 0; i < text.length; i++) h = ((h << 5) - h + text.charCodeAt(i)) | 0;
  return (h >>> 0).toString(16).padStart(8, "0");
}

async function confirmAction(msg) {
  return new Promise(resolve => {
    const overlay = document.createElement("div");
    overlay.className = "lt-confirm-overlay";
    overlay.innerHTML = `<div class="lt-confirm-box"><p>${esc(msg)}</p><div class="lt-confirm-actions"><button class="lt-btn lt-btn-primary lt-confirm-yes">Да</button><button class="lt-btn lt-confirm-no">Отмена</button></div></div>`;
    overlay.setAttribute("role", "dialog");
    overlay.setAttribute("aria-modal", "true");
    document.body.appendChild(overlay);
    const prevFocus = document.activeElement;
    const done = v => {
      document.removeEventListener("keydown", onKey, true);
      overlay.remove();
      try { prevFocus?.focus?.(); } catch { }
      resolve(v);
    };
    const onKey = e => {
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); done(false); }
      else if (e.key === "Enter") { e.preventDefault(); e.stopPropagation(); done(true); }
    };
    document.addEventListener("keydown", onKey, true);
    overlay.addEventListener("click", e => { if (e.target === overlay) done(false); });
    overlay.querySelector(".lt-confirm-yes").addEventListener("click", () => done(true));
    overlay.querySelector(".lt-confirm-no").addEventListener("click", () => done(false));
    overlay.querySelector(".lt-confirm-no").focus();
  });
}

const cacheKeyPart = v => String(v || "x").replace(/[^A-Za-z0-9_.-]/g, "_").slice(0, 40);
async function cachedDownload(key, url, label) {
  const destDir = await getTmpDir();
  try {
    const hit = await invoke("lt_cache_get", { key, headers: clientHeaders(), destDir });
    if (hit) { toast("Взято из кэша студии", "info"); return hit; }
  } catch { }
  if (!ltIsLoggedIn()) throw new Error("Нет в кэше студии — войдите в lua.tools");
  await ltEnsureFresh().catch(() => {});
  const filePath = await invoke("lt_download", { url, token: ltSession()?.access_token, destDir });
  invoke("lt_cache_put", { key, label: label || "", path: filePath, headers: clientHeaders() }).catch(() => {});
  return filePath;
}

async function doDownload(appId, source, gameName) {
  const key = `${appId}:${source}`;
  if (inflight.has(key)) { toast("Уже скачивается", "info"); return; }
  inflight.add(key);
  if (!await confirmOverwrite(appId)) { inflight.delete(key); return; }
  const url = ltManifestDownloadUrl(appId, source, gameName);
  const item = queueAdd(`${gameName || appId} (${source})`, appId);
  item._url = url;
  retryFns.set(item.id, () => doDownload(appId, source, gameName));
  if (currentPage === "downloads") renderPage("downloads");
  try { await queueTurn(item); } catch { inflight.delete(key); return; }
  queueStatus(item, "downloading", 0);
  toast("Скачиваю…", "info");
  try {
    const filePath = await cachedDownload(`man:${appId}:${cacheKeyPart(source)}`, url, `${gameName || appId} · ${source}`);
    queueStatus(item, "installing", 100);
    toast("Устанавливаю…", "info");
    const result = await invoke("lt_install_file", { path: filePath, appId, autoUpdate: true });
    const parts = [];
    if (result.lua_installed) parts.push("lua");
    if (result.manifest_count) parts.push(`${result.manifest_count} манифестов`);
    if (result.failed.length) parts.push(`ошибки: ${result.failed.join(", ")}`);
    queueDone(item, !result.failed.length, result.failed.length ? result.failed.join(", ") : null);
    toast(parts.join(", ") || "Готово", result.failed.length ? "warn" : "ok");
    installedList = await invoke("lt_list_installed");
    await ensureManifests(appId);
    openDetail(appId);
  } catch (e) {
    queueDone(item, false, errMsg(e));
    toast(`Ошибка: ${errMsg(e)}`, "error");
  } finally { inflight.delete(key); }
}

async function ensureManifests(appId) {
  try {
    await ltEnsureFresh().catch(() => {});
    const r = await invoke("lt_fetch_missing_manifests", { appId, token: ltSession()?.access_token || "" });
    if (r.fetched) toast(`Догружено манифестов: ${r.fetched}`, "ok");
    if (r.failed.length) toast(`Манифесты не найдены: ${r.failed.join(", ")}`, "warn");
  } catch { }
}

async function handleStoreAdd(appId) {
  if (!appId) return;
  const status = text => invoke("lt_store_status", { appId, text }).catch(() => {});
  status("Ищу источник…");
  try {
    const name = (await ltGameDetails(String(appId)).catch(() => null))?.name || gameName(appId);
    let src = null;
    if (ltIsLoggedIn()) {
      const sources = await ltCheckSources(String(appId)).catch(() => ({}));
      src = Object.entries(sources).find(([, v]) => v === "available")?.[0] || null;
    }
    if (src) await doDownload(appId, src, name);
    else if (ltConfig.src_hubcap && ltConfig.hubcap_key) await doAltDownload(appId, "hubcap", name);
    else if (ltConfig.src_kernelua && ltConfig.kernelua_token) await doAltDownload(appId, "kernelua", name);
    else { status(ltIsLoggedIn() ? "Нет источников" : "Войдите в LuaProject"); return; }
    status(installedList.some(i => i.app_id === appId) ? "Добавлено ✓ — перезапустите Steam" : "Не удалось — см. LuaProject");
  } catch (e) { status("Ошибка: " + errMsg(e)); }
}

async function doAltDownload(appId, alt, gameName) {
  const key = `${appId}:${alt}`;
  if (inflight.has(key)) { toast("Уже скачивается", "info"); return; }
  inflight.add(key);
  if (!await confirmOverwrite(appId)) { inflight.delete(key); return; }
  const item = queueAdd(`${gameName || appId} (${alt})`, appId);
  retryFns.set(item.id, () => doAltDownload(appId, alt, gameName));
  if (currentPage === "downloads") renderPage("downloads");
  try { await queueTurn(item); } catch { inflight.delete(key); return; }
  queueStatus(item, "downloading", 0);
  try {
    let zipPath = null;
    try { zipPath = await invoke("lt_cache_get", { key: `man:${appId}:*`, headers: clientHeaders(), destDir: await getTmpDir() }); }
    catch { }
    if (zipPath) toast("Взято из кэша студии", "info");
    else if (alt === "server") throw new Error("На сервере этой игры нет");
    else {
      if (alt === "hubcap") zipPath = await invoke("lt_hubcap_fetch", { appId, apiKey: ltConfig.hubcap_key });
      else if (alt === "kernelua") zipPath = await invoke("lt_kernelua_fetch", { appId, token: ltConfig.kernelua_token });
      else throw new Error("Неизвестный источник");
      invoke("lt_cache_put", { key: `man:${appId}:${alt}`, label: `${gameName || appId} · ${alt === "hubcap" ? "Hubcap" : "KerneLua"}`, path: zipPath, headers: clientHeaders() }).catch(() => {});
    }
    queueStatus(item, "installing", 100);
    const result = await invoke("lt_install_file", { path: zipPath, appId, autoUpdate: true });
    queueDone(item, true);
    toast(`Установлено${result.manifest_count ? `: ${result.manifest_count} манифестов` : ""}`, "ok");
    installedList = await invoke("lt_list_installed");
    await ensureManifests(appId);
    openDetail(appId);
  } catch (e) { queueDone(item, false, errMsg(e)); toast(errMsg(e), "error"); }
  finally { inflight.delete(key); }
}


const DRAWER_ICONS = {
  copy: '<svg class="lt-icon" viewBox="0 0 24 24"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/></svg>',
  depots: '<svg class="lt-icon" viewBox="0 0 24 24"><circle cx="6" cy="5" r="2"/><circle cx="6" cy="19" r="2"/><circle cx="18" cy="8" r="2"/><path d="M6 7v10M18 10c0 4-6 3-12 7"/></svg>',
  download: '<svg class="lt-icon" viewBox="0 0 24 24"><path d="M12 4v11m0 0-4-4m4 4 4-4M5 20h14"/></svg>',
  play: '<svg class="lt-icon" viewBox="0 0 24 24"><path d="M7 4v16l13-8z"/></svg>',
  drm: '<svg class="lt-icon" viewBox="0 0 24 24"><path d="M7 3v6a5 5 0 0 0 10 0V3M7 21v-4M17 21v-4"/></svg>',
  globe: '<svg class="lt-icon" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/></svg>',
  ext: '<svg class="lt-icon" viewBox="0 0 24 24"><path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/></svg>',
  folder: '<svg class="lt-icon" viewBox="0 0 24 24"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>',
  trash: '<svg class="lt-icon" viewBox="0 0 24 24"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/></svg>',
  close: '<svg class="lt-icon" viewBox="0 0 24 24"><path d="M6 6l12 12M18 6 6 18"/></svg>',
};

function closeGameDrawer() {
  document.querySelector(".lt-drawer-wrap")?.remove();
  document.removeEventListener("keydown", drawerKeys);
}
function drawerStep(appId, dir) {
  const i = drawerOrder.indexOf(appId);
  const next = i < 0 ? undefined : drawerOrder[i + dir];
  if (next != null) openGameDrawer(next, true);
}
function drawerKeys(e) {
  if (e.key === "Escape") { closeGameDrawer(); return; }
  if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
  if (e.target.closest?.("input, textarea, select, [contenteditable]") || document.querySelector(".lt-confirm-overlay")) return;
  const id = Number(document.querySelector(".lt-drawer")?.dataset.drawerApp);
  if (!id) return;
  e.preventDefault();
  drawerStep(id, e.key === "ArrowLeft" ? -1 : 1);
}

async function openGameDrawer(appId, stepping = false) {
  closeGameDrawer();
  const inst = installedList.find(i => i.app_id === appId);
  const pos = drawerOrder.indexOf(appId);
  const wrap = document.createElement("div");
  wrap.className = `lt-drawer-wrap${stepping ? " is-step" : ""}`;
  wrap.innerHTML = `<div class="lt-drawer-scrim"></div>
    <aside class="lt-drawer" role="dialog" aria-label="${esc(gameName(appId))}" data-drawer-app="${appId}">
      ${pos >= 0 && drawerOrder.length > 1 ? `<div class="lt-drawer-nav">
        <button class="lt-btn lt-btn-ghost" data-dr-step="-1" title="Предыдущая игра (←)" ${pos === 0 ? "disabled" : ""}>${UI_ICONS.chevL}</button>
        <span>${pos + 1} из ${drawerOrder.length}</span>
        <button class="lt-btn lt-btn-ghost" data-dr-step="1" title="Следующая игра (→)" ${pos === drawerOrder.length - 1 ? "disabled" : ""}>${UI_ICONS.chevR}</button>
      </div>` : ""}
      <button class="lt-btn lt-btn-ghost lt-drawer-close" title="Закрыть (Esc)">${DRAWER_ICONS.close}</button>
      <div class="lt-drawer-body"><div class="lt-loading">Загружаю…</div></div>
    </aside>`;
  ($("#luatools-body") || document.body).appendChild(wrap);
  document.addEventListener("keydown", drawerKeys);
  wrap.querySelector(".lt-drawer-scrim").addEventListener("click", closeGameDrawer);
  wrap.querySelector(".lt-drawer-close").addEventListener("click", closeGameDrawer);
  wrap.querySelectorAll("[data-dr-step]").forEach(b => b.addEventListener("click", () => drawerStep(appId, Number(b.dataset.drStep))));

  const [d, game, luaText] = await Promise.all([
    ltGameDetails(String(appId)).catch(() => null),
    invoke("lt_game_install_path", { appId }).catch(() => ({ installed: false })),
    invoke("lt_read_lua", { appId }).catch(() => null),
  ]);
  if (!wrap.isConnected) return;
  let lua = null;
  try { if (luaText) lua = parseLua(luaText, appId); } catch { }
  const name = d?.name || gameName(appId);
  const fmtDay = ts => ts ? new Date(ts * 1000).toLocaleDateString("ru-RU", { day: "numeric", month: "short", year: "numeric" }) : "";
  const released = d?.release_date?.date || "";
  const genres = (d?.genres || []).map(g => g.description).filter(Boolean);
  const row = (k, v) => v ? `<div class="lt-drawer-kv"><span>${k}</span><span>${esc(v)}</span></div>` : "";
  const body = wrap.querySelector(".lt-drawer-body");
  body.innerHTML = `
    <img class="lt-drawer-img" data-lt-img="${appId}" src="${esc(d?.header_image || steamHeader(appId))}" alt="">
    <h3 class="lt-drawer-title">${esc(name)}</h3>
    <div class="lt-drawer-id">App ID: ${appId} <button class="lt-icon-btn" data-dr="copy" title="Скопировать App ID">${DRAWER_ICONS.copy}</button></div>
    <div class="lt-drawer-dates">${[inst ? `Добавлено ${fmtDay(inst.modified)}` : "", released ? `Вышла ${esc(released)}` : ""].filter(Boolean).join(" • ")}</div>
    <div class="lt-gd-pills lt-drawer-pills">
      ${game.installed ? `<span class="lt-pill is-ok" title="${esc(game.path || "")}">На диске${game.size_on_disk ? ` · ${fmtSize(game.size_on_disk)}` : ""}</span>` : '<span class="lt-pill">Не скачана в Steam</span>'}
      ${lua ? `<span class="lt-pill">Lua: ${lua.depotCount} депо, ${lua.dlcCount} DLC · ${lua.hasActivePins ? "закреплено" : "авто-обновление"}</span>` : ""}
      <button class="lt-pill is-warn lt-pill-link" data-dr="outdated" hidden></button>
    </div>
    ${d?.short_description ? `<h4 class="lt-drawer-h">Об игре</h4><p class="lt-drawer-desc">${esc(d.short_description.replace(/<[^>]+>/g, ""))}</p>` : ""}
    ${row("Разработчик", (d?.developers || []).join(", "))}
    ${row("Издатель", (d?.publishers || []).join(", "))}
    ${genres.length ? `<div class="lt-drawer-tags">${genres.map(g => `<span class="lt-chip2">${esc(g)}</span>`).join("")}</div>` : ""}
    <section class="lt-drawer-sec" id="lt-renpy-sec" hidden><h4 class="lt-drawer-h">Подсказки в игре</h4><div id="lt-renpy-card"></div></section>
    <div class="lt-drawer-actions">
      <h4 class="lt-drawer-h">Действия</h4>
      <button class="lt-btn lt-btn-primary" data-dr="depots">${DRAWER_ICONS.depots} Управление депо</button>
      ${game.installed ? `<div class="lt-drawer-pair">
        <button class="lt-btn" data-dr="run">${DRAWER_ICONS.play} Запустить</button>
        <button class="lt-btn" data-dr="gamedir">${DRAWER_ICONS.folder} Папка игры</button>
      </div>` : ""}
      <button class="lt-btn" data-dr="update">${DRAWER_ICONS.download} Обновить / скачать заново</button>
      <button class="lt-btn" data-dr="launch">${DRAWER_ICONS.play} Параметры запуска…</button>
      ${game.installed ? `<button class="lt-btn" data-dr="drm">${DRAWER_ICONS.drm} Удалить DRM Steam</button>` : ""}
      <div class="lt-drawer-pair">
        <button class="lt-btn" data-dr="store">${DRAWER_ICONS.globe} Магазин Steam</button>
        <button class="lt-btn" data-dr="steam">${DRAWER_ICONS.ext} В клиенте Steam</button>
      </div>
      <div class="lt-drawer-pair">
        <button class="lt-btn" data-dr="reveal">${DRAWER_ICONS.folder} Показать .lua</button>
        <button class="lt-btn" data-dr="detail" title="Источники, история версий, диагностика">${UI_ICONS.chevR.replace("<svg ", '<svg class="lt-icon" ')} Подробнее</button>
      </div>
      <button class="lt-btn lt-btn-danger" data-dr="remove">${DRAWER_ICONS.trash} Удалить этот lua</button>
    </div>`;

  outdatedDepots(appId).then(list => {
    const pill = body.querySelector('[data-dr="outdated"]');
    if (!pill || !list.length) return;
    pill.hidden = false;
    pill.title = list.map(x => `${x.id}: ${x.have} → ${x.latest}`).join("\n");
    pill.textContent = `Устарело депо: ${list.length} — обновить`;
  });
  if (game.installed) renderRenpyHints(body.querySelector("#lt-renpy-sec"), appId);

  const toTools = tab => { closeGameDrawer(); toolsState.appId = appId; toolsState.tab = tab; toolsState.preset = ""; toolsState.depotQ = ""; switchPage("tools"); };
  const refreshManage = () => { if (currentPage === "manage") renderPage("manage"); };
  const actions = {
    copy: () => navigator.clipboard.writeText(String(appId)).then(() => toast("App ID скопирован", "ok"), () => toast("Буфер обмена недоступен", "error")),
    depots: () => toTools("depots"),
    launch: () => toTools("launch"),
    run: async () => { await invoke("lt_launch_game", { appId, args: "" }); toast("Запуск через Steam…", "ok"); },
    gamedir: () => invoke("reveal_in_folder", { path: game.path }),
    detail: () => { closeGameDrawer(); openDetail(appId); },
    outdated: async () => {
      const n = await updateOutdatedPins(appId);
      toast(n ? `${name}: обновлено депо — ${n}` : "Закреплённые депо уже актуальны", "ok");
      refreshManage();
      openGameDrawer(appId, true);
    },
    update: async () => {
      if (!ltIsLoggedIn()) { toast("Войдите в lua.tools", "warn"); return; }
      const sources = await ltCheckSources(String(appId)).catch(() => ({}));
      const src = Object.entries(sources).find(([, v]) => v === "available")?.[0];
      if (!src) { toast("Нет доступных источников", "warn"); return; }
      closeGameDrawer();
      return doDownload(appId, src, name);
    },
    drm: async () => {
      const exes = await invoke("lt_find_game_exes", { appId });
      if (!exes.length) { toast("Exe игры не найден", "warn"); return; }
      if (!await confirmAction(`Снять SteamStub DRM с ${exes[0]}? Оригинал сохранится как .exe.bak.`)) return;
      if (!(await invoke("lt_steamless_info")).installed) { toast("Скачиваю Steamless…", "info"); await invoke("lt_steamless_install"); }
      await invoke("lt_steamless_run", { exePath: exes[0] });
      toast("DRM снят", "ok");
    },
    store: () => openExternal(`https://store.steampowered.com/app/${appId}/`),
    steam: () => invoke("lt_open_in_steam", { appId }),
    reveal: async () => {
      const info = await invoke("lt_steam_info");
      await invoke("reveal_in_folder", { path: `${info.path}\\config\\stplug-in\\${appId}.lua` });
    },
    remove: async () => {
      if (!await confirmAction(`Удалить lua для ${name}? Игра пропадёт из библиотеки Steam после перезапуска.`)) return;
      await invoke("lt_remove_lua", { appId });
      toast(`${name}: lua удалён`, "ok");
      closeGameDrawer();
      installedList = await invoke("lt_list_installed");
      renderPage(currentPage);
    },
  };
  body.addEventListener("click", e => {
    const b = e.target.closest("[data-dr]");
    if (!b) return;
    withBusy(b, async () => { try { await actions[b.dataset.dr](); } catch (err) { toast(errMsg(err), "error"); } });
  });
}

async function doRemove(appId) {
  if (!await confirmAction(`Удалить lua для ${appId}?`)) return;
  try {
    await invoke("lt_remove_lua", { appId });
    toast(`${appId} удалён`, "ok");
    installedList = await invoke("lt_list_installed");
    renderPage(currentPage);
  } catch (e) { toast(errMsg(e), "error"); }
}

async function doToggleLock(appId, depotId, lock) {
  try {
    let text = await invoke("lt_read_lua", { appId });
    text = setDepotLocked(text, depotId, lock);
    await invoke("lt_write_lua", { appId, content: text });
    toast(lock ? `${depotId} закреплён` : `${depotId} откреплён`, "ok");
    openDetail(appId);
  } catch (e) { toast(errMsg(e), "error"); }
}

async function doToggleEnable(appId, depotId, enable) {
  try {
    let text = await invoke("lt_read_lua", { appId });
    text = setDepotEnabled(text, depotId, enable);
    await invoke("lt_write_lua", { appId, content: text });
    toast(enable ? `${depotId} включён` : `${depotId} отключён`, "ok");
    openDetail(appId);
  } catch (e) { toast(errMsg(e), "error"); }
}

async function doRestartSteam() {
  if (!await confirmAction("Перезапустить Steam?")) return;
  toast("Перезапускаю…", "info");
  try { await invoke("lt_restart_steam"); toast("Steam перезапущен", "ok"); } catch (e) { toast(errMsg(e), "error"); }
}

async function getTmpDir() {
  try { const info = await invoke("lt_steam_info"); if (info?.path) return info.path + "\\config\\luatools_tmp"; } catch {}
  return (await import("@tauri-apps/api/path").then(m => m.tempDir())) + "luatools";
}

function promptName(title, value = "") {
  return new Promise(resolve => {
  const ov = document.createElement("div");
  ov.className = "lt-confirm-overlay";
  ov.innerHTML = `<div class="lt-confirm-box"><p>${esc(title)}</p><input type="text" class="lt-input" value="${esc(value)}" style="width:100%"><div class="lt-confirm-actions"><button class="lt-btn lt-btn-primary">OK</button><button class="lt-btn">Отмена</button></div></div>`;
  document.body.appendChild(ov);
  const inp = ov.querySelector("input"); inp.focus(); inp.select();
  const done = v => { ov.remove(); resolve(v); };
  const [ok, cancel] = ov.querySelectorAll("button");
  ok.addEventListener("click", () => done(inp.value.trim() || null));
  cancel.addEventListener("click", () => done(null));
  inp.addEventListener("keydown", e => { if (e.key === "Enter") done(inp.value.trim() || null); if (e.key === "Escape") done(null); });
});
}

const renpyTlProgress = new Map();
const renpyTlListeners = new Set();

function fmtTlEta(sec) {
  const s = Math.max(0, Math.round(sec || 0));
  if (s < 60) return `${s}с`;
  const m = Math.floor(s / 60);
  const r = s % 60;
  if (m < 60) return `${m}м ${r}с`;
  return `${Math.floor(m / 60)}ч ${m % 60}м`;
}

function parseGlossaryText(text) {
  const out = [];
  for (const raw of String(text || "").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const m = line.match(/^(.+?)\s*(?:->|=>|→|=)\s*(.+)$/);
    if (!m) continue;
    const src = m[1].trim();
    const dst = m[2].trim();
    if (src && dst) out.push({ src, dst });
  }
  return out;
}

function formatGlossaryText(entries) {
  return (entries || []).map(e => `${e.src} -> ${e.dst}`).join("\n");
}

async function renderRenpyTlCard(box, appId, sec = null) {
  if (!box || !box.isConnected) return;
  let tl;
  let cfg;
  let glossary = [];
  let topWords = [];
  try {
    [tl, cfg, glossary] = await Promise.all([
      invoke("lt_renpy_tl_state", { appId }),
      invoke("lt_renpy_tl_config_get"),
      invoke("lt_renpy_tl_glossary_get"),
    ]);
  } catch { return; }
  if (!box.isConnected) return;
  if (sec) sec.hidden = false;
  let cfgOpen = false;
  let glOpen = false;
  let editOpen = false;
  let editQuery = "";
  let editHits = [];
  let editTimer = null;
  let wordsLoaded = false;
  const loadWords = async () => {
    try { topWords = await invoke("lt_renpy_tl_words", { appId, limit: 60 }); } catch { topWords = []; }
    wordsLoaded = true;
  };
  const runSearch = async (q) => {
    try { editHits = await invoke("lt_renpy_tl_search", { appId, query: q, limit: 30 }); } catch { editHits = []; }
  };
  const drawTl = () => {
    if (!box.isConnected) return;
    const eng = tl.engine || "renpy";
    const isUnity = eng === "unity";
    const isUnreal = eng === "unreal";
    const pct = tl.total ? Math.min(100, Math.round((tl.translated / tl.total) * 100)) : 0;
    const statusLine = tl.running
      ? (tl.phase === "extracting"
        ? `<span class="lt-warn">${isUnity ? "Устанавливаю BepInEx + XUnity.AutoTranslator…" : isUnreal ? "Извлекаю локализацию (.locres) из .pak…" : "Читаю английские скрипты игры…"}</span>`
        : `<span class="lt-warn">Перевожу: ${tl.translated.toLocaleString("ru-RU")} / ${tl.total.toLocaleString("ru-RU")} (${pct}%)</span>`)
      : tl.error
        ? `<span class="lt-err">${esc(tl.error)}</span>`
        : isUnity
          ? (tl.enabled
            ? `<span class="lt-ok">Translate включён${tl.translated > 0 ? ` · ${tl.translated.toLocaleString("ru-RU")} строк в словаре` : " · переводит на лету при запуске игры"}</span>`
            : "Не установлен")
          : tl.total > 0
            ? `<span class="${tl.enabled ? "lt-ok" : "lt-muted"}">${tl.enabled ? "Translate включён" : "Translate выключен"} · ${tl.translated.toLocaleString("ru-RU")} из ${tl.total.toLocaleString("ru-RU")} строк (${pct}%)</span>`
            : "Словарь ещё не создан";
    const metaParts = [];
    if (tl.running && tl.speed > 0.1) metaParts.push(`${Math.round(tl.speed)} строк/с`);
    if (tl.running && tl.eta_sec > 0) metaParts.push(`осталось ~${fmtTlEta(tl.eta_sec)}`);
    if (tl.cached > 0 && tl.running) metaParts.push(`из кэша: ${tl.cached.toLocaleString("ru-RU")}`);
    if (tl.failed > 0) metaParts.push(`ошибок: ${tl.failed}`);
    const startLabel = isUnity
      ? (tl.enabled ? "Обновить и отполировать" : "Установить Translate (EN → RU)")
      : (tl.total > 0 && (tl.translated < tl.total || tl.phase !== "done") ? "Продолжить перевод" : tl.total > 0 ? "Перевести заново" : "Перевести (EN → RU)");
    const descHtml = isUnity
      ? "Ставит BepInEx + XUnity.AutoTranslator в папку игры, переводит интерфейс и диалоги на лету (EN → RU) с кириллическим шрифтом и пост-обработкой словаря."
      : isUnreal
        ? "Извлекает <code>.locres</code> из <code>Content/Paks</code>, переводит строки через общий словарь и собирает патч-пак <code>zzz_pd_translate_P.pak</code>."
        : "Читает диалоги, выборы и интерфейс из игры, сохраняет теги <code>{...}</code> и переменные <code>[...]</code>, переводит батчами с общей памятью переводов между играми.";
    const hintHtml = isUnity
      ? `<span><kbd>Alt+0</kbd> панель XUnity · <kbd>Alt+T</kbd> переключить перевод в игре</span>`
      : isUnreal
        ? `<span>Патч-пак подхватывается движком автоматически при запуске игры</span>`
        : `<span><kbd>F9</kbd> переключить перевод в игре · <kbd>F8</kbd> шрифт и обновление словаря на лету</span>`;
    const isActive = tl.enabled && (isUnity || tl.translated > 0);
    const canToggle = !tl.running && (tl.total > 0 || (isUnity && tl.enabled));
    box.innerHTML = `<div class="lt-mcard${isActive ? " is-active" : ""}">
      <div class="lt-mcard-main">
        <div class="lt-mcard-title"><strong>Translate (EN → RU)</strong>${tl.engine_label ? `<span class="lt-badge2">${esc(tl.engine_label)}</span>` : ""}${isActive ? '<span class="lt-badge2 is-ok">RU</span>' : ""}</div>
        <p class="lt-mcard-desc">${descHtml}</p>
        <div class="lt-hint-keys">${hintHtml}</div>
        <div class="lt-mcard-status">${statusLine}</div>
        ${tl.running || (tl.total > 0 && tl.translated < tl.total) ? `<div class="lt-tl-bar"><div class="lt-tl-fill" style="width:${pct}%"></div></div>` : ""}
        ${metaParts.length ? `<div class="lt-tl-meta">${metaParts.map(p => `<span>${esc(p)}</span>`).join("")}</div>` : ""}
        ${cfgOpen ? `<div class="lt-tl-cfg">
          <div class="lt-tl-cfg-row">
            <label>Потоки
              <select id="lt-tl-workers">
                ${[4, 8, 12, 16].map(w => `<option value="${w}"${cfg.workers === w ? " selected" : ""}>${w}</option>`).join("")}
              </select>
            </label>
            <label><input type="checkbox" id="lt-tl-autogl"${cfg.auto_glossary !== false ? " checked" : ""}> Авто-добавлять новые слова в словарь</label>
            <label><input type="checkbox" id="lt-tl-colloq"${cfg.colloquial !== false ? " checked" : ""}> Разговорный стиль, маты и 18+ без цензуры</label>
          </div>
          <div class="lt-tl-cfg-row">
            <button class="lt-btn lt-btn-sm" id="lt-tl-cfg-save">Сохранить настройки</button>
          </div>
        </div>` : ""}
        ${glOpen ? (() => {
          const manualGl = glossary.filter(g => !g.auto);
          const autoGl = glossary.filter(g => g.auto);
          const baseCnt = Number(tl.base_dict_size || 0);
          return `<div class="lt-tl-cfg">
          <div class="lt-tl-meta"><span>База: ${baseCnt.toLocaleString("ru-RU")} слов · Своих правил: ${manualGl.length.toLocaleString("ru-RU")} · Авто-слов: ${autoGl.length.toLocaleString("ru-RU")} · Формат: <code>Home -> Дом</code></span></div>
          ${topWords.length ? `<div class="lt-tl-words">${topWords.map(w => `<button type="button" class="lt-tl-word${w.translation ? " is-set" : ""}" data-gl-word="${esc(w.word)}" title="${w.translation ? `${esc(w.word)} → ${esc(w.translation)}` : "Нажмите, чтобы добавить в словарь"}">${esc(w.word)}${w.translation ? ` → ${esc(w.translation)}` : ""} <b>${w.count}</b></button>`).join("")}</div>` : `<div class="lt-tl-meta"><span>Нажмите «Авто-добавить новые слова» или «Перевести», чтобы проанализировать слова игры</span></div>`}
          <textarea class="lt-tl-glossary-ta" id="lt-tl-gl-ta" placeholder="Home -> Дом&#10;Loner -> Одинокий&#10;По одной паре на строку (поддерживает ->, =>, =)">${esc(formatGlossaryText(manualGl))}</textarea>
          <div class="lt-tl-cfg-row">
            ${eng === "renpy" ? `<button class="lt-btn lt-btn-sm lt-btn-accent" id="lt-tl-gl-auto">Авто-добавить новые слова</button>` : ""}
            <button class="lt-btn lt-btn-sm" id="lt-tl-gl-save">Сохранить правила</button>
            ${eng === "renpy" && tl.total > 0 ? `<button class="lt-btn lt-btn-sm lt-btn-ghost" id="lt-tl-gl-apply">Применить к игре</button>` : ""}
          </div>
        </div>`;
        })() : ""}
        ${editOpen ? `<div class="lt-tl-cfg">
          <div class="lt-tl-cfg-row">
            <input type="text" class="lt-input" id="lt-tl-search-q" placeholder="Поиск по EN или RU строке…" value="${esc(editQuery)}" style="flex:1">
          </div>
          <div id="lt-tl-edit-list" style="display:flex;flex-direction:column;gap:8px;max-height:260px;overflow:auto;margin-top:8px">
            ${editHits.length ? editHits.map((h, idx) => `<div style="display:flex;flex-direction:column;gap:4px;padding:6px 8px;border-radius:8px;background:rgba(255,255,255,0.03)">
              <div class="lt-muted" style="font-size:12px;word-break:break-word">${esc(h.orig)}</div>
              <div style="display:flex;gap:6px;align-items:center">
                <input type="text" class="lt-input" data-tl-edit-in="${idx}" value="${esc(h.tr)}" style="flex:1">
                <button type="button" class="lt-btn lt-btn-sm lt-btn-accent" data-tl-edit-save="${idx}">OK</button>
              </div>
            </div>`).join("") : `<div class="lt-muted" style="font-size:12px">${editQuery ? "Ничего не найдено" : "Введите кусок английской или русской фразы для правки"}</div>`}
          </div>
        </div>` : ""}
      </div>
      <div class="lt-row-gap">
        ${tl.running
          ? `<button class="lt-btn lt-btn-ghost" id="lt-tl-cancel">Пауза</button>`
          : `<button class="lt-btn lt-btn-accent" id="lt-tl-start">${startLabel}</button>`}
        ${canToggle ? `<button class="lt-btn lt-btn-ghost" id="lt-tl-toggle">${tl.enabled ? "Выключить" : "Включить"}</button>` : ""}
        ${canToggle ? `<button class="lt-btn lt-btn-ghost" id="lt-tl-edit-btn" title="Найти и поправить любую строку перевода (запоминается в общей базе)">Правка строк</button>` : ""}
        ${!tl.running ? `<button class="lt-btn lt-btn-ghost" id="lt-tl-gl-btn" title="Свой словарь замен, база слов и частые слова игры">Словарь (${((tl.base_dict_size || 0) + glossary.length).toLocaleString("ru-RU")})</button>` : ""}
        ${!tl.running ? `<button class="lt-btn lt-btn-ghost" id="lt-tl-cfg-btn" title="Настройки потоков и стиля">Настройки</button>` : ""}
        ${canToggle ? `<button class="lt-btn lt-btn-ghost lt-btn-dangertext" id="lt-tl-clear" title="Удалить файлы перевода из игры">${UI_ICONS.trash}</button>` : ""}
      </div>
    </div>`;
    box.querySelector("#lt-tl-start")?.addEventListener("click", e => withBusy(e.currentTarget, async () => {
      try {
        const reextract = tl.total > 0 && tl.translated >= tl.total && tl.phase === "done";
        tl = await invoke("lt_renpy_tl_start", { appId, reextract });
        drawTl();
      } catch (err) { toast(errMsg(err), "error"); }
    }));
    box.querySelector("#lt-tl-cancel")?.addEventListener("click", e => withBusy(e.currentTarget, async () => {
      try {
        await invoke("lt_renpy_tl_cancel", { appId });
        toast("Перевод поставлен на паузу — прогресс сохранён", "info");
      } catch (err) { toast(errMsg(err), "error"); }
    }));
    box.querySelector("#lt-tl-toggle")?.addEventListener("click", e => withBusy(e.currentTarget, async () => {
      try {
        await invoke("lt_renpy_tl_set", { appId, enable: !tl.enabled });
        tl = await invoke("lt_renpy_tl_state", { appId });
        toast(tl.enabled ? "Перевод включён — перезапустите игру или нажмите F9" : "Перевод выключен", "ok");
        drawTl();
      } catch (err) { toast(errMsg(err), "error"); }
    }));
    box.querySelector("#lt-tl-clear")?.addEventListener("click", e => withBusy(e.currentTarget, async () => {
      if (!await confirmAction("Удалить файлы перевода из этой игры? Общая память переводов сохранится.")) return;
      try {
        await invoke("lt_renpy_tl_clear", { appId });
        tl = await invoke("lt_renpy_tl_state", { appId });
        toast("Перевод удалён из игры", "ok");
        drawTl();
      } catch (err) { toast(errMsg(err), "error"); }
    }));
    box.querySelector("#lt-tl-cfg-btn")?.addEventListener("click", () => { cfgOpen = !cfgOpen; if (cfgOpen) { glOpen = false; editOpen = false; } drawTl(); });
    box.querySelector("#lt-tl-gl-btn")?.addEventListener("click", async () => {
      glOpen = !glOpen;
      if (glOpen) {
        cfgOpen = false;
        editOpen = false;
        if (!wordsLoaded) await loadWords();
      }
      drawTl();
    });
    box.querySelector("#lt-tl-edit-btn")?.addEventListener("click", async () => {
      editOpen = !editOpen;
      if (editOpen) {
        cfgOpen = false;
        glOpen = false;
        await runSearch(editQuery);
      }
      drawTl();
      if (editOpen) box.querySelector("#lt-tl-search-q")?.focus();
    });
    const searchInp = box.querySelector("#lt-tl-search-q");
    searchInp?.addEventListener("input", () => {
      editQuery = searchInp.value;
      if (editTimer) clearTimeout(editTimer);
      editTimer = setTimeout(async () => {
        await runSearch(editQuery);
        drawTl();
        const inp = box.querySelector("#lt-tl-search-q");
        if (inp) { inp.focus(); inp.setSelectionRange(editQuery.length, editQuery.length); }
      }, 180);
    });
    const saveEditRow = async (idx, btn) => {
      const hit = editHits[idx];
      const inp = box.querySelector(`[data-tl-edit-in="${idx}"]`);
      if (!hit || !inp) return;
      const val = inp.value.trim();
      if (!val) return;
      await withBusy(btn || inp, async () => {
        try {
          await invoke("lt_renpy_tl_edit", { appId, orig: hit.orig, newTr: val });
          hit.tr = val;
          toast(eng === "renpy" ? "Сохранено — в игре подхватится на лету (или F8)" : "Сохранено в игре и общей базе", "ok");
        } catch (err) { toast(errMsg(err), "error"); }
      });
    };
    box.querySelectorAll("[data-tl-edit-save]").forEach(btn => btn.addEventListener("click", () => saveEditRow(Number(btn.dataset.tlEditSave), btn)));
    box.querySelectorAll("[data-tl-edit-in]").forEach(inp => inp.addEventListener("keydown", e => {
      if (e.key === "Enter") saveEditRow(Number(inp.dataset.tlEditIn), box.querySelector(`[data-tl-edit-save="${inp.dataset.tlEditIn}"]`));
    }));
    box.querySelectorAll("[data-gl-word]").forEach(btn => btn.addEventListener("click", () => {
      const ta = box.querySelector("#lt-tl-gl-ta");
      if (!ta) return;
      const w = btn.dataset.glWord;
      const cur = ta.value.trimEnd();
      const exists = parseGlossaryText(cur).some(e => e.src.toLowerCase() === w.toLowerCase());
      if (!exists) {
        ta.value = `${cur ? `${cur}\n` : ""}${w} -> `;
      }
      ta.focus();
      ta.setSelectionRange(ta.value.length, ta.value.length);
    }));
    box.querySelector("#lt-tl-gl-auto")?.addEventListener("click", e => withBusy(e.currentTarget, async () => {
      try {
        toast("Сканирую игру и автоматически добавляю новые слова…", "info");
        const r = await invoke("lt_renpy_tl_auto_glossary", { appId });
        [tl, glossary] = await Promise.all([
          invoke("lt_renpy_tl_state", { appId }),
          invoke("lt_renpy_tl_glossary_get"),
        ]);
        await loadWords();
        toast(r.added ? `Добавлено +${r.added.toLocaleString("ru-RU")} новых слов (всего в словаре: ${r.total.toLocaleString("ru-RU")})` : `Все слова игры уже в словаре (${r.total.toLocaleString("ru-RU")})`, "ok");
        drawTl();
      } catch (err) { toast(errMsg(err), "error"); }
    }));
    box.querySelector("#lt-tl-gl-save")?.addEventListener("click", e => withBusy(e.currentTarget, async () => {
      try {
        const entries = parseGlossaryText(box.querySelector("#lt-tl-gl-ta")?.value || "").map(x => ({ ...x, auto: false }));
        const count = await invoke("lt_renpy_tl_glossary_set", { entries, keepAuto: true });
        glossary = await invoke("lt_renpy_tl_glossary_get");
        await loadWords();
        toast(`Словарь сохранён (всего ${count.toLocaleString("ru-RU")} ${plural(count, "слово", "слова", "слов")})`, "ok");
        drawTl();
      } catch (err) { toast(errMsg(err), "error"); }
    }));
    box.querySelector("#lt-tl-gl-apply")?.addEventListener("click", e => withBusy(e.currentTarget, async () => {
      try {
        const entries = parseGlossaryText(box.querySelector("#lt-tl-gl-ta")?.value || "").map(x => ({ ...x, auto: false }));
        await invoke("lt_renpy_tl_glossary_set", { entries, keepAuto: true });
        glossary = await invoke("lt_renpy_tl_glossary_get");
        const updated = await invoke("lt_renpy_tl_glossary_apply", { appId });
        await loadWords();
        toast(updated ? `Обновлено ${updated} записей — в игре нажмите F8 → Обновить словарь` : "Все слова из словаря уже применены", "ok");
        drawTl();
      } catch (err) { toast(errMsg(err), "error"); }
    }));
    box.querySelector("#lt-tl-cfg-save")?.addEventListener("click", e => withBusy(e.currentTarget, async () => {
      try {
        cfg = {
          workers: Number(box.querySelector("#lt-tl-workers")?.value || 8),
          auto_glossary: Boolean(box.querySelector("#lt-tl-autogl")?.checked),
          colloquial: Boolean(box.querySelector("#lt-tl-colloq")?.checked),
        };
        await invoke("lt_renpy_tl_config_set", { config: cfg });
        cfgOpen = false;
        toast("Настройки перевода сохранены", "ok");
        drawTl();
      } catch (err) { toast(errMsg(err), "error"); }
    }));
  };
  drawTl();
  let lastDraw = 0;
  const onProgress = (_key, nextState) => {
    if (!box.isConnected) { renpyTlListeners.delete(onProgress); return; }
    const now = Date.now();
    if (!nextState.running || now - lastDraw > 200) {
      lastDraw = now;
      if (!nextState.running && nextState.error) {
        tl = nextState;
        if (!box.contains(document.activeElement)) drawTl();
        return;
      }
      invoke("lt_renpy_tl_state", { appId }).then(fresh => {
        if (!box.isConnected) return;
        tl = fresh;
        if (!box.contains(document.activeElement)) drawTl();
      }).catch(() => { });
    }
  };
  renpyTlListeners.add(onProgress);
}

async function renderRenpyHints(sec, appId) {
  if (!sec) return;
  let st;
  try { st = await invoke("lt_renpy_hints_state", { appId }); } catch { return; }
  if (!st?.renpy || !sec.isConnected) return;
  sec.hidden = false;
  const engine = st.version ? `Ren'Py ${st.version}` : "Ren'Py (версия не определена)";
  const compat = !st.supported
    ? `<span class="lt-err">${engine}: движок слишком старый, нужен 6.99 или новее</span>`
    : st.version ? `<span class="lt-ok">${engine}: совместимо</span>` : `${engine}: должно работать, проверится при запуске`;
  const status = {
    off: "Выключено",
    pending: "Включено. Запустите игру, чтобы мод подхватился",
    working: '<span class="lt-ok">Включено и работает в игре</span>',
    error: '<span class="lt-err">Игра упала на моде. Выключите подсказки и сообщите разработчику</span>',
  }[st.status] || "Выключено";
  const found = st.status === "working" && st.choices
    ? `<div class="lt-mcard-status lt-muted">Разобрал сюжет: ${st.choices} ${plural(st.choices, "вариант", "варианта", "вариантов")} ответа в ${st.menus} ${plural(st.menus, "выборе", "выборах", "выборах")}${st.places ? `, карта: ${st.places} ${plural(st.places, "локация", "локации", "локаций")}` : ""}</div>`
    : "";
  sec.querySelector("#lt-renpy-card").innerHTML = `<div class="lt-mcard">
      <div class="lt-mcard-main">
        <p class="lt-mcard-desc">Рядом с вариантами ответа видно, к чему они ведут:
          <span class="lt-ok">+1 персонаж</span>, <span class="lt-err">−1 мораль</span>, деньги, предметы, квесты, бои, достижения, сцены и концовки.
          Если выбор доводит параметр до значения, которое проверяет сюжет, рядом стоит <span class="lt-ok">порог</span>.
          Закрытые варианты показываются серым с причиной: чего не хватает и сколько есть сейчас, какой предмет нужен, «уже было» или «позже по сюжету»; прошедшие шаги квестов скрыты. Варианты, за которыми то, что вы ещё не видели, помечены «новое», из прошлых прохождений — «выбирали».</p>
        <div class="lt-hint-keys">
          <span><kbd>F8</kbd> помощник: куда идти, параметры и пороги, журнал выборов, читы с отменой, настройки</span>
        </div>
        <p class="lt-muted lt-hint-note">Сейвы не меняются. Выключение полностью убирает мод из игры.</p>
        <div class="lt-mcard-status">${compat}</div>
        <div class="lt-mcard-status">${status}</div>
        ${found}
      </div>
      <div class="lt-row-gap">
        ${st.enabled ? `<button class="lt-btn" id="lt-renpy-run">▶ Запустить</button>` : ""}
        <button class="lt-btn lt-btn-ghost" id="lt-renpy-toggle"${!st.supported && !st.enabled ? " disabled" : ""}>${st.enabled ? "Выключить" : "Включить"}</button>
      </div>
    </div>`;
  sec.querySelector("#lt-renpy-run")?.addEventListener("click", e => withBusy(e.currentTarget, async () => {
    try { await invoke("lt_launch_game", { appId, args: "" }); toast("Запуск через Steam…", "ok"); }
    catch (err) { toast(errMsg(err), "error"); }
  }));
  sec.querySelector("#lt-renpy-toggle").addEventListener("click", e => withBusy(e.currentTarget, async () => {
    try {
      await invoke("lt_renpy_hints_set", { appId, enable: !st.enabled });
      toast(st.enabled ? "Подсказки выключены" : "Подсказки включены — перезапустите игру", "ok");
      renderRenpyHints(sec, appId);
    } catch (err) { toast(errMsg(err), "error"); }
  }));
}

async function launchTool(tool, label) {
  try {
    const info = await invoke("lt_tool_info", { tool });
    let latest = null;
    try { latest = await invoke("lt_tool_latest", { tool }); } catch { }
    if (!info.installed || (latest && info.version && latest !== info.version)) {
      toast(`${info.installed ? "Обновляю" : "Скачиваю"} ${label}${latest ? ` ${latest}` : ""}…`, "info");
      await invoke("lt_tool_install", { tool });
    }
    await invoke("lt_tool_launch", { tool });
    toast(`${label} запущен`, "ok");
  } catch (e) { toast(`${label}: ${errMsg(e)}`, "error"); }
}

async function doCodeLogin() {
  const code = await promptName("Код из Discord-бота LuaTools");
  if (!code) return;
  try {
    await ltRedeemBotCode(code);
    updateAuthUI();
    toast("Вошли в lua.tools", "ok");
  } catch (e) { toast(`Вход не выполнен: ${errMsg(e)}`, "error"); }
}

let loginPending = false;
let loginPkce = null;
async function doLogin() {
  if (loginPending) {
    try {
      loginPkce = await ltPkceStart();
      await openExternal(loginPkce.url);
      toast("Открыл вход заново. Если lua.tools снова отвечает ошибкой — попробуйте «Код от бота».", "info");
    } catch (e) { toast(errMsg(e), "error"); }
    return;
  }
  loginPending = true;
  toast("Войдите через Discord в открывшемся браузере", "info");
  try {
    loginPkce = await ltPkceStart();
    let tokens = await invoke("lt_oauth_login", { loginUrl: loginPkce.url });
    if (tokens.code) tokens = await ltPkceExchange(tokens.code, loginPkce.verifier);
    let user = tokens.user || null;
    if (!user) { try { user = await ltFetchUser(tokens.access_token); } catch { } }
    ltSaveSession({ ...tokens, user });
    updateAuthUI();
    toast("Вошли в lua.tools", "ok");
  } catch (e) {
    toast(`Вход не выполнен: ${errMsg(e)}`, "error");
  } finally { loginPending = false; }
}

async function persistEncryptedSession(data) {
  if (!data?.access_token) {
    await invoke("lt_config_set", { key: "session_enc", value: null });
    return;
  }
  const enc = await invoke("lt_dpapi_encrypt", { plaintext: JSON.stringify(data) });
  await invoke("lt_config_set", { key: "session_enc", value: enc });
}

ltOnSessionChange(s => { persistEncryptedSession(s).catch(() => {}); });

let sessionRestored = false;
async function restoreEncryptedSession() {
  if (sessionRestored) return;
  sessionRestored = true;
  const legacy = ltTakeLegacySession();
  if (ltConfig.session_enc) {
    try {
      const data = JSON.parse(await invoke("lt_dpapi_decrypt", { ciphertextB64: ltConfig.session_enc }));
      if (data?.access_token) { ltSaveSession(data); return; }
    } catch { }
  }
  if (legacy?.access_token) ltSaveSession(legacy);
}
