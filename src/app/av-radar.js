import { esc } from "./utils.js";
import { rollText } from "./roll-digits.js";
import { still } from "./motion.js";

const STEPS = [["Процессы", "Программы"], ["Сеть", "Соединения"], ["Автозапуск", "Автозапуск"], ["Защитник", "Защитник"], ["Файлы", "Файлы"]];
const SHIELD = "M12 3 4.5 6v5.5c0 4.5 3.2 8 7.5 9.5 4.3-1.5 7.5-5 7.5-9.5V6z";
const MARK = { ok: "m8.5 12 2.5 2.5 4.5-5", warn: "M12 8v5M12 16.5h.01", bad: "m9.2 9.2 5.6 5.6M14.8 9.2l-5.6 5.6" };
const fmt = n => Number(n || 0).toLocaleString("ru-RU");

function arc(i, n) {
  const gap = 5;
  const [a, b] = [i * 360 / n + gap / 2 - 90, (i + 1) * 360 / n - gap / 2 - 90].map(d => d * Math.PI / 180);
  const at = t => `${(100 + 91 * Math.cos(t)).toFixed(2)} ${(100 + 91 * Math.sin(t)).toFixed(2)}`;
  return `M${at(a)}A91 91 0 0 1 ${at(b)}`;
}

const seed = s => { let h = 7; for (const c of s) h = (h * 31 + c.charCodeAt(0)) >>> 0; return h; };

export const heroHtml = () => `
  <section id="av-hero" class="av-hero" data-s="wait">
    <div class="av-rad" aria-hidden="true"><i class="av-sweep"></i><svg viewBox="0 0 200 200"><g class="av-grid"><circle cx="100" cy="100" r="72"/><circle cx="100" cy="100" r="50"/></g><g class="av-segs"></g></svg><div class="av-blips"></div>
      <div class="av-core"><svg viewBox="0 0 24 24"><path d="${SHIELD}"/><path class="av-mark"/></svg></div></div>
    <div class="av-side">
      <div class="av-calm"><h3>Смотрю, что с защитой</h3><p></p><div class="av-actions"></div></div>
      <div class="av-scan" hidden><h3><b class="av-n">0</b> <span>проверено</span></h3><p class="av-where"></p><ol class="av-steps">${STEPS.map(([k, t]) => `<li data-step="${k}">${t}</li>`).join("")}</ol><ul class="av-feed" aria-hidden="true"></ul><button type="button" class="btn danger" id="av-stop">Остановить</button></div>
    </div>
  </section>`;

export function makeRadar(root) {
  const hero = root.querySelector("#av-hero");
  const segs = hero.querySelector(".av-segs");
  const blips = hero.querySelector(".av-blips");
  const feed = hero.querySelector(".av-feed");
  const [calm, live] = [hero.querySelector(".av-calm"), hero.querySelector(".av-scan")];
  let level = "wait";
  let names = "";
  let found = 0;
  let t0 = 0;

  const blip = (key, bad) => {
    const h = seed(key);
    const a = (h % 360) * Math.PI / 180;
    const r = 20 + (h >>> 9) % 17;
    const i = document.createElement("i");
    if (bad) i.className = "bad";
    i.style.left = `${50 + r * Math.cos(a)}%`;
    i.style.top = `${50 + r * Math.sin(a)}%`;
    blips.append(i);
    if (!bad) { setTimeout(() => i.remove(), 1500); if (blips.childElementCount > 24) blips.querySelector("i:not(.bad)")?.remove(); }
  };

  return {
    parts(list) {
      const key = list.map(p => p.name).join();
      if (names !== key) {
        names = key;
        segs.innerHTML = list.map((_, i) => `<path class="av-off" d="${arc(i, list.length)}"/><path class="av-on" pathLength="1" d="${arc(i, list.length)}"/>`).join("");
      }
      segs.querySelectorAll(".av-on").forEach((p, i) => { p.classList.toggle("lit", list[i].on); });
    },
    hint(i) { segs.querySelectorAll(".av-on").forEach((p, n) => p.classList.toggle("hint", n === i)); },
    calm(next, title, lines) {
      level = next;
      if (live.hidden) hero.dataset.s = next;
      hero.querySelector(".av-mark").setAttribute("d", MARK[next] || "");
      calm.querySelector("h3").textContent = title;
      calm.querySelector("p").innerHTML = lines.map(esc).join("<br>");
    },
    start(when) {
      t0 = when;
      found = 0;
      blips.replaceChildren();
      feed.replaceChildren();
      rollText(live.querySelector(".av-n"), "0");
      live.querySelector(".av-where").textContent = "Собираю список программ";
      live.querySelectorAll("li[data-step]").forEach(li => li.removeAttribute("data-s"));
      calm.hidden = true;
      live.hidden = false;
      hero.dataset.s = "scan";
    },
    progress(p) {
      const stage = String(p.stage || "");
      const at = STEPS.findIndex(([k]) => stage.startsWith(k));
      if (at >= 0) live.querySelectorAll("li[data-step]").forEach((li, i) => { li.dataset.s = i < at ? "done" : i === at ? "now" : ""; });
      rollText(live.querySelector(".av-n"), fmt(p.scanned));
      const secs = Math.max(1, (Date.now() - t0) / 1000);
      const bad = p.found || 0;
      live.querySelector(".av-where").textContent = `${stage.startsWith("Файлы") ? `${fmt(Math.round(p.scanned / secs))} в секунду` : "Проверяю то, что запущено"}, ${bad ? `найдено угроз: ${bad}` : "угроз нет"}`;
      if (bad > found) { for (let n = found; n < Math.min(bad, 30); n++) blip(`${p.current}${n}`, true); found = bad; hero.dataset.s = "scan-bad"; }
      if (!p.current) return;
      if (!still()) blip(p.current, false);
      const cut = Math.max(p.current.lastIndexOf("\\"), p.current.lastIndexOf("/"));
      const li = document.createElement("li");
      li.innerHTML = `<b>${esc(p.current.slice(cut + 1))}</b><span>${esc(p.current.slice(0, Math.max(0, cut)))}</span>`;
      feed.prepend(li);
      while (feed.childElementCount > 4) feed.lastElementChild.remove();
    },
    stop() {
      calm.hidden = false;
      live.hidden = true;
      hero.dataset.s = level;
      blips.replaceChildren();
    },
  };
}
