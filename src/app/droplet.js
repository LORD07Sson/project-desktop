import { still, gooReady } from "./motion.js";
import { esc } from "./utils.js";

const FRESH_MS = 1200;
const GUARD_MS = 320;
const LONGEST = 150;
let last = null;
let closeOpen = null;

document.addEventListener("click", e => {
  const btn = e.target.closest?.("button, [role='button'], .btn");
  if (btn && !btn.closest(".dp")) last = { btn, at: Date.now() };
}, true);

export function verbOf(text, fallback) {
  const s = String(text);
  if (!s.includes("?")) return fallback;
  const first = s.match(/^([А-ЯЁ][а-яё]+(?:ть|ти|чь)(?:ся)?)(?=[\s?])/)?.[1];
  return first || s.match(/(?:^|[.!?]\s+)([А-ЯЁ][а-яё]+(?:ть|ти)(?:ся)?)\?\s*$/)?.[1] || fallback;
}

function seat(text) {
  const src = last?.btn;
  if (!src?.isConnected || Date.now() - last.at > FRESH_MS || text.length > LONGEST || text.includes("\n")) return null;
  const r = src.getBoundingClientRect();
  if (!r.width || r.width > 340 || r.height > 72 || r.top < 0 || r.bottom > window.innerHeight || r.left < 0 || r.right > window.innerWidth) return null;
  if (!src.checkVisibility?.({ opacityProperty: true, visibilityProperty: true })) return null;
  return { src, r };
}

export function askDrop(text, { yes, no, danger }) {
  const at = seat(text);
  if (!at) return null;
  closeOpen?.(false);
  const { src, r } = at;
  const [, head, rest] = text.match(/^(.*?[?!])\s+(.+)$/s) || [null, text, ""];
  const layer = document.createElement("div");
  layer.className = "dp";
  layer.innerHTML = `<div class="dp-box" role="alertdialog" aria-modal="true" aria-label="${esc(text)}">
    <div class="dp-ask"><b>${esc(head)}</b>${rest ? `<span>${esc(rest)}</span>` : ""}</div>
    <div class="dp-row"><span class="dp-goo"><i></i><i class="${danger ? "bad" : "go"}"></i></span><button type="button" class="dp-no">${esc(no)}</button><button type="button" class="dp-yes${danger ? " bad" : ""}">${esc(yes)}</button></div>
  </div>`;
  document.body.append(layer);
  const box = layer.querySelector(".dp-box");
  const row = layer.querySelector(".dp-row");
  const btns = [...row.querySelectorAll("button")];
  const blobs = [...row.querySelectorAll("i")];
  const goo = row.querySelector(".dp-goo");
  const w = box.offsetWidth;
  const up = r.top - box.offsetHeight + row.offsetHeight > 48;
  box.classList.toggle("down", !up);
  const left = Math.max(12, Math.min(window.innerWidth - w - 12, r.left + r.width / 2 - w / 2));
  const midY = r.top + r.height / 2;
  box.style.left = `${left}px`;
  box.style.top = `${up ? midY + row.offsetHeight / 2 - box.offsetHeight : midY - row.offsetHeight / 2}px`;
  const base = row.getBoundingClientRect();
  const put = (x, y, bw, bh) => ({ left: `${x}px`, top: `${y}px`, width: `${bw}px`, height: `${bh}px` });
  const from = put(r.left - base.left, r.top - base.top, r.width, r.height);
  const to = btns.map(b => put(b.offsetLeft, b.offsetTop, b.offsetWidth, b.offsetHeight));
  const calm = still();
  blobs.forEach((b, i) => Object.assign(b.style, to[i]));
  src.classList.add("dp-src");
  if (!calm) {
    gooReady();
    goo.classList.add("wet");
    const cx = r.left - base.left + r.width / 2;
    blobs.forEach((b, i) => {
      const t = btns[i];
      const reach = (t.offsetLeft + t.offsetWidth / 2 - cx) * .42;
      const mid = put(cx + reach - t.offsetWidth * .4, t.offsetTop + 2, t.offsetWidth * .8, t.offsetHeight - 4);
      const over = put(t.offsetLeft + (i ? 5 : -5), t.offsetTop, t.offsetWidth, t.offsetHeight);
      b.animate([{ ...from, opacity: .4 }, { ...mid, opacity: 1, offset: .38 }, { ...over, offset: .74 }, to[i]], { duration: 480, easing: "cubic-bezier(.4,.1,.3,1)" }).finished.then(() => goo.classList.remove("wet"), () => {});
    });
    btns.forEach((b, i) => b.animate([{ opacity: 0, filter: "blur(5px)" }, { opacity: 1, filter: "blur(0)" }], { duration: 200, delay: 190 + i * 40, easing: "ease-out", fill: "backwards" }));
    layer.querySelector(".dp-ask").animate([{ opacity: 0, transform: `translateY(${up ? 14 : -14}px) scale(.94)`, filter: "blur(5px)" }, { opacity: 1, transform: "none", filter: "blur(0)" }], { duration: 280, delay: 60, easing: "cubic-bezier(.3,1.3,.5,1)", fill: "backwards" });
  }
  const born = Date.now();
  return new Promise(resolve => {
    let done = false;
    const finish = ok => {
      if (done) return;
      done = true;
      closeOpen = null;
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("wheel", leave, true);
      window.removeEventListener("resize", leave);
      layer.classList.add("out");
      resolve(ok);
      const clean = () => { layer.remove(); src.classList.remove("dp-src"); };
      if (!ok && src.isConnected) src.focus?.({ preventScroll: true });
      if (calm) { clean(); return; }
      goo.classList.add("wet");
      btns.forEach(b => b.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 80, fill: "forwards" }));
      layer.querySelector(".dp-ask").animate([{ opacity: 1 }, { opacity: 0, transform: "scale(.96)" }], { duration: 120, fill: "forwards" });
      Promise.all(blobs.map((b, i) => b.animate([{ ...to[i], opacity: 1 }, { ...from, opacity: 1, offset: .8 }, { ...from, opacity: 0 }], { duration: 230, easing: "cubic-bezier(.5,0,.3,1)", fill: "forwards" }).finished)).then(clean, clean);
    };
    const leave = () => finish(false);
    const onKey = e => {
      if (e.key === "Escape") { e.preventDefault(); e.stopImmediatePropagation(); finish(false); }
      else if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        e.stopImmediatePropagation();
        if (!e.repeat && Date.now() - born > GUARD_MS) finish(document.activeElement !== btns[0]);
      } else if (e.key === "Tab" || e.key === "ArrowLeft" || e.key === "ArrowRight") {
        e.preventDefault();
        btns[document.activeElement === btns[1] ? 0 : 1].focus();
      }
    };
    closeOpen = finish;
    layer.addEventListener("click", e => {
      e.stopPropagation();
      if (e.target.closest(".dp-no") || !e.target.closest(".dp-box")) finish(false);
      else if (e.target.closest(".dp-yes") && Date.now() - born > GUARD_MS) finish(true);
    });
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("wheel", leave, { capture: true, passive: true });
    window.addEventListener("resize", leave);
    btns[1].focus({ preventScroll: true });
  });
}
