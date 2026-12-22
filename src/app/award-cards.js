/* global DOMMatrix */

import { apiGet } from "./api.js";
import { loadPeopleNames, personName } from "./people-names.js";
import { esc, BADGE_RARITY_ORDER } from "./utils.js";

const ART_FILES = import.meta.glob("../assets/award-art/*.webp", { eager: true, query: "?url", import: "default" });
const art = (slug, hi) => ART_FILES[`../assets/award-art/${slug}${hi ? "@4k" : ""}.webp`] || "";
const ART_BY_LABEL = {
  "Первый отчёт": "first-report",
  "Ноль просрочек": "zero-overdue",
  "Без просрочек за месяц": "clean-month",
  "90%+ вовремя": "on-time-90",
  "10+ закрыто": "closed-10",
  "50+ закрыто": "closed-50",
  "Лучший за неделю": "best-week",
  "Первая роспись": "first-prep",
  "10 субтитров": "subs-10",
  "Дирижёр: 25 назначений": "conductor",
  "25 серий подготовлено": "series-25",
  // Developers (commits on GitHub). Art goes to assets/award-art/<slug>.webp (+ @4k); until then the icon shows.
  "Первый коммит": "dev-first-commit",
  "100 коммитов": "dev-commits-100",
  "1000 коммитов": "dev-commits-1000",
  "50 исправлено": "dev-fixes-50",
  "250 исправлено": "dev-fixes-250",
  "10 критических": "dev-critical-10",
};
const ICON_BY_SLUG = {
  "first-report": '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8Z"/><path d="M14 3v5h5M9 14l2 2 4-4"/>',
  "zero-overdue": '<path d="M12 3l7 3v5c0 5-3.2 8.5-7 10-3.8-1.5-7-5-7-10V6l7-3Z"/><path d="M9 12.2l2 2 4-4.2"/>',
  "clean-month": '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M8 3v4M16 3v4M3 10h18M9 15l2 2 4-4"/>',
  "on-time-90": '<circle cx="12" cy="13" r="8"/><path d="M12 9v4l2.5 2.5M9 2h6"/>',
  "closed-10": '<circle cx="12" cy="9" r="5"/><path d="M8.5 13.5 7 21l5-2.5L17 21l-1.5-7.5"/>',
  "closed-50": '<path d="M8 4h8v5a4 4 0 0 1-8 0V4Z"/><path d="M8 6H5v2a3 3 0 0 0 3 3M16 6h3v2a3 3 0 0 1-3 3M12 13v4M8 20h8M10 17h4"/>',
  "best-week": '<path d="M3 18h18l-1.5-10-4.5 4-3-6-3 6-4.5-4L3 18Z"/>',
  "first-prep": '<path d="M12 19l7-7 3 3-7 7-3-3Z"/><path d="M18 13l-1.5-7.5L2 2l3.5 14.5L13 18l5-5Z"/><path d="M2 2l7.6 7.6"/><circle cx="11" cy="11" r="1.5"/>',
  "subs-10": '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M7 12h4M13 12h4M7 15h6M15 15h2"/>',
  "conductor": '<path d="M15 4V2M15 16v-2M8 9h2M20 9h2M17.8 11.8 19 13M17.8 6.2 19 5M3 21l9-9M12.2 6.2 11 5"/>',
  "series-25": '<path d="M4 11v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8H4Z"/><path d="M4 11V7a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v4M8 5l2 6M14 5l2 6"/>',
  "dev-first-commit": '<circle cx="12" cy="12" r="3.5"/><path d="M12 3v5.5M12 15.5V21"/>',
  "dev-commits-100": '<circle cx="6" cy="6" r="2.5"/><circle cx="18" cy="6" r="2.5"/><circle cx="6" cy="18" r="2.5"/><path d="M6 8.5v7M18 8.5c0 4-3.5 5-12 5"/>',
  "dev-commits-1000": '<path d="M12 3l7 6-7 12L5 9l7-6Z"/><path d="M5 9h14M12 3l-2.5 6L12 21l2.5-12L12 3Z"/>',
  "dev-fixes-50": '<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.1-3.1a5.5 5.5 0 0 1-7.4 7.4l-6.3 6.3a2.1 2.1 0 0 1-3-3l6.3-6.3a5.5 5.5 0 0 1 7.4-7.4l-3.1 3.1Z"/>',
  "dev-fixes-250": '<path d="M12 3l7 3v5c0 5-3.2 8.5-7 10-3.8-1.5-7-5-7-10V6l7-3Z"/><path d="M12 8v5M12 16h.01"/>',
  "dev-critical-10": '<path d="M13 2L4 14h7l-1 8 9-12h-7l1-8Z"/>',
};
const DEFAULT_ICON = '<path d="M12 3l2.7 5.5 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.8 1-6.1-4.4-4.3 6.1-.9L12 3Z"/>';
export function badgeIconHtml(b) {
  const slug = ART_BY_LABEL[b?.label];
  const path = slug && ICON_BY_SLUG[slug];
  if (path) return `<svg viewBox="0 0 24 24" aria-hidden="true">${path}</svg>`;
  if (b?.icon && b?.custom) return esc(b.icon);
  return `<svg viewBox="0 0 24 24" aria-hidden="true">${DEFAULT_ICON}</svg>`;
}
const artFor = (b, hi) => art(ART_BY_LABEL[b.label] || "custom", hi) || (b.dev ? "" : art("custom", hi));

const RARITY = {
  common: "Обычная",
  rare: "Редкая",
  epic: "Эпическая",
  legendary: "Легендарная",
  custom: "Особая",
};
const reduced = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;
const EASE_IN = "cubic-bezier(.16,.84,.24,1)";
const EASE_OUT = "cubic-bezier(.5,0,.75,0)";

let root = null;
let opened = { list: [], owner: "" };

function cardId(b, i) {
  const code = { common: "C", rare: "R", epic: "E", legendary: "L", custom: "X" }[b.rarity] || "C";
  return `KDR-${code}-${String(i + 1).padStart(3, "0")}`;
}

function cardHtml(b, i) {
  const r = RARITY[b.rarity] ? b.rarity : "common";
  const has = b.target ? Math.max(0, Math.min(b.target, b.current || 0)) : null;
  const pct = b.target ? Math.round((has / b.target) * 100) : 0;
  const tilt = ((i * 37) % 9) - 4;
  const foot = b.unlocked
    ? `<span class="ac-state">получено</span>`
    : `<span class="ac-state">${b.target ? `${has} / ${b.target}` : "не получено"}</span>${b.target ? `<span class="ac-bar"><i style="width:${pct}%"></i></span>` : ""}`;
  const tip = `${b.label} — ${RARITY[r]}${b.unlocked ? ", получено" : (b.target ? ` (${has} / ${b.target})` : "")}`;
  return `
    <button type="button" class="ac-card r-${r}${b.unlocked ? " won" : " locked"}${b.is_nearest ? " near" : ""}"
      data-i="${i}" style="--rot:${tilt}deg" title="${esc(tip)}" aria-label="${esc(tip)}">
      <span class="ac-chip">${cardId(b, i)} • ${b.unlocked ? "ПОЛУЧЕНО" : "В ПРОЦЕССЕ"}</span>
      <span class="ac-stamp">
        <span class="ac-face">
          ${artFor(b) ? `<span class="ac-field"><img class="ac-char" src="${artFor(b)}" data-hi="${artFor(b, true)}" alt="" draggable="false" loading="lazy"></span>` : ""}
          <span class="ac-top"><span class="ac-rar">${RARITY[r]}</span><span class="ac-no">${String(i + 1).padStart(3, "0")}</span></span>
          <span class="ac-art${artFor(b) ? " has-char" : ""}"><span class="ac-ic">${badgeIconHtml(b)}</span></span>
          <span class="ac-lb">${esc(b.label)}</span>
          <span class="ac-foot">${foot}</span>
          <span class="ac-glit" aria-hidden="true"></span>
          <span class="ac-sheen" aria-hidden="true"></span>
        </span>
      </span>
    </button>`;
}

function backHtml(b, i, owner) {
  const state = b.unlocked ? "ПОЛУЧЕНО" : b.target ? `${Math.max(0, Math.min(b.target, b.current || 0))} ИЗ ${b.target}` : "ЕЩЁ НЕ ПОЛУЧЕНО";
  return `<span class="ac-back" aria-hidden="true"><span class="ac-plate">
    <span class="ac-eng sm">PROJECT · ${cardId(b, i)}</span>
    <span class="ac-eng who${owner.length > 14 ? " long" : ""}">${esc(owner)}</span>
    <span class="ac-eng md">${esc(b.label)}</span>
    <span class="ac-eng sm">${state}</span>
  </span></span>`;
}

function sortBadges(list) {
  return list.slice().sort((a, b) => (b.unlocked ? 1 : 0) - (a.unlocked ? 1 : 0)
    || (BADGE_RARITY_ORDER[a.rarity] ?? 9) - (BADGE_RARITY_ORDER[b.rarity] ?? 9));
}

// Badges of whose profile it is: a colleague's profile must not show the viewer's own collection.
const badgesOf = (userId) => apiGet(userId ? `/user/${encodeURIComponent(userId)}` : "/me");

export async function openAwardCollection(focusLabel, userId = "") {
  if (root) return;
  root = document.createElement("div");
  root.className = "ac-overlay";
  root.setAttribute("role", "dialog");
  root.setAttribute("aria-modal", "true");
  root.setAttribute("aria-label", "Коллекция наград");
  root.innerHTML = `<div class="ac-panel"><div class="ac-head"><h2>Коллекция наград</h2><span class="ac-count"></span><button type="button" class="ac-close" aria-label="Закрыть">✕</button></div><div class="ac-grid"><div class="ac-empty">Загрузка…</div></div></div><div class="ac-focus" hidden></div>`;
  document.body.appendChild(root);
  requestAnimationFrame(() => root && root.classList.add("in"));

  let me;
  try { [me] = await Promise.all([badgesOf(userId), loadPeopleNames().catch(() => null)]); } catch (_) { me = null; }
  if (!root) return;
  const list = sortBadges((me && me.badges) || []);
  opened = { list, owner: personName(userId || me?.telegram_id, me?.display_name || me?.name || "") };
  const grid = root.querySelector(".ac-grid");
  if (!list.length) { grid.innerHTML = `<div class="ac-empty">Наград пока нет</div>`; }
  else grid.innerHTML = list.map(cardHtml).join("");
  root.querySelector(".ac-count").textContent = list.length ? `${list.filter(b => b.unlocked).length} из ${list.length}` : "";
  wire(root, list);
  if (focusLabel) {
    const i = list.findIndex(b => b.label === focusLabel);
    if (i >= 0) requestAnimationFrame(() => { solo = true; focusCard(grid.querySelector(`.ac-card[data-i="${i}"]`)); });
  }
}

function closeCollection() {
  if (!root) return;
  const el = root;
  root = null;
  document.removeEventListener("keydown", onKey, true);
  el.classList.remove("in");
  setTimeout(() => el.remove(), reduced() ? 0 : 260);
}

let focused = null;
let solo = false;

function onKey(e) {
  if (e.key !== "Escape" || !root) return;
  e.stopPropagation();
  e.preventDefault();
  if (focused) unfocus(); else closeCollection();
}

function tiltTo(el, e, max) {
  const r = el.getBoundingClientRect();
  const x = (e.clientX - r.left) / r.width - 0.5;
  const y = (e.clientY - r.top) / r.height - 0.5;
  el.style.setProperty("--ry", `${(x * max * 2).toFixed(2)}deg`);
  el.style.setProperty("--rx", `${(-y * max * 2).toFixed(2)}deg`);
  el.style.setProperty("--mx", `${((x + 0.5) * 100).toFixed(1)}%`);
  el.style.setProperty("--my", `${((y + 0.5) * 100).toFixed(1)}%`);
  el.style.setProperty("--tx", (x * 2).toFixed(3));
  el.style.setProperty("--ty", (y * 2).toFixed(3));
}

function resetTilt(el) {
  for (const p of ["--rx", "--ry", "--mx", "--my", "--tx", "--ty"]) el.style.removeProperty(p);
}

function wire(host, list) {
  document.addEventListener("keydown", onKey, true);
  host.querySelector(".ac-close").addEventListener("click", closeCollection);
  host.addEventListener("mousedown", (e) => { if (e.target === host) closeCollection(); });
  wireGrid(host.querySelector(".ac-grid"), (c) => { if (list[c.dataset.i]) focusCard(c); });
}

function wireGrid(grid, onPick) {
  grid.addEventListener("pointermove", (e) => {
    const c = e.target.closest(".ac-card");
    if (!c || reduced()) return;
    tiltTo(c, e, 7);
  });
  grid.addEventListener("pointerover", (e) => {
    const c = e.target.closest(".ac-card");
    grid.classList.toggle("hovering", !!c);
    if (c) c.classList.add("hot");
  });
  grid.addEventListener("pointerout", (e) => {
    const c = e.target.closest(".ac-card");
    if (c && !c.contains(e.relatedTarget)) { c.classList.remove("hot"); resetTilt(c); }
    if (!grid.contains(e.relatedTarget) || !e.relatedTarget?.closest?.(".ac-card")) grid.classList.remove("hovering");
  });
  grid.addEventListener("click", (e) => {
    const c = e.target.closest(".ac-card");
    if (c) onPick(c);
  });
}

let inlineBusy = false;
async function upgradeProfileBadges() {
  const box = document.querySelector(".pf-badges:not([data-ac])");
  if (!box || inlineBusy || box.querySelector("[data-revoke-badge]")) return;
  inlineBusy = true;
  box.dataset.ac = "1";
  const userId = box.dataset.user || "";
  let me;
  try { me = await badgesOf(userId); } catch (_) { me = null; }
  inlineBusy = false;
  const list = sortBadges((me && me.badges) || []);
  // Plain tiles stay hidden while the cards load (no flash on F5); show them only if cards can't be built.
  if (!list.length || !box.isConnected) { box.removeAttribute("data-ac-wait"); return; }
  const grid = document.createElement("div");
  grid.className = "ac-grid ac-inline";
  grid.innerHTML = list.map(cardHtml).join("");
  box.before(grid);
  box.style.display = "none";
  wireGrid(grid, (c) => openAwardCollection(list[c.dataset.i]?.label, userId));
}
new MutationObserver(() => {
  const box = document.querySelector(".pf-badges:not([data-ac])");
  if (!box) return;
  // Safety net: if the upgrade never happens, reveal the plain tiles after 3 s.
  if (box.hasAttribute("data-ac-wait") && !box.dataset.acTimer) {
    box.dataset.acTimer = "1";
    setTimeout(() => { if (box.style.display !== "none") box.removeAttribute("data-ac-wait"); }, 3000);
  }
  upgradeProfileBadges();
})
  .observe(document.body, { childList: true, subtree: true });

function cardPose(card) {
  const stamp = card.querySelector(".ac-stamp");
  const box = stamp.getBoundingClientRect();
  const t = getComputedStyle(card).transform;
  const m = t && t !== "none" ? new DOMMatrix(t) : new DOMMatrix();
  return { cx: box.left + box.width / 2, cy: box.top + box.height / 2, w: stamp.offsetWidth * Math.hypot(m.a, m.b), rot: `${Math.atan2(m.b, m.a)}rad` };
}

function focusCard(card) {
  if (!card || focused || !root) return;
  const layer = root.querySelector(".ac-focus");
  const from = cardPose(card);
  const clone = card.querySelector(".ac-stamp").cloneNode(true);
  clone.classList.add("ac-big");
  card.classList.forEach(c => { if (c.startsWith("r-") || c === "won" || c === "locked") clone.classList.add(c); });
  const hiImg = clone.querySelector(".ac-char[data-hi]");
  if (hiImg && hiImg.dataset.hi) {
    const pre = new Image();
    pre.onload = () => { hiImg.src = pre.src; };
    pre.src = hiImg.dataset.hi;
  }
  layer.innerHTML = "";
  layer.appendChild(clone);
  layer.hidden = false;
  const i = Number(card.dataset.i);
  if (opened.list[i]) clone.insertAdjacentHTML("beforeend", backHtml(opened.list[i], i, opened.owner));
  layer.insertAdjacentHTML("beforeend", `<span class="ac-hint">Потяните, чтобы повернуть</span>`);
  card.classList.add("lifted");
  focused = { card, clone };
  const to = clone.getBoundingClientRect();
  requestAnimationFrame(() => layer.classList.add("on"));
  if (!reduced()) {
    const dx = from.cx - (to.left + to.width / 2);
    const dy = from.cy - (to.top + to.height / 2);
    const s = from.w / clone.offsetWidth;
    clone.animate([
      { transform: `translate(${dx}px,${dy}px) scale(${s}) rotate(${from.rot})` },
      { transform: "none" },
    ], { duration: 520, easing: EASE_IN });
  }
  const spin = wireSpin(layer, clone);
  layer.onpointermove = (e) => { if (!spin.move(e) && !reduced()) tiltTo(clone, e, 12); };
  layer.onclick = () => { if (!spin.dragged()) unfocus(); };
}

function wireSpin(layer, clone) {
  let base = 0;
  let speed = 0;
  let hand = null;
  let moved = false;
  let raf = 0;
  const put = () => {
    clone.style.setProperty("--base", `${base.toFixed(2)}deg`);
    clone.classList.toggle("flip", Math.cos(base * Math.PI / 180) < 0);
  };
  const settle = () => {
    const goal = Math.round((base + Math.max(-170, Math.min(170, speed * 9))) / 180) * 180;
    const step = () => {
      if (!clone.isConnected || hand) return;
      speed = (speed + (goal - base) * .022) * .84;
      base += speed;
      if (Math.abs(goal - base) < .15 && Math.abs(speed) < .1) { base = goal; clone.classList.remove("spin"); } else raf = requestAnimationFrame(step);
      put();
    };
    if (reduced()) { base = goal; clone.classList.remove("spin"); put(); return; }
    raf = requestAnimationFrame(step);
  };
  layer.onpointerdown = (e) => {
    moved = false;
    if (e.button || !e.target.closest(".ac-big")) return;
    cancelAnimationFrame(raf);
    hand = { id: e.pointerId, x: e.clientX, from: e.clientX };
    speed = 0;
    layer.setPointerCapture(e.pointerId);
  };
  layer.onpointerup = layer.onpointercancel = () => {
    if (!hand) return;
    hand = null;
    if (moved || base % 180) settle();
  };
  return {
    dragged: () => moved,
    move: (e) => {
      if (!hand || e.pointerId !== hand.id) return clone.classList.contains("spin");
      if (!moved && Math.abs(e.clientX - hand.from) < 5) return true;
      if (!moved) { moved = true; clone.classList.add("spin"); resetTilt(clone); layer.querySelector(".ac-hint")?.classList.add("off"); }
      const d = (e.clientX - hand.x) * .55;
      hand.x = e.clientX;
      base += d;
      speed = speed * .5 + d * .5;
      put();
      return true;
    },
  };
}

function unfocus() {
  if (!focused || !root) return;
  const { card, clone } = focused;
  const leave = solo;
  solo = false;
  const layer = root.querySelector(".ac-focus");
  focused = null;
  layer.onpointermove = layer.onpointerdown = layer.onpointerup = layer.onpointercancel = null;
  layer.onclick = null;
  clone.classList.remove("flip", "spin");
  clone.style.removeProperty("--base");
  layer.querySelector(".ac-hint")?.remove();
  layer.classList.remove("on");
  const done = () => { layer.hidden = true; layer.innerHTML = ""; card.classList.remove("lifted"); };
  if (leave) { focused = null; closeCollection(); return; }
  if (reduced()) { done(); return; }
  card.classList.remove("hot");
  resetTilt(clone);
  const from = clone.getBoundingClientRect();
  const to = cardPose(card);
  const a = clone.animate([
    { transform: "none" },
    { transform: `translate(${to.cx - (from.left + from.width / 2)}px,${to.cy - (from.top + from.height / 2)}px) scale(${to.w / clone.offsetWidth}) rotate(${to.rot})` },
  ], { duration: 360, easing: EASE_OUT, fill: "forwards" });
  a.onfinish = done;
}

document.addEventListener("click", (e) => {
  const tile = e.target.closest?.(".pf-badge");
  if (!tile || e.target.closest("button")) return;
  openAwardCollection(tile.getAttribute("title") || "", tile.closest(".pf-badges")?.dataset.user || "");
});
