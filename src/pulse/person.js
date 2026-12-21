import { renderNetSections } from "./telemetry-view.js";

export const esc = s => String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
export const fmtDur = s => (s >= 3600 ? `${(s / 3600).toFixed(1).replace(".", ",")} ч` : s >= 60 ? `${Math.round(s / 60)} мин` : `${s} с`);
export const toDate = at => new Date(String(at).replace(" ", "T") + "Z");
export const ago = at => {
  if (!at) return "";
  const d = toDate(at), m = Math.round((Date.now() - d.getTime()) / 60000);
  return Number.isNaN(m) ? "" : m < 1 ? "только что" : m < 60 ? `${m} мин назад` : m < 1440 ? `${Math.round(m / 60)} ч назад` : d.toLocaleDateString("ru-RU", { day: "numeric", month: "short" });
};
export const words = (n, one, few, many) => { const a = n % 10, b = n % 100; return a === 1 && b !== 11 ? one : a >= 2 && a <= 4 && (b < 12 || b > 14) ? few : many; };
const hue = name => { let h = 0; for (const c of String(name)) h = (h * 31 + c.codePointAt(0)) % 360; return h; };
export const dayFrom = today => i => { const d = /^\d{4}-\d{2}-\d{2}$/.test(String(today || "")) ? new Date(`${today}T12:00:00`) : new Date(); d.setHours(12, 0, 0, 0); d.setDate(d.getDate() - (13 - i)); return d; };
const plain = s => String(s).replace(/^[^\p{L}\p{N}]+/u, "").replace(/\s*\((desktop|десктоп)\)/gi, "").replace(/^Пайплайн: сдал\(а\)/, "Часть сдана").replace(/^Пайплайн: (.)/, (_, c) => c.toUpperCase()).replace("сдал(а)", "сдано");
const tally = list => {
  const sum = new Map();
  for (const a of list || []) { const label = plain(a.label); sum.set(label, (sum.get(label) || 0) + a.count); }
  return [...sum].map(([label, value]) => ({ label, value })).sort((a, b) => b.value - a.value);
};

export function avatar(p, name, size = "", ring = "") {
  const img = p && p.avatar ? `<img src="${esc(p.avatar)}" alt="" loading="lazy">` : "";
  return `<span class="tm-av ${size} ${ring}" style="--h:${hue(name)}" title="${esc(name)}">${esc((String(name).trim()[0] || "?").toUpperCase())}${img}</span>`;
}

function cleanText(text) {
  const m = /^нажал в разделе «([^»]+)»: (.+)$/.exec(text);
  if (m && /^win-/.test(m[2])) return null;
  return text;
}
const SESSION_GAP = 20 * 60000;
export function sessions(list) {
  const out = [];
  for (const r of list) {
    const text = cleanText(String(r.text || ""));
    if (!text) continue;
    const t = toDate(r.at).getTime();
    const last = out.find(s => s.who === r.who && s.from - t < SESSION_GAP && s.from >= t);
    const s = last || { who: r.who, to: t, from: t, at: r.at, places: [], other: [], n: 0 };
    if (!last) out.push(s);
    s.from = Math.min(s.from, t); s.n++;
    const place = /«([^»]+)»/.exec(text);
    if (place && /^(был на экране|действие в разделе|нажал в разделе)/.test(text)) {
      if (s.places[0] !== place[1]) s.places.unshift(place[1]);
    } else if (!s.other.includes(text)) s.other.unshift(text);
  }
  return out.sort((a, b) => b.to - a.to);
}

export function sessionBody(s) {
  const places = s.places.slice(-6), hidden = s.places.length - places.length;
  return `${places.length ? `<div class="tm-path">${hidden ? `<em>ещё ${hidden}</em><i aria-hidden="true">→</i>` : ""}${places.map(x => `<span>${esc(x)}</span>`).join('<i aria-hidden="true">→</i>')}</div>` : ""}
    ${s.other.slice(0, 3).map(t => `<div class="tm-s-x">${esc(t)}</div>`).join("")}`;
}
export function sessionMeta(s) {
  const dur = Math.round((s.to - s.from) / 60000);
  return `${esc(ago(s.at))}${dur >= 2 ? ` · ${dur} мин` : ""} · ${s.n} ${words(s.n, "действие", "действия", "действий")}`;
}

export const dueText = d => d >= 99 ? "без срока" : d < 0 ? `просрочено на ${-d} дн` : d === 0 ? "срок сегодня" : d === 1 ? "срок завтра" : `ещё ${d} дн`;

export function turnTest(data, name) {
  const p = ((data.team && data.team.people) || []).find(x => x.name === name), tg = p && p.tg;
  return e => Array.isArray(e.turn) ? tg != null && e.turn.includes(tg) : Array.isArray(e.owe) ? e.owe.includes(name) : (e.who || []).some(x => (x.n || x) === name);
}
export function personSeries(data, name) {
  const wait = [], later = [], rest = [], isTurn = turnTest(data, name);
  for (const t of data.titles || []) for (const e of t.eps || []) {
    if (e.stage >= 4) continue;
    if (isTurn(e)) wait.push({ t, e });
    else if (Array.isArray(e.owe) && e.owe.includes(name)) later.push({ t, e });
    else if ((e.who || []).includes(name)) rest.push({ t, e });
  }
  const order = (a, b) => a.e.days - b.e.days || a.t.name.localeCompare(b.t.name, "ru") || a.e.ep - b.e.ep;
  return { wait: wait.sort(order), later: later.sort(order), rest: rest.sort(order) };
}
export function personWork(data, name) {
  const p = ((data.team && data.team.people) || []).find(x => x.name === name);
  if (p && p.work) return p.work;
  const { wait } = personSeries(data, name);
  const perf = ((data.analytics && data.analytics.performers) || []).find(x => x.name === name);
  return { waiting: wait.length, overdue: wait.filter(x => x.e.days < 0).length, done: (perf && perf.completed) || 0, paused: null };
}

export function rankBars(items, note) {
  const mx = Math.max(1, ...items.map(x => x.value));
  return `<div class="pc-rank">${items.map(x => `<div><span title="${esc(x.label)}">${esc(x.label)}</span><i style="--w:${Math.max(3, Math.round(x.value / mx * 100))}%"></i><em>${esc(note(x))}</em></div>`).join("")}</div>`;
}
export function dayChart(days, dayAt) {
  const mx = Math.max(1, ...days);
  const lbl = i => dayAt(i).toLocaleDateString("ru-RU", { day: "numeric", month: "short" });
  return `<div class="pc-days">${days.map((c, i) => `<i class="${c ? "" : "z"}" style="--v:${c ? Math.max(8, Math.round(c / mx * 100)) : 4}%" title="${esc(`${i === 13 ? "сегодня" : lbl(i)} · ${c} ${words(c, "действие", "действия", "действий")}`)}"></i>`).join("")}</div>
    <div class="pc-days-x"><span>${esc(lbl(0))}</span><span>${esc(lbl(7))}</span><span>сегодня</span></div>`;
}

const fold = (title, meta, body, open = false) => body ? `<details class="pc-fold"${open ? " open" : ""}><summary><b>${esc(title)}</b><small>${esc(meta)}</small></summary><div>${body}</div></details>` : "";
const section = (title, meta, body) => `<section class="pc-sec"><h4>${esc(title)}${meta ? `<small>${esc(meta)}</small>` : ""}</h4>${body}</section>`;
const seriesRow = ({ t, e }, late, note = "сдано") => `<button type="button" class="pc-ep${late && e.days < 0 ? " late" : ""}" data-open="${esc(e.public_id)}"><span><b>${esc(t.name)}</b><small>${e.ep ? `${e.ep} серия · ` : ""}${esc(e.stageName || "")}</small></span><em>${esc(late ? dueText(e.days) : note)}</em></button>`;
const SHOW = 5;
const serverFault = g => {
  const m = g.kind === "api" && /^Ошибка (502|503|504)$/.exec(String(g.message).trim());
  return !m ? "" : m[1] === "504" ? "Сервер не успел ответить" : "Сервер перезапускался или был недоступен";
};

export function personCard(data, name, { nav = "", version = "" } = {}) {
  const p = ((data.team && data.team.people) || []).find(x => x.name === name) || { name, roles: [] };
  const pi = (data.algo && data.algo.persons && data.algo.persons[name]) || {};
  const owner = !!data.workmap;
  const stages = data.stages || [];
  const { wait, later, rest } = personSeries(data, name);
  for (const x of [...wait, ...later, ...rest]) x.e = { ...x.e, stageName: stages[x.e.stage] };
  const w = personWork(data, name);
  const days = pi.days14 && pi.days14.length === 14 && pi.days14.some(Boolean) ? pi.days14 : null;
  const week = days ? days.slice(7).reduce((a, b) => a + b, 0) : 0;
  const tools = (pi.tools || []).filter(t => t.count > 0).sort((a, b) => b.count - a.count).map(t => ({ label: t.label, value: t.count, seconds: t.seconds }));
  const toolNote = x => `${x.value.toLocaleString("ru-RU")}${x.seconds >= 60 ? ` · ${fmtDur(x.seconds)}` : ""}`;
  const feed = (data.workmap && data.workmap.recent) || (data.algo && data.algo.feed) || [];
  const mine = sessions(feed.filter(r => r.who === name)).slice(0, 10);
  const sess = list => list.map(s => `<div class="pc-sess"><small>${sessionMeta(s)}</small>${sessionBody(s)}</div>`).join("");
  const errs = ((data.errors && data.errors.groups) || []).map(g => ({ ...g, cases: (g.cases || []).filter(c => c.who === name) })).filter(g => g.cases.length);
  const net = pi.net, netBad = net && (!net.server_ok || net.dns_ok === false);
  const deeds = tally(pi.actions), moves = tally(pi.stages);
  const deedsN = deeds.reduce((a, x) => a + x.value, 0);
  const watch = (pi.watch || []).map(x => ({ label: x.title, value: x.seconds }));
  const votes = data.team && data.team.votes;
  const likes = votes ? votes.titles.filter(t => t.likes.includes(name)).map(t => t.name) : [], dis = votes ? votes.titles.filter(t => t.dislikes.includes(name)).map(t => t.name) : [];
  const state = p.online ? `<em class="on">в сети</em>` : p.last_at ? esc(ago(p.last_at)) : p.tg ? "ещё не заходит в приложение" : "";

  return `<header class="pc-h">${avatar(p, name, "lg", p.online ? "is-on" : "")}<div><h3>${esc(name)}</h3><small>${[esc((p.roles || []).join(" · ")), state].filter(Boolean).join(" · ")}</small></div>
      ${nav}<button type="button" class="pd-x" data-pc-close aria-label="Закрыть">×</button></header>
    <div class="pc-body">
      <div class="pc-work"><div><b>${w.waiting}</b><span>${words(w.waiting, "серия ждёт", "серии ждут", "серий ждёт")}</span></div><div class="${w.overdue ? "bad" : ""}"><b>${w.overdue}</b><span>просрочено</span></div><div><b>${w.done}</b><span>закрыто за месяц</span></div></div>
      ${w.paused ? `<p class="pc-pause">На паузе до ${esc(new Date(`${w.paused}T12:00:00`).toLocaleDateString("ru-RU", { day: "numeric", month: "long" }))}</p>` : ""}
      ${wait.length ? section("Ждут сдачи", wait.length > SHOW ? `${SHOW} из ${wait.length}` : "", `<div class="pc-eps">${wait.slice(0, SHOW).map(x => seriesRow(x, true)).join("")}</div>${wait.length > SHOW ? `<details class="pc-more"><summary>Показать ещё ${wait.length - SHOW}</summary><div class="pc-eps">${wait.slice(SHOW).map(x => seriesRow(x, true)).join("")}</div></details>` : ""}`) : ""}
      <div class="pc-folds">
      ${fold("Очередь ещё не дошла", `${later.length} ${words(later.length, "серия", "серии", "серий")}`, later.length ? `<div class="pc-eps">${later.map(x => seriesRow(x, false, "позже")).join("")}</div>` : "")}
      ${fold("Своя часть сдана", `${rest.length} ${words(rest.length, "серия ждёт", "серии ждут", "серий ждёт")} других`, rest.length ? `<div class="pc-eps">${rest.map(x => seriesRow(x, false)).join("")}</div>` : "")}
      </div>
      ${days ? section("Активность в программе", `${week.toLocaleString("ru-RU")} за 7 дней`, dayChart(days, dayFrom(data.today))) : ""}
      ${tools.length ? section("Разделы", "за 30 дней", `${rankBars(tools.slice(0, 5), toolNote)}${tools.length > 5 ? `<details class="pc-more"><summary>Показать ещё ${tools.length - 5}</summary>${rankBars(tools.slice(5), toolNote)}</details>` : ""}`) : ""}
      ${!days && !tools.length ? `<p class="pc-none">${owner ? "Учёт использования программы выключен, поэтому активности здесь нет." : "Активность в программе видит только владелец."}</p>` : ""}
      ${errs.length ? section("Ошибки за сутки", String(errs.reduce((s, g) => s + g.cases.length, 0)), errs.slice(0, 6).map(g => {
        const last = g.cases[0] || {}, fault = serverFault(g), cls = fault ? "srv" : g.kind === "api" ? "warn" : "bad";
        return `<div class="pc-err ${cls}"><b>${esc(fault || g.message)}</b><small>${g.cases.length > 1 ? `×${g.cases.length} · ` : ""}${esc(ago(last.at))}${last.screen ? ` · ${esc(last.screen)}` : ""}</small>${last.detail ? `<details class="pc-more"><summary>Подробнее</summary><p>${esc(last.detail)}</p></details>` : ""}</div>`;
      }).join("")) : ""}
      <div class="pc-folds">
      ${fold("Последние сессии", mine.length ? ago(mine[0].at) : "", mine.length ? sess(mine) : "")}
      ${fold("Действия с сериями", String(deedsN || ""), deeds.length || moves.length ? `${deeds.length ? rankBars(deeds, x => String(x.value)) : ""}${moves.length ? `<h4>На какие этапы переводились серии</h4>${rankBars(moves, x => String(x.value))}` : ""}` : "")}
      ${fold("Просмотр аниме", fmtDur(pi.watch_s || watch.reduce((a, x) => a + x.value, 0)), watch.length ? rankBars(watch, x => fmtDur(x.value)) : "")}
      ${votes && !likes.length && !dis.length ? `<div class="pc-line"><b>Голос за сезон</b><small>${p.voted ? "есть" : "пока нет"}</small></div>` : votes ? fold("Голос за сезон", `за ${likes.length}${dis.length ? `, против ${dis.length}` : ""}`, `<ul class="pc-votes">${likes.map(n => `<li class="up">${esc(n)}</li>`).join("")}${dis.map(n => `<li class="dn">${esc(n)}</li>`).join("")}</ul>`) : ""}
      ${fold("Связь и сборка", netBad ? "есть проблемы" : "в порядке", net ? renderNetSections(net, ago) : "", netBad)}
      </div>
      ${version ? `<p class="pc-ver">${version}</p>` : ""}
    </div>`;
}
