const root = document.documentElement;
const calm = window.matchMedia?.("(prefers-reduced-motion: reduce)");
export const still = () => root.dataset.motion === "off" || !!calm?.matches || typeof window.Element?.prototype.animate !== "function";
const SVG = 'viewBox="0 0 20 20" aria-hidden="true"';

const dots = () => {
  let out = "";
  for (let y = 0; y < 4; y++) for (let x = 0; x < 5; x++) out += `<circle cx="${2 + x * 4}" cy="${4 + y * 4}" r=".8"/>`;
  return out;
};
const dashes = y => `<path d="M2 ${y}h4.2M9 ${y}h4.4M16.2 ${y}h1.8"/>`;
const task = y => `<g transform="translate(0 ${y})"><circle cx="4" cy="0" r="2.4"/><path d="M9.5 0h8"/></g>`;

const GLYPHS = {
  think: `<circle class="gl-ring" cx="10" cy="10" r="7.2"/><circle class="gl-dot" cx="10" cy="10" r="2.4"/>`,
  search: `<g class="gl-grid">${dots()}</g><circle class="gl-scout b" cx="2" cy="4" r="1.4"/><circle class="gl-scout" cx="2" cy="4" r="1.9"/><g class="gl-lock"><circle class="gl-ring" cx="14" cy="12" r="4"/><circle class="gl-dot" cx="14" cy="12" r="1.7"/></g>`,
  read: `<g class="gl-page"><g class="gl-dim">${dashes(4)}${dashes(10)}${dashes(16)}${dashes(22)}</g><g class="gl-lit">${dashes(4)}</g><path class="gl-line" pathLength="1" d="M2 10h16"/></g><circle class="gl-eye" cx="2" cy="7" r="1.3"/>`,
  check: `<g class="gl-page"><g class="gl-dim">${task(4)}${task(10)}${task(16)}${task(22)}</g><circle class="gl-fill" cx="4" cy="4" r="3"/><path class="gl-tick" d="m2.7 4.1 1 1 1.8-2"/><circle class="gl-fill go" cx="4" cy="10" r="3"/><path class="gl-tick go" pathLength="1" d="m2.7 10.1 1 1 1.8-2"/><path class="gl-now" d="M9.5 10h8"/></g>`,
  hold: `<circle class="gl-ring" cx="6.4" cy="10" r="4.4"/><circle class="gl-dot" cx="6.4" cy="10" r="1.7"/><path class="gl-arc" d="M12.4 6.6a6.4 6.4 0 0 1 0 6.8"/><path class="gl-arc" d="M14.8 5a9.4 9.4 0 0 1 0 10"/><path class="gl-arc" d="M17.2 3.4a12.4 12.4 0 0 1 0 13.2"/>`,
  send: `<path class="gl-leg" pathLength="1" d="M8 8 4 15"/><path class="gl-leg" pathLength="1" d="M10 9v6"/><path class="gl-leg" pathLength="1" d="m12 8 4 7"/><circle class="gl-ring" cx="10" cy="5" r="3.4"/><circle class="gl-dot" cx="10" cy="5" r="1.4"/><circle class="gl-kid" cx="3.4" cy="16.4" r="2"/><circle class="gl-kid" cx="10" cy="16.4" r="2"/><circle class="gl-kid" cx="16.6" cy="16.4" r="2"/>`,
};

export function glyph(kind) {
  return `<svg class="gl gl-${kind}" ${SVG} style="--gd:-${Math.round(document.timeline?.currentTime || 0)}ms">${GLYPHS[kind] || GLYPHS.think}</svg>`;
}

const WORDS = [
  ["search", /^(Ищу|Сканирую|Подбираю|Нахожу)(?![а-яё])/i],
  ["read", /^(Читаю|Считаю|Сверяю|Перевожу|Разбираю|Смотрю)(?![а-яё])/i],
  ["check", /^(Проверяю|Завершаю|Применяю|Собираю)(?![а-яё])/i],
  ["hold", /^(Жду|Ожидаю|В очереди)(?![а-яё])/i],
  ["send", /^(Отправляю|Ставлю|Заливаю|Назначаю|Раздаю|Публикую)(?![а-яё])/i],
  ["think", /^(Загружаю|Скачиваю|Открываю|Сохраняю|Готовлю|Запускаю|Подключаю|Устанавливаю|Обновляю|Закрываю|Останавливаю|Отменяю|Удаляю)(?![а-яё])/i],
];
const PLACES = [
  "button", ".no-assignee", ".a3-note", ".as-empty", ".kk-dim", ".ta-quiet", ".lt-loading", ".lt-warn", ".lt-muted",
  ".toast-text", ".ad-est", ".a3-pill.run",
].join(",");

export function markBusyText(node) {
  const text = node.nodeValue;
  const el = node.parentElement;
  if (!text || !el) return;
  const s = text.trimStart();
  const wait = s.startsWith("В очереди");
  if (s.length > 160 || (!wait && !/…|^Перевожу:/.test(s))) return;
  const hit = WORDS.find(([, re]) => re.test(s));
  if (!hit || (wait && !el.matches(".a3-pill.run"))) return;
  const old = node.previousSibling;
  if (old?.nodeType === 1 && old.matches(".gl")) {
    if (old.classList.contains(`gl-${hit[0]}`)) return;
    old.remove();
  }
  if (el.querySelector(":scope > svg, :scope > .ei") || !el.closest(PLACES)) return;
  node.before(document.createRange().createContextualFragment(glyph(hit[0])));
}

const RAIL = ".ms-acts, .fi-acts, .detail-head-actions, .tm-actions";
const SHORT = [
  [/^Написать/, "Написать"],
  [/^Удалить/, "Удалить"], [/^Прислать/, "Прислать"], [/^Посчитать/, "Реплики"], [/^Разметить/, "Разметить"], [/^AI/, "Проверить"],
  [/^Копировать ссылку/, "Ссылка"], [/^Предыдущий/, "Назад"], [/^Следующий/, "Вперёд"], [/^Открепить/, "Открепить"], [/^Закреп/, "Закрепить"],
];
const TICK = '<svg class="rl-tick" viewBox="0 0 24 24" aria-hidden="true"><path pathLength="1" d="m5 12.5 4.5 4.5L19 7.5"/></svg>';
let railAt = "";

const railBtn = t => {
  const b = t?.closest ? t.closest("button") : null;
  return b?.parentElement?.matches(RAIL) ? b : null;
};

function dressRail(rail) {
  let fresh = false;
  for (const b of rail.children) {
    if (b.tagName !== "BUTTON" || b.querySelector(":scope > .rl")) continue;
    const name = (b.title && /^(Открепить|Закрепить)/.test(b.title) ? b.title : b.getAttribute("aria-label")) || b.title || "";
    const text = SHORT.find(([re]) => re.test(name))?.[1] || (name.length <= 12 ? name : "");
    if (!text) continue;
    b.classList.add("rl-b");
    const slot = document.createElement("span");
    slot.className = "rl";
    slot.setAttribute("aria-hidden", "true");
    const t = document.createElement("span");
    t.className = "rl-t";
    t.textContent = text;
    slot.append(t);
    b.append(slot);
    fresh = true;
  }
  if (!fresh) return;
  const wide = Math.max(...[...rail.querySelectorAll(".rl-t")].map(t => t.scrollWidth));
  rail.style.setProperty("--rw", `${Math.ceil(wide)}px`);
}

function openRail(btn) {
  const rail = btn.parentElement;
  dressRail(rail);
  if (btn.disabled) return;
  if (rail.matches(".ms-msg.in .ms-acts") && !rail.querySelector(".rl-open")) {
    rail.style.marginLeft = "";
    const grow = parseFloat(rail.style.getPropertyValue("--rw")) + 10;
    const over = rail.offsetWidth + rail.offsetLeft + rail.offsetParent.getBoundingClientRect().left + grow - rail.closest(".ms-msgs").getBoundingClientRect().right + 8;
    if (over > 0) rail.style.marginLeft = `${-Math.ceil(over)}px`;
  }
  for (const b of rail.querySelectorAll(".rl-open")) if (b !== btn) b.classList.remove("rl-open");
  requestAnimationFrame(() => btn.classList.add("rl-open"));
}

export function railDone(btn, text) {
  if (!btn?.parentElement?.matches(RAIL)) return;
  openRail(btn);
  const t = btn.querySelector(".rl-t");
  if (!t || btn.classList.contains("rl-ok")) return;
  const was = t.textContent;
  const swap = v => {
    if (still()) { t.textContent = v; return; }
    const ghost = t.cloneNode(true);
    ghost.classList.add("rl-ghost");
    t.after(ghost);
    t.textContent = v;
    ghost.animate([{ transform: "none", filter: "blur(0)", opacity: 1 }, { transform: "translateY(-70%)", filter: "blur(4px)", opacity: 0 }], { duration: 130, easing: "ease-in", fill: "forwards" }).finished.finally(() => ghost.remove());
    t.animate([{ transform: "translateY(70%)", filter: "blur(4px)", opacity: 0 }, { transform: "none", filter: "blur(0)", opacity: 1 }], { duration: 220, delay: 40, easing: "cubic-bezier(.2,.8,.3,1)", fill: "backwards" });
  };
  btn.classList.add("rl-ok");
  btn.insertAdjacentHTML("afterbegin", TICK);
  swap(text);
  setTimeout(() => {
    btn.classList.remove("rl-ok");
    btn.querySelector(".rl-tick")?.remove();
    swap(was);
    if (!btn.matches(":hover")) btn.classList.remove("rl-open");
  }, 1500);
}

export function pressDone(btn, text, ms = 1000) {
  if (!btn?.isConnected) return Promise.resolve();
  btn.style.minWidth = `${btn.offsetWidth}px`;
  btn.classList.add("pd-ok");
  btn.innerHTML = `${TICK}<span class="pd-t"></span>`;
  btn.querySelector(".pd-t").textContent = text;
  return new Promise(done => { setTimeout(done, still() ? 500 : ms); });
}

export function slideOn(box, sel, change) {
  const old = !box || still() ? null : box.querySelector(sel);
  const a = old?.getBoundingClientRect();
  change();
  const now = a?.width ? box.querySelector(sel) : null;
  const b = now?.getBoundingClientRect();
  if (!b?.width || (Math.abs(a.left - b.left) < 1 && Math.abs(a.top - b.top) < 1)) return;
  box.querySelectorAll(":scope > .on-slide").forEach(x => x.remove());
  box.querySelectorAll(".on-wait").forEach(x => x.classList.remove("on-wait"));
  now.style.transition = "none";
  const css = getComputedStyle(now), at = box.getBoundingClientRect(), pill = document.createElement("i");
  pill.className = "on-slide";
  Object.assign(pill.style, { background: css.background, boxShadow: css.boxShadow, border: css.border, borderRadius: css.borderRadius });
  now.style.transition = "";
  box.prepend(pill);
  box.classList.add("sliding");
  now.classList.add("on-wait");
  const place = r => ({ left: `${r.left - at.left - box.clientLeft + box.scrollLeft}px`, top: `${r.top - at.top - box.clientTop + box.scrollTop}px`, width: `${r.width}px`, height: `${r.height}px` });
  pill.animate([place(a), place(b)], { duration: 320, easing: "cubic-bezier(.25, 1.1, .4, 1)", fill: "both" }).finished.catch(() => {}).finally(() => {
    if (!pill.isConnected) return;
    now.style.transition = "none";
    now.classList.remove("on-wait");
    pill.remove();
    box.classList.remove("sliding");
    now.getBoundingClientRect();
    now.style.transition = "";
  });
}

export function flip(root, sel, key, change) {
  const box = el => el.getBoundingClientRect();
  const was = still() ? null : new Map([...root.querySelectorAll(sel)].map(el => [key(el), box(el)]));
  change();
  if (!was) return;
  root.classList.add("flipping");
  setTimeout(() => root.classList.remove("flipping"), 600);
  const far = window.innerHeight + 200;
  root.querySelectorAll(sel).forEach(el => {
    const from = was.get(key(el));
    const to = box(el);
    if (!to.width || (to.top > far && (!from?.width || from.top > far))) return;
    if (!from?.width) { el.animate([{ opacity: 0, transform: "scale(.94)" }, { opacity: 1, transform: "none" }], { duration: 260, easing: "ease-out" }); return; }
    const dx = from.left - to.left;
    const dy = from.top - to.top;
    if (Math.abs(dx) + Math.abs(dy) < 2) return;
    el.style.zIndex = "2";
    el.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: "none" }], { duration: Math.min(560, 300 + Math.hypot(dx, dy) * .3), easing: "cubic-bezier(.25,.9,.3,1)" }).finished.finally(() => { el.style.zIndex = ""; });
  });
}

document.addEventListener("pointerover", e => {
  const b = railBtn(e.target);
  if (!b || b.classList.contains("rl-open")) return;
  const at = `${e.clientX}:${e.clientY}`;
  if (at === railAt && b.parentElement.querySelector(".rl-open")) return;
  railAt = at;
  openRail(b);
});
document.addEventListener("pointerout", e => {
  const b = railBtn(e.target);
  if (!b || b.parentElement.contains(e.relatedTarget)) return;
  for (const o of b.parentElement.querySelectorAll(".rl-open:not(.rl-ok)")) o.classList.remove("rl-open");
});
document.addEventListener("focusin", e => { const b = railBtn(e.target); if (b?.matches(":focus-visible")) openRail(b); });
document.addEventListener("focusout", e => { railBtn(e.target)?.classList.remove("rl-open"); });

const GOO = '<svg class="lq-def" width="0" height="0" aria-hidden="true"><filter id="lq-goo" x="-10%" y="-60%" width="120%" height="220%" color-interpolation-filters="sRGB"><feGaussianBlur in="SourceGraphic" stdDeviation="7" result="b"/><feColorMatrix in="b" values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 22 -9"/></filter></svg>';
export const gooReady = () => { if (!document.getElementById("lq-goo")) document.body.insertAdjacentHTML("beforeend", GOO); };
const liquids = new WeakMap();

function liquidStop(bar) {
  const run = liquids.get(bar);
  if (!run) return;
  liquids.delete(bar);
  clearTimeout(run.timer);
  run.anims.forEach(a => a.cancel());
  run.layer.remove();
  bar.classList.remove("lq-run");
}

function liquidRun(bar, out, done) {
  liquidStop(bar);
  const kids = [...bar.children].filter(k => k.offsetWidth > 0);
  if (still() || !kids.length) { done?.(); return; }
  gooReady();
  const boxes = kids.map(k => ({ x: k.offsetLeft, y: k.offsetTop, w: k.offsetWidth, h: k.offsetHeight }));
  const cx = bar.clientWidth / 2;
  const h = boxes[0].h;
  const cy = boxes[0].y + h / 2;
  const seed = Math.min(104, bar.clientWidth / 2);
  const at = (x, y, w, hh, extra) => ({ left: `${x}px`, top: `${y}px`, width: `${w}px`, height: `${hh}px`, ...extra });
  const drop = (kw, kh, extra) => at(cx - seed * kw / 2, cy - h * kh / 2, seed * kw, h * kh, extra);
  const layer = document.createElement("div");
  layer.className = "lq";
  const blobs = boxes.map(() => { const b = document.createElement("i"); layer.append(b); return b; });
  bar.append(layer);
  bar.classList.add("lq-run");
  const css = getComputedStyle(layer);
  const glass = css.getPropertyValue("--lq-glass").trim();
  const hot = css.getPropertyValue("--lq-hot").trim();
  const total = out ? 300 : 820;
  const anims = [];
  blobs.forEach((b, i) => {
    const r = boxes[i];
    const mid = at(cx + (r.x - cx) * .62, r.y + r.h * .06, r.w * .74, r.h * .88);
    const over = at(r.x + (r.x + r.w / 2 - cx) * .045, r.y - r.h * .05, r.w, r.h * 1.1);
    const frames = out
      ? [at(r.x, r.y, r.w, r.h, { backgroundColor: glass, opacity: 1, offset: 0 }), drop(1.05, .95, { backgroundColor: hot, opacity: 1, offset: .7 }), drop(.5, .5, { backgroundColor: hot, opacity: 0, offset: 1 })]
      : [
        drop(.55, .6, { backgroundColor: glass, opacity: 0, offset: 0 }),
        drop(1, 1.06, { backgroundColor: hot, opacity: 1, offset: .16 }),
        drop(1.12, 1.12, { backgroundColor: hot, opacity: 1, offset: .28, easing: "cubic-bezier(.45,0,.4,1)" }),
        { ...mid, backgroundColor: hot, opacity: 1, offset: .5, easing: "cubic-bezier(.2,.7,.3,1)" },
        { ...over, backgroundColor: glass, opacity: 1, offset: .82 },
        at(r.x, r.y, r.w, r.h, { backgroundColor: glass, opacity: 1, offset: 1 }),
      ];
    anims.push(b.animate(frames, { duration: total, easing: "ease-out", fill: "both" }));
  });
  kids.forEach((k, i) => anims.push(k.animate(
    out
      ? [{ opacity: 1, filter: "blur(0)" }, { opacity: 0, filter: "blur(5px)" }]
      : [{ opacity: 0, filter: "blur(7px)" }, { opacity: 1, filter: "blur(0)" }],
    { duration: out ? 90 : 240, delay: out ? 0 : 400 + i * 35, easing: "ease-out", fill: "both" },
  )));
  const timer = setTimeout(() => { liquidStop(bar); done?.(); }, total);
  liquids.set(bar, { timer, anims, layer });
}

export function liquidShow(bar, on) {
  if (on) {
    if (!bar.hidden && !bar.dataset.leaving) return;
    delete bar.dataset.leaving;
    bar.hidden = false;
    liquidRun(bar, false);
  } else if (!bar.hidden && !bar.dataset.leaving) {
    bar.dataset.leaving = "1";
    liquidRun(bar, true, () => { delete bar.dataset.leaving; bar.hidden = true; });
  }
}

const PILL = ".seg-btn, .kd-seg button, .a3-seg button, .lv-seg button, .kd-reel-modes button, .qf-chip, .qchip, .tl-filter, .ta-tab";
const isOn = b => b.matches(".on, .active");
const siblings = b => [...b.parentElement.children].filter(k => k.matches(PILL));

function slidePill(btn, from) {
  btn.querySelector(":scope > .pl-g")?.remove();
  btn.classList.remove("pl-run");
  const to = btn.getBoundingClientRect();
  if (!to.width || Math.abs(to.top - from.top) > to.height * 2) return;
  const k = to.width / btn.offsetWidth || 1;
  btn.style.transition = "none";
  const cs = getComputedStyle(btn);
  const ghost = document.createElement("i");
  ghost.className = "pl-g";
  Object.assign(ghost.style, { background: cs.backgroundColor, border: cs.border, borderRadius: cs.borderRadius, boxShadow: cs.boxShadow, inset: `-${cs.borderTopWidth} -${cs.borderLeftWidth}` });
  btn.classList.add("pl-run");
  btn.append(ghost);
  void btn.offsetWidth;
  btn.style.transition = "";
  const dx = (from.left - to.left) / k;
  const dy = (from.top - to.top) / k;
  const clear = () => { ghost.remove(); btn.classList.remove("pl-run"); };
  ghost.animate([
    { transform: `translate(${dx}px, ${dy}px)`, width: `${from.width / k}px` },
    { transform: `translate(${-dx * .035}px, ${-dy * .035}px)`, width: `${to.width / k}px`, offset: .62 },
    { transform: "none", width: `${to.width / k}px` },
  ], { duration: 360, easing: "cubic-bezier(.3,.75,.3,1)" }).finished.then(clear, clear);
}

document.addEventListener("click", e => {
  const btn = e.target.closest ? e.target.closest(PILL) : null;
  if (!btn || still()) return;
  const was = siblings(btn).filter(isOn);
  if (was.length !== 1 || was[0] === btn) return;
  const from = was[0].getBoundingClientRect();
  const mine = btn.getBoundingClientRect();
  const x = mine.left + mine.width / 2;
  const y = mine.top + mine.height / 2;
  let left = 12;
  const look = () => {
    const now = btn.isConnected ? btn : document.elementFromPoint(x, y)?.closest(PILL);
    if (now && isOn(now)) {
      if (siblings(now).filter(isOn).length === 1) slidePill(now, from);
    } else if (--left) requestAnimationFrame(look);
  };
  requestAnimationFrame(look);
}, true);

const reveals = new WeakMap();

export function matrixReveal(img, { delay = 0, hold = false, cell = 7, ms = 1450 } = {}) {
  reveals.get(img)?.();
  if (!img || still()) return null;
  const host = img.parentElement;
  let raf = 0;
  let cv = null;
  let ended = false;
  let armed = !hold;
  const end = () => {
    if (ended) return;
    ended = true;
    cancelAnimationFrame(raf);
    cv?.remove();
    host.classList.remove("mx-wait");
    img.style.removeProperty("opacity");
    reveals.delete(img);
  };
  const run = () => {
    if (ended || !armed || cv || !img.complete || !img.naturalWidth) return;
    const w = img.offsetWidth;
    const h = img.offsetHeight;
    if (!w || !h) { end(); return; }
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    cv = document.createElement("canvas");
    cv.className = "mx";
    cv.width = Math.round(w * dpr);
    cv.height = Math.round(h * dpr);
    host.append(cv);
    host.classList.remove("mx-wait");
    const g = cv.getContext("2d");
    const k = Math.max(w / img.naturalWidth, h / img.naturalHeight);
    const sw = w / k;
    const sh = h / k;
    const sx = (img.naturalWidth - sw) / 2;
    const sy = (img.naturalHeight - sh) / 2;
    const cols = Math.ceil(w / cell);
    const rows = Math.ceil(h / cell);
    const noise = Float32Array.from({ length: cols * rows }, () => Math.random());
    let t0 = 0;
    const draw = now => {
      if (ended) return;
      if (!img.isConnected) { end(); return; }
      t0 ||= now + delay;
      const t = Math.max(0, Math.min(1, (now - t0) / ms));
      const up = t / .5 * 1.2;
      const melt = Math.max(0, (t - .5) / .5) * 1.4;
      const glow = Math.max(0, 1 - Math.abs(t - .5) / .22);
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.globalCompositeOperation = "source-over";
      g.globalAlpha = 1;
      g.clearRect(0, 0, w, h);
      const sparks = [];
      g.beginPath();
      for (let y = 0; y < rows; y++) {
        const v = (y + .5) / rows;
        for (let x = 0; x < cols; x++) {
          const r = noise[y * cols + x];
          const lit = up - (1 - v) - r * .16;
          if (lit <= 0) continue;
          if (melt > 0 && v + r * .36 < melt) { g.rect(x * cell, y * cell, cell + .5, cell + .5); continue; }
          const rad = cell * (Math.min(1, lit / .14) * .3 + glow * .12);
          const cx = (x + .5) * cell;
          const cy = (y + .5) * cell;
          if (lit < .05) { sparks.push(cx, cy); continue; }
          g.moveTo(cx + rad, cy);
          g.arc(cx, cy, rad, 0, 6.3);
        }
      }
      g.fillStyle = "#fff";
      g.fill();
      g.globalCompositeOperation = "source-in";
      g.drawImage(img, sx, sy, sw, sh, 0, 0, w, h);
      if (glow > 0) {
        g.globalCompositeOperation = "source-atop";
        g.fillStyle = `rgba(255,255,255,${(glow * .3).toFixed(3)})`;
        g.fillRect(0, 0, w, h);
      }
      if (sparks.length) {
        g.globalCompositeOperation = "source-over";
        g.fillStyle = "rgba(255,255,255,.75)";
        for (let i = 0; i < sparks.length; i += 2) g.fillRect(sparks[i] - 1, sparks[i + 1] - 1.5, 2, 3);
      }
      if (t >= 1) { end(); return; }
      raf = requestAnimationFrame(draw);
    };
    raf = requestAnimationFrame(draw);
  };
  img.style.opacity = "0";
  host.classList.add("mx-wait");
  reveals.set(img, end);
  if (!img.complete || !img.naturalWidth) {
    img.addEventListener("load", run);
    img.addEventListener("error", () => { if (!img.dataset.fallback) end(); });
    setTimeout(() => { if (!cv && armed) end(); }, 9000);
  }
  run();
  return () => { armed = true; run(); };
}

const CYCLE_WAIT = 1100;

export function cyclePill(btn, { options, value, title, commit }) {
  const chip = document.createElement("span");
  const n = options.length;
  let at = Math.max(0, options.findIndex(o => o.value === value));
  let saved = at;
  let timer = 0;
  let turned = 0;
  chip.innerHTML = `<span class="cy-ic"></span><span class="cy-w"></span>`;
  const [ic, win] = chip.children;
  const opt = i => options[((i % n) + n) % n];
  const item = (i, pos) => {
    const s = document.createElement("span");
    s.className = "cy-i";
    s.dataset.p = pos;
    s.textContent = opt(i).label;
    if (pos) s.setAttribute("aria-hidden", "true");
    return s;
  };
  const icon = pos => {
    const s = document.createElement("span");
    s.className = "cy-g";
    s.dataset.p = pos;
    s.innerHTML = opt(at).icon;
    return s;
  };
  const dress = () => {
    chip.className = `priority-chip cy ${opt(at).value}`;
    btn.title = title;
    btn.setAttribute("aria-label", `${title}. Сейчас: ${opt(at).label}`);
  };
  const width = () => {
    const mid = win.querySelector('[data-p="0"]');
    if (mid?.offsetWidth) win.style.width = `${Math.ceil(mid.offsetWidth)}px`;
  };
  const build = () => {
    ic.replaceChildren(icon(0));
    win.replaceChildren(item(at - 1, -1), item(at, 0), item(at + 1, 1));
    dress();
    width();
  };
  const step = dir => {
    at = (at + dir + n) % n;
    if (still()) build();
    else {
      const out = String(-2 * dir);
      win.querySelectorAll(`[data-p="${out}"]`).forEach(s => s.remove());
      for (const s of win.children) s.dataset.p = String(Number(s.dataset.p) - dir);
      const neu = item(at + dir, dir * 2);
      win.append(neu);
      ic.querySelectorAll(':scope > :not([data-p="0"])').forEach(s => s.remove());
      if (ic.firstElementChild) ic.firstElementChild.dataset.p = String(-dir);
      const g = icon(dir);
      ic.append(g);
      void neu.offsetWidth;
      neu.dataset.p = String(dir);
      g.dataset.p = "0";
      dress();
      width();
    }
    clearTimeout(timer);
    timer = setTimeout(async () => {
      if (at === saved) return;
      const was = saved;
      const want = at;
      saved = want;
      try {
        await commit(opt(want).value);
      } catch (_) {
        saved = was;
        if (at === want) { at = was; build(); }
      }
    }, CYCLE_WAIT);
  };
  btn.replaceChildren(chip);
  build();
  document.fonts?.ready.then(width);
  btn.addEventListener("click", e => step(e.shiftKey ? -1 : 1));
  btn.addEventListener("contextmenu", e => { e.preventDefault(); step(-1); });
  btn.addEventListener("wheel", e => {
    e.preventDefault();
    if (e.timeStamp - turned < 140) return;
    turned = e.timeStamp;
    step(e.deltaY > 0 ? 1 : -1);
  }, { passive: false });
  btn.addEventListener("keydown", e => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    step(e.key === "ArrowDown" ? 1 : -1);
  });
}
