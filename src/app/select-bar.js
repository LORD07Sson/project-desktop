import { toast } from "./api.js";
import { esc } from "./utils.js";
import { tabAllowed } from "./tabs.js";
import { searchNyaa } from "./nyaa.js";
import { still } from "./motion.js";

const KEY = "project-select-bar";
const QUERY_MAX = 90;
const HITS_MAX = 400;
const svg = d => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${d}"/></svg>`;
const ICON = {
  copy: svg("M9 9h10v11H9zM5 15V4h10"),
  done: svg("m5 12.5 4.5 4.5L19 7.5"),
  quote: svg("M20 5H4v11h4v4l5-4h7zM9 9v3M14 9v3"),
  nyaa: svg("M6 4v8a6 6 0 0 0 12 0V4h-4v8a2 2 0 0 1-4 0V4zM6 8h4M14 8h4"),
  up: svg("m6 15 6-6 6 6"),
  down: svg("m6 9 6 6 6-6"),
  x: svg("M6 6l12 12M18 6 6 18"),
};

let bar = null, text = "", scope = null, hits = [], at = -1, raf = 0, moving = false;

export function selectBarOn() {
  try { return localStorage.getItem(KEY) !== "0"; } catch (_) { return true; }
}
export function setSelectBar(on) {
  try { localStorage.setItem(KEY, on ? "1" : "0"); } catch (_) { }
  if (!on) hide();
}

const selection = () => {
  const s = window.getSelection();
  return s && s.rangeCount && !s.isCollapsed ? s : null;
};

function paintHits() {
  if (!window.CSS?.highlights) return;
  if (hits.length > 1) window.CSS.highlights.set("sb-hit", new window.Highlight(...hits.filter((_, i) => i !== at)));
  else window.CSS.highlights.delete("sb-hit");
}

function collect() {
  hits = [];
  at = -1;
  const q = text.toLowerCase();
  const range = selection()?.getRangeAt(0);
  if (!range || q.length < 2 || text.length > QUERY_MAX || /\n/.test(text)) return;
  const walk = document.createTreeWalker(scope, window.NodeFilter.SHOW_TEXT);
  for (let n = walk.nextNode(); n && hits.length < HITS_MAX; n = walk.nextNode()) {
    const low = n.data.toLowerCase();
    let i = low.length === n.data.length ? low.indexOf(q) : -1;
    if (i < 0) continue;
    const host = n.parentElement;
    if (!host || host.closest("script, style, textarea, .sb") || !host.checkVisibility({ visibilityProperty: true, opacityProperty: true }) || getComputedStyle(host).userSelect === "none") continue;
    for (; i >= 0; i = low.indexOf(q, i + q.length)) {
      const r = document.createRange();
      r.setStart(n, i);
      r.setEnd(n, i + q.length);
      hits.push(r);
    }
  }
  at = hits.findIndex(r => r.compareBoundaryPoints(window.Range.END_TO_START, range) < 0 && r.compareBoundaryPoints(window.Range.START_TO_END, range) > 0);
}

function step(by) {
  collect();
  if (hits.length < 2) return;
  at = (Math.max(0, at) + by + hits.length) % hits.length;
  const r = hits[at];
  moving = true;
  const s = window.getSelection();
  s.removeAllRanges();
  s.addRange(r.cloneRange());
  r.startContainer.parentElement.scrollIntoView({ block: "center", behavior: still() ? "auto" : "smooth" });
  bar.querySelector(".sb-n").textContent = `${at + 1}/${hits.length}`;
  paintHits();
  place();
  requestAnimationFrame(() => { moving = false; });
}

function place() {
  const s = selection();
  if (!bar || !s) return;
  const rects = [...s.getRangeAt(0).getClientRects()].filter(r => r.width > 1);
  const box = s.getRangeAt(0).getBoundingClientRect();
  const first = rects[0] || box, last = rects.at(-1) || box;
  const w = bar.offsetWidth, h = bar.offsetHeight;
  const above = first.top - h - 10 > 44;
  const ref = above ? first : last;
  const x = Math.max(8, Math.min(ref.left + ref.width / 2 - w / 2, window.innerWidth - w - 8));
  const y = Math.max(44, Math.min(above ? first.top - h - 10 : last.bottom + 10, window.innerHeight - h - 8));
  bar.dataset.side = above ? "top" : "bottom";
  bar.style.translate = `${Math.round(x)}px ${Math.round(y)}px`;
}

export function hide() {
  if (!bar) return;
  const old = bar;
  bar = null;
  hits = [];
  window.CSS?.highlights?.delete("sb-hit");
  old.classList.add("out");
  setTimeout(() => old.remove(), still() ? 0 : 170);
}

const field = () => {
  const note = scope?.querySelector("#note-new");
  if (note) return { el: note, label: "В заметку" };
  const chat = scope?.querySelector("#ms-input");
  return chat && !chat.disabled ? { el: chat, label: "В сообщение" } : null;
};

function quote(target) {
  const el = target.el;
  const cut = text.length > 400 ? `${text.slice(0, 400).trim()}…` : text;
  const lead = el.value && !/\s$/.test(el.value) ? `${el.value} ` : el.value;
  el.value = `${lead}«${cut.replace(/\s+/g, " ")}» `;
  el.dispatchEvent(new window.Event("input", { bubbles: true }));
  window.getSelection().removeAllRanges();
  hide();
  el.scrollIntoView({ block: "center", behavior: still() ? "auto" : "smooth" });
  el.focus({ preventScroll: true });
  el.setSelectionRange(el.value.length, el.value.length);
}

async function run(act, btn) {
  const q = text.replace(/\s+/g, " ");
  if (act === "copy") {
    try { await navigator.clipboard.writeText(text); } catch (_) { toast("Не удалось скопировать.", "error"); return; }
    btn.classList.add("done");
    btn.innerHTML = `${ICON.done}<span>Скопировано</span>`;
    const mine = bar;
    setTimeout(() => { if (bar === mine) hide(); }, 900);
  } else if (act === "quote") { const t = field(); if (t) quote(t); }
  else if (act === "nyaa") { hide(); searchNyaa(q); }
  else if (act === "prev") step(-1);
  else if (act === "next") step(1);
  else if (act === "close") { window.getSelection().removeAllRanges(); hide(); }
}

function show() {
  const s = selection();
  text = s ? s.toString().trim() : "";
  const host = s && (s.anchorNode?.nodeType === 1 ? s.anchorNode : s.anchorNode?.parentElement);
  if (!host || text.length < 2 || !/[\p{L}\p{N}]/u.test(text) || host.closest("input, textarea, [contenteditable='true'], .cmdk-overlay, #auth-screen, .sb")) { hide(); return; }
  const next = host.closest(".overlay .sheet") || host.closest(".tab-panel.active");
  if (!next) { hide(); return; }
  scope = next;
  bar?.remove();
  collect();
  const line = text.length <= QUERY_MAX && !/\n/.test(text);
  const target = field();
  const btn = (act, label) => `<button type="button" data-sb="${act}">${ICON[act]}<span>${label}</span></button>`;
  const go = line && tabAllowed("nyaa") ? btn("nyaa", "Искать на Nyaa") : "";
  bar = document.createElement("div");
  bar.className = "sb";
  bar.setAttribute("role", "toolbar");
  bar.setAttribute("aria-label", "Действия с выделенным текстом");
  bar.innerHTML = `
    ${hits.length > 1 && at >= 0 ? `<div class="sb-row"><div class="sb-box sb-strip">
      <span class="sb-q">${esc(text)}</span><span class="sb-n">${at + 1}/${hits.length}</span>
      <button type="button" data-sb="prev" aria-label="Предыдущее совпадение" title="Предыдущее совпадение">${ICON.up}</button>
      <button type="button" data-sb="next" aria-label="Следующее совпадение" title="Следующее совпадение">${ICON.down}</button>
      <button type="button" data-sb="close" aria-label="Закрыть" title="Закрыть">${ICON.x}</button>
    </div></div>` : ""}
    <div class="sb-row">
      <div class="sb-box">${btn("copy", "Копировать")}${target ? btn("quote", target.label) : ""}</div>
      ${go ? `<div class="sb-box">${go}</div>` : ""}
    </div>`;
  bar.addEventListener("pointerdown", e => e.preventDefault());
  bar.addEventListener("mousedown", e => e.preventDefault());
  bar.addEventListener("click", e => {
    const b = e.target.closest("[data-sb]");
    e.stopPropagation();
    if (b) run(b.dataset.sb, b);
  });
  document.body.append(bar);
  const boxes = [...bar.querySelectorAll(".sb-row")].reverse().flatMap(r => [...r.children]);
  boxes.forEach((b, i) => { b.style.setProperty("--i", i); b.style.setProperty("--tilt", `${i % 2 ? 5 : -5}deg`); });
  paintHits();
  place();
}

document.addEventListener("pointerup", e => {
  if (e.button !== 0 || !selectBarOn() || e.target.closest?.(".sb")) return;
  setTimeout(() => { if (selection()) show(); }, 0);
});
document.addEventListener("keyup", e => {
  if (!selectBarOn() || !(e.shiftKey && /^(Arrow|Home|End)/.test(e.key))) return;
  if (selection()) show();
});
document.addEventListener("pointerdown", e => { if (bar && !e.target.closest?.(".sb")) hide(); }, true);
document.addEventListener("selectionchange", () => { if (bar && !moving && !selection()) hide(); });
document.addEventListener("keydown", e => {
  if (!bar || e.key !== "Escape") return;
  e.stopImmediatePropagation();
  e.preventDefault();
  window.getSelection().removeAllRanges();
  hide();
}, true);
document.addEventListener("project:tab", hide);
const follow = () => {
  if (!bar || raf) return;
  raf = requestAnimationFrame(() => { raf = 0; place(); });
};
document.addEventListener("scroll", follow, true);
window.addEventListener("resize", follow);
