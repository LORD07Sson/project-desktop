
import { mediaUrl, forceMediaToken, apiGet, apiPost, toast } from "./api.js";
import { voiceSlotHtml, hydrateVoice, openVoicePicker, canCast } from "./voice-sample.js";
import { state } from "./state.js";
import { esc, plural } from "./utils.js";
import { avatarHtml, loadAvatars } from "./profile.js";

export function imgProxy(url) {
  return url ? mediaUrl("/img_proxy", { url }) : "";
}

function screenWidth(cssWidth) {
  return Math.round(cssWidth * Math.min(3, window.devicePixelRatio || 1));
}

export function titleArt(titleId, kind, cssWidth) {
  return titleId ? mediaUrl(`/titles/${titleId}/art/${kind}`, { w: screenWidth(cssWidth) }) : "";
}

export function hdPosterAttrs(titleId, posterUrl, cssWidth) {
  const hd = mediaUrl(`/titles/${titleId}/art/poster`, { w: screenWidth(cssWidth) });
  const fallback = imgProxy(posterUrl);
  if (!hd) return fallback ? `src="${fallback}"` : "";
  return `src="${hd}"${fallback ? ` data-fallback="${fallback}"` : ""}`;
}

document.addEventListener("error", async e => {
  const img = e.target;
  if (!img || img.tagName !== "IMG") return;
  const src = img.getAttribute("src") || "";
  if (src.includes("mtok=") && !img.dataset.tokenRetried) {
    img.dataset.tokenRetried = "1";
    await forceMediaToken();
    if (state.mediaToken) {
      const url = new URL(src);
      url.searchParams.set("mtok", state.mediaToken);
      if (url.toString() !== src) { img.src = url.toString(); return; }
    }
  }
  if (!img.dataset.fallback) return;
  const fallback = img.dataset.fallback;
  delete img.dataset.fallback;
  img.src = fallback;
}, true);

const ROLE_LABELS = { main: "Главная роль", supporting: "Второстепенная", background: "Эпизод" };

function infoRows(det) {
  if (!det) return [];
  const rows = [];
  const add = (label, value) => { if (value) rows.push([label, value]); };
  add("Тип", det.kind_label);
  if (det.episodes_total || det.episodes_aired) {
    add("Эпизоды", det.episodes_aired != null && det.episodes_total
      ? `${det.episodes_aired} из ${det.episodes_total}` : String(det.episodes_total || det.episodes_aired));
  }
  add("Длительность", det.duration_min && `${det.duration_min} мин.`);
  add("Статус", det.status_label);
  if (det.next_episode_at) {
    const at = new Date(det.next_episode_at);
    if (!Number.isNaN(at.getTime())) {
      add("Следующая серия", `${det.next_episode ? `${det.next_episode}-я · ` : ""}${at.toLocaleString("ru-RU", { day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" })}`);
    }
  }
  if (det.aired_on) {
    const d = new Date(det.aired_on);
    add("Выход", Number.isNaN(d.getTime()) ? det.aired_on : d.toLocaleDateString("ru-RU", { day: "numeric", month: "long", year: "numeric" }));
  }
  add("Рейтинг", det.rating_label);
  add("Первоисточник", det.source_label);
  add("Студия", det.studio);
  add("Режиссёр", det.director);
  add("Автор оригинала", det.author);
  return rows;
}

function scoreTile(score) {
  if (score == null) return "";
  const stars = Math.round(score) / 2;
  const star = i => `<i class="tpg-star" style="--fill:${Math.max(0, Math.min(1, stars - i)) * 100}%"></i>`;
  return `
    <div class="tpg-tile tpg-score">
      <span class="tpg-tile-label">Оценка зрителей</span>
      <span class="tpg-tile-value"><b>${score.toFixed(1)}</b><span class="tpg-stars">${[0, 1, 2, 3, 4].map(star).join("")}</span></span>
      <span class="tpg-tile-sub">Shikimori / AniList</span>
    </div>`;
}

function findVoterUser(name) {
  const key = String(name || "").trim().toLowerCase();
  if (!key) return null;
  return (state.users || []).find(u =>
    String(u.name || "").trim().toLowerCase() === key
    || String(u.first_name || "").trim().toLowerCase() === key
    || String(u.username || "").trim().replace(/^@/, "").toLowerCase() === key.replace(/^@/, "")
  ) || null;
}

function voterInitial(name) {
  return String(name || "?").trim().slice(0, 1).toUpperCase() || "?";
}

export function sheetRoleVotesHtml(vr) {
  if (!vr) return "";
  const total = (vr.dub || 0) + (vr.sound || 0) + (vr.subs || 0) + (vr.other || 0);
  if (!total) return "";
  const meta = [
    ["dub", "Даб", "Даббер"],
    ["sound", "Звук", "Звукарь"],
    ["subs", "Саб", "Саббер"],
    ["other", "Без роли", "Без роли"],
  ];
  const parts = meta.map(([k, short, full]) => {
    const n = Number(vr[k]) || 0;
    if (!n && k === "other") return "";
    const list = Array.isArray(vr[`${k}_names`]) ? vr[`${k}_names`] : [];
    const tip = list.length ? `${full}: ${list.join(", ")}` : `${full}: пока никого`;
    return `<span class="vr-pill vr-${k}${n ? "" : " is-zero"}" data-vr-tip="${esc(tip)}">${short} <b>${n}</b></span>`;
  }).filter(Boolean).join("");
  const people = [];
  for (const [k, , roleLabel] of meta) {
    const list = Array.isArray(vr[`${k}_names`]) ? vr[`${k}_names`] : [];
    for (const nm of list) {
      const u = findVoterUser(nm);
      people.push({ name: nm, role: roleLabel, kind: k, id: u && u.telegram_id ? String(u.telegram_id) : "" });
    }
  }
  const bubble = p => `<span class="avatar-bubble"${p.id ? ` data-avatar-for="${esc(p.id)}"` : ""}>${esc(voterInitial(p.name))}</span>`;
  const shown = people.length > 3 ? people.slice(0, 2) : people;
  const more = people.length > 3 ? `<span class="avatar-bubble nt-more">+${people.length - 2}</span>` : "";
  const fan = people.length ? `<div class="nt-fan vr-fan" style="--n:${people.length}">${people.map((p, i) => `
    <div class="nt-fan-row" style="--i:${i}">
      ${bubble(p)}
      <span class="nt-fan-txt"><b>${esc(p.name)}</b><small class="vr-role-${p.kind}">${esc(p.role)}</small></span>
    </div>`).join("")}</div>` : "";
  const stack = people.length ? `<div class="vr-stack">
    <span class="nt-avs">${shown.map(bubble).join("")}${more}</span>
    <span class="vr-stack-lbl">${esc(people.map(p => p.name).join(", "))}</span>
    ${fan}
  </div>` : "";
  return `<div class="vr-row vr-sheet">${parts}</div>${stack}`;
}

function approvalTile(d) {
  const total = d.likes + d.dislikes;
  const pct = total ? Math.round((d.likes / total) * 100) : null;
  return `
    <div class="tpg-tile tpg-card">
      <span class="tpg-tile-label">Одобрение команды</span>
      <span class="tpg-tile-value tpg-score-row"><b>${pct == null ? "—" : `${pct}%`}</b></span>
      <span class="tpg-approval"><i style="width:${pct ?? 0}%"></i></span>
      <span class="tpg-tile-sub tpg-votes"><span class="td-stat-pill like">👍 ${d.likes}</span><span class="td-stat-pill dislike">👎 ${d.dislikes}</span><span>${total ? `${total} ${plural(total, "голос", "голоса", "голосов")}` : "голосов пока нет"}</span></span>
      <div data-tpg-vr>${sheetRoleVotesHtml(d.votes_by_role)}</div>
    </div>`;
}

function episodesTile(det) {
  if (!det || !(det.episodes_total || det.episodes_aired)) return "";
  const aired = det.episodes_aired, total = det.episodes_total;
  const value = aired != null && total ? `${aired}<small> / ${total}</small>` : String(total || aired);
  let sub = det.status_label || "";
  if (det.next_episode_at) {
    const at = new Date(det.next_episode_at);
    if (!Number.isNaN(at.getTime())) sub = `следующая ${at.toLocaleDateString("ru-RU", { day: "numeric", month: "short" })}`;
  }
  return `
    <div class="tpg-tile">
      <span class="tpg-tile-label">Серии</span>
      <span class="tpg-tile-value"><b>${value}</b></span>
      ${aired != null && total ? `<span class="tpg-approval tpg-eps-bar"><i style="width:${Math.round((aired / total) * 100)}%"></i></span>` : ""}
      <span class="tpg-tile-sub">${esc(sub)}</span>
    </div>`;
}

function progressHtml(d) {
  const eps = d.episodes || [];
  const crew = d.crew || [];
  const done = eps.filter(e => e.pct === 100).length;
  return `
    <section class="tpg-section">
      <div class="tpg-section-head"><h3>Ход озвучки</h3>${eps.length ? `<span>${done} из ${eps.length} серий готово</span>` : ""}</div>
      ${eps.length ? `<div class="tpg-eps">${eps.map(e => `
        <div class="tpg-ep${e.pct === 100 ? " done" : ""}" title="${esc(e.label)}: готово ${e.completed} из ${e.total}">
          <span class="tpg-ep-label">${esc(e.label)}</span>
          <span class="tpg-ep-bar"><i style="width:${e.pct}%"></i></span>
          <span class="tpg-ep-val">${e.completed}/${e.total}</span>
        </div>`).join("")}</div>` : `<div class="tpg-empty">Серии ещё не заведены.</div>`}
      ${crew.length ? `<div class="tpg-crew">${crew.map(c => `
        <span class="tpg-crew-chip"${c.telegram_id ? ` data-open-profile="${c.telegram_id}"` : ""}>
          ${avatarHtml(c.telegram_id, c.name, "sm")}<span><b>${esc(c.name || "не назначен")}</b><small>${esc(c.role || "")}</small></span>
        </span>`).join("")}</div>` : ""}
    </section>`;
}

function charactersHtml(chars) {
  if (!chars || !chars.length) return "";
  const order = { main: 0, supporting: 1, background: 2 };
  const list = chars.slice().sort((a, b) => (order[a.role] ?? 3) - (order[b.role] ?? 3));
  const voiced = list.filter(c => c.voiced_by).length;
  return `
    <section class="tpg-section">
      <div class="tpg-section-head"><h3>Персонажи и голоса</h3><span>озвучено ${voiced} из ${list.length}</span></div>
      <div class="tpg-chars">${list.map(c => {
        const img = imgProxy(c.image_url);
        return `
        <div class="tpg-char${c.voiced_by ? " voiced" : ""}" data-tpg-cast="${c.id}">
          ${img ? `<img class="tpg-char-img" src="${img}" alt="" loading="lazy">` : `<span class="tpg-char-img ph"></span>`}
          <div class="tpg-char-body">
            <b class="tpg-char-name">${esc(c.name)}</b>
            <span class="tpg-char-role">${esc(ROLE_LABELS[c.role] || "")}${c.original_va_name ? `${ROLE_LABELS[c.role] ? " · " : ""}яп. ${esc(c.original_va_name)}` : ""}</span>
            ${c.voiced_by
              ? `<span class="tpg-char-voice" data-open-profile="${c.voiced_by.telegram_id}">${avatarHtml(c.voiced_by.telegram_id, c.voiced_by.name, "sm")}${esc(c.voiced_by.name)}</span>${voiceSlotHtml(c.voiced_by.telegram_id, { mini: true })}`
              : `<span class="tpg-char-voice none">голос не назначен</span>`}
          </div>
        </div>`;
      }).join("")}</div>
    </section>`;
}

export function titlePageHtml(d) {
  const det = d.details && !Array.isArray(d.details) ? d.details : null;
  const year = det && det.aired_on ? det.aired_on.slice(0, 4) : "";
  const eyebrow = [d.season_name, det && det.kind_label, year].filter(Boolean);
  const rows = infoRows(det);
  return `
    <div class="tp">
      <header class="tpg-hero">
        <div class="tpg-hero-bg${d.has_banner ? "" : " from-poster"}" data-tpg-banner></div>
        <button class="tpg-close" data-close aria-label="Закрыть"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg></button>
        <div class="tpg-hero-inner">
          <img class="tpg-poster" ${hdPosterAttrs(d.id, d.poster_url, 220)} alt="">
          <div class="tpg-head">
            ${eyebrow.length ? `<div class="tpg-eyebrow">${eyebrow.map(esc).join("<i></i>")}</div>` : ""}
            <h1 class="tpg-name">${esc(d.name)}</h1>
            ${det && det.name_original ? `<div class="tpg-orig">${esc(det.name_original)}</div>` : ""}
            ${det && det.genres && det.genres.length ? `<div class="tpg-genres">${det.genres.map(g => `<span>${esc(g)}</span>`).join("")}</div>` : ""}
            <div class="tpg-tiles">
              ${scoreTile(det && det.score)}
              ${approvalTile(d)}
              ${episodesTile(det)}
            </div>
            <div class="td-vote-cta tpg-actions">
              ${d.shiki_id ? `<button class="tpg-watch" data-tpg-watch><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5v13l10.5-6.5z"/></svg>Смотреть</button>` : ""}
              <button class="${d.my_vote === 1 ? "on-like" : ""}" data-vote-title="${d.id}" data-vote-choice="1">👍 Нравится</button>
              <button class="${d.my_vote === -1 ? "on-dislike" : ""}" data-vote-title="${d.id}" data-vote-choice="-1">👎 Не нравится</button>
              <button class="tpg-upscale" data-tpg-upscale title="Увеличить обложку или баннер ×4 нейросетью">✨ Апскейл</button>
            </div>
          </div>
        </div>
      </header>
      <div class="tpg-body">
        <div class="tpg-content">
          ${det && det.description ? `
          <section class="tpg-section">
            <div class="tpg-section-head"><h3>Описание</h3></div>
            <p class="tpg-desc clamped" data-tpg-desc>${esc(det.description)}</p>
            <button class="tpg-more" data-tpg-more hidden>Показать полностью</button>
          </section>` : ""}
          ${progressHtml(d)}
          ${charactersHtml(d.characters)}
        </div>
        <aside class="tpg-aside">
          <div class="tpg-info-card">
            <h3>Информация</h3>
            ${rows.length ? `<dl class="tpg-info">${rows.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join("")}</dl>` : `<div class="tpg-empty">Тайтл не привязан к Shikimori/AniList или сайт недоступен.</div>`}
          </div>
        </aside>
      </div>
    </div>`;
}

export function wireTitlePage(root, d, { openProfile } = {}) {
  const banner = root.querySelector("[data-tpg-banner]");
  if (banner) {
    const setBg = src => { banner.style.backgroundImage = `url("${src}")`; banner.classList.add("ready"); };
    const fallback = imgProxy(d.poster_url);
    const src = d.has_banner ? mediaUrl(`/titles/${d.id}/art/banner`, { w: screenWidth(root.clientWidth || 1080) }) : "";
    if (src) {
      const img = new Image();
      img.onload = () => setBg(src);
      img.onerror = () => { banner.classList.add("from-poster"); if (fallback) setBg(fallback); };
      img.src = src;
    } else if (fallback) {
      setBg(fallback);
    }
  }
  root.querySelector("[data-tpg-watch]")?.addEventListener("click", async () => {
    const { openAnimePlayer } = await import("./player-anime.js");
    openAnimePlayer({ shikiId: d.shiki_id, name: d.name });
  });
  const desc = root.querySelector("[data-tpg-desc]");
  const more = root.querySelector("[data-tpg-more]");
  if (desc && more) {
    requestAnimationFrame(() => {
      const clamped = desc.clientHeight;
      desc.classList.remove("clamped");
      if (desc.clientHeight > clamped + 4) {
        desc.classList.add("clamped");
        more.hidden = false;
      }
    });
    more.addEventListener("click", () => {
      const open = desc.classList.toggle("clamped");
      more.textContent = open ? "Показать полностью" : "Свернуть";
    });
  }
  root.querySelector("[data-tpg-upscale]")?.addEventListener("click", () => import("./upscale-ui.js").then(m => m.openUpscale(d)));
  loadAvatars(root);
  hydrateVoice(root);
  if (openProfile) {
    root.querySelectorAll("[data-open-profile]").forEach(el => el.addEventListener("click", e => { e.stopPropagation(); openProfile(Number(el.dataset.openProfile)); }));
  }
  wireCasting(root, d, openProfile);
}

// Admins cast right from the title page: click a character → pick a person while listening to voice samples.
async function wireCasting(root, d, openProfile) {
  if (!await canCast()) return;
  root.querySelectorAll("[data-tpg-cast]").forEach(card => {
    card.classList.add("pickable");
    card.setAttribute("role", "button");
    card.setAttribute("tabindex", "0");
    card.title = "Выбрать, кто озвучит, — с прослушиванием голосов";
    const none = card.querySelector(".tpg-char-voice.none");
    if (none) none.textContent = "назначить голос";
    const open = async () => {
      const ch = (d.characters || []).find(c => String(c.id) === card.dataset.tpgCast);
      if (!ch) return;
      let users = [];
      try { users = (await apiGet("/assignable-users")).users || []; } catch (e) { toast(`Не удалось загрузить людей: ${e.message}`, "error"); return; }
      openVoicePicker({
        users, selectedId: ch.voiced_by ? String(ch.voiced_by.telegram_id) : "", title: `Кто озвучит: ${ch.name}`,
        onPick: async id => {
          try {
            await apiPost(`/titles/${d.id}/characters/${ch.id}/voice`, { telegram_id: id ? Number(id) : null });
            const u = users.find(x => String(x.telegram_id) === String(id));
            ch.voiced_by = u ? { telegram_id: u.telegram_id, name: u.name || u.username || "" } : null;
            const tpl = document.createElement("div");
            tpl.innerHTML = charactersHtml(d.characters);
            const section = card.closest(".tpg-section");
            const fresh = tpl.firstElementChild;
            section.replaceWith(fresh);
            loadAvatars(fresh);
            hydrateVoice(fresh);
            if (openProfile) fresh.querySelectorAll("[data-open-profile]").forEach(el => el.addEventListener("click", e => { e.stopPropagation(); openProfile(Number(el.dataset.openProfile)); }));
            wireCasting(fresh, d, openProfile);
            toast(u ? `${ch.name}: ${u.name || u.username}` : `${ch.name}: голос снят`);
          } catch (e) { toast(`Не удалось назначить: ${e.message}`, "error"); }
        },
      });
    };
    card.addEventListener("click", open);
    card.addEventListener("keydown", e => { if (e.key === "Enter") { e.preventDefault(); open(); } });
  });
}
