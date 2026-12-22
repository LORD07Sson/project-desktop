import { API_BASE } from "./api.js";
import { currentMotion, sfxOn } from "./ui-prefs.js";
import scoreUrl from "../assets/film-score.webm";

const SEEN_KEY = "project-film-seen";
const MAX_WIDTH = 2560;
const VOLUME = 0.6;
const POSTER = [440, 660];
const root = document.documentElement;
let live = null;

export function filmDue() {
  let seen = false;
  try { seen = localStorage.getItem(SEEN_KEY) === "1"; } catch (_) { }
  return !seen && currentMotion() === "on" && !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

async function loadPosters(list, alive) {
  const { count } = await (await fetch(`${API_BASE}/login-wall`)).json();
  const ids = Array.from({ length: count || 0 }, (_, i) => i).sort(() => Math.random() - 0.5).slice(0, 24);
  await Promise.all(ids.map(async id => {
    const res = await fetch(`${API_BASE}/login-wall/${id}`);
    if (!res.ok || !alive()) return;
    const img = await window.createImageBitmap(await res.blob(), { resizeWidth: POSTER[0], resizeHeight: POSTER[1], resizeQuality: "high" });
    if (alive()) list.push(img); else img.close();
  }).map(p => p.catch(() => { })));
}

async function loadScore() {
  const audio = new window.Audio();
  const src = URL.createObjectURL(await (await fetch(scoreUrl)).blob());
  audio.volume = VOLUME;
  audio.src = src;
  audio.addEventListener("ended", () => URL.revokeObjectURL(src), { once: true });
  return audio;
}

function fadeOut(audio) {
  const step = VOLUME / 12;
  const timer = setInterval(() => {
    if (audio.volume > step) { audio.volume -= step; return; }
    clearInterval(timer);
    audio.pause();
    URL.revokeObjectURL(audio.src);
  }, 25);
}

function palette() {
  const css = getComputedStyle(root);
  const ink = document.createElement("canvas").getContext("2d");
  const pick = name => { ink.fillStyle = "#000"; ink.fillStyle = css.getPropertyValue(name).trim(); return /^#[0-9a-f]{6}$/i.test(ink.fillStyle) ? ink.fillStyle : undefined; };
  return { fire: pick("--fire"), gold: pick("--gold"), ink: pick("--ink"), bg: pick("--bg") };
}

export function playFilm({ onReveal, onKey } = {}) {
  if (live) return live;
  try { localStorage.setItem(SEEN_KEY, "1"); } catch (_) { }
  const back = document.activeElement;
  const el = document.createElement("div");
  el.className = "film";
  el.innerHTML = `<canvas role="img" aria-label="Ролик о проекте: название, дедлайн, провал, мотивация и герой"></canvas><div class="film-bar"><button type="button" class="film-mute" aria-label="Звук"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9.5v5h3.5L12 18.5v-13L7.5 9.5z"/><path class="on" d="M15.5 9a4.2 4.2 0 0 1 0 6M18 6.5a8 8 0 0 1 0 11"/><path class="off" d="m16 9.5 5 5m0-5-5 5"/></svg></button><button type="button" class="film-skip">Пропустить</button></div>`;
  document.body.append(el);
  root.dataset.film = "on";

  live = new Promise(resolve => {
    const canvas = el.firstElementChild;
    const posters = [];
    let film = null, score = null, muted = !sfxOn(), raf = 0, last = 0, t = 0, shown = false, over = false, idle = 0;

    const reveal = () => {
      if (shown) return;
      shown = true;
      root.dataset.film = "out";
      onReveal?.();
    };
    const mute = value => {
      muted = value;
      el.classList.toggle("muted", muted);
      if (!score) return;
      score.muted = muted;
      if (!muted && score.paused && t > 0) { score.currentTime = t; score.play().catch(() => { }); }
    };
    const hush = () => { if (document.hidden) score?.pause(); else if (!over && t > 0) score?.play().catch(() => { }); };
    const stop = () => {
      if (over) return;
      over = true;
      if (score && t < cue.end) fadeOut(score);
      document.removeEventListener("visibilitychange", hush);
      cancelAnimationFrame(raf);
      clearTimeout(idle);
      window.removeEventListener("keydown", key, true);
      window.removeEventListener("resize", size);
      reveal();
      el.classList.add("off");
      setTimeout(() => {
        el.remove();
        posters.forEach(p => p.close());
      }, 320);
      setTimeout(() => { if (root.dataset.film === "out") delete root.dataset.film; }, 1500);
      live = null;
      if (back?.isConnected && document.activeElement === document.body) back.focus?.({ preventScroll: true });
      resolve();
    };
    const size = () => {
      if (!film) return;
      const k = Math.min(window.devicePixelRatio || 1, MAX_WIDTH / window.innerWidth);
      film.resize(window.innerWidth * k, window.innerHeight * k);
      film.draw(t);
    };
    const key = e => {
      if (["Shift", "Control", "Alt", "Meta", "CapsLock", "Tab"].includes(e.key)) return;
      if (e.altKey || (e.ctrlKey && e.key.toLowerCase() !== "v")) return;
      e.stopPropagation();
      stop();
      if (!onKey?.(e)) e.preventDefault();
    };
    const wake = () => {
      el.classList.add("awake");
      clearTimeout(idle);
      idle = setTimeout(() => el.classList.remove("awake"), 2600);
    };
    const tick = now => {
      raf = requestAnimationFrame(tick);
      if (document.getElementById("app-splash")) { last = now; return; }
      if (t === 0) score?.play().catch(() => { });
      t += Math.min(now - last, 100) / 1000;
      last = now;
      if (score && !score.paused && score.currentTime > 0) {
        const drift = score.currentTime - t;
        if (Math.abs(drift) > 0.3) score.currentTime = t; else t += drift * 0.02;
      }
      if (t >= cue.end) { stop(); return; }
      film.draw(t);
      if (t >= cue.near && root.dataset.film === "on") root.dataset.film = "near";
      if (t >= cue.reveal) reveal();
    };
    mute(muted);
    const cue = { end: Infinity, near: Infinity, reveal: Infinity };

    window.addEventListener("keydown", key, true);
    window.addEventListener("resize", size);
    document.addEventListener("visibilitychange", hush);
    el.querySelector(".film-mute").addEventListener("click", e => { e.stopPropagation(); mute(!muted); });
    el.addEventListener("click", stop);
    el.addEventListener("pointermove", wake, { passive: true });
    wake();
    loadPosters(posters, () => !over).catch(() => { });
    const sound = loadScore().catch(() => null);
    import("./film-scenes.js").then(async m => {
      await Promise.all(m.FILM_FONTS.map(f => document.fonts.load(f, "Project Дедлайн 0123"))).catch(() => { });
      if (over) return;
      film = m.createFilm(canvas, { ...palette(), posters: () => posters });
      cue.end = film.length;
      cue.near = film.near;
      cue.reveal = film.reveal;
      size();
      await film.warm(() => !over);
      score = await sound;
      if (over) return;
      mute(muted);
      last = window.performance.now();
      el.classList.add("ready");
      raf = requestAnimationFrame(tick);
    }).catch(stop);
  });
  return live;
}
