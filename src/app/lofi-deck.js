import { still } from "./motion.js";

const SPEED = 112;
const root = document.documentElement;

export function createDeck(host, onHold) {
  const vinyl = host.querySelector(".lr-vinyl");
  const disc = host.querySelector(".lr-disc");
  const name = host.querySelector(".lr-now b");
  let shown = null;
  let angle = -24;
  let speed = 0;
  let playing = false;
  let hand = null;
  let raf = 0;
  let last = 0;
  let back = 0;

  const target = () => (playing && !still() ? SPEED : 0);
  const visible = () => host.isConnected && host.offsetParent && root.dataset.paused !== "1" && !document.hidden;
  const frame = now => {
    raf = 0;
    const dt = Math.min(50, now - last || 16) / 1000;
    last = now;
    if (!hand) {
      const goal = target();
      speed += (goal - speed) * Math.min(1, dt * (Math.abs(speed) > SPEED * 1.5 ? 1.6 : 3.2));
      angle += speed * dt;
      if (!goal && Math.abs(speed) < 2) speed = 0;
    } else if (now - hand.at > 60) speed = 0;
    disc.style.transform = `rotate(${angle.toFixed(2)}deg)`;
    if (visible() && (hand || speed || target())) raf = requestAnimationFrame(frame);
  };
  const wake = () => {
    if (raf) return;
    last = 0;
    raf = requestAnimationFrame(frame);
  };

  const dress = st => {
    const [a, b, c] = st.art;
    disc.style.setProperty("--a1", a);
    disc.style.setProperty("--a2", b);
    disc.style.setProperty("--a3", c);
    disc.querySelector(".t1").textContent = st.name;
    name.textContent = st.name;
  };
  const show = st => {
    if (shown === st.id) return;
    const first = !shown;
    shown = st.id;
    vinyl.getAnimations().forEach(x => x.cancel());
    if (first || still()) { dress(st); return; }
    const away = { transform: "translate(-50%, -62%)" };
    const ghost = name.cloneNode(true);
    ghost.className = "lr-ghost";
    name.after(ghost);
    ghost.animate([{ opacity: 1, filter: "blur(0)" }, { opacity: 0, filter: "blur(6px)" }], { duration: 160, easing: "ease-in", fill: "forwards" }).finished.finally(() => ghost.remove());
    name.textContent = st.name;
    name.animate([{ opacity: 0, filter: "blur(6px)" }, { opacity: 1, filter: "blur(0)" }], { duration: 280, delay: 120, easing: "ease-out", fill: "backwards" });
    vinyl.animate([{ transform: "translate(-50%, 0)" }, away], { duration: 230, easing: "cubic-bezier(.6,0,.9,.4)", fill: "forwards" }).finished.then(() => {
      if (shown !== st.id) return;
      dress(st);
      speed = 520;
      wake();
      vinyl.getAnimations().forEach(x => x.cancel());
      vinyl.animate([away, { transform: "translate(-50%, 3%)", offset: .62 }, { transform: "translate(-50%, 0)" }], { duration: 560, easing: "cubic-bezier(.2,.8,.3,1)" });
    }, () => { });
  };

  const at = e => {
    const r = vinyl.getBoundingClientRect();
    return Math.atan2(e.clientY - r.top - r.height / 2, e.clientX - r.left - r.width / 2) * 180 / Math.PI;
  };
  vinyl.addEventListener("pointerdown", e => {
    if (e.button) return;
    e.preventDefault();
    vinyl.setPointerCapture(e.pointerId);
    clearTimeout(back);
    hand = { id: e.pointerId, deg: at(e), at: e.timeStamp };
    host.classList.add("held");
    onHold(true);
    wake();
  });
  vinyl.addEventListener("pointermove", e => {
    if (!hand || hand.id !== e.pointerId) return;
    const deg = at(e);
    const d = ((deg - hand.deg + 540) % 360) - 180;
    const dt = Math.max(4, e.timeStamp - hand.at) / 1000;
    hand.deg = deg;
    hand.at = e.timeStamp;
    angle += d;
    speed = speed * .6 + Math.max(-1400, Math.min(1400, d / dt)) * .4;
  });
  const drop = e => {
    if (!hand || hand.id !== e.pointerId) return;
    hand = null;
    onHold(false);
    wake();
    back = setTimeout(() => host.classList.remove("held"), 650);
  };
  vinyl.addEventListener("pointerup", drop);
  vinyl.addEventListener("pointercancel", drop);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) wake(); });
  new MutationObserver(wake).observe(root, { attributes: true, attributeFilter: ["data-paused", "data-motion"] });

  return { show, wake, spin: on => { playing = on; wake(); } };
}
