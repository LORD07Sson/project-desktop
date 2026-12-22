import { invoke, listen, watchCommand } from "./tauri.js";
import { apiGet } from "./api.js";
import { state } from "./state.js";
import { esc } from "./utils.js";
import { still } from "./motion.js";
import { dueAt } from "./queue-plan.js";

const SHOW_DONE_MS = 2800;
const SHOW_DONE_OPEN_MS = 6000;
const DUE_WINDOW_MS = 3 * 3600_000;
const DUE_POLL_MS = 5 * 60_000;
const KEEP_RECENT = 5;
const HIDE_KEY = "project-island-hidden-due";

const svg = d => `<svg viewBox="0 0 20 20" aria-hidden="true">${d}</svg>`;
const ICONS = {
  down: svg('<path class="li-drop" d="M10 3.5v8M6.6 8.4 10 11.8l3.4-3.4"/><path d="M4 13.5v1.6c0 .8.6 1.4 1.4 1.4h9.2c.8 0 1.4-.6 1.4-1.4v-1.6"/>'),
  up: svg('<path class="li-lift" d="M10 12V4M6.6 7.2 10 3.8l3.4 3.4"/><path d="M4 13.5v1.6c0 .8.6 1.4 1.4 1.4h9.2c.8 0 1.4-.6 1.4-1.4v-1.6"/>'),
  tl: svg('<text class="li-a" x="10" y="14.6">A</text><text class="li-ya" x="10" y="14.6">Я</text>'),
  shield: svg('<path d="M10 2.8 15.8 5v4.4c0 3.6-2.3 6.3-5.8 7.8-3.5-1.5-5.8-4.2-5.8-7.8V5L10 2.8Z"/><path class="li-scan" d="M6.4 9.8h7.2"/>'),
  film: svg('<rect x="3.2" y="4.4" width="13.6" height="11.2" rx="2"/><path class="li-reel" d="M3.2 7.6h13.6M3.2 12.4h13.6" stroke-dasharray="1.7 1.7"/>'),
  wand: svg('<path class="li-star" d="M10 3.6c.7 3.6 2.8 5.7 6.4 6.4-3.6.7-5.7 2.8-6.4 6.4-.7-3.6-2.8-5.7-6.4-6.4 3.6-.7 5.7-2.8 6.4-6.4Z"/>'),
  tool: svg('<path d="M4 6.2h12M4 13.8h12"/><circle class="li-knob" cx="7.4" cy="6.2" r="1.9"/><circle class="li-knob b" cx="12.6" cy="13.8" r="1.9"/>'),
  clock: svg('<circle cx="10" cy="10" r="6.8"/><path class="li-hand" d="M10 10V5.8"/><path d="M10 10l2.6 1.8"/>'),
  done: svg('<path class="li-tick" pathLength="1" d="m4.8 10.4 3.4 3.4 7-7.4"/>'),
  fail: svg('<path d="M10 5v6.2M10 14.6v.1"/>'),
};

const acts = new Map();
const recent = [];
const jobs = new Map();
let panel = null;
let view = "";
let ticker = 0;
let seq = 0;

const box = () => document.getElementById("live-island");
const clock = ms => {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor(s / 60) % 60;
  return h ? `${h}:${String(m).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}` : `${m}:${String(s % 60).padStart(2, "0")}`;
};
const leftText = ms => { const m = Math.max(1, Math.ceil(ms / 60000)); return m >= 60 ? `${Math.floor(m / 60)} ч ${m % 60} мин` : `${m} мин`; };
const hasPct = a => Number.isFinite(a.pct);
const pctOf = a => (a.state === "done" ? 100 : a.due ? Math.max(0, Math.min(100, (a.due - Date.now()) / DUE_WINDOW_MS * 100)) : Math.max(0, Math.min(100, a.pct || 0)));
const toneOf = a => (a.state === "done" ? "ok" : a.state === "error" ? "bad" : a.due ? (a.due - Date.now() < 3600_000 ? "warn" : "calm") : a.state === "pause" || a.state === "wait" ? "calm" : "run");
const spinning = a => a.state === "run" && !a.due && !hasPct(a);
const iconOf = a => ICONS[a.state === "done" ? "done" : a.state === "error" ? "fail" : a.kind] || ICONS.tool;

function valueOf(a) {
  if (a.state === "done") return a.result || "Готово";
  if (a.state === "error") return "Не вышло";
  if (a.due) return leftText(a.due - Date.now());
  if (a.state === "pause") return "Пауза";
  if (a.state === "wait") return "Ждёт";
  return hasPct(a) ? `${Math.floor(a.pct)}%` : clock(Date.now() - a.at);
}

function ranked() {
  const rank = a => (a.state === "error" ? (Date.now() - a.endAt < 10_000 ? 0 : 3.5) : a.state === "done" ? 1 : a.due ? 5 : a.state === "run" ? 2 : a.state === "wait" ? 4 : 3);
  return [...acts.values()].sort((a, b) => rank(a) - rank(b) || a.n - b.n);
}

export function activity(d) {
  if (!d?.id) return;
  const old = acts.get(d.id);
  if (d.state === "gone") {
    if (old) { clearTimeout(old.timer); acts.delete(d.id); paint(); }
    return;
  }
  const next = { kind: "tool", title: "", note: "", state: "run", ...old, ...d, at: old?.at || Date.now(), n: old?.n || ++seq };
  if (d.state === "run" && (old?.state === "done" || old?.state === "error")) { next.at = Date.now(); next.result = ""; next.pct = d.pct; }
  if (d.state === "done" && d.note === undefined) next.note = "";
  clearTimeout(next.timer);
  if (next.state === "done" || next.state === "error") {
    if (old?.state !== next.state) {
      next.endAt = Date.now();
      recent.unshift({ id: next.id, kind: next.kind, title: next.title, ok: next.state === "done", text: next.state === "done" ? next.result || "Готово" : next.note, at: Date.now(), open: next.open, openText: next.openText });
      recent.length = Math.min(recent.length, KEEP_RECENT);
    }
    if (next.state === "done") next.timer = setTimeout(() => {
      if (acts.get(next.id) !== next) return;
      acts.delete(next.id);
      paint();
    }, next.open ? SHOW_DONE_OPEN_MS : SHOW_DONE_MS);
  }
  acts.set(next.id, next);
  paint();
}

const ringHtml = `<svg class="li-ring" viewBox="0 0 30 30" aria-hidden="true"><circle cx="15" cy="15" r="13.4"/><circle class="fg" cx="15" cy="15" r="13.4" pathLength="100"/></svg>`;

function dress(el, a) {
  el.dataset.tone = toneOf(a);
  el.dataset.state = a.state;
  el.classList.toggle("spin", spinning(a));
  el.style.setProperty("--p", pctOf(a).toFixed(1));
}

function seatTrace(pill, width) {
  const w = width - 2.5;
  const h = 27.5;
  const line = Math.max(0, w - h);
  pill.style.setProperty("--top", (line / 2 / (line * 2 + Math.PI * h) * 100).toFixed(2));
}

function paint() {
  const el = box();
  if (!el) return;
  const list = ranked();
  const main = list[0];
  if (!main) {
    if (!el.hidden && el.dataset.on) {
      delete el.dataset.on;
      closePanel();
      setTimeout(() => { if (!acts.size) { el.hidden = true; el.replaceChildren(); view = ""; } }, still() ? 0 : 260);
    }
    beat(false);
    return;
  }
  beat(true);
  if (!el.firstElementChild) {
    el.innerHTML = `<button type="button" class="li-pill" aria-haspopup="dialog" aria-expanded="false"><svg class="li-trace" aria-hidden="true"><rect/><rect class="fg" pathLength="100"/></svg><span class="li-ic"></span><span class="li-t"></span><span class="li-v"></span></button><span class="li-sats"></span>`;
    el.hidden = false;
  }
  const pill = el.querySelector(".li-pill");
  const now = `${main.id}|${main.state}|${main.title}`;
  const value = valueOf(main);
  const vEl = pill.querySelector(".li-v");
  if (now !== view || vEl.textContent.length !== value.length) {
    const from = view ? pill.offsetWidth : 30;
    if (now !== view) {
      const swap = iconOf(main);
      const ic = pill.querySelector(".li-ic");
      ic.innerHTML = swap;
      pill.querySelector(".li-t").textContent = main.title;
      pill.title = [main.title, main.note].filter(Boolean).join(" · ");
      if (!still()) ic.animate([{ transform: "scale(.4) rotate(-30deg)", opacity: 0, filter: "blur(4px)" }, { transform: "none", opacity: 1, filter: "blur(0)" }], { duration: 320, easing: "cubic-bezier(.3,1.5,.5,1)" });
    }
    vEl.textContent = value;
    const to = pill.offsetWidth;
    if (Math.abs(to - from) > 3 && !still()) pill.animate([{ width: `${from}px` }, { width: `${to}px` }], { duration: 420, easing: "cubic-bezier(.3,1.25,.4,1)" });
    seatTrace(pill, to);
    view = now;
  } else vEl.textContent = value;
  dress(pill, main);
  const sats = el.querySelector(".li-sats");
  const rest = list.slice(1, 3);
  [...sats.children].forEach(s => { if (s.dataset.id && !rest.some(a => a.id === s.dataset.id)) s.remove(); });
  rest.forEach((a, i) => {
    let s = [...sats.children].find(x => x.dataset.id === a.id);
    if (!s) {
      s = document.createElement("button");
      s.type = "button";
      s.className = "li-sat";
      s.dataset.id = a.id;
      s.innerHTML = `${ringHtml}<span class="li-ic"></span>`;
    }
    if (sats.children[i] !== s) sats.insertBefore(s, sats.children[i] || null);
    if (s.dataset.face !== `${a.kind}${a.state}`) { s.dataset.face = `${a.kind}${a.state}`; s.querySelector(".li-ic").innerHTML = iconOf(a); }
    s.title = `${a.title} · ${valueOf(a)}`;
    s.setAttribute("aria-label", s.title);
    dress(s, a);
  });
  let more = sats.querySelector(".li-more");
  if (list.length > 3) {
    if (!more) { more = document.createElement("button"); more.type = "button"; more.className = "li-more"; }
    sats.append(more);
    more.textContent = `+${list.length - 3}`;
  } else more?.remove();
  if (!el.dataset.on) requestAnimationFrame(() => { if (acts.size) el.dataset.on = "1"; });
  if (panel) paintPanel();
}

function beat(on) {
  if (on && !ticker) ticker = setInterval(() => {
    for (const a of acts.values()) if (a.due && a.due < Date.now()) acts.delete(a.id);
    if (!document.hidden) paint();
  }, 1000);
  if (!on && ticker) { clearInterval(ticker); ticker = 0; }
}

const rowFace = a => `
  <span class="li-disc">${ringHtml}<span class="li-ic">${iconOf(a)}</span></span>
  <span class="li-row-t"><b>${esc(a.title)}</b><span></span></span>
  <span class="li-row-v"></span>
  <span class="li-row-ac">${a.open ? `<button type="button" data-li-open>${esc(a.openText || "Открыть")}</button>` : ""}${a.pause && (a.state === "run" || a.state === "pause") ? `<button type="button" data-li-pause>${a.state === "pause" ? "Продолжить" : "Пауза"}</button>` : ""}${a.stop && a.state !== "done" && a.state !== "error" ? `<button type="button" data-li-stop>${esc(a.stopText || "Остановить")}</button>` : ""}${a.state === "error" ? `<button type="button" data-li-hide>Скрыть</button>` : ""}</span>`;

const agoText = at => { const m = Math.round((Date.now() - at) / 60000); return m < 1 ? "только что" : m < 60 ? `${m} мин назад` : `${Math.floor(m / 60)} ч назад`; };

function paintPanel() {
  const live = panel.querySelector(".li-live");
  const list = ranked();
  [...live.children].forEach(r => { if (!acts.has(r.dataset.id)) r.remove(); });
  list.forEach((a, i) => {
    let r = [...live.children].find(x => x.dataset.id === a.id);
    if (!r) { r = document.createElement("div"); r.className = "li-row"; r.dataset.id = a.id; }
    if (live.children[i] !== r) live.insertBefore(r, live.children[i] || null);
    const face = `${a.kind}|${a.state}|${a.title}|${!!a.open}|${!!a.stop}|${a.openText || ""}`;
    if (r.dataset.face !== face) { r.dataset.face = face; r.innerHTML = rowFace(a); }
    r.querySelector(".li-row-t span").textContent = a.due ? `Сдать до ${new Date(a.due).toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" })}` : a.note || (a.state === "run" ? `Идёт ${clock(Date.now() - a.at)}` : "");
    r.querySelector(".li-row-v").textContent = valueOf(a);
    dress(r, a);
  });
  const past = recent.filter(r => !acts.has(r.id));
  const key = past.map(r => `${r.id}${r.at}${agoText(r.at)}`).join();
  const old = panel.querySelector(".li-past");
  if (old.dataset.key === key) return;
  old.dataset.key = key;
  old.innerHTML = past.length ? `<h5>Недавно</h5>${past.map(r => `<div class="li-was${r.ok ? "" : " bad"}"><span class="li-ic">${ICONS[r.ok ? "done" : "fail"]}</span><span><b>${esc(r.title)}</b><small>${esc([r.text, agoText(r.at)].filter(Boolean).join(" · "))}</small></span>${r.open ? `<button type="button" data-li-was="${esc(r.id)}">${esc(r.openText || "Открыть")}</button>` : ""}</div>`).join("")}` : "";
}

function openPanel() {
  const el = box();
  const pill = el.querySelector(".li-pill");
  panel = document.createElement("div");
  panel.className = "li-panel";
  panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-label", "Что сейчас идёт");
  panel.innerHTML = `<div class="li-live"></div><div class="li-past"></div>`;
  el.append(panel);
  paintPanel();
  const at = el.getBoundingClientRect();
  const width = panel.offsetWidth;
  const left = Math.max(12, Math.min(window.innerWidth - width - 12, at.left + pill.offsetWidth / 2 - width / 2));
  panel.style.left = `${left - at.left}px`;
  pill.setAttribute("aria-expanded", "true");
  if (!still()) {
    const x = at.left - left;
    const cut = `inset(0 ${Math.max(0, width - x - pill.offsetWidth)}px calc(100% - 30px) ${Math.max(0, x)}px round 15px)`;
    panel.animate([{ clipPath: cut, transform: "translateY(-34px)", opacity: .3 }, { clipPath: "inset(0 0 0 0 round 20px)", transform: "none", opacity: 1 }], { duration: 380, easing: "cubic-bezier(.25,1.15,.35,1)" });
    panel.querySelectorAll(".li-row, .li-was, h5").forEach((r, i) => r.animate([{ opacity: 0, transform: "translateY(10px)", filter: "blur(4px)" }, { opacity: 1, transform: "none", filter: "blur(0)" }], { duration: 260, delay: 90 + i * 35, easing: "ease-out", fill: "backwards" }));
  }
}

function closePanel() {
  if (!panel) return;
  const old = panel;
  panel = null;
  box()?.querySelector(".li-pill")?.setAttribute("aria-expanded", "false");
  if (still()) { old.remove(); return; }
  old.animate([{ opacity: 1, transform: "none" }, { opacity: 0, transform: "translateY(-12px) scale(.97)" }], { duration: 150, easing: "ease-in" }).finished.then(() => old.remove(), () => old.remove());
}

const settingsAt = go => () => { document.getElementById("open-settings")?.click(); setTimeout(() => document.querySelector(`.overlay [data-st-go="${go}"]`)?.click(), 60); };
const MEDIA = { mt_transcode_media: "Конвертация видео", mt_extract_audio: "Извлекаю звук", mt_concat_media: "Склейка файлов", mt_mux_media: "Сборка контейнера", mt_dub_audio: "Замена дорожки", mt_make_gif: "Делаю GIF", mt_extract_frames: "Достаю кадры", mt_change_speed: "Меняю скорость", mt_burn_subtitles: "Вшиваю субтитры", mt_extract_subtitles: "Достаю субтитры" };
const JOBS = {
  av_scan: { kind: "shield", title: a => ({ full: "Полная проверка", custom: "Проверка папки" })[a?.mode] || "Быстрая проверка", stop: "av_cancel", open: settingsAt("st-av"), result: r => (r?.cancelled ? "Остановлена" : r?.detections?.length ? `Найдено: ${r.detections.length}` : "Угроз нет") },
  local_render_run: { kind: "film", title: a => `Сборка ${a?.plan?.public_id || ""}`.trim(), stop: "local_render_cancel" },
  local_render_upload: { kind: "up", title: a => `Отправка ${a?.publicId || ""}`.trim() },
  upscale_image: { kind: "wand", title: () => "Улучшаю картинку" },
};
for (const cmd in MEDIA) JOBS[cmd] = { kind: "tool", title: () => MEDIA[cmd], stop: "mt_cancel" };

function watchJobs() {
  for (const cmd in JOBS) {
    const job = JOBS[cmd];
    watchCommand(cmd, (run, args) => {
      const id = `job:${cmd}`;
      jobs.set(cmd, id);
      activity({ id, kind: job.kind, title: job.title(args), note: "", pct: undefined, state: "run", open: job.open, stop: job.stop ? () => invoke(job.stop).catch(() => {}) : null });
      const end = d => { jobs.delete(cmd); activity({ id, ...d }); };
      run.then(r => end({ state: "done", result: job.result?.(r) }), e => end(/отмен|cancel|остановл/i.test(String(e)) ? { state: "gone" } : { state: "error", note: String(e).slice(0, 160) }));
    });
  }
  const on = (event, cmds, read) => listen(event, ev => {
    const cmd = cmds.find(c => jobs.has(c));
    if (cmd) activity({ id: jobs.get(cmd), ...read(ev.payload || {}) });
  }).catch(() => {});
  const share = p => ({ pct: Number(p.fraction) * 100, note: p.label || "" });
  on("av-progress", ["av_scan"], p => ({ note: `${p.stage || "Проверяю"} · ${Number(p.scanned || 0).toLocaleString("ru-RU")} файлов${p.found ? ` · найдено ${p.found}` : ""}` }));
  on("localrender-progress", ["local_render_run"], share);
  on("upscale-progress", ["upscale_image"], share);
  on("mediatool-progress", Object.keys(MEDIA), share);
}

const hiddenDue = () => { try { return JSON.parse(sessionStorage.getItem(HIDE_KEY) || "[]"); } catch (_) { return []; } };

async function lookDeadlines() {
  if (!state.token || document.hidden) return;
  let list;
  try { list = (await apiGet("/me/reminders"))?.deadlines; } catch (_) { return; }
  if (!Array.isArray(list)) return;
  const hidden = hiddenDue();
  const soon = list.map(r => ({ r, at: dueAt(r.deadline) })).filter(x => x.at && x.at > Date.now() && x.at - Date.now() < DUE_WINDOW_MS && !hidden.includes(x.r.public_id)).sort((a, b) => a.at - b.at)[0];
  for (const a of [...acts.values()]) if (a.due && a.id !== `due:${soon?.r.public_id}`) activity({ id: a.id, state: "gone" });
  if (!soon) return;
  const { r, at } = soon;
  activity({
    id: `due:${r.public_id}`, kind: "clock", title: r.title || r.public_id, due: at, state: "run", stopText: "Скрыть",
    open: () => import("./report-detail.js").then(m => m.openReportDetail(r.public_id)),
    stop: () => { sessionStorage.setItem(HIDE_KEY, JSON.stringify([...hiddenDue(), r.public_id])); activity({ id: `due:${r.public_id}`, state: "gone" }); },
  });
}

export function initLiveIsland() {
  const el = box();
  if (!el || el.dataset.wired === "1") return;
  el.dataset.wired = "1";
  el.addEventListener("click", e => {
    const row = e.target.closest(".li-row");
    const act = row && acts.get(row.dataset.id);
    if (e.target.closest("[data-li-open]")) { closePanel(); act?.open?.(); return; }
    if (e.target.closest("[data-li-stop]")) { e.target.closest("button").disabled = true; act?.stop?.(); return; }
    if (e.target.closest("[data-li-pause]")) { act?.pause?.(); return; }
    if (e.target.closest("[data-li-hide]")) { activity({ id: row.dataset.id, state: "gone" }); return; }
    const was = e.target.closest("[data-li-was]");
    if (was) { closePanel(); recent.find(r => r.id === was.dataset.liWas)?.open?.(); return; }
    if (e.target.closest(".li-panel")) return;
    if (panel) closePanel(); else openPanel();
  });
  document.addEventListener("pointerdown", e => { if (panel && !el.contains(e.target)) closePanel(); }, true);
  document.addEventListener("keydown", e => {
    if (e.key !== "Escape" || !panel) return;
    e.stopPropagation();
    closePanel();
    el.querySelector(".li-pill")?.focus();
  }, true);
  window.addEventListener("resize", () => { const pill = el.querySelector(".li-pill"); if (pill) seatTrace(pill, pill.offsetWidth); });
  document.addEventListener("app:activity", e => activity(e.detail));
  watchJobs();
  setTimeout(lookDeadlines, 4000);
  setInterval(lookDeadlines, DUE_POLL_MS);
}
