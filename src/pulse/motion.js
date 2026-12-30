const root = document.documentElement;
const calm = window.matchMedia?.("(prefers-reduced-motion: reduce)");
export const SPRING = "cubic-bezier(.3, 1.35, .4, 1)";
export const SOFT = "cubic-bezier(.2, .8, .2, 1)";
export const still = () => root.dataset.motion === "off" || !!calm?.matches;

export function roll(el, value) {
  const text = value.toLocaleString("ru-RU");
  const before = [...el.querySelectorAll(".tm-d")].map(d => Number(d.dataset.d)).reverse();
  el.setAttribute("aria-label", text);
  const chars = [...text], digits = chars.filter(c => /\d/.test(c)).length;
  let left = digits;
  const next = chars.map(c => {
    if (!/\d/.test(c)) return { sep: c };
    left -= 1;
    return { d: Number(c), at: left };
  });
  if (before.length !== digits) {
    el.innerHTML = next.map(x => x.sep !== undefined ? `<span class="tm-sep">${x.sep}</span>`
      : `<span class="tm-d" aria-hidden="true" data-d="${before[x.at] || 0}" style="--d:${before[x.at] || 0};--at:${x.at}"><i>${Array.from({ length: 10 }, (_, n) => `<b>${n}</b>`).join("")}</i></span>`).join("");
    void el.offsetWidth;
  }
  const cells = [...el.querySelectorAll(".tm-d")];
  next.filter(x => x.sep === undefined).forEach((x, i) => {
    cells[i].dataset.d = x.d;
    cells[i].style.setProperty("--d", x.d);
  });
}

export function swapText(box, text) {
  const old = box.querySelector("span:not(.gone)");
  if (old && old.textContent === text) return;
  const from = box.offsetWidth;
  const fresh = document.createElement("span");
  fresh.textContent = text;
  if (!old || still()) { box.replaceChildren(fresh); return; }
  box.querySelectorAll(".gone").forEach(x => x.remove());
  old.className = "gone";
  box.append(fresh);
  box.animate([{ width: `${from}px` }, { width: `${fresh.offsetWidth}px` }], { duration: 320, easing: SOFT });
  fresh.animate([{ transform: "translateY(100%)", opacity: 0, filter: "blur(2px)" }, { transform: "none", opacity: 1, filter: "none" }], { duration: 340, easing: SPRING });
  old.animate([{ transform: "none", opacity: 1, filter: "none" }, { transform: "translateY(-100%)", opacity: 0, filter: "blur(2px)" }], { duration: 240, easing: SOFT, fill: "forwards" }).onfinish = () => old.remove();
}

export function flip(items, change) {
  if (still()) { change(); return; }
  const high = window.innerHeight;
  const before = new Map(items.map(el => [el, el.hidden ? null : el.getBoundingClientRect()]));
  change();
  let n = 0;
  for (const el of items) {
    if (el.hidden) continue;
    const a = before.get(el), b = el.getBoundingClientRect();
    if (b.top > high + 200 && (!a || a.top > high + 200)) continue;
    el.style.animation = "none";
    if (!a) {
      el.animate([{ opacity: 0, transform: "scale(.94)" }, { opacity: 1, transform: "none" }], { duration: 300, delay: 60, easing: SOFT, fill: "backwards" });
      continue;
    }
    const dx = a.left - b.left, dy = a.top - b.top;
    if (Math.abs(dx) < 1 && Math.abs(dy) < 1) continue;
    el.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: "none" }], { duration: 460, delay: Math.min(120, n++ * 10), easing: SPRING, fill: "backwards" });
  }
}

export function glide(box, selector) {
  if (!box) return;
  const spot = document.createElement("i");
  spot.className = "tm-glide";
  box.prepend(spot);
  box.addEventListener("mouseover", e => {
    const item = e.target.closest(selector);
    if (!item || !box.contains(item)) return;
    if (spot.parentNode !== box) { spot.classList.remove("on"); box.prepend(spot); }
    const first = !spot.classList.contains("on");
    if (first) spot.style.transition = "opacity .15s";
    spot.style.transform = `translate(${item.offsetLeft}px, ${item.offsetTop}px)`;
    spot.style.width = `${item.offsetWidth}px`;
    spot.style.height = `${item.offsetHeight}px`;
    if (first) { void spot.offsetWidth; spot.style.transition = ""; }
    spot.classList.add("on");
  });
  box.addEventListener("mouseleave", () => spot.classList.remove("on"));
}

export function nameTips(host) {
  const tip = document.createElement("div");
  tip.className = "tm-tip";
  tip.setAttribute("aria-hidden", "true");
  host.append(tip);
  let owner = null;
  const hide = () => { owner = null; tip.classList.remove("on"); };
  host.addEventListener("mouseover", e => {
    const face = e.target.closest(".tm-stack .tm-av");
    if (!face) { if (owner) hide(); return; }
    const holder = face.closest(".tm-av-btn") || face;
    if (holder === owner) return;
    for (const el of [holder, face]) if (el.title) { el.dataset.tip = el.title; el.setAttribute("aria-label", el.title); el.removeAttribute("title"); }
    const text = holder.dataset.tip || face.dataset.tip;
    if (!text) return;
    const moved = !!owner;
    owner = holder;
    tip.textContent = text;
    const r = face.getBoundingClientRect(), half = tip.offsetWidth / 2;
    const x = Math.max(half + 6, Math.min(window.innerWidth - half - 6, r.left + r.width / 2));
    tip.style.transition = moved ? "" : "opacity .12s";
    tip.style.setProperty("--x", `${x}px`);
    tip.style.setProperty("--y", `${r.top - 9}px`);
    tip.classList.add("on");
  });
  host.addEventListener("mouseleave", hide);
  host.addEventListener("click", hide);
  host.addEventListener("scroll", hide, { passive: true, capture: true });
}

export function flyFace(from, to) {
  if (!from || !to || still()) return;
  const a = from.getBoundingClientRect(), b = to.getBoundingClientRect();
  if (!a.width || !b.width || a.bottom < 0 || a.top > window.innerHeight) return;
  const ghost = to.cloneNode(true);
  ghost.classList.add("tm-ghost");
  Object.assign(ghost.style, { left: `${b.left}px`, top: `${b.top}px` });
  document.body.append(ghost);
  to.style.visibility = "hidden";
  const dx = a.left + a.width / 2 - (b.left + b.width / 2), dy = a.top + a.height / 2 - (b.top + b.height / 2);
  const done = () => { ghost.remove(); to.style.visibility = ""; };
  const run = ghost.animate([{ transform: `translate(${dx}px, ${dy}px) scale(${a.width / b.width})` }, { transform: "none" }], { duration: 480, easing: "cubic-bezier(.25, 1.12, .4, 1)" });
  run.onfinish = done;
  run.oncancel = done;
}

export function slideIn(els, dir) {
  if (still()) return;
  els.forEach((el, i) => el?.animate([{ opacity: 0, transform: `translateX(${dir * 26}px)`, filter: "blur(3px)" }, { opacity: 1, transform: "none", filter: "none" }], { duration: 300, delay: i * 40, easing: SOFT, fill: "backwards" }));
}
