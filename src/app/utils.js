import { iconHtml } from "./icons.js";
import { glide, moveRowIcon } from "./icon-moves.js";

export function $(sel) { return document.querySelector(sel); }
export function $all(sel) { return Array.from(document.querySelectorAll(sel)); }

export function fitInViewport(el, margin = 8) {
  if (!el || el.hidden) return;
  el.style.right = ""; el.style.width = "";
  const vw = document.documentElement.clientWidth;
  if (el.offsetWidth > vw - margin * 2) el.style.width = `${Math.max(200, vw - margin * 2)}px`;
  const base = el.offsetParent ? el.offsetParent.getBoundingClientRect().left : 0;
  const left = base + el.offsetLeft, right = left + el.offsetWidth;
  const shift = left < margin ? left - margin : right > vw - margin ? right - (vw - margin) : 0;
  if (shift) el.style.right = `${parseFloat(getComputedStyle(el).right) + shift}px`;
}

export function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

export function plural(n, one, few, many) {
  const a = Math.abs(n), m10 = a % 10, m100 = a % 100;
  if (m10 === 1 && m100 !== 11) return one;
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few;
  return many;
}

export function initials(name) {
  const parts = String(name || "?").trim().split(/\s+/);
  const a = parts[0] ? parts[0][0] : "";
  const b = parts[1] ? parts[1][0] : "";
  return (a + b).toUpperCase() || "?";
}

export function isOverdue(r) {
  if (typeof r.personal_overdue === "boolean") return r.personal_overdue;
  if (!r.deadline || r.status === "completed" || r.status === "cancelled") return false;
  const match = String(r.deadline).match(/^(\d{4}-\d{2}-\d{2})(?:[ T](\d{2}:\d{2}))?/);
  if (!match) return false;
  const dueAt = match[2]
    ? Date.parse(`${match[1]}T${match[2]}:00+03:00`)
    : Date.parse(`${match[1]}T23:59:59+03:00`);
  return Number.isFinite(dueAt) && Date.now() > dueAt;
}

export function pluralColleagues(n) {
  const mod10 = n % 10, mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return "коллега";
  if ([2, 3, 4].includes(mod10) && ![12, 13, 14].includes(mod100)) return "коллеги";
  return "коллег";
}

export function relTime(iso) {
  if (!iso) return "";
  const d = new Date(iso.replace(" ", "T") + (iso.indexOf("Z") === -1 && iso.indexOf("+") === -1 ? "Z" : ""));
  if (isNaN(d.getTime())) return iso;
  const diffMin = Math.round((Date.now() - d.getTime()) / 60000);
  if (diffMin < 1) return "только что";
  if (diffMin < 60) return `${diffMin} мин назад`;
  const diffH = Math.round(diffMin / 60);
  if (diffH < 24) return `${diffH} ч назад`;
  const diffD = Math.round(diffH / 24);
  return `${diffD} дн назад`;
}

export function formatWhen(iso, now = new Date()) {
  if (!iso) return "";
  const s = String(iso);
  const d = new Date(s.replace(" ", "T") + (/[zZ]|[+-]\d\d:?\d\d$/.test(s) ? "" : "Z"));
  if (Number.isNaN(d.getTime())) return s;
  const time = d.toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" });
  const day = x => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(now) - day(d)) / 86400000);
  if (diff === 0) return `сегодня, ${time}`;
  if (diff === 1) return `вчера, ${time}`;
  const date = d.toLocaleDateString("ru-RU", d.getFullYear() === now.getFullYear() ? { day: "numeric", month: "short" } : { day: "numeric", month: "short", year: "numeric" });
  return `${date}, ${time}`;
}

export function formatTime(sec) {
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
}

const NOTE_TIME_RE = /^\[(\d{1,3}):([0-5]\d)(?::([0-5]\d))?\]\s*/;

export function parseNoteTime(text) {
  const m = NOTE_TIME_RE.exec(String(text || ""));
  if (!m) return null;
  const [, a, b, c] = m;
  const seconds = c ? Number(a) * 3600 + Number(b) * 60 + Number(c) : Number(a) * 60 + Number(b);
  return { seconds, label: c ? `${a}:${b}:${c}` : `${a}:${b}`, rest: String(text).slice(m[0].length) };
}

export function noteTimePrefix(seconds) {
  return `[${formatTime(seconds)}] `;
}

export function secondsFromTimeInput(value) {
  const v = String(value || "").trim();
  if (!v) return 0;
  const m = /^(\d{1,3}):([0-5]\d)(?::([0-5]\d))?$/.exec(v);
  if (!m) return null;
  const [, a, b, c] = m;
  return c ? Number(a) * 3600 + Number(b) * 60 + Number(c) : Number(a) * 60 + Number(b);
}

export function epRanges(nums) {
  const n = [...nums].sort((a, b) => a - b);
  const out = [];
  for (const x of n) {
    const last = out[out.length - 1];
    if (last && x === last[1] + 1) last[1] = x; else out.push([x, x]);
  }
  return out.map(([a, b]) => a === b ? `${a}` : `${a}–${b}`).join(", ");
}

export function formatRange(start, end) {
  const dur = end - start;
  if (dur < 1) return `${formatTime(start)} (~${Math.round(dur * 1000)} мс)`;
  return `${formatTime(start)}–${formatTime(end)}`;
}

export const MONTHS_RU = ["", "янв", "фев", "мар", "апр", "мая", "июн", "июл", "авг", "сен", "окт", "ноя", "дек"];

export const STATUS_DOT_CLASS = {
  draft: "draft", working: "work", review: "review",
  revision: "fix", completed: "done", cancelled: "stop",
};

export const PRIORITY_LABELS = { low: "Низкий", normal: "Обычный", high: "Высокий", urgent: "Срочный" };
const prioIcon = d => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${d}"/></svg>`;
export const PRIORITY_ICONS = {
  low: prioIcon("m6 10 6 6 6-6"),
  normal: prioIcon("M6 9.5h12M6 14.5h12"),
  high: prioIcon("m6 15 6-6 6 6"),
  urgent: prioIcon("M13 3 5.5 13.5H12L11 21l7.5-10.5H12L13 3Z"),
};

export const STATUS_COLOR_VAR = {
  draft: "--s-draft", working: "--s-work", review: "--s-review",
  revision: "--s-fix", completed: "--s-done", cancelled: "--s-stop",
};

export const BADGE_RARITY_ORDER = { legendary: 0, epic: 1, rare: 2, common: 3, custom: 0 };

let menuEl = null;
let menuBack = null;
function closeContextMenu() {
  if (menuEl) {
    const back = menuEl.contains(document.activeElement) ? menuBack : null;
    menuEl.remove();
    menuEl = null;
    if (back?.isConnected) back.focus({ preventScroll: true });
  }
  document.removeEventListener("click", closeContextMenu);
  document.removeEventListener("contextmenu", closeOnNextContextMenu, true);
  window.removeEventListener("blur", closeContextMenu);
  window.removeEventListener("scroll", closeContextMenu, true);
  document.removeEventListener("keydown", onMenuKeydown, true);
}
function onMenuKeydown(e) {
  const rows = [...menuEl.querySelectorAll(".context-menu-item")];
  const i = rows.indexOf(document.activeElement);
  const to = { ArrowDown: i + 1, ArrowUp: i < 0 ? -1 : i - 1, Home: 0, End: -1 }[e.key];
  if (to != null) rows[(to + rows.length) % rows.length].focus();
  else if (e.key === "Escape" || e.key === "Tab") closeContextMenu();
  else return;
  e.preventDefault();
  e.stopPropagation();
}
function closeOnNextContextMenu() { closeContextMenu(); }

export function showContextMenu(x, y, items) {
  closeContextMenu();
  menuBack = document.activeElement;
  menuEl = document.createElement("div");
  menuEl.className = "context-menu";
  menuEl.setAttribute("role", "menu");
  menuEl.innerHTML = items.map((it, i) =>
    `<button type="button" role="menuitem" class="context-menu-item${it.danger ? " danger" : ""}${it.on ? " on" : ""}" data-i="${i}">${it.icon ? iconHtml(it.icon) : ""}<span>${esc(it.label)}</span>${it.hint ? `<small>${esc(it.hint)}</small>` : ""}</button>`
  ).join("");
  document.body.appendChild(menuEl);

  const [w, h] = [menuEl.offsetWidth, menuEl.offsetHeight];
  const left = Math.max(8, Math.min(x, window.innerWidth - w - 8));
  const top = Math.max(8, Math.min(y, window.innerHeight - h - 8));
  menuEl.style.left = `${left}px`;
  menuEl.style.top = `${top}px`;
  menuEl.style.transformOrigin = `${x - left}px ${y - top}px`;

  glide(menuEl, ".context-menu-item");
  menuEl.querySelectorAll(".context-menu-item").forEach(btn => {
    const item = items[Number(btn.dataset.i)];
    const stir = () => moveRowIcon(btn.querySelector(".ei"), item.icon);
    btn.addEventListener("pointerenter", stir);
    btn.addEventListener("focus", stir);
    btn.addEventListener("click", () => {
      closeContextMenu();
      if (item && item.action) item.action();
    });
  });
  setTimeout(() => {
    document.addEventListener("click", closeContextMenu);
    document.addEventListener("contextmenu", closeOnNextContextMenu, true);
    window.addEventListener("blur", closeContextMenu);
    window.addEventListener("scroll", closeContextMenu, true);
    document.addEventListener("keydown", onMenuKeydown, true);
  }, 0);
}

export function pipelinePct(r) {
  const roles = r.pipeline_roles || [];
  if (!roles.length || (r.pipeline_stage == null && r.pipeline_done == null)) return null;
  return Math.round((Math.min(roles.length, Math.max(r.pipeline_stage ?? 0, r.pipeline_done ?? 0)) / roles.length) * 100);
}

const WEEKDAY = ["в воскресенье", "в понедельник", "во вторник", "в среду", "в четверг", "в пятницу", "в субботу"];
export function whenText(iso) {
  const d = new Date(iso), day = x => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const n = Math.round((day(d) - day(new Date())) / 864e5);
  const at = d.toLocaleTimeString("ru", { hour: "2-digit", minute: "2-digit" });
  const date = n === 0 ? "сегодня" : n === 1 ? "завтра" : n > 1 && n < 7 ? WEEKDAY[d.getDay()] : d.toLocaleDateString("ru", { day: "numeric", month: "long" });
  return `${date} в ${at}`;
}
