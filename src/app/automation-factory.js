import { apiGet, apiPost, toast } from "./api.js";
import { esc, plural } from "./utils.js";
import { rollText } from "./roll-digits.js";
import { pressDone, still } from "./motion.js";

const POLL_MS = 6000;
const STATE = { off: "Выключена", run: "Работает", idle: "Ждёт работу", pause: "На паузе", err: "Есть ошибки" };
const ENDPOINT = { archive: "/archive", reports: "/reports-archive", docs: "/docs-archive" };
const GEAR = `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/></svg>`;

const num = n => Number(n || 0).toLocaleString("ru-RU");
const named = x => [x.title || x.public_id || "Без названия", x.sub].filter(Boolean).join(", ").replace(/^./, c => c.toUpperCase());
const inTopics = n => (n ? `в ${num(n)} ${plural(n, "теме", "темах", "темах")} группы` : "тем пока нет");

function ledOf({ on, paused, failed, busy }) {
  if (!on) return "off";
  if (failed) return "err";
  if (paused) return "pause";
  return busy ? "run" : "idle";
}

export function linesOf(d) {
  const going = d.feed?.going || [];
  const now = kind => going.find(x => x.kind === kind && !x.wait);
  const topics = d.flow?.topics || {};
  const { archive: a, reports: r, docs: c } = d;
  const render = now("render");
  const torrents = d.flow?.torrents || 0;
  const onDisk = d.flow?.local_videos || 0;
  return [
    {
      key: "archive", title: "Серии", tab: "archive", toggle: true, on: a.enabled,
      led: ledOf({ on: a.enabled, paused: a.paused, busy: a.queue > 0 }), now: now("archive"), verb: "Заливается",
      wait: a.queue, waitText: "ждут заливки", done: a.done ?? 0, doneText: "в архиве", under: inTopics(topics.archive),
      calm: a.held ? `${num(a.held)} ${plural(a.held, "серия ждёт", "серии ждут", "серий ждут")} вашего решения` : "Новые серии из канала бот поймает сам",
    },
    {
      key: "reports", title: "Отчёты", tab: "reports", toggle: true, on: r.enabled,
      led: ledOf({ on: r.enabled, paused: r.paused, failed: r.failed, busy: r.queue > 0 }), verb: "Переносится",
      wait: r.queue, waitText: "ждут срока", done: r.done, doneText: "перенесено", under: inTopics(topics.reports),
      calm: r.failed ? `Не перенеслись: ${num(r.failed)}` : "Готовый отчёт уедет карточкой в тему своего тайтла",
    },
    {
      key: "docs", title: "Документы", tab: "docs", toggle: true, on: c.enabled,
      led: ledOf({ on: c.enabled, paused: c.paused, failed: c.failed, busy: c.queue > 0 }), verb: "Отправляется",
      wait: c.queue, waitText: "ждут отправки", done: c.done, doneText: "отправлено", under: inTopics(topics.docs),
      calm: c.failed ? `Не отправились: ${num(c.failed)}` : "Видео, звук и субтитры копируются пачками раз в минуту",
    },
    {
      key: "render", title: "Сборка финалов", tab: "speed", on: true,
      led: ledOf({ on: true, busy: !!render || torrents > 0 }), now: render, verb: "Собирается",
      wait: torrents + onDisk, waitText: torrents ? `${plural(torrents, "раздача качается", "раздачи качаются", "раздач качаются")}` : "видео на диске",
      done: d.feed?.finals ?? 0, doneText: "собрано", under: `свободно ${(d.disk_free / 1024 ** 3).toFixed(1)} ГБ`,
      calm: torrents ? "Сервер качает исходники с раздач" : "Финал собирается по кнопке в отчёте",
    },
  ];
}

const pile = n => (n > 0 ? Math.min(8, n) : 0);
const shelf = n => (n > 0 ? Math.min(9, 2 + Math.floor(Math.log2(n))) : 0);
const sheets = n => Array.from({ length: n }, (_, i) => `<i style="--n:${i}; --s:${(i * 37) % 7 - 3}px"></i>`).join("");

const frame = l => `
  <section class="fl" data-line="${l.key}">
    <header>
      <div class="fl-t"><h4>${esc(l.title)}</h4><p class="fl-now"></p></div>
      <span class="fl-led"><i></i><span></span></span>
      ${l.toggle ? `<button type="button" class="btn fl-toggle" data-fl-toggle="${l.key}"></button>` : ""}
      <button type="button" class="icon-btn" data-fl-go="${l.tab}" title="Настройки" aria-label="Настройки: ${esc(l.title)}">${GEAR}</button>
    </header>
    <div class="fl-scene">
      <div class="fl-pile in"><span class="fl-stack"></span><span class="fl-lab"><b></b><small></small></span></div>
      <div class="fl-belt"><span><i></i><i></i></span></div>
      <div class="fl-press"><span class="fl-bed"><i></i></span><span class="fl-post"></span><span class="fl-head"></span><span class="fl-beam"><em></em></span></div>
      <div class="fl-belt b"><span><i></i><i></i></span></div>
      <div class="fl-pile out"><span class="fl-stack"></span><span class="fl-lab"><b></b><small></small><small class="fl-under"></small></span></div>
    </div>
  </section>`;

function put(el, text) { if (el.textContent !== text) el.textContent = text; }

function stackTo(box, n, drop) {
  if (box.childElementCount !== n) box.innerHTML = sheets(n);
  const top = box.lastElementChild;
  if (drop && top && !still()) top.animate([{ transform: "translate(calc(var(--s) - 46px), -34px) skewX(-42deg)", opacity: 0 }, { transform: "translate(var(--s), 0) skewX(-42deg)", opacity: 1, offset: .7 }, { transform: "translate(var(--s), 0) skewX(-42deg)" }], { duration: 620, easing: "cubic-bezier(.3,.7,.3,1)" });
}

function paintLine(el, l, was) {
  el.dataset.led = l.led;
  put(el.querySelector(".fl-led span"), STATE[l.led]);
  const now = l.led === "run" && l.now;
  const line = el.querySelector(".fl-now");
  put(line, now ? `${l.verb}: ${named(l.now)}${Number.isFinite(l.now.pct) ? `, ${l.now.pct}%` : ""}` : l.on ? l.calm : "Линия выключена, новые файлы не забираются");
  line.classList.toggle("live", !!now);
  const btn = el.querySelector(".fl-toggle");
  if (btn && !btn.disabled) { put(btn, l.on ? "Остановить" : "Запустить"); btn.dataset.on = l.on ? "1" : ""; }
  const [input, out] = el.querySelectorAll(".fl-pile");
  rollText(input.querySelector("b"), num(l.wait));
  put(input.querySelector("small"), l.waitText);
  stackTo(input.querySelector(".fl-stack"), pile(l.wait));
  rollText(out.querySelector("b"), num(l.done));
  put(out.querySelector("small"), l.doneText);
  put(out.querySelector(".fl-under"), l.under);
  stackTo(out.querySelector(".fl-stack"), shelf(l.done), was && l.done > was.done);
}

export function mountFactory(root, go) {
  let timer = 0;
  let busy = false;
  let last = null;

  const draw = d => {
    const lines = linesOf(d);
    if (!root.querySelector(".fl")) {
      root.innerHTML = `<div class="fl-top"><button type="button" class="fl-alarm" data-fl-go="overview" hidden></button><p class="fl-line-info"></p><button type="button" class="btn" data-fl-go="speed">Настроить скорость</button></div>${lines.map(frame).join("")}`;
      root.querySelectorAll(".fl").forEach((el, i) => { if (!still()) el.animate([{ opacity: 0, transform: "translateY(16px)" }, { opacity: 1, transform: "none" }], { duration: 340, delay: i * 70, easing: "ease-out", fill: "backwards" }); });
    }
    lines.forEach((l, i) => paintLine(root.querySelector(`[data-line="${l.key}"]`), l, last?.[i]));
    last = lines;
    const s = d.speed;
    const lim = v => (v ? `${v} Мбит/с` : "без лимита");
    put(root.querySelector(".fl-line-info"), `${s.night_now ? "Ночной режим" : "Обычный режим"}: архив ${lim(s.archive)}, торренты ${lim(s.torrent)}${s.total ? `, общий потолок ${s.total} Мбит/с` : ""}`);
    const alarm = root.querySelector(".fl-alarm");
    alarm.hidden = !d.problems.length;
    put(alarm, `${num(d.problems.length)} ${plural(d.problems.length, "вопрос ждёт", "вопроса ждут", "вопросов ждут")} вас`);
  };

  const refresh = async () => {
    if (!root.isConnected) { clearInterval(timer); return; }
    if (busy || root.offsetParent === null || document.hidden) return;
    busy = true;
    try { draw(await apiGet("/automation/overview")); }
    catch (e) { if (!last) root.innerHTML = `<div class="bc-warn">Не удалось загрузить: ${esc(e.message)}</div>`; }
    finally { busy = false; }
  };

  root.addEventListener("click", async e => {
    const to = e.target.closest("[data-fl-go]");
    if (to) { go(to.dataset.flGo); return; }
    const btn = e.target.closest("[data-fl-toggle]");
    if (!btn) return;
    const on = btn.dataset.on !== "1";
    btn.disabled = true;
    try {
      await apiPost(ENDPOINT[btn.dataset.flToggle], { enabled: on });
      await pressDone(btn, on ? "Запущена" : "Остановлена", 900);
      btn.disabled = false;
      await refresh();
    } catch (err) {
      toast(`Не получилось: ${err.message}`, "error");
      btn.disabled = false;
    }
  });
  root.innerHTML = `<div class="no-assignee">Запускаю линии…</div>`;
  refresh();
  if (window.IntersectionObserver) {
    const seen = new window.IntersectionObserver(list => {
      if (!root.isConnected) { seen.disconnect(); return; }
      if (list.some(x => x.isIntersecting)) refresh();
    });
    seen.observe(root);
  }
  timer = setInterval(refresh, POLL_MS);
}
