
// Only the dark theme is left (the light one was removed); callers passing "light" still get dark.
export function applyTheme() {
  document.documentElement.dataset.theme = "dark";
  try { localStorage.setItem("project-theme", "dark"); } catch (_) {}
}

export function applyLook(look) {
  document.documentElement.dataset.look = look;
  try { localStorage.setItem("project-look", look); } catch (_) {}
}

export const GLASS_KINDS = { matte: "Матовое", clear: "Прозрачное", tint: "С тонировкой" };
const GLASS_KEY = "project-glass";
const GLASS_AT = [
  ".titlebar-team", "#open-cmdk", ".tb-actions .icon-btn", "#tools-btn", "#open-watch", ".window-controls", ".li-pill", ".li-sat", ".fan-btn", ".kd-strip", ".kd-pg", ".kd-acts .btn:not(.primary)",
  ".tb-menu", ".context-menu", ".fsel-pop", ".li-panel", ".ib-panel", ".lr-panel", ".ny-menu", ".nt-fan", ".lt-manual-menu", ".avatar-popover", ".ref-peek", ".ms-react-pop", ".ms-find", ".sb-box",
  "#toast-root > .toast",
  ".tl-season-bar .qchip", ".tl-sum-item", ".tl-sum-cta", "#titles-body .seg-toggle", "#titles-admin-btn", ".rd-step", ".rd-step-side",
].join(",");
const GLASS_KEEP = 48;
const lenses = new Map();
let lensDefs = null, lensSeen = null, lensSize = null, lensDom = null, lensRaf = 0, lensId = 0;

function lensMap(w, h, round, rim) {
  const r = Math.min(Math.max(round, rim), Math.min(w, h) / 2);
  const k = Math.min(1, 900 / Math.max(w, h));
  const cw = Math.max(1, Math.round(w * k)), ch = Math.max(1, Math.round(h * k));
  const cv = document.createElement("canvas");
  cv.width = cw;
  cv.height = ch;
  const g = cv.getContext("2d"), img = g.createImageData(cw, ch), px = img.data;
  new Uint32Array(px.buffer).fill(0xff808080);
  const paint = (cx, cy) => {
    const x = (cx + 0.5) / k, y = (cy + 0.5) / k;
    const qx = x < r ? x - r : x > w - r ? x - w + r : 0, qy = y < r ? y - r : y > h - r ? y - h + r : 0;
    let nx, ny, deep;
    if (qx && qy) { const len = Math.hypot(qx, qy); nx = qx / len; ny = qy / len; deep = r - len; }
    else {
      const l = x, rt = w - x, t = y, b = h - y;
      deep = Math.min(l, rt, t, b);
      nx = deep === l ? -1 : deep === rt ? 1 : 0;
      ny = nx ? 0 : deep === t ? -1 : 1;
    }
    if (deep >= rim) return;
    const bend = (1 - Math.max(0, deep) / rim) ** 2;
    const o = (cy * cw + cx) * 4;
    px[o] = Math.round(127.5 - nx * bend * 127);
    px[o + 1] = Math.round(127.5 - ny * bend * 127);
  };
  const band = Math.ceil(Math.max(rim, r) * k) + 1;
  for (let cy = 0; cy < ch; cy++) {
    const inner = cy > band && cy < ch - band;
    for (let cx = 0; cx < cw; cx++) {
      if (inner && cx === band && cw - band > cx) cx = cw - band;
      paint(cx, cy);
    }
  }
  g.putImageData(img, 0, 0);
  return cv.toDataURL();
}

function lensFor(w, h, r) {
  const key = `${w}x${h}x${r}`;
  let lens = lenses.get(key);
  if (lens) { lenses.delete(key); lenses.set(key, lens); return lens.id; }
  const small = Math.min(w, h), rim = small < 64 ? small * 0.38 : 24;
  const id = `lens-${++lensId}`, power = rim * 2.3;
  const box = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  box.innerHTML = `<filter id="${id}" x="0" y="0" width="${w}" height="${h}" filterUnits="userSpaceOnUse" color-interpolation-filters="sRGB"><feImage href="${lensMap(w, h, r, rim)}" x="0" y="0" width="${w}" height="${h}" preserveAspectRatio="none" result="m"/><feDisplacementMap in="SourceGraphic" in2="m" scale="${power.toFixed(1)}" xChannelSelector="R" yChannelSelector="G"/></filter>`;
  lens = { id, node: box.firstChild };
  lensDefs.append(lens.node);
  lenses.set(key, lens);
  if (lenses.size > GLASS_KEEP) {
    const [oldKey, old] = lenses.entries().next().value;
    if (!document.querySelector(`[data-lens="${old.id}"]`)) { old.node.remove(); lenses.delete(oldKey); }
  }
  return id;
}

function fitLens(el) {
  const w = el.offsetWidth, h = el.offsetHeight;
  if (w < 12 || h < 12) return;
  const raw = window.getComputedStyle(el).borderTopLeftRadius, half = Math.min(w, h) / 2;
  const r = Math.round(Math.min(half, raw.endsWith("%") ? half * 2 * parseFloat(raw) / 100 : parseFloat(raw) || 0));
  const id = lensFor(w, h, r);
  if (el.dataset.lens === id) return;
  el.dataset.lens = id;
  el.style.setProperty("--lens", `url(#${id})`);
}

function findGlass() {
  lensRaf = 0;
  for (const el of document.querySelectorAll(GLASS_AT)) {
    if (lensSeen.has(el)) continue;
    lensSeen.add(el);
    lensSize.observe(el);
  }
}

export function currentGlass() {
  let v = null;
  try { v = localStorage.getItem(GLASS_KEY); } catch (_) {}
  return GLASS_KINDS[v] ? v : "matte";
}

function glassDefs() {
  if (lensDefs) return;
  lensDefs = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  lensDefs.setAttribute("aria-hidden", "true");
  lensDefs.style.cssText = "position:fixed;width:0;height:0;pointer-events:none";
  document.body.append(lensDefs);
}

export function glassLens(el) {
  glassDefs();
  fitLens(el);
}

export function applyGlass(kind) {
  const root = document.documentElement;
  try { localStorage.setItem(GLASS_KEY, kind); } catch (_) {}
  if (kind === "matte") {
    delete root.dataset.glass;
    lensDom?.disconnect();
    lensSize?.disconnect();
    lensDom = lensSize = lensSeen = null;
    return;
  }
  root.dataset.glass = kind;
  if (lensDom) return;
  glassDefs();
  lensSeen = new WeakSet();
  lensSize = new window.ResizeObserver(list => { for (const e of list) fitLens(e.target); });
  lensDom = new window.MutationObserver(() => { lensRaf ||= window.requestAnimationFrame(findGlass); });
  lensDom.observe(document.body, { childList: true, subtree: true });
  findGlass();
}

(function initTheme() {
  applyTheme();
  let look = null;
  try { look = localStorage.getItem("project-look"); } catch (_) {}
  document.documentElement.dataset.look = look || "kadr";
  const glass = currentGlass();
  if (glass !== "matte") document.body ? applyGlass(glass) : document.addEventListener("DOMContentLoaded", () => applyGlass(glass), { once: true });
})();

