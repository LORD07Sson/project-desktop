import { apiPost, toast } from "./api.js";
import { esc, plural } from "./utils.js";
import { still } from "./motion.js";
import { rollText } from "./roll-digits.js";

const MAX = 200;
const PASTE_MAX = 30;

export function checklistItemHtml(item, editable = true) {
  return `<div class="checklist-item${item.done ? " done" : ""}" data-id="${item.id}">
    ${editable ? `<input type="checkbox" ${item.done ? "checked" : ""} aria-label="${esc(item.text)}">` : `<span class="rd-check-readonly" role="img" aria-label="${item.done ? "Готово" : "Не готово"}">${item.done ? "✓" : "○"}</span>`}
    <span class="ck-text"><span>${esc(item.text)}</span></span>
    ${editable ? `<button type="button" class="icon-btn" data-checklist-del="${item.id}" title="Удалить пункт" aria-label="Удалить пункт">✕</button>` : ""}
  </div>`;
}

export function checklistHtml(items, editable) {
  return `<div class="rd-sec rd-checklist${items.length ? "" : " empty"}">
    <h3>Чек-лист <span class="ck-n"${items.length ? "" : " hidden"}><svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="7.5"/><circle class="v" cx="10" cy="10" r="7.5" pathLength="100"/></svg><b></b></span></h3>
    <div id="checklist-list">${items.map(item => checklistItemHtml(item, editable)).join("")}</div>
    ${editable ? `<div class="add-row">
      <input id="checklist-new" maxlength="${MAX}">
      <button type="button" class="btn" id="checklist-add" aria-label="Добавить пункт">+</button>
    </div>` : ""}
  </div>`;
}

const rand = seed => {
  let a = (seed * 2654435761) >>> 0;
  return () => { a = (a * 1664525 + 1013904223) >>> 0; return a / 4294967296 - .5; };
};

function linesOf(text) {
  const range = document.createRange();
  range.selectNodeContents(text);
  const lines = [];
  for (const r of range.getClientRects()) {
    if (r.width < 2) continue;
    const mate = lines.find(l => Math.abs(l.top - r.top) < r.height * .5);
    if (mate) { mate.right = Math.max(mate.right, r.right); mate.left = Math.min(mate.left, r.left); }
    else lines.push({ top: r.top, left: r.left, right: r.right, height: r.height });
  }
  return lines;
}

function scrawl(x, y, w, h, rnd) {
  const mid = y + h * .55;
  const at = (px, fy) => `${(x + px).toFixed(1)} ${(mid + h * (fy + rnd() * .1)).toFixed(1)}`;
  const loops = w < 60 ? 0 : Math.min(3, Math.round(w / 170) + 1);
  const back = Math.min(24, w * .16);
  let d = `M${at(-3, .1)}`;
  let from = -3;
  for (let i = 1; i <= loops; i++) {
    const top = w * i / (loops + 1) + back / 2 + rnd() * back;
    const low = top - back;
    d += `C${at(from + (top - from) * .35, -.02)} ${at(top - back * .7, -.3)} ${at(top, -.3)}C${at(top + 5, -.28)} ${at(low - 5, .3)} ${at(low, .3)}`;
    from = low;
  }
  return `${d}C${at(from + (w - from) * .3, .26)} ${at(w * .82 + from * .18, -.02)} ${at(w + 4, -.06)}`;
}

export function strike(item, play) {
  const host = item.querySelector(".ck-text");
  host.querySelector("svg")?.remove();
  if (!item.classList.contains("done") || !host.offsetParent) return;
  const box = host.getBoundingClientRect();
  const k = host.offsetWidth / box.width || 1;
  const rnd = rand(Number(item.dataset.id) || 7);
  const lines = linesOf(host.firstElementChild);
  const all = lines.reduce((n, l) => n + l.right - l.left, 0) || 1;
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("class", "ck-scrawl");
  svg.setAttribute("aria-hidden", "true");
  svg.innerHTML = lines.map(l => `<path pathLength="1" d="${scrawl((l.left - box.left) * k, (l.top - box.top) * k, (l.right - l.left) * k, l.height * k, rnd)}"/>`).join("");
  host.append(svg);
  if (!play || still()) return;
  const total = Math.min(760, 300 + all * .55);
  let at = 0;
  [...svg.children].forEach((p, i) => {
    const ms = total * (lines[i].right - lines[i].left) / all;
    p.animate([{ strokeDashoffset: 1 }, { strokeDashoffset: 0 }], { duration: ms, delay: at, easing: "cubic-bezier(.4, .1, .4, 1)", fill: "backwards" });
    at += ms;
  });
}

function unstrike(item) {
  const svg = item.querySelector(".ck-scrawl");
  if (!svg) return;
  if (still()) { svg.remove(); return; }
  svg.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 160 }).finished.then(() => svg.remove(), () => svg.remove());
}

export function wireChecklist(sec, publicId, editable) {
  const list = sec.querySelector("#checklist-list");
  const field = sec.querySelector("#checklist-new");
  const count = sec.querySelector(".ck-n");
  const rows = () => [...list.querySelectorAll(".checklist-item:not(.leaving)")];
  const path = `/report/${publicId}/checklist`;
  let was = null;

  const tally = () => {
    const all = rows();
    const done = all.filter(r => r.classList.contains("done")).length;
    const full = all.length > 0 && done === all.length;
    sec.classList.toggle("empty", !all.length);
    count.hidden = !all.length;
    count.classList.toggle("full", full);
    count.querySelector(".v").style.strokeDasharray = `${all.length ? done / all.length * 100 : 0} 100`;
    rollText(count.querySelector("b"), `${done} из ${all.length}`.replace(/ /g, "\u00a0"));
    if (field) field.placeholder = all.length ? "Ещё пункт…" : "+ Добавить пункт: например, «сверить имена»";
    if (full && was === false && !still()) count.animate([{ scale: 1 }, { scale: 1.22 }, { scale: 1 }], { duration: 420, easing: "cubic-bezier(.3, 1.6, .5, 1)" });
    was = full;
  };

  const paint = (row, done, play) => {
    row.classList.toggle("done", done);
    row.querySelector("input").checked = done;
    if (done) strike(row, play); else unstrike(row);
    tally();
  };

  const toggle = row => {
    const want = !row.classList.contains("done");
    paint(row, want, true);
    row.want = want;
    if (row.sending) return;
    row.sending = true;
    (async () => {
      let real = !want;
      try {
        while (row.isConnected && real !== row.want) real = !!(await apiPost(`${path}/${row.dataset.id}/toggle`, {})).done;
      } catch (e) {
        if (row.isConnected) paint(row, real, false);
        toast(`Не удалось изменить пункт: ${e.message}`, "error");
      }
      row.sending = false;
    })();
  };

  const wire = row => {
    row.addEventListener("click", e => {
      if (e.target.closest("[data-checklist-del]")) { drop(row); return; }
      if (e.target.matches("input")) e.preventDefault();
      const picked = window.getSelection();
      if (picked && !picked.isCollapsed && row.contains(picked.anchorNode)) return;
      setTimeout(() => toggle(row));
    });
  };

  const put = (id, text) => {
    list.insertAdjacentHTML("beforeend", checklistItemHtml({ id, text, done: false }));
    const row = list.lastElementChild;
    wire(row);
    if (!still()) row.animate([{ height: "0", opacity: 0, transform: "translateY(-6px)" }, { height: `${row.offsetHeight}px`, opacity: 1, transform: "none" }], { duration: 240, easing: "cubic-bezier(.2, .8, .25, 1)" });
    tally();
  };

  const add = async text => {
    const { id } = await apiPost(path, { text });
    put(id, text);
  };

  async function drop(row) {
    const text = row.querySelector(".ck-text > span").textContent;
    row.classList.add("leaving");
    tally();
    try {
      await apiPost(`${path}/${row.dataset.id}/delete`, {});
    } catch (e) {
      row.classList.remove("leaving");
      tally();
      toast(`Не удалось удалить пункт: ${e.message}`, "error");
      return;
    }
    const next = row.nextElementSibling || row.previousElementSibling;
    const focused = row.contains(document.activeElement);
    const gone = () => { row.remove(); if (focused) (next?.querySelector("input") || field).focus({ preventScroll: true }); };
    if (still()) gone();
    else row.animate([{ height: `${row.offsetHeight}px`, opacity: 1 }, { height: "0", paddingBlock: "0", marginBlock: "0", opacity: 0 }], { duration: 200, easing: "ease-in" }).finished.then(gone, gone);
    toast("Пункт удалён.", "info", { label: "Вернуть", onClick: () => add(text).catch(e => toast(`Не удалось вернуть пункт: ${e.message}`, "error")) });
  }

  if (editable) {
    rows().forEach(wire);
    const button = sec.querySelector("#checklist-add");
    const send = async () => {
      const text = field.value.trim();
      if (!text || button.disabled) return;
      button.disabled = true;
      field.value = "";
      try { await add(text); } catch (e) { field.value = field.value || text; toast(`Не удалось добавить пункт: ${e.message}`, "error"); }
      button.disabled = false;
    };
    button.addEventListener("click", () => { send(); field.focus(); });
    field.addEventListener("keydown", e => {
      if (e.key === "Enter" && !e.isComposing) { e.preventDefault(); send(); }
    });
    field.addEventListener("paste", async e => {
      const lines = (e.clipboardData?.getData("text") || "").split(/\r?\n/)
        .map(l => l.replace(/^\s*(?:[-–—•*]|\d{1,2}[.)]|\[[ xх]?\])\s+/i, "").trim().slice(0, MAX)).filter(Boolean);
      if (lines.length < 2) return;
      e.preventDefault();
      const take = lines.slice(0, PASTE_MAX);
      let n = 0;
      try { for (const l of take) { await add(l); n++; } } catch (err) { toast(`Добавлено ${n} из ${take.length}: ${err.message}`, "error"); return; }
      toast(`Добавлено ${n} ${plural(n, "пункт", "пункта", "пунктов")}${lines.length > take.length ? `, остальные ${lines.length - take.length} не поместились` : ""}.`, "success");
    });
  }

  tally();
  let width = 0;
  const seen = new ResizeObserver(() => {
    if (!list.isConnected) { seen.disconnect(); return; }
    if (list.offsetWidth === width) return;
    width = list.offsetWidth;
    rows().forEach(r => strike(r, false));
  });
  seen.observe(list);
  document.fonts?.ready.then(() => rows().forEach(r => strike(r, false)));
}
