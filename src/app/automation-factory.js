
import { apiGet, apiPost, toast } from "./api.js";
import { esc } from "./utils.js";

const fmtLimit = v => (v ? `${v} Мбит/с` : "без лимита");
const fmtGb = n => `${(n / 1024 ** 3).toFixed(1)} ГБ`;

function led(on, paused, queue, failed) {
  if (failed) return "err";
  if (!on) return "off";
  if (paused) return "pause";
  return queue > 0 ? "run" : "idle";
}
const LED_LABEL = { off: "Выключена", run: "Работает", idle: "Ждёт работу", pause: "Пауза", err: "Есть ошибки" };

function machine(m) {
  const k = m.led || "idle";
  return `
  <button type="button" class="fc-machine" data-led="${k}" ${m.tab ? `data-fc-go="${m.tab}"` : "disabled"} title="${esc(LED_LABEL[k])}${m.tab ? " · открыть настройки" : ""}">
    <span class="fc-m-head"><i class="fc-led"></i><b>${esc(m.title)}</b></span>
    <span class="fc-m-body"><span class="fc-count">${m.count ?? "—"}</span><span class="fc-sub">${esc(m.unit || "")}</span></span>
    <span class="fc-m-lines">${(m.lines || []).map(l => `<span>${esc(l)}</span>`).join("")}</span>
  </button>`;
}

const LINE_ORDER = ["err", "pause", "run", "idle", "off"];
const lineLed = machines => LINE_ORDER.find(k => machines.some(m => (m.led || "idle") === k)) || "idle";

const belt = (active, load = 1) => `<div class="fc-belt${active ? " on" : ""}" style="--fc-speed:${Math.max(0.8, 3 - load * 0.4)}s"><span></span><span></span><span></span></div>`;

const GEAR_SVG = `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3h.1a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8v.1a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1Z"/></svg>`;
const MODE_SVG = night => night
  ? `<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8Z"/></svg>`
  : `<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>`;

function line(title, sub, machines, belts) {
  const k = lineLed(machines);
  const ctl = machines.find(m => m.toggle);
  const tab = (machines.find(m => m.tab) || {}).tab;
  return `
  <section class="fc-line" data-led="${k}">
    <header>
      <div class="fc-l-title"><h4>${esc(title)}</h4><span>${esc(sub)}</span></div>
      <div class="fc-l-ctl">
        <span class="fc-pill" data-led="${k}"><i class="fc-led"></i>${LED_LABEL[k]}</span>
        ${ctl ? `<button type="button" class="fc-btn ${ctl.on ? "stop" : "go"}" data-fc-toggle="${ctl.toggle}" data-on="${ctl.on ? 1 : 0}">${ctl.on ? "Остановить" : "Запустить"}</button>` : ""}
        ${tab ? `<button type="button" class="fc-btn fc-gear" data-fc-go="${tab}" title="Настройки линии" aria-label="Настройки линии">${GEAR_SVG}</button>` : ""}
      </div>
    </header>
    <div class="fc-row">
      ${machines.map((m, i) => machine(m) + (i < machines.length - 1 ? belt(belts[i], m.count || 1) : "")).join("")}
    </div>
  </section>`;
}

export function mountFactory(root, go) {
  let timer = null;
  let busy = false;

  const draw = d => {
    const f = d.flow || { torrents: 0, assembling: 0, local_videos: 0, topics: {} };
    const a = d.archive, r = d.reports, c = d.docs, s = d.speed;
    const backbone = Math.max(s.archive || 0, s.torrent || 0);
    const diskUsed = d.disk_free;

    const lineSeries = [
      { title: "Канал", count: "TG", unit: "новые серии", lines: ["Бот ловит посты сам"], led: a.enabled ? "run" : "off", tab: "archive" },
      { title: "Очередь", count: a.queue, unit: "ждёт заливки", lines: [a.held ? `Ждут решения: ${a.held}` : "Порядок по сериям"], led: led(a.enabled, a.paused, a.queue, 0), tab: "archive" },
      { title: "Заливка", count: a.limit || "∞", unit: a.limit ? "Мбит/с" : "без лимита", lines: [s.night_now ? "Ночной режим" : "Обычный режим"], led: led(a.enabled, a.paused, a.queue, 0), toggle: "archive", on: a.enabled, tab: "speed" },
      { title: "Группа", count: f.topics.archive || 0, unit: "тем тайтлов", lines: ["Тема на каждый тайтл"], led: a.enabled ? "idle" : "off", tab: "archive" },
    ];
    const lineReports = [
      { title: "Готовые", count: r.queue + r.done, unit: "прошли / ждут", lines: ["Фильтры по статусам"], led: r.enabled ? "run" : "off", tab: "reports" },
      { title: "Очередь", count: r.queue, unit: "ждёт срока", lines: [r.paused ? "Пауза общего архива" : "По одному за раз"], led: led(r.enabled, r.paused, r.queue, r.failed), tab: "reports" },
      { title: "Перенос", count: r.done, unit: "перенесено", lines: [r.failed ? `Ошибок: ${r.failed}` : "Ошибок нет"], led: led(r.enabled, r.paused, r.queue, r.failed), toggle: "reports", on: r.enabled, tab: "reports" },
      { title: "Группа", count: f.topics.reports || 0, unit: "тем тайтлов", lines: ["Заметки и файлы"], led: r.enabled ? "idle" : "off", tab: "reports" },
    ];
    const lineDocs = [
      { title: "Файлы", count: c.queue + c.done, unit: "всего", lines: ["Видео, звук, сабы"], led: c.enabled ? "run" : "off", tab: "docs" },
      { title: "Очередь", count: c.queue, unit: "ждёт отправки", lines: [c.paused ? "На паузе" : "Пачками раз в минуту"], led: led(c.enabled, c.paused, c.queue, c.failed), tab: "docs" },
      { title: "Отправка", count: c.done, unit: "отправлено", lines: [c.failed ? `Ошибок: ${c.failed}` : "Ошибок нет", f.local_videos ? `Видео на диске: ${f.local_videos}` : "Диск чист"], led: led(c.enabled, c.paused, c.queue, c.failed), toggle: "docs", on: c.enabled, tab: "docs" },
      { title: "Группа", count: f.topics.docs || 0, unit: "тем тайтлов", lines: ["Тема на тайтл"], led: c.enabled ? "idle" : "off", tab: "docs" },
    ];
    const lineProd = [
      { title: "Торренты", count: f.torrents, unit: "качает сервер", lines: [`Лимит: ${fmtLimit(s.torrent)}`], led: f.torrents ? "run" : "idle", tab: "speed" },
      { title: "Диск", count: f.local_videos, unit: "видео лежит", lines: [`Свободно ${fmtGb(diskUsed)}`], led: diskUsed < 5 * 1024 ** 3 ? "err" : f.local_videos ? "run" : "idle", tab: "logs" },
      { title: "Сборка", count: f.assembling, unit: "рендерится", lines: ["Очередь по одному"], led: f.assembling ? "run" : "idle" },
      { title: "Финал", count: "TG", unit: "в отчёт и пост", lines: ["Пост — по кнопке"], led: "idle" },
    ];

    root.innerHTML = `
    <div class="fc">
      <div class="fc-trunk">
        <div class="fc-trunk-title">
          <b>Магистраль канала</b>
          <span class="fc-trunk-r">${backbone ? `лимиты до ${backbone} Мбит/с${s.total ? ` · общий потолок ${s.total}` : ""}` : "лимитов нет"}<button type="button" class="fc-trunk-go" data-fc-go="speed">Настроить →</button></span>
        </div>
        ${backbone ? `<div class="fc-gauge" title="Сколько из ~50 Мбит/с канала занимают лимиты"><i style="width:${Math.min(100, backbone / 50 * 100)}%"></i></div>` : ""}
        <div class="fc-trunk-sub"><span class="fc-trunk-mode">${MODE_SVG(s.night_now)}${s.night_now ? "Ночной режим" : "Обычный режим"}</span> · Свободно на диске: ${fmtGb(d.disk_free)}</div>
      </div>
      ${line("Линия 1 · Серии → архив", "Новые серии из канала ложатся в темы архивной группы", lineSeries, [a.enabled && a.queue > 0, a.enabled && !a.paused && a.queue > 0, a.enabled])}
      ${line("Линия 2 · Отчёты → архив", "Завершённые отчёты уезжают карточкой в тему своего тайтла", lineReports, [r.enabled, r.enabled && r.queue > 0 && !r.paused, r.enabled && r.done > 0])}
      ${line("Линия 3 · Документы → архив", "Файлы отчётов копируются в группу (с диска — настоящей заливкой)", lineDocs, [c.enabled, c.enabled && c.queue > 0 && !c.paused, c.enabled])}
      ${line("Линия 4 · Производство финала", "Раздача → сервер → сборка → отчёт и пост", lineProd, [f.torrents > 0, f.assembling > 0 || f.local_videos > 0, f.assembling > 0])}
      ${d.problems.length ? `<div class="fc-alarm"><b>⚠ Нужно внимание</b>${d.problems.map(p => `<button type="button" data-fc-go="${p.tab}">${esc(p.text)}</button>`).join("")}</div>` : ""}
    </div>`;

    root.querySelectorAll("[data-fc-go]").forEach(b => b.addEventListener("click", () => go(b.dataset.fcGo)));
    root.querySelectorAll("[data-fc-toggle]").forEach(b => b.addEventListener("click", async () => {
      const path = { archive: "/archive", reports: "/reports-archive", docs: "/docs-archive" }[b.dataset.fcToggle];
      b.disabled = true;
      try {
        await apiPost(path, { enabled: b.dataset.on !== "1" });
        toast(b.dataset.on === "1" ? "Машина остановлена." : "Машина запущена.", "success");
        await refresh();
      } catch (e) { toast(`Не получилось: ${e.message}`, "error"); b.disabled = false; }
    }));
  };

  const refresh = async () => {
    if (busy || !root.isConnected) { if (!root.isConnected) clearInterval(timer); return; }
    if (root.offsetParent === null) return;
    busy = true;
    try { draw(await apiGet("/automation/overview")); }
    catch (e) { if (!root.querySelector(".fc")) root.innerHTML = `<div class="bc-warn">Не удалось загрузить: ${esc(e.message)}</div>`; }
    finally { busy = false; }
  };
  root.innerHTML = `<div class="no-assignee">Запускаю линии…</div>`;
  refresh();
  const visObs = window.IntersectionObserver ? new window.IntersectionObserver(entries => {
    if (!root.isConnected) { visObs.disconnect(); return; }
    if (entries.some(e => e.isIntersecting) && !root.querySelector(".fc")) refresh();
  }) : null;
  if (visObs) visObs.observe(root);
  timer = setInterval(refresh, 6000);
}
