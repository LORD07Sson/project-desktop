import { can, state } from "./state.js";
import { esc } from "./utils.js";
import { getVersion } from "./tauri.js";
import { still } from "./motion.js";
import { switchTab, tabAllowed } from "./tabs.js";
import { isNewcomer } from "./tour.js";
import { SCENES } from "./news-scenes.js";
import { createLens } from "./news-lens.js";

const MAJOR = 7;
const SEEN_KEY = "project-news-seen";
const DONE = String(MAJOR);
const LATER = "later";
const BUSY = ".overlay, .tr-welcome, .tr-hint, .tr-pop, .film, .idle-scene, #app-splash";
const root = document.documentElement;
const bind = s => s.replace(/(^|[ (])([а-яё]{1,2}) /gi, "$1$2\u00a0").replace(/(^|[ \u00a0(])([а-яё]{1,2}) /gi, "$1$2\u00a0");
const wait = ms => new Promise(r => setTimeout(r, ms));
let live = null;

const settings = async id => {
  document.querySelector("#open-settings")?.click();
  for (let i = 0; i < 30 && !document.querySelector(`[data-st-go="${id}"]`); i++) await wait(100);
  document.querySelector(`[data-st-go="${id}"]`)?.click();
};

const CHAPTERS = [
  { scene: "seven", name: "Начало", c: "", mid: true, kicker: "Большое обновление", title: "Project 7.0.0", text: () => "Обновились все разделы. Покажу главное за минуту.", go: "Смотреть" },
  { scene: "island", name: "Остров", c: "#ffd23f", title: "Остров в шапке", text: () => "Загрузки, переводы, проверки и ближайший срок собраны наверху, в одном месте. Нажмите на остров, чтобы поставить загрузку на паузу или открыть папку." },
  { scene: "queue", name: "Очередь", c: "#ff9142", tab: "queue", title: "Очередь подскажет, с чего начать", text: () => "Статус отмечается одной кнопкой, и его можно сразу вернуть. В чек-лист серии вставляйте список целиком: каждая строка станет пунктом." },
  { scene: "calendar", name: "Календарь", c: "#ff5c8a", tab: "calendar", title: () => (can("reports.manage") ? "Срок переносится мышью" : "Серии связаны нитями"), text: () => (can("reports.manage")
    ? "Потяните конец полосы. Календарь сразу скажет, у кого в этот день уже есть сдача. Наведите на серию, и нить соединит её с остальными."
    : "Наведите на серию, и нить соединит её с остальными. Штриховкой отмечены дни, когда у кого-то сразу две сдачи.") },
  { scene: "messages", name: "Чат", c: "#b98bff", tab: "messages", title: "Сообщения не теряются", text: () => "Черновик ждёт вас в каждом чате, неотправленное повторяется одной кнопкой, а поиск находит нужное прямо в переписке." },
  { scene: "nyaa", name: "Релизы", c: "#3fd0ff", tab: "nyaa", title: "Один поиск по пяти сайтам", text: () => "Релизы ищутся сразу везде. Искать можно на русском: подсказки знают тайтлы команды." },
  { scene: "games", name: "Перевод игр", c: "#6dd5fa", tab: "luatools", title: "Герои заговорили по-своему", text: () => "Перевод учитывает характер и ситуацию: тихоня, грубиян и кошкодевушка звучат по-разному. Слова стоят в нужной форме." },
  { scene: "profile", name: "Профиль", c: "#ff7ad9", tab: "profile", title: "Портфолио и пластинка", text: () => "Ваши работы сами собираются в профиле, награды можно крутить рукой, а лофи играет на виниле." },
  { scene: "factory", name: "Автоматизации", c: "#ffb23e", admin: true, open: () => settings("st-auto"), title: "Автоматизации стали фабрикой", text: () => "На ленте видно, какая серия сейчас в работе, где остановка и что ждёт вашего решения." },
  { scene: "services", name: "Сервисы", c: "#f3e24a", tab: "services", title: "Карта серверов", text: () => "Точки на линиях показывают живые запросы. Нажмите на узел, чтобы узнать, что перестанет работать без него." },
  { scene: "guard", name: "Антивирус", c: "#4ef08f", open: () => settings("st-av"), title: "Антивирус показывает, что делает", text: () => "Радар, шаги проверки и понятный итог. Проверка идёт, даже если закрыть настройки." },
  { scene: "finale", name: "Финал", c: "", mid: true, kicker: "И ещё много мелочей", title: "Готово, можно работать", text: () => "Эту сцену всегда можно открыть снова: меню профиля, «Что нового».", go: "Начать", list: ["Уведомления складываются стопкой", "Подтверждение появляется прямо на кнопке", "Панель над выделенным текстом", "Стрелки в меню и по правому клику", "Полка сезонов в архиве", "Значки разделов ожили"] },
];
const allowed = ch => (!ch.tab || tabAllowed(ch.tab)) && (!ch.admin || state.isAdmin);

const read = () => { try { return localStorage.getItem(SEEN_KEY); } catch (_) { return DONE; } };
const mark = (value = DONE) => { try { localStorage.setItem(SEEN_KEY, value); } catch (_) { } };

export async function maybeNews() {
  if (read() === DONE) return;
  if (isNewcomer()) { mark(); return; }
  const major = Number.parseInt(String(await getVersion().catch(() => "")), 10);
  if (!(major >= MAJOR)) return;
  await wait(1800);
  while (document.hidden || !document.hasFocus() || document.querySelector(BUSY)) await wait(1500);
  if (!live && read() !== DONE && state.telegramId) openNews();
}

function tints() {
  const ink = document.createElement("canvas").getContext("2d");
  const css = getComputedStyle(root);
  const hex = (value, spare) => { ink.fillStyle = spare; ink.fillStyle = value; return /^#[0-9a-f]{6}$/i.test(ink.fillStyle) ? ink.fillStyle : spare; };
  const blend = (a, b, k) => `#${[1, 3, 5].map(i => Math.round(Number.parseInt(a.slice(i, i + 2), 16) * (1 - k) + Number.parseInt(b.slice(i, i + 2), 16) * k).toString(16).padStart(2, "0")).join("")}`;
  const fire = hex(css.getPropertyValue("--fire").trim(), "#a06bff");
  const [good, warn] = [hex(css.getPropertyValue("--s-done").trim(), "#4fd18b"), hex(css.getPropertyValue("--amber").trim(), "#ffb23e")];
  return color => { const main = color || fire; return { main, light: blend(main, "#ffffff", .5), deep: blend(main, "#1b0b4a", .72), good, warn }; };
}

export function openNews() {
  if (live) return;
  const again = read() === LATER || read() === DONE;
  mark();
  const list = CHAPTERS.filter(allowed);
  const back = document.activeElement;
  const calm = still();
  const look = tints();
  const el = document.createElement("div");
  el.className = "nw";
  el.setAttribute("role", "dialog");
  el.setAttribute("aria-modal", "true");
  el.setAttribute("aria-label", "Что нового в версии 7.0.0");
  el.innerHTML = `<canvas aria-hidden="true"></canvas>
    <div class="nw-text" aria-live="polite"></div>
    <button type="button" class="nw-x" aria-label="Закрыть"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18"/></svg></button>
    <div class="nw-nav"><button type="button" class="nw-ar" data-by="-1" aria-label="Назад"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m14 6-6 6 6 6"/></svg></button>
      <div class="nw-dots">${list.map((ch, i) => `<button type="button" data-to="${i}" aria-label="${esc(ch.name)}"><i></i><span>${esc(ch.name)}</span></button>`).join("")}</div>
      <button type="button" class="nw-ar" data-by="1" aria-label="Дальше"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m10 6 6 6-6 6"/></svg></button></div>`;
  document.body.append(el);

  const canvas = el.firstElementChild;
  const lens = createLens(canvas);
  const text = el.querySelector(".nw-text");
  const dots = [...el.querySelectorAll("[data-to]")];
  const mouse = [-999, -999];
  const roofs = [];
  const measure = () => { if (lens) roofs[now] = text.firstElementChild.getBoundingClientRect().top / lens.view.cell; };
  let now = 0, prev = -1, since = 0, gone = 0, last = 0, raf = 0, hot = 0, shut = false, wheelAt = 0;
  let tone = look(list[0].c);
  const colour = { tint: lens?.rgb(tone.main), deep: lens?.rgb(tone.deep) };

  const place = i => {
    const { cols, rows, cell } = lens.view;
    if (!list[i].mid && cols * cell > 900) return { x: cols * .69, y: rows * .45, s: Math.min(rows * .74 / 72, cols * .47 / 108) };
    const room = roofs[i] || rows * .55;
    return { x: cols / 2, y: room / 2 + 1, s: Math.min(room / (list[i].mid ? 78 : 82), cols * .86 / 108, rows * .5 / 72) };
  };
  const scene = (i, t) => {
    const c = lens.ink;
    const p = place(i);
    c.save();
    c.setTransform(p.s, 0, 0, p.s, p.x, p.y);
    SCENES[list[i].scene](c, t, { ...look(list[i].c), tilt: mouse[0] > 0 ? (mouse[0] / canvas.clientWidth - .5) * .5 : 0 });
    c.restore();
  };
  const paint = dt => {
    const c = lens.ink;
    const { rows } = lens.view;
    const p = place(now);
    const wave = calm || prev < 0 ? 1 : Math.min(1, since / .9);
    lens.wipe();
    if (wave < 1) {
      scene(prev, gone + since);
      c.globalCompositeOperation = "destination-out";
      c.beginPath();
      c.arc(p.x, p.y, wave * rows * 1.5, 0, Math.PI * 2);
      c.fill();
      c.globalCompositeOperation = "destination-over";
    }
    scene(now, calm ? list[now].still || 3.1 : since);
    c.globalCompositeOperation = "source-over";
    lens.keep(calm ? 1 : 1 - Math.exp(-dt * 26));
    const k = calm ? 1 : 1 - Math.exp(-dt * 5);
    for (const key of ["tint", "deep"]) { const to = lens.rgb(tone[key === "tint" ? "main" : "deep"]); colour[key] = colour[key].map((v, i) => v + (to[i] - v) * k); }
    lens.draw({ mouse, core: [p.x, p.y], wave: wave < 1 ? wave : 0, glow: list[now].mid ? 1 : .62, hot, ...colour });
  };
  const loop = at => {
    raf = requestAnimationFrame(loop);
    const dt = Math.min(.05, (at - last) / 1000 || 0);
    last = at;
    since += dt;
    hot += ((mouse[0] >= 0 ? 1 : 0) - hot) * Math.min(1, dt * 8);
    paint(dt);
  };

  const close = then => {
    if (shut) return;
    shut = true;
    window.removeEventListener("keydown", key, true);
    window.removeEventListener("resize", size);
    el.classList.add("off");
    live = null;
    setTimeout(() => { cancelAnimationFrame(raf); el.remove(); lens?.free(); }, calm ? 0 : 320);
    if (back?.isConnected) back.focus?.({ preventScroll: true });
    then?.();
  };
  const openChapter = ch => close(() => (ch.open ? ch.open() : switchTab(ch.tab)));

  const write = by => {
    const ch = list[now];
    const title = typeof ch.title === "function" ? ch.title() : ch.title;
    const words = bind(title).split(" ").map((w, i) => `<span class="nw-w"><span style="--i:${i}">${esc(w)}</span></span>`).join(" ");
    text.className = `nw-text${ch.mid ? " mid" : ""}${by < 0 ? " back" : ""}`;
    text.style.setProperty("--c", tone.main);
    text.innerHTML = `<div class="nw-in"><p class="nw-kick">${esc(ch.kicker || ch.name)}</p><h2 aria-label="${esc(title)}">${words}</h2><p class="nw-lead">${esc(bind(ch.text()))}</p>
      ${ch.list ? `<ul>${ch.list.map((s, i) => `<li style="--i:${i}">${esc(s)}</li>`).join("")}</ul>` : ""}
      <div class="nw-act">${ch.mid ? `<button type="button" class="btn primary" data-next>${esc(ch.go)}</button>${now ? "" : `<button type="button" class="btn" data-shut>${again ? "Закрыть" : "Потом"}</button>`}`
        : `<button type="button" class="btn primary" data-next>Дальше</button>${ch.tab || ch.open ? `<button type="button" class="btn" data-open>Открыть раздел</button>` : ""}`}</div></div>`;
    text.querySelector("[data-next]").addEventListener("click", () => (now === list.length - 1 ? close() : go(now + 1)));
    text.querySelector("[data-shut]")?.addEventListener("click", () => { if (!again) mark(LATER); close(); });
    text.querySelector("[data-open]")?.addEventListener("click", () => openChapter(ch));
    text.querySelector("[data-next]").focus({ preventScroll: true });
    measure();
    dots.forEach((d, i) => { d.classList.toggle("on", i === now); d.classList.toggle("was", i < now); if (i === now) d.setAttribute("aria-current", "step"); else d.removeAttribute("aria-current"); });
    dots[now].scrollIntoView({ inline: "center", block: "nearest", behavior: calm ? "auto" : "smooth" });
    el.style.setProperty("--c", tone.main);
    el.querySelector('[data-by="-1"]').disabled = now === 0;
    el.querySelector('[data-by="1"]').disabled = now === list.length - 1;
  };
  function go(to) {
    if (to < 0 || to >= list.length || to === now || shut) return;
    prev = now;
    now = to;
    gone = since;
    since = 0;
    tone = look(list[now].c);
    write(now - prev);
    if (calm && lens) paint(1);
  }
  const size = () => { if (lens) { lens.size(); roofs.length = 0; measure(); paint(1); } };
  const key = e => {
    if (e.ctrlKey || e.altKey || e.metaKey) return;
    const by = { ArrowRight: 1, ArrowDown: 1, PageDown: 1, ArrowLeft: -1, ArrowUp: -1, PageUp: -1 }[e.key];
    if (e.key === "Escape") close();
    else if (by) go(now + by);
    else if (e.key === "Home") go(0);
    else if (e.key === "End") go(list.length - 1);
    else if (e.key === "Tab") {
      const stops = [...el.querySelectorAll("button:not(:disabled)")].filter(b => b.offsetParent);
      const i = stops.indexOf(document.activeElement);
      stops[(i + (e.shiftKey ? -1 : 1) + stops.length) % stops.length].focus();
    } else { if (!/^(Enter| )$/.test(e.key) || !el.contains(document.activeElement)) e.stopPropagation(); return; }
    e.preventDefault();
    e.stopPropagation();
  };

  live = { go, close };
  window.addEventListener("keydown", key, true);
  window.addEventListener("resize", size);
  el.querySelector(".nw-x").addEventListener("click", () => close());
  el.querySelectorAll("[data-by]").forEach(b => b.addEventListener("click", () => go(now + Number(b.dataset.by))));
  dots.forEach((d, i) => d.addEventListener("click", () => go(i)));
  el.addEventListener("pointermove", e => { mouse[0] = e.clientX; mouse[1] = e.clientY; if (calm && lens) { hot = 1; paint(1); } }, { passive: true });
  el.addEventListener("pointerleave", () => { mouse[0] = -999; });
  el.addEventListener("wheel", e => {
    if (e.ctrlKey || Math.abs(e.deltaY) < 8 || Date.now() - wheelAt < 650) return;
    wheelAt = Date.now();
    go(now + Math.sign(e.deltaY));
  }, { passive: true });
  write(1);
  size();
  requestAnimationFrame(() => el.classList.add("on"));
  if (lens && !calm) raf = requestAnimationFrame(at => { last = at; loop(at); });
  else if (lens) document.fonts?.load('800 20px "Manrope Variable"').then(() => { if (!shut) paint(1); });
}
