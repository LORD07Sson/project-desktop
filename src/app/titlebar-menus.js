
import { state } from "./state.js";
import { $, $all, esc } from "./utils.js";
import { loadAvatars } from "./profile.js";
import { getVersion } from "./tauri.js";
import { toast } from "./api.js";
import { switchTab } from "./tabs.js";
import { glide, moveIcon } from "./icon-moves.js";

const reducedMotion = () => document.documentElement.dataset.motion === "off"
  || !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
const isShown = el => !el.hidden && globalThis.getComputedStyle?.(el)?.display !== "none";

const MENUS = $all(".tb-menu-wrap").map(wrap => ({
  wrap,
  btn: wrap.querySelector(":scope > button[aria-haspopup]"),
  menu: wrap.querySelector(":scope > .tb-menu"),
})).filter(m => m.btn && m.menu);

function closeMenus(except) {
  MENUS.forEach(m => {
    if (m === except || m.menu.hidden) return;
    m.menu.hidden = true;
    m.glide?.off();
    m.btn.setAttribute("aria-expanded", "false");
  });
}

MENUS.forEach(m => {
  const { btn, menu } = m;
  m.glide = glide(menu, ".tb-mi");
  const stir = e => { const it = e.target.closest(".tb-mi"); if (it) moveIcon(it, it.id, "menu"); };
  menu.addEventListener("pointerover", e => { if (!e.relatedTarget?.closest || e.relatedTarget.closest(".tb-mi") !== e.target.closest(".tb-mi")) stir(e); });
  menu.addEventListener("focusin", stir);
  btn.addEventListener("click", e => {
    e.stopPropagation();
    closeMenus(m);
    closeFan(true);
    menu.hidden = !menu.hidden;
    btn.setAttribute("aria-expanded", String(!menu.hidden));
    if (!menu.hidden) [...menu.querySelectorAll(".tb-mi:not([disabled])")].find(isShown)?.focus({ preventScroll: true });
  });
  menu.addEventListener("click", e => { if (e.target.closest(".tb-mi")) closeMenus(); });
  menu.addEventListener("keydown", e => {
    const items = [...menu.querySelectorAll(".tb-mi:not([disabled])")].filter(isShown);
    const i = items.indexOf(document.activeElement);
    if (e.key === "ArrowDown") { e.preventDefault(); items[(i + 1) % items.length]?.focus(); }
    if (e.key === "ArrowUp") { e.preventDefault(); items[(i - 1 + items.length) % items.length]?.focus(); }
    if (e.key === "Escape") { e.stopPropagation(); closeMenus(); btn.focus(); }
  });
});

document.addEventListener("click", e => { if (!e.target.closest(".tb-menu-wrap")) closeMenus(); });
window.addEventListener("blur", () => { closeMenus(); closeFan(true); });

const fan = $("#tabstrip.fan");
const fanBtn = $("#fan-btn");
const fanMenu = $("#fan-menu");
const scrim = $("#fan-scrim");
const STEP = 40;
const GAP = 10;
const HEAD_UP = 31;
const HEAD_GAP = 35;
const COL_GAP = 16;
const ONE_ARC = { groups: [["0", "1", "2", "3"]], bot: -6 * Math.PI / 180, top: 15 * Math.PI / 180 };
const TWO_ARCS = { groups: [["0", "2"], ["1", "3"]], bot: -3 * Math.PI / 180, top: 8 * Math.PI / 180 };
const ONE_ARC_MAX = 9;
const PICK_MS = 420;
const CLOSE_MS = 140;
let fanTimer = 0;

const fanItems = () => fanMenu ? [...fanMenu.querySelectorAll(".fan-it")].filter(isShown) : [];
const fanOpen = () => !!fanMenu && !fanMenu.hidden && !fan.classList.contains("fan-closing");

let fanCols = [];

function layoutFan() {
  const items = fanItems();
  if (!items.length) return;
  const two = items.length > ONE_ARC_MAX && window.innerWidth >= 480;
  const { groups, bot, top } = two ? TWO_ARCS : ONE_ARC;
  const heads = [...fanMenu.querySelectorAll(".fan-h")];
  fanCols = [];
  heads.forEach(h => { h.style.display = "none"; });
  const cols = groups.map(list => {
    const rows = [];
    let y = 0, bottom = true;
    list.forEach(grp => {
      const its = items.filter(it => it.dataset.grp === grp);
      if (!its.length) return;
      if (!bottom) y += two ? HEAD_GAP : STEP + GAP;
      bottom = false;
      its.forEach((el, i) => { if (i) y += STEP; rows.push({ el, y }); });
      const head = two && heads.find(h => h.dataset.grp === grp);
      if (head) { head.style.display = ""; y += HEAD_UP; rows.push({ el: head, y }); }
    });
    return rows;
  }).filter(rows => rows.length);
  fanCols = cols.map(rows => rows.map(r => r.el).filter(el => el.classList.contains("fan-it")));
  const widths = cols.map(rows => Math.max(...rows.map(r => r.el.offsetWidth)));
  const itemH = items[0].offsetHeight || 36;
  const tbBottom = document.querySelector(".titlebar")?.getBoundingClientRect().bottom || 48;
  const span = widths.reduce((a, w) => a + w, 0) + COL_GAP * (cols.length - 1);
  const rise = Math.max(0, span - 24) * Math.sin(top) + (itemH / 2) * Math.cos(top);
  const room = Math.max(120, window.innerHeight - (24 + 6 + itemH / 2) - tbBottom - rise - 12);
  const naturalH = Math.max(1, ...cols.map(rows => rows[rows.length - 1].y));
  const ratio = Math.min(1, room / naturalH);
  const scale = Math.max(0.72, Math.min(1, STEP * ratio / 34));
  fan.style.setProperty("--fan-s", scale.toFixed(3));
  const R = naturalH * ratio / (Math.sin(top) - Math.sin(bot));
  let out = 0;
  cols.forEach((rows, k) => {
    rows.forEach(({ el, y }) => {
      const th = Math.asin(Math.sin(bot) + y * ratio / R);
      el.style.setProperty("--x", `${(-R * (Math.cos(th) - Math.cos(top)) - out * Math.cos(th)).toFixed(1)}px`);
      el.style.setProperty("--y", `${(-y * ratio - out * Math.sin(th)).toFixed(1)}px`);
      el.style.setProperty("--r", `${(th * 180 / Math.PI).toFixed(2)}deg`);
    });
    out += (widths[k] + COL_GAP) * scale;
  });
}

let glow = null;
function moveGlow(it) {
  if (!glow) {
    glow = document.createElement("i");
    glow.className = "fan-glow";
    glow.setAttribute("aria-hidden", "true");
    fanMenu.append(glow);
  }
  const first = !glow.classList.contains("on");
  if (first) glow.style.transition = "none";
  for (const k of ["--x", "--y", "--r", "--c"]) glow.style.setProperty(k, it.style.getPropertyValue(k));
  glow.style.width = `${it.offsetWidth}px`;
  if (first) { void glow.offsetWidth; glow.style.transition = ""; }
  glow.classList.add("on");
}

const setTint = color => fan.style.setProperty("--fan-c", color);

function syncFanButton() {
  if (!fanBtn) return;
  const cur = fanMenu.querySelector(".tab-btn.active");
  if (!fanOpen()) setTint(cur?.style.getPropertyValue("--c") || "#ffd23f");
  const ic = cur?.querySelector(".tab-ic svg");
  const holder = $("#fan-btn-ic");
  if (ic && holder.dataset.tab !== cur.dataset.tab) {
    holder.innerHTML = ic.outerHTML;
    holder.dataset.tab = cur.dataset.tab;
    fanBtn.setAttribute("aria-label", `Разделы: сейчас «${cur.querySelector(".tab-lbl")?.textContent || ""}»`);
  }
  fanBtn.classList.toggle("has-badge", !!fanMenu.querySelector(".fan-it .tab-badge:not([hidden])"));
}

function resetFan() {
  fan.classList.remove("fan-open", "fan-closing", "fan-picking");
  fanMenu.querySelector(".fan-chosen")?.classList.remove("fan-chosen");
  glow?.classList.remove("on");
}

function openFan(focus) {
  if (!fan || fanOpen()) return;
  closeMenus();
  clearTimeout(fanTimer);
  resetFan();
  fanMenu.hidden = false;
  layoutFan();
  scrim.hidden = false;
  fanBtn.setAttribute("aria-expanded", "true");
  void fanMenu.offsetWidth;
  fan.classList.add("fan-open");
  const items = fanItems();
  const cur = items.find(it => it.classList.contains("active"));
  const target = focus === "last" ? items[items.length - 1] : cur || items[0];
  target?.focus({ preventScroll: true });
}

function closeFan(instant, picked) {
  if (!fan || fanMenu.hidden) return;
  clearTimeout(fanTimer);
  fanBtn.setAttribute("aria-expanded", "false");
  const done = () => {
    fanBtn.style.transition = "none";
    setTimeout(() => { fanBtn.style.transition = ""; }, 50);
    resetFan();
    fanMenu.hidden = true;
    scrim.hidden = true;
    syncFanButton();
  };
  if (picked) setTint(picked.style.getPropertyValue("--c"));
  if (instant || reducedMotion()) { done(); return; }
  if (picked) { picked.classList.add("fan-chosen"); fan.classList.add("fan-picking"); }
  fan.classList.add("fan-closing");
  fan.classList.remove("fan-open");
  fanTimer = setTimeout(done, picked ? PICK_MS : CLOSE_MS);
}

if (fan && fanBtn && fanMenu) {
  document.body.appendChild(fan);
  fanBtn.addEventListener("click", e => {
    e.stopPropagation();
    if (fanOpen()) closeFan(); else openFan();
  });
  fanBtn.addEventListener("keydown", e => {
    if (e.key === "ArrowUp") { e.preventDefault(); openFan(); }
  });
  scrim.addEventListener("click", () => { closeFan(); fanBtn.focus({ preventScroll: true }); });
  let replaying = false;
  fanMenu.addEventListener("click", e => {
    const it = e.target.closest(".fan-it");
    if (!it || replaying) return;
    if (reducedMotion()) { closeFan(true); fanBtn.focus({ preventScroll: true }); return; }
    e.stopImmediatePropagation();
    closeFan(false, it);
    fanBtn.focus({ preventScroll: true });
    setTimeout(() => { replaying = true; try { it.click(); } finally { replaying = false; } }, 40);
  }, true);
  const tintFrom = it => { if (it && fanOpen()) { setTint(it.style.getPropertyValue("--c")); moveGlow(it); } };
  fanMenu.addEventListener("focusin", e => tintFrom(e.target.closest(".fan-it")));
  fanMenu.addEventListener("pointermove", e => {
    const it = e.target.closest(".fan-it");
    if (!it) return;
    tintFrom(it);
    if (document.activeElement !== it) it.focus({ preventScroll: true });
  });
  fanMenu.addEventListener("keydown", e => {
    const items = fanItems();
    const i = items.indexOf(document.activeElement);
    const go = j => { e.preventDefault(); items[(j + items.length) % items.length]?.focus(); };
    const col = fanCols.findIndex(list => list.includes(document.activeElement));
    const row = col < 0 ? -1 : fanCols[col].indexOf(document.activeElement);
    const move = d => {
      if (col < 0) return go(0);
      e.preventDefault();
      const list = fanCols[col];
      list[(row + d + list.length) % list.length].focus();
    };
    if (e.key === "ArrowUp") return move(1);
    if (e.key === "ArrowDown") return move(-1);
    if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      e.preventDefault();
      const side = fanCols[col + (e.key === "ArrowLeft" ? 1 : -1)];
      if (col < 0 || !side) return;
      const at = parseFloat(document.activeElement.style.getPropertyValue("--y"));
      const far = el => Math.abs(parseFloat(el.style.getPropertyValue("--y")) - at);
      side.reduce((a, b) => (far(b) < far(a) ? b : a)).focus();
      return;
    }
    if (e.key === "Home") return go(0);
    if (e.key === "End") return go(-1);
    if (e.key === "Escape") { e.stopPropagation(); closeFan(); fanBtn.focus({ preventScroll: true }); return; }
    if (e.key === "Tab") { closeFan(true); fanBtn.focus({ preventScroll: true }); e.preventDefault(); return; }
    if (e.key.length === 1 && !e.ctrlKey && !e.altKey && !e.metaKey && /\S/.test(e.key)) {
      const k = e.key.toLowerCase();
      for (let s = 1; s <= items.length; s++) {
        const it = items[(i + s) % items.length];
        if ((it.querySelector(".tab-lbl")?.textContent || "").trim().toLowerCase().startsWith(k)) { e.preventDefault(); it.focus(); return; }
      }
    }
  });
  document.addEventListener("keydown", e => {
    if (e.key !== "F10" || e.ctrlKey || e.altKey || e.metaKey || $("#titlebar-apps")?.hidden) return;
    e.preventDefault();
    if (fanOpen()) closeFan(); else openFan();
  });
  window.addEventListener("resize", () => { if (fanOpen()) { layoutFan(); glow?.classList.remove("on"); } });

  let queued = false;
  const queue = () => { if (!queued) { queued = true; setTimeout(() => { queued = false; syncFanButton(); if (fanOpen()) layoutFan(); }); } };
  new MutationObserver(queue).observe(fanMenu, { subtree: true, childList: true, attributes: true, attributeFilter: ["hidden", "class", "data-perm-hidden", "data-perm-show"] });
  new MutationObserver(queue).observe(document.documentElement, { attributes: true, attributeFilter: ["data-role", "data-nyaa", "data-perm-reports"] });
  syncFanButton();
}

$("#me-profile")?.addEventListener("click", () => {
  switchTab("profile");
});

$("#me-news")?.addEventListener("click", () => {
  import("./news.js").then(m => m.openNews()).catch(e => toast(`Не удалось открыть: ${e.message}`, "error"));
});

$("#more-settings")?.addEventListener("click", () => $("#open-settings")?.click());

getVersion().then(v => {
  const btn = $("#me-version");
  if (!btn || !v) return;
  const short = v.replace(/\+.*$/, "");
  $("#me-version-n").textContent = short;
  btn.title = `${v}\nСкопировать (пригодится, когда сообщаете об ошибке)`;
  btn.hidden = false;
  btn.addEventListener("click", async () => {
    try { await navigator.clipboard.writeText(`Project ${v}`); toast(`Версия ${short} скопирована.`, "success"); }
    catch (_) { toast("Не удалось скопировать.", "error"); }
  });
}).catch(() => { });

export function setTitlebarIdentity(name) {
  const av = $("#me-avatar");
  const head = $("#me-head");
  if (!av || !head) return;
  const initial = (name || "?").trim().charAt(0).toUpperCase() || "?";
  if (av.getAttribute("data-avatar-for") !== String(state.telegramId || "")) {
    av.removeAttribute("data-avatar-loaded");
    av.textContent = initial;
    av.setAttribute("data-avatar-for", state.telegramId || "");
  } else if (!av.querySelector("img")) {
    av.textContent = initial;
  }
  head.innerHTML = `<b>${esc(name || "Без имени")}</b><span>${state.isAdmin ? "Администратор команды" : "Участник команды"}</span>`;
  loadAvatars(av.parentNode);
}
