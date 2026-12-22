import { apiGet, apiPost, toast, clientHeaders, mediaUrl, openSheet, dismissSheet } from "./api.js";
import { invoke, openExternal } from "./tauri.js";
import { imgProxy } from "./title-page.js";

const proxied = new WeakMap();
const PROXY_HOSTS_KEY = "pc-proxy-hosts";
const PROXY_HOST_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const proxyHosts = new Set();
const hostOf = u => {
  try { return new URL(u).hostname.toLowerCase(); } catch (_) { return ""; }
};
const baseHost = h => {
  const parts = String(h || "").toLowerCase().split(".").filter(Boolean);
  return parts.length > 2 ? parts.slice(-2).join(".") : parts.join(".");
};
const needsProxy = h => {
  if (!h) return false;
  if (proxyHosts.has(h)) return true;
  const bh = baseHost(h);
  return !!bh && proxyHosts.has(bh);
};
const loadProxyHosts = () => {
  try {
    const raw = JSON.parse(localStorage.getItem(PROXY_HOSTS_KEY) || "{}");
    const now = Date.now();
    let changed = false;
    for (const [h, t] of Object.entries(raw || {})) {
      if (typeof t === "number" && now - t < PROXY_HOST_TTL_MS) {
        proxyHosts.add(h);
        const bh = baseHost(h);
        if (bh) proxyHosts.add(bh);
      } else {
        changed = true;
      }
    }
    if (changed) {
      const clean = {};
      for (const h of proxyHosts) if (typeof raw[h] === "number") clean[h] = raw[h];
      localStorage.setItem(PROXY_HOSTS_KEY, JSON.stringify(clean));
    }
  } catch (_) { }
};
const saveProxyHost = h => {
  if (!h) return;
  try {
    const raw = JSON.parse(localStorage.getItem(PROXY_HOSTS_KEY) || "{}");
    const now = Date.now();
    raw[h] = now;
    const bh = baseHost(h);
    if (bh && bh !== h) raw[bh] = now;
    localStorage.setItem(PROXY_HOSTS_KEY, JSON.stringify(raw));
  } catch (_) { }
};
const rememberProxyHost = h => {
  if (!h) return;
  const bh = baseHost(h);
  const had = proxyHosts.has(h) && (!bh || proxyHosts.has(bh));
  proxyHosts.add(h);
  if (bh) proxyHosts.add(bh);
  if (!had) saveProxyHost(h);
};
loadProxyHosts();
const releaseCoverSrc = id => mediaUrl(`/parser/access/release-cover/${encodeURIComponent(id)}/img`);
const pcImg = u => {
  if (!u || !/^https:\/\//i.test(u) || u.includes("/img_proxy") || u.includes("/parser/access/")) return u || "";
  const h = hostOf(u);
  if (needsProxy(h)) return imgProxy(u) || u;
  return u;
};
const upgradeHostImages = (h, skipIm = null) => {
  if (!h) return;
  const bh = baseHost(h);
  document.querySelectorAll("#pr-results .pc-wrap img, .pp-zoom img").forEach(other => {
    if (other === skipIm || (other.complete && other.naturalWidth > 0)) return;
    const osrc = other.currentSrc || other.src;
    if (!osrc || !/^https:\/\//i.test(osrc) || osrc.includes("/img_proxy")) return;
    const oh = hostOf(osrc);
    if (oh !== h && (!bh || baseHost(oh) !== bh)) return;
    const alt = imgProxy(osrc);
    if (!alt || alt === osrc) return;
    const tried = proxied.get(other) || new Set();
    if (tried.has(alt)) return;
    tried.add(osrc);
    tried.add(alt);
    proxied.set(other, tried);
    other.dataset.pcDirectHost = oh;
    other.classList.add("is-retrying");
    other.src = alt;
  });
};
document.addEventListener("error", e => {
  const im = e.target;
  if (im?.tagName !== "IMG") return;
  if (!im.closest("#pr-results .pc-wrap, .pp-zoom")) return;
  const src = im.currentSrc || im.src;
  if (/^https:\/\//i.test(src) && !src.includes("/img_proxy") && !src.includes("/parser/access/")) {
    const tried = proxied.get(im) || new Set();
    if (!tried.has(src)) {
      const alt = imgProxy(src);
      if (alt && alt !== src) {
        tried.add(src);
        tried.add(alt);
        proxied.set(im, tried);
        const h = hostOf(src);
        if (h) {
          im.dataset.pcDirectHost = h;
          upgradeHostImages(h, im);
        }
        e.stopImmediatePropagation();
        im.classList.add("is-retrying");
        im.src = alt;
        return;
      }
    }
  }
  if (im.classList.contains("pc-banner")) { im.remove(); return; }
  if (im.classList.contains("pc-ava")) {
    const ph = document.createElement("span");
    ph.className = `${im.className} is-empty`;
    ph.setAttribute("aria-hidden", "true");
    const nm = im.closest(".pc-card, .pc-head")?.querySelector(".pc-name")?.textContent?.trim() || "";
    ph.textContent = nm.slice(0, 1).toUpperCase();
    im.replaceWith(ph);
    return;
  }
  if (im.dataset.pcFallback) return;
  const th = im.closest(".pc-thumb, .pc-cover");
  if (th) {
    th.classList.add("is-empty");
    im.remove();
  }
}, true);
document.addEventListener("load", e => {
  const im = e.target;
  if (im?.tagName !== "IMG") return;
  im.classList.remove("is-retrying");
  const h = im.dataset?.pcDirectHost;
  if (!h) return;
  delete im.dataset.pcDirectHost;
  rememberProxyHost(h);
  upgradeHostImages(h, im);
}, true);

const CACHE_MS = 60 * 60 * 1000;
const memo = new Map();
const IDB_NAME = "pc-catalog-cache";
const IDB_STORE = "api";
let idbPromise = null;
function openCacheDb() {
  if (idbPromise) return idbPromise;
  if (typeof indexedDB === "undefined") return Promise.resolve(null);
  idbPromise = new Promise(resolve => {
    try {
      const req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) db.createObjectStore(IDB_STORE, { keyPath: "k" });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch (_) { resolve(null); }
  });
  return idbPromise;
}
function idbPut(k, t, v) {
  openCacheDb().then(db => {
    if (!db) return;
    try {
      const tx = db.transaction(IDB_STORE, "readwrite");
      tx.objectStore(IDB_STORE).put({ k, t, v });
    } catch (_) { }
  });
}
const idbReady = openCacheDb().then(db => {
  if (!db) return;
  return new Promise(resolve => {
    try {
      const tx = db.transaction(IDB_STORE, "readwrite");
      const store = tx.objectStore(IDB_STORE);
      const now = Date.now();
      const req = store.openCursor();
      req.onsuccess = () => {
        const cur = req.result;
        if (!cur) { resolve(); return; }
        const row = cur.value;
        if (row && typeof row.t === "number" && now - row.t < CACHE_MS) {
          const existing = memo.get(row.k);
          if (!existing) {
            if (memo.size < 1000) memo.set(row.k, { t: row.t, p: Promise.resolve(row.v), v: row.v, ok: true });
          } else if (!existing.ok) {
            existing.t = row.t;
            existing.v = row.v;
            existing.ok = true;
          }
        } else {
          try { cur.delete(); } catch (_) { }
        }
        cur.continue();
      };
      req.onerror = () => resolve();
    } catch (_) { resolve(); }
  });
});
let fastBroken = false;
let cfHeaderCache = { ts: 0, value: "" };
async function cfHeaderValue() {
  if (Date.now() - cfHeaderCache.ts < 120_000) return cfHeaderCache.value;
  cfHeaderCache = { ts: Date.now(), value: "" };
  try {
    const hosts = await invoke("lt_cf_list");
    if (!hosts?.length) return "";
    const map = {};
    for (const host of hosts) {
      const e = await invoke("lt_cf_get_cookies", { host }).catch(() => null);
      if (e?.cookies) map[host] = { cookies: e.cookies, ua: e.ua || "" };
    }
    if (!Object.keys(map).length) return "";
    cfHeaderCache.value = btoa(unescape(encodeURIComponent(JSON.stringify(map))));
  } catch { }
  return cfHeaderCache.value;
}
export function invalidateCfHeader() {
  cfHeaderCache = { ts: 0, value: "" };
  memo.clear();
  openCacheDb().then(db => {
    if (!db) return;
    try { db.transaction(IDB_STORE, "readwrite").objectStore(IDB_STORE).clear(); } catch (_) { }
  });
}
async function fastGet(path, q) {
  const cf = await cfHeaderValue();
  const extra = cf ? { "X-Catalog-CF": cf } : undefined;
  const tauri = window.__TAURI_INTERNALS__;
  if (tauri && !fastBroken) {
    const qs = q ? `?${new URLSearchParams(Object.entries(q).filter(([, v]) => v !== "" && v != null))}` : "";
    try {
      const headers = clientHeaders({});
      if (cf) headers["X-Catalog-CF"] = cf;
      const r = await tauri.invoke("api_get_fast", { path: path + qs, headers });
      if (r.status === 200) return JSON.parse(r.body);
      if (r.status !== 401 && r.status !== 426) {
        let detail = `Ошибка ${r.status}`;
        try {
          const parsed = JSON.parse(r.body);
          if (typeof parsed?.detail === "string" && parsed.detail) detail = parsed.detail;
        } catch (_) { }
        const err = new Error(detail);
        err.status = r.status;
        throw err;
      }
    } catch (e) {
      if (e && typeof e.status === "number") throw e;
      if (/not found|unknown|not allowed/i.test(String(e))) fastBroken = true;
    }
  }
  return apiGet(path, q, extra);
}
function ckey(path, q) {
  return `${path}?${JSON.stringify(q || {})}`;
}
function cpeek(path, q) {
  const hit = memo.get(ckey(path, q));
  return hit && hit.ok && Date.now() - hit.t < CACHE_MS ? hit.v : undefined;
}
function cget(path, q) {
  const key = ckey(path, q);
  const hit = memo.get(key);
  if (hit && Date.now() - hit.t < CACHE_MS) return hit.p;
  const entry = { t: Date.now(), p: null, v: undefined, ok: false };
  const p = idbReady.then(() => {
    if (entry.ok) return entry.v;
    return fastGet(path, q).then(v => {
      entry.t = Date.now();
      entry.v = v;
      entry.ok = true;
      idbPut(key, entry.t, v);
      return v;
    });
  });
  entry.p = p;
  memo.set(key, entry);
  p.catch(() => { if (memo.get(key) === entry) memo.delete(key); });
  if (memo.size > 1000) memo.delete(memo.keys().next().value);
  return p;
}
function markQueued(btn, jobId, html) {
  if (!jobId) return;
  btn.dataset.idle ??= btn.innerHTML;
  btn.dataset.pcJobId = jobId;
  btn.innerHTML = html;
}
const queuedReleases = new Map();
const isDead = x => Number(x.seeders) === 0 && Number(x.published) > 0 && Date.now() / 1000 - Number(x.published) > 86400;
document.addEventListener("parser:jobs", ev => {
  const list = Array.isArray(ev.detail) ? ev.detail : [];
  const present = new Set(list.map(j => String(j.id)));
  const reset = new Set(list.filter(j => j.status === "cancelled" || j.status === "error").map(j => String(j.id)));
  for (const [k, v] of queuedReleases) {
    const id = String(v);
    if (reset.has(id) || !present.has(id)) queuedReleases.delete(k);
  }
  document.querySelectorAll("[data-pc-job-id]").forEach(b => {
    const id = String(b.dataset.pcJobId || "");
    if (!id || (!reset.has(id) && present.has(id))) return;
    b.disabled = false;
    b.classList.remove("done");
    if (b.dataset.idle) b.innerHTML = b.dataset.idle;
    delete b.dataset.pcJobId;
  });
});
const warmedImgs = new Set();
function warmImgUrls(urls, limit = 16) {
  let n = 0;
  for (const raw of urls) {
    if (n >= limit) break;
    if (!raw) continue;
    const src = pcImg(raw);
    if (!src || warmedImgs.has(src)) continue;
    warmedImgs.add(src);
    if (warmedImgs.size > 1500) warmedImgs.delete(warmedImgs.keys().next().value);
    const im = new Image();
    im.referrerPolicy = "no-referrer";
    im.decoding = "async";
    if (!src.includes("/img_proxy") && /^https:\/\//i.test(src)) {
      const h = hostOf(src);
      im.onerror = () => {
        const alt = imgProxy(src);
        if (!alt || alt === src || warmedImgs.has(alt)) return;
        warmedImgs.add(alt);
        const fb = new Image();
        fb.referrerPolicy = "no-referrer";
        fb.decoding = "async";
        fb.onload = () => { if (h) rememberProxyHost(h); };
        fb.src = alt;
      };
    }
    im.src = src;
    n++;
  }
}
const prefetch = (path, q) => {
  cget(path, q).then(d => {
    if (!d || typeof d !== "object") return;
    if (path.startsWith("/parser/access/creator/")) {
      const list = [];
      if (d.icon) list.push(d.icon);
      if (d.banner) list.push(d.banner);
      for (const p of d.items || []) if (p.thumb) list.push(p.thumb);
      warmImgUrls(list, 18);
    } else if (path === "/parser/access/posts") {
      warmImgUrls((d.items || []).map(p => p.thumb), 16);
    } else if (path === "/parser/access/catalog") {
      const list = [];
      for (const a of (d.items || []).slice(0, 12)) {
        if (a.icon) list.push(a.icon);
        if (a.banner) list.push(a.banner);
      }
      warmImgUrls(list, 20);
    } else if (path === "/parser/access/post") {
      const imgs = (d.images || []).slice(0, 3).map(im => im.full || im.thumb);
      warmImgUrls(imgs, 3);
    }
  }).catch(() => { });
};

const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const cssUrl = u => `url("${String(u || "").replace(/["\\\n\r]/g, encodeURIComponent)}")`;
const SORTS = [["favorited", "Популярные"], ["updated", "Недавние"], ["indexed", "Новые в базе"], ["name", "По имени"], ["service", "По сервису"]];
const fmtNum = n => Number(n || 0).toLocaleString("ru-RU");
// Author "updated" comes as unix seconds or an ISO string depending on the source.
const parseTsMs = v => {
  if (v == null || v === "") return NaN;
  return typeof v === "number" ? (v < 1e12 ? v * 1000 : v) : Date.parse(v);
};
const fmtAgo = v => {
  const ms = parseTsMs(v);
  if (!Number.isFinite(ms)) return "";
  const d = new Date(ms);
  const now = new Date();
  const dayStart = x => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((dayStart(now) - dayStart(d)) / 86400e3);
  if (days <= 0) return "сегодня";
  if (days === 1) return "вчера";
  if (days < 31) return `${days} дн. назад`;
  return d.toLocaleDateString("ru-RU", { day: "2-digit", month: "2-digit", year: "numeric" });
};
const fmtDateTime = v => {
  const ms = parseTsMs(v);
  if (!Number.isFinite(ms)) return "";
  return new Date(ms).toLocaleString("ru-RU", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });
};
const fmtDate = s => { const d = new Date(s); return isNaN(d) ? "" : d.toLocaleDateString("ru-RU", { day: "2-digit", month: "2-digit", year: "numeric" }); };

function pager(page, pages, attr) {
  if (pages <= 1) return "";
  const near = [1, pages, page - 2, page - 1, page, page + 1, page + 2, ...(page < 5 ? [2, 3, 4, 5] : []), ...(page > pages - 4 ? [pages - 4, pages - 3, pages - 2, pages - 1] : [])];
  const nums = [...new Set(near)].filter(n => n >= 1 && n <= pages).sort((a, b) => a - b);
  const btn = (p, label, on = false, off = false, tip = "") =>
    `<button type="button" class="pc-page${on ? " on" : ""}" ${attr}="${p}"${off ? " disabled" : ""}${tip ? ` title="${tip}" aria-label="${tip}"` : ""}>${label}</button>`;
  const gap = `<button type="button" class="pc-page pc-gap" data-pc-jump="${attr}" data-pages="${pages}" title="Перейти к странице">…</button>`;
  const list = nums.map((n, i) => (i && n - nums[i - 1] > 1 ? gap : "") + btn(n, fmtNum(n), n === page)).join("");
  return `<div class="pc-pager">${btn(page - 1, "‹", false, page === 1, "Назад")}${list}${btn(page + 1, "›", false, page === pages, "Дальше")}</div>`;
}

let tabLabels = {};
const TABS = [["authors", "Авторы", "Профили авторов с постами и файлами"], ["posts", "Посты", "Лента: новые, популярные, теги"], ["releases", "Раздачи", "Торренты: качает сервер, вкладку можно закрыть"]];
const tabs = active => `<div class="pc-top">
  <div class="pc-headline"><span><b>Каталог</b><small>${esc((TABS.find(t => t[0] === active) || TABS[0])[2])}</small></span>
    <span class="pc-head-actions">
      <button type="button" class="btn sm" data-pc-cf title="Если сайт просит проверку Cloudflare: пройдите её в окне приложения">Пройти проверку</button>
      <button type="button" class="btn sm" data-pc-close title="Вернуться к поиску по ссылке">✕ Закрыть</button>
    </span></div>
  <div class="pc-tabs">${TABS.map(([id, n]) =>
    `<button type="button" class="pc-tab${id === active ? " on" : ""}" data-pc-tab="${id}">${srcChip(id)}${esc(tabLabels[id] || n)}</button>`).join("")}</div></div>`;

let site = "a";
let flipNext = false;
const SRC_ICON = `<svg class="pc-src-ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 7h11l-3-3M17 17H6l3 3" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
function srcChip(tab) {
  const names = tabLabels.sources;
  if (!names || (tab !== "authors" && tab !== "posts") || !names[site]) return "";
  const others = Object.keys(names).filter(k => k !== site).map(k => names[k]).join(", ");
  return `<span class="pc-src${flipNext ? " flip" : ""}" data-pc-src title="Сменить на ${esc(others)}">${esc(names[site])}${SRC_ICON}</span><span class="pc-src-sep">·</span>`;
}
const SITE_KEY = "pc-last-site";

const skel = (cls, n) => `<div class="${cls}">${`<div class="pc-sk"></div>`.repeat(n)}</div>`;
const DICE = `<svg class="pc-ico" viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="4" fill="none" stroke="currentColor" stroke-width="2"/><circle cx="8.5" cy="8.5" r="1.6" fill="currentColor"/><circle cx="15.5" cy="15.5" r="1.6" fill="currentColor"/><circle cx="12" cy="12" r="1.6" fill="currentColor"/></svg>`;
const TAB_KEY = "pc-last-tab";
const saveTab = t => { try { localStorage.setItem(TAB_KEY, t); } catch (_) { } };

const FAV_KEY = "pc-fav-authors";
const RECENT_KEY = "pc-recent-authors";
const SEEN_KEY = "pc-seen-posts";
const readList = k => { try { const v = JSON.parse(localStorage.getItem(k) || "[]"); return Array.isArray(v) ? v : []; } catch (_) { return []; } };
const writeList = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (_) { } };
const seenPosts = new Set(readList(SEEN_KEY));
function markSeen(url) {
  if (!url || seenPosts.has(url)) return;
  seenPosts.add(url);
  writeList(SEEN_KEY, [...seenPosts].slice(-3000));
}
const authorKey = (service, id) => `${site}:${service}/${id}`;
const authorEntry = a => ({ key: authorKey(a.service, a.id), site, service: a.service, id: String(a.id), name: a.name || String(a.id), icon: a.icon || "", service_name: a.service_name || a.service });
const isFav = (service, id) => readList(FAV_KEY).some(f => f.key === authorKey(service, id));
function toggleFav(a) {
  const e = authorEntry(a);
  const list = readList(FAV_KEY);
  const i = list.findIndex(f => f.key === e.key);
  if (i >= 0) list.splice(i, 1); else list.unshift(e);
  writeList(FAV_KEY, list.slice(0, 300));
  return i < 0;
}
function rememberAuthor(a) {
  const e = authorEntry(a);
  writeList(RECENT_KEY, [e, ...readList(RECENT_KEY).filter(x => x.key !== e.key)].slice(0, 16));
}

const st = { q: "", service: "", sort: "favorited", order: "", imported: false, page: 1, services: [] };
const effectiveOrder = () => st.order || (st.sort === "name" || st.sort === "service" ? "asc" : "desc");
const rs = { q: "", category: "", sort: "id", page: 1 };
const fs = { mode: "search", q: "", tag: "", period: "week", page: 1, mediaOnly: false };
let detachKeys = null;

// Full-screen viewer: wheel zooms toward the cursor, drag pans, click on the image toggles
// zoom, click on the backdrop or Esc closes.
function openZoom(list, start = 0) {
  if (!list || !list.length) return;
  let idx = Math.max(0, Math.min(list.length - 1, start));
  const ov = document.createElement("div");
  ov.className = "pp-zoom";
  ov.innerHTML = `<img src="${esc(pcImg(list[idx]))}" alt="" referrerpolicy="no-referrer" draggable="false">${list.length > 1 ? `<span class="pp-zoom-n"></span><button type="button" class="pp-zoom-nav prev" data-zoom-step="-1" aria-label="Предыдущая картинка">‹</button><button type="button" class="pp-zoom-nav next" data-zoom-step="1" aria-label="Следующая картинка">›</button>` : ""}`;
  const img = ov.querySelector("img");
  const counter = ov.querySelector(".pp-zoom-n");
  let s = 1, x = 0, y = 0, drag = null, moved = false;
  const apply = () => {
    img.style.transform = `translate(${x}px, ${y}px) scale(${s})`;
    ov.classList.toggle("is-zoomed", s > 1);
  };
  const count = () => { if (counter) counter.textContent = `${idx + 1} / ${list.length}`; };
  const step = dir => {
    idx = (idx + dir + list.length) % list.length;
    s = 1; x = 0; y = 0;
    apply();
    img.src = pcImg(list[idx]);
    count();
  };
  count();
  const zoomAt = (ns, cx, cy) => {
    ns = Math.min(8, Math.max(1, ns));
    const r = ov.getBoundingClientRect();
    const px = cx - r.left - r.width / 2, py = cy - r.top - r.height / 2;
    x = px - (px - x) * (ns / s);
    y = py - (py - y) * (ns / s);
    s = ns;
    if (s === 1) { x = 0; y = 0; }
    apply();
  };
  const close = () => { ov.remove(); document.removeEventListener("keydown", onKey, true); };
  const onKey = e => {
    if (e.key === "Escape") { e.stopPropagation(); close(); return; }
    if (list.length > 1 && (e.key === "ArrowLeft" || e.key === "ArrowRight")) { e.preventDefault(); e.stopPropagation(); step(e.key === "ArrowLeft" ? -1 : 1); }
  };
  ov.addEventListener("wheel", e => { e.preventDefault(); zoomAt(s * (e.deltaY < 0 ? 1.2 : 1 / 1.2), e.clientX, e.clientY); }, { passive: false });
  ov.addEventListener("pointerdown", e => {
    if (e.button !== 0 || e.target.closest("[data-zoom-step]")) return;
    drag = { sx: e.clientX, sy: e.clientY, x, y };
    moved = false;
    ov.setPointerCapture(e.pointerId);
  });
  ov.addEventListener("pointermove", e => {
    if (!drag) return;
    const dx = e.clientX - drag.sx, dy = e.clientY - drag.sy;
    if (!moved && Math.hypot(dx, dy) < 4) return;
    moved = true;
    if (s > 1) { x = drag.x + dx; y = drag.y + dy; apply(); }
  });
  ov.addEventListener("pointerup", () => { drag = null; });
  ov.addEventListener("click", e => {
    const nav = e.target.closest("[data-zoom-step]");
    if (nav) { step(Number(nav.dataset.zoomStep)); return; }
    if (moved) return;
    const r = img.getBoundingClientRect(); // pointer capture retargets click to the overlay
    const onImg = e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
    if (onImg) zoomAt(s > 1 ? 1 : 2.5, e.clientX, e.clientY);
    else close();
  });
  document.addEventListener("keydown", onKey, true);
  document.body.append(ov);
}

async function openCfSolveDialog(onChanged) {
  const existing = await invoke("lt_cf_list").catch(() => []);
  const rows = existing.length
    ? existing.map(h => `<li><span>${esc(h)}</span><button type="button" class="btn sm" data-cf-del="${esc(h)}">Удалить</button></li>`).join("")
    : '<li class="muted">Пока ничего нет.</li>';
  const wrap = openSheet(`<h2>Проверка Cloudflare</h2>
    <p class="pc-cf-text">Вставьте полный адрес сайта. Откроется окно приложения: пройдите проверку, дождитесь загрузки страницы и закройте окно. Cookie сами зашифруются и сохранятся.</p>
    <input type="text" id="pc-cf-url" class="field-input" placeholder="https://example.com/" aria-label="Адрес сайта" spellcheck="false">
    <div class="pc-cf-label">Сохранено</div>
    <ul id="pc-cf-list" class="pc-cf-list">${rows}</ul>
    <div class="sheet-actions">
      <button type="button" class="btn ghost" data-d="no">Закрыть</button>
      <button type="button" class="btn primary" id="pc-cf-go">Открыть</button>
    </div>`);
  const close = () => dismissSheet(wrap);
  wrap.querySelector('[data-d="no"]').addEventListener("click", close);
  wrap.querySelector("#pc-cf-url").addEventListener("keydown", e => { if (e.key === "Enter") wrap.querySelector("#pc-cf-go").click(); });
  wrap.querySelector("#pc-cf-go").addEventListener("click", async e => {
    const btn = e.currentTarget;
    const url = wrap.querySelector("#pc-cf-url").value.trim();
    if (!/^https?:\/\//i.test(url)) { toast("Нужен полный URL с http(s)", "warn"); return; }
    btn.disabled = true;
    try {
      const r = await invoke("lt_cf_solve_url", { url });
      invalidateCfHeader();
      toast(`CF пройден для ${r.host}`, "ok");
      close();
      onChanged?.();
    } catch (err) {
      toast(String(err?.message || err), "error");
      btn.disabled = false;
    }
  });
  wrap.querySelectorAll("[data-cf-del]").forEach(b => b.addEventListener("click", async () => {
    const host = b.dataset.cfDel;
    try { await invoke("lt_cf_clear", { host }); invalidateCfHeader(); b.closest("li").remove(); toast(`${host}: сброшено`, "ok"); onChanged?.(); }
    catch (err) { toast(String(err?.message || err), "error"); }
  }));
  setTimeout(() => wrap.querySelector("#pc-cf-url")?.focus(), 30);
}

export function openCatalog(box, { onPick, onClose, onQueued, labels }) {
  tabLabels = labels || {};
  let seq = 0;
  let keys = null;
  detachKeys?.();
  const keyCtl = new AbortController();
  detachKeys = () => { keyCtl.abort(); keys = null; };
  document.addEventListener("keydown", ev => {
    if (!keys) return;
    if (!box.isConnected) { detachKeys(); return; }
    if (!box.offsetParent || ev.ctrlKey || ev.altKey || ev.metaKey || ev.shiftKey) return;
    if (ev.target.closest?.("input, textarea, select, [contenteditable]") || document.querySelector(".overlay, .pp-zoom")) return;
    keys(ev);
  }, { signal: keyCtl.signal });
  box.addEventListener("click", ev => {
    const gap = ev.target.closest("[data-pc-jump]");
    if (!gap) return;
    ev.stopImmediatePropagation();
    const input = document.createElement("input");
    Object.assign(input, { type: "number", min: 1, max: gap.dataset.pages, placeholder: `1–${gap.dataset.pages}`, className: "pc-page pc-jump" });
    input.setAttribute("aria-label", "Номер страницы");
    const back = () => { if (input.isConnected) input.replaceWith(gap); };
    input.addEventListener("keydown", e => {
      if (e.key === "Escape") { e.stopPropagation(); back(); return; }
      if (e.key !== "Enter" || !input.value) return;
      const go = document.createElement("button");
      go.setAttribute(gap.dataset.pcJump, Math.max(1, Math.min(+gap.dataset.pages, Math.round(+input.value))));
      input.replaceWith(go);
      go.click();
    });
    input.addEventListener("blur", back);
    gap.replaceWith(input);
    input.focus();
  }, { signal: keyCtl.signal, capture: true });
  let hoverTimer = 0;
  let searchTimer = 0;
  let activeIo = null;
  const VIEW_CACHE_MAX = 24;
  const viewCache = new Map();
  const getView = key => {
    const hit = viewCache.get(key);
    if (!hit) return null;
    if (Date.now() - hit.t >= CACHE_MS) {
      viewCache.delete(key);
      return null;
    }
    viewCache.delete(key);
    viewCache.set(key, hit);
    return hit;
  };
  const putView = (key, el, data) => {
    if (!el) return;
    const prevKey = el.dataset.pcVkey;
    if (prevKey && prevKey !== key && viewCache.get(prevKey)?.el === el) viewCache.delete(prevKey);
    el.dataset.pcVkey = key;
    viewCache.delete(key);
    viewCache.set(key, { el, data, t: Date.now() });
    if (viewCache.size > VIEW_CACHE_MAX) viewCache.delete(viewCache.keys().next().value);
  };
  const syncSeen = root => {
    root.querySelectorAll("[data-pc-post]").forEach(btn => {
      if (!seenPosts.has(btn.dataset.pcPost) || btn.classList.contains("seen")) return;
      btn.classList.add("seen");
      const th = btn.querySelector(".pc-thumb");
      if (th && !th.querySelector(".pc-seen")) {
        const sp = document.createElement("span");
        sp.className = "pc-seen";
        sp.textContent = "просмотрено";
        th.append(sp);
      }
    });
  };
  const stopView = () => {
    clearTimeout(searchTimer);
    searchTimer = 0;
    if (activeIo) { activeIo.disconnect(); activeIo = null; }
  };
  const cleanup = () => {
    seq++;
    stopView();
    viewCache.clear();
    clearTimeout(hoverTimer);
    hoverTimer = 0;
    box.onclick = null;
    box.onpointerover = null;
    detachKeys();
  };
  const splitPair = raw => {
    const s = String(raw || "");
    const i = s.indexOf("/");
    return i < 0 ? [s, ""] : [s.slice(0, i), s.slice(i + 1)];
  };
  const wireSearch = (input, getWrap, onFire, delay = 400) => {
    if (!input) return;
    const run = () => {
      if (!getWrap()?.isConnected) return;
      onFire(input.value.trim());
    };
    input.addEventListener("input", () => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(run, delay);
    });
    input.addEventListener("keydown", ev => {
      if (ev.key !== "Enter") return;
      ev.preventDefault();
      clearTimeout(searchTimer);
      run();
    });
  };
  box.onpointerover = ev => {
    const el = ev.target.closest("[data-pc-post],[data-pc-author]");
    clearTimeout(hoverTimer);
    if (!el) return;
    hoverTimer = setTimeout(() => {
      if (el.dataset.pcPost) { prefetch("/parser/access/post", { url: el.dataset.pcPost }); return; }
      const [svc, id] = splitPair(el.dataset.pcAuthor);
      if (!svc || !id) return;
      prefetch(`/parser/access/creator/${encodeURIComponent(svc)}/${encodeURIComponent(id)}`, { page: 1, site });
    }, 50);
  };

  const toTop = () => box.scrollIntoView({ block: "start" });

  function tabClick(ev) {
    if (ev.target.closest("[data-pc-close]")) { cleanup(); onClose(); return true; }
    if (ev.target.closest("[data-pc-cf]")) {
      openCfSolveDialog(() => {
        viewCache.clear();
        const active = box.querySelector(".pc-tab.on")?.dataset.pcTab || "authors";
        if (active === "releases") showReleases(); else if (active === "posts") showFeed(); else showAuthors();
      });
      return true;
    }
    const sw = ev.target.closest("[data-pc-src]");
    if (sw) {
      const srcKeys = Object.keys(tabLabels.sources || {});
      if (!srcKeys.length) return true;
      site = srcKeys[(srcKeys.indexOf(site) + 1) % srcKeys.length] || "a";
      try { localStorage.setItem(SITE_KEY, site); } catch (_) { }
      flipNext = true;
      Object.assign(st, { service: "", order: "", imported: false, page: 1 });
      Object.assign(fs, { page: 1, tag: fs.mode === "tag" ? "" : fs.tag, mode: fs.mode === "tag" ? "tags" : fs.mode });
      const tab = sw.closest("[data-pc-tab]")?.dataset.pcTab;
      saveTab(tab);
      if (tab === "posts") showFeed(); else showAuthors();
      return true;
    }
    const t = ev.target.closest("[data-pc-tab]");
    if (!t) return false;
    const tab = t.dataset.pcTab;
    saveTab(tab);
    if (tab === "releases") showReleases(); else if (tab === "posts") showFeed(); else showAuthors();
    return true;
  }

  async function showReleases() {
    stopView();
    const my = ++seq;
    keys = null;
    const reqQ = { q: rs.q, category: rs.category, sort: rs.sort, page: rs.page };
    const vkey = `releases:${rs.q}:${rs.category}:${rs.sort}:${rs.page}`;
    const shellId = "releases";
    const mountCover = (slot, rid, directUrl = "") => {
      if (!slot || !slot.isConnected) return;
      const img = document.createElement("img");
      img.alt = "";
      img.decoding = "async";
      img.dataset.pcFallback = "1";
      let triedDirect = false;
      const fail = () => {
        if (!triedDirect) {
          triedDirect = true;
          delete img.dataset.pcFallback;
          const useDirect = u => {
            if (!slot.isConnected) return;
            if (!u) { slot.classList.add("is-empty"); img.remove(); return; }
            img.referrerPolicy = "no-referrer";
            img.src = pcImg(u);
          };
          if (directUrl) { useDirect(directUrl); return; }
          cget(`/parser/access/release-cover/${encodeURIComponent(rid)}`)
            .then(c => useDirect(c?.url || ""))
            .catch(() => useDirect(""));
          return;
        }
        slot.classList.add("is-empty");
        img.remove();
      };
      img.addEventListener("error", fail);
      img.src = releaseCoverSrc(rid);
      slot.replaceChildren(img);
    };
    const bindReleases = d => {
      activeIo = new window.IntersectionObserver(entries => entries.forEach(en => {
        if (!en.isIntersecting) return;
        activeIo?.unobserve(en.target);
        const rid = en.target.dataset.pcCover;
        if (!rid || !en.target.isConnected) return;
        mountCover(en.target, rid, en.target.dataset.pcCoverUrl || "");
      }), { rootMargin: "240px" });
      box.querySelectorAll("[data-pc-cover]").forEach(el => {
        if (!el.querySelector("img") && !el.classList.contains("is-empty")) activeIo.observe(el);
      });
      box.onclick = async ev => {
        if (tabClick(ev)) return;
        const pg = ev.target.closest("[data-pc-rpage]");
        if (pg && !pg.disabled) { rs.page = +pg.dataset.pcRpage; toTop(); showReleases(); return; }
        const op = ev.target.closest("[data-pc-open]");
        if (op) { const x = d.items?.[+op.dataset.pcOpen]; if (x) showRelease(x); return; }
        const sv = ev.target.closest("[data-pc-server]");
        if (sv) {
          const x = d.items?.[+sv.dataset.pcServer];
          if (!x) return;
          sv.disabled = true;
          try {
            const r = await apiPost("/parser/download", { url: x.magnet, name: x.title });
            markQueued(sv, r?.job_id, "В очереди");
            if (r?.job_id) queuedReleases.set(x.magnet, r.job_id);
            if (!r?.job_id) sv.textContent = "В очереди";
            toast("Раздача в очереди загрузок: когда будет готова, нажмите «Сохранить»", "success");
            onQueued?.();
          } catch (e) { sv.disabled = false; toast(String(e?.message || e), "error"); }
          return;
        }
        const mg = ev.target.closest("[data-pc-magnet]");
        if (mg) {
          const x = d.items?.[+mg.dataset.pcMagnet];
          if (!x?.magnet) return;
          try { await invoke("open_magnet", { magnet: x.magnet }); toast("Открыто в торрент-клиенте", "success"); }
          catch (e) { toast(String(e?.message || e), "error"); }
          return;
        }
        const cp = ev.target.closest("[data-pc-copy]");
        if (cp) {
          const x = d.items?.[+cp.dataset.pcCopy];
          if (!x?.magnet) return;
          try { await navigator.clipboard.writeText(x.magnet); toast("Magnet в буфере", "info"); }
          catch { toast("Не вышло скопировать", "error"); }
        }
      };
    };
    const sameShell = box.firstElementChild?.dataset.pcShell === shellId && !!box.firstElementChild.querySelector("[data-pc-body]");
    const cached = !sameShell ? getView(vkey) : null;
    if (cached) {
      box.replaceChildren(cached.el);
      const rcat = cached.el.querySelector("[data-pc-rcat]");
      if (rcat) rcat.value = rs.category;
      const rsort = cached.el.querySelector("[data-pc-rsort]");
      if (rsort) rsort.value = rs.sort;
      const rsearch = cached.el.querySelector(".pc-search");
      if (rsearch && document.activeElement !== rsearch) rsearch.value = rs.q;
      bindReleases(cached.data);
      return;
    }
    let wrap = sameShell ? box.firstElementChild : null;
    if (!wrap) {
      box.innerHTML = `<div class="pc-wrap" data-pc-shell="${shellId}">${tabs("releases")}
        <div class="pc-bar">
          <input type="search" class="pc-search" placeholder="Название, студия, RJ-код" value="${esc(rs.q)}" spellcheck="false">
          <select class="pc-select" data-pc-rcat></select>
          <select class="pc-select" data-pc-rsort></select>
        </div>
        <div class="pc-body" data-pc-body></div>
      </div>`;
      wrap = box.firstElementChild;
      wireSearch(wrap.querySelector(".pc-search"), () => wrap, val => { rs.q = val; rs.page = 1; showReleases(); }, 400);
      wrap.querySelector("[data-pc-rcat]").addEventListener("change", e => { rs.category = e.target.value; rs.page = 1; showReleases(); });
      wrap.querySelector("[data-pc-rsort]").addEventListener("change", e => { rs.sort = e.target.value; rs.page = 1; showReleases(); });
    }
    const bodyEl = wrap.querySelector("[data-pc-body]");
    let d = cpeek("/parser/access/releases", reqQ);
    if (!d) {
      bodyEl.innerHTML = skel("pc-rels", 8);
      box.onclick = ev => { tabClick(ev); };
      try {
        d = await cget("/parser/access/releases", reqQ);
      } catch (e) {
        if (my === seq) bodyEl.innerHTML = `<div class="pc-empty">Раздачи недоступны: ${esc(e.message || e)}</div>`;
        return;
      }
      if (my !== seq) return;
    }
    prefetch("/parser/access/releases", { q: rs.q, category: rs.category, sort: rs.sort, page: rs.page + 1 });
    const rcat = wrap.querySelector("[data-pc-rcat]");
    if (rcat && !rcat.options.length && (d.categories || []).length) {
      rcat.innerHTML = d.categories.map(c => `<option value="${esc(c.id)}">${esc(c.name)}</option>`).join("");
    }
    if (rcat) rcat.value = rs.category;
    const rsort = wrap.querySelector("[data-pc-rsort]");
    if (rsort && !rsort.options.length && (d.sorts || []).length) {
      rsort.innerHTML = d.sorts.map(c => `<option value="${esc(c.id)}">${esc(c.name)}</option>`).join("");
    }
    if (rsort) rsort.value = rs.sort;
    const fmtTs = t => (t ? new Date(t * 1000).toLocaleDateString("ru-RU", { day: "2-digit", month: "2-digit", year: "numeric" }) : "");
    const nav = `<div class="pc-pager"><button type="button" class="pc-page" data-pc-rpage="${rs.page - 1}"${rs.page === 1 ? " disabled" : ""}>‹ Назад</button>
      <span class="pc-page on">${rs.page}</span><button type="button" class="pc-page" data-pc-rpage="${rs.page + 1}"${d.has_next ? "" : " disabled"}>Вперёд ›</button></div>`;
    const rCount = (d.items || []).length;
    bodyEl.innerHTML = `
      <div class="pc-subbar"><span class="pc-count">Страница ${rs.page}${rCount ? ` · на странице ${rCount}` : ""}</span>${nav}</div>
      <div class="pc-rels">${(d.items || []).map((x, i) => {
        const dead = isDead(x);
        const job = queuedReleases.get(x.magnet);
        return `
        <div class="pc-rel${x.trusted ? " trusted" : ""}${x.remake ? " remake" : ""}${dead ? " dead" : ""}">
          ${"cover" in x
            ? `<span class="pc-cover${x.cover ? "" : " is-empty"}"${x.cover ? ` data-pc-cover="${esc(x.id)}" data-pc-cover-url="${esc(x.cover)}"` : ""} data-pc-open="${i}" title="Подробнее"></span>`
            : `<span class="pc-cover" data-pc-cover="${esc(x.id)}" data-pc-open="${i}" title="Подробнее"></span>`}
          <span class="pc-rbody">
            <span class="pc-rflags"><span class="pc-badge">${esc(x.category_name)}</span>${x.trusted ? `<span class="pc-rflag ok" title="Раздачу выложил доверенный автор">доверенный</span>` : ""}${x.remake ? `<span class="pc-rflag bad" title="Перезалив чужой раздачи">перезалив</span>` : ""}${dead ? `<span class="pc-rflag bad" title="Сейчас никто не раздаёт, скачивание может не начаться">нет сидов</span>` : ""}</span>
            <b class="pc-ptitle pc-open" data-pc-open="${i}" title="${esc(x.title)}">${esc(x.title)}</b>
            <small class="pc-rstats"><span class="pc-rsize">${esc(x.size)}</span><span class="up">▲ ${x.seeders}</span><span class="down">▼ ${x.leechers}</span><span>⬇ ${fmtNum(x.downloads)}</span><span class="pc-rdate">${esc(fmtTs(x.published))}</span></small>
            <span class="pc-ract"><button type="button" class="btn sm primary" data-pc-server="${i}"${job ? ` data-pc-job-id="${esc(String(job))}" data-idle="Скачать" disabled` : ""} title="Сервер скачает раздачу сам, потом заберёте файл из «Очереди и загрузок»">${job ? "В очереди" : "Скачать"}</button><button type="button" class="btn sm" data-pc-magnet="${i}">В торрент-клиент</button><button type="button" class="btn sm" data-pc-copy="${i}">Magnet</button></span>
          </span>
        </div>`;
      }).join("") || `<div class="pc-empty">Ничего не нашлось.</div>`}</div>
      ${nav}`;
    putView(vkey, wrap, d);
    bindReleases(d);
  }

  const UNIT = { bytes: 1, kib: 1024, mib: 1024 ** 2, gib: 1024 ** 3, tib: 1024 ** 4 };
  const toBytes = s => { const m = /([\d.]+)\s*(\w+)/.exec(s || ""); return m ? +m[1] * (UNIT[m[2].toLowerCase()] || 1) : 0; };
  const fmtBytes = n => n >= 1024 ** 3 ? `${(n / 1024 ** 3).toFixed(2)} ГБ` : n >= 1024 ** 2 ? `${(n / 1024 ** 2).toFixed(1)} МБ` : `${Math.ceil(n / 1024)} КБ`;

  async function showRelease(x) {
    if (!x) return;
    stopView();
    const toList = keepPlace(showReleases);
    const my = ++seq;
    const back = `<button type="button" class="btn sm" data-pc-rback>← К раздачам</button>`;
    const relPath = `/parser/access/release/${encodeURIComponent(x.id)}`;
    let d = cpeek(relPath);
    if (!d) {
      box.innerHTML = `<div class="pc-wrap">${tabs("releases")}<div class="pc-bar">${back}</div><div class="pc-empty">Загружаю раздачу…</div></div>`;
      box.onclick = ev => { if (tabClick(ev)) return; if (ev.target.closest("[data-pc-rback]")) toList(); };
      keys = ev => { if (ev.key === "Escape" || ev.key === "Backspace") { ev.preventDefault(); toList(); } };
      try {
        d = await cget(relPath);
      } catch (e) {
        if (my === seq) box.innerHTML = `<div class="pc-wrap">${tabs("releases")}<div class="pc-bar">${back}</div><div class="pc-empty">Раздача недоступна: ${esc(e.message || e)}</div></div>`;
        return;
      }
      if (my !== seq) return;
    } else {
      keys = ev => { if (ev.key === "Escape" || ev.key === "Backspace") { ev.preventDefault(); toList(); } };
    }
    const files = d.files || [];
    const root = files.length > 1 && files.every(f => f.path.includes("/")) && new Set(files.map(f => f.path.split("/")[0])).size === 1
      ? files[0].path.split("/")[0] : "";
    const shown = p => (root ? p.slice(root.length + 1) : p);
    box.innerHTML = `<div class="pc-wrap">${tabs("releases")}
      <div class="pc-bar">${back}</div>
      <div class="pc-rdetail">
        <div class="pc-rmain">
          <span class="pc-cover pc-dcover"></span>
          <div class="pc-rinfo">
            <span class="pc-rflags"><span class="pc-badge">${esc(x.category_name)}</span>${x.trusted ? `<span class="pc-rflag ok">доверенный</span>` : ""}${x.remake ? `<span class="pc-rflag bad">перезалив</span>` : ""}${isDead(x) ? `<span class="pc-rflag bad" title="Сейчас никто не раздаёт, скачивание может не начаться">нет сидов</span>` : ""}</span>
            <b class="pc-rtitle">${esc(x.title)}</b>
            <small class="pc-rstats"><span>${esc(x.size)}</span><span class="up">▲ ${x.seeders}</span><span class="down">▼ ${x.leechers}</span><span>⬇ ${fmtNum(x.downloads)}</span></small>
  <span class="pc-ract"><button type="button" class="btn sm primary" data-pc-get title="Сервер скачает выбранное сам, потом заберёте файл из «Очереди и загрузок»">Скачать</button><button type="button" class="btn sm" data-pc-dmagnet>В торрент-клиент</button><button type="button" class="btn sm" data-pc-dcopy>Magnet</button></span>
            ${d.description ? `<div class="pc-rdesc">${esc(d.description.replace(/\*\*/g, ""))}</div>` : ""}
          </div>
        </div>
        ${(d.images || []).length > 1 ? `<div class="pc-gallery">${d.images.map((u, i) => `<img src="${esc(pcImg(u))}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer" data-pc-gal="${i}" title="Открыть картинку">`).join("")}</div>` : ""}
        <div class="pc-files">
          <div class="pc-fhead"><label><input type="checkbox" data-pc-fall checked> Файлы (${files.length})${root ? ` <small class="pc-froot">📁 ${esc(root)}</small>` : ""}</label><span data-pc-fsum></span></div>
          ${files.map((f, i) => `<label class="pc-file"><input type="checkbox" data-pc-file="${i}" checked><span class="pc-fname" title="${esc(f.path)}">${esc(shown(f.path))}</span><small>${esc(f.size)}</small></label>`).join("") || `<div class="pc-empty">Список файлов не указан, скачается вся раздача.</div>`}
        </div>
      </div>
    </div>`;
    box.querySelectorAll(".pc-gallery img").forEach(img => img.addEventListener("error", () => img.remove()));
    const dcoverSlot = box.querySelector(".pc-dcover");
    if (dcoverSlot) {
      const img = document.createElement("img");
      img.alt = "";
      img.decoding = "async";
      img.addEventListener("error", () => dcoverSlot.remove());
      img.src = releaseCoverSrc(x.id);
      dcoverSlot.replaceChildren(img);
    }
    const boxes = [...box.querySelectorAll("[data-pc-file]")];
    const all = box.querySelector("[data-pc-fall]");
    const get = box.querySelector("[data-pc-get]");
    const sum = () => {
      const on = boxes.filter(b => b.checked);
      const bytes = on.reduce((n, b) => n + toBytes(files[+b.dataset.pcFile]?.size), 0);
      box.querySelector("[data-pc-fsum]").textContent = files.length ? `выбрано ${on.length} · ${fmtBytes(bytes)}` : "";
      all.checked = on.length === boxes.length;
      all.indeterminate = on.length > 0 && on.length < boxes.length;
      get.disabled = files.length > 0 && !on.length;
      get.textContent = on.length && on.length < boxes.length ? `Скачать выбранное (${on.length})` : "Скачать";
    };
    all.addEventListener("change", () => { boxes.forEach(b => { b.checked = all.checked; }); sum(); });
    boxes.forEach(b => b.addEventListener("change", sum));
    sum();
    box.onclick = async ev => {
      if (tabClick(ev)) return;
      if (ev.target.closest("[data-pc-rback]")) { toList(); return; }
      const gal = ev.target.closest("[data-pc-gal]");
      if (gal) {
        const all = [...box.querySelectorAll("[data-pc-gal]")];
        openZoom(all.map(i => d.images[+i.dataset.pcGal]).filter(Boolean), all.indexOf(gal));
        return;
      }
      if (ev.target.closest("[data-pc-get]")) {
        const on = boxes.filter(b => b.checked).map(b => files[+b.dataset.pcFile]?.path).filter(Boolean);
        get.disabled = true;
        try {
          const r = await apiPost("/parser/download", { url: x.magnet, name: x.title, ...(on.length < boxes.length ? { files: on } : {}) });
          markQueued(get, r?.job_id, "В очереди");
          if (r?.job_id) queuedReleases.set(x.magnet, r.job_id);
          if (!r?.job_id) get.textContent = "В очереди";
          toast("Раздача в очереди загрузок: когда будет готова, нажмите «Сохранить»", "success");
          onQueued?.();
        } catch (e) { get.disabled = false; toast(String(e?.message || e), "error"); }
        return;
      }
      if (ev.target.closest("[data-pc-dmagnet]")) {
        try { await invoke("open_magnet", { magnet: x.magnet }); toast("Открыто в торрент-клиенте", "success"); }
        catch (e) { toast(String(e?.message || e), "error"); }
        return;
      }
      if (ev.target.closest("[data-pc-dcopy]")) {
        try { await navigator.clipboard.writeText(x.magnet); toast("Magnet в буфере", "info"); }
        catch { toast("Не вышло скопировать", "error"); }
      }
    };
  }

  const KIND = { video: "Видео", archive: "Архив", audio: "Аудио", other: "Файл" };
  const fmtDur = s => (s ? `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}` : "");
  const ICON = {
    video: `<path d="M4 6.5A2.5 2.5 0 0 1 6.5 4h7A2.5 2.5 0 0 1 16 6.5v11a2.5 2.5 0 0 1-2.5 2.5h-7A2.5 2.5 0 0 1 4 17.5zM16 10l4-2.5v9L16 14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/>`,
    archive: `<path d="M5 4h14v4H5zM6 8v11a1 1 0 0 0 1 1h10a1 1 0 0 0 1-1V8M10 12h4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round"/>`,
    audio: `<path d="M9 18V6l10-2v12M9 18a3 3 0 1 1-6 0 3 3 0 0 1 6 0Zm10-2a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z" fill="none" stroke="currentColor" stroke-width="1.8"/>`,
    other: `<path d="M7 3h7l5 5v12a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1Zm7 0v5h5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/>`,
    link: `<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>`,
    down: `<path d="M12 4v11m0 0-4.5-4.5M12 15l4.5-4.5M5 19h14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>`,
    ok: `<path d="m5 12.5 4.5 4.5L19 7.5" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>`,
    ext: `<path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>`,
  };
  const svg = name => `<svg viewBox="0 0 24 24" aria-hidden="true">${ICON[name] || ICON.other}</svg>`;

  // Ближайший прокручиваемый предок — чтобы «Назад» вернул на то же место списка.
  const scroller = () => {
    for (let e = box.parentElement; e && e !== document.body; e = e.parentElement) {
      const oy = getComputedStyle(e).overflowY;
      if ((oy === "auto" || oy === "scroll") && e.scrollHeight > e.clientHeight) return e;
    }
    return document.scrollingElement;
  };

  // Запоминает место в списке сейчас; вернувшись через fn, прокручивает обратно.
  function keepPlace(fn) {
    if (fn.keepsScroll) return fn;
    const sc = scroller(), y = sc.scrollTop;
    const back = async () => {
      await fn();
      const put = () => { sc.scrollTop = y; };
      put(); requestAnimationFrame(put); setTimeout(put, 250);
    };
    back.keepsScroll = true;
    return back;
  }
  let authorsBack = null;

  async function showPost(url, back) {
    stopView();
    back = keepPlace(back);
    const my = ++seq;
    toTop();
    const backBtn = `<button type="button" class="btn sm" data-pp-back>← Назад</button>`;
    let d = cpeek("/parser/access/post", { url });
    if (!d) {
      box.innerHTML = `<div class="pc-wrap"><div class="pc-bar">${backBtn}</div>${skel("pc-pp-skel", 2)}</div>`;
      box.onclick = ev => { if (ev.target.closest("[data-pp-back]")) back(); };
      keys = ev => { if (ev.key === "Escape" || ev.key === "Backspace") { ev.preventDefault(); back(); } };
      try {
        d = await cget("/parser/access/post", { url });
      } catch (e) {
        if (my === seq) box.innerHTML = `<div class="pc-wrap"><div class="pc-bar">${backBtn}</div><div class="pc-empty">Пост недоступен: ${esc(e.message || e)}</div></div>`;
        return;
      }
      if (my !== seq) return;
    }
    markSeen(url);
    const a = d.author || {};
    const files = d.files || [];
    const links = d.links || [];
    const imgs = (d.images || []).length ? d.images : [...new Set(files.map(f => f.thumb).filter(Boolean))].map(thumb => ({ thumb }));
    const sizes = files.map(f => f.size || 0);
    const rawBig = i => imgs[i]?.full || imgs[i]?.thumb || "";
    const big = i => esc(pcImg(rawBig(i)));
    const tagged = can("tags");
    keys = ev => {
      if (ev.key === "Escape" || ev.key === "Backspace") { ev.preventDefault(); back(); return; }
      const to = ev.key === "ArrowLeft" ? d.prev : ev.key === "ArrowRight" ? d.next : "";
      if (to) { ev.preventDefault(); showPost(to, back); }
    };
    const counts = Object.entries(files.reduce((m, f) => ({ ...m, [f.kind]: (m[f.kind] || 0) + 1 }), {}))
      .map(([k, n]) => `${n} ${{ video: "видео", archive: n === 1 ? "архив" : "архива", audio: "аудио", other: n === 1 ? "файл" : "файла" }[k] || "файл"}`);
    const downloadable = files.length + links.filter(l => l.downloadable).length;
    const longText = (d.text || "").length > 420;

    box.innerHTML = `<div class="pc-wrap">
      <div class="pc-bar">${backBtn}
        <span class="pp-nav">${d.prev ? `<button type="button" class="btn sm" data-pp-go="${esc(d.prev)}" title="Новее · клавиша ←">‹ Новее</button>` : ""}${d.next ? `<button type="button" class="btn sm" data-pp-go="${esc(d.next)}" title="Старше · клавиша →">Старше ›</button>` : ""}</span>
      </div>
      <article class="pp${imgs.length ? "" : " no-media"}">
        ${imgs.length ? `<div class="pp-media">
          <button type="button" class="pp-main" data-pp-zoom="0" style="--pp-bg:${esc(cssUrl(pcImg(imgs[0].thumb)))}"><img src="${big(0)}" alt="" referrerpolicy="no-referrer"><span class="pp-zoomhint">Нажмите, чтобы увеличить</span></button>
          ${imgs.length > 1 ? `<div class="pp-strip">${imgs.map((im, i) => `<button type="button" class="pp-th${i ? "" : " on"}" data-pp-pick="${i}"><img src="${esc(pcImg(im.thumb))}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer"></button>`).join("")}</div>` : ""}
        </div>` : ""}
        <div class="pp-info">
          <button type="button" class="pp-author" data-pp-author="${esc(a.service)}/${esc(a.id)}" title="Все посты автора">
            ${a.icon ? `<img src="${esc(pcImg(a.icon))}" alt="" referrerpolicy="no-referrer">` : ""}
            <span><b>${esc(a.name)}</b><small>${esc(a.service_name)} · все посты →</small></span>
          </button>
          <h3 class="pp-title">${esc(d.title)}</h3>
          <div class="pp-chips">
            ${d.published ? `<span class="pp-chip">${esc(fmtDate(d.published))}</span>` : ""}
            ${counts.map(c => `<span class="pp-chip">${esc(c)}</span>`).join("")}
            ${imgs.length && (d.images || []).length ? `<span class="pp-chip">${imgs.length} ${imgs.length === 1 ? "картинка" : "картинок"}</span>` : ""}
            <span class="pp-chip" data-pp-total hidden></span>
            ${(Array.isArray(d.tags) ? d.tags : []).slice(0, 6).map(t => tagged
              ? `<button type="button" class="pp-chip tag" data-pp-tag="${esc(t)}" title="Все посты с этим тегом">#${esc(t)}</button>`
              : `<span class="pp-chip tag">#${esc(t)}</span>`).join("")}
          </div>
          ${downloadable > 1 ? `<button type="button" class="btn primary pp-all" data-pp-all>${svg("down")}Скачать всё · ${downloadable}</button>` : ""}
          ${files.length ? `<div class="pp-list">${files.map((f, i) => `
            <div class="pp-row" data-kind="${esc(f.kind)}">
              <span class="pp-ico">${svg(f.kind)}</span>
              <span class="pp-rmain"><b title="${esc(f.name)}">${esc(f.name)}</b>
                <small><span data-pp-size="${i}">${f.size ? fmtBytes(f.size) : `<i class="pp-wait">размер…</i>`}</span>${f.duration ? ` · ${fmtDur(f.duration)}` : ""}${f.resolution ? ` · ${esc(f.resolution)}` : ""} · ${esc(KIND[f.kind] || "Файл")} ${esc((f.ext || "").toUpperCase())}</small></span>
              <button type="button" class="pp-get" data-pp-dl="${i}" title="Сервер скачает файл, потом заберёте его в «Очереди и загрузках»">${svg("down")}<span>Скачать</span></button>
            </div>`).join("")}</div>` : ""}
          ${links.length ? `<div class="pp-list">${links.map((l, i) => `
            <div class="pp-row" data-kind="link">
              <span class="pp-ico">${svg("link")}</span>
              <span class="pp-rmain"><b title="${esc(l.url)}">${esc(l.label)}</b><small>${l.downloadable ? "облако, сервер скачает сам" : "внешний сайт"}</small></span>
              ${l.downloadable
                ? `<button type="button" class="pp-get" data-pp-link="${i}">${svg("down")}<span>Скачать</span></button>`
                : `<button type="button" class="pp-get ghost" data-pp-open="${esc(l.url)}">${svg("ext")}<span>Открыть</span></button>`}
            </div>`).join("")}</div>` : ""}
          ${(d.images || []).length ? `<div class="pp-imgdl"><button type="button" class="btn sm" data-pp-img>${svg("down")}Скачать эту картинку</button>${d.images.length > 1 ? `<button type="button" class="btn sm" data-pp-imgs>${svg("down")}Все картинки · ${d.images.length}</button>` : ""}</div>` : ""}
          ${!downloadable && !(d.images || []).length ? `<div class="pp-none">В посте нет файлов для загрузки.</div>` : ""}
          <div class="pp-more"><button type="button" class="btn sm" data-pp-analyze>Открыть в загрузчике</button><button type="button" class="btn sm" data-pp-copy>Скопировать ссылку</button></div>
        </div>
      </article>
      ${d.text ? `<section class="pp-desc${longText ? " clamp" : ""}"><h4>Описание</h4><div class="pp-text">${esc(d.text)}</div>${longText ? `<button type="button" class="pp-expand" data-pp-expand>Показать полностью</button>` : ""}</section>` : ""}
    </div>`;

    box.querySelectorAll(".pp img").forEach(im => im.addEventListener("error", () => {
      if (im.closest(".pp-th")) { im.closest(".pp-th").remove(); return; }
      const mainBtn = im.closest(".pp-main");
      if (mainBtn) {
        const cur = +(mainBtn.dataset.ppZoom || 0);
        const fb = pcImg(imgs[cur]?.thumb || imgs[0]?.thumb);
        if (fb && im.src !== fb) im.src = fb;
      } else if (im.closest(".pp-author")) im.remove();
    }));
    const showTotal = () => {
      const sum = sizes.reduce((n, x) => n + x, 0);
      const el = box.querySelector("[data-pp-total]");
      if (el && sum && sizes.every(Boolean)) { el.textContent = `всего ${fmtBytes(sum)}`; el.hidden = false; }
    };
    showTotal();
    (async () => {
      for (const [i, f] of files.entries()) {
        if (f.size || my !== seq) continue;
        let size = 0;
        try { size = (await cget("/parser/access/file-size", { url: f.url }))?.size || 0; } catch (_) { }
        const el = box.querySelector(`[data-pp-size="${i}"]`);
        if (!el || my !== seq) return;
        el.textContent = size ? fmtBytes(size) : "размер неизвестен";
        sizes[i] = size;
        showTotal();
      }
    })();
    const queue = async (btn, body, quiet = false) => {
      if (btn.classList.contains("done")) return true;
      btn.disabled = true;
      try {
        const r = await apiPost("/parser/download", body);
        btn.classList.add("done");
        markQueued(btn, r?.job_id, `${svg("ok")}<span>В очереди</span>`);
        if (!r?.job_id) btn.innerHTML = `${svg("ok")}<span>В очереди</span>`;
        if (!quiet) { toast("В очереди загрузок: когда будет готово, нажмите «Сохранить»", "success"); onQueued?.(); }
        return true;
      } catch (e) { btn.disabled = false; toast(String(e?.message || e), "error"); return false; }
    };
    const fileBody = f => ({ url: f.url, name: f.name.replace(/\.[^.]+$/, ""), headers: f.headers || {} });
    box.onclick = async ev => {
      const el = ev.target.closest("button");
      if (!el) return;
      if (el.matches("[data-pp-back]")) { back(); return; }
      if (el.dataset.ppGo) { showPost(el.dataset.ppGo, back); return; }
      if (el.dataset.ppAuthor) { const [s, id] = splitPair(el.dataset.ppAuthor); if (s && id) { authorsBack = null; showPosts(s, id, 1); } return; }
      if (el.dataset.ppPick) {
        const i = +el.dataset.ppPick;
        const main = box.querySelector(".pp-main");
        main.querySelector("img").src = pcImg(imgs[i].full || imgs[i].thumb);
        main.style.setProperty("--pp-bg", cssUrl(pcImg(imgs[i].thumb)));
        main.dataset.ppZoom = String(i);
        box.querySelectorAll(".pp-th").forEach(t => t.classList.toggle("on", +t.dataset.ppPick === i));
        return;
      }
      if (el.dataset.ppZoom) {
        openZoom(imgs.map((_, i) => rawBig(i)), +el.dataset.ppZoom);
        return;
      }
      if (el.dataset.ppTag) {
        Object.assign(fs, { mode: "tag", tag: el.dataset.ppTag, page: 1 });
        saveTab("posts");
        toTop();
        showFeed();
        return;
      }
      if (el.matches("[data-pp-expand]")) { el.closest(".pp-desc").classList.remove("clamp"); el.remove(); return; }
      if (el.dataset.ppDl) { queue(el, fileBody(files[+el.dataset.ppDl])); return; }
      const imgBody = i => {
        const url = imgs[i].orig || imgs[i].full || imgs[i].thumb;
        return { url, name: `${d.title || "image"}${imgs.length > 1 ? ` ${i + 1}` : ""}`, headers: imgs[i].orig ? imgs[i].headers || {} : {} };
      };
      if (el.matches("[data-pp-img]")) {
        const i = +(box.querySelector(".pp-main")?.dataset.ppZoom || 0);
        el.classList.remove("done");
        el.disabled = true;
        try { await apiPost("/parser/download", imgBody(i)); toast(`Картинка ${i + 1} в очереди загрузок`, "success"); onQueued?.(); }
        catch (e) { toast(String(e?.message || e), "error"); }
        el.disabled = false;
        return;
      }
      if (el.matches("[data-pp-imgs]")) {
        const idle = el.innerHTML;
        el.disabled = true;
        let ok = 0;
        for (const i of imgs.keys()) {
          if (my !== seq || !box.isConnected) return;
          try { await apiPost("/parser/download", imgBody(i)); ok++; } catch (_) { }
        }
        if (my !== seq || !box.isConnected) return;
        if (!ok) {
          el.disabled = false;
          el.innerHTML = idle;
          toast("Не удалось поставить картинки в очередь", "error");
          return;
        }
        el.innerHTML = `${svg("ok")}В очереди · ${ok}${ok < imgs.length ? ` из ${imgs.length}` : ""}`;
        toast(`Картинок в очереди: ${ok}${ok < imgs.length ? ` из ${imgs.length}` : ""}. Заберите их в «Очереди и загрузках»`, ok < imgs.length ? "info" : "success");
        onQueued?.();
        return;
      }
      if (el.dataset.ppLink) { const l = links[+el.dataset.ppLink]; if (l) queue(el, { url: l.url, name: d.title }); return; }
      if (el.matches("[data-pp-all]")) {
        const idle = el.innerHTML;
        el.disabled = true;
        const btns = [...box.querySelectorAll("[data-pp-dl], [data-pp-link]")];
        let ok = 0;
        for (const b of btns) {
          if (my !== seq || !box.isConnected) return;
          const body = b.dataset.ppDl ? fileBody(files[+b.dataset.ppDl]) : { url: links[+b.dataset.ppLink].url, name: d.title };
          if (await queue(b, body, true)) ok++;
        }
        if (my !== seq || !box.isConnected) return;
        if (!ok) {
          el.disabled = false;
          el.innerHTML = idle;
          toast("Не удалось поставить файлы в очередь", "error");
          return;
        }
        el.innerHTML = `${svg("ok")}В очереди · ${ok}${ok < btns.length ? ` из ${btns.length}` : ""}`;
        toast(`В очереди загрузок: ${ok}${ok < btns.length ? ` из ${btns.length}` : ""}. Когда будут готовы, нажмите «Сохранить все готовые»`, ok < btns.length ? "info" : "success");
        onQueued?.();
        return;
      }
      if (el.dataset.ppOpen) { openExternal(el.dataset.ppOpen).catch(e => toast(String(e), "error")); return; }
      if (el.matches("[data-pp-analyze]")) { cleanup(); onPick(d.url); return; }
      if (el.matches("[data-pp-copy]")) {
        try { await navigator.clipboard.writeText(d.url); toast("Ссылка в буфере", "info"); } catch { toast("Не вышло скопировать", "error"); }
      }
    };
  }

  async function randomPick(kind) {
    try {
      const r = await apiGet(`/parser/access/random/${kind}`, { site });
      if (kind === "post") showPost(r.url, showFeed); else { authorsBack = null; showPosts(r.service, r.id, 1); }
    } catch (e) { toast(String(e?.message || e), "error"); }
  }

  const MODES = [["search", "Новые и поиск"], ["popular", "Популярные"], ["tags", "Теги"]];
  const can = f => { const list = tabLabels.features?.[site]; return !list || list.includes(f); };

  const upgradeProxied = root => {
    if (!proxyHosts.size) return;
    root.querySelectorAll("img").forEach(im => {
      if (im.complete && im.naturalWidth > 0) return;
      const src = im.currentSrc || im.src;
      if (!src || !/^https:\/\//i.test(src) || src.includes("/img_proxy")) return;
      if (!needsProxy(hostOf(src))) return;
      const alt = imgProxy(src);
      if (alt && alt !== src) im.src = alt;
    });
  };
  const shelfSig = () => {
    try { return `${site}|${localStorage.getItem(FAV_KEY) || ""}|${localStorage.getItem(RECENT_KEY) || ""}`; } catch (_) { return site; }
  };

  async function showFeed() {
    stopView();
    const my = ++seq;
    keys = null;
    if ((fs.mode === "popular" && !can("popular")) || ((fs.mode === "tags" || fs.mode === "tag") && !can("tags"))) fs.mode = "search";
    const applyMediaFilter = root => {
      const btn = root.querySelector("[data-pc-media-only]");
      if (btn) btn.classList.toggle("on", !!fs.mediaOnly);
      let shown = 0;
      root.querySelectorAll(".pc-post").forEach(el => {
        const hide = !!fs.mediaOnly && !el.classList.contains("has-media");
        el.hidden = hide;
        if (!hide) shown++;
      });
      const none = root.querySelector("[data-pc-medianone]");
      if (none) none.hidden = !fs.mediaOnly || shown > 0;
    };
    const bindFeedClick = () => {
      box.onclick = ev => {
        if (tabClick(ev)) return;
        if (ev.target.closest("[data-pc-random]")) { randomPick("post"); return; }
        if (ev.target.closest("[data-pc-media-only]")) { fs.mediaOnly = !fs.mediaOnly; applyMediaFilter(box); return; }
        const md = ev.target.closest("[data-pc-mode]");
        if (md) { fs.mode = md.dataset.pcMode; fs.page = 1; showFeed(); return; }
        const tg = ev.target.closest("[data-pc-tag]");
        if (tg) { fs.mode = "tag"; fs.tag = tg.dataset.pcTag; fs.page = 1; showFeed(); return; }
        const pg = ev.target.closest("[data-pc-fpage]");
        if (pg && !pg.disabled) { fs.page = +pg.dataset.pcFpage; toTop(); showFeed(); return; }
        const au = ev.target.closest("[data-pc-author]");
        if (au) { const [service, id] = splitPair(au.dataset.pcAuthor); if (service && id) { authorsBack = null; showPosts(service, id, 1); } return; }
        const post = ev.target.closest("[data-pc-post]");
        if (post) { showPost(post.dataset.pcPost, showFeed); }
      };
    };
    const vkey = `feed:${site}:${fs.mode}:${fs.q}:${fs.tag}:${fs.period}:${fs.page}`;
    const shellId = `feed:${site}:${fs.mode}:${fs.mode === "tag" ? fs.tag : ""}`;
    const sameShell = !flipNext && box.firstElementChild?.dataset.pcShell === shellId && !!box.firstElementChild.querySelector("[data-pc-body]");
    const cached = !sameShell && !flipNext ? getView(vkey) : null;
    if (cached) {
      box.replaceChildren(cached.el);
      const per = cached.el.querySelector("[data-pc-period]");
      if (per) per.value = fs.period;
      const fsearch = cached.el.querySelector(".pc-search:not([data-pc-tagq])");
      if (fsearch && document.activeElement !== fsearch) fsearch.value = fs.q;
      syncSeen(cached.el);
      applyMediaFilter(cached.el);
      upgradeProxied(cached.el);
      bindFeedClick();
      return;
    }
    let wrap = sameShell ? box.firstElementChild : null;
    if (!wrap) {
      const sub = fs.mode === "tags"
        ? `<input type="search" class="pc-search" data-pc-tagq placeholder="Найти тег…" spellcheck="false">`
        : fs.mode === "popular"
          ? `<select class="pc-select" data-pc-period></select><span class="pc-count" data-pc-range></span>`
          : fs.mode === "tag"
            ? `<span class="pc-count">Тег: <b>${esc(fs.tag)}</b></span>`
            : `<input type="search" class="pc-search" placeholder="Текст в названии или описании" value="${esc(fs.q)}" spellcheck="false">`;
      box.innerHTML = `<div class="pc-wrap" data-pc-shell="${esc(shellId)}">${tabs("posts")}
        <div class="pc-bar">
          <span class="pc-seg">${MODES.filter(([m]) => m === "search" || can(m)).map(([m, n]) => `<button type="button" class="pc-seg-b${(fs.mode === m || (m === "tags" && fs.mode === "tag")) ? " on" : ""}" data-pc-mode="${m}">${n}</button>`).join("")}</span>
          ${sub}
          ${fs.mode !== "tags" ? `<button type="button" class="btn sm${fs.mediaOnly ? " on" : ""}" data-pc-media-only title="Показать на этой странице только посты с файлами для загрузки">С файлами</button>` : ""}
          ${can("random") ? `<button type="button" class="btn sm" data-pc-random="post">${DICE}Случайный</button>` : ""}
        </div>
        <div class="pc-body" data-pc-body></div>
      </div>`;
      wrap = box.firstElementChild;
      wireSearch(wrap.querySelector(".pc-search:not([data-pc-tagq])"), () => wrap, val => { fs.q = val; fs.page = 1; showFeed(); }, 400);
      const tagq = wrap.querySelector("[data-pc-tagq]");
      tagq?.addEventListener("input", () => {
        const q = tagq.value.trim().toLowerCase();
        let shown = 0;
        wrap.querySelectorAll("[data-pc-tag]").forEach(b => { const on = !q || b.dataset.pcTag.toLowerCase().includes(q); b.hidden = !on; shown += on; });
        const none = wrap.querySelector("[data-pc-tagnone]");
        if (none) none.hidden = shown > 0;
      });
      wrap.querySelector("[data-pc-period]")?.addEventListener("change", e => { fs.period = e.target.value; fs.page = 1; showFeed(); });
    }
    const bodyEl = wrap.querySelector("[data-pc-body]");
    const reqPath = fs.mode === "tags" ? "/parser/access/tags" : "/parser/access/posts";
    const reqQ = fs.mode === "tags" ? { site } : { mode: fs.mode, q: fs.q, tag: fs.tag, period: fs.period, page: fs.page, site };
    let d = cpeek(reqPath, reqQ);
    if (!d) {
      bodyEl.innerHTML = skel(fs.mode === "tags" ? "pc-tags" : "pc-posts", 12);
      bindFeedClick();
      try {
        d = await cget(reqPath, reqQ);
      } catch (e) {
        if (my === seq) bodyEl.innerHTML = `<div class="pc-empty">Посты недоступны: ${esc(e.message || e)}</div>`;
        return;
      }
      if (my !== seq) return;
    }
    if (fs.mode !== "tags") prefetch("/parser/access/posts", { mode: fs.mode, q: fs.q, tag: fs.tag, period: fs.period, page: fs.page + 1, site });
    flipNext = false;
    if (fs.mode === "tags") {
      const tagq = wrap.querySelector("[data-pc-tagq]");
      if (tagq && (d.items || []).length) tagq.placeholder = `Найти тег среди ${fmtNum(d.items.length)}`;
      bodyEl.innerHTML = `<div class="pc-tags">${(d.items || []).map(t => `<button type="button" class="pc-tagb" data-pc-tag="${esc(t.tag)}">${esc(t.tag)} <small>${fmtNum(t.count)}</small></button>`).join("") || `<div class="pc-empty">Тегов нет.</div>`}</div><div class="pc-empty" data-pc-tagnone hidden>Такого тега нет.</div>`;
      if (tagq && !sameShell) tagq.focus();
    } else {
      if (fs.mode === "popular") {
        const per = wrap.querySelector("[data-pc-period]");
        if (per && !per.options.length && (d.periods || []).length) {
          per.innerHTML = d.periods.map(x => `<option value="${esc(x.id)}">${esc(x.name)}</option>`).join("");
        }
        if (per) per.value = fs.period;
        const rng = wrap.querySelector("[data-pc-range]");
        if (rng) rng.textContent = d.range || "";
      }
      const pgHtml = pager(d.page, d.pages, "data-pc-fpage");
      bodyEl.innerHTML = `<div class="pc-subbar"><span class="pc-count">${d.approx ? `Страница ${d.page}` : `Постов: ${fmtNum(d.total)}${d.pages > 1 ? ` · стр. ${d.page} из ${fmtNum(d.pages)}` : ""}`}</span>${pgHtml}</div>
        <div class="pc-posts">${(d.items || []).map(p => `
          <button type="button" class="pc-post${p.media ? " has-media" : ""}${seenPosts.has(p.url) ? " seen" : ""}" data-pc-post="${esc(p.url)}" title="${esc(p.title)}">
            <span class="pc-thumb${p.thumb ? "" : " is-empty"}">${p.thumb ? `<img src="${esc(pcImg(p.thumb))}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer">` : ""}
              ${p.media ? `<span class="pc-flag">${p.media} для загрузки</span>` : ""}${seenPosts.has(p.url) ? `<span class="pc-seen">просмотрено</span>` : ""}</span>
            <span class="pc-pbody">
              <b class="pc-ptitle">${esc(p.title)}</b>
              <small class="pc-pmeta"><span class="pc-badge" data-svc="${esc(p.service)}">${esc(p.service_name)}</span><span>${esc(fmtDate(p.published))}${p.favs ? ` · ♥ ${fmtNum(p.favs)}` : ""}</span></small>
              <small class="pc-alink" data-pc-author="${esc(p.service)}/${esc(p.user)}">Все посты автора →</small>
            </span>
          </button>`).join("") || `<div class="pc-empty">Ничего не нашлось.</div>`}</div>
        <div class="pc-empty" data-pc-medianone hidden>На этой странице нет постов с файлами для загрузки.</div>
        ${pgHtml}`;
    }
    putView(vkey, wrap, d);
    applyMediaFilter(wrap);
    bindFeedClick();
  }

  const shelfRow = (label, list, cls = "") => list.length ? `<div class="pc-shelf${cls}"><span class="pc-shelf-h">${label}</span><div class="pc-shelf-list">${list.map(a => `
    <button type="button" class="pc-chipa" data-pc-author="${esc(a.service)}/${esc(a.id)}" title="${esc(a.name)} · ${esc(a.service_name)}">
      ${a.icon ? `<img src="${esc(pcImg(a.icon))}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer">` : `<i></i>`}<span><b>${esc(a.name)}</b><small>${esc(a.service_name)}</small></span>
    </button>`).join("")}</div></div>` : "";
  function shelfHtml() {
    const favs = readList(FAV_KEY).filter(f => f.site === site);
    const favKeys = new Set(favs.map(f => f.key));
    const recent = readList(RECENT_KEY).filter(r => r.site === site && !favKeys.has(r.key)).slice(0, 10);
    return shelfRow(`★ Избранное · ${favs.length}`, favs, " fav") + shelfRow("Недавние", recent);
  }

  async function showAuthors() {
    stopView();
    const my = ++seq;
    keys = null;
    const bindAuthorsClick = () => {
      box.onclick = ev => {
        if (tabClick(ev)) return;
        const pg = ev.target.closest("[data-pc-page]");
        if (pg) { st.page = +pg.dataset.pcPage; toTop(); showAuthors(); return; }
        if (ev.target.closest("[data-pc-order]")) { st.order = effectiveOrder() === "asc" ? "desc" : "asc"; st.page = 1; showAuthors(); return; }
        if (ev.target.closest("[data-pc-imported]")) { st.imported = !st.imported; st.page = 1; showAuthors(); return; }
        if (ev.target.closest("[data-pc-random]")) { randomPick("author"); return; }
        const card = ev.target.closest("[data-pc-author]");
        if (card) { const [service, id] = splitPair(card.dataset.pcAuthor); if (service && id) { authorsBack = keepPlace(showAuthors); showPosts(service, id, 1); } }
      };
    };
    const vkey = `authors:${site}:${st.q}:${st.service}:${st.sort}:${st.order}:${st.imported ? 1 : 0}:${st.page}`;
    const shellId = `authors:${site}`;
    const sameShell = !flipNext && box.firstElementChild?.dataset.pcShell === shellId && !!box.firstElementChild.querySelector("[data-pc-body]");
    const cached = !sameShell && !flipNext ? getView(vkey) : null;
    if (cached) {
      box.replaceChildren(cached.el);
      const svc = cached.el.querySelector("[data-pc-service]");
      if (svc) svc.value = st.service;
      const srt = cached.el.querySelector("[data-pc-sort]");
      if (srt) srt.value = st.sort;
      const asearch = cached.el.querySelector(".pc-search");
      if (asearch && document.activeElement !== asearch) asearch.value = st.q;
      const shelvesEl = cached.el.querySelector("[data-pc-shelves]");
      const sig = shelfSig();
      if (shelvesEl && cached.el.dataset.shelfSig !== sig) {
        shelvesEl.innerHTML = shelfHtml();
        cached.el.dataset.shelfSig = sig;
        shelvesEl.querySelectorAll(".pc-chipa img").forEach(img => img.addEventListener("error", () => img.replaceWith(document.createElement("i")), { once: true }));
      }
      cached.el.querySelectorAll(".pc-card[data-pc-author]").forEach(card => {
        const [s, id] = splitPair(card.dataset.pcAuthor);
        const on = isFav(s, id);
        const mark = card.querySelector(".pc-favmark");
        if (on && !mark) {
          const sp = document.createElement("span");
          sp.className = "pc-favmark";
          sp.title = "В избранном";
          sp.textContent = "★";
          card.append(sp);
        } else if (!on && mark) {
          mark.remove();
        }
      });
      upgradeProxied(cached.el);
      bindAuthorsClick();
      return;
    }
    const ord = effectiveOrder();
    let wrap = sameShell ? box.firstElementChild : null;
    if (!wrap) {
      const initServices = [["", "Все сервисы"], ...st.services.map(s => [s.id, s.count ? `${s.name} (${fmtNum(s.count)})` : s.name])];
      box.innerHTML = `<div class="pc-wrap" data-pc-shell="${esc(shellId)}">${tabs("authors")}
        <div class="pc-bar">
          <input type="search" class="pc-search" placeholder="Имя автора или id" value="${esc(st.q)}" spellcheck="false">
          <select class="pc-select" data-pc-service>${initServices.map(([v, n]) => `<option value="${esc(v)}"${v === st.service ? " selected" : ""}>${esc(n)}</option>`).join("")}</select>
          <select class="pc-select" data-pc-sort>${SORTS.map(([v, n]) => `<option value="${v}"${v === st.sort ? " selected" : ""}>${n}</option>`).join("")}</select>
          <button type="button" class="btn sm pc-ordb${ord === "asc" ? " asc" : ""}" data-pc-order title="${ord === "asc" ? "По возрастанию. Нажмите, чтобы перевернуть" : "По убыванию. Нажмите, чтобы перевернуть"}"><svg class="pc-ord" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M6 13l6 6 6-6" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
          <button type="button" class="btn sm${st.imported ? " on" : ""}" data-pc-imported title="Показать только авторов с импортированными постами">С постами</button>
          ${can("random") ? `<button type="button" class="btn sm" data-pc-random="author">${DICE}Случайный</button>` : ""}
        </div>
        <div class="pc-body" data-pc-body></div>
      </div>`;
      wrap = box.firstElementChild;
      wireSearch(wrap.querySelector(".pc-search"), () => wrap, val => { st.q = val; st.page = 1; showAuthors(); }, 350);
      wrap.querySelector("[data-pc-service]").addEventListener("change", e => { st.service = e.target.value; st.page = 1; showAuthors(); });
      wrap.querySelector("[data-pc-sort]").addEventListener("change", e => { st.sort = e.target.value; st.order = ""; st.page = 1; showAuthors(); });
    } else {
      const ordBtn = wrap.querySelector("[data-pc-order]");
      if (ordBtn) {
        ordBtn.classList.toggle("asc", ord === "asc");
        ordBtn.title = ord === "asc" ? "По возрастанию. Нажмите, чтобы перевернуть" : "По убыванию. Нажмите, чтобы перевернуть";
      }
      wrap.querySelector("[data-pc-imported]")?.classList.toggle("on", !!st.imported);
    }
    const bodyEl = wrap.querySelector("[data-pc-body]");
    const reqQ = { q: st.q, service: st.service, sort: st.sort, order: st.order, imported: st.imported ? "1" : "", page: st.page, site };
    let d = cpeek("/parser/access/catalog", reqQ);
    if (!d) {
      bodyEl.innerHTML = skel("pc-grid", 12);
      bindAuthorsClick();
      try {
        d = await cget("/parser/access/catalog", reqQ);
      } catch (e) {
        if (my === seq) bodyEl.innerHTML = `<div class="pc-empty">Каталог недоступен: ${esc(e.message || e)}</div>`;
        return;
      }
      if (my !== seq) return;
    }
    if (st.page < (d.pages || 1)) prefetch("/parser/access/catalog", { ...reqQ, page: st.page + 1 });
    flipNext = false;
    st.services = d.services || st.services;
    const svcEl = wrap.querySelector("[data-pc-service]");
    if (svcEl && svcEl.options.length <= 1 && st.services.length) {
      const services = [["", "Все сервисы"], ...st.services.map(s => [s.id, s.count ? `${s.name} (${fmtNum(s.count)})` : s.name])];
      svcEl.innerHTML = services.map(([v, n]) => `<option value="${esc(v)}">${esc(n)}</option>`).join("");
    }
    if (svcEl) svcEl.value = st.service;
    const hasShelf = !st.q && !st.service && !st.imported && st.page === 1;
    const authorCardDate = a => {
      const tip = [
        a.updated ? `Обновлено: ${fmtDateTime(a.updated)}` : "",
        a.indexed ? `В базе с: ${fmtDateTime(a.indexed)}` : "",
      ].filter(Boolean).join("\n");
      const showIdx = st.sort === "indexed" && a.indexed;
      const txt = showIdx ? (fmtAgo(a.indexed) ? `· в базе ${fmtAgo(a.indexed)}` : "") : (fmtAgo(a.updated) ? `· обновлено ${fmtAgo(a.updated)}` : "");
      const noImp = a.ever_imported === false ? `<span class="pc-upd">· без импорта</span>` : "";
      return `${txt ? `<span class="pc-upd" title="${esc(tip)}">${txt}</span>` : ""}${noImp}`;
    };
    bodyEl.innerHTML = `
      ${hasShelf ? `<div style="display:contents" data-pc-shelves>${shelfHtml()}</div>` : ""}
      <div class="pc-subbar"><span class="pc-count">Авторов: ${fmtNum(d.total)}${d.pages > 1 ? ` · стр. ${d.page} из ${fmtNum(d.pages)}` : ""}</span>${pager(d.page, d.pages, "data-pc-page")}</div>
      <div class="pc-grid">${(d.items || []).map(a => `
        <button type="button" class="pc-card" data-pc-author="${esc(a.service)}/${esc(a.id)}">
          ${a.banner ? `<img class="pc-banner" src="${esc(pcImg(a.banner))}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer">` : ""}
          ${isFav(a.service, a.id) ? `<span class="pc-favmark" title="В избранном">★</span>` : ""}
          ${a.icon ? `<img class="pc-ava" src="${esc(pcImg(a.icon))}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer">` : `<span class="pc-ava" aria-hidden="true"></span>`}
          <span class="pc-meta"><span class="pc-badge" data-svc="${esc(a.service)}">${esc(a.service_name)}</span>
            <b class="pc-name">${esc(a.name)}</b><small>♥ ${fmtNum(a.favorited)}${authorCardDate(a)}</small></span>
        </button>`).join("") || `<div class="pc-empty">Никого не нашлось.</div>`}</div>
      ${pager(d.page, d.pages, "data-pc-page")}`;
    if (hasShelf) wrap.dataset.shelfSig = shelfSig();
    putView(vkey, wrap, d);
    bodyEl.querySelectorAll(".pc-chipa img").forEach(img => img.addEventListener("error", () => img.replaceWith(document.createElement("i")), { once: true }));
    bindAuthorsClick();
  }

  async function showPosts(service, id, page) {
    stopView();
    const my = ++seq;
    const favBtn = on => `<button type="button" class="btn sm pc-favbtn${on ? " on" : ""}" data-pc-fav aria-pressed="${on}" title="${on ? "Убрать из избранного" : "Добавить в избранное, автор появится над списком авторов"}">${on ? "★ В избранном" : "☆ В избранное"}</button>`;
    const bindPosts = (d, who) => {
      keys = ev => {
        if (ev.key === "Escape" || ev.key === "Backspace") { ev.preventDefault(); (authorsBack || showAuthors)(); return; }
        const to = ev.key === "ArrowLeft" ? page - 1 : ev.key === "ArrowRight" ? page + 1 : 0;
        if (to >= 1 && to <= (d.pages || 1)) { ev.preventDefault(); toTop(); showPosts(service, id, to); }
      };
      box.onclick = ev => {
        if (ev.target.closest("[data-pc-back]")) { (authorsBack || showAuthors)(); return; }
        const fav = ev.target.closest("[data-pc-fav]");
        if (fav) {
          const on = toggleFav(who);
          fav.outerHTML = favBtn(on);
          toast(on ? "Автор в избранном, он будет над списком авторов" : "Убрано из избранного", "info");
          return;
        }
        const pg = ev.target.closest("[data-pc-ppage]");
        if (pg) { toTop(); showPosts(service, id, +pg.dataset.pcPpage); return; }
        const post = ev.target.closest("[data-pc-post]");
        if (post) { showPost(post.dataset.pcPost, () => showPosts(service, id, page)); }
      };
    };
    const vkey = `posts:${site}:${service}:${id}:${page}`;
    const cached = getView(vkey);
    if (cached) {
      const d = cached.data;
      const who = { service, id, name: d.name, icon: d.icon, service_name: d.service_name };
      rememberAuthor(who);
      box.replaceChildren(cached.el);
      syncSeen(cached.el);
      const favEl = cached.el.querySelector("[data-pc-fav]");
      if (favEl) favEl.outerHTML = favBtn(isFav(service, id));
      upgradeProxied(cached.el);
      bindPosts(d, who);
      return;
    }
    keys = ev => { if (ev.key === "Escape" || ev.key === "Backspace") { ev.preventDefault(); (authorsBack || showAuthors)(); } };
    const reqPath = `/parser/access/creator/${encodeURIComponent(service)}/${encodeURIComponent(id)}`;
    let d = cpeek(reqPath, { page, site });
    if (!d) {
      box.innerHTML = `<div class="pc-wrap">${skel("pc-posts", 12)}</div>`;
      try {
        d = await cget(reqPath, { page, site });
      } catch (e) {
        if (my === seq) {
          box.innerHTML = `<div class="pc-wrap"><button type="button" class="btn sm" data-pc-back>← К авторам</button><div class="pc-empty">Посты недоступны: ${esc(e.message || e)}</div></div>`;
          box.onclick = ev => { if (ev.target.closest("[data-pc-back]")) (authorsBack || showAuthors)(); };
        }
        return;
      }
      if (my !== seq) return;
    }
    prefetch(reqPath, { page: page + 1, site });
    const who = { service, id, name: d.name, icon: d.icon, service_name: d.service_name };
    rememberAuthor(who);
    box.innerHTML = `<div class="pc-wrap">
      <div class="pc-head">
        ${d.banner ? `<img class="pc-banner" src="${esc(pcImg(d.banner))}" alt="" decoding="async" referrerpolicy="no-referrer">` : ""}
        <button type="button" class="btn sm" data-pc-back>← К авторам</button>
        ${d.icon ? `<img class="pc-ava lg" src="${esc(pcImg(d.icon))}" alt="" decoding="async" referrerpolicy="no-referrer">` : `<span class="pc-ava lg" aria-hidden="true"></span>`}
        <span class="pc-meta"><span class="pc-badge" data-svc="${esc(d.service)}">${esc(d.service_name)}</span><b class="pc-name">${esc(d.name)}</b>
          <small>${[
            d.total ? `Постов: ${fmtNum(d.total)}` : "",
            fmtAgo(d.updated) ? `обновлено ${fmtAgo(d.updated)}` : "",
            d.indexed ? `в базе с ${fmtDate(parseTsMs(d.indexed))}` : "",
          ].filter(Boolean).join(" · ")}</small></span>
        ${favBtn(isFav(service, id))}
      </div>
      ${pager(d.page, d.pages, "data-pc-ppage")}
      <div class="pc-posts">${(d.items || []).map(p => {
        const postTip = [p.title, p.published ? `Опубликовано: ${fmtDateTime(p.published)}` : "", p.added && p.added !== p.published ? `В базе: ${fmtDateTime(p.added)}` : ""].filter(Boolean).join("\n");
        return `
        <button type="button" class="pc-post${p.media ? " has-media" : ""}${seenPosts.has(p.url) ? " seen" : ""}" data-pc-post="${esc(p.url)}" title="${esc(postTip)}">
          <span class="pc-thumb${p.thumb ? "" : " is-empty"}">${p.thumb ? `<img src="${esc(pcImg(p.thumb))}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer">` : ""}
            ${p.media ? `<span class="pc-flag">${p.media} для загрузки</span>` : ""}${seenPosts.has(p.url) ? `<span class="pc-seen">просмотрено</span>` : ""}</span>
          <span class="pc-pbody">
            <b class="pc-ptitle">${esc(p.title)}</b>
            <small class="pc-pmeta"><span>${esc(fmtDate(p.published))}</span>${p.files ? `<span>файлов: ${p.files}</span>` : ""}</small>
          </span>
        </button>`;
      }).join("") || `<div class="pc-empty">Постов нет.</div>`}</div>
      ${pager(d.page, d.pages, "data-pc-ppage")}
    </div>`;
    putView(vkey, box.firstElementChild, d);
    bindPosts(d, who);
  }

  try { const v = localStorage.getItem(SITE_KEY); if (v && tabLabels.sources?.[v]) site = v; } catch (_) { }
  let last = "authors";
  try { last = localStorage.getItem(TAB_KEY) || "authors"; } catch (_) { }
  toTop();
  if (last === "releases") showReleases(); else if (last === "posts") showFeed(); else showAuthors();
  setTimeout(() => {
    if (!box.isConnected) return;
    prefetch("/parser/access/catalog", { q: st.q, service: st.service, sort: st.sort, order: st.order, imported: st.imported ? "1" : "", page: 1, site });
    prefetch("/parser/access/posts", { mode: fs.mode, q: fs.q, tag: fs.tag, period: fs.period, page: 1, site });
    prefetch("/parser/access/releases", { q: rs.q, category: rs.category, sort: rs.sort, page: 1 });
  }, 600);
  return cleanup;
}
