import { esc, plural } from "./utils.js";
import { imgProxy, titleArt } from "./title-page.js";
import { still } from "./motion.js";

const DAY_MS = 86400000;
const WEEK = ["вс", "пн", "вт", "ср", "чт", "пт", "сб"];
const pad2 = n => String(n).padStart(2, "0");

export function daysLeft(deadline, today) {
  if (!deadline) return null;
  return Math.round((Date.parse(deadline.slice(0, 10)) - Date.parse(today)) / DAY_MS);
}

export function dueAt(deadline) {
  const m = String(deadline || "").match(/^(\d{4}-\d{2}-\d{2})(?:[ T](\d{2}:\d{2}))?/);
  if (!m) return null;
  const at = Date.parse(m[2] ? `${m[1]}T${m[2]}:00+03:00` : `${m[1]}T23:59:59+03:00`);
  return Number.isFinite(at) ? at : null;
}

export const isLate = deadline => { const at = dueAt(deadline); return at !== null && Date.now() > at; };

export function dueText(left, deadline = "") {
  if (left === null) return "без срока";
  if (left < 0) return `просрочено на ${-left} ${plural(-left, "день", "дня", "дней")}`;
  if (left === 0) return deadline && isLate(deadline) ? "просрочено сегодня" : "сегодня";
  if (left === 1) return "завтра";
  return `через ${left} ${plural(left, "день", "дня", "дней")}`;
}

export function untilDue(deadline) {
  const sec = Math.floor((dueAt(deadline) - Date.now()) / 1000);
  const n = Math.abs(sec);
  return `${sec < 0 ? "−" : ""}${pad2(Math.floor(n / 3600))}:${pad2(Math.floor((n % 3600) / 60))}:${pad2(n % 60)}`;
}

function weigh(it, today, step, lines) {
  const left = daysLeft(it.deadline, today);
  const why = [];
  let n = 0;
  const add = (points, text) => { n += points; if (text) why.push(text); };
  if (left === null) add(5);
  else if (left < 0) add(100 + Math.min(20, -left), dueText(left));
  else if (left === 0) add(isLate(it.deadline) ? 105 : 90, isLate(it.deadline) ? "срок вышел сегодня" : "срок сегодня");
  else if (left === 1) add(70, "срок завтра");
  else if (left <= 3) add(50, `срок ${dueText(left)}`);
  else if (left <= 7) add(30, `срок ${dueText(left)}`);
  else add(10, `срок ${dueText(left)}`);
  if (it.status === "revision") add(16, "вернули на правки");
  if (it.priority === "urgent") add(15, "срочная");
  else if (it.priority === "high") add(6, "высокий приоритет");
  if (step === "В работе") add(8, "вы её уже начали");
  if (lines) add(lines.n <= 25 ? 6 : 0, lines.n <= 25 ? `всего ${lines.n} ${plural(lines.n, "реплика", "реплики", "реплик")}` : `${lines.n} ${plural(lines.n, "реплика", "реплики", "реплик")}`);
  return { it, n, why };
}

export function rank(items, today, stepOf, linesOf) {
  return items.map(it => weigh(it, today, stepOf(it), linesOf(it))).sort((a, b) => b.n - a.n);
}

export function leadHtml(pick, { many, actions }) {
  const { it, why } = pick;
  const src = it.poster_url ? imgProxy(it.poster_url) : "";
  const art = [titleArt(it.title_id, "banner", 1440), src].filter(Boolean).map(u => `url('${esc(u)}')`).join(",");
  const ep = it.title_name ? it.episode : "";
  return `<section class="kd-gl q-lead" data-q-lead="${esc(it.public_id)}">
    ${art ? `<span class="q-lead-art" style="background-image:${art}"></span>` : ""}
    ${src ? `<img class="q-lead-pc" src="${esc(src)}" alt="">` : `<span class="q-lead-pc"></span>`}
    <div class="q-lead-t">
      <span class="kd-label">С чего начать</span>
      <h2>${esc(it.title_name || it.title)}</h2>
      <p>${esc([ep, it.role].filter(Boolean).join(" · ") || it.public_id)}</p>
      <div class="q-why">${why.map((w, i) => `<span style="--i:${i}"${i ? "" : ' class="top"'}>${esc(w)}</span>`).join("")}</div>
    </div>
    <div class="q-lead-ac">${actions}${many ? `<button type="button" class="btn ghost" data-q-other>Показать другую</button>` : ""}</div>
  </section>`;
}

export function swapLead(box, html) {
  const old = box.firstElementChild;
  box.innerHTML = html;
  const now = box.firstElementChild;
  if (!old || still()) return;
  old.classList.add("q-lead-old");
  box.append(old);
  const ease = "cubic-bezier(.3,.8,.3,1)";
  old.animate([{ opacity: 1, transform: "none" }, { opacity: 0, transform: "translateX(-36px) scale(.98)" }], { duration: 240, easing: ease, fill: "forwards" }).finished.finally(() => old.remove());
  now.animate([{ opacity: 0, transform: "translateX(44px) scale(.98)" }, { opacity: 1, transform: "none" }], { duration: 380, easing: ease });
}

export function lineHtml(items, today, attr) {
  const start = Date.parse(today);
  const days = Array.from({ length: 14 }, (_, i) => ({ i, list: [] }));
  const late = [];
  for (const it of items) {
    const left = daysLeft(it.deadline, today);
    if (left === null || left > 13) continue;
    if (left < 0) late.push(it); else days[left].list.push(it);
  }
  const used = days.filter(d => d.list.length);
  if (!used.length && !late.length) return "";
  const last = used.length ? used[used.length - 1].i : 0;
  const pin = it => {
    const name = it.title_name || it.title || it.public_id;
    const src = it.poster_url ? imgProxy(it.poster_url) : "";
    return `<button type="button" class="q-pin" ${attr}="${esc(it.public_id)}" title="${esc([name, it.episode && it.title_name ? it.episode : "", it.role].filter(Boolean).join(" · "))}" aria-label="${esc(name)}">${src ? `<img src="${esc(src)}" alt="" loading="lazy">` : `<i>${esc(name.slice(0, 1).toUpperCase())}</i>`}</button>`;
  };
  const cell = (cls, top, bottom, list) => `<div class="q-day${cls}"><small>${top}</small><b>${bottom}</b><i class="q-knot"></i><div class="q-pins">${list.slice(0, 3).map(pin).join("")}${list.length > 3 ? `<em>+${list.length - 3}</em>` : ""}</div></div>`;
  return `<div class="q-line" style="--cells:${days.length + (late.length ? 1 : 0)};--to:${last + (late.length ? 1 : 0)}">
    <span class="q-wire"><i></i></span>
    ${late.length ? cell(" late full", "просрочено", late.length, late) : ""}
    ${days.map(d => {
      const at = new Date(start + d.i * DAY_MS);
      const wd = at.getUTCDay();
      return cell(`${d.i ? "" : " now"}${d.list.length ? " full" : ""}${wd === 0 || wd === 6 ? " off" : ""}`, d.i ? WEEK[wd] : "сегодня", at.getUTCDate(), d.list);
    }).join("")}
  </div>`;
}
