import { still } from "./motion.js";

const OUT = "cubic-bezier(.2, .85, .25, 1)";
const SPRING = "cubic-bezier(.3, 1.7, .5, 1)";
const SWING = "cubic-bezier(.45, 0, .25, 1)";
const up = y => `translateY(${y}px)`;
const by = (x, y) => `translate(${x}px, ${y}px)`;

function mv(el, frames, { ms = 420, at = 0, ease = OUT, origin, times = 1 } = {}) {
  if (!el) return null;
  el.style.transformBox = origin ? "view-box" : "fill-box";
  el.style.transformOrigin = origin || "50% 50%";
  return el.animate(frames, { duration: ms, delay: at, easing: ease, iterations: times, fill: "backwards" });
}
const seq = (list, prop = "transform") => list.map(v => ({ [prop]: v }));
const wipe = [{ clipPath: "inset(-5% 100% -5% 0)" }, { clipPath: "inset(-5% -5% -5% 0)" }];
const blink = [{ opacity: 1 }, { opacity: .1 }, { opacity: 1 }, { opacity: .1 }, { opacity: 1 }];

const NAV = {
  queue: ([box, tick]) => [
    mv(box, seq(["scale(1)", "scale(.86)", "scale(1.05)", "none"])),
    mv(tick, wipe, { ms: 300, at: 110 }),
  ],
  overview: tiles => [[9.5, 0, 9.5, 9.5], [0, 9.5, -9.5, 9.5], [0, -9.5, 9.5, -9.5], [-9.5, 0, -9.5, -9.5]].map(([a, b, c, d], i) =>
    mv(tiles[i], [{ transform: "none", easing: SWING }, { transform: by(a, b), offset: .5, easing: SWING }, { transform: by(c, d) }], { ms: 640, ease: "linear" })),
  list: ([page, lines, ...dots]) => [
    mv(page, seq(["none", "scale(1, .94)", "none"])),
    mv(lines, wipe, { ms: 380, at: 60 }),
    ...dots.map((d, i) => mv(d, seq(["scale(0)", "scale(1.7)", "none"]), { ms: 300, at: i * 90 })),
  ],
  board: ([, tall, card]) => [
    mv(card, seq(["none", `${by(-1, -4)} rotate(9deg)`, `${by(-6.6, -2.6)} rotate(-7deg)`, `${by(-1, -3)} rotate(4deg)`, "none"]), { ms: 680, ease: SWING }),
    mv(tall, seq(["none", up(1.6), up(1.6), "none"]), { ms: 680, ease: SWING }),
  ],
  calendar: ([, head, r1, r2, a, b]) => [
    mv(r1, seq(["none", up(-1.8), "none"]), { ms: 300 }),
    mv(r2, seq(["none", up(-1.8), "none"]), { ms: 300, at: 90 }),
    mv(head, seq(["none", up(.8), "none"]), { ms: 340 }),
    mv(a, seq(["none", by(3, -2.4), by(6, 0)]), { ms: 460, at: 80, ease: SWING }),
    mv(b, seq(["none", by(-3, 2.4), by(-6, 0)]), { ms: 460, at: 80, ease: SWING }),
  ],
  titles: ([cover, ribbon]) => [
    mv(cover, seq(["none", "rotate(-5deg)", "rotate(2deg)", "none"])),
    mv(ribbon, seq(["none", "scaleY(.2)", "scaleY(1.22)", "none"]), { ms: 520, origin: "12px 3.5px" }),
  ],
  nyaa: ([flame, body]) => {
    const fly = [
      { transform: "none", opacity: 1, easing: "cubic-bezier(.6, 0, .9, .4)" },
      { transform: by(9, -9), opacity: 0, offset: .42 },
      { transform: by(-8, 8), opacity: 0, offset: .43, easing: OUT },
      { transform: "none", opacity: 1 },
    ];
    return [mv(body, fly, { ms: 640, ease: "linear" }), mv(flame, fly, { ms: 640, at: 25, ease: "linear" })];
  },
  a365: ([screen, base, play]) => [
    mv(play, [
      { transform: "none", opacity: 1 }, { transform: up(-6), opacity: 0, offset: .4 },
      { transform: up(6), opacity: 0, offset: .41 }, { transform: "none", opacity: 1 },
    ], { ms: 520 }),
    mv(base, seq(["none", "scaleX(.4)", "scaleX(1.2)", "none"]), { ms: 520 }),
    mv(screen, seq(["none", up(-.8), "none"]), { ms: 380 }),
  ],
  parser: ([screen, arrow]) => [
    mv(arrow, [
      { transform: "none", opacity: 1 }, { transform: up(5), opacity: 0, offset: .38 },
      { transform: up(-7), opacity: 0, offset: .39 }, { transform: up(1.2), opacity: 1, offset: .8 }, { transform: "none", opacity: 1 },
    ], { ms: 560 }),
    mv(screen, seq(["none", "none", up(1.2), "none"]), { ms: 560 }),
  ],
  luatools: ([pad, cross, a, b]) => {
    const tilt = seq(["none", "rotate(-9deg)", "rotate(8deg)", "none"]);
    return [
      ...[pad, cross, a, b].map(el => mv(el, tilt, { ms: 480, ease: SWING, origin: "12px 12px" })),
      ...[a, b].map((el, i) => el?.animate([{ opacity: 1 }, { opacity: .15 }, { opacity: 1 }], { duration: 170, delay: 60 + i * 140 })),
    ];
  },
  messages: ([bubble, ...dots]) => [
    mv(bubble, seq(["none", "scale(.93)", "none"])),
    ...dots.map((d, i) => mv(d, seq(["none", up(-2.8), "none"]), { ms: 300, at: i * 85, ease: SWING, times: 2 })),
  ],
  feed: ([dial, hand]) => [
    mv(dial, seq(["none", "scale(1.07)", "none"]), { ms: 620 }),
    mv(hand, seq(["rotate(0)", "rotate(1turn)"]), { ms: 620, ease: SWING, origin: "12px 12px" }),
  ],
  team: ([h2, b2, h1, b1]) => [
    ...[h2, b2].map(el => mv(el, [{ transform: by(-6, 0), opacity: .2 }, { transform: by(1, 0), opacity: 1 }, { transform: "none", opacity: 1 }], { ms: 460 })),
    mv(h1, seq(["none", up(-1.8), "none"]), { ms: 360, at: 120 }),
    mv(b1, seq(["none", "scale(1.05, .93)", "none"]), { ms: 360, at: 120, origin: "9px 19.5px" }),
  ],
  analytics: ([a, b, c]) => [[a, "6px 20px"], [b, "12px 20px"], [c, "18px 20px"]].map(([el, origin], i) =>
    mv(el, seq(["scaleY(.12)", "scaleY(1.12)", "none"]), { ms: 460, at: i * 75, origin })),
  services: ([a, b, la, lb]) => [
    ...[[a, 1], [la, 1], [b, -1], [lb, -1]].map(([el, k]) => mv(el, seq(["none", by(1.7 * k, 0), "none"]), { ms: 420 })),
    la?.animate(blink, { duration: 560 }), lb?.animate(blink, { duration: 560, delay: 130 }),
  ],
  profile: ([head, body]) => [
    mv(head, seq(["none", up(-2.8), up(.7), "none"]), { ms: 480 }),
    mv(body, seq(["none", "scale(1.06, .84)", "scale(.98, 1.05)", "none"]), { ms: 480, origin: "12px 20px" }),
  ],
  settings: ([gear, hub]) => [
    mv(gear, seq(["rotate(0)", "rotate(1turn)"]), { ms: 720, origin: "13px 12px" }),
    mv(hub, seq(["none", "scale(.66)", "none"]), { ms: 460 }),
  ],
};

const MENU = {
  "refresh-btn": ([a]) => [mv(a, seq(["rotate(0)", "rotate(1turn)"]), { ms: 560, ease: SWING, origin: "12px 12px" })],
  "open-shortcuts": ([box, keys]) => [
    mv(keys, seq(["none", up(1.6), "none"]), { ms: 190, times: 2 }),
    mv(box, seq(["none", up(.7), "none"]), { ms: 190, times: 2 }),
  ],
  "open-settings": ([hub, gear]) => [
    mv(gear, seq(["rotate(0)", "rotate(1turn)"]), { ms: 720, origin: "12px 12px" }),
    mv(hub, seq(["none", "scale(.6)", "none"]), { ms: 460 }),
  ],
  "open-qc": ([band, l, r]) => [
    mv(band, seq(["none", up(-1.2), "none"]), { ms: 360 }),
    mv(l, seq(["none", "scale(1.3)", "none"]), { ms: 260, times: 2 }),
    mv(r, seq(["none", "scale(1.3)", "none"]), { ms: 260, times: 2 }),
  ],
  "open-media-tools": ([box, play]) => [
    mv(play, seq(["none", by(2.6, 0), "none"]), { ms: 380 }),
    mv(box, seq(["none", "scale(.95)", "none"]), { ms: 380 }),
  ],
  "me-profile": ([head, body]) => NAV.profile([head, body]),
  "me-news": ([star, spark]) => [
    mv(star, seq(["none", "scale(.7) rotate(40deg)", "scale(1.1) rotate(90deg)", "rotate(90deg)"]), { ms: 520 }),
    mv(spark, seq(["scale(0)", "scale(1.5)", "none"]), { ms: 360, at: 160 }),
  ],
  "me-version": ([front, back]) => [
    mv(front, seq(["none", by(1.8, 1.8), "none"]), { ms: 420 }),
    mv(back, seq(["none", by(-1.8, -1.8), "none"]), { ms: 420 }),
  ],
  "logout-btn": ([, arrow]) => [mv(arrow, seq(["none", by(-4, 0), by(.8, 0), "none"]), { ms: 480 })],
};

const ROW = {
  trash: "shake", bell: "ring", bellOff: "ring", refresh: "spin", settings: "spin", clock: "tick", send: "dart", link: "dart",
};
const WAYS = {
  shake: seq(["none", "rotate(-13deg)", "rotate(10deg)", "none"]),
  ring: seq(["none", "rotate(16deg)", "rotate(-13deg)", "rotate(7deg)", "none"]),
  spin: seq(["rotate(0)", "rotate(1turn)"]),
  tick: seq(["none", "rotate(24deg)", "rotate(-6deg)", "none"]),
  dart: seq(["none", by(2.5, -2.5), "none"]),
  pop: seq(["none", "scale(1.24)", "none"]),
};

const busy = new WeakSet();

export function moveIcon(host, key, kind = "nav") {
  const svg = host?.querySelector("svg");
  const play = (kind === "nav" ? NAV : MENU)[key];
  if (!svg || !play || busy.has(host) || still()) return;
  busy.add(host);
  const all = play([...svg.children]).filter(Boolean);
  Promise.allSettled(all.map(a => a.finished)).then(() => busy.delete(host));
}

export function moveRowIcon(host, name) {
  const svg = host?.querySelector("svg");
  if (!svg || busy.has(host) || still()) return;
  busy.add(host);
  const way = ROW[name] || "pop";
  svg.animate(WAYS[way], { duration: way === "spin" ? 560 : 400, easing: way === "pop" ? SPRING : OUT }).finished
    .catch(() => { }).then(() => busy.delete(host));
}

export function glide(menu, sel) {
  let mark = null;
  let last = null;
  const go = item => {
    if (!item || item === last || item.disabled) return;
    if (!mark) {
      mark = document.createElement("i");
      mark.className = "mi-glide";
      mark.setAttribute("aria-hidden", "true");
      menu.prepend(mark);
      menu.classList.add("gliding");
    }
    const to = { y: item.offsetTop, h: item.offsetHeight };
    mark.style.left = `${item.offsetLeft}px`;
    mark.style.width = `${item.offsetWidth}px`;
    mark.classList.toggle("danger", item.classList.contains("danger"));
    const from = last && menu.contains(last) && last.offsetHeight ? { y: last.offsetTop, h: last.offsetHeight } : null;
    mark.style.top = `${to.y}px`;
    mark.style.height = `${to.h}px`;
    mark.style.opacity = "1";
    if (from && !still()) {
      const top = Math.min(from.y, to.y);
      const all = Math.max(from.y + from.h, to.y + to.h) - top;
      const far = Math.abs(to.y - from.y) > 90;
      mark.animate([
        { top: `${from.y}px`, height: `${from.h}px` },
        ...(far ? [] : [{ top: `${top}px`, height: `${all}px`, offset: .36 }]),
        { top: `${to.y}px`, height: `${to.h}px` },
      ], { duration: 240, easing: OUT });
    }
    last = item;
  };
  const off = () => { last = null; if (mark) mark.style.opacity = "0"; };
  menu.addEventListener("pointerover", e => go(e.target.closest(sel)));
  menu.addEventListener("focusin", e => go(e.target.closest(sel)));
  menu.addEventListener("pointerleave", () => { if (!menu.contains(document.activeElement)) off(); });
  return { go, off };
}
