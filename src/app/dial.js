import { still } from "./motion.js";

const STOPS = [1, 2, 3, 5, 8, 10, 15, 20, 25, 30, 35, 40, 45, 50, 60, 70, 80, 90, 100, 0];
const LAST = STOPS.length - 1;
const SWEEP = 270;
const HOT = 50;
const at = (deg, r, c = 70) => { const a = (deg - 90) * Math.PI / 180; return [c + r * Math.cos(a), c + r * Math.sin(a)]; };
const angleOf = pos => pos / LAST * SWEEP - SWEEP / 2;

function posOf(v) {
  if (!v) return LAST;
  if (v >= 100) return LAST - 1 + Math.min(.6, (v - 100) / 900 * .6);
  const i = STOPS.findIndex(s => s >= v);
  return i <= 0 ? 0 : i - (STOPS[i] - v) / (STOPS[i] - STOPS[i - 1]);
}

const pointer = (el, e) => {
  const r = el.getBoundingClientRect();
  return Math.atan2(e.clientY - r.top - r.height / 2, e.clientX - r.left - r.width / 2) * 180 / Math.PI;
};
const turn = (a, b) => ((b - a + 540) % 360) - 180;

export function makeDial({ value, name, onSave }) {
  const el = document.createElement("div");
  el.className = "kn";
  const ticks = STOPS.map((s, i) => {
    const [x1, y1] = at(angleOf(i), 62);
    const [x2, y2] = at(angleOf(i), s === HOT || !s ? 53 : 56);
    return `<line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}"${s > HOT ? ' class="hot"' : ""}/>`;
  }).join("");
  el.innerHTML = `<div class="kn-face" role="slider" tabindex="0" aria-label="${name}" aria-valuemin="0" aria-valuemax="${LAST}">
    <svg viewBox="0 0 140 140" aria-hidden="true"><g class="kn-ticks">${ticks}</g></svg><span class="kn-knob"><i></i></span></div>
    <label class="kn-num"><input type="text" inputmode="numeric" maxlength="4" aria-label="${name}, Мбит/с"><span>Мбит/с</span></label><span class="kn-ok">Сохранено</span>`;
  const face = el.querySelector(".kn-face");
  const input = el.querySelector("input");
  const lines = [...el.querySelectorAll("line")];
  let saved = value;
  let now = value;
  let pos = posOf(value);
  let grab = null;
  let wheel = 0;
  let sending = null;

  const show = () => {
    face.style.setProperty("--a", `${angleOf(pos)}deg`);
    lines.forEach((l, i) => l.classList.toggle("lit", i <= pos + .01));
    el.classList.toggle("free", !now);
    el.classList.toggle("over", now > HOT);
    if (document.activeElement !== input) input.value = now || "∞";
    face.setAttribute("aria-valuenow", String(Math.round(pos)));
    face.setAttribute("aria-valuetext", now ? `${now} мегабит в секунду` : "без лимита");
  };
  const set = (v, p = posOf(v)) => { now = v; pos = p; show(); };
  const save = async () => {
    if (now === saved || now === sending) return;
    const want = now;
    sending = want;
    el.classList.add("busy");
    const ok = await onSave(want);
    el.classList.remove("busy");
    sending = null;
    if (!el.isConnected) return;
    if (ok === false) { set(saved); return; }
    saved = want;
    el.classList.add("ok");
    setTimeout(() => el.classList.remove("ok"), 1500);
  };
  const step = by => { const i = Math.max(0, Math.min(LAST, by > 0 ? Math.floor(pos + 1.001) : Math.ceil(pos - 1.001))); set(STOPS[i]); };

  face.addEventListener("pointerdown", e => {
    if (e.button !== 0) return;
    e.preventDefault();
    face.focus({ preventScroll: true });
    face.setPointerCapture(e.pointerId);
    grab = { a: pointer(face, e), p: pos };
    el.classList.add("grab");
  });
  face.addEventListener("pointermove", e => {
    if (!grab) return;
    const a = pointer(face, e);
    grab.p = Math.max(0, Math.min(LAST, grab.p + turn(grab.a, a) / SWEEP * LAST));
    grab.a = a;
    const i = Math.round(grab.p);
    if (STOPS[i] !== now) set(STOPS[i]);
  });
  const drop = () => { if (!grab) return; grab = null; el.classList.remove("grab"); save(); };
  face.addEventListener("pointerup", drop);
  face.addEventListener("pointercancel", drop);
  face.addEventListener("wheel", e => {
    if (document.activeElement !== face) return;
    e.preventDefault();
    step(e.deltaY < 0 ? 1 : -1);
    clearTimeout(wheel);
    wheel = setTimeout(save, 600);
  }, { passive: false });
  face.addEventListener("keydown", e => {
    const by = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 }[e.key];
    if (by) step(by);
    else if (e.key === "Home") set(STOPS[0]);
    else if (e.key === "End") set(0);
    else return;
    e.preventDefault();
    clearTimeout(wheel);
    wheel = setTimeout(save, 600);
  });
  const commit = () => {
    const v = Math.max(0, Math.min(1000, parseInt(input.value, 10) || 0));
    set(v);
    input.value = v || "∞";
    save();
  };
  input.addEventListener("focus", () => { input.value = now || ""; input.select(); });
  input.addEventListener("keydown", e => {
    if (e.key === "Enter") { commit(); input.blur(); }
    else if (e.key === "Escape") { e.stopPropagation(); input.value = now || ""; input.blur(); }
  });
  input.addEventListener("blur", commit);
  show();
  if (!still()) requestAnimationFrame(() => face.animate([{ "--a": "-135deg" }, { "--a": `${angleOf(pos)}deg` }], { duration: 620, easing: "cubic-bezier(.2,.9,.3,1.1)" }));
  el.setDial = v => { saved = v; set(v); };
  return el;
}

const hourAt = deg => ((Math.round(deg / 15) % 24) + 24) % 24;
const two = n => String(n).padStart(2, "0");

export function makeNight({ from, to, onSave }) {
  const el = document.createElement("div");
  el.className = "nt";
  const hours = Array.from({ length: 24 }, (_, h) => {
    const [x1, y1] = at(h * 15, 50, 80);
    const [x2, y2] = at(h * 15, h % 6 ? 47 : 44, 80);
    return `<line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}"/>`;
  }).join("");
  const names = [[0, 80, 48], [6, 115, 84], [12, 80, 119], [18, 45, 84]].map(([h, x, y]) => `<text x="${x}" y="${y}">${h}</text>`).join("");
  el.innerHTML = `<svg viewBox="0 0 160 160"><circle class="nt-track" cx="80" cy="80" r="64"/><path class="nt-arc"/><g class="nt-h">${hours}</g>${names}<line class="nt-now" x1="80" y1="80" x2="80" y2="40"/>
    <circle class="nt-k" data-k="from" r="10" tabindex="0" role="slider" aria-valuemin="0" aria-valuemax="23"/><circle class="nt-k" data-k="to" r="10" tabindex="0" role="slider" aria-valuemin="0" aria-valuemax="23"/></svg><b class="nt-t"></b>`;
  const svg = el.querySelector("svg");
  const v = { from, to };
  let was = `${from}-${to}`;
  let grab = "";
  let timer = 0;
  const show = () => {
    const a = v.from * 15;
    const len = ((v.to - v.from + 24) % 24 || 24) * 15;
    const [x1, y1] = at(a, 64, 80);
    const [x2, y2] = at(a + Math.min(len, 359.9), 64, 80);
    el.querySelector(".nt-arc").setAttribute("d", `M${x1.toFixed(2)} ${y1.toFixed(2)}A64 64 0 ${len > 180 ? 1 : 0} 1 ${x2.toFixed(2)} ${y2.toFixed(2)}`);
    for (const k of el.querySelectorAll(".nt-k")) {
      const h = v[k.dataset.k];
      const [x, y] = at(h * 15, 64, 80);
      k.setAttribute("cx", x.toFixed(2));
      k.setAttribute("cy", y.toFixed(2));
      k.setAttribute("aria-valuenow", h);
      k.setAttribute("aria-label", `${k.dataset.k === "from" ? "Начало" : "Конец"} ночного режима, ${h} часов`);
    }
    el.querySelector(".nt-t").textContent = `с ${two(v.from)}:00 до ${two(v.to)}:00`;
  };
  const save = () => { const s = `${v.from}-${v.to}`; if (s !== was) { was = s; onSave({ ...v }); } };
  svg.addEventListener("pointerdown", e => {
    grab = e.target.dataset?.k || "";
    if (!grab) return;
    e.preventDefault();
    svg.setPointerCapture(e.pointerId);
  });
  svg.addEventListener("pointermove", e => {
    if (!grab) return;
    const h = hourAt(pointer(svg, e) + 90);
    if (h !== v[grab] && h !== v[grab === "from" ? "to" : "from"]) { v[grab] = h; show(); }
  });
  const drop = () => { if (grab) { grab = ""; save(); } };
  svg.addEventListener("pointerup", drop);
  svg.addEventListener("pointercancel", drop);
  svg.addEventListener("keydown", e => {
    const k = e.target.dataset?.k;
    const by = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 }[e.key];
    if (!k || !by) return;
    e.preventDefault();
    v[k] = (v[k] + by + 24) % 24;
    show();
    clearTimeout(timer);
    timer = setTimeout(save, 700);
  });
  const tick = () => {
    const d = new Date(Date.now() + 3 * 3600_000);
    el.querySelector(".nt-now").setAttribute("transform", `rotate(${(d.getUTCHours() + d.getUTCMinutes() / 60) * 15} 80 80)`);
  };
  tick();
  show();
  return el;
}
