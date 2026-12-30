
import { state, can } from "./state.js";
import { apiGet, apiPost, openSheet, toast, dialogSkeletonHtml, tabSkeleton } from "./api.js";
import { $, esc, plural, whenText } from "./utils.js";
import { devModeActive, appendTitleDevPanel } from "./devmode.js";
import { openSeasonsAdminSheet } from "./titles-admin.js";
import { imgProxy, hdPosterAttrs, titleArt, titlePageHtml, wireTitlePage, approvalTile } from "./title-page.js";
import { votersHtml, lastSaidHtml, opinionsHtml, myComment, openVoteNote, closeVoteNote } from "./title-votes.js";
import { loadPeopleNames } from "./people-names.js";
import { loadAvatars, openUserProfile } from "./profile.js";
import { openTakeWork } from "./take-work.js";
import { nearDeadlines, daysTo } from "./reports.js";
import { openReportDetail } from "./report-detail.js";
import { loadRospisTitles, openNewEpisodeSheet } from "./rospis.js";
import { adaptDetails } from "./night/night-data.js";
import { playSfx } from "./ui-sfx.js";
import { lofiRadio } from "./lofi.js";

function voteActivity(t) { return t.likes + t.dislikes; }

function viewKey() { return `project_titles_view_${state.telegramId || "anon"}`; }
function getView() {
  try {
    const saved = localStorage.getItem(viewKey());
    return saved === "table" || saved === "grid" ? saved : "stage";
  } catch (_) { return "stage"; }
}
function prefsKey() { return `project_titles_prefs_${state.telegramId || "anon"}`; }
function loadPrefs() {
  try {
    const raw = JSON.parse(localStorage.getItem(prefsKey()) || "{}");
    return {
      filter: typeof raw.filter === "string" ? raw.filter : "all",
      sort: typeof raw.sort === "string" ? raw.sort : "rank",
      dir: raw.dir === "asc" ? "asc" : "desc",
    };
  } catch (_) { return { filter: "all", sort: "rank", dir: "desc" }; }
}
function savePrefs() {
  try { localStorage.setItem(prefsKey(), JSON.stringify({ filter: titlesFilter, sort: tableSort, dir: sortDir })); } catch (_) { }
}

const detailsCache = new Map();
export async function fetchTitleDetails(ids) {
  const queue = [...new Set(ids)].filter(id => !detailsCache.has(id));
  for (let i = 0; i < queue.length; i += 60) {
    const part = queue.slice(i, i + 60);
    let got = {};
    try { got = (await apiGet("/public/title-details", { ids: part.join(",") })).details || {}; } catch (_) { }
    part.forEach(id => detailsCache.set(id, got[String(id)] || null));
  }
  return new Map(ids.map(id => [id, detailsCache.get(id) ?? null]));
}
async function loadDetails(ids, onEach) {
  (await fetchTitleDetails(ids)).forEach((det, id) => onEach(id, det));
}

function approvalPct(t) {
  const total = voteActivity(t);
  return total ? Math.round((t.likes / total) * 100) : null;
}

function episodesText(det) {
  if (!det) return "";
  if (det.episodes_aired != null && det.episodes_total) return `${det.episodes_aired} / ${det.episodes_total}`;
  if (det.episodes_total) return String(det.episodes_total);
  if (det.episodes_aired) return `${det.episodes_aired} / ?`;
  return "";
}

export const nextText = det => (det?.next_episode_at && new Date(det.next_episode_at) > new Date() ? `${det.next_episode ? `${det.next_episode} серия` : "Новая серия"} ${whenText(det.next_episode_at)}` : "");

let lateByTitle = new Map();
async function loadLate() {
  const list = await nearDeadlines();
  lateByTitle = new Map();
  for (const r of list) if (r.title_id && r.deadline && r.status !== "completed" && daysTo(r.deadline) < 0) lateByTitle.set(r.title_id, (lateByTitle.get(r.title_id) || 0) + 1);
}

function cardMetaText(det) {
  if (!det) return "";
  const eps = episodesText(det) && `${episodesText(det)} эп.`;
  if (nextText(det)) return [eps, nextText(det)].filter(Boolean).join(" · ");
  return [det.genres?.[0] || det.kind_label, eps, det.studio].filter(Boolean).join(" · ");
}

const LIKE_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 11v9H4v-9zM7 11l4-7c1.5 0 2.5 1 2.2 2.6L12.6 10H19a2 2 0 0 1 2 2.3l-1.2 6A2 2 0 0 1 17.8 20H7"/></svg>';
const DISLIKE_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M17 13V4h3v9zM17 13l-4 7c-1.5 0-2.5-1-2.2-2.6l.6-3.4H5a2 2 0 0 1-2-2.3l1.2-6A2 2 0 0 1 6.2 4H17"/></svg>';

function roleVoteScore(t) {
  const v = t.votes_by_role;
  return v ? (v.dub || 0) + (v.sound || 0) + (v.subs || 0) + (v.other || 0) : 0;
}

const TABLE_SORTS = {
  rank: (a, b) => (b.likes - b.dislikes) - (a.likes - a.dislikes) || voteActivity(b) - voteActivity(a),
  name: (a, b) => a.name.localeCompare(b.name, "ru"),
  votes: (a, b) => voteActivity(b) - voteActivity(a),
  roles: (a, b) => roleVoteScore(b) - roleVoteScore(a) || ((b.votes_by_role?.dub || 0) - (a.votes_by_role?.dub || 0)),
  approval: (a, b) => (approvalPct(b) ?? -1) - (approvalPct(a) ?? -1),
  dub: (a, b) => dubShare(b) - dubShare(a) || (b.reports_total || 0) - (a.reports_total || 0),
};
function dubShare(t) { return t.reports_total ? (t.reports_done || 0) / t.reports_total : -1; }
let tableSort = "rank";
let sortDir = "desc";
let titlesGenre = "";
let spotlightId = null;
let quickVoteMode = false;
let heroCollapsed = false;
let detachTitleKeys = null;

function setView(v) {
  try { localStorage.setItem(viewKey(), v); } catch (_) { }
}

function compareTitles(a, b) {
  const fn = TABLE_SORTS[tableSort] || TABLE_SORTS.rank;
  const cmp = fn(a, b);
  return sortDir === "asc" ? -cmp : cmp;
}

function detailCellsHtml(det) {
  const loading = det === undefined;
  const dash = loading ? `<span class="tt-loading"></span>` : `<span class="tt-dim">—</span>`;
  const kind = det && [det.kind_label, nextText(det) || det.status_label].filter(Boolean);
  const genres = det && det.genres && det.genres.length ? det.genres : null;
  return `
    <td class="tt-kind">${kind && kind.length ? `${esc(kind[0])}${kind[1] ? `<span class="tt-sub">${esc(kind[1])}</span>` : ""}` : dash}</td>
    <td class="tt-num">${det && episodesText(det) ? esc(episodesText(det)) : dash}</td>
    <td class="tt-studio">${det && det.studio ? `<button type="button" class="tt-filter-link" data-pick-studio="${esc(det.studio)}" title="Фильтр по студии">${esc(det.studio)}</button>` : dash}</td>
    <td class="tt-genres"><div class="tt-genre-row">${genres ? genres.slice(0, 2).map(g => `<button type="button" class="tt-genre${titlesGenre === g ? " on" : ""}" data-pick-genre="${esc(g)}" title="Фильтр по жанру">${esc(g)}</button>`).join("") + (genres.length > 2 ? `<span class="tt-dim">+${genres.length - 2}</span>` : "") : dash}</div></td>`;
}

function seriesWord(n) {
  const m10 = n % 10, m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return "серия";
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return "серии";
  return "серий";
}

function dubProgressHtml(t, cls = "af-prog") {
  const total = Number(t.reports_total) || 0;
  if (!total) return "";
  const done = Math.min(Number(t.reports_done) || 0, total);
  const late = Math.min(lateByTitle.get(t.id) || 0, total - done);
  const segs = total <= 26
    ? `<span class="tl-prog-seg">${Array.from({ length: total }, (_, i) => `<i${i < done ? ` class="on"` : i < done + late ? ` class="late"` : ""}></i>`).join("")}</span>`
    : `<span class="tl-prog-bar"><i style="width:${Math.round(done / total * 100)}%"></i></span>`;
  return `<div class="${cls}" title="Готово ${done} из ${total} ${seriesWord(total)} в работе у команды${late ? `, срок прошёл у ${late}` : ""}">${segs}<small><b>${done}/${total}</b> ${late ? `<em>${late} ${plural(late, "просрочена", "просрочены", "просрочено")}</em>` : done === total ? "всё готово" : "готово"}</small></div>`;
}

function approvalCellHtml(t) {
  const pct = approvalPct(t);
  return `
    <div class="tt-approval">
      <div class="tt-approval-track"><i style="width:${pct ?? 0}%;"></i></div>
      <span class="tt-approval-val">${pct == null ? "нет голосов" : `${pct}% · ${voteActivity(t)}`}</span>
    </div>`;
}

function titleRowHtml(t, rank, dubbing) {
  const posterSrc = imgProxy(t.poster_url);
  const det = detailsCache.has(t.id) ? detailsCache.get(t.id) : undefined;
  return `
    <tr data-title-row="${t.id}">
      <td class="tt-rank">${rank}</td>
      <td class="tt-main" data-open-title-detail="${t.id}">
        <div class="tt-title">
          ${posterSrc ? `<img class="tt-poster" src="${posterSrc}" alt="" loading="lazy" decoding="async">` : `<span class="tt-poster tt-poster-ph"></span>`}
          <div class="tt-names">
            <span class="tt-name">${esc(t.name)}</span>
            <span class="tt-sub tt-original">${det && det.name_original ? esc(det.name_original) : ""}</span>
          </div>
        </div>
      </td>
      ${detailCellsHtml(det)}
      ${dubbing ? `<td class="tt-dub">${dubProgressHtml(t, "tt-prog") || `<span class="tt-dim">—</span>`}</td>` : ""}
      <td class="tt-who">${votersHtml(t)}</td>
      <td class="tt-approval-cell">${approvalCellHtml(t)}</td>
      <td class="tt-vote">
        <div class="vote-actions tt-vote-actions">
          <button class="vote-btn${t.my_vote === 1 ? " on-like" : ""}" data-vote-title="${t.id}" data-vote-choice="1" title="Нравится">${LIKE_ICON}<span>${t.likes}</span></button>
          <button class="vote-btn${t.my_vote === -1 ? " on-dislike" : ""}" data-vote-title="${t.id}" data-vote-choice="-1" title="Не нравится">${DISLIKE_ICON}<span>${t.dislikes}</span></button>
        </div>
      </td>
    </tr>`;
}

function titlesTableHtml(titles) {
  const ranked = currentTitles.slice().sort(TABLE_SORTS.rank);
  const rankOf = new Map(ranked.map((t, i) => [t.id, i + 1]));
  const rows = titles.slice().sort(compareTitles), dubbing = currentTitles.some(t => t.reports_total);
  const th = (key, label, cls = "") => key
    ? `<th class="${cls}${tableSort === key ? ` sorted${sortDir === "asc" ? " asc" : ""}` : ""}" data-titles-sort="${key}">${label}</th>`
    : `<th class="${cls}">${label}</th>`;
  return `
    <div class="tt-wrap">
      <table class="tt-table">
        <thead><tr>
          ${th("rank", "#", "tt-rank")}${th("name", "Тайтл")}${th(null, "Формат")}${th(null, "Эп.", "tt-num")}
          ${th(null, "Студия")}${th(null, "Жанры")}${dubbing ? th("dub", "Озвучка") : ""}${th("roles", "Кто голосовал")}${th("approval", "Одобрение")}${th("votes", "Голос")}
        </tr></thead>
        <tbody>${rows.map(t => titleRowHtml(t, rankOf.get(t.id), dubbing)).join("")}</tbody>
      </table>
    </div>`;
}

const HERO_ICONS = {
  play: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2.5"/><path d="M10 9.3v5.4l4.6-2.7z" fill="currentColor" stroke="none"/></svg>',
  flame: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3c1 3.5 5 5.5 5 10a5 5 0 0 1-10 0c0-2 1-3.5 2-4.5.3 1.5 1 2.5 2 3-.5-3 0-6 1-8.5Z"/></svg>',
  info: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><path d="M12 11v5M12 8h.01"/></svg>',
};

function heroList(titles) {
  const ranked = titles.slice().sort(TABLE_SORTS.rank);
  if (quickVoteMode) {
    const unvoted = ranked.filter(t => !t.my_vote);
    if (unvoted.length) return unvoted;
  }
  return ranked;
}

function heroTitle(titles) {
  const pool = heroList(titles);
  if (!pool.length) return null;
  if (spotlightId != null) {
    const picked = pool.find(t => t.id === spotlightId);
    if (picked) return picked;
  }
  return pool[0];
}

function takeButtonHtml(t, card = false) {
  if (!can("titles.work")) return "";
  return (t.work_taken || t.in_work)
    ? `<button class="btn tl-take on" data-take-title="${t.id}" title="Состав, дедлайн, автосерии">${card ? "⚙ Состав и сроки" : "● В работе"}</button>`
    : `<button class="btn tl-take" data-take-title="${t.id}">⚑ Взять в работу</button>`;
}

function heroEyebrow(t, rank, isLeader) {
  if (quickVoteMode && !t.my_vote) return `⚡ Быстрая оценка · #${rank}`;
  if (isLeader) return t.in_work ? "★ Лидер · в работе у команды" : "★ Лидер голосования";
  if (t.in_work) return `● В работе у команды · #${rank}`;
  if (!voteActivity(t)) return `Ждёт первых голосов · #${rank}`;
  return `Место #${rank} в сезоне`;
}

function myVoteText(t) {
  if (t.my_vote === 1) return "Ваш голос: нравится";
  if (t.my_vote === -1) return "Ваш голос: не то";
  return "Вы ещё не голосовали";
}

function heroBodyHtml(t, seasonName, pool) {
  const det = detailsCache.get(t.id);
  const posterSrc = imgProxy(t.poster_url);
  const pct = approvalPct(t);
  const total = voteActivity(t);
  const ranked = currentTitles.slice().sort(TABLE_SORTS.rank);
  const rank = ranked.findIndex(x => x.id === t.id) + 1;
  const isLeader = t.id === leaderOf(currentTitles);
  const idx = pool.findIndex(x => x.id === t.id);
  const meta = [seasonName, det && det.kind_label, det && det.studio, det?.aired_on && !String(seasonName).includes(det.aired_on.slice(0, 4)) && det.aired_on.slice(0, 4)].filter(Boolean);
  const eps = episodesText(det);
  const genres = det && Array.isArray(det.genres) ? det.genres.slice(0, 4) : [];
  return `
    <div class="tl-spot-bg"${posterSrc ? ` style="background-image:url('${posterSrc}')"` : ""}></div>
    <img class="tl-spot-ban" src="${titleArt(t.id, "banner", 1280)}" alt="">
    ${posterSrc ? `<img class="tl-spot-poster" ${hdPosterAttrs(t.id, t.poster_url, 150)} alt="" data-open-title-detail="${t.id}">` : `<span class="tl-spot-poster tt-poster-ph"></span>`}
    <div class="tl-spot-body">
      <div class="tl-spot-eyebrow-row">
        <span class="tl-spot-eyebrow">${heroEyebrow(t, rank, isLeader)}</span>
        ${pool.length > 1 ? `<div class="tl-spot-nav">
          <button type="button" class="tl-spot-step" data-hero-step="-1" title="Предыдущий тайтл (←)" aria-label="Предыдущий тайтл">‹</button>
          <span class="tl-spot-pos">${idx + 1} / ${pool.length}</span>
          <button type="button" class="tl-spot-step" data-hero-step="1" title="Следующий тайтл (→)" aria-label="Следующий тайтл">›</button>
        </div>` : ""}
      </div>
      <h2 class="tl-spot-name" data-open-title-detail="${t.id}">${esc(t.name)}</h2>
      ${meta.length ? `<div class="tl-spot-meta">${meta.map(esc).join("<i></i>")}</div>` : ""}
      ${genres.length ? `<div class="tl-spot-genres">${genres.map(g => `<button type="button" class="tl-spot-genre${titlesGenre === g ? " on" : ""}" data-pick-genre="${esc(g)}">${esc(g)}</button>`).join("")}</div>` : ""}
      ${det && det.description ? `<p class="tl-spot-desc">${esc(det.description)}</p>` : (det === undefined ? `<p class="tl-spot-desc"><span class="tt-loading"></span></p>` : "")}
      <div class="tl-spot-stats">
        ${eps ? `<span>${HERO_ICONS.play}${esc(eps)} эп.</span>` : ""}
        ${nextText(det) || det?.status_label ? `<span>${HERO_ICONS.flame}${esc(nextText(det) || det.status_label)}</span>` : ""}
        ${dubProgressHtml(t, "tl-spot-prog")}
      </div>
      <div class="tl-spot-actions vote-actions">
        <button class="btn primary tl-hero-like${t.my_vote === 1 ? " on-like" : ""}" data-vote-title="${t.id}" data-vote-choice="1">${LIKE_ICON}Нравится <span>${t.likes}</span></button>
        <button class="btn tl-hero-dislike${t.my_vote === -1 ? " on-dislike" : ""}" data-vote-title="${t.id}" data-vote-choice="-1" title="Не нравится">${DISLIKE_ICON}<span>${t.dislikes}</span></button>
        <button class="btn tl-hero-more" data-open-title-detail="${t.id}">${HERO_ICONS.info}Подробнее</button>
        ${takeButtonHtml(t)}
      </div>
    </div>
    <div class="tl-spot-vote">
      <div class="tl-spot-big">${pct == null ? "—" : `${pct}%`}<small>${pct == null ? "нет голосов" : `за, ${total} ${votesWord(total)}`}</small></div>
      <div class="tl-spot-bar"><i style="width:${pct ?? 0}%"></i></div>
      ${votersHtml(t, 7)}
      ${lastSaidHtml(t) || `<div class="tl-spot-mine">${myVoteText(t)}</div>`}
    </div>`;
}

function wireBanner(hero) {
  hero.querySelector(".tl-spot-ban")?.addEventListener("error", e => e.currentTarget.remove());
}

function voteHeroHtml(titles, seasonName) {
  const pool = heroList(titles);
  const t = heroTitle(titles);
  if (!t) return "";
  if (heroCollapsed || titlesQuery.trim() || titlesGenre) {
    return `<div class="tl-spot-collapsed"><button type="button" class="tl-spot-toggle" data-hero-expand>Показать баннер сезона</button></div>`;
  }
  return `<section class="tl-spot" data-hero data-hero-id="${t.id}">${heroBodyHtml(t, seasonName, pool)}</section>`;
}

function wireHero(wrap, titles, seasonName) {
  wrap.querySelector("[data-hero-expand]")?.addEventListener("click", () => {
    heroCollapsed = false;
    titlesQuery = "";
    titlesGenre = "";
    const inp = wrap.querySelector("[data-titles-search]");
    if (inp) inp.value = "";
    renderTitlesDynamic(wrap);
  });
  const hero = wrap.querySelector("[data-hero]");
  if (!hero) return;
  const bindInner = () => {
    wireVoteButtons(hero);
    wireBanner(hero);
    loadAvatars(hero);
    hero.querySelectorAll("[data-hero-step]").forEach(b => b.addEventListener("click", () => {
      const pool = heroList(titles);
      if (pool.length < 2) return;
      const cur = pool.findIndex(x => x.id === Number(hero.dataset.heroId));
      const next = pool[(cur + Number(b.dataset.heroStep) + pool.length) % pool.length];
      spotlightId = next.id;
      redraw();
    }));
    hero.querySelectorAll("[data-pick-genre]").forEach(b => b.addEventListener("click", () => {
      const g = b.dataset.pickGenre;
      titlesGenre = titlesGenre === g ? "" : g;
      renderTitlesDynamic(wrap);
    }));
  };
  const redraw = () => {
    const pool = heroList(titles);
    const t = heroTitle(titles);
    if (!t) return;
    hero.dataset.heroId = String(t.id);
    hero.innerHTML = heroBodyHtml(t, seasonName, pool);
    bindInner();
  };
  bindInner();
  hero._refresh = id => { if (id == null || Number(hero.dataset.heroId) === id) redraw(); };
}

function votesWord(n) {
  const m10 = n % 10, m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return "голос";
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return "голоса";
  return "голосов";
}

function voteCardHtml(t, rank, isLeader, showWork = true) {
  const art = t.poster_url ? hdPosterAttrs(t.id, t.poster_url, 320) : "";
  const tag = isLeader ? "Лидер" : t.in_work && showWork ? "В работе" : !t.in_work && !showWork ? "Не в работе" : "";
  return `
    <article class="af-card${isLeader ? " lead" : ""}${t.in_work ? " in-work" : ""}" data-open-title-detail="${t.id}" data-af="${t.id}">
      <div class="af-art">
        ${art ? `<img class="af-poster" ${art} alt="" loading="lazy" decoding="async">` : `<div class="af-poster af-poster-ph">🎬</div>`}
        <span class="af-rank" title="Место в голосовании сезона">${rank}${tag ? `<b>${tag}</b>` : ""}</span>
        ${takeButtonHtml(t, true)}
      </div>
      <div class="af-floor">
        <canvas class="af-mirror" width="288" height="176" aria-hidden="true"></canvas>
        <h3 class="af-name">${esc(t.name)}</h3>
        <div class="af-meta" data-card-meta="${t.id}">${esc(cardMetaText(detailsCache.get(t.id)))}</div>
        ${dubProgressHtml(t)}
        <div class="af-votes">
          ${votersHtml(t)}
          <div class="vote-actions af-acts" title="${esc(votesTitle(t))}">
            <button class="vote-btn${t.my_vote === 1 ? " on-like" : ""}" data-vote-title="${t.id}" data-vote-choice="1" aria-label="Нравится">${LIKE_ICON}<span>${t.likes}</span></button>
            <button class="vote-btn${t.my_vote === -1 ? " on-dislike" : ""}" data-vote-title="${t.id}" data-vote-choice="-1" aria-label="Не нравится">${DISLIKE_ICON}<span>${t.dislikes}</span></button>
          </div>
        </div>
      </div>
    </article>`;
}

function paintMirror(img, canvas) {
  const g = canvas.getContext("2d"), w = canvas.width, h = canvas.height, tall = w * 1.4;
  if (!img.naturalWidth || !g) return;
  const k = Math.max(w / img.naturalWidth, tall / img.naturalHeight), iw = img.naturalWidth * k, ih = img.naturalHeight * k;
  const flip = (ctx, filter, grow) => {
    ctx.save();
    ctx.filter = filter;
    ctx.translate(w / 2, 0);
    ctx.scale(grow, -grow);
    ctx.drawImage(img, -iw / 2, -(ih + tall) / 2, iw, ih);
    ctx.restore();
  };
  g.clearRect(0, 0, w, h);
  flip(g, "blur(20px) saturate(1.5)", 1.2);
  const near = document.createElement("canvas"), n = near.getContext("2d");
  near.width = w;
  near.height = 70;
  flip(n, "blur(1.6px)", 1);
  const fade = n.createLinearGradient(0, 0, 0, 70);
  fade.addColorStop(0, "rgba(0,0,0,.9)");
  fade.addColorStop(1, "rgba(0,0,0,0)");
  n.globalCompositeOperation = "destination-in";
  n.fillStyle = fade;
  n.fillRect(0, 0, w, 70);
  g.drawImage(near, 0, 0);
  const shade = g.createLinearGradient(0, 0, 0, h);
  shade.addColorStop(0, "rgba(10,9,15,.24)");
  shade.addColorStop(.26, "rgba(10,9,15,.6)");
  shade.addColorStop(1, "rgba(10,9,15,.7)");
  g.fillStyle = shade;
  g.fillRect(0, 0, w, h);
}

function wireMirrors(root) {
  root.querySelectorAll(".af-card").forEach(card => {
    const img = card.querySelector("img.af-poster"), canvas = card.querySelector(".af-mirror");
    if (!img || !canvas) return;
    img.addEventListener("load", () => paintMirror(img, canvas));
    if (img.complete) paintMirror(img, canvas);
  });
}

function votesTitle(t) {
  const total = voteActivity(t);
  return total ? `За ${approvalPct(t)}% из ${total} ${plural(total, "голоса", "голосов", "голосов")}` : "Голосов пока нет";
}

function leaderOf(titles) {
  const t = titles.slice().sort(TABLE_SORTS.rank)[0];
  return t && voteActivity(t) && t.likes > t.dislikes ? t.id : null;
}

function applyVote(titleId, r) {
  const t = currentTitles.find(x => x.id === titleId);
  if (t) Object.assign(t, { likes: r.likes, dislikes: r.dislikes, my_vote: r.my_vote }, r.votes_by_role && { votes_by_role: r.votes_by_role }, r.voters && { voters: r.voters });
  document.querySelectorAll(`[data-vote-title="${titleId}"]`).forEach(b => {
    const like = b.dataset.voteChoice === "1";
    b.classList.toggle(like ? "on-like" : "on-dislike", r.my_vote === (like ? 1 : -1));
    setCount(b.querySelector("span"), like ? r.likes : r.dislikes);
  });
  if (!t) return;
  for (const [box, who] of [[document.querySelector(`#titles-grid [data-title-row="${titleId}"]`), ".tt-who .tv-who"], [document.querySelector(`#titles-grid [data-af="${titleId}"]`), ".af-votes .tv-who"]]) {
    const old = box?.querySelector(who);
    if (!old) continue;
    old.outerHTML = votersHtml(t);
    const cell = box.querySelector(".tt-approval-cell"), acts = box.querySelector(".af-acts");
    if (cell) cell.innerHTML = approvalCellHtml(t);
    if (acts) acts.title = votesTitle(t);
    loadAvatars(box);
  }
}

function afterVote(titleId, r) {
  applyVote(titleId, r);
  const hero = document.querySelector("#titles-grid [data-hero]"), grid = $("#titles-grid");
  if (quickVoteMode && r.my_vote !== 0 && hero && Number(hero.dataset.heroId) === titleId) {
    const next = byRank().find(x => !x.my_vote);
    spotlightId = next ? next.id : null;
    if (!next) {
      quickVoteMode = false;
      toast("Все тайтлы сезона оценены!", "success");
    }
    if (grid) renderTitlesDynamic(grid);
  } else if (grid && getView() === "stage") stage?.update(null);
  else if (grid && currentTitles.length) {
    hero?._refresh?.(titleId);
    updateSummaryBar(grid);
    syncToolbarState(grid);
  }
}

async function castVote(titleId, choice, btn, sheetTitle) {
  const group = btn.closest(".vote-actions, .td-vote-cta") || btn.parentElement;
  const known = sheetTitle || currentTitles.find(x => x.id === titleId) || {};
  const done = r => {
    if (sheetTitle) {
      Object.assign(sheetTitle, r);
      paintSheetVotes(btn.closest(".sheet") || document.querySelector(".sheet.tpg-sheet"), sheetTitle);
    }
    afterVote(titleId, r);
  };
  const anchor = () => (btn.isConnected ? btn : [...document.querySelectorAll(`[data-vote-title="${titleId}"][data-vote-choice="${choice}"]`)].find(b => b.offsetWidth)) || group;
  if (btn.classList.contains(choice === 1 ? "on-like" : "on-dislike") && Array.isArray(known.voters)) {
    openVoteNote(btn, { titleId, vote: choice, comment: myComment(known), onVote: done });
    return;
  }
  const quick = quickVoteMode && !sheetTitle;
  group.classList.add("vote-pending");
  try {
    const r = await apiPost(`/public/titles/${titleId}/vote`, { vote: btn.classList.contains(choice === 1 ? "on-like" : "on-dislike") ? 0 : choice });
    done(r);
    if (r.my_vote === choice && Array.isArray(r.voters) && !quick) openVoteNote(anchor(), { titleId, vote: choice, comment: myComment(r), fresh: true, onVote: done });
  } catch (e) {
    toast(e.message, "error");
  } finally {
    group.classList.remove("vote-pending");
  }
}

function paintSheetVotes(sheet, d) {
  const tile = sheet?.querySelector(".tpg-card"), said = sheet?.querySelector("[data-tv-opinions]");
  if (tile) tile.outerHTML = approvalTile(d);
  if (said) said.outerHTML = opinionsHtml(d);
  wireOpinions(sheet, d);
  if (sheet) loadAvatars(sheet);
}

function wireOpinions(sheet, d) {
  sheet?.querySelector("[data-tv-write]")?.addEventListener("click", e => openVoteNote(e.currentTarget, {
    titleId: d.id, vote: d.my_vote, comment: myComment(d),
    onVote: r => { Object.assign(d, r); paintSheetVotes(sheet, d); afterVote(d.id, r); },
  }));
}

function setCount(el, value) {
  if (el) el.textContent = value;
}

function wireVoteButtons(root, sheetTitle) {
  root.querySelectorAll("[data-vote-title]").forEach(btn => {
    btn.addEventListener("click", e => {
      e.stopPropagation();
      castVote(parseInt(btn.dataset.voteTitle, 10), parseInt(btn.dataset.voteChoice, 10), btn, sheetTitle);
    });
  });
  root.querySelectorAll("[data-open-title-detail]").forEach(el => {
    el.addEventListener("click", () => openTitleDetail(parseInt(el.dataset.openTitleDetail, 10)));
  });
  root.querySelectorAll("[data-take-title]").forEach(btn => {
    btn.addEventListener("click", e => {
      e.stopPropagation();
      openTakeWork(parseInt(btn.dataset.takeTitle, 10), () => loadTitlesTab());
    });
  });
}

export async function openTitleDetail(titleId) {
  const overlay = openSheet(dialogSkeletonHtml(4));
  const sheet = overlay.querySelector(".sheet");
  sheet.classList.add("tpg-sheet");
  let d;
  try {
    let work;
    [d, work] = await Promise.all([apiGet(`/public/titles/${titleId}`), nearDeadlines()]);
    d.work = work.filter(r => r.title_id === titleId);
  } catch (e) {
    sheet.classList.remove("tpg-sheet");
    sheet.innerHTML = `<div style="color:var(--s-stop);">Не удалось загрузить тайтл: ${esc(e.message)}</div><div class="sheet-actions"><button class="btn" data-close>Закрыть</button></div>`;
    sheet.querySelector("[data-close]").addEventListener("click", () => overlay.remove());
    return;
  }
  sheet.innerHTML = titlePageHtml(d);
  sheet.querySelector("[data-close]").addEventListener("click", () => overlay.remove());
  wireVoteButtons(sheet, d);
  wireOpinions(sheet, d);
  wireTitlePage(sheet, d, {
    openProfile: id => openUserProfile(id),
    openReport: openReportDetail,
  });
  if (devModeActive()) appendTitleDevPanel(sheet, titleId);
}

export async function loadTitlesTab() {
  detailsCache.clear();
  closeVoteNote();
  const root = $("#titles-body");
  tabSkeleton(root, dialogSkeletonHtml(3));
  let d;
  try {
    d = await apiGet("/public/seasons");
  } catch (e) {
    root.innerHTML = `<div class="bento-empty">Не удалось загрузить сезоны: ${esc(e.message)}</div>`;
    return false;
  }
  d.seasons = d.seasons || [];
  [rospisTitles] = await Promise.all([loadRospisTitles(), loadPeopleNames()]);
  if (!d.seasons.length) {
    root.innerHTML = `<div class="empty-state"><div class="u-emoji-xl">📅</div>Эфир-сезонов пока нет.
      ${can("titles.create") ? `<div class="u-mt14"><button class="btn primary" id="titles-admin-btn">+ Создать сезон</button></div>` : ""}</div>`;
    root.querySelector("#titles-admin-btn")?.addEventListener("click", () => openSeasonsAdminSheet(() => loadTitlesTab()));
    return;
  }
  if (state.titleSeasonId == null || !d.seasons.some(s => s.id === state.titleSeasonId)) {
    state.titleSeasonId = d.seasons[0].id;
  }
  renderTitlesForSeason(d.seasons);
}

let currentTitles = [];
let rospisTitles = [];
let currentSeasonName = "";
let currentSeasons = [];

const FILTERS = {
  all: { label: "Все", test: () => true },
  work: { label: "В работе", test: t => t.in_work },
  novote: { label: "Без моего голоса", test: t => !t.my_vote },
  like: { label: "Мне нравится", test: t => t.my_vote === 1 },
  dislike: { label: "Не нравится", test: t => t.my_vote === -1 },
};
let titlesFilter = "all";

function seasonSummaryHtml() {
  if (!currentTitles.length) return "";
  const total = currentTitles.length;
  const voted = currentTitles.filter(t => t.my_vote).length;
  const unvoted = total - voted;
  const repTotal = currentTitles.reduce((a, t) => a + (Number(t.reports_total) || 0), 0);
  const repDone = currentTitles.reduce((a, t) => a + Math.min(Number(t.reports_done) || 0, Number(t.reports_total) || 0), 0);
  const allVotes = currentTitles.reduce((a, t) => a + voteActivity(t), 0);
  const repPct = repTotal ? Math.round((repDone / repTotal) * 100) : 0;
  return `<div class="tl-summary">
    ${repTotal ? `<span class="tl-sum-item tl-sum-prog" title="Суммарный прогресс озвучки по сезону">
      <span class="tl-sum-bar"><i style="width:${repPct}%"></i></span>
      <b>${repDone}/${repTotal}</b> серий готово
    </span>` : ""}
    <span class="tl-sum-item"><b>${allVotes}</b> ${votesWord(allVotes)} команды</span>
    ${unvoted > 0
      ? `<button type="button" class="tl-sum-cta${quickVoteMode ? " on" : ""}" data-sum-qv title="Открыть быструю оценку неоценённых тайтлов">${quickVoteMode ? "✓ Оцениваем, осталось" : "⚡ Оценить оставшиеся"} <b>${unvoted}</b></button>`
      : `<span class="tl-sum-item is-done">✓ Вы оценили все ${total}</span>`}
  </div>`;
}

function genreCounts() {
  const map = new Map();
  for (const t of currentTitles) {
    const det = detailsCache.get(t.id);
    if (!det || !Array.isArray(det.genres)) continue;
    for (const g of det.genres) map.set(g, (map.get(g) || 0) + 1);
  }
  return [...map.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "ru"));
}

function syncGenreSelect(wrap) {
  const sel = wrap.querySelector("[data-titles-genre-select]");
  if (!sel) return;
  const list = genreCounts();
  sel.hidden = !list.length;
  if (!list.length) return;
  const html = `<option value="">Все жанры</option>${list.map(([g, n]) => `<option value="${esc(g)}">${esc(g)} (${n})</option>`).join("")}`;
  if (sel.innerHTML !== html) sel.innerHTML = html;
  sel.value = titlesGenre;
}

function toolbarHtml() {
  const chips = Object.entries(FILTERS).map(([key, f]) => {
    const n = currentTitles.filter(f.test).length;
    return `<button type="button" class="tl-filter${titlesFilter === key ? " on" : ""}" data-titles-filter="${key}">${f.label}<span>${n}</span></button>`;
  }).join("");
  const sorts = [
    ["rank", "по рейтингу"],
    ["votes", "по голосам"],
    ["approval", "по одобрению"],
    ["roles", "по ролям"],
    ["dub", "по озвучке"],
    ["name", "по названию"],
  ];
  const genres = genreCounts();
  return `
    <div class="tl-toolbar">
      <label class="board-search tl-search">
        <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="6.5"/><path d="m20 20-4.2-4.2"/></svg>
        <input type="search" data-titles-search placeholder="Название, студия, жанр… (/)" value="${esc(titlesQuery)}" autocomplete="off" aria-label="Поиск тайтла">
      </label>
      <div class="tl-filters">${chips}</div>
      <div class="tl-sort-group">
        <select class="tl-sel" data-titles-genre-select${genres.length ? "" : " hidden"} aria-label="Фильтр по жанру">
          <option value="">Все жанры</option>
          ${genres.map(([g, n]) => `<option value="${esc(g)}"${titlesGenre === g ? " selected" : ""}>${esc(g)} (${n})</option>`).join("")}
        </select>
        <select class="tl-sel" data-titles-sort-select aria-label="Сортировка">${sorts.map(([k, l]) => `<option value="${k}"${tableSort === k ? " selected" : ""}>${l}</option>`).join("")}</select>
        <button type="button" class="tl-dir-btn" data-titles-dir title="${sortDir === "asc" ? "По возрастанию" : "По убыванию"}" aria-label="Направление сортировки">${sortDir === "asc" ? "↑" : "↓"}</button>
      </div>
    </div>`;
}

let titlesQuery = "";
let gridSeen = false;

function matchesQuery(t) {
  const det = detailsCache.get(t.id);
  if (titlesGenre && (!det || !Array.isArray(det.genres) || !det.genres.includes(titlesGenre))) return false;
  const q = titlesQuery.trim().toLowerCase().split("ё").join("е");
  if (!q) return true;
  const fields = [t.name, det && det.name_original, det && det.studio, ...(det && Array.isArray(det.genres) ? det.genres : [])];
  return fields.some(s => String(s || "").toLowerCase().split("ё").join("е").includes(q));
}

function visibleTitles() {
  const f = FILTERS[titlesFilter] || FILTERS.all;
  return currentTitles.filter(t => f.test(t) && matchesQuery(t)).sort(compareTitles);
}

let stage = null;
let stageSeq = 0;

function emptyFilterText() {
  if (titlesQuery.trim()) return `По запросу «${titlesQuery.trim()}» тайтлов нет.`;
  if (titlesGenre) return `В жанре «${titlesGenre}» тайтлов под этот фильтр нет.`;
  return "Под этот фильтр тайтлов нет.";
}

function addNewEpisodeButton() {
  const host = $("#titles-body .page-header-actions");
  if (!host || !rospisTitles.length || host.querySelector("[data-new-episode]")) return;
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "btn primary";
  btn.dataset.newEpisode = "";
  btn.textContent = "＋ Новая серия";
  btn.addEventListener("click", () => openNewEpisodeSheet(rospisTitles));
  host.prepend(btn);
}

function channelOf(t) {
  const det = detailsCache.get(t.id) || {}, total = Number(t.reports_total) || 0;
  const eps = episodesText(det);
  return {
    id: t.id, name: t.name, likes: t.likes, dislikes: t.dislikes, my_vote: t.my_vote,
    total, done: Math.min(Number(t.reports_done) || 0, total),
    epsText: eps && `${eps} эп.`, studio: det.studio || "", next: det.next_episode_at, nextN: det.next_episode,
    poster: [titleArt(t.id, "poster", 480), imgProxy(t.poster_url)], banner: [titleArt(t.id, "banner", 960)],
  };
}

const byRank = () => currentTitles.slice().sort(TABLE_SORTS.rank);

function stageVoteHtml(t) {
  return `<button type="button" class="lk${t.my_vote === 1 ? " on-like" : ""}" data-vote-title="${t.id}" data-vote-choice="1">${LIKE_ICON}Нравится <span>${t.likes}</span></button>
    <button type="button" class="dk${t.my_vote === -1 ? " on-dislike" : ""}" data-vote-title="${t.id}" data-vote-choice="-1" title="Не нравится" aria-label="Не нравится">${DISLIKE_ICON}<span>${t.dislikes}</span></button>`;
}

async function renderStage(wrap) {
  const seq = titlesRequestSeq, run = ++stageSeq, ids = byRank().map(t => t.id), find = id => currentTitles.find(t => t.id === id);
  const order = () => ids.map(find).filter(Boolean).map(channelOf), stale = () => seq !== titlesRequestSeq || run !== stageSeq || !wrap.isConnected;
  const fullTitles = new Map();
  const fullTitle = id => {
    if (!fullTitles.has(id)) {
      const p = apiGet(`/public/titles/${id}`);
      p.catch(() => fullTitles.delete(id));
      fullTitles.set(id, p);
    }
    return fullTitles.get(id);
  };
  addNewEpisodeButton();
  await fetchTitleDetails(ids);
  if (stale()) return;
  if (stage && stage.key === ids.join() && !stage.stale) {
    stage.show(wrap);
    stage.update(order());
    return;
  }
  stage?.destroy();
  stage = null;
  try {
    const { mountNight } = await import("./night/night.js");
    if (stale()) return;
    const made = await mountNight(wrap, {
      titles: order,
      seasons: () => currentSeasons.map(s => ({ id: s.id, name: s.name, on: s.id === state.titleSeasonId })),
      pickSeason: id => { state.titleSeasonId = id; renderTitlesForSeason(currentSeasons); },
      rankOf: t => byRank().findIndex(x => x.id === t.id) + 1,
      isLeader: t => t.id === leaderOf(currentTitles),
      details: async t => adaptDetails(t, await fullTitle(t.id), { art: imgProxy(find(t.id)?.poster_url), image: imgProxy }),
      voteHtml: t => stageVoteHtml(find(t.id) || t),
      takeHtml: t => takeButtonHtml(find(t.id) || t, true),
      wire: root => wireVoteButtons(root),
      openPage: t => openTitleDetail(t.id),
      watch: async t => {
        try {
          const d = await fullTitle(t.id);
          if (!d.shiki_id) { toast("Для этого тайтла плеер пока недоступен", "error"); return; }
          const { openAnimePlayer } = await import("./player-anime.js");
          openAnimePlayer({ shikiId: d.shiki_id, name: d.name || t.name, pick: true });
        } catch (e) {
          toast(`Не удалось открыть плеер: ${e.message}`, "error");
        }
      },
      sfx: playSfx,
      radio: lofiRadio,
      onFocus: on => $("#titles-body").classList.toggle("night-zoom", on),
      onStale: () => { const grid = $("#titles-grid"); if (grid && getView() === "stage") renderStage(grid); },
      onDestroy: () => { if (stage === made) stage = null; },
    });
    if (!made) return;
    if (stale()) { made.destroy(); return; }
    stage = Object.assign(made, { key: ids.join() });
  } catch (e) {
    if (stale()) return;
    toast(`Эфир не запустился: ${e.message}`, "error");
    setView("grid");
    renderTitlesForSeason(currentSeasons);
  }
}

function updateSummaryBar(wrap) {
  const host = $("#titles-body [data-tl-summary]");
  if (!host) return;
  host.innerHTML = seasonSummaryHtml();
  host.querySelector("[data-sum-qv]")?.addEventListener("click", () => {
    quickVoteMode = !quickVoteMode;
    heroCollapsed = false;
    const pool = heroList(currentTitles);
    if (pool.length) spotlightId = pool[0].id;
    renderTitlesDynamic(wrap);
  });
}

function syncToolbarState(wrap) {
  wrap.querySelectorAll("[data-titles-filter]").forEach(btn => {
    const key = btn.dataset.titlesFilter;
    const f = FILTERS[key];
    btn.classList.toggle("on", titlesFilter === key);
    const sp = btn.querySelector("span");
    if (sp && f) sp.textContent = String(currentTitles.filter(f.test).length);
  });
  const sel = wrap.querySelector("[data-titles-sort-select]");
  if (sel) sel.value = tableSort;
  const dirBtn = wrap.querySelector("[data-titles-dir]");
  if (dirBtn) {
    dirBtn.textContent = sortDir === "asc" ? "↑" : "↓";
    dirBtn.title = sortDir === "asc" ? "По возрастанию" : "По убыванию";
  }
  syncGenreSelect(wrap);
}

function renderTitlesDynamic(wrap) {
  const heroHost = wrap.querySelector("[data-tl-hero]");
  const bodyHost = wrap.querySelector("[data-tl-body]");
  if (!heroHost || !bodyHost) { renderTitlesBody(wrap); return; }
  const view = getView();
  updateSummaryBar(wrap);
  syncToolbarState(wrap);
  heroHost.innerHTML = voteHeroHtml(currentTitles, currentSeasonName);
  wireHero(wrap, currentTitles, currentSeasonName);
  const shown = visibleTitles();
  const ranked = currentTitles.slice().sort(TABLE_SORTS.rank);
  const rankOf = new Map(ranked.map((t, i) => [t.id, i + 1]));
  const leader = leaderOf(currentTitles);
  const addCard = can("titles.create")
    ? `<button type="button" class="af-add" data-af-add><b>＋</b><span>Добавить тайтл</span><em>сезоны и тайтлы в «Управлении»</em></button>` : "";
  const activeFilterPill = (titlesQuery.trim() || titlesGenre || titlesFilter !== "all")
    ? `<div class="tl-active-bar"><span>Показано <b>${shown.length}</b> из ${currentTitles.length}</span>${titlesGenre ? `<button type="button" class="tl-active-chip" data-clear-genre>${esc(titlesGenre)} ✕</button>` : ""}<button type="button" class="tl-clear-all" data-clear-filters>Сбросить</button></div>`
    : "";
  const empty = `<div class="tl-empty">${esc(emptyFilterText())}<div style="margin-top:10px;"><button type="button" class="btn sm" data-clear-filters>Сбросить фильтры</button></div></div>`;
  bodyHost.innerHTML = activeFilterPill + (!shown.length ? empty : view === "table"
    ? titlesTableHtml(shown)
    : `<div class="af-grid${gridSeen ? "" : " fresh"}">${shown.map(t => voteCardHtml(t, rankOf.get(t.id), t.id === leader, shown.filter(x => x.in_work).length * 2 <= shown.length)).join("")}${addCard}</div>`);
  bodyHost.querySelector("[data-af-add]")?.addEventListener("click", () => openSeasonsAdminSheet(() => loadTitlesTab()));
  bodyHost.querySelectorAll("[data-clear-genre]").forEach(b => b.addEventListener("click", () => {
    titlesGenre = "";
    renderTitlesDynamic(wrap);
  }));
  bodyHost.querySelectorAll("[data-clear-filters]").forEach(b => b.addEventListener("click", () => {
    titlesFilter = "all";
    titlesGenre = "";
    titlesQuery = "";
    savePrefs();
    const inp = wrap.querySelector("[data-titles-search]");
    if (inp) inp.value = "";
    renderTitlesDynamic(wrap);
  }));
  bodyHost.querySelectorAll("[data-pick-genre]").forEach(b => b.addEventListener("click", e => {
    e.stopPropagation();
    const g = b.dataset.pickGenre;
    titlesGenre = titlesGenre === g ? "" : g;
    renderTitlesDynamic(wrap);
  }));
  bodyHost.querySelectorAll("[data-pick-studio]").forEach(b => b.addEventListener("click", e => {
    e.stopPropagation();
    titlesQuery = b.dataset.pickStudio;
    const inp = wrap.querySelector("[data-titles-search]");
    if (inp) inp.value = titlesQuery;
    renderTitlesDynamic(wrap);
  }));
  bodyHost.querySelectorAll("[data-titles-sort]").forEach(th => {
    th.addEventListener("click", () => {
      const k = th.dataset.titlesSort;
      if (tableSort === k) sortDir = sortDir === "desc" ? "asc" : "desc";
      else { tableSort = k; sortDir = k === "name" ? "asc" : "desc"; }
      savePrefs();
      renderTitlesDynamic(wrap);
    });
  });
  gridSeen = true;
  const fresh = bodyHost.querySelector(".af-grid.fresh");
  if (fresh) setTimeout(() => fresh.classList.remove("fresh"), 1100);
  wireVoteButtons(bodyHost);
  wireMirrors(bodyHost);
  loadAvatars(bodyHost);
}

function attachTitleKeys(wrap) {
  detachTitleKeys?.();
  const ctl = new AbortController();
  detachTitleKeys = () => ctl.abort();
  document.addEventListener("keydown", ev => {
    if (!wrap.isConnected || getView() === "stage") return;
    const panel = wrap.closest(".tab-panel");
    if (panel && !panel.classList.contains("active")) return;
    if (document.querySelector(".overlay")) return;
    const inField = !!ev.target.closest?.("input, textarea, select, [contenteditable]");
    if (ev.key === "Escape" && (titlesQuery.trim() || titlesGenre)) {
      ev.preventDefault();
      titlesQuery = "";
      titlesGenre = "";
      const inp = wrap.querySelector("[data-titles-search]");
      if (inp) { inp.value = ""; inp.blur(); }
      renderTitlesDynamic(wrap);
      return;
    }
    if (inField || ev.ctrlKey || ev.altKey || ev.metaKey) return;
    if (ev.key === "/") {
      const inp = wrap.querySelector("[data-titles-search]");
      if (inp) { ev.preventDefault(); inp.focus(); inp.select(); }
      return;
    }
    if (ev.key === "ArrowLeft" || ev.key === "ArrowRight") {
      const hero = wrap.querySelector("[data-hero]");
      if (!hero) return;
      ev.preventDefault();
      hero.querySelector(`[data-hero-step="${ev.key === "ArrowLeft" ? -1 : 1}"]`)?.click();
    }
  }, { signal: ctl.signal });
}

function renderTitlesBody(wrap) {
  const view = getView();
  $("#titles-body").classList.toggle("night-on", view === "stage");
  if (view === "stage") {
    detachTitleKeys?.();
    return renderStage(wrap);
  }
  stageSeq++;
  stage?.destroy();
  stage = null;
  $("#titles-body [data-new-episode]")?.remove();
  gridSeen = false;
  wrap.innerHTML = `<div data-tl-hero></div>${toolbarHtml()}<div data-tl-body></div>`;
  if (rospisTitles.length) {
    const bar = document.createElement("div");
    bar.style.cssText = "margin:0 0 12px;";
    bar.innerHTML = `<button class="btn primary" type="button">＋ Новая серия</button>`;
    bar.querySelector("button").addEventListener("click", () => openNewEpisodeSheet(rospisTitles));
    wrap.prepend(bar);
  }
  wrap.querySelectorAll("[data-titles-filter]").forEach(btn => {
    btn.addEventListener("click", () => {
      titlesFilter = btn.dataset.titlesFilter;
      savePrefs();
      renderTitlesDynamic(wrap);
    });
  });
  wrap.querySelector("[data-titles-genre-select]")?.addEventListener("change", e => {
    titlesGenre = e.target.value;
    renderTitlesDynamic(wrap);
  });
  wrap.querySelector("[data-titles-sort-select]")?.addEventListener("change", e => {
    tableSort = e.target.value;
    sortDir = tableSort === "name" ? "asc" : "desc";
    savePrefs();
    renderTitlesDynamic(wrap);
  });
  wrap.querySelector("[data-titles-dir]")?.addEventListener("click", () => {
    sortDir = sortDir === "desc" ? "asc" : "desc";
    savePrefs();
    renderTitlesDynamic(wrap);
  });
  const search = wrap.querySelector("[data-titles-search]");
  if (search) {
    let timer = null;
    const searchSeq = titlesRequestSeq;
    search.addEventListener("input", () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (!search.isConnected || searchSeq !== titlesRequestSeq) return;
        titlesQuery = search.value;
        renderTitlesDynamic(wrap);
      }, 120);
    });
  }
  renderTitlesDynamic(wrap);
  attachTitleKeys(wrap);
  const seq = titlesRequestSeq;
  const heroIds = [heroTitle(currentTitles)].filter(Boolean).map(t => t.id);
  loadDetails([...heroIds, ...currentTitles.map(t => t.id).filter(id => !heroIds.includes(id))], (id, det) => {
    if (seq !== titlesRequestSeq || !wrap.isConnected) return;
    const row = wrap.querySelector(`[data-title-row="${id}"]`);
    if (row) {
      row.querySelectorAll(".tt-kind, .tt-num, .tt-studio, .tt-genres").forEach(td => td.remove());
      row.querySelector(".tt-main").insertAdjacentHTML("afterend", detailCellsHtml(det));
      const orig = row.querySelector(".tt-original");
      if (orig && det && det.name_original) orig.textContent = det.name_original;
      row.querySelectorAll("[data-pick-genre]").forEach(b => b.addEventListener("click", e => {
        e.stopPropagation();
        const g = b.dataset.pickGenre;
        titlesGenre = titlesGenre === g ? "" : g;
        renderTitlesDynamic(wrap);
      }));
      row.querySelectorAll("[data-pick-studio]").forEach(b => b.addEventListener("click", e => {
        e.stopPropagation();
        titlesQuery = b.dataset.pickStudio;
        const inp = wrap.querySelector("[data-titles-search]");
        if (inp) inp.value = titlesQuery;
        renderTitlesDynamic(wrap);
      }));
    }
    const meta = wrap.querySelector(`[data-card-meta="${id}"]`);
    if (meta) meta.textContent = cardMetaText(det);
    syncGenreSelect(wrap);
    const hero = wrap.querySelector("[data-hero]");
    if (hero && hero._refresh) hero._refresh(id);
  });
}

let titlesRequestSeq = 0;

function renderTitlesForSeason(seasons) {
  currentSeasons = seasons;
  const root = $("#titles-body");
  root.innerHTML = `
    <div class="page-header">
      <div>
        <span class="kd-label">Команда · голосование сезона</span>
        <h1>Тайтлы</h1>
      </div>
      <div class="page-header-actions">
        <div class="seg-toggle" role="group" aria-label="Вид">
          <button type="button" class="seg-btn${getView() === "stage" ? " active" : ""}" data-titles-view="stage" aria-pressed="${getView() === "stage"}">Эфир</button>
          <button type="button" class="seg-btn${getView() === "grid" ? " active" : ""}" data-titles-view="grid" aria-pressed="${getView() === "grid"}">Карточки</button>
          <button type="button" class="seg-btn${getView() === "table" ? " active" : ""}" data-titles-view="table" aria-pressed="${getView() === "table"}">Таблица</button>
        </div>
        <button class="btn" id="titles-admin-btn"${can("titles.create") || can("titles.edit") || can("titles.delete") ? "" : " hidden"}><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19 12a7 7 0 0 0-.1-1.2l2-1.6-2-3.4-2.3 1a7 7 0 0 0-2-1.2L14 3h-4l-.6 2.6a7 7 0 0 0-2 1.2l-2.3-1-2 3.4 2 1.6A7 7 0 0 0 5 12c0 .4 0 .8.1 1.2l-2 1.6 2 3.4 2.3-1a7 7 0 0 0 2 1.2L10 21h4l.6-2.6a7 7 0 0 0 2-1.2l2.3 1 2-3.4-2-1.6c.1-.4.1-.8.1-1.2Z"/></svg>Управление</button>
      </div>
    </div>
    <div class="tl-season-bar">
      <div class="chip-row">
        ${seasons.map(s => `<button class="qchip${s.id === state.titleSeasonId ? " on" : ""}" data-season="${s.id}">${esc(s.name)}</button>`).join("")}
      </div>
      <div data-tl-summary></div>
    </div>
    <div id="titles-grid">${dialogSkeletonHtml(3)}</div>
  `;
  root.querySelectorAll("[data-season]").forEach(btn => {
    btn.addEventListener("click", () => {
      state.titleSeasonId = parseInt(btn.dataset.season, 10);
      renderTitlesForSeason(seasons);
    });
  });
  root.querySelectorAll("[data-titles-view]").forEach(btn => {
    btn.addEventListener("click", () => {
      setView(btn.dataset.titlesView);
      root.querySelectorAll("[data-titles-view]").forEach(b => {
        const on = b === btn;
        b.classList.toggle("active", on);
        b.setAttribute("aria-pressed", String(on));
      });
      const wrap = $("#titles-grid");
      if (wrap && currentTitles.length) renderTitlesBody(wrap);
    });
  });
  root.querySelector("#titles-admin-btn").addEventListener("click", () => {
    openSeasonsAdminSheet(() => loadTitlesTab());
  });

  const seq = ++titlesRequestSeq;
  currentTitles = [];
  currentSeasonName = "";
  const seasonId = state.titleSeasonId;
  Promise.all([apiGet(`/public/seasons/${seasonId}/titles`), loadLate()]).then(([d]) => {
    const wrap = $("#titles-grid");
    if (!wrap || seq !== titlesRequestSeq) return;
    if (!d.titles.length) {
      currentTitles = [];
      currentSeasonName = "";
      root.classList.remove("night-on");
      wrap.innerHTML = `<div class="empty-state"><div class="u-emoji-xl">🎬</div>Тайтлов в этом сезоне пока нет.</div>`;
      return;
    }
    currentTitles = d.titles;
    currentSeasonName = (seasons.find(x => x.id === seasonId) || {}).name || "";
    const prefs = loadPrefs();
    titlesFilter = FILTERS[prefs.filter] ? prefs.filter : "all";
    tableSort = TABLE_SORTS[prefs.sort] ? prefs.sort : "rank";
    sortDir = prefs.dir;
    titlesQuery = "";
    titlesGenre = "";
    spotlightId = null;
    quickVoteMode = false;
    heroCollapsed = false;
    renderTitlesBody(wrap);
  }).catch(e => {
    const wrap = $("#titles-grid");
    if (wrap && seq === titlesRequestSeq) wrap.innerHTML = `<div class="bento-empty">Не удалось загрузить тайтлы: ${esc(e.message)}</div>`;
  });
}
