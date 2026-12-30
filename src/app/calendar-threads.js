import { apiPost, toast } from "./api.js";
import { esc, plural } from "./utils.js";
import { still } from "./motion.js";

const DAYS = 14;
const MONTHS = ["января", "февраля", "марта", "апреля", "мая", "июня", "июля", "августа", "сентября", "октября", "ноября", "декабря"];
const WD = ["воскресенье", "понедельник", "вторник", "среда", "четверг", "пятница", "суббота"];
const dayName = d => `${d.getDate()} ${MONTHS[d.getMonth()]}`;
const open = r => r.status !== "completed" && r.status !== "cancelled";

export function loadOf(reports, skip) {
  const days = new Map();
  for (const r of reports) {
    if (!open(r) || !r.deadline || r.public_id === skip) continue;
    const key = String(r.deadline).slice(0, 10);
    const day = days.get(key) || { n: 0, people: new Map() };
    day.n++;
    for (const w of r.waiting_for || []) {
      const p = day.people.get(w.telegram_id) || { name: w.name, n: 0 };
      p.n++;
      day.people.set(w.telegram_id, p);
    }
    days.set(key, day);
  }
  return days;
}

export function clashOf(day) {
  if (!day) return "";
  const busy = [...day.people.values()].filter(p => p.n > 1).sort((a, b) => b.n - a.n);
  if (!busy.length) return "";
  const head = busy.slice(0, 2).map(p => `${p.name}: ${p.n} ${plural(p.n, "серия", "серии", "серий")}`).join(", ");
  return busy.length > 2 ? `${head} и ещё ${busy.length - 2}` : head;
}

export function wireThreads(gantt, side) {
  const body = gantt.querySelector(".kcal-body");
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("class", "kcal-thr");
  svg.setAttribute("aria-hidden", "true");
  body.append(svg);
  let now = "";
  const box = el => {
    const [a, b] = [el.getBoundingClientRect(), body.getBoundingClientRect()];
    const k = body.offsetWidth / b.width || 1;
    return { x: (a.left - b.left) * k, y: (a.top - b.top) * k, w: a.width * k, h: a.height * k };
  };
  const show = id => {
    if (id === now) return;
    now = id;
    gantt.querySelectorAll(".kin").forEach(el => el.classList.remove("kin"));
    const kin = id ? [...gantt.querySelectorAll(`[data-tl="${id}"]`)].filter(el => el.offsetParent) : [];
    gantt.classList.toggle("focus", kin.length > 1);
    if (kin.length < 2) { svg.classList.remove("on"); return; }
    kin.forEach(el => el.classList.add("kin"));
    const air = kin.filter(el => el.matches(".kcal-air-t"));
    const rows = kin.filter(el => el.matches(".kcal-r"));
    const paths = [];
    for (let i = 1; i < air.length; i++) {
      const [a, b] = [box(air[i - 1]), box(air[i])];
      const [x1, x2, y] = [a.x + a.w - 3, b.x + 3, a.y + a.h * .42];
      const sag = Math.min(34, 10 + (x2 - x1) * .07);
      paths.push(`M${x1} ${y}C${x1 + (x2 - x1) * .28} ${y + sag} ${x1 + (x2 - x1) * .72} ${y + sag} ${x2} ${y}`);
    }
    for (const row of rows) {
      const from = air.find(el => el.dataset.ep === row.dataset.ep) || air[0];
      const bar = row.querySelector(".kcal-bar");
      if (!from || !bar) continue;
      const [a, b] = [box(from), box(bar)];
      const [x1, y1] = [a.x + a.w / 2, a.y + a.h];
      const [x2, y2] = [Math.max(b.x + 10, Math.min(b.x + b.w, x1)), b.y];
      const m = (y2 - y1) * .5;
      paths.push(`M${x1} ${y1}C${x1} ${y1 + m} ${x2} ${y2 - m} ${x2} ${y2}`);
    }
    svg.style.setProperty("--c", (air[0] || rows[0]?.querySelector(".kcal-bar"))?.style.getPropertyValue("--c") || "var(--fire)");
    svg.innerHTML = paths.map((d, i) => `<path class="u" d="${d}"/><path class="t" pathLength="1" style="--i:${i}" d="${d}"/>`).join("");
    svg.classList.remove("on");
    void svg.getBoundingClientRect();
    svg.classList.add("on");
  };
  const over = e => { if (!gantt.classList.contains("moving")) show(e.target.closest("[data-tl]")?.dataset.tl || ""); };
  for (const el of [body, side]) {
    el?.addEventListener("pointerover", over);
    el?.addEventListener("pointerleave", () => show(""));
    el?.addEventListener("focusin", over);
    el?.addEventListener("focusout", () => show(""));
  }
  return show;
}

export function wireDrag(gantt, { days, reports, today, onSaved, hush }) {
  const body = gantt.querySelector(".kcal-body");
  const cols = [...gantt.querySelectorAll(".kcal-cols > span")];
  let ask = null;
  const closeAsk = () => { ask?.back(); ask = null; };

  const start = (grab, e) => {
    closeAsk();
    const bar = grab.closest(".kcal-bar");
    const row = bar.closest(".kcal-r");
    const r = reports.find(x => x.public_id === bar.dataset.calReport);
    if (!r) return;
    e.preventDefault();
    e.stopPropagation();
    hush();
    grab.setPointerCapture(e.pointerId);
    const from = Number(bar.dataset.from);
    const was = { col: bar.style.gridColumn, to: Number(bar.dataset.to), open: bar.classList.contains("open") };
    const load = loadOf(reports, r.public_id);
    const mine = new Set((r.waiting_for || []).map(w => w.telegram_id));
    const first = cols[0].getBoundingClientRect();
    const step = (cols[1].getBoundingClientRect().left - first.left) || 1;
    const k = body.offsetWidth / body.getBoundingClientRect().width || 1;
    const low = Math.max(from, today, 0);
    let day = was.to;
    let moved = false;
    const tip = document.createElement("div");
    tip.className = "kcal-tip";
    body.append(tip);
    gantt.classList.add("moving");
    row.classList.add("lift");

    const busyOn = d => {
      const x = load.get(d);
      if (!x) return [];
      return [...x.people].filter(([id]) => mine.has(id)).map(([, p]) => p);
    };
    cols.forEach((c, i) => {
      c.classList.toggle("no", i < low);
      c.classList.toggle("busy", i >= low && busyOn(c.dataset.col).length > 0);
    });
    const say = () => {
      const d = days[day];
      const busy = busyOn(cols[day].dataset.col);
      const names = busy.slice(0, 2).map(p => p.name).join(", ") + (busy.length > 2 ? ` и ещё ${busy.length - 2}` : "");
      const total = busy.reduce((n, p) => Math.max(n, p.n), 0);
      tip.dataset.s = busy.length ? "busy" : "free";
      tip.innerHTML = `<b>${esc(dayName(d))}, ${WD[d.getDay()]}</b><span>${busy.length ? `${esc(names)}: в этот день уже ${total === 1 ? "сдают другую серию" : `по ${total} ${plural(total, "серии", "серии", "серий")}`}` : "В этот день у них других сдач нет"}</span>`;
    };
    const place = () => {
      const [a, b] = [bar.getBoundingClientRect(), body.getBoundingClientRect()];
      const w = tip.offsetWidth;
      const edge = tip.classList.contains("ask") ? cols[day].getBoundingClientRect().right - 10 : a.right;
      const x = Math.min((edge - b.left) * k - w / 2, body.offsetWidth - w);
      const up = a.bottom + tip.offsetHeight / k + 24 > window.innerHeight;
      const y = up ? (a.top - b.top) * k - tip.offsetHeight - 9 : (a.bottom - b.top) * k + 9;
      tip.style.transform = `translate(${Math.max(0, x).toFixed(1)}px, ${y.toFixed(1)}px)`;
    };
    const move = ev => {
      const x = (ev.clientX - first.left) / step;
      const next = Math.max(low, Math.min(DAYS - 1, Math.floor(x)));
      if (!moved && Math.abs(ev.clientX - e.clientX) < 4) return;
      moved = true;
      if (next !== day || !tip.childElementCount) {
        cols[day]?.classList.remove("aim");
        day = next;
        cols[day].classList.add("aim");
        bar.style.gridColumn = `${Math.max(0, from) + 2} / ${day + 3}`;
        say();
      }
      const edge = first.left + (day + 1) * step;
      const over = Math.max(-step * .35, Math.min(step * .95, edge - ev.clientX)) * k;
      bar.style.marginRight = `${Math.max(2, over).toFixed(1)}px`;
      place();
    };
    const back = () => {
      tip.remove();
      row.classList.remove("lift", "ask");
      gantt.classList.remove("moving");
      cols.forEach(c => c.classList.remove("aim", "busy", "no"));
      bar.style.gridColumn = was.col;
      bar.style.marginRight = "";
    };
    const drop = () => {
      grab.removeEventListener("pointermove", move);
      grab.removeEventListener("pointerup", drop);
      grab.removeEventListener("pointercancel", drop);
      bar.style.marginRight = "";
      if (!moved || (day === was.to && !was.open)) { back(); return; }
      const swallow = ev => { ev.stopPropagation(); ev.preventDefault(); };
      bar.addEventListener("click", swallow, { capture: true, once: true });
      setTimeout(() => bar.removeEventListener("click", swallow, { capture: true }), 60);
      gantt.classList.remove("moving");
      row.classList.add("ask");
      tip.insertAdjacentHTML("beforeend", `<p>${was.open ? "Поставить этот срок?" : "Перенести срок?"} Бот напишет участникам серии.</p><div><button type="button" class="btn primary" data-yes>${was.open ? "Поставить" : "Перенести"}</button><button type="button" class="btn" data-no>Отмена</button></div>`);
      tip.classList.add("ask");
      place();
      if (!still()) tip.animate([{ scale: .96 }, { scale: 1 }], { duration: 220, easing: "cubic-bezier(.3,1.6,.5,1)" });
      const yes = tip.querySelector("[data-yes]");
      ask = { back };
      yes.focus({ preventScroll: true });
      tip.querySelector("[data-no]").addEventListener("click", closeAsk);
      tip.addEventListener("keydown", ev => { if (ev.key === "Escape") { ev.stopPropagation(); closeAsk(); } });
      yes.addEventListener("click", async () => {
        yes.disabled = true;
        const time = String(r.deadline || "").slice(10).trim().slice(0, 5);
        try {
          await apiPost(`/report/${r.public_id}/details`, { deadline: `${cols[day].dataset.col}${time ? ` ${time}` : ""}` });
          toast(`Срок ${was.open ? "поставлен" : "перенесён"} на ${dayName(days[day])}.`, "success");
          ask = null;
          back();
          onSaved();
        } catch (err) {
          toast(`Не удалось изменить срок: ${err.message}`, "error");
          closeAsk();
        }
      });
    };
    grab.addEventListener("pointermove", move);
    grab.addEventListener("pointerup", drop);
    grab.addEventListener("pointercancel", drop);
  };

  body.addEventListener("pointerdown", e => {
    const grab = e.target.closest(".kcal-grab");
    if (grab && e.button === 0) start(grab, e);
    else if (ask && !e.target.closest(".kcal-tip")) closeAsk();
  });
  body.addEventListener("click", e => { if (e.target.closest(".kcal-grab")) { e.stopPropagation(); e.preventDefault(); } }, true);
}

export function slideWeek(gantt, dir) {
  if (!dir || still()) return;
  const cells = gantt.querySelectorAll(".kcal-dc");
  cells.forEach((c, i) => {
    const far = dir > 0 ? i : DAYS - 1 - i;
    c.animate([{ transform: `perspective(500px) translateX(${dir * 46}px) rotateY(${dir * -38}deg)`, opacity: 0 }, { transform: "none", opacity: 1 }], { duration: 340, delay: far * 13, easing: "cubic-bezier(.2,.8,.25,1)", fill: "backwards" });
  });
  gantt.querySelectorAll(".kcal-bar, .kcal-air-t").forEach((b, i) => {
    b.animate([{ transform: `translateX(${dir * 70}px)`, opacity: 0 }, { transform: "none", opacity: 1 }], { duration: 380, delay: 40 + Math.min(i, 12) * 14, easing: "cubic-bezier(.2,.8,.25,1)", fill: "backwards" });
  });
}

export function turnPage(card, was, dir) {
  if (!was || still()) return Promise.resolve();
  const now = card.querySelector(".kcal-page");
  const next = now.innerHTML;
  card.insertAdjacentHTML("beforeend", `<div class="kcal-turn" inert aria-hidden="true">${dir < 0 ? `<div class="kcal-leaf">${was}</div>` : ""}<div class="kcal-shade"></div><div class="kcal-leaf">${dir < 0 ? next : was}</div><i class="kcal-roll"></i></div>`);
  const box = card.lastElementChild, leaf = [...box.querySelectorAll(".kcal-leaf")].at(-1), roll = box.querySelector(".kcal-roll"), shade = box.querySelector(".kcal-shade");
  const w = card.clientWidth, h = card.clientHeight, ms = 720;
  return new Promise(done => {
    const t0 = window.performance.now();
    const frame = t => {
      const k = Math.min(1, Math.max(0, (t - t0) / ms));
      if (!box.isConnected) { done(); return; }
      const e = k < .5 ? 2 * k * k : 1 - (-2 * k + 2) ** 2 / 2;
      const p = dir < 0 ? 1 - e : e;
      const thick = 8 + h * .4 * Math.sin(Math.min(1, p * 1.25) * Math.PI / 2);
      const edge = h - p * (h + thick * .72), lean = Math.sin(p * Math.PI) * w * .045;
      leaf.style.clipPath = `polygon(-2% -2%, 102% -2%, 102% ${(edge - lean).toFixed(1)}px, -2% ${(edge + lean).toFixed(1)}px)`;
      roll.style.height = `${thick.toFixed(1)}px`;
      roll.style.transform = `translateY(${(edge - thick * .28).toFixed(1)}px) rotate(${(-Math.atan2(lean * 2, w) * 57.3).toFixed(2)}deg)`;
      roll.style.opacity = Math.min(1, p * 9, (1 - p) * 5).toFixed(3);
      shade.style.opacity = ((1 - p) * .55).toFixed(3);
      if (k < 1) { requestAnimationFrame(frame); return; }
      box.remove();
      done();
    };
    frame(t0);
  });
}
