import { glyph, still } from "./motion.js";
import { rollText } from "./roll-digits.js";

const PAGES = 12;
const fold = s => s.toLowerCase().replace(/ё/g, "е");
const icon = d => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${d}"/></svg>`;

export function createFind({ stage, box, older, hasMore }) {
  const bar = document.createElement("div");
  bar.className = "ms-find";
  bar.setAttribute("role", "search");
  bar.innerHTML = `
    <svg class="ms-find-ic" viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>
    <input type="text" placeholder="Найти в переписке" aria-label="Найти в переписке" maxlength="80">
    <span class="ms-find-n" aria-live="polite" hidden><b></b><i></i></span>
    <button type="button" data-f="-1" title="Раньше (Enter)" aria-label="Раньше">${icon("m6 15 6-6 6 6")}</button>
    <button type="button" data-f="1" title="Позже (Shift+Enter)" aria-label="Позже">${icon("m6 9 6 6 6-6")}</button>
    <button type="button" data-f="0" title="Закрыть (Esc)" aria-label="Закрыть поиск">${icon("M6 6l12 12M18 6 6 18")}</button>`;
  const input = bar.querySelector("input");
  const count = bar.querySelector(".ms-find-n");
  const marks = window.CSS?.highlights;
  let hits = [];
  let at = -1;
  let busy = false;
  let alive = true;
  let timer = 0;

  const collect = () => {
    const q = fold(input.value.trim());
    hits = [];
    if (q.length < 2) return;
    for (const el of box.querySelectorAll(".ms-msg:not([data-local]) .ms-text")) {
      const walk = document.createTreeWalker(el, window.NodeFilter.SHOW_TEXT);
      while (walk.nextNode()) {
        const node = walk.currentNode;
        const text = fold(node.nodeValue);
        for (let i = text.indexOf(q); i >= 0; i = text.indexOf(q, i + q.length)) {
          const range = document.createRange();
          range.setStart(node, i);
          range.setEnd(node, i + q.length);
          hits.push(range);
        }
      }
    }
  };
  const paint = () => {
    const typed = input.value.trim().length > 1;
    count.hidden = !typed;
    bar.classList.toggle("none", typed && !hits.length && !busy);
    if (busy) { count.innerHTML = `${glyph("read")}<i>читаю раньше</i>`; }
    else if (hits.length) {
      if (!count.querySelector("b")) count.innerHTML = "<b></b><i></i>";
      rollText(count.querySelector("b"), hits.length - at);
      count.querySelector("i").textContent = ` из ${hits.length}${hasMore() ? "+" : ""}`;
    } else count.innerHTML = `<i>${hasMore() ? "пока нет" : "не нашлось"}</i>`;
    bar.querySelector('[data-f="-1"]').disabled = busy || !typed || (at <= 0 && !hasMore());
    bar.querySelector('[data-f="1"]').disabled = busy || at >= hits.length - 1;
    if (!marks) return;
    marks.set("ms-find", new window.Highlight(...hits));
    if (hits[at]) marks.set("ms-find-now", new window.Highlight(hits[at])); else marks.delete("ms-find-now");
  };
  const show = () => {
    const r = hits[at]?.getBoundingClientRect();
    if (!r) return;
    const b = box.getBoundingClientRect();
    if (r.top < b.top + 64 || r.bottom > b.bottom - 24) box.scrollTo({ top: box.scrollTop + r.top - b.top - b.height * .4, behavior: still() ? "auto" : "smooth" });
  };
  const step = async dir => {
    if (busy) return;
    if (dir > 0) { if (at < hits.length - 1) at++; paint(); show(); return; }
    if (at > 0) { at--; paint(); show(); return; }
    if (input.value.trim().length < 2) return;
    const had = hits.length;
    busy = true;
    paint();
    for (let i = 0; i < PAGES && alive && hasMore() && hits.length === had; i++) {
      if (!await older()) break;
      collect();
    }
    busy = false;
    if (!alive) return;
    at = hits.length - had - 1;
    if (at < 0) at = hits.length ? 0 : -1;
    paint();
    show();
  };
  const close = () => {
    alive = false;
    clearTimeout(timer);
    marks?.delete("ms-find");
    marks?.delete("ms-find-now");
    bar.classList.add("out");
    setTimeout(() => bar.remove(), still() ? 0 : 160);
  };

  input.addEventListener("input", () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      collect();
      at = hits.length - 1;
      paint();
      show();
      if (!hits.length && hasMore() && input.value.trim().length > 1) timer = setTimeout(() => step(-1), 450);
    }, 90);
  });
  input.addEventListener("keydown", e => {
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); api.onclose(); }
    else if (e.key === "Enter" || e.key === "ArrowUp" || e.key === "ArrowDown") {
      e.preventDefault();
      step(e.key === "ArrowDown" || (e.key === "Enter" && e.shiftKey) ? 1 : -1);
    }
  });
  bar.addEventListener("click", e => {
    const b = e.target.closest("[data-f]");
    if (!b) return;
    if (b.dataset.f === "0") api.onclose(); else step(Number(b.dataset.f));
  });
  stage.append(bar);
  paint();

  const api = {
    close,
    onclose: close,
    focus(text) {
      if (text) { input.value = text; input.dispatchEvent(new window.Event("input")); }
      input.focus();
      input.select();
    },
    refresh() {
      if (busy || !input.value.trim()) return;
      const fromEnd = hits.length - at;
      collect();
      at = hits.length ? Math.max(0, hits.length - fromEnd) : -1;
      paint();
    },
  };
  return api;
}
