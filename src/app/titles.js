
import { state, can } from "./state.js";
import { apiGet, apiPost, openSheet, toast, dialogSkeletonHtml, tabSkeleton } from "./api.js";
import { $, esc } from "./utils.js";
import { devModeActive, appendTitleDevPanel } from "./devmode.js";
import { openSeasonsAdminSheet } from "./titles-admin.js";
import { clearTitleHoverCache } from "./title-hover.js";
import { imgProxy, hdPosterAttrs, titleArt, titlePageHtml, wireTitlePage, sheetRoleVotesHtml } from "./title-page.js";
import { loadAvatars, openUserProfile } from "./profile.js";
import { openTakeWork } from "./take-work.js";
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
function setView(v) {
  try { localStorage.setItem(viewKey(), v); } catch (_) { }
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

function cardMetaText(det) {
  if (!det) return "";
  return [det.kind_label, episodesText(det) && `${episodesText(det)} эп.`, det.studio].filter(Boolean).join(" · ");
}

const LIKE_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 11v9H4v-9zM7 11l4-7c1.5 0 2.5 1 2.2 2.6L12.6 10H19a2 2 0 0 1 2 2.3l-1.2 6A2 2 0 0 1 17.8 20H7"/></svg>';
const DISLIKE_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M17 13V4h3v9zM17 13l-4 7c-1.5 0-2.5-1-2.2-2.6l.6-3.4H5a2 2 0 0 1-2-2.3l1.2-6A2 2 0 0 1 6.2 4H17"/></svg>';

const ROLE_META = [
  ["dub", "Даб", "Дабберы"],
  ["sound", "Звук", "Звукари"],
  ["subs", "Саб", "Сабберы"],
  ["other", "Без роли", "Без роли"],
];

export function roleVotesHtml(vr, mode = "card") {
  const data = vr || {};
  const total = (data.dub || 0) + (data.sound || 0) + (data.subs || 0) + (data.other || 0);
  if (!total) return mode === "table" ? `<span class="tt-dim">—</span>` : "";
  const items = ROLE_META.map(([k, short, full]) => {
    const n = Number(data[k]) || 0;
    if (!n && (mode === "card" || k === "other")) return "";
    const list = Array.isArray(data[`${k}_names`]) ? data[`${k}_names`] : [];
    const tip = list.length ? `${full}: ${list.join(", ")}` : `${full}: пока никого`;
    return `<span class="vr-pill vr-${k}${n ? "" : " is-zero"}" data-vr-tip="${esc(tip)}">${short} <b>${n}</b></span>`;
  }).filter(Boolean).join("");
  if (mode === "sheet") {
    const lines = ROLE_META.map(([k, , full]) => {
      const list = Array.isArray(data[`${k}_names`]) ? data[`${k}_names`] : [];
      if (!list.length) return "";
      return `<div class="vr-line vr-${k}"><span>${full}:</span> <b>${esc(list.join(", "))}</b></div>`;
    }).filter(Boolean).join("");
    return `${items ? `<div class="vr-row vr-sheet">${items}</div>` : ""}${lines ? `<div class="vr-who">${lines}</div>` : ""}`;
  }
  return items ? `<div class="vr-row vr-${mode}">${items}</div>` : "";
}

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

function detailCellsHtml(det) {
  const loading = det === undefined;
  const dash = loading ? `<span class="tt-loading"></span>` : `<span class="tt-dim">—</span>`;
  const kind = det && [det.kind_label, det.status_label].filter(Boolean);
  const genres = det && det.genres && det.genres.length ? det.genres : null;
  return `
    <td class="tt-kind">${kind && kind.length ? `${esc(kind[0])}${kind[1] ? `<span class="tt-sub">${esc(kind[1])}</span>` : ""}` : dash}</td>
    <td class="tt-num">${det && episodesText(det) ? esc(episodesText(det)) : dash}</td>
    <td class="tt-studio">${det && det.studio ? esc(det.studio) : dash}</td>
    <td class="tt-genres">${genres ? genres.slice(0, 3).map(g => `<span class="tt-genre">${esc(g)}</span>`).join("") + (genres.length > 3 ? `<span class="tt-dim">+${genres.length - 3}</span>` : "") : dash}</td>`;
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
  const segs = total <= 26
    ? `<span class="tl-prog-seg">${Array.from({ length: total }, (_, i) => `<i${i < done ? ` class="on"` : ""}></i>`).join("")}</span>`
    : `<span class="tl-prog-bar"><i style="width:${Math.round(done / total * 100)}%"></i></span>`;
  return `<div class="${cls}" title="Готово ${done} из ${total} ${seriesWord(total)} в работе у команды">${segs}<small><b>${done}/${total}</b> ${done === total ? "всё готово" : "готово"}</small></div>`;
}

function approvalCellHtml(t) {
  const pct = approvalPct(t);
  return `
    <div class="tt-approval">
      <div class="tt-approval-track"><i style="width:${pct ?? 0}%;"></i></div>
      <span class="tt-approval-val">${pct == null ? "нет голосов" : `${pct}% · ${voteActivity(t)}`}</span>
    </div>`;
}

function titleRowHtml(t, rank) {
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
      <td class="tt-dub">${dubProgressHtml(t, "tt-prog") || `<span class="tt-dim">—</span>`}</td>
      <td class="tt-roles-cell">${roleVotesHtml(t.votes_by_role, "table")}</td>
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
  const rows = titles.slice().sort(TABLE_SORTS[tableSort] || TABLE_SORTS.rank);
  const th = (key, label, cls = "") => key
    ? `<th class="${cls}${tableSort === key ? " sorted" : ""}" data-titles-sort="${key}">${label}</th>`
    : `<th class="${cls}">${label}</th>`;
  return `
    <div class="tt-wrap">
      <table class="tt-table">
        <thead><tr>
          ${th("rank", "#", "tt-rank")}${th("name", "Тайтл")}${th(null, "Формат")}${th(null, "Эп.", "tt-num")}
          ${th(null, "Студия")}${th(null, "Жанры")}${th("dub", "Озвучка")}${th("roles", "По ролям")}${th("approval", "Одобрение")}${th("votes", "Голос")}
        </tr></thead>
        <tbody>${rows.map(t => titleRowHtml(t, rankOf.get(t.id))).join("")}</tbody>
      </table>
    </div>`;
}

const HERO_ICONS = {
  play: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2.5"/><path d="M10 9.3v5.4l4.6-2.7z" fill="currentColor" stroke="none"/></svg>',
  flame: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3c1 3.5 5 5.5 5 10a5 5 0 0 1-10 0c0-2 1-3.5 2-4.5.3 1.5 1 2.5 2 3-.5-3 0-6 1-8.5Z"/></svg>',
  info: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><path d="M12 11v5M12 8h.01"/></svg>',
};

function heroTitle(titles) {
  return titles.slice().sort(TABLE_SORTS.rank)[0] || null;
}

function takeButtonHtml(t, card = false) {
  if (!can("titles.work")) return "";
  return (t.work_taken || t.in_work)
    ? `<button class="btn tl-take on" data-take-title="${t.id}" title="Состав, дедлайн, автосерии">${card ? "⚙ Состав и сроки" : "● В работе"}</button>`
    : `<button class="btn tl-take" data-take-title="${t.id}">⚑ Взять в работу</button>`;
}

function heroEyebrow(t) {
  if (t.in_work) return "● В работе у команды";
  if (!voteActivity(t)) return "Ждёт первых голосов";
  return t.likes > t.dislikes ? "★ Лидер голосования" : "Пока впереди";
}

function myVoteText(t) {
  if (t.my_vote === 1) return "Ваш голос: нравится";
  if (t.my_vote === -1) return "Ваш голос: не то";
  return "Вы ещё не голосовали";
}

function heroBodyHtml(t, seasonName) {
  const det = detailsCache.get(t.id);
  const posterSrc = imgProxy(t.poster_url);
  const pct = approvalPct(t);
  const total = voteActivity(t);
  const meta = [seasonName, det && det.kind_label, det && det.studio, det && det.aired_on && det.aired_on.slice(0, 4)].filter(Boolean);
  const eps = episodesText(det);
  return `
    <div class="tl-spot-bg"${posterSrc ? ` style="background-image:url('${posterSrc}')"` : ""}></div>
    <img class="tl-spot-ban" src="${titleArt(t.id, "banner", 1280)}" alt="">
    ${posterSrc ? `<img class="tl-spot-poster" ${hdPosterAttrs(t.id, t.poster_url, 150)} alt="" data-open-title-detail="${t.id}">` : `<span class="tl-spot-poster tt-poster-ph"></span>`}
    <div class="tl-spot-body">
      <span class="tl-spot-eyebrow">${heroEyebrow(t)}</span>
      <h2 class="tl-spot-name" data-open-title-detail="${t.id}">${esc(t.name)}</h2>
      ${meta.length ? `<div class="tl-spot-meta">${meta.map(esc).join("<i></i>")}</div>` : ""}
      ${det && det.description ? `<p class="tl-spot-desc">${esc(det.description)}</p>` : (det === undefined ? `<p class="tl-spot-desc"><span class="tt-loading"></span></p>` : "")}
      <div class="tl-spot-stats">
        ${eps ? `<span>${HERO_ICONS.play}${esc(eps)} эп.</span>` : ""}
        ${det && det.status_label ? `<span>${HERO_ICONS.flame}${esc(det.status_label)}</span>` : ""}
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
      <div class="tl-spot-big">${pct == null ? "—" : `${pct}%`}<small>${pct == null ? "нет голосов" : "одобрения"}</small></div>
      <div class="tl-spot-bar"><i style="width:${pct ?? 0}%"></i></div>
      <div class="tl-spot-split"><span class="like">👍 ${t.likes} за</span><span class="dislike">👎 ${t.dislikes} против</span></div>
      ${roleVotesHtml(t.votes_by_role, "hero")}
      <div class="tl-spot-mine">${myVoteText(t)}${total ? ` · всего ${total}` : ""}</div>
    </div>`;
}

function wireBanner(hero) {
  hero.querySelector(".tl-spot-ban")?.addEventListener("error", e => e.currentTarget.remove());
}

function voteHeroHtml(titles, seasonName) {
  const t = heroTitle(titles);
  if (!t) return "";
  return `<section class="tl-spot" data-hero data-hero-id="${t.id}">${heroBodyHtml(t, seasonName)}</section>`;
}

function wireHero(wrap, titles, seasonName) {
  const hero = wrap.querySelector("[data-hero]");
  if (!hero) return;
  const redraw = () => {
    const t = titles.find(x => x.id === Number(hero.dataset.heroId));
    if (!t) return;
    hero.innerHTML = heroBodyHtml(t, seasonName);
    wireVoteButtons(hero);
    wireBanner(hero);
  };
  wireBanner(hero);
  hero._refresh = id => { if (Number(hero.dataset.heroId) === id) redraw(); };
}

function votesWord(n) {
  const m10 = n % 10, m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return "голос";
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return "голоса";
  return "голосов";
}

function voteCardHtml(t, rank, isLeader, showWork = true) {
  const posterSrc = imgProxy(t.poster_url);
  const pct = approvalPct(t);
  const total = voteActivity(t);
  // Меньше трёх голосов — процент ещё ничего не значит: полоска приглушена.
  const thin = total < 3;
  const barTitle = total ? `Одобрение ${pct}% · ${total} ${votesWord(total)}${thin ? ", пока мало голосов" : ""}` : "Голосов пока нет";
  return `
    <div class="af-card${isLeader ? " lead" : ""}${t.in_work ? " in-work" : ""}" data-open-title-detail="${t.id}" data-af="${t.id}">
      ${posterSrc ? `<img class="af-poster" ${hdPosterAttrs(t.id, t.poster_url, 320)} alt="" loading="lazy" decoding="async">` : `<div class="af-poster af-poster-ph">🎬</div>`}
      <div class="af-tags">${isLeader ? `<span class="af-tag lead">★ Лидер</span>` : ""}${t.in_work && showWork ? `<span class="af-tag work">● В работе</span>` : ""}${!t.in_work && !showWork ? `<span class="af-tag idle">Не в работе</span>` : ""}</div>
      ${isLeader ? "" : `<span class="af-rank">${rank}</span>`}
      <div class="af-body">
        <h3 class="af-name">${esc(t.name)}</h3>
        <div class="af-meta" data-card-meta="${t.id}">${esc(cardMetaText(detailsCache.get(t.id)))}</div>
        ${dubProgressHtml(t)}
        ${roleVotesHtml(t.votes_by_role, "card")}
        <div class="af-votes${thin ? " thin" : ""}" title="${esc(barTitle)}">
          <span class="af-bar"><i style="width:${pct ?? 0}%"></i></span>
          <div class="vote-actions af-acts">
            <button class="vote-btn${t.my_vote === 1 ? " on-like" : ""}" data-vote-title="${t.id}" data-vote-choice="1" title="Нравится">${LIKE_ICON}<span>${t.likes}</span></button>
            <button class="vote-btn${t.my_vote === -1 ? " on-dislike" : ""}" data-vote-title="${t.id}" data-vote-choice="-1" title="Не нравится">${DISLIKE_ICON}<span>${t.dislikes}</span></button>
          </div>
        </div>
        ${takeButtonHtml(t, true)}
      </div>
    </div>`;
}

function leaderOf(titles) {
  const t = heroTitle(titles);
  return t && voteActivity(t) && t.likes > t.dislikes ? t.id : null;
}

async function castVote(titleId, choice, btn) {
  const group = btn.closest(".vote-actions, .td-vote-cta");
  if (!group) return;
  const pendingHost = btn.closest(".vote-card, .af-card") || group;
  const likeBtn = group.querySelector('[data-vote-choice="1"]');
  const dislikeBtn = group.querySelector('[data-vote-choice="-1"]');
  const already = btn.classList.contains(choice === 1 ? "on-like" : "on-dislike");
  const vote = already ? 0 : choice;

  pendingHost.classList.add("vote-pending");
  try {
    const r = await apiPost(`/public/titles/${titleId}/vote`, { vote });
    likeBtn.classList.toggle("on-like", r.my_vote === 1);
    dislikeBtn.classList.toggle("on-dislike", r.my_vote === -1);
    setCount(likeBtn.querySelector("span"), r.likes);
    setCount(dislikeBtn.querySelector("span"), r.dislikes);
    const t = currentTitles.find(x => x.id === titleId);
    if (t) {
      t.likes = r.likes;
      t.dislikes = r.dislikes;
      t.my_vote = r.my_vote;
      if (r.votes_by_role) t.votes_by_role = r.votes_by_role;
    }
    document.querySelectorAll(`[data-vote-title="${titleId}"]`).forEach(b => {
      if (b === likeBtn || b === dislikeBtn) return;
      const like = b.dataset.voteChoice === "1";
      b.classList.toggle(like ? "on-like" : "on-dislike", r.my_vote === (like ? 1 : -1));
      setCount(b.querySelector("span"), like ? r.likes : r.dislikes);
    });
    const row = document.querySelector(`[data-title-row="${titleId}"]`);
    if (row && t) {
      const ac = row.querySelector(".tt-approval-cell");
      if (ac) ac.innerHTML = approvalCellHtml(t);
      const rc = row.querySelector(".tt-roles-cell");
      if (rc) rc.innerHTML = roleVotesHtml(t.votes_by_role, "table");
    }
    const hero = document.querySelector("#titles-grid [data-hero]");
    if (hero && hero._refresh) hero._refresh(titleId);
    const grid = document.querySelector("#titles-grid");
    if (grid && getView() === "stage") stage?.update(null);
    else if (grid && getView() !== "table") renderTitlesBody(grid);
    const sheet = btn.closest(".sheet");
    if (sheet) {
      setCount(sheet.querySelector(".td-stat-pill.like"), `👍 ${r.likes}`);
      setCount(sheet.querySelector(".td-stat-pill.dislike"), `👎 ${r.dislikes}`);
      const bar = sheet.querySelector(".tpg-approval i");
      const total = r.likes + r.dislikes;
      if (bar) bar.style.width = `${total ? Math.round((r.likes / total) * 100) : 0}%`;
      setCount(bar && bar.closest(".tpg-card").querySelector(".tpg-score-row b"), total ? `${Math.round((r.likes / total) * 100)}%` : "—");
      const vrHost = sheet.querySelector("[data-tpg-vr]");
      if (vrHost && r.votes_by_role) {
        vrHost.innerHTML = sheetRoleVotesHtml(r.votes_by_role);
        loadAvatars(vrHost);
      }
    }
  } catch (e) {
    toast(e.message, "error");
  } finally {
    pendingHost.classList.remove("vote-pending");
  }
}

function setCount(el, value) {
  if (el) el.textContent = value;
}

function wireVoteButtons(root) {
  root.querySelectorAll("[data-vote-title]").forEach(btn => {
    btn.addEventListener("click", e => {
      e.stopPropagation();
      castVote(parseInt(btn.dataset.voteTitle, 10), parseInt(btn.dataset.voteChoice, 10), btn);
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
    d = await apiGet(`/public/titles/${titleId}`);
  } catch (e) {
    sheet.classList.remove("tpg-sheet");
    sheet.innerHTML = `<div style="color:var(--s-stop);">Не удалось загрузить тайтл: ${esc(e.message)}</div><div class="sheet-actions"><button class="btn" data-close>Закрыть</button></div>`;
    sheet.querySelector("[data-close]").addEventListener("click", () => overlay.remove());
    return;
  }
  sheet.innerHTML = titlePageHtml(d);
  sheet.querySelector("[data-close]").addEventListener("click", () => overlay.remove());
  wireVoteButtons(sheet);
  wireTitlePage(sheet, d, {
    openProfile: id => openUserProfile(id),
  });
  if (devModeActive()) appendTitleDevPanel(sheet, titleId);
}

export async function loadTitlesTab() {
  detailsCache.clear();
  clearTitleHoverCache();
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
  rospisTitles = await loadRospisTitles();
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

function toolbarHtml() {
  const chips = Object.entries(FILTERS).map(([key, f]) => {
    const n = currentTitles.filter(f.test).length;
    return `<button type="button" class="tl-filter${titlesFilter === key ? " on" : ""}" data-titles-filter="${key}">${f.label}<span>${n}</span></button>`;
  }).join("");
  const sorts = [["rank", "по рейтингу"], ["votes", "по голосам"], ["approval", "по одобрению"], ["dub", "по озвучке"], ["name", "по названию"]];
  return `
    <div class="tl-toolbar">
      <label class="board-search tl-search">
        <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="6.5"/><path d="m20 20-4.2-4.2"/></svg>
        <input type="search" data-titles-search placeholder="Название или оригинал" value="${esc(titlesQuery)}" autocomplete="off" aria-label="Поиск тайтла">
      </label>
      <div class="tl-filters">${chips}</div>
      <label class="tl-sort">Сортировка
        <select data-titles-sort-select>${sorts.map(([k, l]) => `<option value="${k}"${tableSort === k ? " selected" : ""}>${l}</option>`).join("")}</select>
      </label>
    </div>`;
}

let titlesQuery = "";

function matchesQuery(t) {
  const q = titlesQuery.trim().toLowerCase().split("ё").join("е");
  if (!q) return true;
  const det = detailsCache.get(t.id);
  return [t.name, det && det.name_original].some(s => String(s || "").toLowerCase().split("ё").join("е").includes(q));
}

function visibleTitles() {
  const f = FILTERS[titlesFilter] || FILTERS.all;
  return currentTitles.filter(t => f.test(t) && matchesQuery(t)).sort(TABLE_SORTS[tableSort] || TABLE_SORTS.rank);
}

let stage = null;
let stageSeq = 0;

function emptyFilterText() {
  return titlesQuery.trim() ? `По запросу «${titlesQuery.trim()}» тайтлов нет.` : "Под этот фильтр тайтлов нет.";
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
      details: async t => adaptDetails(t, await apiGet(`/public/titles/${t.id}`), { art: imgProxy(find(t.id)?.poster_url), image: imgProxy }),
      voteHtml: t => stageVoteHtml(find(t.id) || t),
      takeHtml: t => takeButtonHtml(find(t.id) || t, true),
      wire: wireVoteButtons,
      openPage: t => openTitleDetail(t.id),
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

function renderTitlesBody(wrap) {
  const view = getView();
  $("#titles-body").classList.toggle("night-on", view === "stage");
  if (view === "stage") return renderStage(wrap);
  stageSeq++;
  stage?.destroy();
  stage = null;
  $("#titles-body [data-new-episode]")?.remove();
  const shown = visibleTitles();
  const empty = `<div class="tl-empty">${esc(emptyFilterText())}</div>`;
  const ranked = currentTitles.slice().sort(TABLE_SORTS.rank);
  const rankOf = new Map(ranked.map((t, i) => [t.id, i + 1]));
  const leader = leaderOf(currentTitles);
  const addCard = can("titles.create")
    ? `<button type="button" class="af-add" data-af-add><b>＋</b><span>Добавить тайтл</span><em>сезоны и тайтлы в «Управлении»</em></button>` : "";
  wrap.innerHTML = voteHeroHtml(currentTitles, currentSeasonName) + toolbarHtml() + (!shown.length ? empty : view === "table"
    ? titlesTableHtml(shown)
    : `<div class="af-grid">${shown.map(t => voteCardHtml(t, rankOf.get(t.id), t.id === leader, shown.filter(x => x.in_work).length * 2 <= shown.length)).join("")}${addCard}</div>`);
  wrap.querySelector("[data-af-add]")?.addEventListener("click", () => openSeasonsAdminSheet(() => loadTitlesTab()));
  if (rospisTitles.length) {
    const bar = document.createElement("div");
    bar.style.cssText = "margin:0 0 12px;";
    bar.innerHTML = `<button class="btn primary" type="button">＋ Новая серия</button>`;
    bar.querySelector("button").addEventListener("click", () => openNewEpisodeSheet(rospisTitles));
    wrap.prepend(bar);
  }
  wrap.querySelectorAll("[data-titles-filter]").forEach(btn => {
    btn.addEventListener("click", () => { titlesFilter = btn.dataset.titlesFilter; renderTitlesBody(wrap); });
  });
  wrap.querySelector("[data-titles-sort-select]")?.addEventListener("change", e => {
    tableSort = e.target.value;
    renderTitlesBody(wrap);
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
        renderTitlesBody(wrap);
        const again = wrap.querySelector("[data-titles-search]");
        if (again) { again.focus(); again.setSelectionRange(again.value.length, again.value.length); }
      }, 160);
    });
  }
  wireVoteButtons(wrap);
  wireHero(wrap, currentTitles, currentSeasonName);
  wrap.querySelectorAll("[data-titles-sort]").forEach(th => {
    th.addEventListener("click", () => {
      tableSort = th.dataset.titlesSort;
      renderTitlesBody(wrap);
    });
  });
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
    }
    const meta = wrap.querySelector(`[data-card-meta="${id}"]`);
    if (meta) meta.textContent = cardMetaText(det);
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
    <div class="chip-row" style="padding:0 0 14px;">
      ${seasons.map(s => `<button class="qchip${s.id === state.titleSeasonId ? " on" : ""}" data-season="${s.id}">${esc(s.name)}</button>`).join("")}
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
  apiGet(`/public/seasons/${seasonId}/titles`).then(d => {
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
    titlesFilter = "all";
    titlesQuery = "";
    renderTitlesBody(wrap);
  }).catch(e => {
    const wrap = $("#titles-grid");
    if (wrap && seq === titlesRequestSeq) wrap.innerHTML = `<div class="bento-empty">Не удалось загрузить тайтлы: ${esc(e.message)}</div>`;
  });
}
