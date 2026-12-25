import { esc } from "./utils.js";
import { still } from "./motion.js";

const I = {
  me: `<rect x="3" y="4.5" width="18" height="12" rx="2"/><path d="M9 20h6M12 16.5V20"/>`,
  edge: `<path d="M12 3 4.5 6v5.5c0 4.5 3.2 8 7.5 9.5 4.3-1.5 7.5-5 7.5-9.5V6z"/>`,
  api_rs: `<path d="M13 3 5 13.5h6L10 21l8-10.5h-6z"/>`,
  dashboard_api: `<path d="m8 7-5 5 5 5M16 7l5 5-5 5"/>`,
  telegram_bot: `<rect x="4" y="8" width="16" height="11" rx="3"/><path d="M12 8V4M9 13v1.5M15 13v1.5"/>`,
  bot_api: `<path d="M4 9h13l-3.5-3.5M20 15H7l3.5 3.5"/>`,
  database: `<ellipse cx="12" cy="6" rx="7.5" ry="3"/><path d="M4.5 6v12c0 1.7 3.4 3 7.5 3s7.5-1.3 7.5-3V6M4.5 12c0 1.7 3.4 3 7.5 3s7.5-1.3 7.5-3"/>`,
  disk: `<rect x="3" y="6" width="18" height="12" rx="2.5"/><path d="M7 14h6M17 14h.01"/>`,
  watcher: `<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="2.8"/>`,
  telegram: `<path d="m21 4-3 16-6-4.5L9 19v-5l9-8-11 7-4-1.5z"/>`,
};

export const NODES = {
  me: { name: "Клиенты", what: "Приложение и мини-апп у всей команды. Задержка измерена от вашего компьютера до сервера и обратно." },
  edge: { name: "Nginx", what: "Принимает все запросы снаружи, шифрует их и раздаёт сервисам.", hit: ["me"], fail: "Приложение и мини-апп не откроются ни у кого. Бот в Telegram продолжит отвечать." },
  api_rs: { name: "Основной API", what: "Отвечает почти на все запросы приложения. Написан на Rust.", hit: ["me"], fail: "Приложение покажет ошибку почти в каждом разделе. Бот продолжит отвечать." },
  dashboard_api: { name: "Старый API", what: "Отдаёт то, что ещё не переехало на основной API. Написан на Python.", hit: ["me"], fail: "Не откроется часть разделов, которая ещё живёт на старом API. Остальное продолжит работать." },
  telegram_bot: { name: "Бот", what: "Отвечает в Telegram, напоминает о сроках, собирает серии и ведёт архив.", hit: ["watcher"], fail: "Бот замолчит, встанут напоминания, сборка серий и архив. Приложение продолжит открываться." },
  watcher: { name: "Наблюдатель", what: "Алгоритмы, которые сами следят за делами команды. Нажимать ничего не нужно." },
  bot_api: { name: "Bot API", what: "Свой сервер Telegram: через него проходят большие файлы.", hit: ["telegram_bot"], fail: "Ни бот, ни приложение не смогут передать файл или сообщение через Telegram." },
  database: { name: "База", what: "Отчёты, сообщения, тайтлы и настройки команды.", hit: ["api_rs", "dashboard_api", "telegram_bot", "me"], fail: "Остановится всё: отчёты, сообщения и тайтлы хранятся здесь." },
  disk: { name: "Диск", what: "Файлы команды, база и временные видео для сборки.", hit: ["database", "bot_api"], fail: "Когда место кончится, перестанут сохраняться файлы и записи в базе." },
  telegram: { name: "Telegram", what: "Серверы самого Telegram. Задержка измерена от нашего сервера.", hit: ["bot_api", "telegram_bot"], fail: "Сообщения и файлы из Telegram не придут. Приложение продолжит работать с тем, что уже на сервере." },
};

const EDGES = [["me", "edge"], ["edge", "api_rs"], ["edge", "dashboard_api"], ["api_rs", "database"], ["dashboard_api", "database"], ["telegram_bot", "database"], ["watcher", "telegram_bot"], ["telegram_bot", "bot_api"], ["bot_api", "telegram"], ["bot_api", "disk"], ["database", "disk"]];
const DEAD = new Set(["down", "gone"]);

function routeOf(key) {
  const nodes = new Set([key]), wires = new Set();
  const walk = (at, from, to) => {
    for (const e of EDGES) {
      if (e[from] !== at || wires.has(e.join("-"))) continue;
      wires.add(e.join("-"));
      nodes.add(e[to]);
      walk(e[to], from, to);
    }
  };
  walk(key, 0, 1);
  walk(key, 1, 0);
  return { nodes, wires };
}

export function mountMap(host, onPick) {
  host.innerHTML = `<svg class="sv-wires" aria-hidden="true"><marker id="sv-tip" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto"><path class="sv-tip" d="M2 1.2 8.5 5 2 8.8"/></marker>${EDGES.map(([a, b]) => `<path data-e="${a}-${b}"/>`).join("")}</svg><div class="sv-dots" aria-hidden="true"></div>${Object.entries(NODES).map(([k, n]) => `
    <button type="button" class="sv-n" data-node="${k}" data-s="wait" aria-pressed="false"><span class="sv-ic"><svg viewBox="0 0 24 24" aria-hidden="true">${I[k]}</svg></span><span class="sv-nt"><b>${esc(n.name)}</b><small>…</small></span><i class="sv-load"></i></button>`).join("")}`;
  const nodes = Object.fromEntries([...host.querySelectorAll("[data-node]")].map(b => [b.dataset.node, b]));
  const wires = Object.fromEntries([...host.querySelectorAll("[data-e]")].map(p => [p.dataset.e, p]));
  const dots = host.querySelector(".sv-dots");
  const state = {};
  let sim = "";

  const draw = () => {
    const box = host.getBoundingClientRect();
    if (!box.width) return;
    const k = host.offsetWidth / box.width;
    const at = Object.fromEntries(Object.entries(nodes).map(([key, el]) => {
      const r = el.getBoundingClientRect();
      return [key, { l: (r.left - box.left) * k, t: (r.top - box.top) * k, w: r.width * k, h: r.height * k }];
    }));
    for (const [a, b] of EDGES) {
      const [p, q] = [at[a], at[b]];
      const side = q.l > p.l + p.w || q.l + q.w < p.l;
      let d;
      if (side) {
        const right = q.l > p.l;
        const [x1, x2] = [right ? p.l + p.w : p.l, right ? q.l : q.l + q.w];
        const [y1, y2] = [p.t + p.h / 2, q.t + q.h / 2];
        const m = (x2 - x1) / 2;
        d = `M${x1.toFixed(1)} ${y1.toFixed(1)}C${(x1 + m).toFixed(1)} ${y1.toFixed(1)} ${(x2 - m).toFixed(1)} ${y2.toFixed(1)} ${x2.toFixed(1)} ${y2.toFixed(1)}`;
      } else {
        const down = q.t > p.t;
        const [y1, y2] = [down ? p.t + p.h : p.t, down ? q.t : q.t + q.h];
        const [x1, x2] = [p.l + p.w / 2, q.l + q.w / 2];
        const m = (y2 - y1) / 2;
        d = `M${x1.toFixed(1)} ${y1.toFixed(1)}C${x1.toFixed(1)} ${(y1 + m).toFixed(1)} ${x2.toFixed(1)} ${(y2 - m).toFixed(1)} ${x2.toFixed(1)} ${y2.toFixed(1)}`;
      }
      wires[`${a}-${b}`].setAttribute("d", d);
    }
  };
  new ResizeObserver(draw).observe(host);
  draw();

  const shown = k => (sim ? (k === sim ? "gone" : NODES[sim].hit.includes(k) ? "hit" : state[k]) : state[k]) || "wait";
  const paint = () => {
    host.classList.toggle("sim", !!sim);
    for (const [k, el] of Object.entries(nodes)) el.dataset.s = shown(k);
    for (const [a, b] of EDGES) wires[`${a}-${b}`].classList.toggle("cut", DEAD.has(shown(a)) || DEAD.has(shown(b)));
  };

  const hop = (a, b, delay, cls) => {
    const straight = wires[`${a}-${b}`];
    const wire = straight || wires[`${b}-${a}`];
    const d = wire?.getAttribute("d");
    if (!d || wire.classList.contains("cut")) return 0;
    const i = document.createElement("i");
    i.className = cls || "";
    i.style.offsetPath = `path("${d}")`;
    dots.append(i);
    const run = [{ offsetDistance: "0%", opacity: 0 }, { opacity: 1, offset: .12 }, { opacity: 1, offset: .86 }, { offsetDistance: "100%", opacity: 0 }];
    const ms = 520;
    i.animate(straight ? run : run.map(f => ({ ...f, ...(f.offsetDistance ? { offsetDistance: f.offsetDistance === "0%" ? "100%" : "0%" } : {}) })), { duration: ms, delay, easing: "cubic-bezier(.4,.1,.5,.95)", fill: "both" })
      .finished.then(() => i.remove(), () => i.remove());
    return ms;
  };
  const travel = (path, delay = 0, cls = "") => {
    if (still() || document.hidden || dots.childElementCount > 40) return;
    let t = delay;
    for (let n = 1; n < path.length; n++) {
      const ms = hop(path[n - 1], path[n], t, cls);
      if (!ms) return;
      t += ms - 60;
    }
  };

  const trace = key => {
    const way = key && !sim ? routeOf(key) : null;
    host.classList.toggle("trace", !!way);
    for (const [k, el] of Object.entries(nodes)) el.classList.toggle("off", !!way && !way.nodes.has(k));
    for (const [k, p] of Object.entries(wires)) p.classList.toggle("lit", !!way?.wires.has(k));
  };
  host.addEventListener("pointerover", e => trace(e.target.closest("[data-node]")?.dataset.node));
  host.addEventListener("pointerleave", () => trace(null));
  host.addEventListener("focusin", e => { if (e.target.matches(":focus-visible")) trace(e.target.closest("[data-node]")?.dataset.node); });
  host.addEventListener("focusout", () => trace(null));

  host.addEventListener("click", e => {
    const b = e.target.closest("[data-node]");
    if (b) onPick(b.dataset.node);
  });

  return {
    travel,
    pick(key) { for (const [k, el] of Object.entries(nodes)) el.setAttribute("aria-pressed", String(k === key)); },
    set(key, status, text, load) {
      state[key] = status;
      const small = nodes[key].querySelector("small");
      if (small.textContent !== text) small.textContent = text;
      nodes[key].style.setProperty("--load", Math.min(1, load || 0).toFixed(3));
    },
    paint,
    simulate(key) { sim = key; dots.replaceChildren(); trace(null); paint(); },
  };
}
