import { esc } from "./utils.js";

const CIRC = 2 * Math.PI * 7;

let transferState = null;
let lofiState = { active: false, loading: false, name: "", startedAt: 0 };
let doneTimer = null;
let tickTimer = null;

function pillEl() {
  return document.getElementById("live-island");
}

function fmtElapsed(sec) {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const r = String(s % 60).padStart(2, "0");
  return `${m}:${r}`;
}

function ensureTick() {
  const need = !transferState && lofiState.active && !lofiState.loading;
  if (need && !tickTimer) {
    tickTimer = setInterval(renderIsland, 1000);
  } else if (!need && tickTimer) {
    clearInterval(tickTimer);
    tickTimer = null;
  }
}

function renderIsland() {
  const el = pillEl();
  if (!el) return;
  ensureTick();

  if (transferState) {
    const { pct, done, kind, count, paused } = transferState;
    const tone = done ? "ok" : paused ? "muted" : "blue";
    const clamped = Math.max(0, Math.min(100, Number(pct) || 0));
    const offset = CIRC * (1 - clamped / 100);
    const label = done ? "Готово" : paused ? "Пауза" : `${Math.round(clamped)}%`;
    const view = done ? "transfer-done" : "transfer-run";

    el.dataset.mode = "transfer";
    el.dataset.tone = tone;
    el.title = kind === "download" ? "Активное скачивание" : "Активная загрузка";

    if (el.dataset.view !== view) {
      el.dataset.view = view;
      const icon = done
        ? `<span class="li-check"><svg viewBox="0 0 16 16" width="11" height="11" aria-hidden="true"><path d="M3.5 8.4l3 3 6-6.3" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg></span>`
        : `<svg class="li-ring" viewBox="0 0 18 18" width="18" height="18" aria-hidden="true">
            <circle class="li-ring-bg" cx="9" cy="9" r="7"/>
            <circle class="li-ring-fg" cx="9" cy="9" r="7" stroke-dasharray="${CIRC.toFixed(2)}" stroke-dashoffset="${offset.toFixed(2)}"/>
          </svg>`;
      el.innerHTML = `${icon}<span class="li-val">${label}</span><span class="li-cnt" hidden></span>`;
    } else {
      const ring = el.querySelector(".li-ring-fg");
      if (ring) ring.setAttribute("stroke-dashoffset", offset.toFixed(2));
      const val = el.querySelector(".li-val");
      if (val && val.textContent !== label) val.textContent = label;
    }

    const cnt = el.querySelector(".li-cnt");
    if (cnt) {
      if (count > 1 && !done) {
        cnt.textContent = `+${count - 1}`;
        cnt.hidden = false;
      } else {
        cnt.hidden = true;
      }
    }

    el.hidden = false;
    requestAnimationFrame(() => el.classList.add("on"));
    return;
  }

  if (lofiState.active) {
    const elapsed = lofiState.loading ? "…" : fmtElapsed((Date.now() - lofiState.startedAt) / 1000);
    el.dataset.mode = "lofi";
    el.dataset.tone = lofiState.loading ? "muted" : "lofi";
    el.title = `Lofi-радио: ${lofiState.name}`;

    if (el.dataset.view !== "lofi") {
      el.dataset.view = "lofi";
      el.innerHTML = `<span class="li-wave" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></span><span class="li-name">${esc(lofiState.name)}</span><span class="li-val">${elapsed}</span>`;
    } else {
      const nameEl = el.querySelector(".li-name");
      if (nameEl && nameEl.textContent !== lofiState.name) nameEl.textContent = lofiState.name;
      const valEl = el.querySelector(".li-val");
      if (valEl && valEl.textContent !== elapsed) valEl.textContent = elapsed;
    }
    const wave = el.querySelector(".li-wave");
    if (wave) wave.classList.toggle("on", !lofiState.loading);

    el.hidden = false;
    requestAnimationFrame(() => el.classList.add("on"));
    return;
  }

  el.classList.remove("on");
  setTimeout(() => {
    if (!transferState && !lofiState.active) {
      el.hidden = true;
      delete el.dataset.view;
      delete el.dataset.mode;
    }
  }, 240);
}

export function updateIslandTransfer(info) {
  clearTimeout(doneTimer);
  if (!info) {
    transferState = null;
    renderIsland();
    return;
  }
  transferState = info;
  renderIsland();
  if (info.done) {
    doneTimer = setTimeout(() => {
      transferState = null;
      renderIsland();
    }, 1700);
  }
}

export function updateIslandLofi({ status, name }) {
  const active = status === "playing" || status === "loading";
  if (active && !lofiState.active) {
    lofiState.startedAt = Date.now();
  }
  if (!active) lofiState.startedAt = 0;
  lofiState = {
    active,
    loading: status === "loading",
    name: name || "Lofi",
    startedAt: lofiState.startedAt || Date.now(),
  };
  renderIsland();
}

export function initLiveIsland() {
  const el = pillEl();
  if (!el || el.dataset.wired === "1") return;
  el.dataset.wired = "1";
  el.addEventListener("click", () => {
    if (el.dataset.mode === "lofi") {
      document.getElementById("lofi-btn")?.click();
    } else if (el.dataset.mode === "transfer") {
      const card = document.querySelector("#dl-root .dl-card");
      if (card) {
        card.classList.remove("is-nudge");
        void card.offsetWidth;
        card.classList.add("is-nudge");
        setTimeout(() => card.classList.remove("is-nudge"), 450);
      }
    }
  });
}
