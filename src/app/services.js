import { apiGet, tabSkeleton } from "./api.js";
import { $, esc, plural, relTime } from "./utils.js";
import { rollText } from "./roll-digits.js";
import { still } from "./motion.js";
import { NODES, mountMap } from "./services-map.js";

const BEAT = 2000;
const SLOW = 600;
const KEEP = 30;
const STATUS = { operational: ["Работает", "--s-done"], degraded: ["Есть проблемы", "--amber"], down: ["Не отвечает", "--s-stop"], no_data: ["Нет данных", "--ink-dim"], wait: ["Проверяю", "--ink-dim"] };
const MONTHS = ["января", "февраля", "марта", "апреля", "мая", "июня", "июля", "августа", "сентября", "октября", "ноября", "декабря"];

let live = 0;

const dec = (n, d = 1) => Number(n || 0).toLocaleString("ru-RU", { maximumFractionDigits: d });
const pct = n => `${dec(n, n < 10 ? 1 : 0)}\u00a0%`;
const fmtMs = ms => (ms < 1 ? "меньше 1 мс" : `${Math.round(ms)}\u00a0мс`);
const parseUtc = ts => Date.parse(`${String(ts).replace(" ", "T")}Z`);
const dayText = iso => { const [, m, d] = String(iso).split("-").map(Number); return m && d ? `${d} ${MONTHS[m - 1]}` : String(iso); };

function fmtBytes(n) {
  if (n == null) return "—";
  const u = ["Б", "КБ", "МБ", "ГБ"];
  let i = 0;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return `${dec(n, i > 1 && n < 100 ? 1 : 0)}\u00a0${u[i]}`;
}

function fmtUptime(s) {
  if (s == null) return "—";
  if (s < 60) return "меньше минуты";
  const [d, h, m] = [Math.floor(s / 86400), Math.floor((s % 86400) / 3600), Math.floor((s % 3600) / 60)];
  return d ? `${d} д ${h} ч` : h ? `${h} ч ${m} м` : `${m} м`;
}

const agoText = s => (s < 10 ? "только что" : s < 60 ? `${s} с назад` : s < 3600 ? `${Math.floor(s / 60)} мин назад` : s < 86400 ? `${Math.floor(s / 3600)} ч назад` : `${Math.floor(s / 86400)} д назад`);
const everyText = s => (s < 60 ? `каждые ${s} с` : s === 60 ? "раз в минуту" : s < 3600 ? `каждые ${s / 60} мин` : s === 3600 ? "раз в час" : `каждые ${s / 3600} ч`);
const watchState = w => (w.run ? "run" : w.ago == null ? "wait" : w.bad ? "bad" : w.ago > Math.max(w.every * 2 + 60, 180) ? "late" : "ok");
const WATCH_TEXT = { run: "работает сейчас", wait: "ещё не запускался" };

function watchHtml(list) {
  const rank = { bad: 0, late: 0, run: 1 };
  return list.map(w => ({ ...w, s: watchState(w) })).sort((a, b) => (rank[a.s] ?? 2) - (rank[b.s] ?? 2)).map(w => {
    const news = w.note?.text ? `${w.note.text}, ${agoText(w.note.ago || 0)}` : "";
    const say = [w.what, everyText(w.every), w.s === "bad" && "последний запуск закончился ошибкой", w.s === "late" && "давно не запускался", news].filter(Boolean).join("\n");
    return `<li data-s="${w.s}" title="${esc(say)}"><b>${esc(w.name)}</b><span>${w.s === "bad" ? "ошибка, " : ""}${WATCH_TEXT[w.s] || agoText(w.ago)}</span>${news ? `<p>${esc(news)}</p>` : ""}</li>`;
  }).join("");
}

function shortfalls(incidents) {
  const out = {};
  for (const inc of incidents) {
    if (!inc.started_at) continue;
    const day = String(inc.started_at).slice(0, 10);
    const end = inc.ongoing || !inc.ended_at ? Date.now() : parseUtc(inc.ended_at);
    out[day] = (out[day] || 0) + Math.max(1, Math.round((end - parseUtc(inc.started_at)) / 60000));
  }
  return out;
}

function historyHtml(d) {
  const lost = shortfalls(d.incidents || []);
  const days = d.history || [];
  const known = days.filter(x => x.status !== "no_data");
  const bad = known.filter(x => x.status !== "operational").length;
  const total = known.length === days.length ? `${days.length} ${plural(days.length, "день", "дня", "дней")}` : `${known.length} ${plural(known.length, "день", "дня", "дней")}, раньше сервер не следил за собой`;
  const base = !known.length ? "Наблюдение только началось" : bad ? `Сбои были в ${bad} ${plural(bad, "дне", "днях", "днях")} из ${known.length}` : `Без сбоев ${total}`;
  const bars = days.map(x => {
    const mins = lost[x.date];
    const short = x.status === "down" && mins != null && mins < 60;
    const s = short ? "degraded" : x.status;
    const what = short ? `короткий сбой, около ${mins} мин` : { operational: "всё работало", degraded: "были проблемы", down: "сервис не отвечал", no_data: "данных нет" }[s];
    return `<i data-s="${esc(s)}" data-say="${esc(`${dayText(x.date)}: ${what}`)}"></i>`;
  }).join("");
  return `<div class="sv-days" data-base="${esc(base)}">${bars}</div><p class="sv-say">${esc(base)}</p>`;
}

function incidentsHtml(list) {
  if (!list.length) return "";
  return `<ul class="sv-inc">${list.map(inc => {
    const min = Math.round((parseUtc(inc.ended_at) - parseUtc(inc.started_at)) / 60000);
    return `<li data-s="${inc.ongoing ? esc(inc.status) : "past"}"><b>${esc(inc.service_name)}</b><span>${esc(relTime(inc.started_at))}, ${inc.ongoing ? "ещё не закончилось" : `длилось ${min > 0 ? `около ${min} мин` : "меньше 5 мин"}`}</span></li>`;
  }).join("")}</ul>`;
}

const TILES = [["cpu", "Процессор"], ["mem", "Память"], ["net", "Сеть"], ["io", "Диск"]];

function pageHtml(d) {
  return `
    <div class="page-header">
      <div><span class="kd-label">Система · состояние серверов</span><h1>Сервисы</h1></div>
      <div class="page-header-actions"><button type="button" class="btn" id="svc-refresh">Проверить снова</button></div>
    </div>
    <section class="sv-pulse" id="sv-pulse" data-s="wait">
      <div class="sv-sum"><h2>Проверяю сервисы</h2><p>Жду ответа сервера</p></div>
      <div class="sv-ecg" aria-hidden="true"><div class="sv-strip"></div></div>
      <div class="sv-rtt"><b>—</b><span>до сервера и обратно</span></div>
    </section>
    <div class="sv-two">
      <section class="bcell sv-mapcard">
        <header><h3>Как всё связано</h3><p id="sv-cap">Точки показывают запросы, которые идут прямо сейчас</p></header>
        <div class="sv-map" id="sv-map"></div>
      </section>
      <section class="bcell sv-node" id="sv-node"></section>
    </div>
    <div class="sv-tiles">${TILES.map(([k, t]) => `<section class="bcell sv-tile" data-tile="${k}"><h3>${t}</h3><b class="sv-big">—</b><p>&nbsp;</p><div class="sv-spark"><svg viewBox="0 0 ${KEEP - 1} 40" preserveAspectRatio="none" aria-hidden="true"><path class="a"/><path class="l"/></svg></div></section>`).join("")}</div>
    <div class="sv-two even">
      <section class="bcell sv-hist"><h3>Последние 30 дней</h3>${historyHtml(d)}${incidentsHtml(d.incidents || [])}</section>
      <section class="bcell sv-bot" id="sv-bot"><h3>Бот и журнал</h3><div class="skeleton-row"></div></section>
    </div>`;
}

const cellHtml = (ms, s) => {
  const h = ms == null ? 0 : Math.min(34, 14 + ms / 14);
  const path = ms == null ? "M0 44H88" : `M0 44H26l6-6 5 11 6-${(h + 5).toFixed(1)} 6 ${(h + 12).toFixed(1)} 5-12h8l6-9 6 9H88`;
  const when = new Date().toLocaleTimeString("ru-RU");
  return `<i data-s="${s}" title="${when}, ${ms == null ? "сервер не ответил" : fmtMs(ms)}"><svg viewBox="0 0 88 72"><path d="${path}"/></svg></i>`;
};

function spark(host, values, max) {
  const top = Math.max(max || 0, ...values) || 1;
  const pts = values.map((v, i) => `${KEEP - values.length + i} ${(38 - (v / top) * 34).toFixed(2)}`);
  if (pts.length < 2) return;
  host.querySelector(".l").setAttribute("d", `M${pts.join("L")}`);
  host.querySelector(".a").setAttribute("d", `M${pts.join("L")}L${KEEP - 1} 40L${KEEP - values.length} 40Z`);
  if (!still() && !document.hidden) host.querySelector("svg").animate([{ transform: `translateX(${100 / (KEEP - 1)}%)` }, { transform: "none" }], { duration: BEAT, easing: "linear" });
}

function mountLive(root, d) {
  const my = ++live;
  const info = Object.fromEntries((d.services || []).map(s => [s.key, s]));
  const hist = { cpu: [], mem: [], net: [], io: [] };
  const own = {};
  const pulse = root.querySelector("#sv-pulse");
  const strip = pulse.querySelector(".sv-strip");
  const card = root.querySelector("#sv-node");
  const cap = root.querySelector("#sv-cap");
  const capText = cap.textContent;
  const born = Date.now();
  let picked = "telegram_bot";
  let sim = "";
  let now = null;
  let served = null;
  let rtt = null;
  let failedAt = 0;
  let timer = 0;

  const statusOf = k => {
    if (failedAt) return k === "me" ? "operational" : k === "edge" ? "down" : "no_data";
    if (k === "me") return rtt == null ? "wait" : rtt > SLOW ? "degraded" : "operational";
    if (k === "telegram") return !now ? "wait" : now.telegram_ms == null ? "down" : "operational";
    if (k === "watcher") {
      if (!now?.watchers) return now ? "no_data" : "wait";
      if (now.units?.telegram_bot && !now.units.telegram_bot.on) return "down";
      return now.watchers.some(w => ["bad", "late"].includes(watchState(w))) ? "degraded" : "operational";
    }
    if (now && k === "disk" && now.disk_pct != null) return now.disk_pct >= 95 ? "down" : now.disk_pct >= 85 ? "degraded" : "operational";
    const u = now?.units?.[k];
    if (u && !u.on) return "down";
    return info[k]?.status || (u ? "operational" : "wait");
  };
  const textOf = k => {
    if (failedAt && k !== "me") return k === "edge" ? "не отвечает" : "нет данных";
    const u = now?.units?.[k];
    if (k === "me") return failedAt ? "сервер молчит" : rtt == null ? "измеряю" : `вам ${fmtMs(rtt)}`;
    if (k === "telegram") return !now ? "измеряю" : now.telegram_ms == null ? "не отвечает" : fmtMs(now.telegram_ms);
    if (k === "watcher") {
      const list = now?.watchers;
      if (!list) return now ? "нет данных" : "измеряю";
      const off = list.filter(w => ["bad", "late"].includes(watchState(w)));
      return off.length ? `сбой: ${off[0].name}` : `${list.length} ${plural(list.length, "алгоритм", "алгоритма", "алгоритмов")}`;
    }
    if (k === "disk") return `занято ${pct(now?.disk_pct ?? info.disk?.used_pct)}`;
    if (k === "database") return now?.db_idle != null && now.db_idle < 4 ? "пишет сейчас" : fmtBytes(info.database?.size_bytes);
    if (u && !u.on) return "остановлен";
    return u?.mem ? fmtBytes(u.mem) : fmtUptime(info[k]?.uptime_seconds);
  };

  const factsOf = k => {
    const u = now?.units?.[k];
    const out = [];
    if (k === "watcher") return out;
    if (k === "me") {
      out.push(["Туда и обратно", rtt == null ? "—" : fmtMs(rtt)]);
      const list = own.rtt || [];
      if (list.length > 2) out.push(["Обычно", fmtMs([...list].sort((a, b) => a - b)[Math.floor(list.length / 2)])], ["Дольше всего", fmtMs(Math.max(...list))]);
    } else if (k === "telegram") out.push(["Задержка", now?.telegram_ms == null ? "—" : fmtMs(now.telegram_ms)]);
    else if (k === "disk") out.push(["Занято", pct(now?.disk_pct ?? info.disk?.used_pct)], ["Чтение и запись", `${fmtBytes(now?.io)}/с`]);
    else if (k === "database") out.push(["Размер", fmtBytes(info.database?.size_bytes)], ["Последняя запись", now?.db_idle == null ? "—" : now.db_idle < 4 ? "только что" : now.db_idle < 60 ? `${now.db_idle} с назад` : `${Math.round(now.db_idle / 60)} мин назад`]);
    else {
      const up = info[k]?.uptime_seconds;
      out.push(["Без перезапуска", up == null ? "—" : fmtUptime(up + (Date.now() - born) / 1000)], ["Процессор", u ? pct(u.cpu) : "—"], ["Память", u?.mem ? fmtBytes(u.mem) : "—"]);
    }
    return out;
  };

  const paintCard = full => {
    const n = NODES[picked];
    const s = STATUS[statusOf(picked)] || STATUS.wait;
    if (full) {
      card.innerHTML = `<header><h3>${esc(n.name)}</h3><span class="sv-st"></span></header><p class="sv-what">${esc(n.what)}</p><dl></dl>${picked === "watcher" ? `<ul class="sv-watch"></ul>` : ""}<div class="sv-spark" hidden><svg viewBox="0 0 ${KEEP - 1} 40" preserveAspectRatio="none" aria-hidden="true"><path class="a"/><path class="l"/></svg></div>
        ${n.fail ? `<div class="sv-if"><h4>${picked === "disk" ? "Если кончится место" : "Если остановится"}</h4><p>${esc(n.fail)}</p><button type="button" class="btn" data-sim></button></div>` : ""}`;
    }
    const tag = card.querySelector(".sv-st");
    tag.textContent = s[0];
    tag.style.setProperty("--c", `var(${s[1]})`);
    const dl = card.querySelector("dl");
    const facts = factsOf(picked);
    if (dl.childElementCount !== facts.length) dl.innerHTML = facts.map(([k]) => `<div><dt>${esc(k)}</dt><dd></dd></div>`).join("");
    facts.forEach(([, v], i) => { const el = dl.children[i].lastElementChild; if (el.textContent !== v) el.textContent = v; });
    const watch = card.querySelector(".sv-watch");
    if (watch) {
      const html = watchHtml(now?.watchers || []);
      if (watch.dataset.html !== html) { watch.innerHTML = html; watch.dataset.html = html; }
    }
    const line = picked === "me" ? own.rtt : own[picked];
    const box = card.querySelector(".sv-spark");
    box.hidden = !(line?.length > 2);
    if (!box.hidden) spark(box, line, picked === "me" ? 100 : 5);
    const b = card.querySelector("[data-sim]");
    if (b) b.textContent = sim ? "Вернуть как есть" : "Показать на схеме";
  };

  const setSim = key => {
    sim = key;
    map.simulate(key);
    cap.textContent = key ? `Пример: на самом деле «${NODES[key].name}» работает` : capText;
    cap.classList.toggle("on", !!key);
  };
  const map = mountMap(root.querySelector("#sv-map"), key => {
    picked = key;
    map.pick(key);
    if (sim) setSim(NODES[key].fail ? key : "");
    paintCard(true);
  });
  card.addEventListener("click", e => {
    if (!e.target.closest("[data-sim]")) return;
    setSim(sim ? "" : picked);
    paintCard(false);
  });

  const summary = () => {
    const bad = Object.keys(NODES).filter(k => ["down", "degraded"].includes(statusOf(k)));
    const names = bad.map(k => NODES[k].name).join(", ");
    const down = bad.some(k => statusOf(k) === "down");
    const s = failedAt ? "down" : down ? "down" : bad.length ? "degraded" : now ? "operational" : "wait";
    pulse.dataset.s = s;
    const h = failedAt ? "Сервер не отвечает" : down ? `Не отвечает: ${names}` : bad.length ? (bad.length === 1 && bad[0] === "me" ? "Связь медленная" : `Есть проблемы: ${names}`) : now ? "Всё работает" : "Проверяю сервисы";
    const p = failedAt ? `Связи нет ${Math.max(1, Math.round((Date.now() - failedAt) / 1000))} с. Пробую снова каждые 2 секунды.` : now ? `Проверяю каждые 2 секунды, пока открыт этот раздел` : "Жду ответа сервера";
    const [eh, ep] = pulse.querySelector(".sv-sum").children;
    if (eh.textContent !== h) eh.textContent = h;
    if (ep.textContent !== p) ep.textContent = p;
  };

  const tile = (k, big, sub, max) => {
    const el = root.querySelector(`[data-tile="${k}"]`);
    rollText(el.querySelector(".sv-big"), big);
    el.querySelector("p").textContent = sub;
    spark(el.querySelector(".sv-spark"), hist[k], max);
  };
  const push = (list, v) => { list.push(v); if (list.length > KEEP) list.shift(); };

  const paintAll = () => {
    for (const k of Object.keys(NODES)) map.set(k, statusOf(k), textOf(k), (now?.units?.[k]?.cpu || 0) / 40);
    map.paint();
    summary();
    paintCard(false);
  };

  const traffic = n => {
    map.travel(["me", "edge", "api_rs"], 0, "mine");
    map.travel(["api_rs", "edge", "me"], 1000, "mine");
    for (let i = 0; i < Math.min(5, n); i++) map.travel(["me", "edge", "api_rs", "database"], 150 + Math.random() * (BEAT - 900));
    const u = now.units || {};
    const busy = (k, path, step) => { for (let i = 0; i < Math.min(3, Math.ceil((u[k]?.cpu || 0) / step - .3)); i++) map.travel(path, Math.random() * (BEAT - 700)); };
    busy("telegram_bot", ["telegram_bot", "bot_api", "telegram"], 2);
    busy("bot_api", ["telegram", "bot_api", "telegram_bot"], 1.5);
    busy("dashboard_api", ["edge", "dashboard_api", "database"], 2);
    if (now.watchers?.some(w => w.every >= 60 && w.ago != null && w.ago < 7)) map.travel(["watcher", "telegram_bot", "database"], 300);
    if (now.db_idle != null && now.db_idle < 3) map.travel(["database", "disk"], 700);
    if (now.io > 300000) map.travel(["bot_api", "disk"], 400);
  };

  const beat = async () => {
    if (my !== live || !root.isConnected) return;
    if (document.hidden || !root.offsetParent) { timer = setTimeout(beat, 700); return; }
    const t0 = window.performance.now();
    try {
      const v = await apiGet("/services/status", { pulse: 1 });
      if (my !== live) return;
      rtt = window.performance.now() - t0;
      if (failedAt) { failedAt = 0; refresh(); }
      now = v.units ? v : { units: {}, telegram_ms: 0 };
    } catch (_) {
      if (my !== live) return;
      rtt = null;
      failedAt ||= Date.now();
    }
    if (rtt != null) push(own.rtt ||= [], Math.round(rtt));
    strip.insertAdjacentHTML("beforeend", cellHtml(rtt, rtt == null ? "down" : rtt > SLOW ? "degraded" : "operational"));
    while (strip.childElementCount > 26) strip.firstElementChild.remove();
    if (!still()) strip.animate([{ transform: "translateX(88px)" }, { transform: "none" }], { duration: BEAT, easing: "linear" });
    rollText(pulse.querySelector(".sv-rtt b"), rtt == null ? "нет\u00a0связи" : fmtMs(rtt));
    if (!failedAt && now.warm) {
      const avg = now.cores.reduce((a, b) => a + b, 0) / (now.cores.length || 1);
      push(hist.cpu, avg);
      push(hist.mem, now.mem.used);
      push(hist.net, now.net.rx + now.net.tx);
      push(hist.io, now.io);
      for (const [k, u] of Object.entries(now.units)) push(own[k] ||= [], u.cpu);
      tile("cpu", pct(avg), now.cores.length > 1 ? `Ядра: ${now.cores.map(pct).join(" и ")}` : "Одно ядро", 100);
      tile("mem", fmtBytes(now.mem.used), `из ${fmtBytes(now.mem.total)}, свободно ${fmtBytes(now.mem.total - now.mem.used)}`, now.mem.total);
      tile("net", `${fmtBytes(now.net.rx + now.net.tx)}/с`, `Принимает ${fmtBytes(now.net.rx)}/с, отдаёт ${fmtBytes(now.net.tx)}/с`, 200000);
      tile("io", `${fmtBytes(now.io)}/с`, `Занято ${pct(now.disk_pct)} места`, 500000);
    }
    root.classList.toggle("sv-stale", !!failedAt);
    paintAll();
    if (!failedAt && !sim) traffic(served == null ? 0 : Math.max(0, now.served - served));
    if (!failedAt) served = now.served;
    timer = setTimeout(beat, Math.max(250, BEAT - (window.performance.now() - t0)));
  };

  const refresh = async () => {
    try {
      const fresh = await apiGet("/services/status");
      if (my !== live) return;
      for (const s of fresh.services || []) info[s.key] = s;
      paintAll();
    } catch (_) { }
  };

  map.pick(picked);
  paintCard(true);
  paintAll();
  beat();
  return { async again() { clearTimeout(timer); await refresh(); beat(); } };
}

const SENT = { sendVideo: "видео", sendDocument: "файл", sendAudio: "аудио", sendVoice: "голосовое", sendPhoto: "картинку", sendMessage: "сообщение", editMessageText: "правку сообщения", sendMediaGroup: "альбом" };
const LINE = /^(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d)(?: ×(\d+))? (?:↺ ?)?(ERROR|WARNING)\s+([\w.]+): ([\s\S]*)$/;

function explain(text) {
  const slow = /^Медленный запрос (\w+): ([\d.]+) с/.exec(text);
  if (slow) return { key: `slow-${slow[1]}`, title: slow[1] === "getFile" ? "Telegram долго отдавал файл" : `Telegram долго принимал ${SENT[slow[1]] || "запрос"}`, secs: Number(slow[2]) };
  if (/^Обновления: канал/.test(text)) return { key: "updates", title: "Обновление приложения не скачалось с GitHub" };
  if (/^Run time of job/.test(text)) return { key: "late", title: "Задача бота запустилась позже срока" };
  if (/get_updates/.test(text)) return { key: "poll", title: "Бот на миг терял связь с Telegram" };
  return { key: text.replace(/\d+/g, "#").slice(0, 80), title: text.split(/ {2}→ {2}|\n/)[0].slice(0, 110) };
}

function logHtml(errors) {
  const groups = new Map();
  let older = 0;
  for (const raw of errors) {
    const m = LINE.exec(raw);
    if (!m) { older += Number(/ещё (\d+)/.exec(raw)?.[1] || 0); continue; }
    const e = explain(m[6]);
    const g = groups.get(e.key) || { ...e, n: 0, secs: 0, bad: false, last: 0, raw: [] };
    g.n += Number(m[3] || 1);
    g.secs = Math.max(g.secs, e.secs || 0);
    g.bad ||= m[4] === "ERROR";
    g.last = Math.max(g.last, Date.parse(`${m[1]}T${m[2]}+03:00`) || 0);
    g.raw.push(raw);
    groups.set(e.key, g);
  }
  const rows = [...groups.values()].sort((a, b) => b.last - a.last).map(g => `
    <details class="sv-log" data-s="${g.bad ? "down" : "degraded"}"><summary><b>${esc(g.title)}</b><span>${g.n} ${plural(g.n, "раз", "раза", "раз")}${g.secs ? `, до ${dec(g.secs, 0)} с` : ""}, последний ${esc(relTime(new Date(g.last).toISOString()))}</span></summary><pre>${esc(g.raw.join("\n"))}</pre></details>`).join("");
  return `${rows || `<p class="sv-calm">За сутки в журнале чисто</p>`}${older ? `<p class="sv-older">Старше суток: ${dec(older, 0)} ${plural(older, "запись", "записи", "записей")}</p>` : ""}`;
}

async function fillBot(root) {
  const slot = root.querySelector("#sv-bot");
  let b;
  try { b = await apiGet("/admin/bot-status"); } catch (_) { slot.innerHTML = `<h3>Бот и журнал</h3><p class="sv-calm">Бот не прислал данные</p>`; return; }
  if (!slot.isConnected) return;
  const c = b.counts || {};
  const facts = [
    ["Версия", b.version],
    ["Схема базы", b.schema.ok ? "актуальна" : `${b.schema.version} из ${b.schema.total}`, !b.schema.ok],
    ["Журнал", fmtBytes(b.log_size_bytes)],
    ["Люди", c.paused ? `${c.users}, на паузе ${c.paused}` : c.users ?? "—"],
    ["Отчёты в работе", `${c.active ?? 0} из ${c.reports ?? 0}`],
    ["Открытые тикеты", c.tickets ?? "—"],
  ];
  slot.innerHTML = `<h3>Бот и журнал</h3><dl class="sv-facts">${facts.map(([k, v, warn]) => `<div><dt>${esc(k)}</dt><dd${warn ? ' class="warn"' : ""}>${esc(String(v))}</dd></div>`).join("")}</dl>${logHtml(b.errors || [])}`;
}

export async function loadServices() {
  const root = $("#services-body");
  tabSkeleton(root, `<div class="skeleton-wrap"><div class="skeleton-row"></div><div class="skeleton-row"></div><div class="skeleton-row"></div></div>`);
  let d;
  try {
    d = await apiGet("/services/status");
  } catch (e) {
    live++;
    root.innerHTML = `<div class="bento-empty">Не удалось загрузить статус сервисов: ${esc(e.message)}</div>`;
    return false;
  }
  root.innerHTML = pageHtml(d);
  const board = mountLive(root, d);
  root.querySelector("#svc-refresh").addEventListener("click", async e => {
    const b = e.currentTarget;
    b.disabled = true;
    await Promise.all([board.again(), fillBot(root)]);
    b.disabled = false;
  });
  const days = root.querySelector(".sv-days");
  const say = root.querySelector(".sv-say");
  days.addEventListener("pointerover", e => { const i = e.target.closest("[data-say]"); if (i) say.textContent = i.dataset.say; });
  days.addEventListener("pointerleave", () => { say.textContent = days.dataset.base; });
  fillBot(root);
}
