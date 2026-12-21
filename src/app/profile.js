
import { seriesParts } from "./reports.js";
import { voiceSlotHtml, hydrateVoice } from "./voice-sample.js";
import { state } from "./state.js";
import { fillRemindersCard } from "./reminders.js";
import { fetchPerson, fmtDay, wireWorkSection, fillPauseCard } from "./people.js";
import { loadPeopleNames, personName, actionLabel, cleanDetail } from "./people-names.js";
import { iconHtml } from "./icons.js";
import { apiGet, apiPost, apiDelete, openSheet, toast, dialogSkeletonHtml, mediaUrl, forceMediaToken, tabSkeleton, askConfirm, avatarUrl } from "./api.js";
import { $, esc, isOverdue, relTime, formatWhen, MONTHS_RU, STATUS_COLOR_VAR, BADGE_RARITY_ORDER, pluralColleagues, showContextMenu, plural } from "./utils.js";
import { playDonutIntro, deltaPillHtml } from "./charts.js";
import { rollText } from "./roll-digits.js";
import { devModeActive, devPanelHtml, wireDevPanel } from "./devmode.js";
import { vaultEntryHtml, wireVaultEntry } from "./vault.js";
import { openReportDetail, personalDeadlineDialog } from "./report-detail.js";
import { can } from "./state.js";
import { openRolesSheet } from "./roles.js";
import { openExternal, sendNotification } from "./tauri.js";
import { markMyReportsSeen } from "./notifications.js";
import { wireGraffiti } from "./graffiti.js";
import { imgProxy } from "./title-page.js";
import { openAwardCollection, badgeIconHtml } from "./award-cards.js";
import mascotUrl from "../assets/ayaya-club-ayaya.gif";

export function avatarHtml(telegramId, name, size) {
  const initial = esc((name || "?").trim().charAt(0).toUpperCase() || "?");
  const cls = size === "xl" ? " xl" : (size === "sm" ? " sm" : "");
  return `<span class="avatar${cls}" data-avatar-for="${telegramId || ""}">${initial}</span>`;
}

const AVATAR_OK = new Set();

export function loadAvatars(root) {
  (root || document).querySelectorAll("[data-avatar-for]").forEach(el => {
    const tid = el.getAttribute("data-avatar-for");
    if (!tid || el.getAttribute("data-avatar-loaded")) return;
    const src = avatarUrl(tid);
    if (!src) return;
    el.setAttribute("data-avatar-loaded", "1");
    const img = new Image();
    if (AVATAR_OK.has(src)) { img.src = src; el.innerHTML = ""; el.appendChild(img); return; }
    img.onload = () => { AVATAR_OK.add(src); el.innerHTML = ""; el.appendChild(img); };
    img.onerror = () => {
      if (el.getAttribute("data-avatar-retried")) return;
      el.setAttribute("data-avatar-retried", "1");
      setTimeout(async () => {
        try { await forceMediaToken(); } catch (_) { }
        el.removeAttribute("data-avatar-loaded");
        if (el.isConnected) loadAvatars(el.parentElement || document);
      }, 2500);
    };
    img.src = src;
  });
}
document.addEventListener("media-token-ready", () => loadAvatars(document));

function loadProfileBanner(el, telegramId) {
  if (!el || !telegramId) return;
  const img = new Image();
  img.onload = () => {
    el.style.backgroundImage = `url(${img.src})`;
    el.style.backgroundSize = "cover";
    el.style.backgroundPosition = `50% ${bannerPos(el)}%`;
    el.classList.add("has-img");
    if (el.dataset.editable) wireBannerAdjust(el, img);
  };
  img.onerror = () => {};
  const src = mediaUrl(`/banner/${encodeURIComponent(telegramId)}`);
  if (!src) return;
  img.src = src;
}

function bannerPos(el) {
  const v = Number(el.dataset.pos);
  return Number.isFinite(v) ? Math.min(100, Math.max(0, v)) : 50;
}

function wireBannerAdjust(el, img) {
  if (el.querySelector(".pf-ban-move")) return;
  const btn = document.createElement("button");
  btn.className = "btn sm pf-ban-move";
  btn.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v18M8 7l4-4 4 4M8 17l4 4 4-4"/></svg>Положение`;
  el.append(btn);
  const spare = () => {
    const w = el.clientWidth, h = el.clientHeight;
    return Math.max(0, img.naturalHeight * Math.max(w / img.naturalWidth, h / img.naturalHeight) - h);
  };
  btn.addEventListener("click", e => {
    e.stopPropagation();
    if (spare() < 2) { toast("Картинка целиком помещается в шапку, двигать нечего."); return; }
    const was = bannerPos(el);
    let pos = was;
    const set = v => { pos = Math.min(100, Math.max(0, v)); el.style.backgroundPosition = `50% ${pos}%`; };
    const bar = document.createElement("div");
    bar.className = "pf-ban-bar";
    bar.innerHTML = `<span class="pf-ban-hint">Тяните картинку вверх или вниз</span><button class="btn sm ghost" data-a="cancel">Отмена</button><button class="btn sm primary" data-a="save">Сохранить</button>`;
    el.append(bar);
    el.classList.add("adjust");
    let drag = null;
    const down = ev => {
      if (ev.button !== 0 || ev.target.closest(".pf-ban-bar")) return;
      drag = { y: ev.clientY, pos };
      el.setPointerCapture(ev.pointerId);
      el.classList.add("grabbing");
    };
    const move = ev => { if (!drag) return; const sp = spare(); if (sp) set(drag.pos - (ev.clientY - drag.y) / sp * 100); };
    const up = () => { drag = null; el.classList.remove("grabbing"); };
    const wheel = ev => { ev.preventDefault(); set(pos + Math.sign(ev.deltaY) * 4); };
    el.addEventListener("pointerdown", down);
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
    el.addEventListener("wheel", wheel, { passive: false });
    const done = () => {
      el.removeEventListener("pointerdown", down);
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
      el.removeEventListener("wheel", wheel);
      el.classList.remove("adjust", "grabbing");
      bar.remove();
    };
    bar.querySelector('[data-a="cancel"]').addEventListener("click", ev => { ev.stopPropagation(); set(was); done(); });
    bar.querySelector('[data-a="save"]').addEventListener("click", async ev => {
      ev.stopPropagation();
      const v = Math.round(pos);
      try {
        await apiPost("/me/profile", { banner_pos_y: v });
        el.dataset.pos = String(v);
        set(v);
        done();
        toast("Положение баннера сохранено.");
      } catch (err) {
        toast(`Не удалось сохранить: ${err.message}`, "error");
      }
    });
  });
}

const TENURE_STEPS = [
  { at: 30, tier: "bronze", label: "Бронза", color: "#b0774a" },
  { at: 180, tier: "silver", label: "Серебро", color: "#b9c2cc" },
  { at: 365, tier: "gold", label: "Золото", color: "var(--amber)" },
];

function tenureTier(days) {
  if (days == null) return null;
  for (let i = TENURE_STEPS.length - 1; i >= 0; i--) {
    if (days >= TENURE_STEPS[i].at) return TENURE_STEPS[i].tier;
  }
  return null;
}

function pluralDays(n) {
  const mod10 = n % 10, mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return "день";
  if ([2, 3, 4].includes(mod10) && ![12, 13, 14].includes(mod100)) return "дня";
  return "дней";
}

function tenureProgressHtml(days) {
  if (days == null) return "";
  const nextIdx = TENURE_STEPS.findIndex(st => days < st.at);
  const current = nextIdx === -1 ? TENURE_STEPS[TENURE_STEPS.length - 1] : TENURE_STEPS[nextIdx - 1];
  const next = nextIdx === -1 ? null : TENURE_STEPS[nextIdx];
  const scale = TENURE_STEPS[TENURE_STEPS.length - 1].at;
  const at = n => Math.max(0, Math.min(100, n / scale * 100));
  const pct = at(days);
  const color = current ? current.color : "var(--ink-dim)";
  const title = current ? current.label : "Новичок";
  const left = next ? next.at - days : 0;

  return `
    <div class="tenure">
      <div class="tenure-lbl">
        <span class="tl-main"><b style="color:${color};">${esc(title)}</b> · ${days} ${pluralDays(days)} в команде</span>
        ${next ? `<span>${left} ${pluralDays(left)} до ранга «${esc(next.label)}»</span>` : `<span>высший ранг</span>`}
      </div>
      <div class="tenure-track">
        <i style="width:${pct}%; background:${color};"></i>
        ${TENURE_STEPS.slice(0, -1).map(st => `<b class="tenure-mark${days >= st.at ? " on" : ""}" style="left:${at(st.at)}%;" title="${esc(st.label)} — ${st.at} ${pluralDays(st.at)}"></b>`).join("")}
      </div>
      <div class="tenure-ticks">
        ${TENURE_STEPS.map(st => `<span class="${days >= st.at ? "on" : ""}" style="left:${at(st.at)}%;${days >= st.at ? `color:${st.color};` : ""}" title="${esc(st.label)} — ${st.at} ${pluralDays(st.at)}">${st.at}</span>`).join("")}
      </div>
    </div>`;
}

const roleSvg = d => `<svg class="role-ic" viewBox="0 0 24 24" aria-hidden="true">${d}</svg>`;
function roleMeta(role) {
  const r = (role || "").toLowerCase();
  if (r.includes("актр") || r.includes("актё") || r.includes("дублир") || r.includes("даббер")) return { ic: roleSvg('<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3M9 21h6"/>'), c: "var(--sakura)" };
  if (r.includes("режисс")) return { ic: roleSvg('<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m10 9 5 3-5 3z"/>'), c: "var(--fire)" };
  if (r.includes("звук")) return { ic: roleSvg('<path d="M11 5 6 9H3v6h3l5 4zM15.5 8.5a5 5 0 0 1 0 7M18.5 6a8.5 8.5 0 0 1 0 12"/>'), c: "var(--s-review)" };
  if (r.includes("перевод") || r.includes("роспис")) return { ic: roleSvg('<path d="M4 20h4L19 9l-4-4L4 16v4zM13.5 6.5l4 4"/>'), c: "var(--gold)" };
  if (r.includes("тайпсет") || r.includes("тайминг")) return { ic: roleSvg('<circle cx="12" cy="13" r="8"/><path d="M12 9v4l2.5 1.5M9.5 2.5h5"/>'), c: "var(--ember)" };
  if (r.includes("монтаж")) return { ic: roleSvg('<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 4v16M17 4v16M3 12h18"/>'), c: "var(--sakura)" };
  if (r.includes("дизайн")) return { ic: roleSvg('<path d="M12 3a9 9 0 1 0 0 18 2.5 2.5 0 0 0 0-5h1.5A4.5 4.5 0 0 0 18 11.5C18 6.8 15.3 3 12 3z"/>'), c: "var(--gold)" };
  return { ic: roleSvg('<circle cx="12" cy="8" r="3.5"/><path d="M5 19.5c.8-3.4 3.4-5.2 7-5.2s6.2 1.8 7 5.2"/>'), c: "var(--fire)" };
}

function profileRolesHtml(d, compact = false) {
  const roles = (Array.isArray(d.roles) ? d.roles : (d.role ? [d.role] : []))
    .filter(role => role && role.toLowerCase() !== "user");
  const tags = roles.length
    ? roles.map(role => {
      const meta = roleMeta(role);
      return `<span class="role-tag" style="--tag-c:${meta.c}">${meta.ic}<span>${esc(role)}</span></span>`;
    }).join("")
    : `<span class="role-tag" style="--tag-c:var(--fire)">${roleSvg('<circle cx="12" cy="8" r="3.5"/><path d="M5 19.5c.8-3.4 3.4-5.2 7-5.2s6.2 1.8 7 5.2"/>')}<span>Участник Project</span></span>`;
  const manage = state.isAdmin
    ? `<button class="btn ghost role-manage-btn" data-manage-roles="${esc(String(d.telegram_id))}">${compact ? "Роли" : "Назначить роли"}</button>`
    : "";
  return `<div class="profile-role-list${compact ? " compact" : ""}">${tags}${manage}</div>`;
}

function openProfileRoles(telegramId) {
  openRolesSheet(telegramId);
}

function rankTagHtml(rank) {
  if (!rank || !rank.total || rank.total < 2) return "";
  const dot = `<span class="rank-dot${rank.place <= 3 ? ` r${rank.place}` : ""}">${rank.place}</span>`;
  return `<span class="rank-tag rank-${rank.place <= 3 ? rank.place : "other"}" title="Место в рейтинге студии">${dot} место из ${rank.total}</span>`;
}

function goalRingHtml(pct, over) {
  const r = 30, c = 2 * Math.PI * r;
  return `<svg class="goal-ring" viewBox="0 0 70 70" width="70" height="70">
    <circle class="goal-ring-track" cx="35" cy="35" r="${r}"></circle>
    <circle class="goal-ring-fill${over ? " over" : ""}" cx="35" cy="35" r="${r}"
      stroke-dasharray="${c.toFixed(2)}" stroke-dashoffset="${c.toFixed(2)}"
      data-target-offset="${(c - (pct / 100) * c).toFixed(2)}"></circle>
  </svg>`;
}

let tbTeamSig = "", tbTeamTimer = 0;
const tbTeamLive = () => !!state.token && !$("#titlebar-apps")?.hidden;
export async function loadTitlebarTeam() {
  const el = $("#titlebar-team");
  if (!el) return;
  if (!tbTeamTimer) {
    tbTeamTimer = setInterval(() => { if (tbTeamLive() && document.visibilityState === "visible") loadTitlebarTeam(); }, 60_000); // DevSkim: ignore DS172411
    window.addEventListener("focus", () => { if (tbTeamLive()) loadTitlebarTeam(); });
  }
  try {
    const d = await apiGet("/team");
    const users = d.users || [];
    if (!users.length) { el.hidden = true; return; }
    const on = users.filter(u => u.online);
    const preview = (on.length ? on : users).slice(0, 4);
    const names = on.slice(0, 8).map(u => personName(u.telegram_id, u.name)).join(", ") + (on.length > 8 ? " и др." : "");
    const head = on.length ? `В сети ${on.length} из ${users.length}: ${names}` : `Сейчас никого в сети · ${users.length} ${pluralColleagues(users.length)}`;
    el.title = `${head}\nКлик — вся команда`;
    el.setAttribute("aria-label", `${head}. Клик — вся команда`);
    const sig = `${preview.map(u => `${u.telegram_id}:${u.online ? 1 : 0}`).join(",")}|${on.length}|${users.length}`;
    if (sig !== tbTeamSig) {
      tbTeamSig = sig;
      const stack = preview.map(u => avatarHtml(u.telegram_id, u.name, "sm").replace('class="avatar', `class="avatar${u.online ? " is-on" : ""}`)).join("");
      el.innerHTML = `<span class="stack">${stack}</span><em class="tb-on${on.length ? "" : " is-none"}" aria-hidden="true">${on.length}<i>из ${users.length}</i></em><span class="tt">${users.length} ${pluralColleagues(users.length)}</span>`;
      loadAvatars(el);
    }
    el.hidden = false;
  } catch (_) { }
}
$("#titlebar-team")?.addEventListener("click", openTeamSheet);

function teamTeaserHtml(me) {
  if (!me.team || !me.team.count) return "";
  const stack = me.team.preview.map(u => avatarHtml(u.telegram_id, u.name, "sm")).join("");
  const names = me.team.preview.map(u => u.name).join(", ");
  return `
    <div class="team-teaser" id="team-teaser">
      <span class="stack">${stack}</span>
      <div><div class="tt">${me.team.count} ${pluralColleagues(me.team.count)} по команде</div>
      ${names ? `<div class="tsub">${esc(names)}${me.team.count > me.team.preview.length ? " и др." : ""}</div>` : ""}</div>
      <span class="go">→</span>
    </div>`;
}

function wireProfileCommon(root, telegramId, onReload) {
  loadAvatars(root);
  loadProfileBanner(root.querySelector('[data-role="profile-banner"]'), telegramId);
  hydrateVoice(root);
  playDonutIntro(root);
  root.querySelectorAll(".role-bar-fill").forEach(el => {
    requestAnimationFrame(() => requestAnimationFrame(() => { el.style.width = el.dataset.pct + "%"; }));
  });
  root.querySelectorAll(".goal-ring-fill").forEach(el => {
    requestAnimationFrame(() => requestAnimationFrame(() => { el.style.strokeDashoffset = el.dataset.targetOffset; }));
  });
  root.querySelectorAll("[data-revoke-badge]").forEach(btn => {
    btn.addEventListener("click", async (ev) => {
      ev.stopPropagation();
      if (!await askConfirm("Отозвать эту награду?")) return;
      btn.disabled = true;
      try {
        await apiDelete(`/dev/badge/${btn.dataset.revokeBadge}`);
        toast("Награда отозвана.");
        if (onReload) await onReload();
      } catch (e) {
        toast(`Не удалось отозвать: ${e.message}`, "error");
        btn.disabled = false;
      }
    });
  });
  const teaser = root.querySelector("#team-teaser");
  if (teaser) teaser.addEventListener("click", openTeamSheet);
  root.querySelectorAll("[data-open-awards]").forEach(btn => {
    btn.addEventListener("click", () => openAwardCollection(null, btn.dataset.openAwards || ""));
  });
  // Voiced titles: the poster swings its characters out like a lighter lid; one open at a time.
  const setVr = (card, open) => {
    const lid = card.querySelector(".pf-vr-lid");
    card.querySelector("[data-pf-vr]").setAttribute("aria-expanded", String(open));
    if (open) {
      card.classList.remove("closing");
      card.classList.add("open");
      lid.hidden = false;
      return;
    }
    if (!card.classList.contains("open")) return;
    const done = () => { card.classList.remove("open", "closing"); lid.hidden = true; };
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches || document.documentElement.dataset.motion === "off") { done(); return; }
    card.classList.add("closing");
    lid.addEventListener("animationend", done, { once: true });
  };
  root.querySelectorAll("[data-pf-vr]").forEach(btn => btn.addEventListener("click", () => {
    const card = btn.closest(".pf-vr");
    const open = !card.classList.contains("open") || card.classList.contains("closing");
    root.querySelectorAll(".pf-vr.open").forEach(c => { if (c !== card) setVr(c, false); });
    setVr(card, open);
  }));
}

export async function loadProfile() {
  const root = $("#profile-body");
  tabSkeleton(root, `<div class="skeleton-wrap"><div class="skeleton-row"></div><div class="skeleton-row"></div><div class="skeleton-row"></div></div>`);
  let me;
  try {
    me = await apiGet("/me");
  } catch (e) {
    root.innerHTML = `<div class="bento-empty">Не удалось загрузить профиль: ${esc(e.message)}</div>`;
    return false;
  }
  state.isDeveloper = !!me.is_developer;
  markMyReportsSeen((me.reports || []).map(r => r.public_id));

  const goalSet = me.monthly_goal != null && me.monthly_goal > 0;
  const goalDone = me.completed_month || 0;
  const goalOver = goalSet && goalDone >= me.monthly_goal;
  const goalPct = goalSet ? Math.min(100, Math.round((goalDone / me.monthly_goal) * 100)) : 0;
  const goalCardHtml = goalSet ? `
    <div class="bcell wide goal-card with-ring" id="goal-card">
      <div class="goal-ring-wrap">${goalRingHtml(goalPct, goalOver)}
        <div class="goal-ring-label"><b>${goalDone}</b><span>из ${me.monthly_goal}</span></div>
      </div>
      <div><h3 class="u-mb4">Цель месяца</h3><div class="cap">${goalOver ? "цель выполнена" : `выполнено <b>${goalPct}%</b>`}</div>
      <div class="edit-hint">изменить</div></div>
    </div>
  ` : `
    <div class="bcell wide goal-card" id="goal-card">
      <h3>Цель месяца</h3>
      <div class="goal-hint" id="goal-pace" hidden></div>
      <span class="pff-goal-set"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>Поставить цель</span>
    </div>
  `;

  const kpi = (label, val, sub, o = {}) => `
    <div class="pf-kpi${o.empty ? " empty" : ""}">
      <span class="l">${label}</span>
      <span class="pff-kv"><b${o.empty || o.count == null ? "" : ` data-count="${o.count}" data-dec="${o.dec || 0}" data-suffix="${esc(o.suffix || "")}"`}>${o.empty ? "пока нет" : val}</b>${o.extra || ""}</span>
      <span class="s">${sub}</span>
    </div>`;
  const prevMonth = me.completed_prev_month || 0;
  const monthDelta = prevMonth > 0 ? deltaPillHtml(Math.round((((me.completed_month || 0) - prevMonth) / prevMonth) * 100)) : "";
  const onTimeRing = me.on_time_pct != null
    ? `<svg class="pff-ring" viewBox="0 0 36 36" aria-hidden="true"><circle cx="18" cy="18" r="15"></circle><circle class="f" cx="18" cy="18" r="15" pathLength="100" style="--v:${Math.max(0, Math.min(100, me.on_time_pct))};"></circle></svg>`
    : "";
  // Only tiles that carry data; an empty row (new member, nothing assigned or closed) is skipped.
  const kpis = [
    me.assigned ? kpi("Сейчас на мне", me.assigned, me.overdue ? `<span class="warn">${me.overdue} просрочено</span>` : "всё в сроках", { count: me.assigned }) : "",
    me.completed_total ? kpi("Закрыто", me.completed_total, `${me.completed_week ?? 0} за неделю · ${me.completed_month ?? 0} за месяц`, { count: me.completed_total, extra: `${monthDelta}<span class="pff-spark" data-pff-spark hidden></span>` }) : "",
    me.on_time_pct != null ? kpi("Вовремя", `${me.on_time_pct}%`, "не позже срока", { count: me.on_time_pct, suffix: "%", extra: onTimeRing }) : "",
    me.avg_days != null ? kpi("Средний срок", `${me.avg_days.toFixed(1)} дн.`, "на серию", { count: me.avg_days, dec: 1, suffix: " дн." }) : "",
  ].filter(Boolean);
  const kpiRow = kpis.length ? `<div class="pf-kpis pff-stats pff-rv" style="--kpi-n:${kpis.length};">${kpis.join("")}</div>` : "";

  root.innerHTML = `
    <div class="pf pf-folio">
      <nav class="pff-pill" aria-label="Разделы профиля">
        <span class="pff-pill-ic" aria-hidden="true">${avatarHtml(me.telegram_id, me.display_name || me.name, "sm")}</span>
        ${[["pff-about", "Обо мне"], ["pff-work", "Работа"], ["pff-activity", "Активность"], ["pff-awards", "Награды"]].map(([id, t]) => `<button type="button" data-pff-go="${id}">${t}</button>`).join("")}
        <span class="pff-pct u-invis" aria-hidden="true" title="Сколько страницы пролистано">0%</span>
      </nav>
      <section class="pff-sec" id="pff-about">${folioHeroHtml(me)}</section>
      ${kpiRow}
      <section class="pff-sec pff-rv" id="pff-work">
        <h2 class="pff-h">Работа</h2>
        ${prepHtml(me)}
        ${voicedRolesHtml(me)}
        ${myWorkHtml(me)}
        <div class="pff-two">
          ${goalCardHtml}
          <section class="pf-card pf-tenure"><h3>Стаж в команде</h3>${tenureProgressHtml(me.member_since_days) || `<div class="pf-quiet">стаж появится позже</div>`}</section>
        </div>
      </section>
      <div class="pff-duo">
      <section class="pff-sec pff-rv" id="pff-activity">
        <h2 class="pff-h">Активность</h2>
        <section class="pf-card pff-pulse" id="pulse-card">
          <div class="pf-card-head"><h3>Пульс <span class="n">полгода по дням</span></h3><span class="pff-pulse-sum" id="pulse-sum"></span></div>
          <div id="pulse-body"><div class="pff-heat-skel"></div></div>
        </section>
        <section class="pf-card" id="activity-card">
          <div class="pf-card-head"><h3>Последние действия</h3><button class="pf-link" id="activity-all">вся активность →</button></div>
          <div class="pf-acts" id="activity-list"><div class="pf-quiet">загружаю…</div></div>
        </section>
        <div class="pff-two">
          <section class="pf-card pf-notif">
            <h3>Уведомления</h3>
            <div class="pf-notif-row" id="reminders-card" role="button" tabindex="0"></div>
            <div class="pf-notif-row" id="pause-card" role="button" tabindex="0"></div>
          </section>
          ${teamTeaserHtml(me)}
        </div>
      </section>
      <section class="pff-sec pff-rv" id="pff-awards">
        <h2 class="pff-h">Награды</h2>
        ${myBadgesHtml(me) || `<div class="pf-quiet">Наград пока нет.</div>`}
      </section>
      </div>
      ${devModeActive() ? devPanelHtml(me) + vaultEntryHtml() : ""}
    </div>
  `;
  wireFolio(root);
  wireGraffiti(root, me.telegram_id);
  wireProfileCommon(root, me.telegram_id, () => loadProfile());
  fillPauseCard(root, me.telegram_id);
  fillRemindersCard(root);
  fillRecentActivity(root);
  fillPulse(root);
  let suggested = null;
  if (!goalSet) suggestGoal(root).then(v => { suggested = v; });
  root.querySelector("#goal-card").addEventListener("click", () => monthlyGoalDialog(me.monthly_goal || suggested, goalSet));
  root.querySelectorAll("#btn-edit-profile, [data-edit-profile]").forEach(b => b.addEventListener("click", () => editProfileDialog(me)));
  root.querySelectorAll("[data-manage-roles]").forEach(button => button.addEventListener("click", () => openProfileRoles(Number(button.dataset.manageRoles))));
  root.querySelector("#activity-all").addEventListener("click", () => openMyActivitySheet());
  root.querySelectorAll("[data-open-report]").forEach(row => {
    row.addEventListener("click", () => openReportDetail(row.dataset.openReport));
  });
  if (devModeActive()) { wireDevPanel(root, me.telegram_id, () => loadProfile(), me); wireVaultEntry(root); }
  notifyGoalReachedIfNeeded(me, goalSet, goalOver, goalDone);
}


function folioRoles(d) {
  const roles = (Array.isArray(d.roles) ? d.roles : (d.role ? [d.role] : [])).filter(r => r && r.toLowerCase() !== "user");
  const list = [...roles];
  if (d.is_developer || d.is_owner) list.push("Разработчик Project");
  return list.length ? list : ["Участник Project"];
}

function greeting(h) {
  if (h < 5) return "Доброй ночи";
  if (h < 12) return "Доброе утро";
  if (h < 18) return "Добрый день";
  return "Добрый вечер";
}

function folioHeroHtml(d, isSelf = true) {
  const tier = tenureTier(d.member_since_days);
  const name = d.display_name || d.name || "";
  const first = name.split(/\s+/)[0] || name;
  const roles = folioRoles(d);
  const meta = [
    d.username ? `@${esc(d.username)}` : "",
    d.internal_id != null ? `<span class="id-chip" title="Порядковый номер в команде">№${d.internal_id}</span>` : "",
  ].filter(Boolean).join(`<i class="dot"></i>`);
  const bio = d.status_text || d.bio
    ? `${d.status_text ? `<p class="pff-status">${esc(d.status_text)}</p>` : ""}${d.bio ? `<p class="pff-bio">${esc(d.bio)}</p>` : ""}`
    : !isSelf ? "" : `<button type="button" class="pff-bio-add" data-edit-profile><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>Добавить статус</button>`;
  const now = new Date();
  const dev = !!(d.is_developer || d.is_owner);
  const devPill = `<span class="dev-pill pff-dev-pill"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m8 7-5 5 5 5M16 7l5 5-5 5M14 4l-4 16"/></svg>DEV</span>`;
  const eyebrow = !isSelf && d.is_online ? `<div class="pff-eyebrow"><span>в сети</span></div>` : "";
  return `
    <div class="pf-hero pff-hero${dev ? " is-dev" : ""}">
      <div class="pf-banner pff-banner" data-role="profile-banner" data-pos="${Number(d.banner_pos_y ?? 50)}"${isSelf ? ' data-editable="1"' : ""}></div>
      <div class="pff-hero-row">
        <div class="pff-intro">
          ${eyebrow}
          <h1 class="pff-hi">${isSelf ? `<span data-pff-greet>${greeting(now.getHours())}</span>, <b>${esc(first)}</b>` : `<b>${esc(name)}</b>`}${dev ? ` ${devPill}` : ""}</h1>
          <div class="pff-role" aria-live="polite"><span class="pff-role-t" data-pff-roles="${esc(JSON.stringify(roles))}">${esc(roles[0])}</span>${rankTagHtml(d.studio_rank)}</div>
          ${bio}
          <div class="pf-meta">${meta}</div>
        </div>
        <span class="avatar-ring pff-av${tier ? " tier-" + tier : ""}${d.is_online ? " online" : ""}">${avatarHtml(d.telegram_id, name, "xl")}</span>
      </div>
      <div class="pff-actions">
        ${profileRolesHtml(d, true)}
        <span class="pff-act-r">
        ${voiceSlotHtml(d.telegram_id, { self: isSelf })}
        ${isSelf ? `<button class="btn pf-edit" id="btn-edit-profile"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16v4Z"/><path d="M13.5 6.5l4 4"/></svg>Изменить</button>` : ""}
        ${state.isDeveloper ? `<button class="btn" data-graffiti-edit><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 21c3 0 4-2 4-4a3 3 0 1 1 3 3"/><path d="M10 14 20 4"/></svg>Граффити</button>` : ""}</span>
      </div>
    </div>`;
}

function wireFolio(root) {
  const folio = root.querySelector(".pf-folio");
  if (!folio) return;
  const reduce = !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  let scroller = folio.parentElement;
  while (scroller && scroller !== document.body && !/(auto|scroll)/.test(getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement;
  if (!scroller || scroller === document.body) scroller = document.scrollingElement || document.documentElement;
  const isDoc = scroller === document.documentElement || scroller === document.scrollingElement;
  const pill = folio.querySelector(".pff-pill");
  const pct = pill.querySelector(".pff-pct");
  const btns = [...pill.querySelectorAll("[data-pff-go]")];
  pill.addEventListener("click", e => {
    const b = e.target.closest("[data-pff-go]");
    if (b) folio.querySelector(`#${b.dataset.pffGo}`)?.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "start" });
  });
  const banner = folio.querySelector(".pff-banner");
  const secs = btns.map(b => [b, folio.querySelector(`#${b.dataset.pffGo}`)]).filter(x => x[1]);
  let raf = 0, idle = 0, lastP = -1, lastY = -1, lastCur = null, lastLift = null;
  const update = () => {
    raf = 0;
    if (!folio.isConnected) { scroller.removeEventListener("scroll", onScroll); return; }
    const st = scroller.scrollTop;
    const max = scroller.scrollHeight - scroller.clientHeight;
    const top = isDoc ? 0 : scroller.getBoundingClientRect().top;
    let cur = btns[0];
    for (const [b, sec] of secs) if (sec.getBoundingClientRect().top - top < 160) cur = b;
    const p = max > 0 ? Math.round(Math.min(1, st / max) * 100) : 100;
    if (p !== lastP) { lastP = p; pct.textContent = `${p}%`; pct.style.visibility = p ? "" : "hidden"; pill.style.setProperty("--p", String(p)); }
    const y = reduce ? 0 : Math.round(Math.min(700, st) * 0.18);
    if (banner && y !== lastY) { lastY = y; banner.style.setProperty("--pff-y", String(y)); }
    if (cur !== lastCur) { lastCur = cur; btns.forEach(b => b.classList.toggle("on", b === cur)); }
    const lift = st > 12;
    if (lift !== lastLift) { lastLift = lift; pill.classList.toggle("lifted", lift); }
  };
  const onScroll = () => {
    if (!raf) raf = requestAnimationFrame(update);
    if (!idle) folio.classList.add("pff-scrolling");
    clearTimeout(idle);
    idle = setTimeout(() => { idle = 0; folio.classList.remove("pff-scrolling"); }, 160);
  };
  scroller.addEventListener("scroll", onScroll, { passive: true });
  update();

  const rv = [...folio.querySelectorAll(".pff-rv")];
  if (reduce || typeof window.IntersectionObserver !== "function") {
    rv.forEach(el => el.classList.add("in"));
  } else {
    folio.classList.add("pff-anim");
    const io = new window.IntersectionObserver(entries => {
      for (const en of entries) {
        if (!en.isIntersecting) continue;
        io.unobserve(en.target);
        en.target.classList.add("in");
        countUp(en.target);
      }
    }, { root: isDoc ? null : scroller, rootMargin: "0px 0px -8% 0px", threshold: 0.05 });
    rv.forEach(el => io.observe(el));
    const away = new window.IntersectionObserver(entries => {
      for (const en of entries) en.target.classList.toggle("pff-away", !en.isIntersecting);
    }, { root: isDoc ? null : scroller });
    folio.querySelectorAll(".pff-hero").forEach(el => away.observe(el));
  }

  const clock = folio.querySelector("[data-pff-clock]");
  const greet = folio.querySelector("[data-pff-greet]");
  const role = folio.querySelector("[data-pff-roles]");
  let roles = [];
  try { roles = JSON.parse(role?.dataset.pffRoles || "[]"); } catch (_) { }
  let i = 0, n = 0;
  const tick = () => {
    const now = new Date();
    rollText(clock, `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`);
    if (greet) greet.textContent = greeting(now.getHours());
  };
  const timer = setInterval(() => {
    if (!folio.isConnected) { clearInterval(timer); return; }
    tick();
    if (reduce || roles.length < 2 || !role || ++n % 3) return;
    role.classList.add("out");
    setTimeout(() => { i = (i + 1) % roles.length; role.textContent = roles[i]; role.classList.remove("out"); }, 260);
  }, 1000);
  tick();
}

function countUp(root) {
  root.querySelectorAll("[data-count]").forEach(el => {
    const to = Number(el.dataset.count);
    if (!Number.isFinite(to) || to <= 0 || el.dataset.counted) return;
    el.dataset.counted = "1";
    const dec = Number(el.dataset.dec || 0), suffix = el.dataset.suffix || "";
    const dur = 900;
    let t0 = null;
    const step = t => {
      if (t0 == null) t0 = t;
      const k = Math.min(1, Math.max(0, (t - t0) / dur));
      el.textContent = (to * (1 - Math.pow(1 - k, 3))).toFixed(dec) + suffix;
      if (k < 1 && el.isConnected) requestAnimationFrame(step);
    };
    el.textContent = (0).toFixed(dec) + suffix;
    requestAnimationFrame(step);
  });
}


const MSK_MS = 3 * 3600e3, DAY_MS = 86400e3, PULSE_WEEKS = 26;


export function pulseModel(d, nowMs = Date.now()) {
  const actions = (d && d.actions) || {}, closed = (d && d.closed) || {};
  const today = new Date(nowMs + MSK_MS);
  const t0 = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate());
  const start = t0 - ((today.getUTCDay() + 6) % 7) * DAY_MS - (PULSE_WEEKS - 1) * 7 * DAY_MS;
  const weeks = [], past = [];
  let max = 0;
  for (let w = 0; w < PULSE_WEEKS; w++) {
    const days = [];
    let closedSum = 0;
    for (let k = 0; k < 7; k++) {
      const ts = start + (w * 7 + k) * DAY_MS;
      const key = new Date(ts).toISOString().slice(0, 10);
      const future = ts > t0;
      const day = { ts, n: future ? 0 : Number(actions[key]) || 0, c: future ? 0 : Number(closed[key]) || 0, future };
      if (!future) { past.push(day); max = Math.max(max, day.n); closedSum += day.c; }
      days.push(day);
    }
    weeks.push({ ts: start + w * 7 * DAY_MS, days, closed: closedSum });
  }
  let streak = 0;
  for (let k = past.length - 1; k >= 0; k--) {
    if (past[k].n > 0) streak++;
    else if (k !== past.length - 1) break;
  }
  const sum = list => list.reduce((a, x) => a + x.n, 0);
  const best = past.reduce((a, x) => (x.n > (a ? a.n : 0) ? x : a), null);
  return {
    weeks, max, streak, best,
    activeDays: past.filter(x => x.n > 0).length,
    total: sum(past),
    last30: sum(past.slice(-30)),
    prev30: sum(past.slice(-60, -30)),
    closedTotal: weeks.reduce((a, w) => a + w.closed, 0),
    maxClosedWeek: weeks.reduce((a, w) => Math.max(a, w.closed), 0),
  };
}

const dayLabel = ts => { const d = new Date(ts); return `${d.getUTCDate()} ${MONTHS_RU[d.getUTCMonth() + 1]}`; };

function pulseHtml(m) {
  const lvl = n => (n > 0 ? Math.min(4, Math.max(1, Math.ceil((n / m.max) * 4))) : 0);
  let lastMonth = -1, lastShown = -99;
  const months = m.weeks.map((w, wi) => {
    const mo = new Date(w.ts).getUTCMonth();
    const changed = mo !== lastMonth;
    lastMonth = mo;
    const crowdedStart = wi === 0 && m.weeks.slice(1, 3).some(nw => new Date(nw.ts).getUTCMonth() !== mo);
    const show = changed && !crowdedStart && wi - lastShown >= 3;
    if (show) lastShown = wi;
    return `<span>${show ? MONTHS_RU[mo + 1] : ""}</span>`;
  }).join("");
  const cells = m.weeks.map((w, wi) => w.days.map(day => day.future
    ? `<i class="f"></i>`
    : `<i class="l${lvl(day.n)}${day.c ? " c" : ""}" style="--i:${wi};" data-tip="${dayLabel(day.ts)} · ${day.n ? `${day.n} ${plural(day.n, "действие", "действия", "действий")}` : "тихо"}${day.c ? ` · закрыто ${day.c}` : ""}"></i>`).join("")).join("");
  const bars = m.closedTotal ? `
    <div class="pff-heat-b">${m.weeks.map((w, wi) => `<i style="--i:${wi}; --h:${Math.round((w.closed / m.maxClosedWeek) * 100)}%;"${w.closed ? ` class="on"` : ""} data-tip="неделя с ${dayLabel(w.ts)} · закрыто ${w.closed}"></i>`).join("")}</div>
    <div class="pff-heat-cap">закрытые серии по неделям</div>` : "";
  const stat = (v, l) => `<div class="pff-ps"><b>${v}</b><span>${l}</span></div>`;
  return `
    <div class="pff-heat" style="--cols:${m.weeks.length};">
      <div class="pff-heat-m">${months}</div>
      <div class="pff-heat-w">
        <div class="pff-heat-wd"><span>пн</span><span></span><span>ср</span><span></span><span>пт</span><span></span><span>вс</span></div>
        <div class="pff-heat-g">${cells}</div>
      </div>
      ${bars}
      <div class="pff-tip" hidden></div>
    </div>
    <div class="pff-pulse-foot">
      <div class="pff-pss">
        ${stat(m.activeDays, plural(m.activeDays, "активный день", "активных дня", "активных дней"))}
        ${stat(m.streak, `${plural(m.streak, "день", "дня", "дней")} подряд`)}
        ${stat(m.best ? m.best.n : 0, m.best ? `рекорд за день · ${dayLabel(m.best.ts)}` : "рекорд за день")}
      </div>
    </div>`;
}

async function fillPulse(root, base = "/me") {
  const card = root.querySelector("#pulse-card");
  if (!card) return;
  let d;
  try { d = await apiGet(`${base}/pulse`); } catch (_) { d = null; }
  if (!card.isConnected) return;
  if (!d || typeof d.actions !== "object" || d.actions === null) { card.remove(); return; }
  const m = pulseModel(d);
  const body = card.querySelector("#pulse-body");
  if (!m.total) {
    body.innerHTML = `<div class="pf-quiet">За полгода действий не было.</div>`;
    return;
  }
  body.innerHTML = pulseHtml(m);
  card.querySelector("#pulse-sum").innerHTML = `<b>${m.last30}</b> ${plural(m.last30, "действие", "действия", "действий")} за 30 дней`;
  requestAnimationFrame(() => requestAnimationFrame(() => body.classList.add("in")));
  setTimeout(() => body.classList.add("done"), 200 * 16 + 1200); // DevSkim: ignore DS172411

  const heat = body.querySelector(".pff-heat"), tip = body.querySelector(".pff-tip");
  heat.addEventListener("pointerover", e => {
    const el = e.target.closest("[data-tip]");
    if (!el) { tip.hidden = true; return; }
    tip.textContent = el.dataset.tip;
    tip.hidden = false;
    const hr = heat.getBoundingClientRect(), r = el.getBoundingClientRect();
    const half = tip.offsetWidth / 2;
    tip.style.left = `${Math.max(half, Math.min(hr.width - half, r.left - hr.left + r.width / 2))}px`;
    tip.style.top = `${r.top - hr.top}px`;
  });
  heat.addEventListener("pointerleave", () => { tip.hidden = true; });

  const spark = root.querySelector("[data-pff-spark]");
  const last = m.weeks.slice(-12);
  const top = last.reduce((a, w) => Math.max(a, w.closed), 0);
  if (spark && top > 0) {
    spark.innerHTML = last.map(w => `<i style="--h:${Math.max(8, Math.round((w.closed / top) * 100))}%;"${w.closed ? ` class="on"` : ""}></i>`).join("");
    spark.title = "Закрытые серии по неделям, последние 12 недель";
    spark.hidden = false;
  }
}

function myWorkHtml(me, other = false) {
  const reports = me.reports || [];
  const heading = other ? "Сейчас в работе" : "Моя работа";
  if (!reports.length && other) {
    return `<section class="pf-card"><div class="pf-card-head"><h3>${heading}</h3></div><div class="pf-quiet">Сейчас в работе ничего нет</div></section>`;
  }
  if (!reports.length) {
    return `
      <section class="pf-card">
        <div class="pf-card-head"><h3>Моя работа</h3></div>
        <div class="idle-card" id="idle-slot">
          <img class="idle-mascot" src="${mascotUrl}" alt="">
          <div class="idle-text"><div class="t">На руках пусто</div><div class="d">когда назначат серию, она появится здесь</div></div>
        </div>
      </section>`;
  }
  const counts = {};
  let lateN = 0;
  let ontimeN = 0;
  let nodlN = 0;
  for (const r of reports) {
    counts[r.status] = (counts[r.status] || 0) + 1;
    if (!r.deadline) nodlN += 1;
    else if (isOverdue(r)) lateN += 1;
    else ontimeN += 1;
  }
  const label = st => state.statusOptions.find(([v]) => v === st)?.[1] || st;
  const segs = Object.entries(STATUS_COLOR_VAR).filter(([st]) => counts[st]);
  const bar = segs.map(([st, c]) => `<i style="flex:${counts[st]}; background:var(${c});" title="${esc(label(st))}: ${counts[st]}"></i>`).join("");
  const legend = segs.map(([st, c]) => `<span><i style="background:var(${c});"></i>${esc(label(st))} <b>${counts[st]}</b></span>`).join("");
  const workBuckets = [
    ["all", "Все", reports.length],
    lateN ? ["late", "Просрочено", lateN] : null,
    ontimeN ? ["ok", "В срок", ontimeN] : null,
    nodlN ? ["none", "Без срока", nodlN] : null,
  ].filter(Boolean);
  const filterTabs = other && workBuckets.length > 2
    ? `<div class="pf-w-tabs">${workBuckets.map(([k, l, n]) => `<button type="button" class="pf-w-tab${k === "all" ? " on" : ""}${k === "late" ? " late" : ""}" data-pf-wf="${k}">${l} <b>${n}</b></button>`).join("")}</div>`
    : "";
  const WORK_COLLAPSE = 8;
  const canFold = other && reports.length > WORK_COLLAPSE;
  const rows = (other ? reports : reports.slice(0, 6)).map((r, idx) => {
    const late = isOverdue(r);
    const kind = !r.deadline ? "none" : late ? "late" : "ok";
    const c = STATUS_COLOR_VAR[r.status] || "--ink-dim";
    return `
      <button class="pf-rep${canFold && idx >= WORK_COLLAPSE ? " pf-rep-extra" : ""}" data-open-report="${esc(r.public_id)}" data-pf-wk="${kind}"${canFold && idx >= WORK_COLLAPSE ? " hidden" : ""}>
        <i class="pf-rep-dot" style="background:var(${c});"></i>
        <span class="t">${(p => esc(p.ep ? `${p.name} · ${p.ep}` : p.sub ? `${p.name} · ${p.sub}` : p.name))(seriesParts(r))}</span>
        <span class="id">${esc(r.public_id)}</span>
        <span class="st" style="--c:var(${c});">${esc(r.status_label || label(r.status))}</span>
        <span class="dl${late ? " late" : ""}">${r.deadline ? `${late ? "просрочено · " : "до "}${esc(r.deadline.slice(8, 10))}.${esc(r.deadline.slice(5, 7))}` : "без срока"}</span>
        ${other && me.telegram_id && can("reports.manage") && r.deadline && late ? `<span class="pf-pd" role="button" tabindex="0" data-pd-report="${esc(r.public_id)}" title="Только у этого человека, общий срок отчёта не меняется">снять просрочку</span>` : ""}
      </button>`;
  }).join("");
  const roles = (me.role_breakdown || []).map(rb => `<span class="pf-role">${esc(rb.role)} <b>${rb.pct}%</b></span>`).join("");
  return `
    <section class="pf-card pf-work-card">
      <div class="pf-card-head"><h3>${heading} <span class="n">${reports.length}</span></h3>${filterTabs}</div>
      <div class="pf-bar">${bar}</div>
      <div class="pf-legend">${legend}</div>
      <div class="pf-reps${other && can("reports.manage") ? " pd" : ""}">${rows}</div>
      ${canFold ? `<button type="button" class="pf-w-more" data-pf-wmore data-total="${reports.length}">Показать все ${reports.length}</button>` : ""}
      ${!other && reports.length > 6 ? `<div class="pf-quiet">и ещё ${reports.length - 6}, смотрите во вкладке «Список»</div>` : ""}
      ${roles ? `<div class="pf-roles"><span class="l">Роли в пайплайне</span>${roles}</div>` : ""}
    </section>`;
}

function prepHtml(me) {
  const p = me.prep;
  if (!p || (!p.is_role && !p.series)) return "";
  const n = (v, one, few, many) => `${v} ${v % 10 === 1 && v % 100 !== 11 ? one : v % 10 >= 2 && v % 10 <= 4 && (v % 100 < 12 || v % 100 > 14) ? few : many}`;
  if (!p.series && !p.assigned) {
    return `
      <section class="pf-card pf-prep">
        <div class="pf-card-head"><h3 class="pf-h-ic">${iconHtml("edit")}Вклад росписи</h3></div>
        <div class="pf-quiet">Пока пусто. Выложите субтитры или равки к серии или настройте пайплайн: это засчитается сюда, а дабберы увидят в уведомлении, кто подготовил серию.</div>
      </section>`;
  }
  const tile = (v, l) => `<div class="pf-prep-t"><b>${v}</b><span>${l}</span></div>`;
  return `
    <section class="pf-card pf-prep">
      <div class="pf-card-head"><h3 class="pf-h-ic">${iconHtml("edit")}Вклад росписи</h3>${p.month ? `<span class="pf-prep-m">${n(p.month, "серия", "серии", "серий")} за 30 дней</span>` : ""}</div>
      <div class="pf-prep-grid">
        ${tile(p.series, "серий подготовлено")}
        ${tile(p.titles, "тайтлов")}
        ${tile(p.subs, "субтитров выложено")}
        ${tile(p.raws, "равок выложено")}
        ${tile(p.assigned, "людей распределено")}
        ${tile(p.pipelines, "пайплайнов собрано")}
      </div>
      <div class="pf-quiet">Без росписи дабберам нечего озвучивать: каждая серия здесь — это серия, которую команда смогла начать.</div>
    </section>`;
}

// Characters this person voiced, grouped by title (voiced_roles from /me and /user/{id}).
function voicedRolesHtml(d) {
  const groups = (d.voiced_roles || []).filter(g => g.characters?.length);
  if (!groups.length) return "";
  const total = groups.reduce((s, g) => s + g.characters.length, 0);
  const autoOpen = groups.length === 1;
  return `
    <section class="pf-card pf-voiced">
      <div class="pf-card-head"><h3 class="pf-h-ic">${roleSvg('<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3M9 21h6"/>')}Озвученные персонажи</h3><span class="pf-voiced-m">${total} в ${groups.length} ${plural(groups.length, "тайтле", "тайтлах", "тайтлах")}</span></div>
      <div class="pf-vr-grid">${groups.map(g => {
        const poster = imgProxy(g.poster_url);
        return `
        <div class="pf-vr${autoOpen ? " open" : ""}">
          <button type="button" class="pf-vr-poster" data-pf-vr aria-expanded="${autoOpen}" title="${esc(g.title_name || "")}">
            ${poster ? `<img src="${poster}" alt="" loading="lazy">` : `<span class="ph"></span>`}
            <span class="pf-vr-count">${g.characters.length}</span>
            <span class="pf-vr-name">${esc(g.title_name || "Без названия")}</span>
          </button>
          <div class="pf-vr-lid"${autoOpen ? "" : " hidden"}><div class="pf-voiced-chars">${g.characters.map(c => {
            const img = imgProxy(c.image_url);
            return `<div class="pf-voiced-char">${img ? `<img src="${img}" alt="" loading="lazy">` : `<span class="ph"></span>`}<span>${esc(c.name)}</span></div>`;
          }).join("")}</div></div>
        </div>`;
      }).join("")}</div>
    </section>`;
}

function myBadgesHtml(d) {
  const all = (d.badges || []).slice().sort((a, b) => (b.unlocked ? 1 : 0) - (a.unlocked ? 1 : 0) || (BADGE_RARITY_ORDER[a.rarity] ?? 9) - (BADGE_RARITY_ORDER[b.rarity] ?? 9));
  if (!all.length) return "";
  const won = all.filter(b => b.unlocked).length;
  const tiles = all.map(b => {
    const has = b.target ? Math.max(0, Math.min(b.target, b.current || 0)) : null;
    const pct = b.target ? Math.round((has / b.target) * 100) : 0;
    return `
      <div class="pf-badge${b.unlocked ? " won" : ""} r-${esc(b.rarity || "common")}" title="${esc(b.label)}">
        <span class="ic">${badgeIconHtml(b)}</span>
        <span class="lb">${esc(b.label)}</span>
        ${b.unlocked ? `<span class="pr">получено</span>` : `<span class="pr">${b.target ? `${has} / ${b.target}` : "нет данных"}</span><span class="tr"><i style="width:${pct}%;"></i></span>`}
        ${b.unlocked && b.custom && devModeActive() ? `<button class="icon-btn badge-revoke" data-revoke-badge="${b.id}" title="Отозвать награду">✕</button>` : ""}
      </div>`;
  }).join("");
  return `
    <section class="pf-card">
      <div class="pf-card-head"><h3>Достижения <span class="n">${won} из ${all.length}</span></h3><button type="button" class="pf-link" data-open-awards="${d.telegram_id ? esc(String(d.telegram_id)) : ""}">коллекция →</button></div>
      <div class="pf-badges"${d.telegram_id ? ` data-user="${esc(String(d.telegram_id))}"` : ""}${tiles.includes("data-revoke-badge") ? "" : " data-ac-wait"}>${tiles}</div>
    </section>`;
}

function actKind(action) {
  const a = String(action || "").toLowerCase();
  if (/удал|снят|отмен|отозв/.test(a)) return "del";
  if (/назнач|добав|созда/.test(a)) return "add";
  if (/файл|загруж|залит|выложен/.test(a)) return "file";
  if (/статус|закры|заверш|готов|принят/.test(a)) return "done";
  return "etc";
}
const ACT_ICONS = {
  add: `<path d="M12 5v14M5 12h14"/>`,
  del: `<path d="M5 12h14"/>`,
  file: `<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/>`,
  done: `<path d="M5 12.5l4.5 4.5L19 7.5"/>`,
  etc: `<circle cx="12" cy="12" r="2.5"/>`,
};

function formatProfileAct(ev) {
  let title = String(actionLabel(ev.action) || "").replace(/[\p{Extended_Pictographic}\uFE0F\u200D]+/gu, "").replace(/\s+/g, " ").trim();
  title = title.replace(/сдал\(а\)/gi, "сдал этап");
  let src = "";
  const sm = title.match(/\s*\((десктоп|мини-апп|бот|desktop|mini-app|miniapp|bot|телеграм|telegram|веб|web|приложение)\)\s*$/i);
  if (sm) { src = sm[1]; title = title.slice(0, sm.index).trim(); }
  let det = cleanDetail(ev.detail || "");
  if (det.includes("→")) {
    const parts = det.split(/\s*→\s*/).filter(Boolean);
    if (parts.length >= 3) {
      const out = [];
      for (const p of parts) {
        const last = out[out.length - 1];
        if (last && last.k === p) last.n += 1;
        else out.push({ k: p, n: 1 });
      }
      det = out.map(x => (x.n > 1 ? `${x.k} ×${x.n}` : x.k)).join(" → ");
    }
  }
  return { title, src, det };
}

async function fillRecentActivity(root, base = "/me") {
  const box = root.querySelector("#activity-list");
  if (!box) return;
  let d;
  try { d = await apiGet(`${base}/activity`); } catch (_) { d = null; }
  if (!box.isConnected) return;
  const evs = ((d && d.events) || []).slice(0, 6);
  if (!evs.length) { box.innerHTML = `<div class="pf-quiet">Пока тихо. Действия по отчётам появятся здесь</div>`; return; }
  box.classList.add("pff-tl");
  box.innerHTML = evs.map((ev, i) => {
    const kind = actKind(ev.action);
    const { title, src, det } = formatProfileAct(ev);
    return `
    <div class="pf-act k-${kind}" style="--i:${i};"${ev.public_id ? ` data-open-report="${esc(ev.public_id)}"` : ""}>
      <i><svg viewBox="0 0 24 24" aria-hidden="true">${ACT_ICONS[kind]}</svg></i>
      <div class="pff-tl-b">
        <div class="a"><b>${esc(title)}</b>${src ? `<em class="pf-act-src">${esc(src)}</em>` : ""}</div>
        ${det ? `<div class="pf-act-det">${esc(det)}</div>` : ""}
        <div class="m">${ev.public_id ? `<span class="pf-act-id">${esc(ev.public_id)}</span>` : ""}${esc(ev.title || "")}</div>
      </div>
      <time title="${esc(formatWhen(ev.created_at))}">${esc(relTime(ev.created_at))}</time>
    </div>`;
  }).join("");
  box.querySelectorAll("[data-open-report]").forEach(row => {
    row.addEventListener("click", () => openReportDetail(row.dataset.openReport));
  });
}

async function suggestGoal(root) {
  const el = root.querySelector("#goal-pace");
  if (!el) return null;
  try {
    const d = await apiGet("/overview/monthly-top");
    const done = (d.top || []).map(p => p.completed || 0).filter(n => n > 0);
    if (!done.length) return null;
    const avg = Math.max(1, Math.round(done.reduce((a, b) => a + b, 0) / done.length));
    if (!el.isConnected) return avg;
    el.hidden = false;
    el.textContent = `Темп команды за месяц: ${avg} ${avg % 10 === 1 && avg % 100 !== 11 ? "серия" : avg % 10 >= 2 && avg % 10 <= 4 && (avg % 100 < 12 || avg % 100 > 14) ? "серии" : "серий"} на человека.`;
    return avg;
  } catch (_) {
    return null;
  }
}

function notifyGoalReachedIfNeeded(me, goalSet, goalOver, goalDone) {
  if (!goalSet || !goalOver) return;
  const monthKey = new Date().toISOString().slice(0, 7);
  const flagKey = `project_goal_notified_${me.telegram_id}_${monthKey}`;
  try {
    if (localStorage.getItem(flagKey)) return;
    localStorage.setItem(flagKey, "1");
  } catch (_) { return; }
  sendNotification({
    title: "Project",
    body: `Цель месяца выполнена: закрыто ${goalDone} из ${me.monthly_goal} отчётов. 🎯`,
  });
}

function editProfileDialog(me) {
  const overlay = openSheet(`
    <h2>Статус и о себе</h2>
    <div class="row"><input type="text" id="dlg-status" maxlength="80" placeholder="Короткий статус" value="${esc(me.status_text || "")}"></div>
    <div class="row"><textarea id="dlg-bio" rows="3" maxlength="300" placeholder="О себе">${esc(me.bio || "")}</textarea></div>
    <div class="sheet-actions">
      <button class="btn ghost" data-close>Отмена</button>
      <button class="btn primary" id="dlg-apply">Сохранить</button>
    </div>
  `);
  overlay.querySelector("[data-close]").addEventListener("click", () => overlay.remove());
  overlay.querySelector("#dlg-apply").addEventListener("click", async () => {
    const status_text = overlay.querySelector("#dlg-status").value;
    const bio = overlay.querySelector("#dlg-bio").value;
    try {
      await apiPost("/me/profile", { status_text, bio });
      toast("Профиль обновлён.");
      overlay.remove();
      await loadProfile();
    } catch (e) {
      toast(`Не удалось сохранить: ${e.message}`, "error");
    }
  });
}

async function openMyActivitySheet() {
  const overlay = openSheet(`<h2>Моя активность</h2>${dialogSkeletonHtml(6)}`);
  const sheet = overlay.querySelector(".sheet");
  let d;
  try {
    d = await apiGet("/me/activity");
  } catch (e) {
    sheet.innerHTML = `<h2>Моя активность</h2><div class="bento-empty">Не удалось загрузить: ${esc(e.message)}</div><div class="sheet-actions"><button class="btn" data-close>Закрыть</button></div>`;
    sheet.querySelector("[data-close]").addEventListener("click", () => overlay.remove());
    return;
  }
  const rows = (d.events || []).map(ev => `
    <div class="note-item" data-open-report="${esc(ev.public_id || "")}" style="${ev.public_id ? "cursor:pointer;" : ""}">
      <div class="meta">${esc(ev.public_id || "")} ${esc(ev.title || "")} · ${esc(ev.created_at || "")}</div>
      <div>${esc(actionLabel(ev.action))}${ev.detail ? ` — ${esc(cleanDetail(ev.detail))}` : ""}</div>
    </div>
  `).join("");
  sheet.innerHTML = `
    <h2>Моя активность</h2>
    <div>${rows || `<div class="bento-empty">Пока пусто</div>`}</div>
    <div class="sheet-actions"><button class="btn" data-close>Закрыть</button></div>
  `;
  sheet.querySelector("[data-close]").addEventListener("click", () => overlay.remove());
  sheet.querySelectorAll("[data-open-report]").forEach(row => {
    if (row.dataset.openReport) row.addEventListener("click", () => openReportDetail(row.dataset.openReport));
  });
}

function monthlyGoalDialog(current, hasGoal = false) {
  const overlay = openSheet(`
    <h2>Цель на месяц</h2>
    <p style="color:var(--ink-soft); font-size:12.5px; margin-top:-8px;">Сколько отчётов хотите закрыть в этом месяце. 0 — снять цель.</p>
    <div class="row"><input type="number" id="dlg-goal" min="0" max="500" value="${current || 0}"></div>
    <div class="sheet-actions">
      ${hasGoal ? `<button type="button" class="btn ghost" id="dlg-clear">Снять цель</button>` : ""}
      <button type="button" class="btn ghost" data-close>Отмена</button>
      <button type="button" class="btn primary" id="dlg-apply">Сохранить</button>
    </div>
  `);
  const input = overlay.querySelector("#dlg-goal");
  const apply = overlay.querySelector("#dlg-apply");
  const saveGoal = async goal => {
    apply.disabled = true;
    try {
      await apiPost("/me/goal", { goal });
      toast(goal ? "Цель сохранена." : "Цель снята.");
      overlay.remove();
      await loadProfile();
    } catch (e) {
      apply.disabled = false;
      toast(`Не удалось сохранить цель: ${e.message}`, "error");
    }
  };
  overlay.querySelector("[data-close]").addEventListener("click", () => overlay.remove());
  overlay.querySelector("#dlg-clear")?.addEventListener("click", () => saveGoal(0));
  apply.addEventListener("click", () => {
    const raw = input.value.trim();
    const n = raw === "" ? 0 : Math.round(Number(raw));
    if (!Number.isFinite(n) || n < 0 || n > 500) {
      toast("Укажите число от 0 до 500.", "error");
      return;
    }
    saveGoal(n);
  });
  input.addEventListener("keydown", e => {
    if (e.key === "Enter") { e.preventDefault(); apply.click(); }
  });
  input.focus();
  input.select();
}


export async function openTeamSheet() {
  const overlay = openSheet(dialogSkeletonHtml(6), "wide");
  overlay.querySelector(".sheet").innerHTML = `<h2>Команда</h2>` + dialogSkeletonHtml(6);
  let d;
  try {
    d = await apiGet("/team");
  } catch (e) {
    overlay.querySelector(".sheet").innerHTML = `<h2>Команда</h2><div class="bento-empty">Не удалось загрузить: ${esc(e.message)}</div><div class="sheet-actions"><button class="btn" data-close>Закрыть</button></div>`;
    overlay.querySelector("[data-close]").addEventListener("click", () => overlay.remove());
    return;
  }
  await loadPeopleNames();
  const users = (d.users || []).map(u => ({ ...u, name: personName(u.telegram_id, u.name), roles: (u.roles || [u.role]).filter(r => r && r.toLowerCase() !== "user") }));
  const online = users.filter(u => u.online).length;
  const late = users.filter(u => u.waiting_overdue).length;
  const roles = [...new Set(users.flatMap(u => u.roles))].sort((a, b) => a.localeCompare(b, "ru"));
  const metaOf = u => [
    u.roles.length ? `<span>${esc(u.roles.join(", "))}</span>` : u.is_owner ? "" : "<span>без роли</span>",
    u.paused_until ? `<span class="crew-pause">на паузе до ${esc(fmtDay(u.paused_until))}</span>` : "",
    !u.online && u.seen_at ? `<span>в сети ${esc(relTime(new Date(u.seen_at * 1000).toISOString()))}</span>` : "",
  ].join("");
  const statOf = u => (u.waiting
    ? `<b>ждём ${u.waiting}</b>${u.waiting_overdue ? `<span class="crew-late">просрочено ${u.waiting_overdue}</span>` : ""}`
    : u.waiting === 0 && u.assigned ? `<span class="crew-ok">всё сдано</span>` : "");
  const tipOf = u => (u.waiting ? `Серий, которые сейчас стоят на этом человеке: ${u.waiting}` : "") + (u.assigned ? `${u.waiting ? "\n" : ""}Всего назначено открытых: ${u.assigned}, закрыто: ${u.completed_total}` : "");
  const rowOf = u => `
    <div class="team-row crew-row" role="button" tabindex="0" data-open-user="${u.telegram_id}" data-username="${esc(u.username || "")}" data-role-list="${esc(u.roles.join("|"))}">
      <span class="crew-av">${avatarHtml(u.telegram_id, u.name)}${u.online ? '<i title="В сети"></i>' : ""}</span>
      <div class="nm"><div class="n">${esc(u.name)}${u.is_owner ? ` <span class="dev-pill">DEV</span>` : ""}</div><div class="r crew-meta">${metaOf(u)}</div></div>
      <div class="crew-stat" title="${esc(tipOf(u))}">${statOf(u)}</div>
    </div>`;
  const byLoad = (a, b) => (b.waiting_overdue || 0) - (a.waiting_overdue || 0) || (b.waiting || 0) - (a.waiting || 0) || a.name.localeCompare(b.name, "ru");
  const groupOf = (label, list) => (list.length ? `<div class="crew-group"><div class="as-h">${label} <span>${list.length}</span></div>${list.sort(byLoad).map(rowOf).join("")}</div>` : "");
  overlay.querySelector(".sheet").classList.add("crew-sheet");
  overlay.querySelector(".sheet").innerHTML = `
    <h2>Команда <span class="as-id">${online} из ${users.length} в сети</span></h2>
    <div class="as-sub">${late ? `Просрочка сейчас у ${late} ${plural(late, "человека", "человек", "человек")}` : ""}</div>
    <input type="search" class="field-input" id="crew-q" placeholder="Имя или роль…" aria-label="Найти человека">
    <div class="as-roles" id="crew-roles">${roles.length > 1 ? ["", ...roles].map(r => `<button type="button" class="qchip${r ? "" : " on"}" data-role="${esc(r)}">${esc(r || "Все")}</button>`).join("") : ""}</div>
    <div class="as-list" id="crew-list">${groupOf("В сети", users.filter(u => u.online)) + groupOf("Не в сети", users.filter(u => !u.online)) || `<div class="as-empty">Пока никого нет</div>`}<div class="as-empty" id="crew-none" hidden>Никого не нашлось</div></div>
    <div class="as-foot"><span class="as-note"></span><button type="button" class="btn" data-close>Закрыть</button></div>
  `;
  const sheet = overlay.querySelector(".sheet");
  loadAvatars(sheet);
  sheet.querySelector("[data-close]").addEventListener("click", () => overlay.remove());
  const search = sheet.querySelector("#crew-q");
  const rolesEl = sheet.querySelector("#crew-roles");
  let role = "";
  const filterCrew = () => {
    const q = search.value.trim().toLowerCase();
    sheet.querySelectorAll(".crew-group").forEach(g => {
      let n = 0;
      g.querySelectorAll(".crew-row").forEach(row => {
        const own = row.dataset.roleList.split("|");
        const text = `${row.querySelector(".n").textContent} ${row.dataset.username} ${own.join(" ")}`.toLowerCase();
        row.hidden = !!(q && !text.includes(q)) || !!(role && !own.includes(role));
        if (!row.hidden) n++;
      });
      g.hidden = !n;
      g.querySelector(".as-h span").textContent = n;
    });
    sheet.querySelector("#crew-none").hidden = !users.length || !!sheet.querySelector(".crew-row:not([hidden])");
  };
  search.addEventListener("input", filterCrew);
  search.focus();
  rolesEl.addEventListener("click", e => {
    const chip = e.target.closest("[data-role]");
    if (!chip) return;
    role = role === chip.dataset.role ? "" : chip.dataset.role;
    rolesEl.querySelectorAll("[data-role]").forEach(x => x.classList.toggle("on", x.dataset.role === role));
    filterCrew();
  });
  sheet.querySelectorAll("[data-open-user]").forEach(row => {
    const telegramId = parseInt(row.dataset.openUser, 10);
    row.addEventListener("click", () => openUserProfile(telegramId));
    row.addEventListener("keydown", e => { if (e.key === "Enter") openUserProfile(telegramId); });
    row.addEventListener("contextmenu", e => {
      e.preventDefault();
      const username = row.dataset.username;
      const items = [{ label: "Открыть профиль", action: () => openUserProfile(telegramId) }];
      if (username) {
        items.push({ label: "Написать в Telegram", action: () => openTelegramProfile(username) });
      }
      items.push({
        label: "Скопировать Telegram ID",
        action: () => {
          navigator.clipboard.writeText(String(telegramId))
            .then(() => toast("ID скопирован."))
            .catch(() => toast("Не удалось скопировать.", "error"));
        },
      });
      showContextMenu(e.clientX, e.clientY, items);
    });
  });
}

async function openTelegramProfile(username) {
  try {
    await openExternal(`https://t.me/${encodeURIComponent(username)}`);
  } catch (e) {
    toast(`Не удалось открыть Telegram: ${e}`, "error");
  }
}

export async function openUserProfile(telegramId) {
  const overlay = openSheet(dialogSkeletonHtml(6), "wide");
  overlay.classList.add("pf-page-overlay");
  let d;
  let person = null;
  try {
    [d, person] = await Promise.all([apiGet(`/user/${telegramId}`), fetchPerson(telegramId), loadPeopleNames()]);
  } catch (e) {
    overlay.querySelector(".sheet").innerHTML = `<div class="bento-empty">Не удалось загрузить профиль: ${esc(e.message)}</div><div class="sheet-actions"><button class="btn" data-close>Закрыть</button></div>`;
    overlay.querySelector("[data-close]").addEventListener("click", () => overlay.remove());
    return;
  }
  d.telegram_id = telegramId;
  d.display_name = personName(telegramId, d.display_name || d.name);
  if (person) d.reports = person.load;
  const st = (person && person.stats) || {};
  const avg = st.avg_days ?? d.avg_days;
  const late = st.overdue_count ?? d.overdue ?? 0;
  const kpi = (label, val, sub, cls = "") => `<div class="pf-kpi${cls ? ` ${cls}` : ""}"><span class="l">${label}</span><b>${val}</b><span class="s">${sub}</span></div>`;
  const manage = person && (person.can_pause || (person.can_transfer && person.load.length));

  const sheet = overlay.querySelector(".sheet");
  sheet.innerHTML = `
    <div class="pf pf-folio pf-folio-other">
      <nav class="pff-pill" aria-label="Разделы профиля">
        <button class="pff-back" type="button" data-close title="Назад"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 12H6M11 6l-6 6 6 6"/></svg></button>
        <span class="pff-pill-ic" aria-hidden="true">${avatarHtml(telegramId, d.display_name || d.name, "sm")}</span>
        ${[["pff-about", "О человеке"], ["pff-work", "Работа"], ["pff-activity", "Активность"], ["pff-awards", "Награды"]].map(([id, t]) => `<button type="button" data-pff-go="${id}">${t}</button>`).join("")}
        <span class="pff-pct u-invis" aria-hidden="true" title="Сколько страницы пролистано">0%</span>
      </nav>
      <section class="pff-sec" id="pff-about">${folioHeroHtml(d, false)}</section>
      <div class="pf-kpis pff-stats pff-rv">
        ${kpi("Сейчас в работе", (d.reports || []).length, late ? `<span class="warn">${late} просрочено</span>` : "всё в сроках")}
        ${kpi("Закрыто", st.completed_count ?? d.completed_total ?? 0, st.assigned_total != null ? `из ${st.assigned_total} назначенных` : "за всё время", "k-done")}
        ${kpi("Просрочено", late, "за всё время", late ? "k-warn" : "")}
        ${kpi("Средний срок", avg != null ? `${avg.toFixed ? avg.toFixed(1) : avg} дн.` : "пока нет", "на один отчёт")}
      </div>
      <section class="pff-sec pff-rv" id="pff-work">
        <h2 class="pff-h">Работа</h2>
        ${prepHtml(d)}
        ${voicedRolesHtml(d)}
        ${myWorkHtml(d, true)}
        <div class="pff-two">
          <section class="pf-card pf-tenure"><h3>Стаж в команде</h3>${tenureProgressHtml(d.member_since_days) || `<div class="pf-quiet">стаж появится позже</div>`}</section>
          ${manage ? `<section class="pf-card pf-manage">
            <div class="pf-manage-head"><h3>Управление</h3><span class="pf-manage-st${person.paused_until ? " paused" : ""}"><i></i>${person.paused_until ? `Пауза до ${esc(fmtDay(person.paused_until))}` : "Напоминания активны"}</span></div>
            <div class="pf-manage-acts">
              ${person.can_pause ? `<button type="button" class="btn pf-m-btn" data-pp-pause><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="6" y="5" width="4" height="14" rx="1"/><rect x="14" y="5" width="4" height="14" rx="1"/></svg><span>${person.paused_until ? "Изменить паузу" : "Поставить паузу"}</span></button>` : ""}
              ${person.can_transfer && person.load.length ? `<button type="button" class="btn pf-m-btn" data-pp-transfer><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg><span>Передать дела · ${person.load.length}</span></button>` : ""}
            </div>
          </section>` : teamTeaserHtml(d)}
        </div>
        ${manage ? teamTeaserHtml(d) : ""}
      </section>
      <div class="pff-duo">
      <section class="pff-sec pff-rv" id="pff-activity">
        <h2 class="pff-h">Активность</h2>
        <section class="pf-card pff-pulse" id="pulse-card">
          <div class="pf-card-head"><h3>Пульс <span class="n">полгода по дням</span></h3><span class="pff-pulse-sum" id="pulse-sum"></span></div>
          <div id="pulse-body"><div class="pff-heat-skel"></div></div>
        </section>
        <section class="pf-card" id="activity-card">
          <div class="pf-card-head"><h3>Последние действия</h3></div>
          <div class="pf-acts" id="activity-list"><div class="pf-quiet">загружаю…</div></div>
        </section>
      </section>
      <section class="pff-sec pff-rv" id="pff-awards">
        <h2 class="pff-h">Награды</h2>
        ${myBadgesHtml(d) || `<div class="pf-quiet">Наград пока нет.</div>`}
      </section>
      </div>
      ${devModeActive() ? devPanelHtml(d) : ""}
      ${state.isDeveloper && String(telegramId) !== String(state.telegramId) ? `<div class="dev-danger-bar"><div><b>Личные переписки</b><small>Удалит все личные чаты с этим участником у обеих сторон без возможности восстановления.</small></div><button class="btn danger" data-purge-chats title="Только владелец команды">Удалить переписки</button></div>` : ""}
    </div>
  `;
  wireFolio(sheet);
  wireGraffiti(sheet, telegramId);
  fillPulse(sheet, `/user/${encodeURIComponent(telegramId)}`);
  fillRecentActivity(sheet, `/user/${encodeURIComponent(telegramId)}`);
  wireProfileCommon(sheet, telegramId, async () => { await openUserProfile(telegramId); overlay.remove(); });
  sheet.querySelectorAll("[data-manage-roles]").forEach(button => button.addEventListener("click", () => openProfileRoles(Number(button.dataset.manageRoles))));
  sheet.querySelector("[data-close]").addEventListener("click", () => overlay.remove());
  sheet.querySelectorAll("[data-open-report]").forEach(row => {
    row.addEventListener("click", () => openReportDetail(row.dataset.openReport));
  });
  sheet.querySelectorAll("[data-pd-report]").forEach(el => el.addEventListener("click", e => {
    e.stopPropagation();
    personalDeadlineDialog(el.dataset.pdReport, telegramId, d.display_name || d.name || "", null, async () => { await openUserProfile(telegramId); overlay.remove(); });
  }));
  const workCard = sheet.querySelector(".pf-work-card");
  if (workCard) {
    let wf = "all";
    let expanded = false;
    const moreBtn = workCard.querySelector("[data-pf-wmore]");
    const applyWorkFilter = () => {
      let shown = 0;
      let matching = 0;
      workCard.querySelectorAll(".pf-rep").forEach(row => {
        const match = wf === "all" || row.dataset.pfWk === wf;
        if (!match) { row.hidden = true; return; }
        matching += 1;
        const hideExtra = wf === "all" && !expanded && shown >= 8;
        row.hidden = hideExtra;
        if (!hideExtra) shown += 1;
      });
      if (moreBtn) {
        moreBtn.hidden = wf !== "all" || matching <= 8;
        moreBtn.textContent = expanded ? "Свернуть до 8" : `Показать все ${matching}`;
      }
    };
    workCard.querySelectorAll("[data-pf-wf]").forEach(b => b.addEventListener("click", () => {
      wf = b.dataset.pfWf;
      workCard.querySelectorAll("[data-pf-wf]").forEach(x => x.classList.toggle("on", x === b));
      applyWorkFilter();
    }));
    moreBtn?.addEventListener("click", () => {
      expanded = !expanded;
      applyWorkFilter();
    });
  }
  if (person) wireWorkSection(sheet, person, async () => { await openUserProfile(telegramId); overlay.remove(); });
  const purgeBtn = sheet.querySelector("[data-purge-chats]");
  if (purgeBtn) purgeBtn.addEventListener("click", async () => {
    if (!await askConfirm(`Удалить ВСЕ личные переписки ${d.name || "этого человека"}? Они сотрутся целиком, у обеих сторон. Общий чат не затронут. Вернуть нельзя.`)) return;
    purgeBtn.disabled = true;
    try {
      const r = await apiPost("/chats/purge-person", { telegram_id: telegramId });
      toast(r.chats ? `Удалено переписок: ${r.chats}, сообщений: ${r.messages}.` : "Личных переписок у человека не было.");
    } catch (e) { toast(e.message, "error"); purgeBtn.disabled = false; }
  });
  if (devModeActive()) wireDevPanel(sheet, telegramId, async () => { await openUserProfile(telegramId); overlay.remove(); }, d);
}
