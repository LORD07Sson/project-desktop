
import { apiGet, avatarUrl } from "./api.js";
import { esc } from "./utils.js";
import { state } from "./state.js";
import { openReportDetail } from "./report-detail.js";

let frame = null;
let listening = false;
let pending = null;

function onMessage(ev) {
  if (!frame || ev.source !== frame.contentWindow || ev.origin !== window.location.origin) return;
  const msg = ev.data;
  if (!msg || msg.source !== "pulse") return;
  if (msg.type === "ready") deliver();
  else if (msg.type === "open-report" && /^[\w-]{1,40}$/.test(String(msg.public_id || ""))) openReportDetail(String(msg.public_id));
}

const THEME_VARS = ["--bg", "--bg-2", "--bg-glow-1", "--bg-glow-2", "--surface", "--surface-2", "--surface-3", "--line", "--ink", "--ink-soft", "--ink-dim",
  "--fire", "--ember", "--gold", "--on-accent", "--fire-rgb", "--gold-rgb", "--glow-rgb"];
function currentTheme() {
  const cs = getComputedStyle(document.documentElement), vars = {};
  for (const name of THEME_VARS) { const v = cs.getPropertyValue(name).trim(); if (v) vars[name] = v; }
  return { vars, light: document.documentElement.dataset.theme === "light" };
}

function deliver() {
  if (!frame || !pending) return;
  const target = frame;
  pending.then(
    data => { if (target.isConnected && target.contentWindow) target.contentWindow.postMessage({ source: "app", type: "pulse-data", data, theme: currentTheme() }, window.location.origin); },
    err => { if (target.isConnected && target.contentWindow) target.contentWindow.postMessage({ source: "app", type: "pulse-error", text: `Не удалось загрузить данные: ${(err && err.message) || err}`, theme: currentTheme() }, window.location.origin); },
  );
}

async function collect() {
  const [pulse, project, trend, workmap, errors, team] = await Promise.all([
    apiGet("/pulse"),
    apiGet("/analytics/project").catch(() => null),
    apiGet("/trend").catch(() => null),
    state.isOwner ? apiGet("/analytics/work-map", { days: 30 }).catch(() => null) : Promise.resolve(null),
    state.isOwner ? apiGet("/analytics/errors", { days: 1 }).catch(() => null) : Promise.resolve(null),
    apiGet("/team").catch(() => null),
  ]);
  const crew = new Map(((team && team.users) || []).map(u => [String(u.telegram_id), u]));
  for (const p of (pulse.team && pulse.team.people) || []) {
    p.avatar = p.tg ? avatarUrl(p.tg) : null;
    const u = crew.get(String(p.tg));
    if (u && u.waiting != null) p.work = { waiting: u.waiting || 0, overdue: u.waiting_overdue || 0, done: u.completed_month || 0, paused: u.paused_until || null };
  }
  return {
    ...pulse,
    analytics: project ? {
      metrics: {
        completed_30d: project.completed_30d, completed_prior_30d: project.completed_prior_30d, avg_turnaround_days: project.avg_turnaround_days,
        overdue_now: project.overdue_now, on_time_rate: project.on_time_rate,
      },
      workload: project.workload || [], performers: team ? (team.users || []).map(u => ({ name: u.name, completed: u.completed_month || 0 })) : project.performers || [], trend,
    } : null,
    workmap,
    errors,
  };
}

export function mountPulse(root) {
  if (!root) return;
  if (!listening) { window.addEventListener("message", onMessage); listening = true; }
  root.innerHTML = `<iframe class="pulse-frame" title="${esc("Аналитика — пульс студии")}" src="pulse.html"></iframe>`;
  frame = root.querySelector("iframe");
  pending = collect();
  pending.catch(() => { });
}
