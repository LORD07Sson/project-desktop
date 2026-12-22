import { apiGet, apiPost, toast } from "./api.js";
import { esc, plural } from "./utils.js";
import { flip, pressDone, still } from "./motion.js";
import { openReportDetail } from "./report-detail.js";

const POLL_MS = 6000;
const svg = d => `<svg viewBox="0 0 24 24" aria-hidden="true">${d}</svg>`;
const KIND = {
  archive: ["Архив серий", "archive", svg('<path d="M4 7h16M6 7v11h12V7M10 11h4"/>')],
  held: ["Серия ждёт решения", "archive", svg('<path d="M7 4h10M7 20h10M8 4c0 5 8 6 8 8s-8 3-8 8M16 4c0 5-8 6-8 8s8 3 8 8"/>')],
  render: ["Сборка финала", "speed", svg('<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m10 9 5 3-5 3V9Z"/>')],
  a365: ["Заливка на сайт", "speed", svg('<path d="M12 16V5M7.5 9.5 12 5l4.5 4.5M5 19h14"/>')],
  reports: ["Отчёт в архиве", "reports", svg('<path d="M6 3h9l4 4v14H6zM9 12h7M9 16h7M9 8h3"/>')],
  docs: ["Файлы в архиве", "docs", svg('<path d="M7 3h7l5 5v13H7zM14 3v5h5M10 13h6M10 17h6"/>')],
  torrent: ["Раздача качается", "speed", svg('<path d="M12 4v11M7.5 10.5 12 15l4.5-4.5M5 19h14"/>')],
  note: ["", "logs", svg('<path d="M12 7v6M12 16.6v.1"/><circle cx="12" cy="12" r="9"/>')],
};
const DONE = { archive: "Серия", reports: "Отчёт", docs: "Файлы", render: "Финал", a365: "Anime 365" };
const TAB_NAME = { archive: "Архив серий", reports: "Отчёты", docs: "Документы", speed: "Скорость", logs: "Логи" };
const LANES = [["need", "Ждут вас", "Решать нечего, всё идёт само."], ["going", "В работе", "Сейчас ничего не заливается и не собирается."], ["done", "Готово", "Пока ничего не готово."]];

const big = s => { const t = String(s || ""); return t.charAt(0).toUpperCase() + t.slice(1); };
const files = n => `${n} ${plural(n, "файл", "файла", "файлов")}`;
const time = at => new Date(at * 1000).toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" });
function when(at) {
  const m = Math.round((Date.now() / 1000 - at) / 60);
  if (m < 1) return "только что";
  if (m < 60) return `${m} мин назад`;
  const day = x => new Date(x).setHours(0, 0, 0, 0);
  const days = Math.round((day(Date.now()) - day(at * 1000)) / 86400000);
  if (!days) return time(at);
  return days === 1 ? `вчера ${time(at)}` : new Date(at * 1000).toLocaleDateString("ru-RU", { day: "numeric", month: "short" }).replace(".", "");
}
const spent = at => { const m = Math.max(0, Math.floor((Date.now() / 1000 - at) / 60)); return m < 60 ? `${m} мин` : `${Math.floor(m / 60)} ч ${m % 60} мин`; };

function cardsOf(d) {
  const f = d.feed || { going: [], done: [], failed: [] };
  const held = Array.isArray(d.held) ? d.held : [];
  const need = [
    ...held.map(h => ({ id: `held:${h.key}`, kind: "held", title: h.title, sub: `серия ${h.episode}`, log: [h.forced ? "Уйдёт в архив в ближайшую минуту" : `Ждёт серию ${h.waits_for}, чтобы порядок в теме не сбился`], key: h.forced ? "" : h.key })),
    ...f.failed.map(x => ({ ...x, bad: true, log: [x.text || "Причина не записана", `Сорвалось ${when(x.at)}`] })),
    ...d.problems.filter(p => !(held.length && /^Серий ждут/.test(p.text))).map(p => ({ id: `note:${p.text}`, kind: "note", title: p.text, tab: p.tab, bad: true, log: [] })),
  ];
  const going = f.going.map(x => ({
    ...x, title: x.title || (x.kind === "torrent" ? files(x.files || 0) : x.public_id), live: !x.wait,
    log: [x.since ? `Начато в ${time(x.since)}, идёт ${spent(x.since)}` : "", x.note, x.wait ? "Стоит в очереди" : ""].filter(Boolean),
  }));
  const done = f.done.map(x => ({
    ...x, title: x.title || x.public_id, ok: true, right: when(x.at),
    log: [{ reports: "Карточка лежит в теме своего тайтла", docs: `${files(x.files || 0)} в группе`, render: "Финал прикреплён к отчёту", a365: "Перевод отправлен на сайт", archive: "Видео лежит в теме тайтла" }[x.kind], new Date(x.at * 1000).toLocaleString("ru-RU", { day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" })].filter(Boolean),
  }));
  return { need, going, done };
}

const ring = p => `<span class="fb-ring" style="--p:${p}"><svg viewBox="0 0 34 34" aria-hidden="true"><circle cx="17" cy="17" r="14.5"/><circle class="fg" cx="17" cy="17" r="14.5" pathLength="100"/></svg><b>${Math.round(p)}</b></span>`;

function cardHtml(x) {
  const [label, tab, icon] = KIND[x.kind] || KIND.note;
  const to = x.tab || tab;
  return `<button type="button" class="fb-head" aria-expanded="false"><span class="fb-ic">${icon}</span><span class="fb-t"><b>${esc(big(x.title))}</b>${[x.sub, x.ok ? `${DONE[x.kind]}, ${x.right}` : label].filter(Boolean).map(t => `<small>${esc(t)}</small>`).join("")}</span>${Number.isFinite(x.pct) && !x.ok ? ring(x.pct) : ""}</button>
    <div class="fb-more"><div><ul>${x.log.map(t => `<li>${esc(t)}</li>`).join("")}</ul><div class="fb-ac">${x.key ? `<button type="button" class="btn primary" data-fb-free="${esc(x.key)}">Залить сейчас</button>` : ""}${x.public_id ? `<button type="button" class="btn" data-fb-report="${esc(x.public_id)}">Открыть отчёт</button>` : `<button type="button" class="btn" data-fb-go="${to}">${TAB_NAME[to]}</button>`}</div></div></div>`;
}

export function mountBoard(root, go) {
  let timer = 0;
  let busy = false;
  let drawn = false;
  const open = new Set();

  const paint = d => {
    if (!drawn) {
      root.innerHTML = `<div class="fb-wrap"><div class="fb">${LANES.map(([k, title]) => `<section class="fb-lane" data-lane="${k}"><header><h4>${title}</h4><em></em></header><div class="fb-list"></div><p class="fb-none"></p></section>`).join("")}</div></div>`;
    }
    const lanes = cardsOf(d);
    const board = root.querySelector(".fb");
    const old = new Map([...board.querySelectorAll(".fb-card")].map(el => [el.dataset.id, el]));
    const move = () => {
      for (const [k, , none] of LANES) {
        const lane = board.querySelector(`[data-lane="${k}"]`);
        const list = lane.querySelector(".fb-list");
        lanes[k].forEach((x, i) => {
          let el = old.get(x.id);
          old.delete(x.id);
          if (!el) { el = document.createElement("article"); el.className = "fb-card"; el.dataset.id = x.id; }
          const html = cardHtml(x);
          if (el.__html !== html) {
            el.__html = html;
            el.innerHTML = html;
            if (open.has(x.id)) { el.classList.add("open"); el.querySelector(".fb-head").setAttribute("aria-expanded", "true"); }
          }
          el.classList.toggle("live", !!x.live);
          el.classList.toggle("ok", !!x.ok);
          el.classList.toggle("bad", !!x.bad);
          if (list.children[i] !== el) list.insertBefore(el, list.children[i] || null);
        });
        lane.querySelector("em").textContent = lanes[k].length || "";
        lane.querySelector(".fb-none").textContent = lanes[k].length ? "" : none;
      }
      old.forEach(el => el.remove());
      const q = [[d.archive.queue - lanes.going.filter(x => x.kind === "archive").length, "серия", "серии", "серий"], [d.reports.queue, "отчёт", "отчёта", "отчётов"], [d.docs.queue, "файл", "файла", "файлов"]].filter(x => x[0] > 0).map(([n, ...f]) => `${n} ${plural(n, ...f)}`);
      const going = board.querySelector('[data-lane="going"] .fb-none');
      if (q.length) going.textContent = `${lanes.going.length ? "Ещё в очереди" : "В очереди"}: ${q.join(", ")}.`;
      const today = d.feed?.day || 0;
      board.querySelector('[data-lane="done"] em').textContent = today ? `${today} за сутки` : "";
    };
    if (drawn) flip(board, ".fb-card", el => el.dataset.id, move);
    else {
      move();
      if (!still()) board.querySelectorAll(".fb-card").forEach((el, i) => el.animate([{ opacity: 0, transform: "translateY(14px)" }, { opacity: 1, transform: "none" }], { duration: 300, delay: Math.min(i, 12) * 35, easing: "ease-out", fill: "backwards" }));
    }
    drawn = true;
  };

  const refresh = async () => {
    if (!root.isConnected) { clearInterval(timer); return; }
    if (busy || root.offsetParent === null || document.hidden) return;
    busy = true;
    try { paint(await apiGet("/automation/overview")); }
    catch (e) { if (!drawn) root.innerHTML = `<div class="bc-warn">Не удалось загрузить: ${esc(e.message)}</div>`; }
    finally { busy = false; }
  };

  root.addEventListener("click", async e => {
    const to = e.target.closest("[data-fb-go]");
    if (to) { go(to.dataset.fbGo); return; }
    const rep = e.target.closest("[data-fb-report]");
    if (rep) { openReportDetail(rep.dataset.fbReport); return; }
    const free = e.target.closest("[data-fb-free]");
    if (free) {
      free.disabled = true;
      try {
        await apiPost("/archive/hold/release", { key: free.dataset.fbFree });
        await pressDone(free, "Уходит", 900);
        await refresh();
      } catch (err) { toast(err.message, "error"); free.disabled = false; }
      return;
    }
    const head = e.target.closest(".fb-head");
    if (!head) return;
    const card = head.closest(".fb-card");
    const on = card.classList.toggle("open");
    head.setAttribute("aria-expanded", String(on));
    if (on) open.add(card.dataset.id); else open.delete(card.dataset.id);
  });
  refresh();
  timer = setInterval(refresh, POLL_MS);
  return refresh;
}
