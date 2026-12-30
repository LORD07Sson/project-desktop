import { $, esc } from "./utils.js";
import { apiGet, apiPost, openSheet, dismissSheet, toast, mediaUrl } from "./api.js";
import { can, state } from "./state.js";
import { openExternal, pickOutputFile } from "./tauri.js";
import { downloadFile } from "./transfer.js";
import { loadA365 } from "./a365.js";
import { loadPostCheck, countPostCheck } from "./post-check.js";
import { mountPublishBanner, KODIK_MAIN, KODIK_MORE, KODIK_RULES } from "./publish-requests.js";
import { pressDone } from "./motion.js";
import { iconHtml } from "./icons.js";
import { playSfx } from "./ui-sfx.js";
import { imgProxy } from "./title-page.js";

const CABINET = "https://bd.kodikres.com";
const PART_KEY = "project-uploads-part";
const VIEW_KEY = "project-kodik-view";

const VIEWS = [["upload", "Заливка"], ["converter", "Конвертер"], ["catalog", "Каталог"], ["translations", "Озвучки"], ["stats", "Статистика"]];
const SITE_VIEWS = [["iframe", "Ссылка на плеер", "link"], ["dumps", "Файлы базы", "box"], ["api", "API", "server"], ["player", "API плеера", "tv"],
  ["scripts", "Скрипты", "puzzle"], ["dle", "Модули DLE", "wrench"], ["faq", "Вопросы", "chat"]];
const isSite = v => SITE_VIEWS.some(([k]) => k === v);
let siteOpen = false;

const store = {
  get: (k, d) => { try { return localStorage.getItem(k) || d; } catch (_) { return d; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch (_) { } },
};

let view = store.get(VIEW_KEY, "catalog");
const CAT_PAGE_SIZE = 36;
const cat = { q: "", types: "anime-serial,anime", status: "", genre: "", year: "", country: "", quality: "", adult: false, ours: false, sort: "updated_at", items: [], next: "", loading: false, page: 1 };
const CAT_KEY = "project-kodik-catalog";
const CAT_SORTS = [["updated_at", "Обновления", "Последние обновления"], ["created_at", "Новые в базе", "Новые в базе"], ["shikimori_rating", "Рейтинг Shikimori", "Лучшие по Shikimori"], ["kinopoisk_rating", "Рейтинг КиноПоиска", "Лучшие по КиноПоиску"]];
const CAT_SAVED = ["types", "status", "genre", "year", "country", "quality", "adult", "ours", "sort"];
try {
  const s = JSON.parse(localStorage.getItem(CAT_KEY) || "{}");
  for (const k of CAT_SAVED) if (k in s && typeof s[k] === typeof cat[k]) cat[k] = s[k];
  if (!CAT_SORTS.some(([v]) => v === cat.sort)) cat.sort = "updated_at";
  if (!["anime-serial,anime", "anime-serial", "anime", ""].includes(cat.types)) cat.types = "anime-serial,anime";
  if (!["", "ongoing", "released", "anons"].includes(cat.status)) cat.status = "";
} catch (_) { }
const saveCat = () => store.set(CAT_KEY, JSON.stringify(Object.fromEntries(CAT_SAVED.map(k => [k, cat[k]]))));
const UP_HIDE_KEY = "project-kodik-up-missing";
const ADULT_GENRES = /^(эротика|хентай|erotica|hentai)$/i;
const isAdult = r => {
  const m = r.material_data || {};
  return [...(m.anime_genres || []), ...(m.genres || []), ...(m.all_genres || [])].some(g => ADULT_GENRES.test(String(g).trim()));
};
const facets = {};
const PROGRESS_KEY = "project-kodik-progress";

function progressAll() { try { return JSON.parse(localStorage.getItem(PROGRESS_KEY) || "{}"); } catch (_) { return {}; } }
function progressOf(link) { return progressAll()[(link || "").split("?")[0]] || null; }
function saveProgress(link, patch) {
  const all = progressAll();
  const key = (link || "").split("?")[0];
  all[key] = { ...(all[key] || {}), ...patch, at: Date.now() };
  const keys = Object.keys(all);
  if (keys.length > 300) keys.sort((a, b) => all[a].at - all[b].at).slice(0, keys.length - 300).forEach(k => delete all[k]);
  try { localStorage.setItem(PROGRESS_KEY, JSON.stringify(all)); } catch (_) { }
}
const clock = sec => { sec = Math.max(0, Math.round(sec || 0)); const h = Math.floor(sec / 3600), m = Math.floor(sec / 60) % 60, x = String(sec % 60).padStart(2, "0"); return h ? `${h}:${String(m).padStart(2, "0")}:${x}` : `${m}:${x}`; };

async function loadFacets(types) {
  const key = types || "all";
  if (facets[key]) return facets[key];
  const q = types ? { types } : {};
  const [g, y, c, ql] = await Promise.all(["genres", "years", "countries", "qualities/v2"].map(r =>
    apiGet(`/kodik/api/${r}`, r === "years" ? q : r === "genres" ? { ...q, sort: "count", genres_type: "all" } : { ...q, sort: "count" }).then(d => d.results || []).catch(() => [])));
  const byTitle = new Map();
  for (const x of g) {
    const k = String(x.title || "").trim().toLowerCase();
    const prev = byTitle.get(k);
    if (!prev || (x.count || 0) > (prev.count || 0)) byTitle.set(k, x);
  }
  const genres = [...byTitle.values()].sort((a, b) => (b.count || 0) - (a.count || 0));
  facets[key] = { genres, years: y, countries: c, qualities: ql };
  return facets[key];
}


export async function loadUploads() {
  const canA365 = can("a365.view") || can("a365.upload");
  const canKodik = can("kodik.view") || can("kodik.upload");
  let part = store.get(PART_KEY, "a365");
  if (part === "a365" && !canA365 && canKodik) part = "kodik";
  if (part === "kodik" && !canKodik && canA365) part = "a365";
  const canCheck = state.isAdmin;
  if (part === "check" && !canCheck) part = canA365 ? "a365" : "kodik";
  const sw = $("#uploads-switch");
  if (sw && !sw.dataset.wired) {
    sw.dataset.wired = "1";
    sw.addEventListener("click", e => {
      const b = e.target.closest("[data-part]");
      if (!b || b.hidden) return;
      store.set(PART_KEY, b.dataset.part);
      loadUploads();
    });
  }
  sw?.querySelectorAll("[data-part]").forEach(b => {
    const allowed = b.dataset.part === "a365" ? canA365 : b.dataset.part === "check" ? canCheck : canKodik;
    b.hidden = !allowed;
    const on = b.dataset.part === part;
    b.classList.toggle("on", on);
    b.setAttribute("aria-selected", on);
  });
  $("#a365-body").hidden = part !== "a365" || !canA365;
  $("#kodik-body").hidden = part !== "kodik" || !canKodik;
  $("#post-check-body").hidden = part !== "check" || !canCheck;
  if (part === "check" && canCheck) return loadPostCheck();
  if (canCheck) countPostCheck();
  if (part === "kodik" && canKodik) return loadKodik();
  if (canA365) return loadA365();
  return false;
}

let account = null;
const isOurs = t => !!account && (Number(t?.id) === account.translation_id || (!!account.translation_title && t?.title === account.translation_title));
const oursName = () => account?.translation_title || "нашей озвучки";
export async function loadKodik() {
  if (!account) account = await apiGet("/kodik/account").catch(() => null);
  const root = $("#kodik-body");
  if (!root) return false;
  if (!root.dataset.wired) {
    root.dataset.wired = "1";
    root.addEventListener("click", onClick);
  }
  root.innerHTML = `
    <div class="kk-head">
      <div class="page-header"><div><span class="kd-label">Публикация · bd.kodikres.com</span><h1>Kodik</h1></div></div>
      <div class="kk-head-right">
        <div class="kk-acc${account?.login ? " ok" : ""}"><i></i><div>
          <b>${account?.login ? esc(account.login) : "Кабинет Kodik"}</b>
          <span>${account?.translation_title ? `озвучка «${esc(account.translation_title)}» · база, API, плееры` : "база, API, плееры"}</span>
        </div></div>
        <button type="button" class="btn ghost sm" data-kk-open="/">Кабинет ↗</button>
      </div>
    </div>
    <div class="kk-views">
      <div class="a3-seg" role="tablist">${VIEWS.map(([k, t]) => `<button type="button" role="tab" data-kk-view="${k}">${t}</button>`).join("")}</div>
      <div class="kk-site">
        <button type="button" class="kk-site-b" data-kk-site title="Плеер на своём сайте: ссылки, скрипты, API">${iconHtml("globe")}<span>Для сайта</span><i></i></button>
        <div class="kk-site-w"><div class="kk-site-in" role="tablist">${SITE_VIEWS.map(([k, t, ic], n) => `<button type="button" role="tab" style="--n:${n}" data-kk-view="${k}">${iconHtml(ic)}<span>${t}</span></button>`).join("")}</div></div>
      </div>
    </div>
    <div class="kk-body"></div>`;
  siteOpen = isSite(view);
  syncViews(root);
  await RENDER[view](root.querySelector(".kk-body"));
  return true;
}

function syncViews(root) {
  root.querySelectorAll("[data-kk-view]").forEach(b => {
    const on = b.dataset.kkView === view;
    b.classList.toggle("on", on);
    b.setAttribute("aria-selected", on);
    if (b.closest(".kk-site")) b.tabIndex = siteOpen ? 0 : -1;
  });
  root.querySelector(".kk-site").classList.toggle("open", siteOpen);
  root.querySelector("[data-kk-site]").setAttribute("aria-expanded", siteOpen);
}

function showView(root, next) {
  view = next;
  store.set(VIEW_KEY, view);
  siteOpen = isSite(view);
  syncViews(root);
  const old = root.querySelector(".kk-body");
  const box = document.createElement("div");
  box.className = "kk-body kk-body-in";
  old.replaceWith(box);
  RENDER[view](box);
}

const openLink = url => openExternal(url).catch(err => toast(`Не удалось открыть ссылку: ${err?.message || err}`, "error"));

function onClick(e) {
  const v = e.target.closest("[data-kk-view]");
  if (v) { if (v.dataset.kkView !== view) showView(e.currentTarget, v.dataset.kkView); return; }
  if (e.target.closest("[data-kk-site]")) { siteOpen = !siteOpen; syncViews(e.currentTarget); return; }
  const open = e.target.closest("[data-kk-open]");
  if (open) { openLink(CABINET + open.dataset.kkOpen); return; }
  const copy = e.target.closest("[data-kk-copy]");
  if (copy) {
    const src = copy.dataset.kkCopy ? copy.dataset.kkCopy : copy.closest(".kk-code")?.querySelector("pre")?.textContent;
    navigator.clipboard.writeText(src || "").then(() => {
      if (copy.classList.contains("kk-trow")) {
        copy.classList.add("copied");
        setTimeout(() => copy.classList.remove("copied"), 1200);
        return;
      }
      if (copy.classList.contains("pd-ok")) return;
      const was = copy.innerHTML;
      pressDone(copy, "Скопировано", 1200).then(() => { copy.classList.remove("pd-ok"); copy.innerHTML = was; copy.style.minWidth = ""; });
    }, () => toast("Не удалось скопировать", "error"));
  }
}

const codeBlock = (text, label = "") => `<div class="kk-code">${label ? `<div class="kk-code-h">${esc(label)}</div>` : ""}<pre>${esc(text)}</pre><button type="button" class="btn ghost" data-kk-copy>Копировать</button></div>`;
const table = (head, rows) => `<div class="kk-table"><table><thead><tr>${head.map(h => `<th>${esc(h)}</th>`).join("")}</tr></thead><tbody>${rows.map(r => `<tr>${r.map((c, i) => `<td>${i === 0 ? `<code>${esc(c)}</code>` : esc(c)}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
const playerUrl = link => (link || "").startsWith("//") ? `https:${link}` : link;


const fullDubs = new Map();

function groupResults(list) {
  const map = new Map();
  for (const r of list) {
    const key = r.shikimori_id || r.kinopoisk_id || r.title_orig || r.id;
    if (!map.has(key)) map.set(key, { key, main: r, dubs: [] });
    map.get(key).dubs.push(r);
  }
  for (const g of map.values()) {
    const full = g.main.shikimori_id ? fullDubs.get(String(g.main.shikimori_id)) : null;
    if (!full) continue;
    const seen = new Set(g.dubs.map(d => d.translation?.id ?? d.id));
    for (const d of full) if (!seen.has(d.translation?.id ?? d.id)) { seen.add(d.translation?.id ?? d.id); g.dubs.push(d); }
  }
  return [...map.values()];
}

async function loadFullDubs(groups, onDone) {
  const missing = [...new Set(groups.map(g => g.main.shikimori_id).filter(Boolean).map(String))].filter(sid => !fullDubs.has(sid));
  if (!missing.length) return;
  missing.forEach(sid => fullDubs.set(sid, null));
  let next = 0;
  const worker = async () => {
    while (next < missing.length) {
      const sid = missing[next++];
      try { fullDubs.set(sid, (await apiGet("/kodik/api/search", { shikimori_id: sid, limit: 100 })).results || []); }
      catch (_) { fullDubs.set(sid, []); }
    }
  };
  await Promise.all([worker(), worker(), worker(), worker()]);
  onDone();
}

function posterOf(r) {
  return postersOf(r)[0] || "";
}

const posterSrc = url => /^https:\/\/([a-z0-9-]+\.)?(shikimori\.(io|one)|shikiimg\.com)\//.test(url || "") ? imgProxy(url) : url;

function postersOf(r) {
  const m = r.material_data || {};
  return [...new Set([m.anime_poster_url, m.poster_url, ...(r.screenshots || []).slice(0, 1)].map(posterSrc).filter(u => /^https:\/\//.test(u || "")))];
}

const fmtNum = n => Math.round(Number(n) || 0).toLocaleString("ru-RU");

const STATUS_TEXT = { ongoing: "онгоинг", released: "вышло", anons: "анонс" };
const PLAY_ICON = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5v13l11-6.5z" fill="currentColor"/></svg>`;

const sortedDubs = g => [...g.dubs].sort((a, b) => (isOurs(b.translation) - isOurs(a.translation)) || ((b.last_episode || 0) - (a.last_episode || 0)));
const epsText = (r, m) => r.episodes_count ? `${r.last_episode || "?"} / ${m.episodes_total || r.episodes_count}` : (r.type || "").includes("serial") ? "" : "фильм";
const posterImg = (r, cls = "") => {
  const poster = posterOf(r);
  return poster ? `<img class="${cls}" src="${esc(poster)}" data-fb="${esc(postersOf(r).slice(1).join(" "))}" alt="" loading="lazy" decoding="async">` : `<div class="kk-noposter ${cls}"></div>`;
};

function dubButton(r, d) {
  const resume = progressOf(playerUrl(d.link));
  return `<button type="button" class="kc-dub${isOurs(d.translation) ? " ours" : ""}${resume ? " resume" : ""}" data-kk-play="${esc(d.link)}" data-kk-title="${esc(`${r.title} — ${d.translation?.title || ""}`)}" title="${resume ? "Продолжить просмотр" : "Открыть плеер"}">
    <span>${esc(d.translation?.title || "?")}</span>${d.last_episode ? `<i>${d.last_episode} эп.</i>` : ""}</button>`;
}

// Kodik updates hourly, so recent changes read in minutes/hours; older ones as days or a date.
function updatedAgo(ms) {
  if (!ms) return "";
  const min = Math.floor((Date.now() - ms) / 60e3);
  if (min < 60) return min < 1 ? "только что" : `${min} мин. назад`;
  if (min < 24 * 60) return `${Math.floor(min / 60)} ч. назад`;
  const days = Math.floor(min / 1440);
  if (days < 2) return "вчера";
  if (days < 31) return `${days} дн. назад`;
  return new Date(ms).toLocaleDateString("ru-RU", { day: "2-digit", month: "2-digit", year: "numeric" });
}

function cardHtml(g, index) {
  const r = g.main, m = r.material_data || {};
  const dubs = sortedDubs(g);
  const top = dubs[0];
  const about = m.anime_description || m.description || "";
  const eps = epsText(r, m);
  const ours = dubs.some(d => isOurs(d.translation));
  const upd = updatedAgo(Math.max(...dubs.map(d => Date.parse(d.updated_at) || 0)));
  return `<article class="kc-card" tabindex="0" data-kc-key="${esc(String(g.key))}" style="--i:${Math.min(index, 24)}" aria-label="${esc(r.title)}">
    <div class="kc-poster">
      ${posterImg(r)}
      <div class="kc-shade"></div>
      <div class="kc-badges">${m.anime_status ? `<span class="kc-status ${esc(m.anime_status)}">${STATUS_TEXT[m.anime_status] || ""}</span>` : "<span></span>"}${m.shikimori_rating ? `<span class="kc-rate">★ ${esc(String(m.shikimori_rating))}</span>` : ""}</div>
      ${eps ? `<span class="kc-eps">${esc(eps)}</span>` : ""}
      <div class="kc-hover">
        ${about ? `<p class="kc-about">${esc(about)}</p>` : ""}
        ${top ? `<button type="button" class="kc-play" data-kk-play="${esc(top.link)}" data-kk-title="${esc(`${r.title} — ${top.translation?.title || ""}`)}">${PLAY_ICON}<span>${progressOf(playerUrl(top.link)) ? "Продолжить" : "Смотреть"}</span><i>${esc(top.translation?.title || "")}</i></button>` : ""}
      </div>
    </div>
    <div class="kc-info">
      <b class="kk-clamp2">${esc(r.title)}</b>
      <span class="kc-meta kk-clamp1">${esc([r.year, r.title_orig].filter(Boolean).join(" · "))}</span>
      ${upd ? `<span class="kc-upd">обновлено ${upd}</span>` : ""}
      <span class="kc-dubn">${dubs.length} ${dubs.length % 10 === 1 && dubs.length % 100 !== 11 ? "озвучка" : [2, 3, 4].includes(dubs.length % 10) && ![12, 13, 14].includes(dubs.length % 100) ? "озвучки" : "озвучек"}${ours ? `<em>наша</em>` : ""}</span>
    </div>
  </article>`;
}

function detailHtml(g) {
  const r = g.main, m = r.material_data || {};
  const dubs = sortedDubs(g);
  const genres = (m.anime_genres || m.genres || []).slice(0, 8);
  const about = m.anime_description || m.description || "";
  const eps = epsText(r, m);
  const ours = dubs.find(d => isOurs(d.translation));
  const total = m.episodes_total || ours?.episodes_count || 0;
  const facts = [
    m.anime_status ? ["Статус", STATUS_TEXT[m.anime_status] || m.anime_status] : null,
    r.year ? ["Год", r.year] : null,
    eps ? ["Серии", eps] : null,
    m.shikimori_rating ? ["Shikimori", `★ ${m.shikimori_rating}`] : null,
    r.quality ? ["Качество", r.quality] : null,
  ].filter(Boolean);
  return `<div class="kc-detail">
    <div class="kc-detail-poster">${posterImg(r)}</div>
    <div class="kc-detail-main">
      <div class="kc-detail-head">
        <h3>${esc(r.title)}</h3>
        <button type="button" class="kc-x" data-kc-close aria-label="Закрыть">×</button>
      </div>
      ${r.title_orig ? `<div class="kc-meta">${esc(r.title_orig)}</div>` : ""}
      <dl class="kc-facts">${facts.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(String(v))}</dd></div>`).join("")}</dl>
      ${genres.length ? `<div class="kc-genres">${genres.map(x => `<span>${esc(x)}</span>`).join("")}</div>` : ""}
      ${about ? `<p class="kc-detail-about">${esc(about)}</p>` : ""}
      ${ours ? `<div class="kc-ours-line"><span><b>${esc(oursName())}</b> · ${esc(ours.last_episode ? `${ours.last_episode} эп.${total ? ` из ${total}` : ""}` : epsText(ours, m) || "есть на Kodik")}${ours.quality ? ` · ${esc(ours.quality)}` : ""}</span><button type="button" class="btn ghost" data-kc-copy="${esc(playerUrl(ours.link))}">Ссылка на наш плеер</button></div>` : ""}
      <div class="kc-detail-h"><b>Озвучки</b><span class="kk-dim">${dubs.length} · нажмите, чтобы открыть плеер</span></div>
      <div class="kc-dubs">${dubs.map(d => dubButton(r, d)).join("")}</div>
      <div class="kc-links">${r.shikimori_id ? `<button type="button" class="btn ghost" data-kc-ext="https://shikimori.one/animes/${encodeURIComponent(r.shikimori_id)}">Shikimori ↗</button>` : ""}${r.kinopoisk_id ? `<button type="button" class="btn ghost" data-kc-ext="https://www.kinopoisk.ru/film/${encodeURIComponent(r.kinopoisk_id)}/">КиноПоиск ↗</button>` : ""}</div>
      <div class="kk-ids">${r.shikimori_id ? `<span>shikimori ${esc(r.shikimori_id)}</span>` : ""}${r.kinopoisk_id ? `<span>КП ${esc(r.kinopoisk_id)}</span>` : ""}<span>${esc(r.id)}</span></div>
    </div>
  </div>`;
}

function wirePosterFallback(root) {
  root.querySelectorAll(".kc-poster img, .kc-detail-poster img").forEach(img => img.addEventListener("error", () => {
    const rest = (img.dataset.fb || "").split(" ").filter(Boolean);
    if (rest.length) { img.dataset.fb = rest.slice(1).join(" "); img.src = rest[0]; return; }
    const ph = document.createElement("div"); ph.className = "kk-noposter"; img.replaceWith(ph);
  }));
}

function openDetail(g) {
  const overlay = openSheet(detailHtml(g), "wide");
  overlay.querySelector(".sheet").classList.add("kc-sheet");
  wirePosterFallback(overlay);
  overlay.addEventListener("click", e => {
    if (e.target.closest("[data-kc-close]")) { dismissSheet(overlay); return; }
    const ext = e.target.closest("[data-kc-ext]");
    if (ext) { openLink(ext.dataset.kcExt); return; }
    const cp = e.target.closest("[data-kc-copy]");
    if (cp) { navigator.clipboard.writeText(cp.dataset.kcCopy).then(() => toast("Ссылка на плеер скопирована", "success"), () => toast("Не вышло скопировать", "error")); return; }
    const p = e.target.closest("[data-kk-play]");
    if (p) { dismissSheet(overlay); openKodikPlayer(p.dataset.kkPlay, p.dataset.kkTitle); }
  });
}

async function fetchCatalog(more) {
  if (cat.loading) return;
  cat.loading = true;
  try {
    const q = cat.q.trim();
    const common = { types: cat.types, with_material_data: "true", limit: 100 };
    if (cat.status) common.anime_status = cat.status;
    if (cat.genre) common.all_genres = cat.genre;
    if (cat.year) common.year = cat.year;
    if (cat.country) common.countries = cat.country;
    if (cat.ours && account?.translation_id) common.translation_id = account.translation_id;
    let d;
    if (q) d = await apiGet("/kodik/api/search", { ...common, ...(/^\d+$/.test(q) ? { shikimori_id: q } : { title: q }) });
    else d = await apiGet("/kodik/api/list", { ...common, sort: cat.sort, ...(more && cat.next ? { next: cat.next } : {}) });
    cat.items = more ? [...cat.items, ...(d.results || [])] : (d.results || []);
    cat.next = d.next_page ? new URL(d.next_page).searchParams.get("next") || "" : "";
    cat.total = d.total;
  } finally { cat.loading = false; }
}

async function renderCatalog(box) {
  const seg = (attr, rows, current) => `<div class="kc-seg" role="group" ${attr}>${rows.map(([v, t]) => `<button type="button" data-v="${v}" class="${current === v ? "on" : ""}" aria-pressed="${current === v}">${t}</button>`).join("")}</div>`;
  const pick = (field, label) => `<label class="kc-pick"><select data-kk-f="${field}" aria-label="${label}"><option value="">${label}</option></select></label>`;
  if (!account?.translation_id) cat.ours = false;
  box.innerHTML = `
    <section class="kc">
      <header class="kc-hero">
        <div class="kc-title"><h2>Каталог</h2><span class="kc-sub" data-kc-sub>Kodik · аниме, озвучки, плееры</span></div>
        <label class="kc-search">
          <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="6.5"/><path d="m16 16 4.5 4.5"/></svg>
          <input data-kk-q placeholder="Название или Shikimori ID" value="${esc(cat.q)}" aria-label="Поиск по каталогу">
          <kbd>пусто — последние обновления</kbd>
        </label>
      </header>
      <div class="kc-bar">
        ${seg("data-kk-types", [["anime-serial,anime", "Аниме"], ["anime-serial", "Сериалы"], ["anime", "Фильмы"], ["", "Всё"]], cat.types)}
        ${seg("data-kk-status", [["", "Любой статус"], ["ongoing", "Онгоинги"], ["released", "Вышедшие"], ["anons", "Анонсы"]], cat.status)}
        <div class="kc-picks">
          <label class="kc-pick kc-sort${cat.sort !== "updated_at" ? " on" : ""}" title="${cat.q ? "При поиске порядок идёт по совпадению с названием" : "Порядок списка"}"><select data-kk-sort aria-label="Порядок"${cat.q ? " disabled" : ""}>${CAT_SORTS.map(([v, t]) => `<option value="${v}"${cat.sort === v ? " selected" : ""}>${t}</option>`).join("")}</select></label>
          ${pick("genre", "Жанр")}${pick("year", "Год")}${pick("country", "Страна")}${pick("quality", "Качество")}
          ${account?.translation_id ? `<button type="button" class="kc-ours${cat.ours ? " on" : ""}" data-kk-ours aria-pressed="${cat.ours ? "true" : "false"}" title="Только тайтлы, где есть ${esc(oursName())}">${esc(account.translation_title || "Наша озвучка")}</button>` : ""}
          <label class="kc-adult" title="Показывать тайтлы с жанрами «Эротика» и «Хентай»"><input type="checkbox" data-kk-adult${cat.adult ? " checked" : ""}><span>18+</span></label>
          <button type="button" class="kc-reset" data-kk-reset>Сбросить</button>
        </div>
      </div>
      <div class="kc-cont-wrap"></div>
      <div class="kc-list" aria-live="polite"></div>
    </section>`;
  const contWrap = box.querySelector(".kc-cont-wrap");
  const paintContinue = () => { contWrap.innerHTML = cat.q || cat.ours ? "" : continueHtml(); };
  paintContinue();
  contWrap.addEventListener("click", e => {
    const p = e.target.closest("[data-kk-play]");
    if (p) openKodikPlayer(p.dataset.kkPlay, p.dataset.kkTitle);
  });
  const list = box.querySelector(".kc-list");
  const sub = box.querySelector("[data-kc-sub]");
  const skeleton = () => { list.innerHTML = `<div class="kc-grid">${Array.from({ length: 14 }, (_, i) => `<div class="kc-skel" style="--i:${i}"><i></i><b></b><span></span></div>`).join("")}</div>`; };
  const fillFacets = async () => {
    const f = await loadFacets(cat.types);
    const opts = (sel, rows, label, val) => {
      const el = box.querySelector(`[data-kk-f="${sel}"]`);
      if (!el) return;
      el.innerHTML = `<option value="">${label}</option>` + rows.map(r => { const v = String(r.title ?? r.year); return `<option value="${esc(v)}"${val === v ? " selected" : ""}>${esc(v)} · ${r.count}</option>`; }).join("");
      el.closest(".kc-pick").classList.toggle("on", !!val);
    };
    opts("genre", cat.adult ? f.genres : f.genres.filter(g => !ADULT_GENRES.test(String(g.title).trim())), "Жанр", cat.genre); opts("year", f.years, "Год", cat.year);
    opts("country", f.countries, "Страна", cat.country); opts("quality", f.qualities, "Качество", cat.quality);
  };
  fillFacets();
  let groupsByKey = new Map();
  const sortSel = box.querySelector("[data-kk-sort]");
  const pagerHtml = (page, totalPages, canLoadMore) => {
    if (totalPages <= 1 && !canLoadMore) return "";
    const nums = new Set([1, totalPages, page - 1, page, page + 1].filter(n => n >= 1 && n <= totalPages));
    const ordered = [...nums].sort((a, b) => a - b);
    let cells = "";
    let prev = 0;
    for (const n of ordered) {
      if (prev && n - prev > 1) cells += `<span class="kc-dots">…</span>`;
      cells += `<button type="button" class="kc-pg${n === page ? " on" : ""}" data-kk-page="${n}"${n === page ? ' aria-current="page"' : ""}>${n}</button>`;
      prev = n;
    }
    const nextDisabled = page >= totalPages && !canLoadMore;
    return `<nav class="kc-pager" aria-label="Страницы каталога">
      <button type="button" class="kc-pg kc-pg-nav" data-kk-prev${page <= 1 ? " disabled" : ""}>← Назад</button>
      <div class="kc-pg-nums">${cells}</div>
      <button type="button" class="kc-pg kc-pg-nav" data-kk-next${nextDisabled ? " disabled" : ""}>${page >= totalPages && canLoadMore ? "Ещё →" : "Вперёд →"}</button>
    </nav>`;
  };
  const scrollCatalogTop = () => {
    const panel = list.closest(".scroll-panel");
    if (panel) panel.scrollTo({ top: 0, behavior: "smooth" });
    else box.scrollIntoView({ block: "start", behavior: "smooth" });
  };
  let pageTurnDir = "";
  let pagingBusy = false;
  const filteredGroups = () => groupResults(cat.items.filter(r => (!cat.quality || r.quality === cat.quality) && (cat.adult || !isAdult(r))));
  const ensurePageLoaded = async (targetPage, btn) => {
    if (cat.q || !cat.next) return true;
    const need = targetPage * CAT_PAGE_SIZE;
    if (filteredGroups().length >= need) return true;
    const prevText = btn ? btn.textContent : "";
    if (btn) {
      btn.disabled = true;
      btn.textContent = "Загружаю…";
    }
    try {
      let tries = 0;
      while (cat.next && tries < 6 && filteredGroups().length < need) {
        const before = cat.items.length;
        tries += 1;
        await fetchCatalog(true);
        if (cat.items.length <= before) break;
      }
      return true;
    } catch (err) {
      toast(err.message, "error");
      if (btn) {
        btn.disabled = false;
        btn.textContent = prevText;
      }
      return false;
    }
  };
  const paint = () => {
    saveCat();
    const groups = filteredGroups();
    groupsByKey = new Map(groups.map(g => [String(g.key), g]));
    const hiddenAdult = cat.adult ? 0 : groupResults(cat.items.filter(isAdult)).length;
    const totalPages = Math.max(1, Math.ceil(groups.length / CAT_PAGE_SIZE));
    cat.page = Math.max(1, Math.min(cat.page || 1, totalPages));
    const start = (cat.page - 1) * CAT_PAGE_SIZE;
    const pageGroups = groups.slice(start, start + CAT_PAGE_SIZE);
    const canLoadMore = !cat.q && !!cat.next;
    paintContinue();
    const pageInfo = groups.length ? ` · стр. ${cat.page} из ${totalPages}${canLoadMore ? "+" : ""}` : "";
    sub.textContent = cat.ours
      ? `${oursName()} на Kodik · тайтлов: ${groups.length}${cat.next ? "+" : ""}${pageInfo}`
      : cat.q
      ? `Найдено тайтлов: ${groups.length}${hiddenAdult ? ` · скрыто 18+: ${hiddenAdult}` : ""}${pageInfo}`
      : `${(CAT_SORTS.find(([v]) => v === cat.sort) || CAT_SORTS[0])[2]} · в базе ${Number.isFinite(Number(cat.total)) ? fmtNum(cat.total) : "?"} материалов · загружено: ${groups.length}${pageInfo}${hiddenAdult ? ` · скрыто 18+: ${hiddenAdult}` : ""}`;
    list.innerHTML = pageGroups.length
      ? `<div class="kc-grid${pageTurnDir ? ` kc-turn-${pageTurnDir}` : ""}">${pageGroups.map((g, i) => cardHtml(g, i)).join("")}</div>${pagerHtml(cat.page, totalPages, canLoadMore)}`
      : `<div class="kc-empty"><b>Ничего не нашлось</b><span>Попробуйте другое название или сбросьте фильтры.</span></div>`;
    pageTurnDir = "";
    wirePosterFallback(list);
    const goPage = nextPage => {
      const dir = nextPage >= cat.page ? "next" : "prev";
      playSfx("notebook", { volume: 0.3 });
      const grid = list.querySelector(".kc-grid");
      const reduced = document.documentElement.dataset.motion === "off" || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
      const commit = () => {
        cat.page = nextPage;
        pageTurnDir = reduced ? "" : dir;
        list.classList.add("kc-quiet");
        paint();
        scrollCatalogTop();
      };
      if (!grid || reduced) { commit(); return; }
      grid.classList.remove("kc-turn-next", "kc-turn-prev");
      grid.classList.add(`kc-out-${dir}`);
      setTimeout(commit, 130);
    };
    const openPage = async (targetPage, btn) => {
      if (pagingBusy) return;
      pagingBusy = true;
      try {
        const ok = await ensurePageLoaded(targetPage, btn);
        if (!ok) return;
        goPage(targetPage);
      } finally {
        pagingBusy = false;
      }
    };
    list.querySelectorAll("[data-kk-page]").forEach(b => b.addEventListener("click", () => {
      const n = Number(b.dataset.kkPage);
      if (n && n !== cat.page) openPage(n, b);
    }));
    list.querySelector("[data-kk-prev]")?.addEventListener("click", () => {
      if (cat.page > 1 && !pagingBusy) goPage(cat.page - 1);
    });
    const nextBtn = list.querySelector("[data-kk-next]");
    nextBtn?.addEventListener("click", () => {
      if (cat.page >= totalPages && !canLoadMore) return;
      openPage(cat.page + 1, nextBtn);
    });
    if (!cat.q) loadFullDubs(pageGroups, () => { if (list.isConnected && !cat.q) { list.classList.add("kc-quiet"); paint(); } });
  };
  const reload = async () => {
    cat.page = 1;
    list.classList.remove("kc-quiet");
    skeleton();
    try {
      await fetchCatalog(false);
      await ensurePageLoaded(1, null);
      paint();
    } catch (err) {
      list.innerHTML = `<div class="kc-empty"><b>Kodik не ответил</b><span>${esc(err.message || "")}</span></div>`;
    }
  };
  const setSeg = (el, value) => el.querySelectorAll("button").forEach(b => { const on = b.dataset.v === value; b.classList.toggle("on", on); b.setAttribute("aria-pressed", on); });
  let t = 0;
  box.querySelector("[data-kk-q]").addEventListener("input", e => {
    cat.q = e.target.value;
    sortSel.disabled = !!cat.q.trim();
    sortSel.closest(".kc-pick").title = sortSel.disabled ? "При поиске порядок идёт по совпадению с названием" : "Порядок списка";
    clearTimeout(t); t = setTimeout(reload, 450);
  });
  sortSel.addEventListener("change", () => {
    cat.sort = sortSel.value;
    sortSel.closest(".kc-pick").classList.toggle("on", cat.sort !== "updated_at");
    reload();
  });
  box.querySelector("[data-kk-types]").addEventListener("click", e => {
    const b = e.target.closest("button[data-v]"); if (!b || b.dataset.v === cat.types) return;
    cat.types = b.dataset.v; setSeg(e.currentTarget, cat.types); fillFacets(); reload();
  });
  box.querySelector("[data-kk-status]").addEventListener("click", e => {
    const b = e.target.closest("button[data-v]"); if (!b || b.dataset.v === cat.status) return;
    cat.status = b.dataset.v; setSeg(e.currentTarget, cat.status); reload();
  });
  box.querySelectorAll("[data-kk-f]").forEach(el => el.addEventListener("change", () => {
    const v = String(el.value);
    const field = el.dataset.kkF;
    if (field === "genre") cat.genre = v;
    else if (field === "year") cat.year = v;
    else if (field === "country") cat.country = v;
    else if (field === "quality") cat.quality = v;
    else return;
    el.closest(".kc-pick").classList.toggle("on", !!v);
    if (field === "quality") { cat.page = 1; paint(); } else reload();
  }));
  box.querySelector("[data-kk-adult]").addEventListener("change", e => { cat.adult = e.target.checked; cat.page = 1; fillFacets(); paint(); });
  box.querySelector("[data-kk-ours]")?.addEventListener("click", e => {
    cat.ours = !cat.ours;
    e.currentTarget.classList.toggle("on", cat.ours);
    e.currentTarget.setAttribute("aria-pressed", String(cat.ours));
    reload();
  });
  box.querySelector("[data-kk-reset]").addEventListener("click", () => { Object.assign(cat, { genre: "", year: "", country: "", quality: "", status: "", adult: false, ours: false, sort: "updated_at", items: [], page: 1 }); renderCatalog(box); });
  const openCard = card => { const g = groupsByKey.get(card.dataset.kcKey); if (g) openDetail(g); };
  list.addEventListener("click", e => {
    const p = e.target.closest("[data-kk-play]");
    if (p) { openKodikPlayer(p.dataset.kkPlay, p.dataset.kkTitle); return; }
    const card = e.target.closest(".kc-card");
    if (card) openCard(card);
  });
  list.addEventListener("keydown", e => {
    if ((e.key === "Enter" || e.key === " ") && e.target.classList?.contains("kc-card")) { e.preventDefault(); openCard(e.target); }
  });
  if (cat.items.length) paint(); else reload();
}

function continueHtml() {
  const rows = Object.entries(progressAll())
    .filter(([, p]) => p && p.title && !p.ended && (p.time > 15 || p.episode))
    .sort((a, b) => (b[1].at || 0) - (a[1].at || 0)).slice(0, 8);
  if (!rows.length) return "";
  return `<div class="kc-cont">
    <span class="kc-cont-h">Продолжить</span>
    <div class="kc-cont-list">${rows.map(([link, p]) => `<button type="button" class="kc-cont-it" data-kk-play="${esc(link)}" data-kk-title="${esc(p.title)}" title="${esc(p.title)}">
      ${PLAY_ICON}<span><b>${esc(p.title)}</b><small>${esc([p.episode ? `${p.season ?? 1} сезон, ${p.episode} серия` : "", p.time > 15 ? clock(p.time) : ""].filter(Boolean).join(" · "))}</small></span>
    </button>`).join("")}</div>
  </div>`;
}

export function openKodikPlayer(link, title) {
  const base = playerUrl(link);
  const prog = progressOf(base);
  let src = base;
  if (prog && !/[?&](season|episode|start_from)=/.test(base)) {
    const u = new URL(base);
    if (prog.season != null) u.searchParams.set("season", prog.season);
    if (prog.episode != null) u.searchParams.set("episode", prog.episode);
    if (prog.time > 15 && !prog.ended) u.searchParams.set("start_from", Math.floor(prog.time - 5));
    src = u.toString();
  }
  const overlay = openSheet(`
    <div class="kk-player-head"><b>${esc(title || "Kodik")}</b>
      <span class="kk-dim" data-kk-now>${prog ? esc(`продолжаю: ${prog.episode ? `${prog.season ?? 1} сезон, ${prog.episode} серия, ` : ""}${clock(prog.time)}`) : ""}</span>
      <button type="button" class="btn ghost" data-kk-cmd="prev" title="Предыдущая серия">‹</button>
      <button type="button" class="btn ghost" data-kk-cmd="next" title="Следующая серия">›</button>
      <button type="button" class="btn ghost" data-kk-copy="${esc(base)}">Ссылка</button>
      <button type="button" class="btn ghost" data-kk-page title="Если плеер здесь пишет «страницы не существует»">Открыть в браузере ↗</button>
      <button type="button" class="btn ghost" data-close>Закрыть</button></div>
    <div class="kk-player"><iframe src="${esc(src)}" allow="autoplay *; fullscreen *; picture-in-picture *" allowfullscreen referrerpolicy="origin"></iframe></div>`, "wide");
  overlay.querySelector(".sheet").classList.add("kk-player-sheet");
  overlay.querySelector("[data-kk-page]").addEventListener("click", async () => {
    try {
      const d = await apiGet("/kodik/api/search", { player_link: base, with_page_links: "true", limit: 1 });
      const page = d.results?.[0]?.link;
      openLink(page ? playerUrl(page) : base);
    } catch (err) { toast(err.message, "error"); }
  });
  const frame = overlay.querySelector("iframe");
  const now = overlay.querySelector("[data-kk-now]");
  const cur = { season: prog?.season ?? null, episode: prog?.episode ?? null, time: 0 };
  const send = value => frame.contentWindow?.postMessage({ key: "kodik_player_api", value }, "*");
  let lastSave = 0;
  const onMessage = e => {
    if (e.source !== frame.contentWindow || !/^https:\/\/([a-z0-9-]+\.)?kodikplayer\.com$/i.test(e.origin) || !e.data || typeof e.data.key !== "string") return;
    const { key, value } = e.data;
    if (key === "kodik_player_current_episode" && value) {
      cur.season = value.season; cur.episode = value.episode;
      saveProgress(base, { season: value.season, episode: value.episode, translation: value.translation?.title || "", time: 0, ended: false, ...(title ? { title } : {}) });
    } else if (key === "kodik_player_time_update" || key === "kodik_player_time") {
      cur.time = Number(value) || 0;
      if (Date.now() - lastSave > 5000) { lastSave = Date.now(); saveProgress(base, { season: cur.season, episode: cur.episode, time: cur.time, ended: false, ...(title ? { title } : {}) }); }
    } else if (key === "kodik_player_video_ended") {
      saveProgress(base, { ended: true });
    } else return;
    now.textContent = `${cur.episode ? `${cur.season ?? 1} сезон, ${cur.episode} серия · ` : ""}${clock(cur.time)}`;
  };
  window.addEventListener("message", onMessage);
  const close = () => { if (cur.time) saveProgress(base, { season: cur.season, episode: cur.episode, time: cur.time }); window.removeEventListener("message", onMessage); };
  overlay.addEventListener("sheet-dismissed", close);
  overlay.querySelectorAll("[data-kk-cmd]").forEach(b => b.addEventListener("click", () => {
    if (!cur.episode) { toast("Номер серии плеер ещё не прислал, запусти видео", "info"); return; }
    const episode = cur.episode + (b.dataset.kkCmd === "next" ? 1 : -1);
    if (episode < 1) return;
    send({ method: "change_episode", ...(cur.season != null ? { season: cur.season } : {}), episode, without_reload: true });
  }));
  overlay.querySelector("[data-close]").addEventListener("click", () => { close(); overlay.remove(); });
  overlay.querySelector("[data-kk-copy]").addEventListener("click", e => navigator.clipboard.writeText(e.target.dataset.kkCopy).then(() => toast("Ссылка на плеер скопирована", "success")));
}


async function renderTranslations(box) {
  box.innerHTML = `<div class="kk-stat-bar">
      <input class="field-input kk-search" data-kk-tq placeholder="Найти озвучку или ID">
      <div class="a3-seg" data-kk-tt><button type="button" class="on" data-v="anime-serial,anime">Аниме</button><button type="button" data-v="">Вся база</button></div>
    </div><div class="kk-tlist"><div class="kk-skel"></div></div>`;
  const out = box.querySelector(".kk-tlist");
  let rows = [], types = "anime-serial,anime";
  const paint = () => {
    const q = box.querySelector("[data-kk-tq]").value.trim().toLowerCase();
    const isService = r => r.id === 703 || /^не требуется$/i.test(r.title.trim());
    const service = rows.filter(isService);
    const teams = rows.filter(r => !isService(r));
    const ranked = teams.map((r, i) => ({ ...r, rank: i + 1 }));
    const list = ranked.filter(r => !q || r.title.toLowerCase().includes(q) || String(r.id) === q);
    const max = Math.max(1, ...teams.map(r => r.count));
    const ours = ranked.find(r => isOurs(r));
    const totalTitles = teams.reduce((a, r) => a + r.count, 0);
    const rowHtml = r => `<button type="button" class="kk-trow${isOurs(r) ? " ours" : ""}" data-kk-copy="${esc(String(r.id))}" title="Нажмите, чтобы скопировать ID ${esc(String(r.id))}">
        <span class="kk-rank">${r.rank}</span>
        <span class="kk-tname"><b>${esc(r.title)}</b><i>ID ${esc(String(r.id))}</i></span>
        <span class="kk-tbar"><u style="width:${Math.max(1.5, r.count / max * 100)}%"></u></span>
        <span class="kk-tcount">${fmtNum(r.count)}</span>
      </button>`;
    out.innerHTML = `
      <div class="kk-tiles">
        <div class="kk-tile"><b>${fmtNum(teams.length)}</b><span>озвучек и субтитров</span></div>
        <div class="kk-tile"><b>${fmtNum(totalTitles)}</b><span>материалов с переводом</span></div>
        ${ours ? `<div class="kk-tile ok"><b>#${ours.rank}</b><span>место ${esc(oursName())} · ${fmtNum(ours.count)} тайтлов</span></div>` : ""}
        <div class="kk-tile"><b>${esc(teams[0]?.title || "—")}</b><span>больше всех · ${fmtNum(teams[0]?.count || 0)} тайтлов</span></div>
      </div>
      <p class="kk-dim kk-lead">ID озвучки нужен для параметров translation_id, only_translations и hide_translations. Нажмите на строку, чтобы скопировать.</p>
      ${service.length ? `<p class="kk-dim kk-lead">Не в рейтинге: ${service.map(s => `«${esc(s.title)}» (ID ${esc(String(s.id))}, ${fmtNum(s.count)} материалов)`).join(", ")} — служебная отметка Kodik для материалов, которым перевод не нужен: в основном русские фильмы и сериалы с оригинальной дорожкой.</p>` : ""}
      ${list.length ? `<div class="kk-tgrid">${list.slice(0, 300).map(rowHtml).join("")}</div>${list.length > 300 ? `<div class="kk-dim kk-count">Показаны первые 300 из ${list.length}, уточните поиск.</div>` : ""}` : `<div class="kk-empty">Ничего не нашлось.</div>`}`;
  };
  const load = async () => {
    out.innerHTML = `<div class="kk-skel"></div>`;
    try {
      rows = ((await apiGet("/kodik/api/translations/v2", { ...(types ? { types } : {}), sort: "count" })).results || [])
        .map(r => ({ id: r.id, title: String(r.title || ""), count: Number(r.count) || 0 })).sort((a, b) => b.count - a.count);
      paint();
    } catch (err) { out.innerHTML = `<div class="kk-empty">${esc(err.message)}</div>`; }
  };
  box.querySelector("[data-kk-tq]").addEventListener("input", () => rows.length && paint());
  box.querySelector("[data-kk-tt]").addEventListener("click", e => {
    const b = e.target.closest("[data-v]"); if (!b) return;
    types = b.dataset.v;
    box.querySelectorAll("[data-kk-tt] button").forEach(x => x.classList.toggle("on", x === b));
    load();
  });
  load();
}


const DUMP_LABEL = {
  "films": "Все фильмы", "serials": "Все сериалы", "calendar": "Календарь (выгрузка Shikimori)",
  "films/foreign-movie": "Зарубежные фильмы", "films/russian-movie": "Русские фильмы", "films/anime": "Аниме-фильмы",
  "serials/foreign-serial": "Зарубежные сериалы", "serials/russian-serial": "Русские сериалы", "serials/anime-serial": "Аниме-сериалы",
};
const fmtSize = b => !b ? "—" : b >= 1048576 ? `${(b / 1048576).toFixed(1)} МБ` : `${Math.max(1, Math.round(b / 1024))} КБ`;

async function renderDumps(box) {
  box.innerHTML = `<p class="kk-dim">Вся база одним файлом для программ и скриптов. Файлы пересобираются раз в час, API обновляется сразу. Данные КиноПоиска есть только в JSON. Скачивание идёт через наш сервер, токен в ссылку не попадает.</p><div class="kk-dumps"><div class="kk-skel"></div></div>`;
  const out = box.querySelector(".kk-dumps");
  try {
    const { files } = await apiGet("/kodik/dumps");
    const groups = new Map();
    for (const f of files) {
      const base = f.name.replace(/\.(json|csv|xml)$/, "");
      if (!groups.has(base)) groups.set(base, []);
      groups.get(base).push(f);
    }
    const order = Object.keys(DUMP_LABEL);
    out.className = "kk-dumps kk-grid";
    out.innerHTML = [...groups.entries()].sort((a, b) => order.indexOf(a[0]) - order.indexOf(b[0])).map(([base, list]) => `
      <div class="kk-dump kk-dcard"><div><span class="kk-dicon">${base.startsWith("films") ? "🎬" : base.startsWith("serials") ? "📺" : "📅"}</span><b>${esc(DUMP_LABEL[base] || base)}</b><span class="kk-dim">${esc(list[0].modified ? new Date(list[0].modified).toLocaleString("ru-RU") : "")}</span></div>
      <div class="kk-dump-f">${list.map(f => `<button type="button" class="btn ghost" data-kk-dump="${esc(f.key)}" data-kk-name="${esc(`kodik-${f.name.replace("/", "-")}`)}">${esc(f.name.split(".").pop().toUpperCase())} · ${fmtSize(f.size)}</button>`).join("")}</div></div>`).join("");
    out.addEventListener("click", async e => {
      const b = e.target.closest("[data-kk-dump]");
      if (!b) return;
      const savePath = await pickOutputFile(b.dataset.kkName);
      if (savePath) await downloadFile({ command: "download_api_file", args: { apiPath: `kodik/dump/${b.dataset.kkDump}` }, savePath, name: b.dataset.kkName });
    });
  } catch (err) { out.textContent = err.message; }
}


const RESOURCES = {
  search: "Поиск тайтла: по названию (нечётко) или по ID — shikimori_id, kinopoisk_id, imdb_id, mdl_id, worldart_*.",
  list: "Весь каталог страницами (limit до 100, переход по next). Фильтры почти по любому полю.",
  "translations/v2": "Все озвучки (ID, название, число тайтлов) для всей базы или по фильтрам.",
  genres: "Жанры (genres_type: kinopoisk, shikimori, mydramalist, all)", years: "Годы", countries: "Страны", "qualities/v2": "Качества видео с числом материалов",
  translations: "Озвучки, старая версия (без числа тайтлов, с типом voice/subtitles)", qualities: "Качества видео, старая версия (только названия)",
};

const API_PARAMS = [
  ["title / title_orig", "Название (можно неточно). strict=true — порядок слов, full_match=true — полное совпадение."],
  ["shikimori_id, kinopoisk_id, imdb_id, mdl_id", "Поиск по ID внешних баз. Можно несколько: выше те, где совпало больше."],
  ["id / player_link", "Kodik ID (serial-123, movie-123) или любая ссылка на плеер."],
  ["types", "anime-serial, anime, foreign-serial, foreign-movie, russian-serial, cartoon-serial… через запятую."],
  ["translation_id, translation_type", "Только эти озвучки / только voice или subtitles."],
  ["prioritize_translations, unprioritize_translations, block_translations", "Порядок и исключение озвучек (0 — снять стандартный приоритет)."],
  ["with_material_data", "true — данные КиноПоиска и Shikimori: постер, описание, рейтинги, жанры, статус."],
  ["with_seasons, season", "Сезоны сериала; season — только сериалы с этим сезоном."],
  ["with_episodes / with_episodes_data, episode", "Ссылки на каждую серию; _data — ещё название и кадры серии."],
  ["with_page_links", "Ссылки на готовые страницы с плеером вместо iframe."],
  ["anime_status, anime_kind, anime_studios, genres, year, shikimori_rating…", "Фильтры по данным Shikimori и КиноПоиска (диапазоны: 6.5-8)."],
  ["not_blocked_in, not_blocked_for_me", "Только незаблокированные в странах / в стране запроса."],
  ["limit, sort, order, next", "Страницы /list: sort=updated_at|year|created_at|*_rating, order=asc|desc."],
];

function renderApi(box) {
  box.innerHTML = `
    <p class="kk-dim">Запросы идут к <code>https://kodik-api.com/&lt;ресурс&gt;?token=…</code>, GET или POST, ответ JSON. Здесь можно выполнить любой запрос: он уйдёт через наш сервер с токеном кабинета.</p>
    ${table(["Ресурс", "Что даёт"], Object.entries(RESOURCES).map(([k, v]) => ["/" + k, v]))}
    <h4>Песочница</h4>
    <div class="kk-tools">
      <select class="field-input" data-kk-res>${Object.keys(RESOURCES).map(k => `<option>${k}</option>`).join("")}</select>
    </div>
    <textarea class="field-input kk-params" data-kk-params rows="4" spellcheck="false" placeholder="параметр=значение, по одному на строку">shikimori_id=52991
with_material_data=true
limit=5</textarea>
    <div class="sheet-actions"><button type="button" class="btn primary" data-kk-run>Выполнить</button></div>
    <div class="kk-out"></div>
    <h4>Основные параметры /search и /list</h4>
    ${table(["Параметр", "Описание"], API_PARAMS)}
    <h4>Поля ответа</h4>
    <p class="kk-dim">id, title, title_orig, other_title, link (плеер), year, kinopoisk_id, imdb_id, shikimori_id, worldart_link, type, quality, camrip, lgbt, translation {id, title, type}, created_at, updated_at, blocked_countries, last_season, last_episode, episodes_count, blocked_seasons, screenshots, seasons (с with_seasons / with_episodes), material_data (с with_material_data).</p>
    <p class="kk-dim">Лимиты и разбор последних серий смотрите во вкладке FAQ.</p>`;
  box.querySelector("[data-kk-run]").addEventListener("click", async () => {
    const out = box.querySelector(".kk-out");
    const params = {};
    for (const line of box.querySelector("[data-kk-params]").value.split("\n")) {
      const i = line.indexOf("=");
      if (i > 0) params[line.slice(0, i).trim()] = line.slice(i + 1).trim();
    }
    out.innerHTML = `<div class="kk-dim">Выполняю…</div>`;
    try {
      const started = Date.now();
      const d = await apiGet(`/kodik/api/${box.querySelector("[data-kk-res]").value}`, params);
      out.innerHTML = `<div class="kk-dim">${Date.now() - started} мс · ${d.total ?? (d.results || []).length} в ответе</div>` + codeBlock(JSON.stringify(d, null, 2).slice(0, 60000));
    } catch (err) { out.innerHTML = `<div class="kk-dim">${esc(err.message)}</div>`; }
  });
}


const PLAYER_EVENTS = [
  ["kodik_player_play", "Старт или продолжение воспроизведения"],
  ["kodik_player_pause", "Пауза"],
  ["kodik_player_seek", "{ time } — перемотка, секунды"],
  ["kodik_player_time_update", "Текущее время, раз в секунду (целое)"],
  ["kodik_player_duration_update", "Длительность в начале и при смене качества"],
  ["kodik_player_video_started / _ended", "Начало / конец видео"],
  ["kodik_player_volume_change", "{ muted, volume }"],
  ["kodik_player_current_episode", "{ episode, season, translation {id, title} } — в начале серии"],
  ["kodik_player_speed_change", "{ speed }"],
  ["kodik_player_skip_button", "{ title } — нажат пропуск опенинга / эндинга / титров"],
  ["kodik_player_enter_pip / _exit_pip", "Картинка в картинке"],
  ["kodik_player_time", "Ответ на get_time: точное время (дробное)"],
];
const PLAYER_METHODS = [
  ["play", "Запуск (первый только по действию пользователя)"],
  ["pause", "Пауза"],
  ["seek", "{ seconds } — перемотка"],
  ["volume", "{ volume: 0…1 }"],
  ["mute / unmute", "Звук"],
  ["change_episode", "{ season?, episode, without_reload? } — сменить серию, без перезагрузки — сохраняет полный экран"],
  ["speed", "{ speed: 0.25…2 }"],
  ["enter_pip / exit_pip", "Картинка в картинке (вход только по действию пользователя)"],
  ["get_time", "Запросить время, придёт событие kodik_player_time"],
];

function renderPlayer(box) {
  box.innerHTML = `
    <p class="kk-dim">Плеер общается со страницей через <code>postMessage</code>: шлёт события и принимает команды. Так можно запоминать, где человек остановился, и самим переключать серии.</p>
    <h4>События от плеера</h4>
    ${table(["key", "value / когда"], PLAYER_EVENTS)}
    ${codeBlock(`window.addEventListener("message", e => {
  if (e.data?.key === "kodik_player_time_update") console.log("секунда", e.data.value);
  if (e.data?.key === "kodik_player_current_episode") console.log("серия", e.data.value);
});`, "Получение событий")}
    <h4>Команды плееру</h4>
    ${table(["method", "Параметры / что делает"], PLAYER_METHODS)}
    ${codeBlock(`const player = document.getElementById("kodik-player").contentWindow;
player.postMessage({ key: "kodik_player_api", value: { method: "seek", seconds: 67 } }, "*");
player.postMessage({ key: "kodik_player_api", value: { method: "change_episode", season: 1, episode: 3, without_reload: true } }, "*");`, "Управление")}`;
}


const IFRAME_PARAMS = [
  ["geoblock", "RU,UA", "Скрыть плеер в странах (RU/UA — вместе с Крымом)"],
  ["translations", "false", "Убрать выбор озвучки"],
  ["hide_translations", "735,737 / voice / subtitles", "Скрыть озвучки в селекторе"],
  ["only_translations", "735,737", "Показывать только эти озвучки"],
  ["auto_translation", "true", "Сам выбирает верхнюю озвучку (обычно с последней серией)"],
  ["season, episode", "2, 3", "Какую серию открыть новому зрителю"],
  ["only_season / only_episode", "true", "Плеер одного сезона / одной серии из ссылки на сериал"],
  ["hide_selectors", "true", "Спрятать выбор сезона, серии и озвучки (через API плеера работает)"],
  ["hide_resume_button", "true", "Спрятать «Продолжить просмотр»"],
  ["start_from", "300", "Старт с секунды (только для первой серии)"],
  ["skip_button", "[opening]12-60,[ending]24:12-26:15", "Кнопки пропуска: opening, ending, intro, credits"],
  ["poster", "https://…/poster.jpg", "Свой постер до запуска"],
  ["min_age, min_age_confirmation", "18, true", "Возрастной рейтинг и подтверждение 18+"],
  ["lgbt_preview_icon, lgbt_confirmation", "true", "Иконка и предупреждение о LGBT-контенте"],
];

const IFRAME_FIELDS = [
  ["season", "Сезон", "1"], ["episode", "Серия", "3"], ["start_from", "Начать с секунды", "90"], ["skip_button", "Кнопки пропуска", "[opening]12-60"],
  ["only_translations", "Только озвучки, ID", "735,737"], ["hide_translations", "Скрыть озвучки, ID", "735,737"], ["geoblock", "Закрыть в странах", "RU,UA"], ["poster", "Свой постер", "https://…/poster.jpg"],
];
const IFRAME_FLAGS = [["auto_translation", "сразу верхняя озвучка"], ["only_episode", "только эта серия"], ["only_season", "только этот сезон"], ["hide_selectors", "без выбора серий и озвучки"],
  ["hide_resume_button", "без «Продолжить просмотр»"], ["translations", "без выбора озвучки"]];

function renderIframe(box) {
  box.innerHTML = `
    <p class="kk-dim">Параметры дописываются к ссылке плеера: <code>?a=1&amp;b=2</code>. Многое можно задать глобально в настройках плеера в кабинете, но параметр в ссылке важнее.</p>
    <div class="kk-builder">
      <label class="kk-f"><span>Ссылка на плеер</span><input class="field-input" data-ib="link" placeholder="Скопируйте в каталоге кнопкой «Ссылка»"></label>
      <div class="kk-bgrid">${IFRAME_FIELDS.map(([k, label, ph]) => `<label class="kk-f"><span>${label} <code>${k}</code></span><input class="field-input" data-ib="${k}" placeholder="${esc(ph)}"></label>`).join("")}</div>
      <div class="kk-checks">${IFRAME_FLAGS.map(([k, label]) => `<label title="${k}"><input type="checkbox" data-ib="${k}"> ${label}</label>`).join("")}</div>
      <div class="kk-out"></div>
    </div>
    <h4>Все параметры</h4>
    ${table(["Параметр", "Пример", "Что делает"], IFRAME_PARAMS)}`;
  const out = box.querySelector(".kk-out");
  const build = () => {
    const link = box.querySelector('[data-ib="link"]').value.trim();
    if (!link) { out.innerHTML = `<div class="kk-dim">Вставьте ссылку, и здесь появятся готовая ссылка и код для сайта.</div>`; return; }
    let url;
    try { url = new URL(playerUrl(link)); } catch (_) { out.innerHTML = `<div class="kk-dim">Это не ссылка.</div>`; return; }
    for (const el of box.querySelectorAll("[data-ib]")) {
      const k = el.dataset.ib;
      if (k === "link") continue;
      if (el.type === "checkbox") { if (el.checked) url.searchParams.set(k, k === "translations" ? "false" : "true"); else url.searchParams.delete(k); }
      else if (el.value.trim()) url.searchParams.set(k, el.value.trim()); else url.searchParams.delete(k);
    }
    const href = decodeURIComponent(url.toString());
    out.innerHTML = codeBlock(href, "Ссылка") + codeBlock(`<iframe src="${href}" width="610" height="370" frameborder="0" allowfullscreen allow="autoplay *; fullscreen *"></iframe>`, "Код для сайта") +
      `<button type="button" class="btn ghost" data-ib-try>Открыть плеер</button>`;
    out.querySelector("[data-ib-try]").addEventListener("click", () => openKodikPlayer(href, "Проверка параметров"));
  };
  box.querySelector(".kk-builder").addEventListener("input", build);
  build();
}


function renderScripts(box) {
  const domain = { from: "kodik.org", to: "kodikplayer.com", ready: true };
  box.innerHTML = `
    <h4>Автодобавление плееров</h4>
    <p class="kk-dim">Скрипт на сайте сам находит плеер для каждой страницы (по названию, году, ID КиноПоиска, IMDb, World Art, Shikimori, MyDramaList) и вставляет его; где не нашёл, там ничего не показывает. Может заменять чужие плееры, фильтровать озвучки и типы, ставить приоритет озвучек, вызывать ваш JS-callback. Если скрипт нельзя, есть вариант iframe (но он виден всегда). Код собирается в генераторе кабинета.</p>
    <div class="kk-row"><button type="button" class="btn ghost" data-kk-open="/add-players">Генератор автодобавления ↗</button><button type="button" class="btn ghost" data-kk-open="/api-links">Найденные плееры ↗</button></div>
    <p class="kk-dim">«Найденные плееры» — что скрипт нашёл на страницах сайта: можно скрыть лишние или заменить плеер другим. Раздел работает, когда в профиле кабинета добавлен сайт; сейчас сайтов нет, для страниц с плеером он не нужен.</p>
    <h4>Замена домена</h4>
    <p class="kk-dim">Если домен плеера заблокируют, меняет домен во всех вставленных вручную плеерах. Плееры из автодобавления обновляются сами.</p>
    <div class="kk-bgrid">
      <input class="field-input" data-cd="from" value="${domain.from}" placeholder="Какие домены (через запятую)">
      <input class="field-input" data-cd="to" value="${domain.to}" placeholder="На какой домен">
      <label class="kk-checks"><input type="checkbox" data-cd="ready" checked> ждать загрузки страницы</label>
    </div>
    <div class="kk-cd-out"></div>`;
  const paint = () => {
    const from = box.querySelector('[data-cd="from"]').value.split(",").map(s => s.trim()).filter(Boolean);
    const to = box.querySelector('[data-cd="to"]').value.trim() || "kodikplayer.com";
    const ready = box.querySelector('[data-cd="ready"]').checked;
    box.querySelector(".kk-cd-out").innerHTML = codeBlock(`<script type="text/javascript">
var kodikChangeDomains = {
  fromDomains: ${JSON.stringify(from)},
  toDomain: ${JSON.stringify(to)},
  onDomReady: ${ready}
};
!function(e,n,t,r,a){r=e.createElement(n),a=e.getElementsByTagName(n)[0],r.async=!0,r.src=t,a.parentNode.insertBefore(r,a)}(document,"script","//kodik-add.com/change-domains.min.js");
</script>`, ready ? "Можно ставить в любое место страницы" : "Ставить сразу после кода плеера");
  };
  box.addEventListener("input", paint);
  paint();
}


const DLE = [
  ["Kodik Replacer (Антиблок) 1.3.0", "официальный", "Плееры работают, даже если домен Kodik заблокировали. Лёгкий, базу не меняет, ставить стоит всем."],
  ["Kodik 2.7.0", "официальный", "Плееры при добавлении новости и массово, автодобавление по cron, приоритет озвучек, автозаполнение полей (ID, качество, озвучка, сезон, серия)."],
  ["Kodik Serials 3.3.1", "официальный", "Сам выводит и обновляет сериалы, блок обновлений, много настроек."],
  ["Kodik Base 2.6.0", "официальный", "Список материалов базы с проверкой, что уже есть на сайте."],
  ["Grabber Kodik", "сторонний, бесплатный", "Граббер аниме, дорам, фильмов, сериалов с поднятием при новых сериях и постраничной разбивкой."],
  ["Advanced Kodik Parser", "сторонний, бесплатный", "Парсинг и граббинг аниме с Shikimori, Kodik и World Art, обновление новостей при новой серии."],
  ["Посерийный модуль 1.2.0", "сторонний", "Отдельная страница на каждую серию."],
  ["Parser / Grabber KinoPoisk", "сторонний, платный", "Плеер плюс данные КиноПоиска; Grabber — массовое добавление."],
  ["Kodik Ajax Playlist", "сторонний, бесплатный", "Плейлист с запоминанием последней серии."],
];

function renderDle(box) {
  box.innerHTML = `<p class="kk-dim">Модули для движка DataLife Engine, если сайт на DLE. Установка, обновление и удаление каждого расписаны в кабинете.</p>
    <div class="kk-grid">${DLE.map(([n, k, d]) => `<div class="kk-dump kk-dcard"><div><b>${esc(n)}</b><span class="kk-dim">${esc(k)}</span></div><div class="kk-dim">${esc(d)}</div></div>`).join("")}</div>
    <div class="kk-row"><button type="button" class="btn ghost" data-kk-open="/modules/dle">Инструкции по модулям ↗</button></div>`;
}


const STATS_KEY = "project-kodik-stats";
const statsState = { src: "all-sites", days: 30, table: false };
try {
  const s = JSON.parse(localStorage.getItem(STATS_KEY) || "{}");
  if (typeof s.src === "string" && s.src) statsState.src = s.src;
  if ([7, 30, 90, 365].includes(s.days)) statsState.days = s.days;
  statsState.table = s.table === true;
} catch (_) { }
const saveStats = () => store.set(STATS_KEY, JSON.stringify(statsState));
const WEEKDAYS = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"];
const MONTHS = ["янв", "фев", "мар", "апр", "май", "июн", "июл", "авг", "сен", "окт", "ноя", "дек"];
const mskDayKey = ms => { const d = new Date(ms + 3 * 3600e3); return `${String(d.getUTCDate()).padStart(2, "0")}.${String(d.getUTCMonth() + 1).padStart(2, "0")}.${String(d.getUTCFullYear()).slice(-2)}`; };
const shortTitle = t => String(t || "").split(" / ")[0].trim();
const relFiles = { at: 0, files: [], pages: 0, done: false };
async function convUploadsSince(startMs, maxPages = 8) {
  if (Date.now() - relFiles.at > 10 * 60e3) Object.assign(relFiles, { at: Date.now(), files: [], pages: 0, done: false });
  while (!relFiles.done && relFiles.pages < maxPages) {
    const last = relFiles.files[relFiles.files.length - 1];
    if (last && Date.parse(last.info?.date) < startMs) break;
    const d = await apiGet("/kodik/converter/files", { filter: "", page: relFiles.pages + 1, query: "" });
    relFiles.pages++;
    relFiles.files.push(...(d.files || []));
    if (!(d.files || []).length) relFiles.done = true;
  }
  return relFiles.files;
}
const fmtN = n => Math.round(n).toLocaleString("ru-RU");
const parseDay = s => { const [d, m, y] = String(s).split("."); return new Date(2000 + Number(y), Number(m) - 1, Number(d)); };
const isoDay = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

function niceMax(v) {
  if (v <= 4) return 4;
  const p = 10 ** Math.floor(Math.log10(v));
  return [1, 2, 2.5, 5, 10].map(k => k * p).find(x => x >= v);
}

function smoothPath(pts) {
  const n = pts.length;
  if (!n) return "";
  if (n === 1) return `M${pts[0][0].toFixed(1)},${pts[0][1].toFixed(1)}`;
  const dx = [], m = [];
  for (let i = 0; i < n - 1; i++) { dx[i] = pts[i + 1][0] - pts[i][0]; m[i] = dx[i] ? (pts[i + 1][1] - pts[i][1]) / dx[i] : 0; }
  const t = [m[0]];
  for (let i = 1; i < n - 1; i++) t[i] = m[i - 1] * m[i] <= 0 ? 0 : (m[i - 1] + m[i]) / 2;
  t[n - 1] = m[n - 2];
  for (let i = 0; i < n - 1; i++) {
    if (!m[i]) { t[i] = 0; t[i + 1] = 0; continue; }
    const a = t[i] / m[i], b = t[i + 1] / m[i], s = a * a + b * b;
    if (s > 9) { const k = 3 / Math.sqrt(s); t[i] = k * a * m[i]; t[i + 1] = k * b * m[i]; }
  }
  let d = `M${pts[0][0].toFixed(1)},${pts[0][1].toFixed(1)}`;
  for (let i = 0; i < n - 1; i++) {
    const h = dx[i] / 3;
    d += `C${(pts[i][0] + h).toFixed(1)},${(pts[i][1] + t[i] * h).toFixed(1)} ${(pts[i + 1][0] - h).toFixed(1)},${(pts[i + 1][1] - t[i + 1] * h).toFixed(1)} ${pts[i + 1][0].toFixed(1)},${pts[i + 1][1].toFixed(1)}`;
  }
  return d;
}

const LINE = { H: 280, L: 52, R: 16, T: 18, B: 30 };
function lineGeom(cur, prev, W) {
  const { H, L, R, T, B } = LINE, n = cur.length;
  const max = niceMax(Math.max(1, ...cur.map(r => r.count), ...prev.filter(Boolean).map(r => r.count)));
  return { W, n, max, x: i => L + (n <= 1 ? 0 : i * (W - L - R) / (n - 1)), y: v => T + (H - T - B) * (1 - v / max) };
}
const fmtAxis = v => v >= 10000 ? `${+(v / 1000).toFixed(1)}k` : fmtN(v);
let chartSeq = 0;

function lineChartSvg(cur, prev, W = 1000) {
  const { H, L, R, T, B } = LINE;
  const { n, max, x, y } = lineGeom(cur, prev, W);
  const pts = rows => rows.map((r, i) => r && [x(i), y(r.count)]).filter(Boolean);
  const curPath = smoothPath(pts(cur));
  const backPts = pts(prev);
  const avg = cur.reduce((a, r) => a + r.count, 0) / Math.max(1, n);
  const lead = max / 10 ** Math.floor(Math.log10(max));
  const div = Math.abs(lead - 2) < 1e-9 || Math.abs(lead - 4) < 1e-9 ? 4 : 5;
  const ticks = Array.from({ length: div + 1 }, (_, k) => k / div * max);
  const step = Math.max(1, Math.ceil(n / 9));
  const id = `kkg${++chartSeq}`;
  return `<svg class="kk-line" viewBox="0 0 ${W} ${H}" data-w="${W}" role="img" aria-label="Показы по дням">
    <defs>
      <linearGradient id="${id}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" class="g0"/><stop offset="1" class="g1"/></linearGradient>
    </defs>
    ${ticks.map((t, k) => `<line class="grid${k ? "" : " base"}" x1="${L}" x2="${W - R}" y1="${y(t)}" y2="${y(t)}"/><text class="ax" x="${L - 10}" y="${y(t) + 4}" text-anchor="end">${fmtAxis(t)}</text>`).join("")}
    ${cur.map((r, i) => (i % step === 0 && n - 1 - i >= step / 2) || i === n - 1 ? `<text class="ax" x="${x(i)}" y="${H - 8}" text-anchor="${i === 0 ? "start" : i === n - 1 ? "end" : "middle"}">${esc(r.date.slice(0, 5))}</text>` : "").join("")}
    <path class="area" fill="url(#${id})" d="${curPath}L${x(n - 1)},${y(0)}L${x(0)},${y(0)}Z"/>
    ${backPts.length > 1 ? `<path class="prev" d="${smoothPath(backPts)}"/>` : ""}
    <line class="avg" x1="${L}" x2="${W - R}" y1="${y(avg)}" y2="${y(avg)}"/>
    <text class="avg-l" x="${W - R}" y="${y(avg) - 6}" text-anchor="end">среднее ${fmtN(avg)}</text>
    <path class="cur" pathLength="1" d="${curPath}"/>
    <line class="cross" x1="0" x2="0" y1="${T}" y2="${H - B}" visibility="hidden"/>
    <circle class="dot prev-dot" r="4" visibility="hidden"/>
    <circle class="dot" r="6" visibility="hidden"/>
    <rect class="hit" x="${L}" y="${T}" width="${W - L - R}" height="${H - T - B}"/>
  </svg>`;
}

function sparkSvg(values, W = 160, H = 44) {
  const max = Math.max(1, ...values), n = values.length;
  const pts = values.map((v, i) => [n <= 1 ? 0 : i * W / (n - 1), 3 + (H - 6) * (1 - v / max)]);
  const d = smoothPath(pts), id = `kks${++chartSeq}`;
  return `<svg class="kk-spark" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true">
    <defs><linearGradient id="${id}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" class="g0"/><stop offset="1" class="g1"/></linearGradient></defs>
    <path class="area" fill="url(#${id})" d="${d}L${W},${H}L0,${H}Z"/><path class="cur" pathLength="1" d="${d}"/></svg>`;
}

function paintMarks(wrap, cur, prev, marks) {
  const svg = wrap.querySelector("svg");
  if (!svg || !marks.size) return;
  const { x, y } = lineGeom(cur, prev, Number(svg.dataset.w) || 1000);
  const base = y(0);
  const g = document.createElementNS("http://www.w3.org/2000/svg", "g");
  g.setAttribute("class", "marks");
  g.innerHTML = [...marks.entries()].map(([i, list]) => `<path class="mk" d="M${x(i).toFixed(1)},${(base - 12).toFixed(1)}l5,5l-5,5l-5,-5z"/>${list.length > 1 ? `<text class="mk-n" x="${x(i).toFixed(1)}" y="${(base - 16).toFixed(1)}" text-anchor="middle">${list.length}</text>` : ""}`).join("");
  svg.insertBefore(g, svg.querySelector(".hit"));
}

function wireLineHover(wrap, cur, prev, backLabel, extra = {}) {
  const svg = wrap.querySelector("svg");
  const tip = wrap.querySelector(".kk-tip");
  const cross = svg.querySelector(".cross"), dot = svg.querySelector(".dot:not(.prev-dot)"), pdot = svg.querySelector(".prev-dot");
  const { L, R } = LINE;
  const { W, n, x, y } = lineGeom(cur, prev, Number(svg.dataset.w) || 1000);
  const prevAligned = prev;
  const hide = () => { tip.hidden = true; [cross, dot, pdot].forEach(el => el.setAttribute("visibility", "hidden")); };
  svg.querySelector(".hit").addEventListener("mousemove", e => {
    const box = svg.getBoundingClientRect();
    const vx = (e.clientX - box.left) / box.width * W;
    const i = Math.max(0, Math.min(n - 1, Math.round((vx - L) / ((W - L - R) / Math.max(1, n - 1)))));
    const px = x(i), py = y(cur[i].count);
    cross.setAttribute("x1", px); cross.setAttribute("x2", px); cross.setAttribute("visibility", "visible");
    dot.setAttribute("cx", px); dot.setAttribute("cy", py); dot.setAttribute("visibility", "visible");
    if (prevAligned[i]) { pdot.setAttribute("cx", px); pdot.setAttribute("cy", y(prevAligned[i].count)); pdot.setAttribute("visibility", "visible"); }
    else pdot.setAttribute("visibility", "hidden");
    const d = parseDay(cur[i].date);
    const diff = prevAligned[i]?.count ? (cur[i].count - prevAligned[i].count) / prevAligned[i].count * 100 : null;
    const rel = extra.marks?.get(i);
    tip.innerHTML = `<span class="kk-tip-d">${WEEKDAYS[(d.getDay() + 6) % 7]}, ${esc(cur[i].date)}</span><b>${fmtN(cur[i].count)}<small> показов</small></b>${prevAligned[i] ? `<span class="kk-tip-p">${esc(backLabel)} ${fmtN(prevAligned[i].count)}${diff == null ? "" : ` <em class="${diff >= 0 ? "kk-up" : "kk-down"}">${diff >= 0 ? "+" : "−"}${Math.abs(diff).toFixed(0)}%</em>`}</span>` : ""}${rel ? `<span class="kk-tip-rel"><span class="kk-tip-rh">Залито в конвертер (по Москве)</span>${rel.slice(0, 4).map(r => `<span class="kk-tip-ri"><span>${esc(r.title)}</span><em>${esc(String(r.episode))} серия</em></span>`).join("")}${rel.length > 4 ? `<span class="kk-tip-rh">и ещё ${rel.length - 4}</span>` : ""}</span>` : ""}`;
    tip.hidden = false;
    const left = px / W * box.width, top = py / LINE.H * box.height;
    const flip = left > box.width - Math.max(200, tip.offsetWidth + 24);
    tip.style.left = `${flip ? left - 14 : left + 14}px`;
    tip.style.top = `${Math.max(46, top)}px`;
    tip.classList.toggle("flip", flip);
  });
  svg.querySelector(".hit").addEventListener("mouseleave", hide);
}

async function renderStats(box) {
  box.innerHTML = `
    <div class="kk-stat-bar">
      <div class="a3-seg" data-st-src><button type="button" class="on" data-v="all-sites">Все сайты</button></div>
      <div class="a3-seg" data-st-range>${[[7, "7 дней"], [30, "30 дней"], [90, "90 дней"], [365, "Год"]].map(([v, t]) => `<button type="button" class="${statsState.days === v ? "on" : ""}" data-v="${v}">${t}</button>`).join("")}</div>
      <button type="button" class="btn ghost" data-st-table>${statsState.table ? "График" : "Таблица"}</button>
      <button type="button" class="btn ghost" data-st-copy title="Скопировать дни и показы (вставляется в Excel и Google Таблицы)"${statsState.table ? "" : " hidden"}>Копировать таблицу</button>
      <button type="button" class="btn ghost" data-kk-open="/users/stats">Кабинет ↗</button>
    </div>
    <div class="kk-stats"><div class="kk-skel"></div></div>
    <details class="kk-faq kk-found"><summary>Найденные плееры</summary><p>Результаты скрипта автодобавления по страницам сайта. В профиле кабинета пока нет ни одного сайта, поэтому список пуст: для страниц с плеером он не нужен.</p>
      <div class="kk-row"><button type="button" class="btn ghost" data-kk-open="/api-links">Найденные плееры ↗</button><button type="button" class="btn ghost" data-kk-open="/users/profile">Настройки кабинета ↗</button></div></details>`;
  const out = box.querySelector(".kk-stats");
  const srcBar = box.querySelector("[data-st-src]");
  let sources = [{ value: "all-sites", title: "Все сайты" }];
  const paintSources = () => {
    srcBar.innerHTML = sources.map(o => `<button type="button" class="${statsState.src === o.value ? "on" : ""}" data-v="${esc(o.value)}">${esc(o.title)}</button>`).join("");
  };
  const sourcesReady = apiGet("/kodik/stats/sources").then(d => {
    sources = d.sources;
    if (!sources.some(s => s.value === statsState.src)) { statsState.src = "all-sites"; saveStats(); load(); }
    paintSources();
  }).catch(() => {});
  srcBar.addEventListener("click", e => { const b = e.target.closest("[data-v]"); if (!b) return; statsState.src = b.dataset.v; saveStats(); paintSources(); load(); });
  box.querySelector("[data-st-range]").addEventListener("click", e => {
    const b = e.target.closest("[data-v]"); if (!b) return;
    statsState.days = Number(b.dataset.v);
    saveStats();
    box.querySelectorAll("[data-st-range] button").forEach(x => x.classList.toggle("on", x === b));
    load();
  });
  const copyBtn = box.querySelector("[data-st-copy]");
  box.querySelector("[data-st-table]").addEventListener("click", e => {
    statsState.table = !statsState.table;
    saveStats();
    e.target.textContent = statsState.table ? "График" : "Таблица";
    copyBtn.hidden = !statsState.table;
    load();
  });
  let shown = null;
  let loadSeq = 0;
  copyBtn.addEventListener("click", () => {
    if (!shown) return;
    const lines = [["Дата", "День", "Показы", shown.backLabel].join("\t"), ...shown.cur.map((r, i) => [r.date, WEEKDAYS[(parseDay(r.date).getDay() + 6) % 7], r.count, shown.back[i] ? shown.back[i].count : ""].join("\t"))];
    navigator.clipboard.writeText(lines.join("\n")).then(() => toast(`Скопировано ${shown.cur.length} дн., вставь в таблицу`, "success"), () => toast("Не вышло скопировать", "error"));
  });

  const monthsHtml = cur => {
    const months = [];
    for (const r of cur) {
      const t = parseDay(r.date), k = t.getFullYear() * 12 + t.getMonth();
      let m = months[months.length - 1];
      if (!m || m.k !== k) { m = { k, y: t.getFullYear(), mo: t.getMonth(), sum: 0, n: 0, dim: new Date(t.getFullYear(), t.getMonth() + 1, 0).getDate() }; months.push(m); }
      m.sum += r.count; m.n++;
    }
    const full = months.filter(m => m.n >= m.dim);
    const mMax = Math.max(1, ...months.map(m => m.sum));
    const top = full.length ? full.reduce((a, m) => m.sum > a.sum ? m : a, full[0]) : null;
    return `<section class="kk-chart kk-months"><div class="kk-chart-h"><div><b>По месяцам</b><span class="kk-dim">сумма показов · неполные месяцы бледнее</span></div>${top ? `<span class="kk-best">лучший — ${MONTHS[top.mo]} ${top.y}</span>` : ""}</div>
      <div class="kk-wd kk-mo" style="grid-template-columns:repeat(${months.length},1fr)">${months.map((m, i) => `<div class="${m.n < m.dim ? "part" : ""}" style="--i:${i}" title="${MONTHS[m.mo]} ${m.y}: ${fmtN(m.sum)} показов за ${m.n} дн.${m.n < m.dim ? " (месяц в периоде не целиком)" : ""}"><span>${fmtAxis(m.sum)}</span><div class="kk-wd-bar"><i style="--h:${Math.max(3, m.sum / mMax * 100).toFixed(1)}%" class="${m === top ? "top" : ""}"></i></div><b>${MONTHS[m.mo]}${i === 0 || m.mo === 0 ? ` ${String(m.y).slice(-2)}` : ""}</b></div>`).join("")}</div></section>`;
  };

  const load = async () => {
    shown = null;
    const my = ++loadSeq;
    out.innerHTML = `<div class="kk-skel"></div>`;
    const days = statsState.days;
    const end = new Date();
    const shift = Math.ceil(days / 7) * 7;
    const backLabel = `${shift / 7} нед. назад`;
    const start = new Date(end.getTime() - (days + shift - 1) * 86400000);
    try {
      const d = await apiGet("/kodik/stats", { domain: statsState.src, start: isoDay(start), end: isoDay(end) });
      if (my !== loadSeq || !out.isConnected) return;
      const all = d.rows.filter(r => !r.event || r.event === "impression").map(r => ({ date: r.date, count: Number(r.count) || 0 }));
      const cur = all.slice(-days), prev = all.slice(-2 * days, -days);
      const byDay = new Map(all.map(r => [parseDay(r.date).getTime(), r]));
      const back = cur.map(r => { const t = parseDay(r.date); t.setDate(t.getDate() - shift); return byDay.get(t.getTime()) || null; });
      const total = cur.reduce((a, r) => a + r.count, 0);
      if (!cur.length || !total) {
        const name = (sources.find(x => x.value === statsState.src) || {}).title || "этого источника";
        out.innerHTML = `<div class="kk-empty"><b>Показов нет</b><p>У «${esc(name)}» за ${days} дн. ни одного показа. Выберите другой источник или период.</p></div>`;
        return;
      }
      const prevTotal = prev.reduce((a, r) => a + r.count, 0);
      const delta = prevTotal ? (total - prevTotal) / prevTotal * 100 : null;
      const best = cur.reduce((a, r) => r.count > a.count ? r : a, cur[0]);
      const last = cur[cur.length - 1];
      const last7 = cur.slice(-7).reduce((a, r) => a + r.count, 0) / Math.min(7, cur.length);
      const byWd = Array.from({ length: 7 }, () => ({ sum: 0, n: 0 }));
      cur.forEach(r => { const w = (parseDay(r.date).getDay() + 6) % 7; byWd[w].sum += r.count; byWd[w].n++; });
      const wdAvg = byWd.map(w => w.n ? w.sum / w.n : 0);
      const wdMax = Math.max(1, ...wdAvg);
      const bestWd = wdAvg.indexOf(Math.max(...wdAvg));
      const srcTitle = (sources.find(s => s.value === statsState.src) || {}).title || "";
      out.innerHTML = `
        <div class="kk-tiles kk-tiles-v2">
          <div class="kk-tile hero"><span class="kk-tile-k">Показы · ${days} дн.</span><b>${fmtN(total)}</b>${delta == null ? `<span>${esc(srcTitle)}</span>` : `<em class="kk-delta ${delta >= 0 ? "kk-up" : "kk-down"}">${delta >= 0 ? "↑" : "↓"} ${Math.abs(delta).toFixed(0)}%<small>к прошлым ${days} дн.</small></em>`}${sparkSvg(cur.map(r => r.count))}</div>
          <div class="kk-tile"><span class="kk-tile-k">В среднем за день</span><b>${fmtN(total / cur.length)}</b><span>за последние 7 дн. — ${fmtN(last7)}</span></div>
          <div class="kk-tile"><span class="kk-tile-k">Лучший день</span><b>${fmtN(best.count)}</b><span>${esc(best.date)} · ${WEEKDAYS[(parseDay(best.date).getDay() + 6) % 7]}</span></div>
          <div class="kk-tile live"><span class="kk-tile-k"><i class="kk-pulse"></i>Сегодня</span><b>${fmtN(last.count)}</b><span>${esc(last.date)} · день ещё идёт</span></div>
        </div>
        ${statsState.table ? `<div class="kk-table"><table><thead><tr><th>Дата</th><th>День</th><th>Показы</th><th>${backLabel}</th></tr></thead><tbody>${cur.map((r, i) => `<tr><td>${esc(r.date)}</td><td>${WEEKDAYS[(parseDay(r.date).getDay() + 6) % 7]}</td><td>${fmtN(r.count)}</td><td>${back[i] ? fmtN(back[i].count) : "—"}</td></tr>`).join("")}</tbody></table></div>`
        : `<section class="kk-chart kk-chart-main"><div class="kk-chart-h"><div><b>Показы по дням</b><span class="kk-dim">${srcTitle ? `${esc(srcTitle)} · ` : ""}${esc(cur[0].date)} — ${esc(last.date)}</span></div><span class="kk-key"><i class="cur"></i>этот период<i class="prev"></i>${backLabel}<i class="avg"></i>среднее</span></div>
            <div class="kk-linewrap">${lineChartSvg(cur, back, Math.max(480, Math.round(out.clientWidth - 40)))}<div class="kk-tip" hidden></div></div></section>`}
        <div class="kk-two">
          <section class="kk-chart"><div class="kk-chart-h"><div><b>По дням недели</b><span class="kk-dim">в среднем за день</span></div><span class="kk-best">пик — ${WEEKDAYS[bestWd]}</span></div>
            <div class="kk-wd">${wdAvg.map((v, i) => `<div title="${WEEKDAYS[i]}: в среднем ${fmtN(v)}" style="--i:${i}"><span>${fmtN(v)}</span><div class="kk-wd-bar"><i style="--h:${Math.max(3, v / wdMax * 100).toFixed(1)}%" class="${i === bestWd ? "top" : ""}"></i></div><b>${WEEKDAYS[i]}</b></div>`).join("")}</div></section>
          <section class="kk-chart kk-srcs"><div class="kk-chart-h"><div><b>Откуда показы</b><span class="kk-dim">доля от всех показов · ${days} дн.</span></div></div><div class="kk-srclist kk-dim"><div class="kk-skel sm"></div></div></section>
        </div>
        ${days >= 90 ? monthsHtml(cur) : ""}`;
      shown = { cur, back, backLabel };
      if (!statsState.table) {
        const wrap = out.querySelector(".kk-linewrap");
        const extra = { marks: new Map() };
        wireLineHover(wrap, cur, back, backLabel, extra);
        if (days <= 90) convUploadsSince(parseDay(cur[0].date).getTime(), 6).then(files => {
          if (my !== loadSeq || !wrap.isConnected) return;
          const idx = new Map(cur.map((r, i) => [r.date, i]));
          for (const f of files) {
            const ms = Date.parse(f.info?.date);
            const i = ms && f.status_class !== "error" ? idx.get(mskDayKey(ms)) : undefined;
            if (i == null) continue;
            if (!extra.marks.has(i)) extra.marks.set(i, []);
            extra.marks.get(i).push({ title: shortTitle(f.info.title), episode: Number(f.info.episode) || f.info.episode || "?" });
          }
          paintMarks(wrap, cur, back, extra.marks);
          if (extra.marks.size) out.querySelector(".kk-chart-main .kk-key")?.insertAdjacentHTML("beforeend", `<i class="rel"></i>заливки серий`);
        }).catch(() => {});
      }
      const list = out.querySelector(".kk-srclist");
      await sourcesReady;
      const totals = await Promise.all(sources.map(s => apiGet("/kodik/stats", { domain: s.value, start: isoDay(new Date(end.getTime() - (days - 1) * 86400000)), end: isoDay(end) })
        .then(r => r.rows.filter(x => !x.event || x.event === "impression").reduce((a, x) => a + (Number(x.count) || 0), 0)).catch(() => null)));
      if (!list.isConnected) return;
      const allIdx = sources.findIndex(x => x.value === "all-sites");
      const base = allIdx >= 0 && totals[allIdx] ? totals[allIdx] : Math.max(1, ...totals.filter(v => v != null));
      const NOTE = { translation: "плееры с вашей озвучкой на любых сайтах", uid: "ваша страница с плеером (ссылки для соцсетей)" };
      const parts = sources.map((s, i) => ({ s, v: totals[i] })).filter(x => x.s.value !== "all-sites");
      list.className = "kk-srclist";
      list.innerHTML = `<div class="kk-src-total"><b>${allIdx >= 0 && totals[allIdx] != null ? fmtN(totals[allIdx]) : "—"}</b><span>всего показов на всех сайтах</span></div>` +
        parts.map(({ s, v }) => {
          const pct = v == null ? null : v / base * 100;
          const note = NOTE[s.value.split(":")[0]] || "";
          const zero = v === 0 && s.value.startsWith("uid:") ? " Ноль, потому что такими ссылками сейчас никто не пользуется." : "";
          return `<div class="kk-src${s.value === statsState.src ? " on" : ""}">
            <span>${esc(s.title)}<small class="kk-src-note">${esc(note + (note && zero ? "." : "") + zero)}</small></span>
            <i><u style="width:${pct == null ? 0 : Math.min(100, pct)}%"></u></i>
            <b>${v == null ? "—" : `${pct.toFixed(pct > 0 && pct < 1 ? 1 : 0)}%`}<em>${v == null ? "" : fmtN(v)}</em></b></div>`;
        }).join("") +
        `<p class="kk-dim kk-src-hint">Это не отдельные источники, а части «Всех сайтов»: их не складывают. Если доля озвучки 100%, значит все показы аккаунта идут через плееры с ${esc(oursName())}.</p>`;
    } catch (err) {
      out.innerHTML = /KODIK_LOGIN/.test(err.message)
        ? `<div class="kk-empty"><b>Нужен вход в кабинет</b><p>Добавьте в <code>/etc/telegram-bot.env</code> две строки и перезапустите сервис:</p>${codeBlock("KODIK_LOGIN=логин_кабинета\nKODIK_PASSWORD=пароль_кабинета")}${codeBlock("systemctl restart telegram-miniapp", "Перезапуск")}</div>`
        : `<div class="kk-empty">${esc(err.message)}</div>`;
    }
  };
  load();
}


const FAQ = [
  ["Как материалы попадают в базу?", "Аниме — по World Art (затем Shikimori): каждый сезон — отдельный сериал («[ТВ-1]», «[ТВ-2]»). Спешлы — в 0 сезон, OVA и прочее — в -1, -2… Фильмы и сериалы — по КиноПоиску, все сезоны в одном сериале."],
  ["Что вообще есть в базе?", "В первую очередь восток: аниме, дорамы, турецкие, индийские, бразильские сериалы. США, Европа и Россия — только контент Netflix, Apple+, Disney+, Amazon по тематике базы."],
  ["Что считается аниме?", "Китайские и корейские 3D-мультфильмы — аниме. Материалы Netflix — в той категории, что на Netflix."],
  ["Как взять ссылку на серию?", "В API — with_episodes / with_episodes_data (ссылка на каждую серию); в iframe — season + episode и only_episode=true; в кабинете — по номеру сезона в колонке «S»."],
  ["Что за «ссылка на страницу»?", "Готовая страница с плеером (with_page_links=true) — когда своего сайта нет. Вид настраивается в кабинете: «Страница для соц сетей»."],
  ["Как парсить последние серии?", "/list с sort=updated_at (по умолчанию) и проходить страницы по next, пока не дойдёте до уже известного updated_at."],
  ["Есть ли лимиты API?", "Жёстких не объявлено; на нашей стороне ответы кэшируются на 5 минут. Выгрузки базы лучше качать не ровно в начале часа, так скорость выше."],
  ["Ошибка в материале, что делать?", "В таблице кабинета — значок треугольника «Добавить заказ на обновление», или чат поддержки справа снизу, или support@kodikres.com."],
];

function renderFaq(box) {
  const item = ([q, a]) => `<details class="kk-faq"><summary>${esc(q)}</summary><p>${esc(a)}</p></details>`;
  const half = Math.ceil(FAQ.length / 2);
  box.innerHTML = `<div class="kk-faqgrid"><div class="kk-faqcol">${FAQ.slice(0, half).map(item).join("")}</div><div class="kk-faqcol">${FAQ.slice(half).map(item).join("")}</div></div>` +
    `<div class="kk-row"><button type="button" class="btn ghost" data-kk-open="/faq">Полный FAQ ↗</button></div>`;
}


let upTimer = 0;
let upData = null;
const up = { f: "", q: "" };
const UP_BUSY = ["queued", "file", "pulling"];
const upStage = it => it.running && !it.kodik?.stage ? "queued" : it.kodik?.stage;
const upBusy = it => UP_BUSY.includes(upStage(it));
const UP_F = {
  ok: it => it.presence === "base" && !upBusy(it),
  run: it => upBusy(it) || it.presence === "converter",
  warn: it => it.presence === "none" && !upBusy(it),
  bad: it => upStage(it) === "failed",
};
const upMissing = items => items.filter(UP_F.warn).sort((a, b) => String(a.title).localeCompare(String(b.title)) || (Number(a.episode) || 0) - (Number(b.episode) || 0));

const KK_IC = {
  upload: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 16V4M7 9l5-5 5 5M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2"/></svg>`,
  close: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>`,
  refresh: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 12a8 8 0 1 1-2.3-5.7M20 4v5h-5"/></svg>`,
};

function runBatchUpload(box, list) {
  if (!list.length) return;
  let i = 0;
  const next = () => {
    if (i >= list.length) { renderUpload(box); return; }
    const it = list[i++];
    openUploadForm(it, () => { renderUpload(box); next(); }, { step: i, total: list.length, skip: next });
  };
  next();
}

async function renderUpload(box) {
  clearTimeout(upTimer);
  let d;
  try { d = await apiGet("/kodik/uploads"); } catch (err) { box.innerHTML = `<div class="kk-empty">${esc(err.message)}</div>`; return; }
  if (!box.isConnected) return;
  if (!d.configured) {
    box.innerHTML = `<div class="kk-empty"><b>Нужен вход в Kodik Converter</b><p>Добавьте на сервере в <code>/etc/telegram-bot.env</code>:</p>
      ${codeBlock("KODIK_CONVERTER_LOGIN=логин_конвертера\nKODIK_CONVERTER_PASSWORD=пароль_конвертера")}${codeBlock("systemctl restart telegram-miniapp", "Перезапуск")}</div>`;
    return;
  }
  upData = d;
  if (!box.querySelector(".kk-up")) mountUpload(box);
  paintUpload(box);
  mountPublishBanner(box.querySelector(".kk-up"));
  if (d.items.some(it => it.running || UP_BUSY.includes(it.kodik?.stage))) {
    upTimer = setTimeout(() => { if (box.isConnected && view === "upload") renderUpload(box); }, 4000);
  }
}

function mountUpload(box) {
  box.innerHTML = `<div class="kk-up">
    <section class="kk-up-hero" data-up-hero></section>
    <div class="kk-upbar">
      <label class="a3-search kk-up-search"><span aria-hidden="true">⌕</span><input type="search" data-up-q placeholder="Найти тайтл" value="${esc(up.q)}" autocomplete="off"></label>
      <div class="kk-up-legend" aria-hidden="true">
        <span class="ok"><i>✓</i>на Kodik</span>
        <span class="warn"><i>↑</i>можно залить</span>
        <span class="run"><i>⏳</i>в пути</span>
        <span class="bad"><i>!</i>ошибка</span>
      </div>
      <div class="kk-upbar-acts">
        <button type="button" class="kc-ours" data-up-missing></button>
        <button type="button" class="btn ghost sm kk-up-ref" data-up-refresh title="Обновить статусы с Kodik">${KK_IC.refresh}<span>Обновить</span></button>
      </div>
    </div>
    <div class="kk-grid kk-up-grid" data-up-grid></div>
    <p class="kk-dim kk-up-foot">Kodik сам скачивает финал с нашего сервера по одноразовой ссылке. Нажмите на серию, чтобы проверить карточку перед отправкой.</p>
  </div>`;
  let t = 0;
  box.querySelector("[data-up-q]").addEventListener("input", e => { clearTimeout(t); t = setTimeout(() => { up.q = e.target.value.trim(); paintUpload(box); }, 200); });
  box.querySelector("[data-up-missing]").addEventListener("click", () => {
    store.set(UP_HIDE_KEY, store.get(UP_HIDE_KEY, "") === "1" ? "" : "1");
    paintUpload(box);
  });
  box.querySelector("[data-up-refresh]").addEventListener("click", async e => {
    const b = e.currentTarget;
    b.disabled = true;
    await renderUpload(box);
    if (b.isConnected) b.disabled = false;
  });
  box.addEventListener("click", async e => {
    const batchBtn = e.target.closest("[data-up-batch]");
    if (batchBtn) {
      if (!can("kodik.upload")) { toast("Нет права «Kodik: заливать».", "info"); return; }
      runBatchUpload(box, upMissing(upData?.items || []));
      return;
    }
    const groupUp = e.target.closest("[data-up-group]");
    if (groupUp) {
      if (!can("kodik.upload")) { toast("Нет права «Kodik: заливать».", "info"); return; }
      const keys = new Set(groupUp.dataset.upGroup.split(",").filter(Boolean));
      const list = upMissing((upData?.items || []).filter(x => keys.has(x.key)));
      runBatchUpload(box, list);
      return;
    }
    const f = e.target.closest("[data-up-f]");
    if (f) { up.f = up.f === f.dataset.upF ? "" : f.dataset.upF; paintUpload(box); return; }
    const ep = e.target.closest("[data-up-key]");
    if (ep && ep.dataset.upKey) {
      if (!can("kodik.upload")) { toast("Нет права «Kodik: заливать».", "info"); return; }
      const it = upData?.items.find(x => x.key === ep.dataset.upKey);
      if (it && !it.readonly) openUploadForm(it, () => renderUpload(box));
      return;
    }
    const pl = e.target.closest("[data-up-play]");
    if (pl) {
      pl.disabled = true;
      try {
        const r = (await apiGet("/kodik/api/search", { shikimori_id: pl.dataset.upPlay, translation_id: account.translation_id, limit: 1 })).results?.[0];
        if (r?.link) openKodikPlayer(r.link, `${pl.dataset.upTitle} — ${oursName()}`);
        else toast(`На Kodik пока нет плеера с ${oursName()} для этого тайтла`, "info");
      } catch (err) { toast(err.message, "error"); }
      pl.disabled = false;
    }
  });
}

function paintUpload(box) {
  const items = upData?.items || [];
  const groups = new Map();
  for (const it of items) {
    const k = it.title_id || it.title;
    if (!groups.has(k)) groups.set(k, { title: it.title, title_id: it.title_id, shiki: it.shiki_id, eps: [] });
    groups.get(k).eps.push(it);
  }
  const needOf = g => (g.eps.some(it => upStage(it) === "failed") ? 0 : g.eps.some(it => it.presence === "none") ? 1
    : g.eps.some(it => it.presence === "converter" || upBusy(it)) ? 2 : 3);
  const onlyMissing = store.get(UP_HIDE_KEY, "") === "1";
  const allGroups = [...groups.values()].sort((a, b) => needOf(a) - needOf(b));
  const doneGroups = allGroups.filter(g => needOf(g) === 3).length;
  const q = up.q.toLowerCase();
  const shownGroups = allGroups.filter(g => (!onlyMissing || needOf(g) < 3) && (!up.f || g.eps.some(UP_F[up.f])) && (!q || String(g.title || "").toLowerCase().includes(q)));
  const n = k => items.filter(UP_F[k]).length;
  const total = items.length;
  const onCount = n("ok");
  const runCount = n("run");
  const warnCount = n("warn");
  const badCount = n("bad");
  const pct = total ? Math.round(onCount * 100 / total) : 0;
  const segs = [
    ["ok", "На Kodik", onCount],
    ["warn", "Можно залить", warnCount],
    ["run", "В пути", runCount],
    ["bad", "Ошибка", badCount],
  ].filter(([, , c]) => c > 0);
  const legBtn = (key, label, count) => `<button type="button" class="kk-hleg${up.f === key ? " on" : ""}" data-up-f="${key}" aria-pressed="${up.f === key}"><i class="${key || "all"}"></i>${label} <b>${count}</b></button>`;
  const missing = upMissing(items).length;
  box.querySelector("[data-up-hero]").innerHTML = `
    <div class="kk-hbig">
      <b>${onCount}</b>
      <span>из ${total} финалов на Kodik · ${pct}%</span>
    </div>
    <div class="kk-hmeterwrap">
      <div class="kk-hmeter" role="img" aria-label="${onCount} из ${total} на Kodik">${segs.map(([k, lbl, c]) => `<i class="${k}" style="flex-grow:${c}" title="${lbl}: ${c}"></i>`).join("")}</div>
      <div class="kk-hmlegend">
        ${legBtn("", "Все", total)}
        ${legBtn("ok", "На Kodik", onCount)}
        ${legBtn("warn", "Можно залить", warnCount)}
        ${legBtn("run", "В пути", runCount)}
        ${badCount ? legBtn("bad", "Ошибки", badCount) : ""}
      </div>
    </div>
    ${missing && can("kodik.upload") ? `<button type="button" class="btn primary kk-hcta" data-up-batch>↑ Залить недостающие · ${missing}</button>` : ""}`;

  const hide = box.querySelector("[data-up-missing]");
  hide.classList.toggle("on", onlyMissing);
  hide.setAttribute("aria-pressed", String(onlyMissing));
  hide.textContent = `Скрыть полностью залитые${doneGroups ? ` · ${doneGroups}` : ""}`;

  const canPlay = !!account?.translation_id;
  const grid = box.querySelector("[data-up-grid]");
  grid.innerHTML = shownGroups.map(g => {
    const on = g.eps.filter(it => it.presence === "base").length;
    const missEps = g.eps.filter(UP_F.warn);
    const hasBad = g.eps.some(UP_F.bad);
    const isDone = on === g.eps.length && !missEps.length && !hasBad;
    const gPct = g.eps.length ? Math.round(on * 100 / g.eps.length) : 0;
    const clsCard = hasBad ? " has-bad" : missEps.length ? " has-missing" : isDone ? " is-done" : "";
    const sorted = [...g.eps].sort((a, b) => (Number(a.episode) || 0) - (Number(b.episode) || 0));
    return `
      <article class="kk-tcard${clsCard}">
        <div class="kk-tcard-top">
          ${g.title_id ? `<img src="${esc(mediaUrl(`/titles/${g.title_id}/art/poster`, { w: 240 }))}" alt="" loading="lazy" decoding="async">` : `<div class="kk-noposter"></div>`}
          <div class="kk-tcard-head">
            <b class="kk-clamp2" title="${esc(g.title || "")}">${esc(g.title || "?")}</b>
            <div class="kk-tcard-stat">
              <div class="kk-tprog" title="${gPct}% на Kodik"><i style="width:${gPct}%"></i></div>
              <b>${on}</b><span>из ${g.eps.length}</span>
            </div>
            <div class="kk-tcard-acts">
              ${missEps.length && can("kodik.upload") ? `<button type="button" class="kk-up-pill warn" data-up-group="${esc(missEps.map(x => x.key).join(","))}" title="Отправить недостающие серии этого тайтла">↑ Залить ${missEps.length}</button>` : ""}
              ${canPlay && g.shiki && on ? `<button type="button" class="kk-up-pill" data-up-play="${esc(String(g.shiki))}" data-up-title="${esc(g.title || "")}" title="Открыть наш плеер на Kodik">▶ Плеер</button>` : ""}
            </div>
          </div>
        </div>
        <div class="kk-eps">${sorted.map(it => {
          if (it.readonly || !it.key) {
            return `<span class="kk-ep ok" title="уже на Kodik (файла нет в отчётах и архиве)"><b>${esc(String(it.episode ?? "?"))}</b><span>✓</span></span>`;
          }
          const stage = upStage(it);
          const busy = UP_BUSY.includes(stage);
          const cls = busy ? "run" : stage === "failed" ? "bad" : it.presence === "base" ? "ok" : it.presence === "converter" ? "run" : it.presence === "none" ? "warn" : "";
          const tip = busy ? (it.kodik?.text || "отправляю") : stage === "failed" ? `ошибка: ${it.kodik?.error || ""}` : it.presence === "base" ? "уже на Kodik (нажмите, чтобы заменить)" : it.presence === "converter" ? `в конвертере: ${it.converter_status}` : "нет на Kodik (нажмите, чтобы залить)";
          return `<button type="button" class="kk-ep ${cls}" data-up-key="${esc(it.key)}" title="${esc(tip)}"${busy ? ` style="--p:${it.kodik?.pct ?? 0}" disabled` : ""}>
            <b>${esc(String(it.episode ?? "?"))}</b><span>${busy ? `${it.kodik?.pct ?? 0}%` : cls === "ok" ? "✓" : cls === "warn" ? "↑" : cls === "bad" ? "!" : "⏳"}</span></button>`;
        }).join("")}</div>
        ${g.eps.filter(it => upStage(it) === "failed").map(it => `<div class="kk-uperr">${esc(String(it.episode))} серия: ${esc(it.kodik?.error || "не отправилось")}</div>`).join("")}
        ${g.eps.filter(upBusy).map(it => `<div class="kk-uprun">${esc(String(it.episode))} серия: ${esc(it.kodik?.text || "отправляю…")}</div>`).join("")}
      </article>`;
  }).join("") || `<div class="kk-empty">${q ? "Тайтл не найден." : up.f ? "Таких серий сейчас нет." : onlyMissing && items.length ? "Всё уже на Kodik." : "Готовых финалов нет."}</div>`;
  grid.querySelectorAll(".kk-tcard img").forEach(img => img.addEventListener("error", () => { const ph = document.createElement("div"); ph.className = "kk-noposter"; img.replaceWith(ph); }));
}

const latinOnly = v => /[a-z]/i.test(v) && !/[а-яё]/i.test(v);
async function openUploadForm(it, onDone, batch = null) {
  const overlay = openSheet(`
    <div class="ta-head">
      <div class="ta-head-main">
        <span class="ta-head-ic">${KK_IC.upload}</span>
        <div class="ta-head-txt"><h2>Залить в Kodik</h2><p>Собираю карточку…</p></div>
      </div>
      <button type="button" class="ta-close" data-x aria-label="Закрыть">${KK_IC.close}</button>
    </div>
    <div class="ta-body"><div class="kk-dim">Загружаю данные тайтла и базы Kodik…</div></div>`, "wide");
  overlay.classList.add("ta-overlay");
  const sheet = overlay.querySelector(".sheet");
  sheet.classList.add("ta-sheet", "kk-upsheet");
  sheet.querySelector("[data-x]")?.addEventListener("click", () => dismissSheet(overlay));
  const skipBtn = batch ? `<button type="button" class="btn ghost" data-skip title="Не отправлять эту серию и открыть следующую">Пропустить</button>` : "";
  const wireSkip = () => sheet.querySelector("[data-skip]")?.addEventListener("click", () => { dismissSheet(overlay); batch.skip(); });
  let pre;
  try { pre = await apiGet("/kodik/upload/prefill", { key: it.key }); } catch (err) {
    sheet.innerHTML = `
      <div class="ta-head">
        <div class="ta-head-main"><span class="ta-head-ic">${KK_IC.upload}</span><div class="ta-head-txt"><h2>Залить в Kodik</h2><p>${esc(it.title || "")}</p></div></div>
        <button type="button" class="ta-close" data-x aria-label="Закрыть">${KK_IC.close}</button>
      </div>
      <div class="ta-body"><div class="bc-warn">${esc(err.message)}</div></div>
      <div class="ta-foot"><span></span><div>${skipBtn}<button type="button" class="btn" data-x>Закрыть</button></div></div>`;
    sheet.querySelectorAll("[data-x]").forEach(b => b.addEventListener("click", () => dismissSheet(overlay)));
    wireSkip();
    return;
  }
  const f = pre.fields;
  const field = ([k, label]) => `<label class="pub-f-${k}"><span>${esc(label)}</span><input class="field-input" name="${k}" value="${esc(String(f[k] ?? ""))}" autocomplete="off"></label>`;
  sheet.innerHTML = `
    <div class="ta-head">
      <div class="ta-head-main">
        <span class="ta-head-ic">${KK_IC.upload}</span>
        <div class="ta-head-txt">
          <h2>${batch ? `<span class="kk-upstep">${batch.step} из ${batch.total}</span>` : ""}Залить в Kodik</h2>
          <p>${esc(it.title || "")} · ${esc(String(it.episode ?? ""))} серия</p>
        </div>
      </div>
      <button type="button" class="ta-close" data-x aria-label="Закрыть">${KK_IC.close}</button>
    </div>
    <div class="ta-body kk-upform pub-review">
      ${(pre.notes || []).map(n => `<div class="bc-warn">${esc(n)}</div>`).join("")}
      ${pre.dup ? `<div class="bc-warn">${esc(pre.dup)}. Отправлять повторно стоит, только если это замена.</div>
      <label class="pub-again"><input type="checkbox" data-again> Повторно отправить в Kodik (замена ранее загруженной серии)</label>` : ""}
      ${!pre.found ? `<div class="bc-warn">Тайтла пока нет в базе Kodik: поля заполнены из нашего тайтла, проверьте название и год.</div>` : ""}
      <form class="kk-bgrid kk-upgrid">
        ${KODIK_MAIN.map(field).join("")}
        <label><span>Приоритет</span><select class="field-input" name="priority">
          <option value="1"${String(f.priority) === "1" ? " selected" : ""}>Высокий, новинка</option><option value="0"${String(f.priority) === "0" ? " selected" : ""}>Обычный</option><option value="-1">Низкий</option>
        </select></label>
        <details class="pub-more">
          <summary>Ещё поля <span>${KODIK_MORE.filter(([k]) => String(f[k] ?? "").trim()).length} из ${KODIK_MORE.length} заполнено</span></summary>
          <div class="kk-bgrid kk-upgrid">${KODIK_MORE.map(field).join("")}</div>
        </details>
      </form>
      <p class="kk-dim kk-up-rules">Правила конвертера: название только по-русски, озвучка как в базе, без вшитой рекламы. При ошибке в полях файл удалят.</p>
    </div>
    <div class="ta-foot">
      <button type="button" class="btn ghost" data-x${batch ? ` title="Закрыть и остановить очередь"` : ""}>${batch ? "Остановить" : "Отмена"}</button>
      <div class="pub-foot-acts"><span class="pub-foot-need" role="status"></span>${skipBtn}<button type="button" class="btn primary" data-send>${batch && batch.step < batch.total ? "Отправить и дальше" : "Отправить в Kodik"}</button></div>
    </div>`;
  sheet.querySelectorAll("[data-x]").forEach(b => b.addEventListener("click", () => dismissSheet(overlay)));
  wireSkip();
  const form = sheet.querySelector("form");
  const send = sheet.querySelector("[data-send]");
  const again = sheet.querySelector("[data-again]");
  const sync = () => {
    const bad = [];
    for (const [k, [ok, text]] of Object.entries(KODIK_RULES)) {
      const input = form.elements[k];
      const fail = !ok(input.value.trim());
      input.classList.toggle("is-bad", fail);
      input.setAttribute("aria-invalid", String(fail));
      if (fail) bad.push(text);
      if (fail && input.closest("details")) input.closest("details").open = true;
    }
    const latin = !bad.length && latinOnly(form.elements.title.value);
    form.elements.title.classList.toggle("is-bad", latin || bad.includes(KODIK_RULES.title[1]));
    sheet.querySelector(".pub-foot-need").textContent = bad.length ? `Проверьте: ${bad.join(", ")}` : latin ? "Kodik просит название по-русски"
      : again && !again.checked ? "Серия уже была в Kodik: отметьте повторную отправку" : "";
    send.disabled = bad.length > 0 || !!(again && !again.checked);
  };
  form.addEventListener("input", sync);
  again?.addEventListener("change", sync);
  form.addEventListener("submit", e => { e.preventDefault(); if (!send.disabled) send.click(); });
  sync();
  send.addEventListener("click", async () => {
    const fields = Object.fromEntries([...form.elements].filter(x => x.name).map(x => [x.name, x.value.trim()]));
    send.disabled = true;
    try {
      await apiPost("/kodik/upload", { key: it.key, fields, stamp: pre.stamp, again: !!again?.checked });
      toast("Отправляю в Kodik, статус в списке", "success");
      dismissSheet(overlay);
      onDone();
    } catch (err) { toast(err.message, "error"); send.disabled = false; }
  });
}


const CONV_FILTERS = [["", "Все"], ["hidden", "Скрытые"], ["to-be-deleted", "На удалении"], ["error", "Ошибки"]];
const conv = { filter: "", page: 1, query: "", local: "" };

let convTimer = 0;
const CONV_LOCAL = [["", "Вся страница"], ["busy", "В обработке"], ["wait", "Ждут модерации"], ["base", "В базе"], ["error", "Ошибки"]];
const convBusy = f => !["finished", "error", ""].includes(f.status_class);
const convKind = f => f.status_class === "error" ? "error" : convBusy(f) ? "busy" : f.info?.in_base ? "base" : "wait";
const convDay = iso => {
  const d = new Date(iso);
  if (isNaN(d)) return "Без даты";
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const day = new Date(d); day.setHours(0, 0, 0, 0);
  const diff = Math.round((today - day) / 86400000);
  if (diff === 0) return "Сегодня";
  if (diff === 1) return "Вчера";
  const s = d.toLocaleDateString("ru-RU", { weekday: "short", day: "numeric", month: "long" });
  return s.charAt(0).toUpperCase() + s.slice(1);
};
const convWait = iso => {
  const h = Math.floor((Date.now() - new Date(iso)) / 3600000);
  if (!Number.isFinite(h) || h < 0) return "";
  return h < 1 ? "меньше часа" : h < 48 ? `${h} ч` : `${Math.floor(h / 24)} дн.`;
};

async function renderConverter(box) {
  clearTimeout(convTimer);
  box.innerHTML = `<div class="kk-stat-bar">
      <div class="a3-seg">${CONV_FILTERS.map(([k, t]) => `<button type="button" class="${conv.filter === k ? "on" : ""}" data-cf="${k}">${t}<i data-cfc="${k}"></i></button>`).join("")}</div>
      <input class="field-input kk-search" data-cq placeholder="Поиск по названию" value="${esc(conv.query)}">
      <button type="button" class="btn ghost" data-conv-open>Открыть конвертер ↗</button>
    </div><div class="kk-conv"><div class="kk-skel"></div></div>`;
  const out = box.querySelector(".kk-conv");
  box.querySelector("[data-conv-open]").addEventListener("click", () => openLink("https://converter.kodikres.com/media-files"));
  box.querySelectorAll("[data-cf]").forEach(b => b.addEventListener("click", () => { conv.filter = b.dataset.cf; conv.page = 1; renderConverter(box); }));
  let t = 0;
  box.querySelector("[data-cq]").addEventListener("input", e => { conv.query = e.target.value; clearTimeout(t); t = setTimeout(() => { conv.page = 1; load(); }, 450); });
  const rel = iso => { const d = new Date(iso); if (isNaN(d)) return ""; const h = Math.round((Date.now() - d) / 3600000); return h < 1 ? "только что" : h < 24 ? `${h} ч назад` : `${Math.round(h / 24)} дн. назад`; };
  let files = [], page = 1, posters = {};
  const card = f => {
    const i = f.info || {};
    const [ru, orig] = String(i.title || "").split(" / ");
    const poster = posterSrc(posters[i.shikimori_id]) || "";
    const busy = convBusy(f);
    const wait = !busy && f.status_class !== "error" && !i.in_base ? convWait(i.date) : "";
    return `<article class="kk-card kk-ccard">
      <div class="kk-cover">${poster ? `<img src="${esc(poster)}" alt="" loading="lazy" decoding="async">` : `<div class="kk-noposter"></div>`}
        <span class="kk-epbadge">${i.season ? `S${esc(String(Number(i.season)))} · ` : ""}${esc(String(Number(i.episode) || i.episode || "?"))} серия</span></div>
      <div class="kk-card-main">
        <b class="kk-clamp2">${esc(ru || "?")}</b>
        ${orig ? `<span class="kk-dim kk-clamp1">${esc(orig)}</span>` : ""}
        <div class="kk-tags">
          <span class="kk-tag kk-st ${esc(f.status_class)}">${esc(f.status || "—")}</span>
          ${i.in_base ? `<span class="kk-tag ongoing" title="${esc(i.in_base_text)}">✓ в базе Kodik</span>` : `<span class="kk-tag anons" title="${esc(i.in_base_text || "Модератор ещё не добавил файл в базу")}">ждёт модерации${wait ? ` · ${wait}` : ""}</span>`}
          ${i.quality ? `<span class="kk-tag">${esc(i.quality)}</span>` : ""}${i.size ? `<span class="kk-tag">${esc(i.size)}</span>` : ""}
          ${i.priority ? `<span class="kk-tag">приоритет: ${esc(i.priority.toLowerCase())}</span>` : ""}
        </div>
        ${busy ? `<div class="kk-prog"><u style="width:${Math.max(3, Number(i.progress) || 0)}%"></u></div>` : ""}
        <div class="kk-card-foot">
          <span class="kk-dim">${esc([i.translation, i.year, rel(i.date)].filter(Boolean).join(" · "))}</span>
          <span class="kk-acts">
            ${f.player ? `<button type="button" class="btn ghost" data-cv-play="${esc(f.player)}" data-cv-title="${esc(`${ru} · ${Number(i.episode) || i.episode} серия`)}">▶ Плеер</button><button type="button" class="btn ghost" data-kk-copy="${esc(playerUrl(f.player))}">Ссылка</button>` : ""}
            ${i.shikimori_id ? `<button type="button" class="btn ghost" data-cv-shiki="${esc(i.shikimori_id)}">Shikimori ↗</button>` : ""}
          </span>
        </div>
      </div>
    </article>`;
  };
  const paint = () => {
    const counts = Object.fromEntries(CONV_LOCAL.map(([k]) => [k, k ? files.filter(f => convKind(f) === k).length : files.length]));
    if (conv.local && !counts[conv.local]) conv.local = "";
    const shown = conv.local ? files.filter(f => convKind(f) === conv.local) : files;
    const days = [];
    for (const f of shown) {
      const label = convDay(f.info?.date);
      if (days[days.length - 1]?.label !== label) days.push({ label, files: [] });
      days[days.length - 1].files.push(f);
    }
    const live = files.some(convBusy);
    out.innerHTML = `
      <div class="kk-convsum">
        ${CONV_LOCAL.filter(([k]) => !k || counts[k]).map(([k, label]) => `<button type="button" class="kc-ours kk-cl-${k || "all"}${conv.local === k ? " on" : ""}" data-cl="${k}" aria-pressed="${conv.local === k}">${label} · ${counts[k]}</button>`).join("")}
        <span class="kk-dim kk-convnote">страница ${page}${live ? " · идёт обработка, обновляю каждые 20 с" : ""}</span>
      </div>
      ${days.map(dy => `<div class="kk-conv-day"><b>${esc(dy.label)}</b><span class="kk-dim">${dy.files.length} ${dy.files.length === 1 ? "файл" : dy.files.length < 5 ? "файла" : "файлов"}</span></div>
        <div class="kk-grid kk-grid-wide">${dy.files.map(card).join("")}</div>`).join("") || `<div class="kk-empty">На этой странице таких файлов нет.</div>`}
      <div class="kk-row kk-pager">${page > 1 ? `<button type="button" class="btn ghost" data-cp="-1">← Назад</button>` : ""}<span class="kk-dim">страница ${page}</span>${files.length >= 20 ? `<button type="button" class="btn ghost" data-cp="1">Дальше →</button>` : ""}</div>`;
    out.querySelectorAll(".kk-cover img").forEach(img => img.addEventListener("error", () => { const ph = document.createElement("div"); ph.className = "kk-noposter"; img.replaceWith(ph); }, { once: true }));
  };
  out.addEventListener("click", e => {
    const cl = e.target.closest("[data-cl]");
    if (cl) { conv.local = cl.dataset.cl; paint(); return; }
    const pl = e.target.closest("[data-cv-play]");
    if (pl) { openKodikPlayer(pl.dataset.cvPlay, pl.dataset.cvTitle); return; }
    const sh = e.target.closest("[data-cv-shiki]");
    if (sh) { openLink(`https://shikimori.one/animes/${encodeURIComponent(sh.dataset.cvShiki)}`); return; }
    const cp = e.target.closest("[data-cp]");
    if (cp) { conv.page += Number(cp.dataset.cp); conv.local = ""; load(); }
  });
  const load = async (quiet = false) => {
    clearTimeout(convTimer);
    if (!quiet) out.innerHTML = `<div class="kk-skel"></div>`;
    try {
      const d = await apiGet("/kodik/converter/files", { filter: conv.filter, page: conv.page, query: conv.query });
      if (!out.isConnected) return;
      for (const [k, n] of Object.entries(d.counts || {})) { const el = box.querySelector(`[data-cfc="${k}"]`); if (el) el.textContent = ` ${Number(n) || 0}`; }
      files = d.files || []; page = Number(d.page) || 1; posters = d.posters || {};
      if (!files.length) { out.innerHTML = `<div class="kk-empty">${conv.query ? "Ничего не нашлось." : "Здесь пусто."}</div>`; return; }
      paint();
      if (files.some(convBusy)) convTimer = setTimeout(() => { if (out.isConnected && view === "converter") load(true); }, 20000);
    } catch (err) {
      if (quiet) return;
      out.innerHTML = /KODIK_CONVERTER/.test(err.message)
        ? `<div class="kk-empty"><b>Нужен вход в конвертер</b>${codeBlock("KODIK_CONVERTER_LOGIN=логин_конвертера\nKODIK_CONVERTER_PASSWORD=пароль_конвертера")}${codeBlock("systemctl restart telegram-miniapp", "Перезапуск")}</div>`
        : `<div class="kk-empty">${esc(err.message)}</div>`;
    }
  };
  load();
}

const RENDER = {
  upload: renderUpload, converter: renderConverter,
  catalog: renderCatalog, translations: renderTranslations, dumps: renderDumps, api: renderApi, player: renderPlayer,
  iframe: renderIframe, scripts: renderScripts, dle: renderDle, stats: renderStats, faq: renderFaq,
};
