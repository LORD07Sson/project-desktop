import { esc, plural } from "./utils.js";
import { hdPosterAttrs, imgProxy } from "./title-page.js";
import { matrixReveal, still } from "./motion.js";
import { rollText } from "./roll-digits.js";

const STORE = "pf-works-mode";
const SIDES = ["a", "b", "c"];
const two = n => String(n).padStart(2, "0");
const svg = d => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${d}"/></svg>`;
const MIC = svg("M12 3a3 3 0 0 1 3 3v5a3 3 0 0 1-6 0V6a3 3 0 0 1 3-3ZM5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21");

function worksOf(d) {
  if (Array.isArray(d.works)) return d.works.filter(w => w.episodes || w.roles?.length || w.characters?.length);
  return (d.voiced_roles || []).filter(g => g.characters?.length).map(g => ({ ...g, episodes: 0, done: 0, roles: [] }));
}

const series = n => plural(n, "серия", "серии", "серий");
const rolesOf = w => (w.roles?.length ? w.roles.join(", ") : w.characters?.length ? "Озвучка" : "В составе");

function lineOf(w) {
  if (w.episodes) return w.done >= w.episodes ? (w.episodes === 1 ? "серия, закрыта" : `${series(w.episodes)}, все закрыты`) : `${series(w.episodes)}${w.done ? `, закрыто ${w.done}` : " в работе"}`;
  return w.characters?.length ? plural(w.characters.length, "персонаж", "персонажа", "персонажей") : "";
}
const bigOf = w => w.episodes || w.characters?.length || "";

function charsHtml(w) {
  const list = w.characters || [];
  if (!list.length) return "";
  return `<div class="pw-chars">${list.map(c => {
    const img = imgProxy(c.image_url);
    return `<span class="pw-char">${img ? `<img src="${img}" alt="" loading="lazy">` : `<i class="ph"></i>`}<span>${esc(c.name)}</span></span>`;
  }).join("")}</div>`;
}

const textHtml = w => {
  const line = lineOf(w);
  return `${bigOf(w) ? `<b>${bigOf(w)}</b>` : ""}${line ? `<p>${esc(line)}</p>` : ""}${charsHtml(w)}`;
};
const nameSize = s => {
  const word = Math.max(...s.split(/[\s-]+/).map(x => x.length));
  return s.length > 58 || word > 15 ? "s" : s.length > 26 || word > 10 ? "m" : "l";
};

function shotHtml(w, i) {
  const name = w.title_name || "Без названия";
  return `<button type="button" class="pw-shot" data-pw-shot="${i}" title="${esc(name)}">
    <img ${hdPosterAttrs(w.title_id, w.poster_url, 300)} alt="" draggable="false">
    ${w.characters?.length ? `<span class="pw-mic">${MIC}${w.characters.length}</span>` : ""}
  </button>`;
}

export function worksHtml(d) {
  const list = worksOf(d);
  if (!list.length) return "";
  const chars = list.reduce((s, w) => s + (w.characters?.length || 0), 0);
  const done = list.reduce((s, w) => s + (w.done || 0), 0);
  const sum = [
    done ? `${done} ${series(done)} закрыто` : "",
    chars ? `${chars} ${plural(chars, "персонаж", "персонажа", "персонажей")}` : "",
  ].filter(Boolean).join(" · ");
  return `
    <section class="pf-card pw" data-pw>
      <div class="pf-card-head"><h3>Портфолио <span class="n">${list.length}</span></h3>${sum ? `<span class="pf-voiced-m">${sum}</span>` : ""}</div>
      <div class="pw-stage">
        <h4 class="pw-name" data-pw-fly></h4>
        <div class="pw-shots"></div>
        <div class="pw-thumbs"${list.length < 2 ? " hidden" : ""}>${list.map((w, i) => `<button type="button" data-pw-go="${i}" title="${esc(w.title_name || "")}" aria-label="${esc(w.title_name || "")}"><img ${hdPosterAttrs(w.title_id, w.poster_url, 60)} alt="" loading="lazy" draggable="false"></button>`).join("")}</div>
        <div class="pw-num" data-pw-fly><span class="pw-cur">01</span><span class="pw-of">${two(list.length)}</span><i>(${plural(list.length, "тайтл", "тайтла", "тайтлов")})</i></div>
        <div class="pw-text" data-pw-fly></div>
        <div class="pw-meta" data-pw-fly>${list.length > 1 ? `<button type="button" data-pw-mode></button>` : ""}<span class="pw-by"></span></div>
        <div class="pw-nav" data-pw-fly${list.length < 2 ? " hidden" : ""}>
          <span class="pw-cap"></span>
          <button type="button" data-pw-step="-1" aria-label="Предыдущий тайтл">${svg("M19 12H5M11 6l-6 6 6 6")}</button>
          <button type="button" data-pw-step="1" aria-label="Следующий тайтл">${svg("M5 12h14M13 6l6 6-6 6")}</button>
        </div>
      </div>
    </section>`;
}

const GLIDE = { duration: 620, easing: "cubic-bezier(.2,.85,.2,1)" };

function rise(el) {
  el.animate([
    { clipPath: "inset(0 -20px 100% -20px)", transform: "translateY(26px)" },
    { clipPath: "inset(0 -20px -20px -20px)", transform: "none" },
  ], { duration: 560, delay: 120, easing: "cubic-bezier(.2,.85,.2,1)", fill: "backwards" });
}

export function wireWorks(root, d) {
  const card = root.querySelector("[data-pw]");
  if (!card) return;
  const list = worksOf(d);
  const n = list.length;
  const $ = s => card.querySelector(s);
  const [stage, shots, thumbs, name, text] = [".pw-stage", ".pw-shots", ".pw-thumbs", ".pw-name", ".pw-text"].map($);
  const flies = [...card.querySelectorAll("[data-pw-fly]")];
  let at = 0;
  let turn = 0;
  let mode = "zoom";
  try { if (n > 1 && localStorage.getItem(STORE) === "row") mode = "row"; } catch (_) { }
  const side = () => (n === 1 ? "b" : SIDES[turn % SIDES.length]);
  const shown = () => {
    const k = mode === "row" ? 3 : side() === "c" ? 2 : 1;
    return Array.from({ length: Math.min(k, n) }, (_, i) => (at + i) % n);
  };

  const fill = () => {
    const w = list[at];
    const title = w.title_name || "Без названия";
    name.textContent = title;
    name.dataset.size = nameSize(title);
    text.innerHTML = textHtml(w);
    $(".pw-by").textContent = [w.season, rolesOf(w)].filter(Boolean).join("\n");
    $(".pw-cap").textContent = n > 1 ? `Дальше\n${list[(at + 1) % n].title_name || ""}` : "";
  };
  const more = e => {
    const c = $(".pw-chars");
    if (!c) return;
    const over = () => c.scrollHeight > c.clientHeight + 2;
    if (e?.type !== "scroll") {
      c.classList.remove("is-tight");
      c.classList.toggle("is-tight", over());
    }
    c.classList.toggle("is-more", over());
    c.classList.toggle("is-end", c.scrollTop + c.clientHeight > c.scrollHeight - 3);
  };
  const place = () => {
    card.dataset.mode = mode;
    card.dataset.side = side();
    const m = $("[data-pw-mode]");
    if (m) m.textContent = mode === "row" ? "Крупнее" : "В ряд";
    const want = shown();
    const have = new Map([...shots.children].map(b => [Number(b.dataset.pwShot), b]));
    const fresh = [];
    want.forEach(i => {
      let b = have.get(i);
      if (!b) {
        b = document.createRange().createContextualFragment(shotHtml(list[i], i)).firstElementChild;
        fresh.push(b);
      }
      have.delete(i);
      shots.append(b);
    });
    have.forEach(b => b.remove());
    thumbs.querySelectorAll("[data-pw-go]").forEach((b, i) => b.classList.toggle("on", i === at));
    const on = thumbs.children[at];
    if (on) {
      const flat = thumbs.scrollWidth > thumbs.clientWidth;
      thumbs.scrollTo({ [flat ? "left" : "top"]: flat ? on.offsetLeft - (thumbs.clientWidth - on.offsetWidth) / 2 : on.offsetTop - (thumbs.clientHeight - on.offsetHeight) / 2, behavior: still() ? "auto" : "smooth" });
    }
    return fresh;
  };

  const go = (next, nextMode = mode) => {
    const to = (next + n) % n;
    if (to === at && nextMode === mode) return;
    const swap = to !== at;
    const calm = still();
    const before = calm ? null : new Map([...flies, ...shots.children].map(el => [el, el.getBoundingClientRect()]));
    if (swap && nextMode === mode) turn += 1;
    at = to;
    if (nextMode !== mode) {
      mode = nextMode;
      try { localStorage.setItem(STORE, mode); } catch (_) { }
    }
    if (swap) fill();
    const fresh = place();
    more();
    if (swap) rollText($(".pw-cur"), two(at + 1));
    if (calm) return;
    for (const el of [...flies, ...shots.children]) {
      const a = before.get(el);
      if (!a) continue;
      el.getAnimations().forEach(x => x.cancel());
      const b = el.getBoundingClientRect();
      if (swap && (el === name || el === text)) { rise(el); continue; }
      const dx = a.left - b.left;
      const dy = a.top - b.top;
      const scale = el.parentElement === shots && b.width ? a.width / b.width : 1;
      if (Math.abs(dx) + Math.abs(dy) < 1 && Math.abs(scale - 1) < .01) continue;
      el.animate([{ transform: `translate(${dx}px, ${dy}px) scale(${scale})` }, { transform: "none" }], GLIDE);
    }
    fresh.forEach((b, i) => matrixReveal(b.querySelector("img"), { delay: i * 120 }));
  };

  fill();
  place();
  text.addEventListener("scroll", more, true);
  if (typeof window.ResizeObserver === "function") new window.ResizeObserver(more).observe(stage);
  stage.addEventListener("click", async e => {
    const step = e.target.closest("[data-pw-step]");
    if (step) { go(at + Number(step.dataset.pwStep)); return; }
    const thumb = e.target.closest("[data-pw-go]");
    if (thumb) { go(Number(thumb.dataset.pwGo)); return; }
    if (e.target.closest("[data-pw-mode]")) { go(at, mode === "row" ? "zoom" : "row"); return; }
    const shot = e.target.closest("[data-pw-shot]");
    if (!shot) return;
    const i = Number(shot.dataset.pwShot);
    if (mode === "row") { go(i, "zoom"); return; }
    if (i !== at) { go(i); return; }
    const { openTitleDetail } = await import("./titles.js");
    openTitleDetail(list[i].title_id);
  });
  stage.addEventListener("keydown", e => {
    if (n < 2 || (e.key !== "ArrowRight" && e.key !== "ArrowLeft")) return;
    e.preventDefault();
    go(at + (e.key === "ArrowRight" ? 1 : -1));
  });
  if (still() || typeof window.IntersectionObserver !== "function") return;
  const first = [...shots.querySelectorAll("img")].map(img => matrixReveal(img, { hold: true }));
  const io = new window.IntersectionObserver(entries => {
    if (!entries.some(x => x.isIntersecting)) return;
    io.disconnect();
    first.forEach((start, i) => setTimeout(() => start?.(), 180 + i * 140));
  }, { threshold: .35 });
  io.observe(stage);
}
