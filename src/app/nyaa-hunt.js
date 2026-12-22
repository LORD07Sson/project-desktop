import { apiGet, mediaUrl } from "./api.js";
import { esc, plural } from "./utils.js";
import { glyph, still } from "./motion.js";
import { rollText } from "./roll-digits.js";
import { imgProxy } from "./title-page.js";
import { cleanTitleForSearch, fmtBytes } from "./nyaa-core.js";
import { metaGet } from "./nyaa-external.js";
import { shortErr } from "./nyaa.js";

const enc = encodeURIComponent;
const SITES = [["nyaa", "nyaa"], ["at", "AnimeTosho"], ["neko", "nekoBT"], ["tsuki", "Tsukihime"], ["seadex", "SeaDex"]];
export const SITE_NAMES = Object.fromEntries(SITES);
const ASK = {
  at: q => `https://feed.animetosho.net/json?q=${enc(q)}`,
  neko: q => `https://nekobt.to/api/v1/torrents/search?query=${enc(q)}`,
  tsuki: q => `https://api.tsukihime.org/v1/search/torrents?q=${enc(q)}&limit=100`,
  seadex: q => `https://api.tsukihime.org/v1/seadex?q=${enc(cleanTitleForSearch(q) || q)}&limit=24`,
};

const num = v => Number(v) || 0;
const idOf = (nyaa, hash) => (num(nyaa) > 0 ? num(nyaa) : -parseInt(String(hash).slice(0, 12), 16));
const words = s => String(s || "").toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").split(/[^\p{L}\p{N}]+/u).filter(Boolean);

function row(site, { nyaa, hash, title, bytes, at, seeders, leechers, downloads, page, info }) {
  const h = String(hash || "").toLowerCase();
  if (!/^[a-f0-9]{40}$/.test(h) || !title) return null;
  return {
    id: idOf(nyaa, h), title: String(title), hash: h, sizeBytes: num(bytes), size: bytes ? fmtBytes(num(bytes)) : "", date: num(at),
    seeders: num(seeders), leechers: num(leechers), downloads: num(downloads), quiet: seeders == null, category: "Anime", categoryId: "1_0",
    comments: 0, trusted: false, remake: false, pageUrl: page, site, info: info || {},
  };
}

const READ = {
  at: d => d.map(x => row("at", {
    nyaa: x.nyaa_subdom ? 0 : x.nyaa_id, hash: x.info_hash, title: x.title, bytes: x.total_size, at: num(x.timestamp) * 1000,
    seeders: x.seeders ?? 0, leechers: x.leechers, downloads: x.torrent_downloaded_count, page: x.link,
  })),
  neko: d => (d.data?.results || []).filter(x => !x.hidden && !x.deleted).map(x => row("neko", {
    nyaa: x.imported, hash: x.infohash, title: x.title, bytes: x.filesize, at: num(x.nyaa_upload_time) || num(x.uploaded_at),
    seeders: num(x.seeders), leechers: x.leechers, downloads: x.completed, page: `https://nekobt.to/torrents/${enc(x.id)}`,
    info: { text: x.description, by: x.uploader?.display_name || x.groups?.[0]?.display_name },
  })),
  tsuki: d => (d.results || []).filter(x => !x.is_adult).map(x => row("tsuki", {
    nyaa: x.nyaa_id, hash: x.btih, title: x.name, bytes: x.totalsize, at: num(x.source_date) * 1000, page: `https://tsukihime.org/view/${enc(x.id)}`,
    info: { by: x.group?.name, anime: x.anime?.title },
  })),
};

let hunt = null;
let paintAll = () => {};
let clock = 0;

const fits = q => { const need = words(q); return x => { const have = words(x.title); return need.every(w => have.some(t => (w.length < 3 ? t === w : t.startsWith(w)))); }; };
const known = () => new Set((hunt.src.nyaa.items || []).map(i => i.hash));
function extras() {
  const seen = known();
  const out = [];
  for (const k of ["neko", "at", "tsuki"]) {
    for (const x of hunt.src[k].items || []) {
      if (x.id > 0 || seen.has(x.hash)) continue;
      seen.add(x.hash);
      out.push(x);
    }
  }
  return out;
}

export const huntOn = () => !!hunt;
export const huntPick = () => hunt?.pick || "nyaa";
export function huntItems() {
  if (!hunt || hunt.pick === "nyaa" || hunt.pick === "seadex") return null;
  return hunt.pick === "extra" ? hunt.extra : hunt.src[hunt.pick].items || [];
}
export const huntBusy = () => !!hunt && hunt.src[hunt.pick]?.s === "run";

export function stopHunt() {
  hunt = null;
  clearInterval(clock);
  paintHunt();
}

export function startHunt(q, cat, repaint, from = "") {
  paintAll = repaint;
  const text = String(q || "").trim();
  if (words(text).join("").length < 2 || !(cat === "0_0" || cat.startsWith("1_"))) { stopHunt(); return; }
  const now = Date.now();
  hunt = { q: text, from, t0: now, pick: "nyaa", extra: [], src: Object.fromEntries(SITES.map(([k]) => [k, { s: "run", t0: now }])) };
  const mine = hunt;
  const good = fits(text);
  for (const k of ["at", "neko", "tsuki", "seadex"]) {
    metaGet(ASK[k](text)).then(raw => {
      if (hunt !== mine) return;
      const d = JSON.parse(raw);
      if (k === "seadex") {
        const list = (d.entries || []).filter(x => x.releases?.length);
        settle(k, { entries: list, n: list.length });
        return;
      }
      const list = READ[k](d).filter(Boolean).filter(good);
      settle(k, { items: list, n: list.length });
    }).catch(e => { if (hunt === mine) settle(k, { err: shortErr(e) }); });
  }
  paintHunt();
  clearInterval(clock);
  clock = setInterval(tick, 100);
}

export function huntNyaa(items, err) {
  if (hunt) settle("nyaa", err ? { err } : { items, n: items.length });
}

function settle(k, d) {
  const s = hunt.src[k];
  Object.assign(s, d, { s: d.err ? "err" : d.n ? "ok" : "none", ms: s.ms || Date.now() - s.t0 });
  hunt.extra = extras();
  if (!Object.values(hunt.src).some(x => x.s === "run")) { hunt.ms ||= Date.now() - hunt.t0; clearInterval(clock); }
  paintHunt(k);
  if (hunt.pick === k || hunt.pick === "extra") paintAll();
}

const secs = ms => `${(ms / 1000).toFixed(1).replace(".", ",")} с`;
const count = n => `${n} ${plural(n, "раздача", "раздачи", "раздач")}`;
function lineOf(k) {
  const s = hunt.src[k];
  if (s.s === "run") return `ищу ${secs(Date.now() - s.t0)}`;
  if (s.s === "err") return "не отвечает";
  if (s.s === "none") return "ничего нет";
  return (k === "seadex" ? `${s.n} ${plural(s.n, "совет", "совета", "советов")}` : count(s.n)).replace(" ", "\u00a0");
}

function tick() {
  if (!hunt) { clearInterval(clock); return; }
  document.querySelectorAll("#ny-hunt [data-hunt][data-s=run] small").forEach(el => { el.textContent = lineOf(el.closest("[data-hunt]").dataset.hunt); });
}

function paintHunt(hit) {
  const box = document.getElementById("ny-hunt");
  if (!box) return;
  if (!hunt) { box.hidden = true; box.replaceChildren(); box.__hunt = null; return; }
  if (box.__hunt !== hunt) {
    box.__hunt = hunt;
    box.hidden = false;
    box.innerHTML = `${hunt.from ? `<p class="nh-from">На сайтах русских названий нет, поэтому ищу «${esc(hunt.from)}» как <b>${esc(hunt.q)}</b></p>` : ""}
      <div class="nh-row" role="tablist" aria-label="Где искать">${SITES.map(([k, name], i) => `<button type="button" role="tab" class="nh-s" data-hunt="${k}" style="--i:${i}"><span class="nh-ic">${glyph("search")}<b>${name[0].toUpperCase()}</b></span><span class="nh-t"><b>${name}</b><small></small></span></button>`).join("")}
      <button type="button" role="tab" class="nh-s nh-x" data-hunt="extra" hidden><span class="nh-t"><b>Нет на nyaa</b><small></small></span></button></div><p class="nh-sum" aria-live="polite"></p>`;
  }
  for (const [k] of SITES) {
    const el = box.querySelector(`[data-hunt="${k}"]`);
    const s = hunt.src[k];
    const text = lineOf(k);
    el.dataset.s = s.s;
    el.classList.toggle("on", hunt.pick === k);
    el.setAttribute("aria-selected", String(hunt.pick === k));
    el.disabled = s.s === "none" || s.s === "err";
    el.title = s.err ? `${SITE_NAMES[k]}: ${s.err}` : s.ms ? `Ответ за ${secs(s.ms)}` : "";
    const small = el.querySelector("small");
    if (small.textContent !== text) { if (k === hit) rollText(small, text); else small.textContent = text; }
    if (k === hit && s.s === "ok" && !still()) el.animate([{ boxShadow: "0 0 0 0 color-mix(in srgb, var(--nh) 60%, transparent)" }, { boxShadow: "0 0 0 9px transparent" }], { duration: 620, easing: "ease-out" });
  }
  const x = box.querySelector('[data-hunt="extra"]');
  x.hidden = !hunt.extra.length;
  x.classList.toggle("on", hunt.pick === "extra");
  x.setAttribute("aria-selected", String(hunt.pick === "extra"));
  if (hunt.extra.length) x.querySelector("small").textContent = count(hunt.extra.length);
  const all = Object.values(hunt.src);
  const left = all.filter(s => s.s === "run").length;
  const dead = all.filter(s => s.s === "err").length;
  box.querySelector(".nh-sum").textContent = left ? `Ответили ${all.length - left} из ${all.length}` : `${all.length - dead} ${plural(all.length - dead, "сайт", "сайта", "сайтов")} за ${secs(hunt.ms)}`;
}

export function huntClick(target) {
  const b = target.closest("[data-hunt]");
  if (!b || !hunt || hunt.pick === b.dataset.hunt) return !!b;
  hunt.pick = b.dataset.hunt;
  paintHunt();
  paintAll();
  return true;
}

export function seadexHtml() {
  const list = hunt?.src.seadex.entries || [];
  return `<div class="nh-best">${list.map(e => {
    const best = e.releases.filter(r => r.best);
    const shown = (best.length ? best : e.releases).slice(0, 3);
    const pics = String(e.comparison || "").split(/[,\s]+/).filter(u => /^https:\/\//.test(u));
    return `<article class="nh-b">${e.thumbnail ? `<img src="${esc(imgProxy(e.thumbnail))}" alt="" loading="lazy">` : ""}<div>
      <h4>${esc(e.title)}</h4><p>${esc([e.year, e.incomplete ? "список не полон" : ""].filter(Boolean).join(", "))}</p>
      <div class="nh-g">${shown.map(r => `<button type="button" class="btn" data-hunt-q="${esc(r.group || r.name)}" title="${esc(r.name)}">${r.best ? "★ " : ""}${esc(r.group || r.name)}</button>`).join("")}${pics[0] ? `<button type="button" class="ny-link" data-ext-open="${esc(pics[0])}">Сравнение кадров</button>` : ""}</div></div></article>`;
  }).join("")}</div>`;
}

export function pageOf(x) {
  const text = String(x.info?.text || "");
  const images = [...text.matchAll(/!\[[^\]]*\]\((https:\/\/[^\s)]+)[^)]*\)/g)].map(m => m[1]);
  return {
    title: x.title, date: x.date, magnet: "", files: [], images: [...new Set(images)].slice(0, 12),
    description: text.replace(/!\[[^\]]*\]\([^)]*\)/g, "").replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, "$1 ($2)").slice(0, 5000).trim(),
    fields: { "info hash": x.hash, submitter: x.info?.by || "", information: x.pageUrl || "", ...(x.quiet ? { seeders: "—", leechers: "—", completed: "—" } : x.site === "at" ? { completed: "—" } : {}) },
  };
}

let team = null;
const loadTeam = () => (team ||= apiGet("/seasons/all/titles").then(d => (d.items || []).map(t => ({ ...t, query: trim(t.query) }))).catch(() => { team = null; return []; }));
const shiki = new Map();
const trim = s => String(s || "").replace(/\s*(?:[:\-–]\s*)?(?:\d+(?:st|nd|rd|th)\s+season|season\s+\d+|part\s+\d+|cour\s+\d+|s\d+)\s*$/i, "").replace(/[^\p{L}\p{N}\s']/gu, " ").replace(/\s+/g, " ").trim().split(" ").slice(0, 5).join(" ");
async function askShiki(q) {
  const k = q.toLowerCase();
  if (!shiki.has(k)) shiki.set(k, apiGet("/watch/search", { q }).then(d => d.items || []).catch(() => { shiki.delete(k); return []; }));
  return shiki.get(k);
}
const like = (a, b) => words(a).join(" ").includes(words(b).join(" "));

export async function toRomaji(q) {
  const mine = (await loadTeam()).find(t => t.query && like(t.name, q));
  if (mine) return mine.query;
  return trim((await askShiki(q))[0]?.name_en);
}

export function wireSuggest(input, { recent, forget, go }) {
  const box = document.createElement("div");
  box.className = "nh-sug";
  box.hidden = true;
  box.setAttribute("role", "listbox");
  input.closest(".ny-search").append(box);
  input.setAttribute("aria-autocomplete", "list");
  let seq = 0;
  let sel = -1;
  let timer = 0;

  const item = (q, title, sub, pic) => `<button type="button" role="option" class="nh-o" data-q="${esc(q)}">${pic === null ? "" : `<span class="nh-p">${pic ? `<img src="${esc(pic)}" alt="" loading="lazy">` : ""}</span>`}<span><b>${esc(title)}</b>${sub ? `<small>${esc(sub)}</small>` : ""}</span></button>`;
  const close = () => { box.hidden = true; sel = -1; seq++; };
  const mark = n => {
    const all = [...box.querySelectorAll(".nh-o")];
    if (!all.length) return;
    sel = (n + all.length) % all.length;
    all.forEach((b, i) => b.setAttribute("aria-selected", String(i === sel)));
    all[sel].scrollIntoView({ block: "nearest" });
  };
  const show = parts => {
    const html = parts.filter(p => p[1].length).map(([h, list]) => `<h5>${h}${h === "Вы искали" ? '<button type="button" class="ny-link" data-nh-forget>Забыть</button>' : ""}</h5>${list.join("")}`).join("");
    if (html === box.__html && !box.hidden) return;
    box.__html = html;
    box.innerHTML = html;
    box.hidden = !html;
    sel = -1;
  };
  const open = async () => {
    const my = ++seq;
    const q = input.value.trim();
    const all = await loadTeam();
    if (my !== seq || document.activeElement !== input) return;
    const ours = all.filter(t => t.query && (!q || like(t.name, q) || like(t.query, q))).slice(0, q ? 5 : 6);
    const parts = [["Вы искали", q ? [] : recent().map(r => item(r, r, "", null))], ["Наши тайтлы", ours.map(t => item(t.query, t.name, t.query, mediaUrl(`/titles/${t.id}/art/poster`, { w: 96 })))]];
    show(parts);
    clearTimeout(timer);
    if (words(q).join("").length < 3) return;
    timer = setTimeout(async () => {
      const found = await askShiki(q);
      if (my !== seq) return;
      const have = new Set(ours.map(t => t.query.toLowerCase()));
      show([...parts, ["Shikimori", found.filter(t => t.name_en && !have.has(trim(t.name_en).toLowerCase())).slice(0, 5).map(t => item(trim(t.name_en), t.name, [trim(t.name_en), String(t.aired_on || "").slice(0, 4)].filter(Boolean).join(", "), t.cover ? imgProxy(t.cover) : ""))]]);
    }, 320);
  };
  input.addEventListener("focus", open);
  input.addEventListener("input", open);
  input.addEventListener("blur", () => setTimeout(() => { if (!box.contains(document.activeElement)) close(); }, 120));
  input.addEventListener("keydown", e => {
    if (box.hidden) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); mark(sel + (e.key === "ArrowDown" ? 1 : -1)); }
    else if (e.key === "Escape") { e.stopPropagation(); close(); }
    else if (e.key === "Enter") {
      const b = box.querySelector('[aria-selected="true"]');
      if (b) { e.preventDefault(); e.stopImmediatePropagation(); input.value = b.dataset.q; }
      close();
      if (b) go();
    }
  });
  box.addEventListener("pointerdown", e => e.preventDefault());
  box.addEventListener("click", e => {
    e.stopPropagation();
    if (e.target.closest("[data-nh-forget]")) { forget(); open(); return; }
    const b = e.target.closest(".nh-o");
    if (!b) return;
    input.value = b.dataset.q;
    close();
    go();
  });
  return close;
}

export function decode(input, to) {
  const from = input.value;
  if (still()) { input.value = to; return Promise.resolve(); }
  const pool = "アイウエオカキクケコサシスセソタチツテトナニヌネノ";
  const len = Math.max(from.length, to.length);
  let t0 = 0;
  return new Promise(done => {
    const step = now => {
      t0 ||= now;
      const p = Math.min(1, (now - t0) / 460);
      const edge = Math.floor(p * len);
      input.value = p === 1 ? to : to.slice(0, edge) + Array.from({ length: Math.min(4, len - edge) }, () => pool[Math.floor(Math.random() * pool.length)]).join("") + from.slice(edge + 4);
      if (p < 1) requestAnimationFrame(step); else done();
    };
    requestAnimationFrame(step);
  });
}
