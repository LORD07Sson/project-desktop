import { currentMotion } from "./ui-prefs.js";
import { playSfx } from "./ui-sfx.js";

const EYE_SVG = `<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
  <g class="pw-lid">
    <path class="pw-arc" d="M4.5 11.5Q12 16.5 19.5 11.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>
    <path class="pw-lashes" d="M6.2 13.4l-1.3 2.1M9 14.9l-.6 2.4M12 15.4v2.5M15 14.9l.6 2.4M17.8 13.4l1.3 2.1" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>
  </g>
  <circle class="pw-pupil" cx="12" cy="14.2" r="2.9" fill="currentColor"/>
</svg>`;

const MAX_ANIM_CHARS = 64;

function reducedMotion() {
  if (currentMotion() === "off") return true;
  try { return window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches; } catch (_) { return false; }
}

export function enhancePasswordInput(input) {
  if (!input || input.dataset.pwEnhanced === "1" || input.dataset.noPwReveal === "1") return;
  if (input.type !== "password") return;
  const parent = input.parentElement;
  if (!parent) return;

  input.dataset.pwEnhanced = "1";
  const wrap = document.createElement("span");
  wrap.className = "pw-wrap";
  parent.insertBefore(wrap, input);
  wrap.appendChild(input);

  const fx = document.createElement("span");
  fx.className = "pw-fx";
  fx.setAttribute("aria-hidden", "true");

  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "pw-eye";
  btn.title = "Показать пароль";
  btn.setAttribute("aria-label", "Показать пароль");
  btn.setAttribute("aria-pressed", "false");
  btn.innerHTML = EYE_SVG;

  wrap.append(fx, btn);

  let revealed = false;
  let animTimer = null;

  const stopFx = () => {
    clearTimeout(animTimer);
    animTimer = null;
    wrap.classList.remove("is-morphing");
    fx.innerHTML = "";
    fx.className = "pw-fx";
  };

  input.addEventListener("input", stopFx);
  input.addEventListener("keydown", stopFx);

  btn.addEventListener("click", () => {
    const next = !revealed;
    revealed = next;
    btn.classList.toggle("is-open", next);
    btn.title = next ? "Скрыть пароль" : "Показать пароль";
    btn.setAttribute("aria-label", btn.title);
    btn.setAttribute("aria-pressed", String(next));
    playSfx("lock", { volume: 0.34 });

    const val = input.value || "";
    stopFx();

    if (!val || reducedMotion()) {
      input.type = next ? "text" : "password";
      return;
    }

    const cs = window.getComputedStyle(input);
    fx.style.paddingLeft = cs.paddingLeft;
    fx.style.fontSize = cs.fontSize;
    fx.style.letterSpacing = cs.letterSpacing;

    const chars = [...val.slice(0, MAX_ANIM_CHARS)];
    const stepMs = Math.min(22, Math.max(8, Math.floor(260 / Math.max(1, chars.length))));
    const frag = document.createDocumentFragment();
    chars.forEach((ch, idx) => {
      const cell = document.createElement("span");
      cell.className = "pw-ch";
      cell.style.setProperty("--d", `${idx * stepMs}ms`);
      const dot = document.createElement("span");
      dot.className = "pw-dot";
      dot.textContent = "•";
      const glyph = document.createElement("span");
      glyph.className = "pw-glyph";
      glyph.textContent = ch === " " ? "\u00a0" : ch;
      cell.append(dot, glyph);
      frag.appendChild(cell);
    });
    fx.appendChild(frag);
    wrap.classList.add("is-morphing");
    fx.classList.add(next ? "is-show" : "is-hide");
    input.type = next ? "text" : "password";

    const totalMs = chars.length * stepMs + 280;
    animTimer = setTimeout(stopFx, totalMs);
  });
}

function scan(root) {
  if (!root || root.nodeType !== 1) return;
  if (root.tagName === "INPUT") {
    if (root.type === "password") enhancePasswordInput(root);
    return;
  }
  if (!root.getElementsByTagName || !root.getElementsByTagName("input").length) return;
  root.querySelectorAll('input[type="password"]').forEach(enhancePasswordInput);
}

export function startPasswordReveal(root = document.body) {
  if (!root || typeof MutationObserver === "undefined") return;
  scan(root);
  const queue = new Set();
  let frame = 0;
  const flush = () => {
    frame = 0;
    const nodes = [...queue];
    queue.clear();
    for (const n of nodes) if (n.isConnected) scan(n);
  };
  new MutationObserver(list => {
    for (const m of list) {
      for (const n of m.addedNodes) {
        if (n.nodeType === 1) queue.add(n);
      }
    }
    if (queue.size && !frame) frame = requestAnimationFrame(flush);
  }).observe(root, { childList: true, subtree: true });
}
