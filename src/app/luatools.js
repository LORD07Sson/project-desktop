
import { invoke, listen, openExternal, pickInputFiles, pickInputFile, pickOutputFile, pickOutputDir, revealInFolder } from "./tauri.js";
import { $, plural } from "./utils.js";
import { toast, clientHeaders, apiGet } from "./api.js";
import {
  ltSearchSteam, ltFeatured, ltCheckSources, ltGameDetails,
  ltIsLoggedIn, ltSession, ltSaveSession, ltClearSession,
  ltManifestDownloadUrl, ltDenuvoDownloadUrl, ltDenuvoListings, ltDenuvoFixes,
  ltSetApiConfig, ltTakeLegacySession, ltOnSessionChange, ltFetchUser, ltDepotInfo, ltRedeemBotCode, ltPkceStart, ltPkceExchange, ltEnsureFresh,
  ltSupporterStatus, ltCacheHasBatch } from "./luatools-api.js";
import { setLuatoolsDropHandler } from "./file-drop.js";
import { parseLua, diffLua, setDepotLocked, setDepotEnabled, setDepotManifest } from "./luatools-parser.js";
import { errMsg, esc, md, fmtSize, fmtDate, withBusy, shortHash, confirmAction, promptName, HOME_ICONS, UI_ICONS, DRAWER_ICONS } from "./luatools-ui.js";
import { renpyTlProgress, renpyTlListeners, renderRenpyTlCard, renderRenpyHints, fmtTlEta, tlStarted, tlTarget, tlTitle } from "./luatools-renpy.js";
import { activity } from "./live-island.js";
import { renderUtilities, launchTool } from "./luatools-utilities.js";
import { renderTrainerTab } from "./luatools-trainer.js";
import { agoText, humanDlError, tomlProblems } from "./luatools-diag.js";


let loaded = false;
let steamInfo = null;
let installedList = [];
let pluginStatus = null;
let currentPage = "home";
let onboardingDone = false;
let hardwareAppIds = new Set();
let ltConfig = {};
let gameNames = {};
let appliedFixes = new Set();
let driftedLaunch = [];
let supporterInfo = null;
let ddmSelected = new Set();
let ddmDestDir = "";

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
    const slim = dlQueue.history.slice(0, 20).map(({ id, label, appId, status, error, startTime, _destPath }) => ({ id, label, appId, status, error, startTime, _destPath }));
    localStorage.setItem(DL_HISTORY_KEY, JSON.stringify(slim));
  } catch { }
}

function queueAdd(label, appId) {
  const item = { id: ++dlIdCounter, label, appId, status: "pending", progress: 0, error: null, startTime: Date.now() };
  dlQueue.items.push(item);
  syncNavBadges();
  tellQueue(item);
  return item;
}
function tellQueue(item) {
  const busy = item.status === "downloading" || item.status === "installing";
  activity({
    id: `lt:${item.id}`, kind: "down", title: item.label,
    state: item.status === "done" ? "done" : item.status === "error" ? (item.error === "Отменено" ? "gone" : "error") : busy ? "run" : "wait",
    pct: item.status === "downloading" && item.progress > 0 ? item.progress : undefined,
    note: item.error || (item.status === "installing" ? "Устанавливаю" : [item.sub, item.speed ? `${fmtSize(item.speed)}/с` : ""].filter(Boolean).join(" · ")),
    stop: () => queueCancel(item.id), stopText: "Отменить",
  });
}
function tellTranslation(key, st) {
  const id = `tl:${key}`;
  if (st.running) {
    const step = { extracting: "Достаю строки из игры", glossary: "Собираю имена", finalizing: "Записываю перевод" }[st.phase];
    activity({
      id, kind: "tl", title: tlTitle(key), state: "run",
      pct: !step && st.total ? st.translated / st.total * 100 : undefined,
      note: step || `${Number(st.translated).toLocaleString("ru-RU")} из ${Number(st.total).toLocaleString("ru-RU")} строк${st.eta_sec ? ` · ещё ${fmtTlEta(st.eta_sec)}` : ""}`,
      stop: () => invoke("lt_renpy_tl_cancel", tlTarget(key)).catch(() => {}), stopText: "Пауза",
    });
  } else activity({ id, state: st.phase === "done" ? "done" : st.phase === "error" ? "error" : "gone", result: "Переведено", note: st.error || "" });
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
  tellQueue(item);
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
  const item = dlQueue.items.find(i => i.id === id);
  if (!item) return;
  if (item.status === "pending") {
    item._cancel?.();
    queueDone(item, false, "Отменено");
    return;
  }
  if (item._ddmAppId) {
    invoke("lt_depot_downloader_cancel", { appId: item._ddmAppId }).catch(() => {});
  } else if (item._url) {
    invoke("lt_download_cancel", { url: item._url }).catch(() => {});
  }
}
function queueMove(id, dir) {
  const idx = dlQueue.items.findIndex(i => i.id === id);
  const to = idx + dir;
  if (idx < 0 || to < 0 || to >= dlQueue.items.length) return;
  if (dlQueue.items[to].status !== "pending" || dlQueue.items[idx].status !== "pending") return;
  [dlQueue.items[idx], dlQueue.items[to]] = [dlQueue.items[to], dlQueue.items[idx]];
  if (currentPage === "downloads") renderPage("downloads");
}
async function confirmOverwriteWithDiff(appId, filePath) {
  if (!appId || !installedList.some(i => i.app_id === appId)) return { ok: true, keepPins: false };
  let diff = null;
  let oldHasPins = false;
  try {
    const [oldText, newText] = await Promise.all([
      invoke("lt_read_lua", { appId }),
      filePath ? invoke("lt_read_lua_file", { path: filePath }) : Promise.resolve(""),
    ]);
    if (oldText && newText) {
      const oldLua = parseLua(oldText, appId);
      const newLua = parseLua(newText, appId);
      oldHasPins = oldLua.hasActivePins;
      diff = diffLua(oldLua, newLua);
    }
  } catch { }
  return new Promise(resolve => {
    const wrap = document.createElement("div");
    wrap.className = "lt-confirm-overlay";
    const rows = [];
    if (diff) {
      for (const e of diff.added) rows.push(`<tr class="lt-diff-add"><td>+</td><td>${e.id}</td><td>${esc(e.comment || (e.hasKey ? "Депо" : "DLC"))}</td><td>${esc(e.manifestId || e.commentedManifestId || "—")}</td></tr>`);
      for (const c of diff.changed) rows.push(`<tr class="lt-diff-chg"><td>~</td><td>${c.id}</td><td>${esc(c.comment || "Депо")}</td><td><code>${esc(c.oldMf || "—")}</code> → <code>${esc(c.newMf || "—")}</code></td></tr>`);
      for (const e of diff.removed) rows.push(`<tr class="lt-diff-rem"><td>−</td><td>${e.id}</td><td>${esc(e.comment || (e.hasKey ? "Депо" : "DLC"))}</td><td>${esc(e.manifestId || e.commentedManifestId || "—")}</td></tr>`);
    }
    const diffHtml = diff
      ? (rows.length
        ? `<div class="lt-diff-box"><table class="lt-table"><thead><tr><th></th><th>ID</th><th>Элемент</th><th>Манифест</th></tr></thead><tbody>${rows.join("")}</tbody></table></div>`
        : '<p class="lt-muted">Состав депо и манифестов не изменился.</p>')
      : "";
    wrap.innerHTML = `<div class="lt-confirm-box lt-diff-modal">
      <h3>Заменить lua для ${esc(gameName(appId))}?</h3>
      <p class="lt-muted">Текущий файл сохранится в пресетах (auto).</p>
      ${diffHtml}
      ${oldHasPins ? '<label class="lt-info-row u-mt8"><input type="checkbox" id="lt-diff-keep-pins" checked> Сохранить текущие закреплённые манифесты (pins)</label>' : ""}
      <div class="lt-confirm-actions u-mt12">
        <button class="lt-btn" data-d="no">Отмена</button>
        <button class="lt-btn lt-btn-primary" data-d="yes">Заменить</button>
      </div>
    </div>`;
    const finish = ok => {
      const keepPins = !!wrap.querySelector("#lt-diff-keep-pins")?.checked;
      wrap.remove();
      resolve({ ok, keepPins });
    };
    wrap.querySelector('[data-d="no"]').addEventListener("click", () => finish(false));
    wrap.querySelector('[data-d="yes"]').addEventListener("click", () => finish(true));
    wrap.addEventListener("click", e => { if (e.target === wrap) finish(false); });
    document.body.appendChild(wrap);
  });
}

function queueStatus(item, status, progress) {
  item.status = status;
  if (progress != null) item.progress = progress;
  tellQueue(item);
  if (currentPage === "downloads") renderPage("downloads");
}



const askedNames = new Map();
let namesSync = null;
let nonGameLoad = null;
function gameName(appId) { return gameNames[appId] || String(appId); }

async function ensureNames(ids) {
  const list = [...new Set((ids || []).map(Number))].filter(id => id > 0 && !gameNames[id]);
  const fresh = list.filter(id => !askedNames.has(id));
  if (fresh.length) {
    const job = invoke("lt_game_names", { ids: fresh }).then(
      names => { for (const [id, name] of Object.entries(names)) gameNames[id] = name; },
      () => { for (const id of fresh) askedNames.delete(id); });
    for (const id of fresh) askedNames.set(id, job);
  }
  await Promise.all(list.map(id => askedNames.get(id)));
  return list.some(id => gameNames[id]);
}

async function fetchInstalled() {
  const list = await invoke("lt_list_installed");
  await ensureNames(list.map(i => i.app_id));
  return list;
}

function loadNonGames() {
  return nonGameLoad ||= invoke("lt_non_game_appids")
    .then(ids => { for (const id of ids) hardwareAppIds.add(id); return ids.length > 0; })
    .catch(() => { nonGameLoad = null; return false; });
}

async function loadGameNames() {
  const first = !nonGameLoad;
  const redraw = () => { if (["home", "builds", "manage"].includes(currentPage)) renderPage(currentPage); };
  const [named, filtered] = await Promise.all([ensureNames(installedList.map(i => i.app_id)), loadNonGames()]);
  if (named || (first && filtered)) redraw();
  namesSync ||= invoke("lt_gamelist_sync").then(async r => {
    if (!r?.updated) return;
    for (const id of [...askedNames.keys()]) if (!gameNames[id]) askedNames.delete(id);
    nonGameLoad = null;
    const [more, ids] = await Promise.all([ensureNames(installedList.map(i => i.app_id)), loadNonGames()]);
    if (more || (ids && !filtered)) redraw();
  }).catch(() => { namesSync = null; });
}


export function openDetailFromDeepLink(appId, kind) {
  if (kind === "fix") { openFixDetail(appId); return; }
  if (kind === "game" || kind === "install") openDetail(appId);
}

export async function loadLuatools() {
  const body = $("#luatools-body");
  if (!body) return;
  if (!body.querySelector(".lt-shell")) {
    body.innerHTML = shell();
  }
  if (!loaded) {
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

  body.addEventListener("paste", e => {
    if (!body.querySelector(".lt-drop-zone")) return;
    const ae = document.activeElement;
    if (ae && (ae.tagName === "INPUT" || ae.tagName === "TEXTAREA" || ae.isContentEditable)) return;
    const text = e.clipboardData?.getData("text/plain") || "";
    if (!text.trim()) return;
    const parsed = parsePasteText(text);
    if (!parsed.pairs.length && !parsed.appIds.size) return;
    e.preventDefault();
    handlePastedText(text, parsed);
  });
}

function parsePasteText(text) {
  const out = { appIds: new Set(), pairs: [] };
  if (!text) return out;
  const urlRe = /(?:store\.steampowered\.com\/app|steamdb\.info\/app)\/(\d+)/g;
  let m;
  while ((m = urlRe.exec(text))) out.appIds.add(parseInt(m[1], 10));
  for (const raw of text.split(/[\r\n,;]+/)) {
    const line = raw.trim();
    if (!line) continue;
    const pair = line.match(/^(\d{3,10})\s*[:_\s\/]\s*(\d{10,25})$/);
    if (pair) { out.pairs.push({ depot: parseInt(pair[1], 10), gid: pair[2] }); continue; }
    const id = line.match(/^(\d{3,10})$/);
    if (id) out.appIds.add(parseInt(id[1], 10));
  }
  return out;
}

async function handlePastedText(text, preParsed = null) {
  const parsed = preParsed || parsePasteText(text);
  if (parsed.pairs.length) {
    for (const p of parsed.pairs) {
      try {
        await invoke("lt_install_manifest_pair", {
          appId: 0, depotId: p.depot, manifestGid: p.gid,
          token: ltSession()?.access_token || "", cacheHeaders: clientHeaders(),
        });
        toast(`Манифест ${p.depot}_${p.gid} установлен`, "ok");
      } catch (e) { toast(`${p.depot}: ${errMsg(e)}`, "error"); }
    }
    return true;
  }
  const ids = [...parsed.appIds];
  if (ids.length === 1) { openDetail(ids[0]); return true; }
  if (ids.length > 1) {
    const ok = await confirmAction(`Открыть ${ids.length} игр подряд?`, "Да", "Нет");
    if (!ok) return true;
    for (const id of ids.slice(0, 20)) {
      try { await handleStoreAdd(id); } catch { }
    }
    return true;
  }
  return false;
}

async function installPaths(paths, body) {
  const validExt = /\.(lua|manifest|zip|st|vdf|ini)$/i;
  {
    const files = paths.filter(p => validExt.test(p));
    if (!files.length) { toast("Нужен файл .lua, .manifest, .zip, .st, .vdf или .ini", "warn"); return; }
    for (const path of files) {
      const name = path.split(/[\\/]/).pop();
      const appIdMatch = name.match(/^(\d+)[._]/);
      const appId = appIdMatch ? parseInt(appIdMatch[1], 10) : 0;
      const ov = await confirmOverwriteWithDiff(appId, path);
      if (!ov.ok) continue;
      try {
        await invoke("lt_install_file", { path, appId, autoUpdate: false, keepPins: ov.keepPins });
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
  let dlRenderTimer = null;
  const scheduleDownloadsRender = () => {
    if (currentPage !== "downloads" || dlRenderTimer) return;
    dlRenderTimer = setTimeout(() => {
      dlRenderTimer = null;
      if (currentPage === "downloads") renderPage("downloads");
    }, 250);
  };
  listen("lt-open-lua-file", ev => {
    const p = typeof ev.payload === "string" ? ev.payload : "";
    if (p) installPaths([p], body);
  });
  listen("lt-store-add", ev => handleStoreAdd(Number(ev.payload)));
  listen("lt-download-progress", ev => {
    const { url, percent, downloaded, total, speed } = ev.payload || {};
    const active = dlQueue.items.find(i => i._url === url);
    if (active) {
      active.progress = percent;
      if (downloaded != null) active.downloaded = downloaded;
      if (total != null) active.total = total;
      if (speed != null) active.speed = speed;
      tellQueue(active);
      scheduleDownloadsRender();
    }
  });
  listen("lt-ddm-progress", ev => {
    const { app_id, depot_id, percent, index, total } = ev.payload || {};
    const active = dlQueue.items.find(i => i._ddmAppId === app_id);
    if (active) {
      active.progress = percent ?? active.progress;
      active.sub = `Депо ${depot_id} (${index}/${total})`;
      tellQueue(active);
      scheduleDownloadsRender();
    }
  });
  listen("renpy-tl-progress", ev => {
    const p = ev.payload || {};
    if (p.key && p.state) {
      renpyTlProgress.set(p.key, p.state);
      tellTranslation(p.key, p.state);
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
  invoke("lt_applied_fixes_list").then(ids => { appliedFixes = new Set(ids || []); }).catch(() => {});
  invoke("lt_launch_overrides_check").then(rows => {
    driftedLaunch = (rows || []).filter(r => r.drifted);
    if (currentPage === "home") {
      const box = body.querySelector("#lt-home-drift");
      if (box && driftedLaunch.length) {
        box.innerHTML = `${HOME_ICONS.warn}<span>Steam сбросил параметры запуска у ${driftedLaunch.length} ${plural(driftedLaunch.length, "игры", "игр", "игр")} (восстановить)</span>`;
        box.hidden = false;
      }
    }
  }).catch(() => {});
  if (ltIsLoggedIn()) ltSupporterStatus().then(s => { supporterInfo = s; updateAuthUI(); }).catch(() => {});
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
      const sup = supporterInfo?.is_supporter || supporterInfo?.supporter ? ' <span class="lt-badge lt-badge-ok">Supporter</span>' : "";
      el.innerHTML = ltIsLoggedIn()
        ? `<span>Выполнен вход${who ? ` как ${esc(who)}` : ""}${sup}</span><button id="lt-logout-btn" class="lt-btn lt-btn-sm lt-hi-action">Выйти</button>`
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
        ${pluginStatus?.installed ? '✅' : '⚠'} Плагин ${pluginStatus?.installed ? `(${esc(pluginStatus.mode)})` : 'не установлен'}
      </div>
    </div>
    ${!pluginStatus?.installed ? '<p>Перейдите в раздел <strong>Режим</strong>, чтобы установить плагин автоматически.</p>' : ''}
    <div class="lt-section u-mt16"><h3>Настройки</h3>
      <div class="lt-settings-list">
        <label class="lt-info-row"><input type="checkbox" id="lt-ob-hw" ${ltConfig.filter_hardware !== false ? "checked" : ""}> Скрывать железо/софт в поиске</label>
        <label class="lt-info-row"><input type="checkbox" id="lt-ob-doh" ${ltConfig.use_doh ? "checked" : ""}> DNS-over-HTTPS (если lua.tools или GitHub не открываются)</label>
      </div>
      <div class="lt-row-gap u-mt10">${ltIsLoggedIn() ? '<span class="lt-ok">Вход в lua.tools выполнен</span>' : '<button class="lt-btn" id="lt-login-btn">Войти в lua.tools</button><button class="lt-btn" id="lt-code-btn">Код от бота</button>'}</div>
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
  try { installedList = await fetchInstalled(); } catch { installedList = []; }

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

    const bSearch = el.querySelector("#lt-builds-search");
    bSearch?.addEventListener("input", e => {
      const pos = e.target.selectionStart ?? e.target.value.length;
      filter = e.target.value;
      page = 0;
      render();
      const next = el.querySelector("#lt-builds-search");
      if (next) { next.focus(); next.setSelectionRange(pos, pos); }
    });
    el.querySelector("#lt-builds-prev")?.addEventListener("click", () => { page--; render(); });
    el.querySelector("#lt-builds-next")?.addEventListener("click", () => { page++; render(); });
  };
  render();
}


async function renderHome(el) {
  const ps = pluginStatus;
  const ver = ps?.version ? ` · v${esc(String(ps.version).replace(/^v/i, ""))}` : "";
  const upd = modeUpdate();
  el.innerHTML = `
    <div class="lt-home-head">
      <h2 class="lt-page-title">Добро пожаловать в LuaProject <span class="lt-beta">Beta</span></h2>
      <button class="lt-btn lt-btn-sm lt-btn-ghost lt-home-refresh" id="lt-home-refresh" title="Перечитать Steam, плагин и список игр">${UI_ICONS.refresh} Обновить</button>
    </div>
    <div class="lt-hst">
      <button class="lt-hst-cell" data-page="manage" title="Открыть «Управление»">
        <span class="lt-hst-ic">${UI_ICONS.manage}</span>
        <span class="lt-hst-text"><span class="lt-hst-label">Lua на борту</span><span class="lt-hst-val">${installedList.length}</span></span>
        <span class="lt-hst-go">${UI_ICONS.chevR}</span>
      </button>
      <button class="lt-hst-cell ${ps?.installed ? "is-ok" : "is-warn"}" data-page="${ps?.installed ? "plugin" : "mode"}" title="${ps?.installed ? "Открыть «Плагин»" : "Выбрать режим и установить плагин"}">
        <span class="lt-hst-ic">${UI_ICONS.puzzle}</span>
        <span class="lt-hst-text"><span class="lt-hst-label">Плагин</span><span class="lt-hst-val">${ps?.installed ? `Установлен${ver}` : "Не установлен"}</span></span>
        ${ps?.installed ? "" : '<span class="lt-hst-cta">Установить</span>'}
        <span class="lt-hst-go">${UI_ICONS.chevR}</span>
      </button>
      <button class="lt-hst-cell ${upd ? "is-warn" : ""}" data-page="mode" title="Открыть «Режим»">
        <span class="lt-hst-ic">${HOME_ICONS.mode}</span>
        <span class="lt-hst-text"><span class="lt-hst-label">${upd ? `Режим · есть ${esc(upd.latest)}` : "Режим"}</span><span class="lt-hst-val">${ps?.mode ? esc(ps.mode) : "Не выбран"}</span></span>
        <span class="lt-hst-go">${UI_ICONS.chevR}</span>
      </button>
      <div class="lt-hst-cell ${steamInfo?.path ? "is-ok" : "is-bad"}">
        <span class="lt-hst-ic">${HOME_ICONS.steam}</span>
        <span class="lt-hst-text"><span class="lt-hst-label">Steam</span>${steamInfo?.path
          ? `<span class="lt-hst-val" title="${esc(steamInfo.path)}">${esc(steamInfo.path)}</span>`
          : '<span class="lt-hst-val">Не найден</span>'}</span>
        ${steamInfo?.path ? `<span class="lt-hst-acts">
          <button class="lt-hst-act" data-home="folder" title="Открыть папку Steam" aria-label="Открыть папку Steam">${HOME_ICONS.folder}</button>
          <button class="lt-hst-act" data-home="restart" title="Перезапустить Steam: он перечитает lua при запуске" aria-label="Перезапустить Steam">${UI_ICONS.refresh}</button>
        </span>` : ""}
      </div>
    </div>
    <div class="lt-hi">
      ${steamInfo?.running && !ps?.installed ? `<div class="lt-hi-row lt-hi-warn">${HOME_ICONS.warn}<span>Steam запущен, установка плагина его перезапустит</span></div>` : ""}
      <button class="lt-hi-row lt-hi-warn lt-hi-link" id="lt-home-outdated" data-page="manage" hidden></button>
      <button class="lt-hi-row lt-hi-warn lt-hi-link" id="lt-home-drift" ${driftedLaunch.length ? "" : "hidden"}>${HOME_ICONS.warn}<span>Steam сбросил параметры запуска у ${driftedLaunch.length} ${plural(driftedLaunch.length, "игры", "игр", "игр")} (восстановить)</span></button>
      ${ltIsLoggedIn() ? "" : `<div class="lt-hi-row">${HOME_ICONS.user}<span>Вход в lua.tools не выполнен, без него недоступен основной источник</span><button class="lt-btn lt-btn-sm lt-hi-action" id="lt-login-btn">Войти</button></div>`}
    </div>
    <div class="lt-drop-zone lt-hd lt-hdrop" id="lt-drop-home">
      <span class="lt-hdrop-ic">${HOME_ICONS.drop}</span>
      <div class="lt-hdrop-text">
        <strong>Перетащите файлы, ссылку или AppID</strong>
        <span>.lua, .manifest, .zip, .st, .vdf, cream_api.ini, ссылка SteamDB или магазина Steam, пара depot:gid</span>
        <span>Скопированное можно вставить через <kbd>Ctrl</kbd> <kbd>V</kbd></span>
      </div>
      <div class="lt-hdrop-acts">
        <button class="lt-btn lt-btn-sm lt-btn-primary" id="lt-browse-files">${HOME_ICONS.folder} Обзор файлов…</button>
        <button class="lt-btn lt-btn-sm" id="lt-pair-add" title="Ввести depot_id и manifest_gid вручную">${UI_ICONS.plus} Depot + GID</button>
        ${installedList.length ? `<button class="lt-btn lt-btn-sm" id="lt-bulk-fetch" title="Проверить все установленные lua и догрузить недостающие манифесты">${UI_ICONS.download} Догрузить манифесты</button>` : ""}
      </div>
    </div>
    <section class="lt-section"><div class="lt-section-head"><h3>Недавно добавленные</h3>${installedList.length > 8 ? `<button class="lt-link-btn" data-page="manage">Все ${installedList.length} ${UI_ICONS.chevR}</button>` : ""}</div><div class="lt-grid lt-grid-recent" id="lt-recent-grid"></div></section>
    <section class="lt-section"><h3>Популярное и новинки</h3><div class="lt-grid lt-grid-featured" id="lt-featured-grid">${'<span class="lt-skeleton lt-skeleton-tile"></span>'.repeat(10)}</div></section>`;
  el.querySelector("#lt-browse-files")?.addEventListener("click", e => withBusy(e.currentTarget, async () => {
    try {
      const paths = await pickInputFiles({ multiple: true, filters: [{ name: "LuaProject", extensions: ["lua", "manifest", "zip", "st", "vdf", "ini"] }] });
      if (paths?.length) await installPaths(paths, $("#luatools-body"));
    } catch (err) { toast(errMsg(err), "error"); }
  }));
  el.querySelector("#lt-pair-add")?.addEventListener("click", () => openManifestPairDialog());
  el.querySelector("#lt-bulk-fetch")?.addEventListener("click", e => withBusy(e.currentTarget, bulkFetchAllManifests));
  el.querySelector("#lt-home-refresh")?.addEventListener("click", e => withBusy(e.currentTarget, async () => {
    try { steamInfo = await invoke("lt_steam_info"); } catch { steamInfo = null; }
    try { pluginStatus = await invoke("lt_plugin_status"); } catch { pluginStatus = null; }
    try { installedList = await fetchInstalled(); } catch { installedList = []; }
    if (currentPage === "home") await renderHome(el);
    toast("Обновлено", "ok");
  }));
  el.querySelector('[data-home="folder"]')?.addEventListener("click", () => revealInFolder(steamInfo.path).catch(err => toast(errMsg(err), "error")));
  el.querySelector('[data-home="restart"]')?.addEventListener("click", () => doRestartSteam());
  el.querySelector("#lt-home-drift")?.addEventListener("click", e => withBusy(e.currentTarget, async () => {
    let ok = 0;
    for (const r of driftedLaunch) {
      try { await invoke("lt_set_launch_options", { appId: r.app_id, value: r.saved }); ok++; } catch { }
    }
    driftedLaunch = [];
    toast(`Восстановлено параметров запуска: ${ok}`, "ok");
    if (currentPage === "home") renderHome(el);
  }));
  updateAuthUI();
  renderRecentCards();
  loadFeaturedStrip();
  let games = 0, depots = 0;
  forEachOutdated(installedList.map(i => i.app_id), (id, list) => {
    if (!list.length) return;
    games++; depots += list.length;
    const row = el.querySelector("#lt-home-outdated");
    if (!row) return;
    row.innerHTML = `${HOME_ICONS.warn}<span>Устаревшие манифесты: ${games} ${games === 1 ? "игра" : games < 5 ? "игры" : "игр"} (${depots} депо закреплены на старой версии). Открыть «Управление»</span>`;
    row.hidden = false;
  });
}

function renderRecentCards() {
  const grid = $("#lt-recent-grid");
  if (!grid) return;
  const addTile = installedList.length < 4 ? `
    <button class="lt-card lt-card-add" data-page="add">
      <span class="lt-card-add-ic">${UI_ICONS.plus}</span>
      <span class="lt-card-info"><span class="lt-card-name">${installedList.length ? "Добавить ещё" : "Добавить первую игру"}</span><span class="lt-card-date">Поиск по названию или AppID</span></span>
    </button>` : "";
  grid.innerHTML = installedList.slice(0, 8).map(i => `
    <button class="lt-card" data-appid="${i.app_id}">
      <img data-lt-img="${i.app_id}" src="${esc(steamHeader(i.app_id))}" alt="" loading="lazy">
      <span class="lt-card-info"><span class="lt-card-name">${esc(gameName(i.app_id))}</span><span class="lt-card-date">${i.app_id} · ${fmtDate(i.modified)}</span></span>
    </button>`).join("") + addTile;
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
    const { topSellers, newReleases } = await ltFeatured();
    const top = dropHardware(topSellers).slice(0, 10);
    const fresh = dropHardware(newReleases).filter(i => !top.some(t => t.appId === i.appId)).map(i => ({ ...i, fresh: true }));
    const items = [...top, ...fresh].slice(0, 10);
    if (!items.length) { grid.innerHTML = '<div class="lt-empty">Steam не отдал подборку, попробуйте «Обновить»</div>'; return; }
    grid.innerHTML = items.map(i => `
      <button class="lt-card lt-card-featured" data-appid="${i.appId}">
        <span class="lt-cf-img"><img src="${esc(i.image)}" data-lt-img="${i.appId}" alt="" loading="lazy"><span class="lt-cf-cta">${UI_ICONS.plus} Подробнее и добавить</span></span>
        <span class="lt-card-info"><span class="lt-card-name" title="${esc(i.name)}">${esc(i.name)}</span><span class="lt-cf-meta">${i.fresh ? "Новинка" : "Лидер продаж"}${i.discount ? `<span class="lt-cf-off">-${i.discount}%</span>` : ""}</span></span>
      </button>`).join("");
  } catch { grid.innerHTML = ''; }
}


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

function emptyHtml({ icon, title, text = "", action = "" }) {
  return `<div class="lt-blank"><span class="lt-hst-ic">${icon}</span><div class="lt-blank-text"><strong>${title}</strong>${text ? `<span>${text}</span>` : ""}</div>${action}</div>`;
}

function dropZoneHtml() {
  return `<div class="lt-drop-zone lt-hd">
    <span class="lt-hd-icon">${HOME_ICONS.drop}</span>
    <div class="lt-hd-text">
      <strong>Перетащите сюда файлы .lua, .manifest, .zip, .st, .vdf или cream_api.ini</strong>
      <span class="lt-muted">…или перетащите сюда ссылку SteamDB / магазина Steam, чтобы добавить эту игру.</span>
      <button class="lt-btn lt-btn-sm lt-hd-browse" data-browse-files>${HOME_ICONS.folder} Обзор файлов…</button>
    </div>
  </div>`;
}
function bindBrowse(el) {
  el.querySelectorAll("[data-browse-files]").forEach(b => b.addEventListener("click", () => withBusy(b, async () => {
    try {
      const paths = await pickInputFiles({ multiple: true, filters: [{ name: "LuaProject", extensions: ["lua", "manifest", "zip", "st", "vdf", "ini"] }] });
      if (paths?.length) await installPaths(paths, $("#luatools-body"));
    } catch (err) { toast(errMsg(err), "error"); }
  })));
}


function renderAdd(el) {
  el.innerHTML = `<div class="lt-narrow">
    <h2 class="lt-page-title lt-title-tight">Добавить игру</h2>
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
const MANAGE_SORT_LABELS = { added: "Сначала новые", name: "По названию", appid: "По App ID", size: "По размеру на диске" };
const MANAGE_SORTS = Object.keys(MANAGE_SORT_LABELS);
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
  if (appliedFixes.has(appId)) tags.push('<span class="lt-gc-tag is-warn" title="Применён Denuvo-фикс">Фикс</span>');
  if (g?.renpy === 2) tags.push('<span class="lt-gc-tag is-violet" title="Мод подсказок к выборам включён">Подсказки</span>');
  else if (g?.renpy === 1) tags.push(`<span class="lt-gc-tag" title="Ren'Py-игра: можно включить подсказки к выборам">Ren'Py</span>`);
  return tags.join("");
}

async function renderManage(el) {
  const [inst, lib] = await Promise.all([
    fetchInstalled().catch(() => []),
    invoke("lt_scan_library").catch(() => null),
  ]);
  installedList = inst;
  if (lib) manageLib = new Map(lib.map(g => [g.app_id, g]));
  const ms = manageState;
  ms.sel = new Set([...ms.sel].filter(id => installedList.some(i => i.app_id === id)));
  el.innerHTML = `<div class="lt-head">
      <div>
        <h2 class="lt-page-title lt-title-tight">Управление</h2>
        <p class="lt-page-sub" id="lt-manage-disk"></p>
      </div>
      <div class="lt-head-actions">
        <button class="lt-btn lt-btn-ghost" id="lt-manage-upd-all" hidden>${UI_ICONS.refresh} Обновить все устаревшие</button>
        <button class="lt-btn lt-btn-ghost ${ms.selecting ? "is-active" : ""}" id="lt-manage-select">${UI_ICONS.check} ${ms.selecting ? "Готово" : "Выбрать"}</button>
        <button class="lt-btn lt-btn-ghost" id="lt-manage-refresh">${UI_ICONS.refresh} Обновить</button>
      </div>
    </div>
    <div class="lt-toolbar">
      <label class="lt-search lt-grow">${UI_ICONS.search}<input type="text" id="lt-manage-search" placeholder="Поиск по имени или App ID…" value="${esc(ms.q)}"></label>
      <label class="lt-btn lt-btn-ghost lt-filter-btn">${UI_ICONS.filter} <span id="lt-manage-sort-label">${MANAGE_SORT_LABELS[ms.sort]}</span>
        <select id="lt-manage-sort" class="lt-filter-select">
          ${MANAGE_SORTS.map(s => `<option value="${s}" ${ms.sort === s ? "selected" : ""}>${MANAGE_SORT_LABELS[s]}</option>`).join("")}
        </select>
      </label>
    </div>
    <div class="lt-manage-sum">
      <div class="lt-chips" id="lt-manage-filters"></div>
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
    el.querySelector("#lt-manage-disk").textContent = `${installedList.length} ${plural(installedList.length, "игра", "игры", "игр")} с lua${bytes ? ` · ${fmtSize(bytes)} на диске` : ""}`;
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
    const addTile = installedList.length < 5 && !q && ms.filter === "all" && !ms.selecting
      ? `<button class="lt-gc lt-gc-add" data-page="add"><span class="lt-hst-ic">${UI_ICONS.plus}</span><strong>Добавить игру</strong><span>Поиск или свой файл</span></button>` : "";
    const emptyText = q ? "Ничего не нашлось"
      : { outdated: "Устаревших нет, всё актуально", missing: "Все игры скачаны в Steam", disk: "Ни одна игра пока не скачана в Steam", renpy: "Ren'Py-игр среди скачанных нет" }[ms.filter] || "Ничего не нашлось";
    grid.innerHTML = list.length
      ? `<div class="lt-gc-grid ${ms.selecting ? "is-selecting" : ""}">${slice.map(i => gameCardHtml({
        appId: i.app_id, name: gameName(i.app_id),
        sub: `<span title="App ID">${i.app_id}</span> · <span title="Дата добавления">${fmtDate(i.modified)}</span>`, tags: manageTags(i.app_id),
      }).replace('<button class="lt-gc"', `<button class="lt-gc ${ms.sel.has(i.app_id) ? "is-selected" : ""}"`)).join("")}${addTile}</div>`
      : !installedList.length
        ? emptyHtml({ icon: UI_ICONS.manage, title: "Пока нет ни одной игры с lua", text: "Найдите игру по названию или App ID либо перетащите сюда lua-файл", action: `<button class="lt-btn lt-btn-primary" data-page="add">${UI_ICONS.plus} Добавить игру</button>` })
        : emptyHtml({ icon: UI_ICONS.search, title: emptyText, action: '<button class="lt-btn" data-manage-reset>Показать все</button>' });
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
    if (e.target.closest("[data-manage-reset]")) {
      ms.q = ""; ms.filter = "all"; ms.page = 0;
      el.querySelector("#lt-manage-search").value = "";
      saveManageView();
      draw();
      return;
    }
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
  el.querySelector("#lt-manage-sort").addEventListener("change", e => { ms.sort = e.target.value; el.querySelector("#lt-manage-sort-label").textContent = MANAGE_SORT_LABELS[ms.sort]; saveManageView(); draw(); });
  el.querySelector("#lt-manage-refresh").addEventListener("click", e => withBusy(e.currentTarget, () => { outdatedCache.clear(); return renderManage(el); }));
}


const toolsState = { appId: null, q: "", page: 0, perPage: 10, tab: "depots", depotQ: "", preset: "" };

async function renderTools(el) {
  try { installedList = await fetchInstalled(); } catch { installedList = []; }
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
      <div class="lt-tl-foot">
        <div class="lt-tl-group">
          <div class="lt-tl-group-h">Манифесты</div>
          <button class="lt-btn lt-btn-sm" id="lt-bulk-fetch-tools" title="Проверить все установленные lua и догрузить недостающие манифесты">${UI_ICONS.download} Догрузить все манифесты</button>
          <button class="lt-btn lt-btn-sm" id="lt-pins-check" title="Проверить, не отстают ли закреплённые манифесты от актуальных в Steam">${UI_ICONS.ok} Проверить закрепления</button>
          <button class="lt-btn lt-btn-sm" id="lt-pair-add-tools" title="Ввести depot_id и manifest_gid вручную">${UI_ICONS.plus} Depot + GID</button>
          <button class="lt-btn lt-btn-sm" id="lt-orphan-clean" title="Найти и удалить манифесты, не привязанные ни к одному lua">${UI_ICONS.trash} Чистка depotcache</button>
        </div>
        <div class="lt-tl-group">
          <div class="lt-tl-group-h">DLC и защиты</div>
          <button class="lt-btn lt-btn-sm" id="lt-smokeapi-open" title="Установить SmokeAPI и настроить config.json">${UI_ICONS.puzzle} SmokeAPI анлокер</button>
          <button class="lt-btn lt-btn-sm" id="lt-dlc-gen-open" title="Собрать lua со всеми DLC из магазина Steam">${UI_ICONS.tag} Генератор DLC</button>
          <button class="lt-btn lt-btn-sm" id="lt-onlinefix-open" title="Поиск Online-Fix и применение zip к игре">${UI_ICONS.wrench} Online-Fix</button>
        </div>
      </div>
    </aside>
    <section class="lt-tr" id="lt-tr"></section>
  </div>`;
  el.querySelector("#lt-bulk-fetch-tools")?.addEventListener("click", e => withBusy(e.currentTarget, bulkFetchAllManifests));
  el.querySelector("#lt-pair-add-tools")?.addEventListener("click", () => openManifestPairDialog());
  el.querySelector("#lt-orphan-clean")?.addEventListener("click", e => withBusy(e.currentTarget, openOrphanCleanupDialog));
  el.querySelector("#lt-smokeapi-open")?.addEventListener("click", () => openSmokeApiDialog(toolsState.appId));
  el.querySelector("#lt-dlc-gen-open")?.addEventListener("click", () => openDlcGeneratorDialog(toolsState.appId));
  el.querySelector("#lt-onlinefix-open")?.addEventListener("click", () => openOnlineFixDialog(toolsState.appId));
  el.querySelector("#lt-pins-check")?.addEventListener("click", e => withBusy(e.currentTarget, openPinsCheckDialog));

  const drawList = () => {
    const q = toolsState.q.toLowerCase();
    const list = q ? installedList.filter(i => String(i.app_id).includes(q) || gameName(i.app_id).toLowerCase().includes(q)) : installedList;
    const pages = Math.max(1, Math.ceil(list.length / toolsState.perPage));
    toolsState.page = Math.min(toolsState.page, pages - 1);
    const slice = list.slice(toolsState.page * toolsState.perPage, (toolsState.page + 1) * toolsState.perPage);
    el.querySelector("#lt-tl-list").innerHTML = slice.map(i => `<button class="lt-tl-item ${i.app_id === toolsState.appId ? "is-active" : ""}" data-tl-app="${i.app_id}">
        <img data-lt-img="${i.app_id}" src="${esc(steamHeader(i.app_id))}" alt="" loading="lazy">
        <span><span class="lt-tl-name">${esc(gameName(i.app_id))}</span><span class="lt-tl-sub">${i.app_id}</span></span>
      </button>`).join("") || '<div class="lt-empty">Ничего не нашлось</div>';
    el.querySelectorAll("[data-tl-app]").forEach(b => b.addEventListener("click", () => {
      toolsState.appId = parseInt(b.dataset.tlApp, 10); toolsState.preset = ""; toolsState.depotQ = ""; ddmSelected.clear();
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
        <button class="lt-tab ${toolsState.tab === "trainer" ? "is-active" : ""}" data-tab="trainer">Трейнер</button>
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
      const renderAch = (list, editable = false) => {
        const total = list.length;
        if (!total) { body.innerHTML = '<div class="lt-empty">У этой игры нет достижений.</div>'; return; }
        const orig = new Map(list.map(a => [`${a.statId}:${a.bit}`, a.got]));
        const dirty = () => list.some(a => orig.get(`${a.statId}:${a.bit}`) !== a.got);
        let q = "";
        const redraw = () => {
          const done = list.filter(a => a.got).length;
          const changed = editable && dirty();
          body.innerHTML = `<div class="lt-ach-head">
              <div class="lt-ach-sum"><strong>${done}</strong> из ${total} получено
                <div class="lt-usage-bar"><div class="lt-usage-fill" style="width:${Math.round(done / total * 100)}%"></div></div></div>
              ${editable ? `<div class="lt-row-gap">
                <button class="lt-btn lt-btn-sm lt-btn-ghost" id="lt-ach-all">Открыть все</button>
                <button class="lt-btn lt-btn-sm lt-btn-ghost" id="lt-ach-none">Сбросить все</button>
                <button class="lt-btn lt-btn-sm lt-btn-primary" id="lt-ach-save" ${changed ? "" : "disabled"}>Сохранить</button>
                ${changed ? '<button class="lt-btn lt-btn-sm lt-btn-ghost" id="lt-ach-revert">Отмена</button>' : ""}
              </div>` : '<span class="lt-muted lt-ach-note">Только просмотр (данные из профиля Steam)</span>'}
            </div>
            <label class="lt-search">${UI_ICONS.search}<input type="text" id="lt-ach-search" placeholder="Поиск достижений" value="${esc(q)}"></label>
            <div id="lt-ach-list"></div>`;
          const drawList = () => {
            const ql = q.toLowerCase();
            const rows = list.filter(a => !ql || a.name.toLowerCase().includes(ql) || a.desc.toLowerCase().includes(ql));
            body.querySelector("#lt-ach-list").innerHTML = rows.length ? rows.map(a => `<div class="lt-ach ${a.got ? "is-got" : ""}">
                <img class="lt-ach-icon" src="${esc(iconUrl(a.icon))}" alt="" loading="lazy">
                <div class="lt-ach-main">
                  <div class="lt-ach-name">${esc(a.name)}</div>
                  ${a.desc ? `<div class="lt-ach-desc">${esc(a.desc)}</div>` : ""}
                  <div class="lt-ach-meta">${a.hidden ? '<span class="lt-ach-hidden">Скрытое достижение</span>' : ""}${a.got ? `<span>Получено ${a.time ? esc(new Date(a.time * 1000).toLocaleString([], { dateStyle: "short", timeStyle: "short" })) : ""}</span>` : ""}</div>
                </div>
                ${editable
                  ? `<button class="lt-switch ${a.got ? "is-on" : ""}" data-ach-key="${esc(a.statId)}:${a.bit}" aria-label="Переключить"></button>`
                  : `<span class="lt-switch ${a.got ? "is-on" : ""} is-static" aria-label="${a.got ? "Получено" : "Не получено"}"></span>`}
              </div>`).join("") : '<div class="lt-empty">Ни одно достижение не подходит под поиск.</div>';
            if (editable) {
              body.querySelectorAll("[data-ach-key]").forEach(btn => btn.addEventListener("click", () => {
                const hit = list.find(x => `${x.statId}:${x.bit}` === btn.dataset.achKey);
                if (hit) { hit.got = !hit.got; redraw(); }
              }));
            }
          };
          drawList();
          const inp = body.querySelector("#lt-ach-search");
          inp.addEventListener("input", e => { q = e.target.value.trim(); drawList(); });
          body.querySelector("#lt-ach-all")?.addEventListener("click", () => { list.forEach(a => { a.got = true; }); redraw(); });
          body.querySelector("#lt-ach-none")?.addEventListener("click", () => { list.forEach(a => { a.got = false; }); redraw(); });
          body.querySelector("#lt-ach-revert")?.addEventListener("click", () => { list.forEach(a => { a.got = orig.get(`${a.statId}:${a.bit}`); }); redraw(); });
          body.querySelector("#lt-ach-save")?.addEventListener("click", e => withBusy(e.currentTarget, async () => {
            const edits = list.filter(a => orig.get(`${a.statId}:${a.bit}`) !== a.got)
              .map(a => ({ stat_id: String(a.statId), bit: a.bit, got: a.got }));
            if (!edits.length) return;
            try {
              const res = await invoke("lt_game_stats_save", { appId, achievements: edits, stats: [] });
              list.forEach(a => orig.set(`${a.statId}:${a.bit}`, a.got));
              toast(res === "saved_restart" ? "Достижения сохранены. Перезапустите Steam для применения" : "Достижения сохранены", "ok");
              redraw();
            } catch (err) { toast(errMsg(err), "error"); }
          }));
        };
        redraw();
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
              statId, bit: n,
              name: loc(d.name) || a.name, desc: loc(d.desc), hidden: String(d.hidden) === "1",
              icon: got ? d.icon : (d.icon_gray || d.icon), got, time: times[bit] || 0,
            });
          }
        }
        renderAch(list, true);
        return;
      }

      const f32 = i => { const dv = new DataView(new ArrayBuffer(4)); dv.setInt32(0, i | 0, true); return dv.getFloat32(0, true); };
      const rows = Object.entries(stats).filter(([, st]) => !st.bits && !isAchType(st.type)).map(([id, st]) => {
        const type = String(st.type).toUpperCase();
        const isFloat = type === "FLOAT" || type === "AVGRATE" || type === "2" || type === "3";
        const raw = progress[id]?.data;
        const val = raw == null ? (st.default ?? 0) : (isFloat ? f32(raw) : raw);
        return { id, isFloat, name: loc(st.display?.name) || st.name || `Stat ${id}`, api: st.name || "", val: isFloat ? Number(val).toFixed(2) : String(val), type };
      });
      if (!rows.length) { body.innerHTML = '<div class="lt-empty">У этой игры нет статистики (кроме достижений).</div>'; return; }
      body.innerHTML = `<div class="lt-row-gap u-mb8"><span class="lt-muted lt-grow">Изменения пишутся в UserGameStats (создаётся .ltbak).</span>
          <button class="lt-btn lt-btn-sm lt-btn-primary" id="lt-stats-save">Сохранить статистику</button></div>
        <table class="lt-table"><thead><tr><th>Статистика</th><th>API-имя</th><th>Тип</th><th>Значение</th></tr></thead><tbody>
        ${rows.map(r => `<tr><td>${esc(r.name)}</td><td><code>${esc(r.api)}</code></td><td>${esc(r.type)}</td>
          <td><input type="number" class="lt-input lt-stat-inp" step="${r.isFloat ? "0.01" : "1"}" data-stat-id="${esc(r.id)}" data-stat-float="${r.isFloat ? "1" : "0"}" data-stat-orig="${esc(r.val)}" value="${esc(r.val)}"></td></tr>`).join("")}
        </tbody></table>`;
      body.querySelector("#lt-stats-save")?.addEventListener("click", e => withBusy(e.currentTarget, async () => {
        const edits = [];
        body.querySelectorAll(".lt-stat-inp").forEach(inp => {
          if (inp.value === inp.dataset.statOrig) return;
          const v = Number(inp.value);
          if (!Number.isFinite(v)) return;
          edits.push({ stat_id: inp.dataset.statId, is_float: inp.dataset.statFloat === "1", value: v });
        });
        if (!edits.length) { toast("Нет изменений", "info"); return; }
        try {
          const res = await invoke("lt_game_stats_save", { appId, achievements: [], stats: edits });
          toast(res === "saved_restart" ? "Статистика сохранена. Перезапустите Steam" : "Статистика сохранена", "ok");
          drawRight();
        } catch (err) { toast(errMsg(err), "error"); }
      }));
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
          <p class="lt-muted lt-pt-note">Steam читает время в игре только при запуске${pt.steam_running ? ", поэтому он будет закрыт и открыт заново" : ""}. Перед записью делается копия localconfig.vdf.ltbak.</p>`
          : '<p class="lt-muted">Steam ещё не записал данные об этой игре. Запустите её хотя бы раз, после этого время можно будет поменять.</p>'}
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
      const allOv = await invoke("lt_launch_overrides_check").catch(() => []);
      await ensureNames(allOv.map(r => r.app_id));
      body.innerHTML = `<div class="lt-panel">
        <div class="lt-panel-title">Параметры запуска</div>
        <p class="lt-muted">${game.installed ? `Игра установлена: ${esc(game.path)}` : "Игра не установлена на диск, Steam предложит её скачать."}</p>
        ${drift ? `<p class="lt-warn">Steam сбросил параметры (сейчас: «${esc(current || "пусто")}»). <button class="lt-btn lt-btn-sm" id="lt-launch-reapply">Вернуть «${esc(saved)}»</button></p>` : ""}
        <div class="lt-row-gap"><input type="text" class="lt-input lt-grow" id="lt-launch-args" placeholder="Например: -windowed -nointro" value="${esc(current ?? "")}">
        <button class="lt-btn" id="lt-launch-save">Сохранить в Steam</button>
        <button class="lt-btn lt-btn-accent" id="lt-launch-go">▶ Запустить</button></div>
        <p class="lt-muted lt-pt-note">«Сохранить» пишет параметры в свойства игры в Steam (Steam будет перезапущен). «Запустить» применяет их только к одному запуску.</p>
      </div>
      ${allOv.length ? `<div class="lt-panel u-mt12">
        <div class="lt-row-gap"><div class="lt-panel-title lt-grow">Все сохранённые параметры запуска (${allOv.length})</div>
          ${allOv.some(r => r.drifted) ? '<button class="lt-btn lt-btn-sm lt-btn-primary" id="lt-launch-restore-all">Восстановить все сброшенные</button>' : ""}</div>
        <div class="lt-ov-list">${allOv.map(r => `<div class="lt-row-gap lt-ov-row">
          <span class="lt-grow"><strong>${esc(gameName(r.app_id))}</strong> <span class="lt-muted">(${r.app_id})</span> · <code>${esc(r.saved)}</code></span>
          ${r.drifted ? `<span class="lt-warn">сброшено</span><button class="lt-btn lt-btn-sm" data-ov-fix="${r.app_id}">Вернуть</button>` : '<span class="lt-ok">OK</span>'}
        </div>`).join("")}</div>
      </div>` : ""}`;
      body.querySelector("#lt-launch-restore-all")?.addEventListener("click", e => withBusy(e.currentTarget, async () => {
        let ok = 0;
        for (const r of allOv.filter(x => x.drifted)) {
          try { await invoke("lt_set_launch_options", { appId: r.app_id, value: r.saved }); ok++; } catch { }
        }
        driftedLaunch = [];
        toast(`Восстановлено: ${ok}`, "ok");
        drawRight();
      }));
      body.querySelectorAll("[data-ov-fix]").forEach(b => b.addEventListener("click", () => withBusy(b, async () => {
        const r = allOv.find(x => x.app_id === Number(b.dataset.ovFix));
        if (!r) return;
        try { await invoke("lt_set_launch_options", { appId: r.app_id, value: r.saved }); toast("Восстановлено", "ok"); drawRight(); }
        catch (err) { toast(errMsg(err), "error"); }
      })));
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
        ${hasSmokeApi ? '<div class="lt-ok u-mt8">SmokeAPI установлен (steam_api.dll.bak найден)</div>' : ""}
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

    if (toolsState.tab === "trainer") {
      await renderTrainerTab(body, appId);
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
          ${sel && sel !== activeVariant ? `<button class="lt-btn lt-btn-ghost" id="lt-pr-apply">${UI_ICONS.check} Применить</button>` : ""}
          ${sel ? `<button class="lt-btn lt-btn-ghost" id="lt-pr-rename">${UI_ICONS.rename} Переименовать</button>` : ""}
          <button class="lt-btn lt-btn-ghost" id="lt-pr-save">${UI_ICONS.edit} ${sel ? "Перезаписать" : "Сохранить как пресет"}</button>
          ${sel ? `<button class="lt-btn lt-btn-ghost lt-btn-dangertext" id="lt-pr-del">${UI_ICONS.trash} Удалить</button>` : ""}
        </div>
      </div>
      <div class="lt-ddm-bar" id="lt-ddm-bar">
        <span class="lt-muted" id="lt-ddm-sel-info">Выберите депо для прямой скачки (DDM)</span>
        <button class="lt-btn lt-btn-sm lt-btn-ghost" id="lt-ddm-dir-btn" title="Папка назначения">${HOME_ICONS.folder} <span id="lt-ddm-dir-lbl">${ddmDestDir ? esc(ddmDestDir) : "Выбрать папку…"}</span></button>
        <span class="lt-muted" id="lt-ddm-free"></span>
        <button class="lt-btn lt-btn-sm lt-btn-primary" id="lt-ddm-go" disabled>⬇ Скачать выбранные</button>
      </div>
      <label class="lt-search">${UI_ICONS.search}<input type="text" id="lt-depot-search" placeholder="Поиск депо по названию, ID или типу…" value="${esc(toolsState.depotQ)}"></label>
      <div id="lt-depots"></div>`;


    body.querySelector("#lt-preset-select").addEventListener("change", e => { toolsState.preset = e.target.value; drawRight(); });
    body.querySelector("#lt-pr-apply")?.addEventListener("click", e => withBusy(e.currentTarget, async () => {
      try { await invoke("lt_load_variant", { appId, name: sel.name }); toast(`Пресет «${sel.name}» применён`, "ok"); drawRight(); }
      catch (err) { toast(errMsg(err), "error"); }
    }));
    body.querySelector("#lt-pr-rename")?.addEventListener("click", async () => {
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
    body.querySelector("#lt-pr-del")?.addEventListener("click", async () => {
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
    const syncDdmBar = () => {
      const n = [...ddmSelected].filter(id => all.some(e => e.id === id && e.hasKey)).length;
      const infoEl = body.querySelector("#lt-ddm-sel-info");
      if (infoEl) {
        infoEl.textContent = !n && !ddmDestDir ? "Прямая скачка (DDM): отметьте депо и выберите папку"
          : !n ? "Отметьте депо для прямой скачки"
          : !ddmDestDir ? `Выбрано депо: ${n} · осталось выбрать папку`
          : `Готово к скачиванию: ${n} ${n === 1 ? "депо" : n < 5 ? "депо" : "депо"}`;
      }
      const goBtn = body.querySelector("#lt-ddm-go");
      if (goBtn) goBtn.disabled = !n || !ddmDestDir;
      if (ddmDestDir) {
        invoke("lt_disk_free_space", { path: ddmDestDir }).then(bytes => {
          const f = body.querySelector("#lt-ddm-free");
          if (f && bytes) f.textContent = `Свободно: ${fmtSize(bytes)}`;
        }).catch(() => {});
      }
    };
    body.querySelector("#lt-ddm-dir-btn")?.addEventListener("click", async () => {
      const dir = await pickOutputDir().catch(() => null);
      if (!dir) return;
      ddmDestDir = dir;
      const lbl = body.querySelector("#lt-ddm-dir-lbl");
      if (lbl) lbl.textContent = dir;
      syncDdmBar();
    });
    body.querySelector("#lt-ddm-go")?.addEventListener("click", async () => {
      const depots = [...ddmSelected].filter(id => all.some(e => e.id === id && e.hasKey));
      if (!depots.length || !ddmDestDir) return;
      const ddmInfo = await invoke("lt_depot_downloader_info").catch(() => null);
      if (!ddmInfo?.installed) {
        toast("Скачиваю DepotDownloaderMod…", "info");
        try { await invoke("lt_depot_downloader_install"); } catch (e) { toast(errMsg(e), "error"); return; }
      }
      const item = queueAdd(`${gameName(appId)} · DDM (${depots.length} депо)`, appId);
      item._ddmAppId = appId;
      item._destPath = ddmDestDir;
      if (currentPage === "downloads") renderPage("downloads");
      try { await queueTurn(item); } catch { return; }
      queueStatus(item, "downloading", 0);
      toast(`DDM: скачиваю ${depots.length} депо…`, "info");
      try {
        await invoke("lt_depot_downloader_start", { appId, depots, destDir: ddmDestDir });
        queueDone(item, true);
        toast(`DDM: ${gameName(appId)} скачано`, "ok");
      } catch (e) {
        queueDone(item, false, errMsg(e));
        toast(`DDM: ${errMsg(e)}`, "error");
      }
    });
    const drawDepots = () => {
      const q = toolsState.depotQ.toLowerCase();
      const list = q ? all.filter(e => String(e.id).includes(q) || (e.comment || "").toLowerCase().includes(q) || typeOf(e).toLowerCase().includes(q)) : all;
      body.querySelector("#lt-depots").innerHTML = `<div class="lt-dp-group">В lua <span class="lt-muted">(${all.length})</span></div>` + list.map(e => {
        const mf = e.manifestId || e.commentedManifestId;
        return `<div class="lt-dp ${e.disabled ? "is-off" : ""}">
          ${e.hasKey && !e.disabled ? `<input type="checkbox" class="lt-dp-pick" data-dp-pick="${e.id}" ${ddmSelected.has(e.id) ? "checked" : ""} title="Выбрать для скачивания через DDM">` : '<span class="lt-dp-pick-spacer" aria-hidden="true"></span>'}
          <button class="lt-switch ${e.disabled ? "" : "is-on"}" data-dp-toggle="${e.id}" ${e.id === lua.baseAppId ? "disabled title=\"Основное приложение\"" : ""} aria-label="Включить/выключить"></button>
          <div class="lt-dp-main">
            <div class="lt-dp-title">${esc(e.comment || `Depot ${e.id}`)} <span class="lt-chip lt-chip-${typeOf(e) === "DLC" ? "dlc" : typeOf(e) === "ИГРА" ? "game" : "depot"}">${typeOf(e)}</span></div>
            <div class="lt-dp-sub">${e.id}${e.sizeOnDisk ? ` · ${fmtSize(e.sizeOnDisk)}` : ""}</div>
            ${mf ? `<div class="lt-dp-mf">манифест ${esc(mf)}${e.latestGid && mf !== e.latestGid
              ? (e.manifestId ? ` <span class="lt-warn">· в Steam новее: ${esc(e.latestGid)}</span>` : ` <span class="lt-muted">· в Steam новее, обновится автоматически</span>`)
              : ""}</div>` : ""}
          </div>
          ${e.manifestId && e.latestGid && e.manifestId !== e.latestGid && !e.disabled ? `<button class="lt-btn lt-btn-sm" data-dp-update="${e.id}" title="Закрепить на актуальном манифесте и скачать его">${UI_ICONS.refresh} Обновить</button>` : ""}
          ${mf && !e.disabled ? `<button class="lt-btn lt-btn-sm lt-btn-ghost lt-dp-pin ${e.manifestId ? "is-on" : ""}" data-dp-lock="${e.id}" title="${e.manifestId ? "Открепить — Steam возьмёт актуальный манифест" : "Закрепить манифест — Steam не будет его обновлять"}" aria-pressed="${e.manifestId ? "true" : "false"}">${UI_ICONS.pin} ${e.manifestId ? "Закреплён" : "Закрепить"}</button>` : ""}
        </div>`;
      }).join("");
      body.querySelectorAll("[data-dp-pick]").forEach(cb => cb.addEventListener("change", () => {
        const id = parseInt(cb.dataset.dpPick, 10);
        if (cb.checked) ddmSelected.add(id); else ddmSelected.delete(id);
        syncDdmBar();
      }));
      syncDdmBar();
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
        const want = c.getAttribute("aria-pressed") !== "true";
        try {
          const t = await invoke("lt_read_lua", { appId });
          await invoke("lt_write_lua", { appId, content: setDepotLocked(t, id, want) });
          drawRight();
        } catch (err) { toast(errMsg(err), "error"); }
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
    desc: "Форк OpenSteamTool с открытым кодом, активно поддерживается: выходят исправления и новые функции." },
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
const BADGE = {
  rec: `<span class="lt-badge2 is-blue">${UI_ICONS.star} Рекомендуется</span>`,
  cloud: `<span class="lt-badge2 is-violet">${UI_ICONS.cloud} CloudRedirect</span>`,
  exp: '<span class="lt-badge2 is-warn">Экспериментальный</span>',
};
const modeRelBtn = m => `<button class="lt-btn lt-btn-ghost" data-mode-rel="${esc(m.repo)}" title="Список версий и изменений на GitHub">Релизы ↗</button>`;
const modeInstallBtn = (key, label, cls = "") => `<button class="lt-btn ${cls}" data-install-mode="${key}"${modeInstalling ? " disabled" : ""}>${modeInstalling === key ? "Устанавливаю…" : label}</button>`;
const brokenMode = () => !pluginStatus?.installed && pluginStatus?.mode ? MODES.find(m => pluginStatus.mode.startsWith(m.mode)) : null;
function modeHeroHtml() {
  const ps = pluginStatus;
  const known = ps?.installed && MODES.find(m => m.mode === ps.mode);
  const broken = brokenMode();
  const upd = modeUpdate();
  const ver = ps?.version ? `v${esc(bareVer(ps.version))}` : "";
  const meta = [modeCheckedAt ? `Обновления проверены ${agoText(modeCheckedAt)}` : "Обновления ещё не проверялись"];
  if (steamInfo?.running) meta.push("Steam запущен, установка его перезапустит");
  let label = "Сейчас работает", title, line, state = "", badges = "", acts = "", cls = "";
  if (broken) {
    cls = " is-missing";
    label = "Требует внимания";
    title = `${esc(broken.title)} ${ver}`;
    line = "Часть файлов плагина пропала, игры из LuaProject могут не открываться.";
    state = '<span class="lt-badge2 is-bad">Установка неполная</span>';
    acts = modeInstallBtn(broken.key, "Переустановить", "lt-btn-primary");
  } else if (!ps?.installed) {
    cls = " is-missing";
    label = "Плагина нет";
    title = "Плагин не установлен";
    line = "Без плагина игры из LuaProject не появятся в Steam. Лучше поставить BetterSteamTools.";
    acts = modeInstallBtn("bst", "Установить BetterSteamTools", "lt-btn-primary");
  } else if (!known) {
    title = "Свой анлокер";
    line = `LuaProject не управляет им и не проверяет его обновления.${ps.mode ? ` Определён как ${esc(ps.mode)}.` : ""}`;
  } else {
    title = `${esc(known.title)} ${ver}`;
    line = known.desc;
    if (known.badges.includes("exp")) badges = BADGE.exp;
    if (upd) {
      cls = " is-update";
      state = `<span class="lt-badge2 is-warn">Доступно ${esc(upd.latest)}</span>`;
    } else state = modeLatest[known.key] && ps.version
      ? `<span class="lt-badge2 is-ok">${UI_ICONS.check} Последняя версия</span>`
      : '<span class="lt-badge2">Версия не проверена</span>';
    acts = modeRelBtn(known) + (upd ? modeInstallBtn(known.key, `Обновить до ${esc(upd.latest)}`, "lt-btn-primary") : modeInstallBtn(known.key, "Переустановить"));
  }
  return `<div class="lt-mhero${cls}">
    <span class="lt-mhero-ic">${UI_ICONS.puzzle}</span>
    <div class="lt-mhero-main">
      <span class="lt-mhero-k">${label}</span>
      <div class="lt-mhero-title"><strong>${title}</strong>${state}${badges}</div>
      <span class="lt-mhero-line">${line}</span>
      <span class="lt-mhero-meta">${meta.join(" · ")}</span>
    </div>
    ${acts ? `<div class="lt-mcard-acts">${acts}</div>` : ""}
  </div>`;
}

async function renderMode(el) {
  const current = pluginStatus?.installed ? pluginStatus.mode : null;
  const own = !!current && !MODES.some(m => m.mode === current);
  const broken = brokenMode();
  const others = MODES.filter(m => m.mode !== current && m !== broken);
  const card = (icon, title, badges, desc, status, acts) => `<div class="lt-mode-card">
      <div class="lt-mode-card-head"><span class="lt-hst-ic">${icon}</span><strong>${title}</strong>${badges}</div>
      <p>${desc}</p>
      <div class="lt-mode-card-foot"><span>${status}</span><div class="lt-mcard-acts">${acts}</div></div>
    </div>`;
  el.innerHTML = `
    <div class="lt-head">
      <div><h2 class="lt-page-title lt-title-tight">Режим</h2>
      <p class="lt-page-sub">Плагин, который открывает в Steam игры из LuaProject. Одновременно работает только один.</p></div>
      <button class="lt-btn lt-btn-ghost" id="lt-mode-check">${UI_ICONS.refresh} Проверить обновления</button>
    </div>
    ${modeHeroHtml()}
    <div id="lt-cr-card"></div>
    <section class="lt-section">
      <h3>${current || broken ? "Переключиться на другой" : "Доступные плагины"}</h3>
      <div class="lt-mode-grid">
        ${others.map(m => card(UI_ICONS.puzzle, m.title, m.badges.map(b => BADGE[b]).join(""), m.desc,
          modeLatest[m.key] ? `Версия ${esc(modeLatest[m.key])}` : "Версия неизвестна",
          modeRelBtn(m) + modeInstallBtn(m.key, current || broken ? "Переключиться" : "Установить"))).join("")}
        ${own ? "" : card(UI_ICONS.wrench, "Свой анлокер", "", "Если пользуетесь своим анлокером, мы в него не лезем. Плагины, которые ставило это приложение, будут удалены.",
          "Без проверки обновлений", modeInstallBtn("custom", "Переключиться"))}
      </div>
    </section>`;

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
    const [crCls, crState, crNote] = cr.conflict === "lumacore"
      ? ["is-warn", "Конфликт", "В папке Steam остались файлы LumaCore. Переключитесь на BetterSteamTools, он их уберёт."]
      : cr.conflict === "no_bst" || !cr.supported
        ? ["", "Недоступен", "Нужен BetterSteamTools, выберите его ниже."]
        : !cr.dll_deployed
          ? ["is-warn", "Не установлен", "Откройте «Хранилища» и нажмите Deploy DLL."]
          : cr.enabled
            ? ["is-ok", "Включён", "После изменений перезапустите Steam."]
            : ["", "Выключен", "После включения перезапустите Steam."];
    const crCanToggle = cr.supported && !cr.conflict;
    box.innerHTML = `<div class="lt-panel lt-cr">
      <span class="lt-hst-ic">${UI_ICONS.cloud}</span>
      <div class="lt-blank-text">
        <div class="lt-mhero-title"><strong>CloudRedirect${crVer ? ` ${esc(crVer)}` : ""}</strong><span class="lt-badge2 ${crCls}">${crState}</span></div>
        <span>Облачные сохранения для разблокированных игр: Google Drive, OneDrive, Cloudflare R2, S3, WebDAV или локальная папка.</span>
        <span>${crNote}</span>
      </div>
      <div class="lt-mcard-acts">
        <button class="lt-btn lt-btn-ghost" id="lt-cr-manage" title="Настройка облачных хранилищ (CloudRedirect.exe)">Хранилища</button>
        <button class="lt-btn" id="lt-cr-toggle" ${crCanToggle ? "" : "disabled"}>${cr.enabled ? "Выключить" : "Включить"}</button>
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
        toast(cr.enabled ? "CloudRedirect выключен" : "CloudRedirect включён. Перезапустите Steam", "ok");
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
      ? `<div class="lt-gc-grid">${slice.map(g => gameCardHtml({
        appId: g.appid, name: g.name || `App ${g.appid}`, img: g.header_image,
        sub: `Фиксов: ${g.fixCount ?? "?"}`,
        tags: appliedFixes.has(Number(g.appid)) ? '<span class="lt-gc-tag is-warn">Фикс применён</span>' : "",
      }).replace('data-appid=', 'data-fixappid=')).join("")}</div>`
      : '<div class="lt-empty">Нет фиксов</div>';
    box.querySelectorAll("[data-fixappid]").forEach(b => b.addEventListener("click", () => openFixDetail(parseInt(b.dataset.fixappid, 10))));
    ltCacheHasBatch(slice.map(g => g.appid)).then(avail => {
      for (const id of Object.keys(avail)) {
        const card = box.querySelector(`[data-fixappid="${id}"] .lt-gc-body`);
        if (!card || card.querySelector(".lt-cache-pill")) continue;
        let tags = card.querySelector(".lt-gc-tags");
        if (!tags) { tags = document.createElement("span"); tags.className = "lt-gc-tags"; card.appendChild(tags); }
        tags.insertAdjacentHTML("beforeend", '<span class="lt-gc-tag is-ok lt-cache-pill">В кэше</span>');
      }
    }).catch(() => {});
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
  const upd = modeUpdate();
  const loader = ps?.dll_path || "";
  const cell = (cls, icon, label, value, title = "", acts = "") => `<div class="lt-hst-cell ${cls}">
      <span class="lt-hst-ic">${icon}</span>
      <span class="lt-hst-text"><span class="lt-hst-label">${label}</span><span class="lt-hst-val" title="${esc(title || value)}">${esc(value)}</span></span>${acts}
    </div>`;
  const feat = (icon, title, text) => `<div class="lt-feat"><span class="lt-hst-ic">${icon}</span><div><strong>${title}</strong><span>${text}</span></div></div>`;
  const checked = modeCheckedAt ? `Обновления проверены ${agoText(modeCheckedAt)}` : "Обновления ещё не проверялись";
  el.innerHTML = `
    <div class="lt-head">
      <div>
        <h2 class="lt-page-title lt-title-tight">Плагин</h2>
        <p class="lt-page-sub">Анлокер Steam, через который работают игры из LuaProject.</p>
      </div>
      ${ps?.installed ? `<div class="lt-head-actions">
        <button class="lt-btn lt-btn-ghost" data-page="mode" title="Переустановка и смена режима перезапускают Steam">${HOME_ICONS.mode} Переустановить или сменить</button>
        <button class="lt-btn" id="lt-plugin-check" title="${esc(checked)}">${UI_ICONS.refresh} Проверить обновления</button>
      </div>` : ""}
    </div>
    <div class="lt-hst">
      ${cell(!ps?.installed ? "is-bad" : upd ? "is-warn" : "is-ok", UI_ICONS.puzzle, "Версия", ps?.installed ? ver : "Не установлен")}
      ${cell("", HOME_ICONS.mode, "Режим", ps?.mode || "Не выбран")}
      ${cell(loader ? "is-ok" : "is-bad", UI_ICONS.wrench, "Загрузчик", loader ? loader.split(/[\\/]/).pop() : "Не найден", loader)}
      ${cell(steamInfo?.path ? "is-ok" : "is-bad", HOME_ICONS.steam, "Steam", steamInfo?.path || "Не найден", "", steamInfo?.path
        ? `<span class="lt-hst-acts"><button class="lt-hst-act" id="lt-plugin-folder" title="Открыть папку Steam" aria-label="Открыть папку Steam">${HOME_ICONS.folder}</button></span>` : "")}
    </div>
    ${!ps?.installed
      ? emptyHtml({ icon: UI_ICONS.puzzle, title: "Плагин не установлен", text: "Без него игры из LuaProject не появятся в Steam. Установка перезапустит Steam.", action: '<button class="lt-btn lt-btn-primary" data-page="mode">Выбрать и установить</button>' })
      : upd ? emptyHtml({ icon: UI_ICONS.download, title: `Доступно обновление ${esc(upd.latest)}`, text: `Сейчас стоит ${esc(ver)}. Установка перезапустит Steam.`, action: '<button class="lt-btn lt-btn-primary" data-page="mode">Перейти к обновлению</button>' }) : ""}
    <section class="lt-section">
      <h3>Что умеет</h3>
      <div class="lt-feats">
        ${feat(UI_ICONS.manage, "Игры в библиотеке", "Игры из lua-файлов появляются в Steam и скачиваются как обычные")}
        ${feat(UI_ICONS.refresh, "Свежие манифесты", "Обновляются автоматически, если депо не закреплены")}
        ${feat(UI_ICONS.cloud, "Облачные сохранения", "CloudRedirect для разблокированных игр, только в BetterSteamTools")}
      </div>
    </section>`;
  el.querySelector("#lt-plugin-folder")?.addEventListener("click", () => revealInFolder(steamInfo.path).catch(err => toast(errMsg(err), "error")));
  el.querySelector("#lt-plugin-check")?.addEventListener("click", e => withBusy(e.currentTarget, async () => {
    const known = MODES.find(m => m.mode === pluginStatus?.mode);
    if (!known) { toast("LuaProject не проверяет обновления своего анлокера", "info"); return; }
    const cached = modeLatest[known.key];
    delete modeLatest[known.key];
    await checkModeUpdates(true);
    const answered = !!modeLatest[known.key];
    if (!answered && cached) modeLatest[known.key] = cached;
    const found = modeUpdate();
    if (!answered) toast("Не удалось проверить обновления", "error");
    else if (found) toast(`Доступно обновление ${found.latest}`, "info");
    else toast("Установлена последняя версия", "ok");
    if (currentPage === "plugin") await renderPlugin(el);
  }));
}

async function openFixDetail(appId) {
  rememberPlace();
  const el = $("#lt-page-content");
  el.innerHTML = '<div class="lt-loading">Загружаю фиксы…</div>';
  try {
    const [fixes] = await Promise.all([ltDenuvoFixes(String(appId)), ensureNames([appId])]);
    const hasBackup = await invoke("lt_has_fix_backup", { appId });
    const gameInfo = await invoke("lt_game_install_path", { appId });
    const game = fixesCache?.find(g => Number(g.appid || g.appId) === appId);
    const name = game?.name || game?.game || `App ${appId}`;

    el.innerHTML = `<button class="lt-btn lt-btn-sm" id="lt-back-fix">← Назад к фиксам</button>
      <div class="lt-detail u-mt12">
        <div class="lt-detail-header">
          <img data-lt-img="${appId}" src="${esc(steamHeader(appId))}" class="lt-detail-img" alt="">
          <div class="lt-detail-meta">
            <h3>${esc(name)}</h3><span class="lt-card-id">AppID: ${appId}</span>
            <div class="u-mt8">${gameInfo.installed ? `<span class="lt-ok">Установлена: ${esc(gameInfo.path)}</span>` : '<span class="lt-warn">Игра не установлена на диск</span>'}</div>
            ${hasBackup ? '<div class="u-mt6"><span class="lt-warn">⚠ Есть применённый фикс</span> <button class="lt-btn lt-btn-sm lt-btn-danger" id="lt-revert-fix">Откатить</button></div>' : ''}
          </div>
        </div>
        <h4 class="u-mt16">Доступные фиксы (${fixes?.length || 0})</h4>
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
  } catch (e) { el.innerHTML = `<button class="lt-btn lt-btn-sm" id="lt-back-fix">← Назад</button><div class="lt-error u-mt12">${esc(errMsg(e))}</div>`; el.querySelector("#lt-back-fix")?.addEventListener("click", () => { goBackPlace("fixes"); }); }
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
  let kind = "all";
  const kinds = {
    all: ["Все", () => true],
    lua: ["С Lua", g => g.has_lua],
    plain: ["Без Lua", g => !g.has_lua],
    renpy: ["Ren'Py", g => g.renpy > 0],
  };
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
  const addFolderBtn = cls => `<button class="lt-btn ${cls}" id="lt-manual-add" title="Выберите папку игры на Ren'Py, Unity, Unreal Engine или Godot">${HOME_ICONS.folder} Добавить папку…</button>`;
  const manualHtml = () => `<section class="lt-gd-sec" id="lt-lib-manual">
      <div class="lt-head">
        <div>
          <h3 class="lt-strip-title">Игры вне Steam</h3>
          <p class="lt-page-sub">Автоперевод EN → RU для Ren'Py, Unity, Unreal Engine и Godot. Для Ren'Py и Godot есть и помощник: подсказки к выборам и читы. В Unity-играх на Mono читы открываются по F8.</p>
        </div>
        <div class="lt-head-actions">
          <button class="lt-btn lt-btn-ghost" id="lt-manual-tm-clear" title="Удалить общую память переводов: следующие переводы пойдут с нуля">${UI_ICONS.trash} Очистить кэш RU</button>
          ${manual.length ? addFolderBtn("") : ""}
        </div>
      </div>
      ${manual.length ? `<div class="lt-dl-block">${manual.map((m, i) => {
        const tl = manualTl.get(m.path);
        const isRenpy = !m.engine || m.engine === "renpy";
        const isUnity = m.engine === "unity";
        const hasHints = isRenpy || m.engine === "godot";
        const pct = tl?.total ? Math.min(100, Math.round((tl.translated / tl.total) * 100)) : 0;
        const tlLabel = tl?.running
          ? (tl.phase === "extracting" ? (isUnity ? "установка…" : "извлечение…") : tl.phase === "glossary" ? "имена и термины…" : `перевод ${tl.translated}/${tl.total} (${pct}%)`)
          : tl?.error
            ? tl.error
            : isUnity && tl?.enabled
              ? (tl.translated ? `перевод вкл · ${tl.translated} строк` : "перевод вкл")
              : tl?.total
                ? `перевод ${tl.translated}/${tl.total} (${pct}%)${tl.enabled ? "" : " · выкл"}`
                : "";
        const tlCls = tl?.running ? "lt-warn" : tl?.error ? "lt-err" : (tl?.enabled && (isUnity || tl.translated > 0)) ? "lt-ok" : "";
        const engText = isRenpy ? (m.version ? `Ren'Py ${m.version}` : "Ren'Py") : (m.engine_label || m.engine || "");
        const hintsText = hasHints ? ` · ${m.enabled ? '<span class="lt-ok">подсказки вкл</span>' : "подсказки выкл"}` : "";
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
          <details class="lt-manual-more">
            <summary class="lt-btn lt-btn-sm lt-btn-ghost" title="Действия">⋯</summary>
            <div class="lt-manual-menu">
              ${m.exists && (tl?.total || (isUnity && tl?.enabled)) && !tl.running ? `<button type="button" class="lt-manual-mi" data-manual="tl-toggle" data-i="${i}">${tl.enabled ? "Выключить RU" : "Включить RU"}</button>` : ""}
              ${m.exists && (tl?.total || (isUnity && tl?.enabled)) && !tl.running ? `<button type="button" class="lt-manual-mi" data-manual="tl-clear" data-i="${i}">Сбросить RU</button>` : ""}
              ${m.exists && hasHints ? `<button type="button" class="lt-manual-mi" data-manual="toggle" data-i="${i}">${m.enabled ? "Выключить подсказки" : "Включить подсказки"}</button>` : ""}
              <button type="button" class="lt-manual-mi is-danger" data-manual="remove" data-i="${i}">Убрать из списка</button>
            </div>
          </details>
          ${tl?.running ? `<div class="lt-tl-bar"><div class="lt-tl-fill" style="width:${pct}%"></div></div>` : ""}
        </div>`;
      }).join("")}</div>` : emptyHtml({ icon: HOME_ICONS.folder, title: "Добавьте папку с игрой", text: "Подойдут игры из архивов, itch.io и других мест", action: addFolderBtn("lt-btn-primary") })}
    </section>`;
  const bindManual = () => {
    el.querySelector("#lt-manual-add")?.addEventListener("click", e => withBusy(e.currentTarget, async () => {
      try {
        const added = await invoke("lt_renpy_manual_add");
        if (added) {
          const msg = added.engine === "renpy"
            ? `Добавлена игра «${added.name}» (Ren'Py), подсказки включены`
            : added.engine === "godot" && added.enabled
              ? `Добавлена игра «${added.name}» (${added.engine_label}), помощник включён`
            : `Добавлена игра «${added.name}» (${added.engine_label || added.engine}), можно запускать Translate`;
          toast(msg, "ok");
          await reloadManual();
        }
      } catch (err) { toast(errMsg(err), "error"); }
    }));
    el.querySelector("#lt-manual-tm-clear")?.addEventListener("click", e => withBusy(e.currentTarget, async () => {
      if (!await confirmAction("Очистить всю глобальную память переводов? Следующие переводы пойдут с нуля.")) return;
      try {
        const cnt = await invoke("lt_renpy_tl_clear_tm");
        toast(cnt ? `Общий кэш очищен (${cnt.toLocaleString("ru-RU")} строк)` : "Общий кэш уже пуст", "ok");
      } catch (err) { toast(errMsg(err), "error"); }
    }));
    el.querySelectorAll(".lt-manual-more").forEach(det => det.addEventListener("toggle", () => {
      if (!det.open) return;
      el.querySelectorAll(".lt-manual-more[open]").forEach(o => { if (o !== det) o.open = false; });
    }));
    el.querySelectorAll("[data-manual]").forEach(b => b.addEventListener("click", e => withBusy(e.currentTarget, async () => {
      const det = b.closest(".lt-manual-more");
      if (det) det.open = false;
      const m = manual[Number(b.dataset.i)];
      if (!m) return;
      try {
        const act = b.dataset.manual;
        if (act === "remove") {
          if (!await confirmAction(`Убрать «${m.name}» из списка? Файлы перевода и подсказок из игры удалятся.`)) return;
          await invoke("lt_renpy_manual_remove", { path: m.path });
          toast("Игра убрана из списка, файлы модов удалены", "ok");
        } else if (act === "tl-clear") {
          if (!await confirmAction(`Удалить файлы перевода «${m.name}»? Общая память переводов сохранится.`)) return;
          await invoke("lt_renpy_tl_clear", { path: m.path });
          toast("Файлы перевода игры удалены", "ok");
        } else if (act === "tl-start") {
          const cur = manualTl.get(m.path);
          const reextract = Boolean(cur?.total && cur.translated >= cur.total);
          tlStarted({ path: m.path }, m.name);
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
          toast(m.enabled ? "Подсказки выключены" : "Подсказки включены. Перезапустите игру", "ok");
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
    if (currentPage !== "library") return;
    const q = filter.trim().toLowerCase();
    const list = games.filter(g => kinds[kind][1](g) && (!q || String(g.app_id).includes(q) || String(g.name).toLowerCase().includes(q)));
    const total = games.reduce((s, g) => s + (g.size_on_disk || 0), 0);
    const renpyGames = games.filter(g => g.renpy);
    const renpyAllOn = renpyGames.length > 0 && renpyGames.every(g => g.renpy === 2);
    el.innerHTML = `<div class="lt-head">
        <div>
          <h2 class="lt-page-title lt-title-tight">Библиотека</h2>
          <p class="lt-page-sub">${list.length === games.length ? `${games.length} ${plural(games.length, "игра", "игры", "игр")}` : `Показано ${list.length} из ${games.length}`} · ${fmtSize(total)} на диске</p>
        </div>
        ${renpyGames.length ? `<div class="lt-head-actions"><button class="lt-btn lt-btn-ghost" id="lt-lib-renpy" title="Мод подсказок к выборам для всех установленных Ren'Py-игр (${renpyGames.length})">${UI_ICONS.star} ${renpyAllOn ? "Выключить подсказки во всех Ren'Py" : `Подсказки во всех Ren'Py (${renpyGames.length})`}</button></div>` : ""}
      </div>
      <div class="lt-toolbar lt-lib-bar">
        <label class="lt-search lt-grow">${UI_ICONS.search}<input type="text" id="lt-lib-search" placeholder="Поиск по названию или App ID…" value="${esc(filter)}"></label>
      </div>
      <div class="lt-manage-sum"><div class="lt-chips">${Object.entries(kinds).map(([id, [label, fits]]) => {
        const n = games.filter(fits).length;
        return n || id === "all" || id === kind ? `<button class="lt-chip2 ${kind === id ? "is-active" : ""}" data-lib-kind="${id}">${label} <b>${n}</b></button>` : "";
      }).join("")}</div></div>
      ${list.length ? `<div class="lt-builds-grid">${list.map(g => {
        const pills = [];
        if (g.has_lua) pills.push('<span class="lt-gc-tag is-ok">Lua</span>');
        else pills.push('<span class="lt-gc-tag" title="Обычная игра Steam, lua для неё не добавлен">Без Lua</span>');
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
      }).join("")}</div>` : games.length
        ? emptyHtml({ icon: UI_ICONS.search, title: "Ничего не нашлось", action: '<button class="lt-btn" id="lt-lib-reset">Показать все</button>' })
        : emptyHtml({ icon: HOME_ICONS.steam, title: "В Steam пока нет скачанных игр", text: "Они появятся здесь сразу после установки" })}
      ${manualHtml()}`;
    bindManual();
    const search = el.querySelector("#lt-lib-search");
    search.addEventListener("input", e => {
      const pos = e.target.selectionStart ?? e.target.value.length;
      filter = e.target.value;
      draw();
      const next = el.querySelector("#lt-lib-search");
      if (next) { next.focus(); next.setSelectionRange(pos, pos); }
    });
    el.querySelectorAll("[data-lib-kind]").forEach(b => b.addEventListener("click", () => { kind = kind === b.dataset.libKind ? "all" : b.dataset.libKind; draw(); }));
    el.querySelector("#lt-lib-reset")?.addEventListener("click", () => { filter = ""; kind = "all"; draw(); });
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
  const count = installedList.length;
  el.innerHTML = `<div class="lt-head"><div>
      <h2 class="lt-page-title lt-title-tight">Профили</h2>
      <p class="lt-page-sub">Снимки набора lua-файлов: можно держать несколько и переключаться. После смены перезапустите Steam.</p>
    </div></div>
    <form class="lt-panel lt-prof-new" id="lt-prof-form">
      <span class="lt-hst-ic">${UI_ICONS.manage}</span>
      <div class="lt-blank-text"><strong>Сохранить текущий набор</strong><span>Сейчас в нём ${count} lua</span></div>
      <input type="text" class="lt-input" id="lt-prof-name" placeholder="Имя нового профиля" aria-label="Имя нового профиля" maxlength="60" autocomplete="off">
      <button type="submit" class="lt-btn lt-btn-primary" id="lt-prof-save">${UI_ICONS.plus} Сохранить</button>
    </form>
    ${profiles.length ? `<h3 class="lt-strip-title">Сохранённые <span class="lt-count">${profiles.length}</span></h3>` : ""}
    ${profiles.length ? `<div class="lt-dl-block">${profiles.map(p => `<div class="lt-dl-card lt-prof-card">
        <span class="lt-hst-ic">${HOME_ICONS.folder}</span>
        <div class="lt-dl-main"><div class="lt-dl-title">${esc(p.name)}</div><div class="lt-dl-sub lt-muted">${p.file_count} lua · ${fmtDate(p.timestamp)}</div></div>
        <button class="lt-btn lt-btn-sm" data-prof="load" data-name="${esc(p.name)}" title="Заменить текущие lua этим набором">Включить</button>
        <button class="lt-btn lt-btn-sm lt-btn-ghost" data-prof="merge" data-name="${esc(p.name)}" title="Добавить недостающие lua, текущие не трогать">Добавить к текущим</button>
        <button class="lt-btn lt-btn-sm lt-btn-ghost" data-prof="delete" data-name="${esc(p.name)}" title="Удалить профиль" aria-label="Удалить профиль">${UI_ICONS.trash}</button>
      </div>`).join("")}</div>` : emptyHtml({ icon: HOME_ICONS.folder, title: "Профилей пока нет", text: "Назовите текущий набор и сохраните его. Он появится здесь, и к нему можно будет вернуться одной кнопкой." })}`;
  const reloadInstalled = async () => { try { installedList = await fetchInstalled(); } catch { } };
  const saveProfile = async () => {
    const input = el.querySelector("#lt-prof-name");
    const name = input.value.trim();
    if (!name) { toast("Введите имя профиля", "error"); input.focus(); return; }
    if (profiles.some(p => p.name === name) && !await confirmAction(`Профиль «${name}» уже есть. Перезаписать?`)) return;
    try { await invoke("lt_save_profile", { name }); toast("Профиль сохранён", "ok"); renderProfiles(el); } catch (err) { toast(errMsg(err), "error"); }
  };
  el.querySelector("#lt-prof-form").addEventListener("submit", e => {
    e.preventDefault();
    const save = el.querySelector("#lt-prof-save");
    if (!save.disabled) withBusy(save, saveProfile);
  });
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
  const fmtEta = (dl, tot, spd) => {
    if (!tot || !spd || dl >= tot) return "";
    const s = Math.ceil((tot - dl) / spd);
    return s >= 60 ? ` · ~${Math.floor(s / 60)}м ${s % 60}с` : ` · ~${s}с`;
  };
  el.innerHTML = `<div class="lt-head"><h2 class="lt-page-title">Загрузки</h2>
      ${hist.length ? '<button class="lt-btn lt-btn-ghost" id="lt-dl-clear">' + UI_ICONS.trash + ' Очистить историю</button>' : ""}</div>
    <section class="lt-dl-block"><h3 class="lt-strip-title">Активные</h3>
      ${dlQueue.items.length ? dlQueue.items.map(i => `<div class="lt-dl-card">
        ${cover(i.appId)}
        <div class="lt-dl-main"><div class="lt-dl-title">${esc(i.label)}</div>
          <div class="lt-usage-bar"><div class="lt-usage-fill" style="width:${i.progress}%"></div></div>
          <div class="lt-dl-sub">${esc(ST[i.status] || i.status)}${i.sub ? ` · ${esc(i.sub)}` : ""}${i.status === "downloading" && i.progress ? ` · ${i.progress}%` : ""}${i.total ? ` · ${fmtSize(i.downloaded || 0)} / ${fmtSize(i.total)}` : ""}${i.speed ? ` · ${fmtSize(i.speed)}/с${fmtEta(i.downloaded || 0, i.total || 0, i.speed)}` : ""}</div></div>
        <div class="lt-dl-actions">
          ${i.status === "pending" ? `<button class="lt-btn lt-btn-sm" data-dl-move="${i.id}:-1" title="Выше">▲</button><button class="lt-btn lt-btn-sm" data-dl-move="${i.id}:1" title="Ниже">▼</button>` : ""}
          ${i.status === "pending" || i.status === "downloading" ? `<button class="lt-btn lt-btn-sm" data-dl-cancel="${i.id}">Отмена</button>` : ""}
        </div>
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
          ${i._destPath ? `<button class="lt-btn lt-btn-sm lt-btn-ghost" data-dl-reveal="${esc(i._destPath)}" title="Показать в папке">${HOME_ICONS.folder}</button>` : ""}
          ${i.appId ? `<button class="lt-btn lt-btn-sm lt-btn-ghost" data-dl-copy="${i.appId}" title="Копировать AppID">ID</button><button class="lt-btn lt-btn-sm lt-btn-ghost" data-appid="${i.appId}">Открыть</button>` : ""}
        </div>
      </div>`).join("") : '<div class="lt-empty lt-empty-sm">Пусто</div>'}
    </section>
    <section class="lt-dl-block"><h3 class="lt-strip-title">Манифесты в depotcache</h3><div id="lt-manifests" class="lt-loading">Загружаю…</div></section>`;
  el.querySelector("#lt-dl-clear")?.addEventListener("click", () => { dlQueue.history = []; saveDlHistory(); renderDownloads(el); });
  el.querySelectorAll("[data-dl-reveal]").forEach(b => b.addEventListener("click", () => revealInFolder(b.dataset.dlReveal).catch(e => toast(errMsg(e), "error"))));
  el.querySelectorAll("[data-dl-copy]").forEach(b => b.addEventListener("click", () => {
    navigator.clipboard.writeText(b.dataset.dlCopy).then(() => toast("AppID скопирован", "ok"), () => {});
  }));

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
      <div class="lt-info-row"><strong>Путь:</strong> ${steamInfo?.path ? `<code>${esc(steamInfo.path)}</code>` : '<span class="lt-error">Не найден</span>'}
        <button class="lt-btn lt-btn-sm lt-btn-ghost" id="lt-steam-pick">Указать папку…</button>
        ${cfg.steam_path_override ? '<button class="lt-btn lt-btn-sm lt-btn-ghost" id="lt-steam-reset">Авто</button>' : ""}</div>
      <div class="lt-info-row"><strong>stplug-in:</strong> ${steamInfo?.stplugin_dir ? `<code>${esc(steamInfo.stplugin_dir)}</code>` : '—'}</div>
      <div class="lt-info-row"><strong>depotcache:</strong> ${steamInfo?.depotcache_dir ? `<code>${esc(steamInfo.depotcache_dir)}</code>` : '—'}</div>
      <div class="lt-info-row"><strong>Steam запущен:</strong> <span id="lt-steam-running" class="${steamInfo?.running ? "lt-ok" : "lt-muted"}">${steamInfo?.running ? "Да" : "Нет"}</span></div>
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
        <span class="lt-src-state ${cfg.hubcap_key ? "is-ok" : "is-warn"}">${cfg.hubcap_key ? "ключ задан" : "нет API-ключа, задайте в «Утилиты → Hubcap»"}</span></label>
      <label class="lt-info-row"><input type="checkbox" id="lt-src-kernelua" ${cfg.src_kernelua ? 'checked' : ''}> KerneLua
        <span class="lt-src-state ${cfg.kernelua_token ? "is-ok" : "is-warn"}">${cfg.kernelua_token ? "Discord подключён" : "не подключён («Утилиты → KerneLua»)"}</span></label>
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
    <div class="u-flex8-mt8">
      <button class="lt-btn lt-btn-sm" id="lt-cef-check">Проверить CEF</button>
      <button class="lt-btn lt-btn-sm" id="lt-cef-dismiss">Сбросить загруженные</button>
    </div>
    <pre id="lt-cef-out" class="lt-muted" style="font-size:.75rem;max-height:150px;overflow:auto;margin-top:8px"></pre>
    </div>

    <div class="lt-section"><h3>Бэкап и перенос</h3>
      <p class="lt-muted lt-note">Все lua вместе с их манифестами в одном zip для переустановки Steam, Windows или переноса на другой ПК.</p>
      <div class="lt-row-gap">
        <button class="lt-btn lt-btn-sm lt-btn-primary" id="lt-backup-export">Сохранить бэкап…</button>
        <button class="lt-btn lt-btn-sm" id="lt-backup-import">Восстановить из бэкапа…</button>
        <button class="lt-btn lt-btn-sm lt-btn-ghost" id="lt-reset-onboard">Показать обучение заново</button>
      </div>
    </div>

    <div class="lt-section"><h3>opensteamtool.toml</h3>
    <p class="lt-muted">Конфигурация OpenSteamTool / BetterSteamTools. Секции: [manifest], [stats], [inject], [lua], [donate], [remote], [log].</p>
    <textarea id="lt-ost-editor" class="lt-input" style="width:100%;min-height:200px;font-family:monospace;font-size:.8rem;resize:vertical" placeholder="Загружаю…"></textarea>
    <div class="lt-ost-status" id="lt-ost-status"></div>
    <div class="u-flex8-mt8">
      <button class="lt-btn lt-btn-sm" id="lt-ost-reload">Перечитать</button>
      <button class="lt-btn lt-btn-sm lt-btn-primary" id="lt-ost-save">Сохранить</button>
      <button class="lt-btn lt-btn-sm" id="lt-ost-undo" hidden>Откатить к прошлой версии</button>
    </div>
    </div>`;
  updateAuthUI();
  const utils = document.createElement("div");
  utils.className = "lt-section lt-utils";
  el.appendChild(utils);
  renderUtilities(utils, { ltConfig, gameName, ensureNames, cachedDownload });
  const saveOn = (id, key, boolVal = true) => el.querySelector(id)?.addEventListener("change", async e => {
    const v = boolVal ? e.target.checked : e.target.value;
    try { await invoke("lt_config_set", { key, value: v }); ltConfig[key] = v; toast("Сохранено", "ok"); }
    catch (err) { if (boolVal) e.target.checked = !v; toast(errMsg(err), "error"); }
  });
  saveOn("#lt-cfg-hardfilter", "filter_hardware");
  saveOn("#lt-src-hubcap", "src_hubcap");
  saveOn("#lt-src-kernelua", "src_kernelua");
  saveOn("#lt-cfg-doh", "use_doh");
  invoke("lt_steam_info").then(info => {
    steamInfo = info;
    const s = el.querySelector("#lt-steam-running");
    if (s) { s.className = info.running ? "lt-ok" : "lt-muted"; s.textContent = info.running ? "Да" : "Нет"; }
  }).catch(() => {});
  const applySteamPath = async path => {
    steamInfo = await invoke("lt_steam_path_set", { path });
    ltConfig.steam_path_override = path;
    try { pluginStatus = await invoke("lt_plugin_status"); } catch { }
    try { installedList = await fetchInstalled(); } catch { }
    outdatedCache.clear();
    syncNavBadges();
    scanOutdated();
  };
  el.querySelector("#lt-steam-pick")?.addEventListener("click", async () => {
    const dir = await pickOutputDir().catch(() => null);
    if (!dir) return;
    try {
      await applySteamPath(dir);
      toast("Папка Steam обновлена", "ok");
      renderSettings(el);
    } catch (e) { toast(errMsg(e), "error"); }
  });
  el.querySelector("#lt-steam-reset")?.addEventListener("click", async () => {
    try {
      await applySteamPath(null);
      toast("Автоопределение Steam восстановлено", "ok");
      renderSettings(el);
    } catch (e) { toast(errMsg(e), "error"); }
  });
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
    if (n && st.enabled) n.textContent = st.cef_debug ? "Работает: Steam доступен по CEF." : "Включено, но Steam запущен без отладки CEF. Перезапустите Steam из LuaProject.";
  }).catch(() => {});
  el.querySelector("#lt-cfg-apibase-save")?.addEventListener("click", async () => {
    const v = el.querySelector("#lt-cfg-apibase").value.trim();
    try {
      await invoke("lt_config_set", { key: "api_base", value: v || null });
      ltConfig.api_base = v || null;
      if (v) ltSetApiConfig({ api_base: v, manifest_backend_url: ltConfig.manifest_backend_url });
      else ltSetApiConfig(ltConfig.manifest_backend_url ? { manifest_backend_url: ltConfig.manifest_backend_url } : null);
      toast("API-сервер обновлён", "ok");
    } catch (e) { toast(String(e), "error"); }
  });
  el.querySelector("#lt-backup-export")?.addEventListener("click", e => withBusy(e.currentTarget, async () => {
    try {
      const d = new Date(), pad = n => String(n).padStart(2, "0");
      const dest = await pickOutputFile(`luaproject-backup-${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}.zip`, [{ name: "Zip", extensions: ["zip"] }]);
      if (!dest) return;
      const r = await invoke("lt_backup_export", { dest });
      toast(`Бэкап сохранён: ${r.lua_count} lua, ${r.manifest_count} ${plural(r.manifest_count, "манифест", "манифеста", "манифестов")}`, "ok");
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
      toast(`Восстановлено${r.manifest_count ? `: ${r.manifest_count} ${plural(r.manifest_count, "манифест", "манифеста", "манифестов")}` : ""}${r.failed?.length ? ` · ошибок: ${r.failed.length}` : ""}. Перезапустите Steam.`, r.failed?.length ? "warn" : "ok");
      installedList = await fetchInstalled();
      syncNavBadges();
      scanOutdated();
    } catch (err) { toast(errMsg(err), "error"); }
  }));
  el.querySelector("#lt-reset-onboard")?.addEventListener("click", () => {
    currentPage = "home";
    document.querySelectorAll("#luatools-body .lt-nav[data-page]").forEach(b => b.classList.toggle("active", b.dataset.page === "home"));
    delete el.dataset.page;
    scrollMainTop();
    renderOnboarding(el);
  });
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
    const save = el.querySelector("#lt-ost-save");
    let ok = true;
    try { ostEditor.value = await invoke("lt_ost_config_read"); ostEditor.placeholder = "Файл пустой или ещё не создан"; }
    catch (e) { ok = false; ostEditor.value = ""; ostEditor.placeholder = `Файл не прочитался: ${errMsg(e)}`; }
    if (save) { save.disabled = !ok; save.title = ok ? "" : "Файл не прочитался, сохранение затёрло бы его"; }
    check();
    return ok;
  };
  loadOstConfig();
  ostEditor.addEventListener("input", check);
  el.querySelector("#lt-ost-reload")?.addEventListener("click", async () => { if (await loadOstConfig()) toast("Перечитано", "ok"); else toast("Файл не прочитался", "error"); });
  el.querySelector("#lt-ost-save")?.addEventListener("click", e => withBusy(e.currentTarget, async () => {
    if (check().length) { toast("В конфиге ошибки, плагин не сможет его прочитать. Исправьте перед сохранением.", "error"); return; }
    try {
      const prev = await invoke("lt_ost_config_read");
      await invoke("lt_ost_config_write", { content: ostEditor.value });
      if (prev !== ostEditor.value) { try { localStorage.setItem(BACKUP_KEY, prev); } catch { } ostUndo.hidden = false; }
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



async function runDiagnostics(box, appId, lua) {
  if (!box) return;
  const ps = await invoke("lt_plugin_status").catch(() => pluginStatus);
  const steam = await invoke("lt_steam_info").catch(() => steamInfo);
  const manifests = await invoke("lt_list_manifests").catch(() => []);
  const have = new Set(manifests.map(m => m.name));
  const pins = Object.entries(lua.activePins || {});
  const missing = pins.filter(([depot, gid]) => !have.has(`${depot}_${gid}.manifest`)).map(([d]) => d);
  const baseOn = lua.entries.some(e => e.id === appId);
  const outdated = await outdatedDepots(appId);
  const rows = [
    [!!steam?.path, "Steam найден", steam?.path ? esc(steam.path) : "Steam не найден. Установите его"],
    [!!ps?.installed, "Плагин установлен", ps?.installed ? `${esc(ps.mode)}${ps.version ? ` · v${esc(String(ps.version).replace(/^v/i, ""))}` : ""}` : "Без плагина Steam не видит lua", ps?.installed ? "" : '<button class="lt-btn lt-btn-sm" data-page="mode">Установить</button>'],
    [true, "Lua на месте", `${lua.depotCount} депо, ${lua.dlcCount} DLC`],
    [baseOn, "Основное приложение включено", baseOn ? "addappid для игры активен" : "Строка игры выключена. Включите её в «Инструменты → Депо»", baseOn ? "" : '<button class="lt-btn lt-btn-sm" data-diag="tools">Открыть</button>'],
    [!missing.length, "Манифесты скачаны", !pins.length ? "Депо не закреплены, Steam возьмёт актуальные" : missing.length ? `Нет манифестов для депо ${missing.map(esc).join(", ")}` : `${pins.length} из ${pins.length}`, missing.length ? '<button class="lt-btn lt-btn-sm" data-diag="fetch">Догрузить</button>' : ""],
    [!outdated.length, "Закреплённые версии актуальны", outdated.length ? `${outdated.length} депо отстают от Steam, игра может не обновиться` : "Совпадают со Steam или не закреплены", outdated.length ? '<button class="lt-btn lt-btn-sm" data-diag="tools">Обновить</button>' : ""],
    [null, "Steam перезапущен после добавления", "Steam читает lua только при запуске. Если игры нет в библиотеке, перезапустите его.", '<button class="lt-btn lt-btn-sm" data-diag="restart">Перезапустить Steam</button>'],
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
              <a class="lt-btn lt-btn-ghost" target="_blank" rel="noopener noreferrer" href="https://steamdb.info/app/${appId}/">SteamDB</a>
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
            ${!ltIsLoggedIn() ? '<div class="lt-src-card is-off"><div class="lt-src-main"><strong>lua.tools</strong><span class="lt-muted">Основной источник, нужен вход</span></div><button class="lt-btn lt-btn-sm" id="lt-login-btn">Войти</button></div>' : ""}
            ${srcCard('data-dl-alt="server"', ...SRC_INFO.server, "lt-server-badge")}
            ${ltConfig.src_hubcap && ltConfig.hubcap_key ? srcCard('data-dl-alt="hubcap"', ...SRC_INFO.hubcap, "lt-hubcap-badge") : ""}
            ${ltConfig.src_kernelua && ltConfig.kernelua_token ? srcCard('data-dl-alt="kernelua"', ...SRC_INFO.kernelua, "lt-kernelua-badge") : ""}
          </div>
        </section>

        ${luaInfo ? '<section class="lt-gd-sec"><h3 class="lt-strip-title">Диагностика: почему игры может не быть в Steam</h3><div class="lt-diag" id="lt-diag"><div class="lt-loading">Проверяю…</div></div></section>' : ""}

        ${variants.length ? `<div class="lt-section"><h4>Варианты (${variants.length})</h4>
          <div class="lt-var-list">${variants.map(v => `<div class="lt-var-row ${v.hash === currentHash ? 'lt-var-active' : ''}">
            <span><strong>${esc(v.name)}</strong> · ${v.depot_count}d ${v.dlc_count}dlc${v.is_pinned ? ' 📌' : ''} · <span class="lt-muted">${esc(v.hash)}</span></span>
            <button class="lt-btn lt-btn-sm lt-var-load-d" data-vn="${esc(v.name)}">Загрузить</button>
          </div>`).join("")}</div></div>` : ''}

        ${luaInfo ? `<div class="lt-section"><div style="display:flex;gap:8px;align-items:center;margin-bottom:8px">
          <h4 class="u-m0">Сохранить как вариант</h4>
          <input type="text" class="lt-input u-mw200" id="lt-save-var-name" placeholder="Имя">
          <button class="lt-btn lt-btn-sm" id="lt-save-var-btn">💾 Сохранить</button>
        </div></div>` : ''}

        ${vaultHistory.length ? `<div class="lt-section"><h4>История версий (${vaultHistory.length})</h4>
          <div class="lt-vault-list">${vaultHistory.slice(0, 10).map(v => `<div class="lt-vault-row">
            <div class="lt-vault-meta">
              <code>${esc(v.hash.slice(0, 12))}…</code>
              <span class="lt-muted">${fmtDate(v.timestamp)} · ${esc(v.source)} · ${v.depot_count} депо, ${v.dlc_count} DLC${v.is_pinned ? ' 📌' : ''}</span>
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
      toast(ltIsLoggedIn() ? "Ни в одном источнике этой игры нет" : "Ни в одном источнике нет. Войдите в lua.tools, там выбор больше", "warn");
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
      renderRenpyTlCard(el.querySelector("#lt-tl-slot"), appId, el.querySelector("#lt-tl-sec"), gameName(appId));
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
  } catch (e) { el.innerHTML = `<button class="lt-btn lt-btn-sm" id="lt-back-btn">← Назад</button><div class="lt-error u-mt12">${esc(errMsg(e))}</div>`; }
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
    html += `<h4 class="u-mt16">Расширенные записи OST (${lua.extras.length})</h4>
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



const cacheKeyPart = v => String(v || "x").replace(/[^A-Za-z0-9_.-]/g, "_").slice(0, 40);
async function cachedDownload(key, url, label) {
  const destDir = await getTmpDir();
  try {
    const hit = await invoke("lt_cache_get", { key, headers: clientHeaders(), destDir });
    if (hit) { toast("Взято из кэша студии", "info"); return hit; }
  } catch { }
  if (!ltIsLoggedIn()) throw new Error("Нет в кэше студии. Войдите в lua.tools");
  await ltEnsureFresh().catch(() => {});
  const filePath = await invoke("lt_download", { url, token: ltSession()?.access_token, destDir });
  invoke("lt_cache_put", { key, label: label || "", path: filePath, headers: clientHeaders() }).catch(() => {});
  return filePath;
}

async function doDownload(appId, source, gameName) {
  const key = `${appId}:${source}`;
  if (inflight.has(key)) { toast("Уже скачивается", "info"); return; }
  inflight.add(key);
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
    item._destPath = filePath;
    const ov = await confirmOverwriteWithDiff(appId, filePath);
    if (!ov.ok) { queueDone(item, false, "Отменено"); return; }
    queueStatus(item, "installing", 100);
    toast("Устанавливаю…", "info");
    const result = await invoke("lt_install_file", { path: filePath, appId, autoUpdate: true, keepPins: ov.keepPins });
    const parts = [];
    if (result.lua_installed) parts.push("lua");
    if (result.manifest_count) parts.push(`${result.manifest_count} манифестов`);
    if (result.failed.length) parts.push(`ошибки: ${result.failed.join(", ")}`);
    queueDone(item, !result.failed.length, result.failed.length ? result.failed.join(", ") : null);
    toast(parts.join(", ") || "Готово", result.failed.length ? "warn" : "ok");
    installedList = await fetchInstalled();
    await ensureManifests(appId);
    openDetail(appId);
  } catch (e) {
    queueDone(item, false, errMsg(e));
    toast(`Ошибка: ${errMsg(e)}`, "error");
  } finally { inflight.delete(key); }
}

async function openPinsCheckDialog() {
  let withLua = [];
  try { withLua = await invoke("lt_list_installed"); } catch (err) { toast(errMsg(err), "error"); return; }
  withLua = withLua.map(g => ({ app_id: g.app_id, name: gameName(g.app_id) }));
  if (!withLua.length) { toast("Установленных lua нет", "info"); return; }
  const wrap = document.createElement("div");
  wrap.className = "lt-confirm-overlay";
  wrap.innerHTML = `<div class="lt-confirm-box lt-diff-modal">
    <h3>Проверка закреплений</h3>
    <p class="lt-muted">Ищу депо, у которых в lua прибит манифест старше того, что сейчас раздаёт Steam. Такие игры не получат обновлений, пока закрепление не снять.</p>
    <div class="lt-pc-progress"><div class="lt-tl-bar"><div class="lt-tl-fill" id="lt-pc-fill" style="width:0%"></div></div><div class="lt-muted u-mt8" id="lt-pc-note">Готовлю…</div></div>
    <div id="lt-pc-body" hidden></div>
    <div class="lt-confirm-actions u-mt12">
      <button class="lt-btn" id="lt-pc-cancel">Закрыть</button>
      <button class="lt-btn lt-btn-primary" id="lt-pc-update-all" hidden disabled>Открепить всё отстающее</button>
    </div>
  </div>`;
  document.body.appendChild(wrap);
  const closeBtn = wrap.querySelector("#lt-pc-cancel");
  let cancelled = false;
  const finish = () => { cancelled = true; wrap.remove(); };
  closeBtn.addEventListener("click", finish);
  wrap.addEventListener("click", e => { if (e.target === wrap) finish(); });
  const fill = wrap.querySelector("#lt-pc-fill");
  const note = wrap.querySelector("#lt-pc-note");
  const stale = [];
  const noInfo = [];
  for (let i = 0; i < withLua.length; i++) {
    if (cancelled) return;
    const g = withLua[i];
    fill.style.width = `${Math.round(((i + 1) / withLua.length) * 100)}%`;
    note.textContent = `${i + 1} из ${withLua.length}: ${g.name || g.app_id}`;
    const text = await invoke("lt_read_lua", { appId: g.app_id }).catch(() => null);
    if (!text) continue;
    const lua = parseLua(text, g.app_id);
    const pins = Object.entries(lua.activePins || {});
    if (!pins.length) continue;
    const info = await ltDepotInfo(g.app_id).catch(() => null);
    if (!info) { noInfo.push(g); continue; }
    const behind = pins.map(([depot, gid]) => {
      const d = info.depots[depot];
      return d && d.gid && d.gid !== gid ? { depot, pinned: gid, latest: d.gid, name: d.name } : null;
    }).filter(Boolean);
    if (behind.length) stale.push({ game: g, behind });
  }
  if (cancelled) return;
  wrap.querySelector(".lt-pc-progress").hidden = true;
  const body = wrap.querySelector("#lt-pc-body");
  body.hidden = false;
  if (!stale.length) {
    body.innerHTML = `<div class="lt-ok u-mt8">Все закреплённые манифесты актуальные.${noInfo.length ? ` Пропущено ${noInfo.length}: Steam-депо не отвечает.` : ""}</div>`;
    closeBtn.textContent = "Готово";
    return;
  }
  const rows = stale.map((s, i) => `<tr>
    <td><input type="checkbox" class="lt-pc-pick" data-i="${i}" checked></td>
    <td><div><strong>${esc(s.game.name)}</strong></div><div class="lt-muted">App ID ${s.game.app_id}</div></td>
    <td>${s.behind.map(b => `<div>depot ${b.depot}${b.name ? ` · ${esc(b.name)}` : ""}</div><div class="lt-muted">${esc(b.pinned)} → ${esc(b.latest)}</div>`).join("")}</td>
  </tr>`).join("");
  body.innerHTML = `<p class="lt-muted">Нашёл ${stale.length} ${stale.length === 1 ? "игру" : stale.length < 5 ? "игры" : "игр"} с отстающим закреплением${noInfo.length ? `, ещё ${noInfo.length} пропущено` : ""}. Открепите, чтобы Steam взял актуальный манифест.</p>
    <div class="lt-pc-table"><table><thead><tr><th></th><th>Игра</th><th>Депо (закреплён → актуален)</th></tr></thead><tbody>${rows}</tbody></table></div>`;
  const goBtn = wrap.querySelector("#lt-pc-update-all");
  goBtn.hidden = false;
  const refreshGo = () => {
    const n = body.querySelectorAll(".lt-pc-pick:checked").length;
    goBtn.disabled = !n;
    goBtn.textContent = n ? `Открепить всё отстающее (${n})` : "Открепить всё отстающее";
  };
  body.querySelectorAll(".lt-pc-pick").forEach(cb => cb.addEventListener("change", refreshGo));
  refreshGo();
  goBtn.addEventListener("click", e => withBusy(e.currentTarget, async () => {
    const picks = [...body.querySelectorAll(".lt-pc-pick:checked")].map(cb => stale[parseInt(cb.dataset.i, 10)]);
    let done = 0;
    for (const s of picks) {
      try {
        let txt = await invoke("lt_read_lua", { appId: s.game.app_id });
        for (const b of s.behind) txt = setDepotLocked(txt, parseInt(b.depot, 10), false);
        await invoke("lt_write_lua", { appId: s.game.app_id, content: txt });
        done++;
      } catch (err) { console.warn("[pins-check]", s.game.app_id, err); }
    }
    toast(`Откреплено в ${done} ${done === 1 ? "игре" : done < 5 ? "играх" : "играх"}`, "ok");
    finish();
    if (currentPage === "manage") renderPage("manage");
  }));
}

async function bulkFetchAllManifests() {
  try {
    await ltEnsureFresh().catch(() => {});
    const r = await invoke("lt_fetch_missing_all", {
      token: ltSession()?.access_token || "",
      cacheHeaders: clientHeaders(),
    });
    const parts = [];
    if (r.fetched) parts.push(`Догружено ${r.fetched}`);
    if (r.present) parts.push(`уже было ${r.present}`);
    if (r.missing - r.fetched > 0) parts.push(`не хватает ${r.missing - r.fetched}`);
    toast(parts.join(" · ") || `Проверено игр: ${r.games}`, r.failed.length ? "warn" : "ok");
    if (r.failed.length) console.warn("[luatools] bulk manifest failures", r.failed);
    return r;
  } catch (e) { toast(errMsg(e), "error"); return null; }
}

function openManifestPairDialog() {
  return new Promise(resolve => {
    const wrap = document.createElement("div");
    wrap.className = "lt-confirm-overlay";
    wrap.innerHTML = `<div class="lt-confirm-box">
      <h3>Добавить манифест вручную</h3>
      <p class="lt-muted">Введите пару depot_id и manifest_gid. Файл будет скачан и положен в depotcache.</p>
      <div class="lt-row-gap u-mt8"><input type="text" class="lt-input lt-grow" id="lt-mp-depot" placeholder="depot_id (например, 440)" inputmode="numeric"></div>
      <div class="lt-row-gap u-mt8"><input type="text" class="lt-input lt-grow" id="lt-mp-gid" placeholder="manifest_gid (длинное число)" inputmode="numeric"></div>
      <div class="lt-row-gap u-mt8"><input type="text" class="lt-input lt-grow" id="lt-mp-app" placeholder="app_id (необязательно)" inputmode="numeric"></div>
      <div class="lt-confirm-actions u-mt12">
        <button class="lt-btn" data-d="no">Отмена</button>
        <button class="lt-btn lt-btn-primary" data-d="yes">Скачать</button>
      </div>
    </div>`;
    const finish = v => { wrap.remove(); resolve(v); };
    wrap.querySelector('[data-d="no"]').addEventListener("click", () => finish(null));
    wrap.querySelector('[data-d="yes"]').addEventListener("click", e => withBusy(e.currentTarget, async () => {
      const depot = parseInt(wrap.querySelector("#lt-mp-depot").value.trim(), 10);
      const gid = wrap.querySelector("#lt-mp-gid").value.trim();
      const app = parseInt(wrap.querySelector("#lt-mp-app").value.trim(), 10) || 0;
      if (!depot || !gid || !/^\d+$/.test(gid)) { toast("Укажите depot_id и manifest_gid (только цифры)", "warn"); return; }
      try {
        await invoke("lt_install_manifest_pair", {
          appId: app, depotId: depot, manifestGid: gid,
          token: ltSession()?.access_token || "", cacheHeaders: clientHeaders(),
        });
        toast(`Готово: ${depot}_${gid}.manifest`, "ok");
        finish({ depot, gid, app });
      } catch (err) { toast(errMsg(err), "error"); }
    }));
    wrap.addEventListener("click", e => { if (e.target === wrap) finish(null); });
    document.body.appendChild(wrap);
    setTimeout(() => wrap.querySelector("#lt-mp-depot")?.focus(), 30);
  });
}

async function openOrphanCleanupDialog() {
  let scan;
  try { scan = await invoke("lt_scan_orphan_manifests"); }
  catch (e) { toast(errMsg(e), "error"); return; }
  const wrap = document.createElement("div");
  wrap.className = "lt-confirm-overlay";
  const rows = scan.orphans.map(o => `<tr>
    <td><input type="checkbox" class="lt-orph-pick" data-name="${esc(o.name)}" checked></td>
    <td>${esc(o.name)}</td>
    <td>${o.depot_id ?? "—"}</td>
    <td>${fmtSize(o.size)}</td>
  </tr>`).join("");
  wrap.innerHTML = `<div class="lt-confirm-box lt-diff-modal">
    <h3>Неиспользуемые манифесты</h3>
    <p class="lt-muted">Всего в depotcache: ${scan.total}. Из них не привязаны ни к одному lua: ${scan.orphans.length} (${fmtSize(scan.orphan_bytes)}). Эти файлы можно удалить — Steam их больше не читает.</p>
    ${scan.orphans.length ? `<div class="lt-diff-box"><table class="lt-table"><thead><tr><th><input type="checkbox" id="lt-orph-all" checked></th><th>Файл</th><th>Депо</th><th>Размер</th></tr></thead><tbody>${rows}</tbody></table></div>` : '<p class="lt-muted">Orphan-манифестов не найдено.</p>'}
    <div class="lt-confirm-actions u-mt12">
      <button class="lt-btn" data-d="no">Закрыть</button>
      ${scan.orphans.length ? '<button class="lt-btn lt-btn-primary" data-d="yes">Удалить выбранные</button>' : ""}
    </div>
  </div>`;
  const finish = () => wrap.remove();
  wrap.querySelector('[data-d="no"]').addEventListener("click", finish);
  wrap.querySelector("#lt-orph-all")?.addEventListener("change", e => {
    wrap.querySelectorAll(".lt-orph-pick").forEach(c => { c.checked = e.target.checked; });
  });
  wrap.querySelector('[data-d="yes"]')?.addEventListener("click", async () => {
    const names = [...wrap.querySelectorAll(".lt-orph-pick:checked")].map(c => c.dataset.name);
    if (!names.length) { finish(); return; }
    try {
      const deleted = await invoke("lt_delete_orphan_manifests", { names });
      toast(`Удалено файлов: ${deleted}`, "ok");
    } catch (e) { toast(errMsg(e), "error"); }
    finish();
  });
  wrap.addEventListener("click", e => { if (e.target === wrap) finish(); });
  document.body.appendChild(wrap);
}

function gameSelectHtml(id, selected) {
  return `<select class="lt-select lt-grow" id="${id}">${installedList.map(i => `<option value="${i.app_id}" ${i.app_id === selected ? "selected" : ""}>${esc(gameName(i.app_id))} · ${i.app_id}</option>`).join("")}</select>`;
}

async function openSmokeApiDialog(preselect) {
  if (!installedList.length) { toast("Сначала добавьте игру через LuaProject", "warn"); return; }
  const wrap = document.createElement("div");
  wrap.className = "lt-confirm-overlay";
  const first = preselect || toolsState.appId || installedList[0].app_id;
  wrap.innerHTML = `<div class="lt-confirm-box lt-diff-modal">
    <h3>SmokeAPI · анлокер DLC</h3>
    <p class="lt-muted">Подменяет steam_api(64).dll в папке игры и выдаёт все DLC без покупки.</p>
    <div class="lt-row-gap u-mt8">${gameSelectHtml("lt-smk-app", first)}</div>
    <div class="lt-info-row u-mt8" id="lt-smk-status">Статус: …</div>
    <label class="lt-info-row u-mt8"><input type="checkbox" id="lt-smk-unlock" checked> unlock_all (разрешить все DLC)</label>
    <label class="lt-info-row"><input type="checkbox" id="lt-smk-log"> включить логи SmokeAPI</label>
    <p class="lt-muted u-mt8">DLC-ID через запятую или с новой строки, оставить пусто = только unlock_all.</p>
    <textarea class="lt-input u-mt4" id="lt-smk-dlcs" rows="4" placeholder="12345, 23456"></textarea>
    <div class="lt-confirm-actions u-mt12">
      <button class="lt-btn" data-d="no">Закрыть</button>
      <button class="lt-btn" id="lt-smk-uninst">Снять</button>
      <button class="lt-btn" id="lt-smk-cfg">Записать config</button>
      <button class="lt-btn lt-btn-primary" id="lt-smk-inst">Установить</button>
    </div>
  </div>`;
  const finish = () => wrap.remove();
  wrap.querySelector('[data-d="no"]').addEventListener("click", finish);
  wrap.addEventListener("click", e => { if (e.target === wrap) finish(); });
  const sel = wrap.querySelector("#lt-smk-app");
  const statusEl = wrap.querySelector("#lt-smk-status");
  const refreshStatus = async () => {
    const appId = parseInt(sel.value, 10);
    statusEl.textContent = "Статус: …";
    try {
      const on = await invoke("lt_smokeapi_status", { appId });
      statusEl.innerHTML = on ? `<span class="lt-pill is-ok">${UI_ICONS.check} установлен</span>` : '<span class="lt-pill">не установлен</span>';
    } catch (e) { statusEl.textContent = "Статус: " + errMsg(e); }
  };
  sel.addEventListener("change", refreshStatus);
  refreshStatus();
  const parseDlcList = () => (wrap.querySelector("#lt-smk-dlcs").value || "")
    .split(/[\s,;]+/).map(s => parseInt(s, 10)).filter(x => x > 0)
    .map(id => ({ id, name: null }));
  wrap.querySelector("#lt-smk-inst").addEventListener("click", e => withBusy(e.currentTarget, async () => {
    const appId = parseInt(sel.value, 10);
    try {
      const msg = await invoke("lt_smokeapi_install", { appId });
      toast(msg, "ok");
      await invoke("lt_smokeapi_write_config", {
        appId,
        unlockAll: wrap.querySelector("#lt-smk-unlock").checked,
        dlcs: parseDlcList(),
        logging: wrap.querySelector("#lt-smk-log").checked,
      }).catch(() => {});
      await refreshStatus();
    } catch (err) { toast(errMsg(err), "error"); }
  }));
  wrap.querySelector("#lt-smk-cfg").addEventListener("click", e => withBusy(e.currentTarget, async () => {
    const appId = parseInt(sel.value, 10);
    try {
      const msg = await invoke("lt_smokeapi_write_config", {
        appId,
        unlockAll: wrap.querySelector("#lt-smk-unlock").checked,
        dlcs: parseDlcList(),
        logging: wrap.querySelector("#lt-smk-log").checked,
      });
      toast(msg, "ok");
    } catch (err) { toast(errMsg(err), "error"); }
  }));
  wrap.querySelector("#lt-smk-uninst").addEventListener("click", e => withBusy(e.currentTarget, async () => {
    const appId = parseInt(sel.value, 10);
    if (!await confirmAction("Вернуть оригинальные steam_api.dll и удалить SmokeAPI.config.json?")) return;
    try { await invoke("lt_smokeapi_uninstall", { appId }); toast("Снято", "ok"); await refreshStatus(); }
    catch (err) { toast(errMsg(err), "error"); }
  }));
  document.body.appendChild(wrap);
}

async function openDlcGeneratorDialog(preselect) {
  const first = preselect || toolsState.appId || installedList[0]?.app_id || 0;
  const wrap = document.createElement("div");
  wrap.className = "lt-confirm-overlay";
  wrap.innerHTML = `<div class="lt-confirm-box lt-diff-modal">
    <h3>Генератор DLC</h3>
    <p class="lt-muted">Вытаскивает список DLC для AppID из магазина Steam и собирает lua с addappid-строками (плюс SmokeAPI-конфиг).</p>
    <div class="lt-row-gap u-mt8"><input type="text" class="lt-input lt-grow" id="lt-dlc-appid" placeholder="AppID базовой игры" value="${first || ""}" inputmode="numeric">
      <button class="lt-btn" id="lt-dlc-fetch">Загрузить</button></div>
    <div class="lt-info-row u-mt8" id="lt-dlc-summary"></div>
    <div class="lt-diff-box u-mt8" id="lt-dlc-list" style="min-height:120px;max-height:260px;overflow:auto"></div>
    <div class="lt-confirm-actions u-mt12">
      <button class="lt-btn" data-d="no">Закрыть</button>
      <button class="lt-btn" id="lt-dlc-smoke" disabled>В SmokeAPI config</button>
      <button class="lt-btn lt-btn-primary" id="lt-dlc-write" disabled>Записать lua</button>
    </div>
  </div>`;
  let dlcIds = [];
  let baseName = "";
  const summary = wrap.querySelector("#lt-dlc-summary");
  const listEl = wrap.querySelector("#lt-dlc-list");
  const render = () => {
    if (!dlcIds.length) { listEl.innerHTML = '<p class="lt-muted">Нет DLC для показа.</p>'; return; }
    listEl.innerHTML = `<table class="lt-table"><thead><tr><th><input type="checkbox" id="lt-dlc-all" checked></th><th>DLC AppID</th></tr></thead><tbody>${
      dlcIds.map(id => `<tr><td><input type="checkbox" class="lt-dlc-pick" data-id="${id}" checked></td><td>${id}</td></tr>`).join("")}</tbody></table>`;
    listEl.querySelector("#lt-dlc-all").addEventListener("change", e => {
      listEl.querySelectorAll(".lt-dlc-pick").forEach(c => { c.checked = e.target.checked; });
    });
  };
  const pickIds = () => [...listEl.querySelectorAll(".lt-dlc-pick:checked")].map(c => parseInt(c.dataset.id, 10));
  wrap.querySelector("#lt-dlc-fetch").addEventListener("click", e => withBusy(e.currentTarget, async () => {
    const appId = parseInt(wrap.querySelector("#lt-dlc-appid").value, 10);
    if (!appId) { toast("Укажите AppID", "warn"); return; }
    const d = await ltGameDetails(String(appId)).catch(() => null);
    if (!d) { summary.textContent = "Не удалось получить appdetails."; return; }
    baseName = d.name || "";
    dlcIds = Array.isArray(d.dlc) ? d.dlc.slice() : [];
    summary.innerHTML = `<strong>${esc(baseName || `App ${appId}`)}</strong> · DLC: ${dlcIds.length}`;
    render();
    wrap.querySelector("#lt-dlc-write").disabled = !dlcIds.length;
    wrap.querySelector("#lt-dlc-smoke").disabled = !installedList.some(i => i.app_id === appId) || !dlcIds.length;
  }));
  wrap.querySelector("#lt-dlc-write").addEventListener("click", e => withBusy(e.currentTarget, async () => {
    const appId = parseInt(wrap.querySelector("#lt-dlc-appid").value, 10);
    const ids = pickIds();
    if (!ids.length) { toast("Нет отмеченных DLC", "warn"); return; }
    let existing = "";
    try { existing = await invoke("lt_read_lua", { appId }); } catch { }
    const header = existing.trim() ? existing.trimEnd() + "\n" : `addappid(${appId})\n`;
    const have = new Set((existing.match(/addappid\s*\(\s*(\d+)/gi) || []).map(s => s.match(/(\d+)/)[1]));
    const extra = ids.filter(id => !have.has(String(id))).map(id => `addappid(${id}) -- DLC`).join("\n");
    if (!extra) { toast("Все DLC уже есть в lua", "info"); return; }
    const content = header + extra + "\n";
    if (!await confirmAction(`Записать lua для ${appId}? Будет добавлено строк: ${extra.split("\n").length}`, "Записать")) return;
    try { await invoke("lt_write_lua", { appId, content }); toast("Lua обновлён", "ok"); }
    catch (err) { toast(errMsg(err), "error"); }
  }));
  wrap.querySelector("#lt-dlc-smoke").addEventListener("click", e => withBusy(e.currentTarget, async () => {
    const appId = parseInt(wrap.querySelector("#lt-dlc-appid").value, 10);
    const ids = pickIds();
    try {
      const msg = await invoke("lt_smokeapi_write_config", {
        appId, unlockAll: false, dlcs: ids.map(id => ({ id, name: null })), logging: false,
      });
      toast(msg, "ok");
    } catch (err) { toast(errMsg(err), "error"); }
  }));
  const close = () => wrap.remove();
  wrap.querySelector('[data-d="no"]').addEventListener("click", close);
  wrap.addEventListener("click", e => { if (e.target === wrap) close(); });
  document.body.appendChild(wrap);
  if (first) wrap.querySelector("#lt-dlc-fetch").click();
}

async function openOnlineFixDialog(preselect) {
  const first = preselect || toolsState.appId || installedList[0]?.app_id || 0;
  const wrap = document.createElement("div");
  wrap.className = "lt-confirm-overlay";
  const curName = first ? gameName(first) : "";
  wrap.innerHTML = `<div class="lt-confirm-box lt-diff-modal" style="max-width:720px">
    <h3>Online-Fix помощник</h3>
    <p class="lt-muted">Ищу страницу игры на online-fix.me, вытаскиваю ссылки и пароль. Для установки — скачайте архив и примените его к папке игры (бэкап делается автоматически).</p>
    <div class="lt-row-gap u-mt8">${gameSelectHtml("lt-of-app", first || installedList[0]?.app_id)}</div>
    <div class="lt-row-gap u-mt8">
      <input type="text" class="lt-input lt-grow" id="lt-of-name" placeholder="Название для поиска" value="${esc(curName)}">
      <button class="lt-btn" id="lt-of-search">Искать</button>
      <button class="lt-btn" id="lt-of-google" title="Открыть site:online-fix.me в Google">В Google</button>
    </div>
    <div class="lt-row-gap u-mt4" style="font-size:.78rem">
      <span class="lt-muted" id="lt-of-cf-status">…</span>
      <button class="lt-btn lt-btn-sm" id="lt-of-cf-solve" title="Открыть online-fix.me в окне приложения и забрать cookie">${UI_ICONS.ok} Пройти проверку CF</button>
      <button class="lt-btn lt-btn-sm" id="lt-of-cf-clear" title="Сбросить сохранённые cookie Cloudflare">Сбросить</button>
    </div>
    <div id="lt-of-results" class="lt-diff-box u-mt8" style="min-height:120px;max-height:260px;overflow:auto"></div>
    <div id="lt-of-detail" class="u-mt8"></div>
    <div class="lt-confirm-actions u-mt12">
      <button class="lt-btn" data-d="no">Закрыть</button>
      <button class="lt-btn lt-btn-primary" id="lt-of-apply">Применить zip к игре</button>
    </div>
  </div>`;
  const close = () => wrap.remove();
  wrap.querySelector('[data-d="no"]').addEventListener("click", close);
  wrap.addEventListener("click", e => { if (e.target === wrap) close(); });
  const results = wrap.querySelector("#lt-of-results");
  const detail = wrap.querySelector("#lt-of-detail");
  results.innerHTML = '<p class="lt-muted">Нажмите «Искать».</p>';

  wrap.querySelector("#lt-of-app").addEventListener("change", e => {
    const id = parseInt(e.target.value, 10);
    wrap.querySelector("#lt-of-name").value = gameName(id);
  });
  const renderDetail = (page) => {
    if (!page) { detail.innerHTML = ""; return; }
    const meta = [];
    if (page.release_date) meta.push(`Выход: ${esc(page.release_date)}`);
    if (page.size) meta.push(`Размер: ${esc(page.size)}`);
    if (page.password) meta.push(`Пароль: <code>${esc(page.password)}</code> <button class="lt-btn lt-btn-sm" id="lt-of-copypw">Копировать</button>`);
    const links = page.download_links.map(l => `<li><span class="lt-muted">${esc(l.label)}</span> · <a href="#" data-of-open="${esc(l.url)}">${esc(l.url)}</a></li>`).join("");
    detail.innerHTML = `<div class="lt-panel">
      <h4>${esc(page.title || "Без названия")}</h4>
      <div class="lt-muted u-mt4">${meta.join(" · ") || "Нет мета-данных на странице."}</div>
      ${page.notes.length ? `<div class="u-mt4">${page.notes.map(n => `<span class="lt-pill">${esc(n)}</span>`).join(" ")}</div>` : ""}
      ${links ? `<p class="u-mt8"><strong>Ссылки</strong></p><ul class="lt-of-links">${links}</ul>` : '<p class="lt-muted u-mt8">Прямых ссылок не найдено — архив обычно за кнопкой «Скачать» на самой странице.</p>'}
      <div class="lt-row-gap u-mt8"><button class="lt-btn lt-btn-sm" id="lt-of-open-page">Открыть страницу в браузере</button></div>
    </div>`;
    detail.querySelector("#lt-of-copypw")?.addEventListener("click", () => {
      navigator.clipboard.writeText(page.password).then(() => toast("Пароль скопирован", "ok"));
    });
    detail.querySelector("#lt-of-open-page")?.addEventListener("click", () => openExternal(page.url));
    detail.querySelectorAll("[data-of-open]").forEach(a => a.addEventListener("click", e => {
      e.preventDefault(); openExternal(a.dataset.ofOpen);
    }));
  };
  const loadPage = async (url) => {
    detail.innerHTML = '<p class="lt-muted">Читаю страницу…</p>';
    try { renderDetail(await invoke("lt_onlinefix_page", { url })); return; }
    catch (err) {
      if (isCfError(err) && await promptCf()) {
        try { renderDetail(await invoke("lt_onlinefix_page", { url })); return; }
        catch (err2) { detail.innerHTML = `<p class="lt-error">${esc(errMsg(err2))}</p>`; return; }
      }
      detail.innerHTML = `<p class="lt-error">${esc(errMsg(err))}</p>`;
    }
  };
  const renderResults = (list) => {
    if (!list.length) { results.innerHTML = '<p class="lt-muted">Ничего не нашлось.</p>'; return; }
    results.innerHTML = list.map(r => `<div class="lt-of-row" data-of-url="${esc(r.url)}">
      ${r.image ? `<img src="${esc(r.image.startsWith("http") ? r.image : "https://online-fix.me" + r.image)}" alt="" loading="lazy">` : ""}
      <div><strong>${esc(r.title)}</strong><br><span class="lt-muted">${esc(r.url)}</span></div>
    </div>`).join("");
    results.querySelectorAll(".lt-of-row").forEach(row => row.addEventListener("click", () => loadPage(row.dataset.ofUrl)));
  };

  const cfStatusEl = wrap.querySelector("#lt-of-cf-status");
  const refreshCfStatus = async () => {
    try {
      const on = await invoke("lt_onlinefix_cf_status");
      cfStatusEl.innerHTML = on ? `<span class="lt-pill is-ok">${UI_ICONS.check} cookie Cloudflare сохранены</span>` : '<span class="lt-pill">cookie не сохранены</span>';
    } catch { cfStatusEl.textContent = ""; }
  };
  refreshCfStatus();
  const isCfError = e => /CF_CHALLENGE/i.test(errMsg(e));
  const promptCf = async () => {
    const ok = await confirmAction("Cloudflare просит проверку. Открыть страницу в окне приложения — вы нажмёте «I'm not a robot», а cookie сохранится автоматически.", "Открыть");
    if (!ok) return false;
    try { toast(await invoke("lt_onlinefix_solve_cf"), "ok"); await refreshCfStatus(); return true; }
    catch (e) { toast(errMsg(e), "error"); return false; }
  };
  wrap.querySelector("#lt-of-cf-solve").addEventListener("click", () => promptCf());
  wrap.querySelector("#lt-of-cf-clear").addEventListener("click", async () => {
    try { await invoke("lt_onlinefix_cf_clear"); toast("Сброшено", "ok"); await refreshCfStatus(); }
    catch (e) { toast(errMsg(e), "error"); }
  });

  const runSearch = async () => {
    const q = wrap.querySelector("#lt-of-name").value.trim();
    if (!q) { toast("Введите название", "warn"); return; }
    results.innerHTML = '<p class="lt-muted">Ищу…</p>';
    detail.innerHTML = "";
    try { renderResults(await invoke("lt_onlinefix_search", { query: q })); }
    catch (err) {
      if (isCfError(err) && await promptCf()) {
        try { renderResults(await invoke("lt_onlinefix_search", { query: q })); return; }
        catch (err2) { results.innerHTML = `<p class="lt-error">${esc(errMsg(err2))}</p>`; return; }
      }
      results.innerHTML = `<p class="lt-error">${esc(errMsg(err))}</p>`;
    }
  };
  wrap.querySelector("#lt-of-search").addEventListener("click", e => withBusy(e.currentTarget, runSearch));
  wrap.querySelector("#lt-of-google").addEventListener("click", e => withBusy(e.currentTarget, async () => {
    const q = wrap.querySelector("#lt-of-name").value.trim();
    if (!q) { toast("Введите название", "warn"); return; }
    try { await invoke("lt_open_onlinefix", { gameName: q }); } catch (err) { toast(errMsg(err), "error"); }
  }));
  wrap.querySelector("#lt-of-apply").addEventListener("click", e => withBusy(e.currentTarget, async () => {
    const appId = parseInt(wrap.querySelector("#lt-of-app").value, 10);
    if (!appId) { toast("Сначала добавьте игру через LuaProject", "warn"); return; }
    try {
      const path = await pickInputFile({ filters: [{ name: "Online-Fix", extensions: ["zip"] }] });
      if (!path) return;
      const r = await invoke("lt_apply_fix", { appId, zipPath: path });
      toast(`Распаковано файлов: ${r?.files ?? "?"}`, "ok");
    } catch (err) { toast(errMsg(err), "error"); }
  }));
  document.body.appendChild(wrap);
  if (curName) wrap.querySelector("#lt-of-search").click();
}

async function ensureManifests(appId) {
  try {
    await ltEnsureFresh().catch(() => {});
    const r = await invoke("lt_fetch_missing_manifests", { appId, token: ltSession()?.access_token || "", cacheHeaders: clientHeaders() });
    if (r.fetched) toast(`Догружено манифестов: ${r.fetched}`, "ok");
    if (r.failed.length) toast(`Манифесты не найдены: ${r.failed.join(", ")}`, "warn");
  } catch { }
}

async function handleStoreAdd(appId) {
  if (!appId) return;
  const status = text => invoke("lt_store_status", { appId, text }).catch(() => {});
  status("Ищу источник…");
  try {
    const name = (await ltGameDetails(String(appId)).catch(() => null))?.name || (await ensureNames([appId]), gameName(appId));
    let src = null;
    if (ltIsLoggedIn()) {
      const sources = await ltCheckSources(String(appId)).catch(() => ({}));
      src = Object.entries(sources).find(([, v]) => v === "available")?.[0] || null;
    }
    if (src) await doDownload(appId, src, name);
    else if (ltConfig.src_hubcap && ltConfig.hubcap_key) await doAltDownload(appId, "hubcap", name);
    else if (ltConfig.src_kernelua && ltConfig.kernelua_token) await doAltDownload(appId, "kernelua", name);
    else { status(ltIsLoggedIn() ? "Нет источников" : "Войдите в LuaProject"); return; }
    status(installedList.some(i => i.app_id === appId) ? "Добавлено ✓. Перезапустите Steam" : "Не удалось (см. LuaProject)");
  } catch (e) { status("Ошибка: " + errMsg(e)); }
}

async function doAltDownload(appId, alt, gameName) {
  const key = `${appId}:${alt}`;
  if (inflight.has(key)) { toast("Уже скачивается", "info"); return; }
  inflight.add(key);
  const item = queueAdd(`${gameName || appId} (${alt})`, appId);
  retryFns.set(item.id, () => doAltDownload(appId, alt, gameName));
  if (currentPage === "downloads") renderPage("downloads");
  try { await queueTurn(item); } catch { inflight.delete(key); return; }
  queueStatus(item, "downloading", 0);
  try {
    let zipPath = null;
    if (alt === "server") {
      try { zipPath = await invoke("lt_cache_get", { key: `man:${appId}:*`, headers: clientHeaders(), destDir: await getTmpDir() }); }
      catch { }
      if (zipPath) toast("Взято из кэша студии", "info");
      else throw new Error("На сервере этой игры нет");
    } else {
      if (alt === "hubcap") zipPath = await invoke("lt_hubcap_fetch", { appId, apiKey: ltConfig.hubcap_key });
      else if (alt === "kernelua") zipPath = await invoke("lt_kernelua_fetch", { appId, token: ltConfig.kernelua_token });
      else throw new Error("Неизвестный источник");
      invoke("lt_cache_put", { key: `man:${appId}:${alt}`, label: `${gameName || appId} · ${alt === "hubcap" ? "Hubcap" : "KerneLua"}`, path: zipPath, headers: clientHeaders() }).catch(() => {});
    }
    item._destPath = zipPath;
    const ov = await confirmOverwriteWithDiff(appId, zipPath);
    if (!ov.ok) { queueDone(item, false, "Отменено"); return; }
    queueStatus(item, "installing", 100);
    const result = await invoke("lt_install_file", { path: zipPath, appId, autoUpdate: true, keepPins: ov.keepPins });
    queueDone(item, true);
    toast(`Установлено${result.manifest_count ? `: ${result.manifest_count} манифестов` : ""}`, "ok");
    installedList = await fetchInstalled();
    await ensureManifests(appId);
    openDetail(appId);
  } catch (e) { queueDone(item, false, errMsg(e)); toast(errMsg(e), "error"); }
  finally { inflight.delete(key); }
}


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
    ensureNames([appId]),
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
      toast(n ? `${name}: обновлено депо (${n})` : "Закреплённые депо уже актуальны", "ok");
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
      installedList = await fetchInstalled();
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
    installedList = await fetchInstalled();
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
      toast("Открыл вход заново. Если lua.tools снова отвечает ошибкой, попробуйте «Код от бота».", "info");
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
