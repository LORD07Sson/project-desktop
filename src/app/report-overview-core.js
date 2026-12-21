import { AUDIO_RE } from "./media-formats.js";

export const VIDEO_NAME_RE = /\.(mkv|mp4|mov|avi|webm|m4v|ts)$/i;
const SUBS_RE = /\.(ass|ssa|srt)$/i;

export const isFinalFile = f => !!f.is_final || /_final\./i.test(f.file_name || "");
export const isVideoFile = f => f.file_type === "video" || VIDEO_NAME_RE.test(f.file_name || "");
const isAudioFile = f => AUDIO_RE.test(f.file_type || "") || AUDIO_RE.test(f.file_name || "");
const isSubsFile = f => SUBS_RE.test(f.file_name || "");

export function classifyFiles(list) {
  const files = list || [];
  const hasFinal = files.some(isFinalFile);
  return {
    total: files.length,
    audio: files.filter(isAudioFile).length,
    video: files.filter(isVideoFile).length,
    subs: files.filter(isSubsFile).length,
    hasFinal,
    hasVideo: hasFinal || files.some(isVideoFile),
    hasSubs: files.some(isSubsFile),
    hasAudio: files.some(isAudioFile),
  };
}

export function pluralFiles(n) {
  const m10 = n % 10, m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return "файл";
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return "файла";
  return "файлов";
}

export function pipelineCounts(pipeline) {
  const pipe = pipeline || [];
  const done = pipe.filter(s => s.done || s.submitted_at).length;
  return { done, total: pipe.length };
}

const STAGE_NAMES = ["озвучка", "видео", "финал", "выпуск"];

export function overallProgress({ files, pipeline, status }) {
  const c = classifyFiles(files);
  const { done, total } = pipelineCounts(pipeline);
  const voice = total ? done / total : (c.hasAudio || c.hasSubs ? 1 : 0);
  const stages = [voice, c.hasVideo ? 1 : 0, c.hasFinal ? 1 : 0, status === "completed" ? 1 : 0];
  const sum = stages.reduce((a, b) => a + b, 0);
  const cur = stages.findIndex(x => x < 1);
  return { percent: Math.round(sum / stages.length * 100), passed: stages.filter(x => x >= 1).length, total: stages.length,
    current: cur === -1 ? null : { n: cur + 1, name: STAGE_NAMES[cur] } };
}

export function deadlineKpi(deadline, { status = "", overdue = false, now = new Date() } = {}) {
  if (!deadline) return { label: "без срока", date: "", tone: "none" };
  const s = String(deadline);
  const dateKey = s.slice(0, 10);
  const time = s.match(/[ T](\d{2}:\d{2})/);
  const date = `${dateKey.slice(8, 10)}.${dateKey.slice(5, 7)}${time ? ` · ${time[1]} МСК` : ""}`;
  if (status === "completed") return { label: "выполнено", date, tone: "none" };
  if (status === "cancelled") return { label: "отменено", date, tone: "none" };
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Moscow", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(now);
  const part = k => parts.find(p => p.type === k)?.value || "00";
  const today = Date.parse(`${part("year")}-${part("month")}-${part("day")}T00:00:00Z`);
  const days = Math.round((Date.parse(`${dateKey}T00:00:00Z`) - today) / 86400000);
  const dueAt = time ? Date.parse(`${dateKey}T${time[1]}:00+03:00`) : Date.parse(`${dateKey}T23:59:59+03:00`);
  const lateDays = time ? Math.floor((now.getTime() - dueAt) / 86400000) : -days;
  if (overdue) return { label: lateDays > 0 ? `просрочено ${lateDays} дн.` : "просрочено", date, tone: "bad" };
  if (days === 0) return { label: "сегодня", date, tone: "soon" };
  if (days === 1) return { label: "завтра", date, tone: "soon" };
  return { label: `через ${days} дн.`, date, tone: days <= 3 ? "soon" : "ok" };
}

export function overviewKpis({ files, pipeline, status, deadline, overdue = false, now = new Date(), nameOf = s => s.user_name || "", rawSubs = 0 }) {
  const c = classifyFiles(files);
  const subsLabel = c.subs ? `${c.subs} субт.` : rawSubs ? `${rawSubs} субт. в равках` : "субтитров нет";
  const other = c.total - c.audio - c.subs - c.video;
  const { done, total } = pipelineCounts(pipeline);
  const prog = overallProgress({ files, pipeline, status });
  const due = deadlineKpi(deadline, { status, overdue, now });
  const waiting = [...new Set((pipeline || []).filter(s => !(s.done || s.submitted_at)).map(nameOf).filter(Boolean))];
  const voiceSub = !total ? "пайплайн не задан"
    : waiting.length ? `ждём: ${waiting.slice(0, 4).join(", ")}${waiting.length > 4 ? ` и ещё ${waiting.length - 4}` : ""}` : "все сдали";
  return [
    { key: "progress", title: "Прогресс", value: `${prog.percent}%`, sub: prog.current ? `этап ${prog.current.n} из ${prog.total} · ${prog.current.name}` : "все этапы пройдены", bar: prog.percent, tone: "" },
    { key: "deadline", title: "Срок", value: due.label, sub: due.date || "дата не указана", bar: null, tone: due.tone },
    { key: "voice", title: "Озвучка", value: total ? `${done} из ${total}` : "—", sub: voiceSub, bar: total ? Math.round(done / total * 100) : null, tone: "" },
    { key: "files", title: "Материалы", value: `${c.total} ${pluralFiles(c.total)}`, sub: `${c.audio ? `${c.audio} аудио` : "аудио нет"} · ${subsLabel} · ${c.video ? `${c.video} видео` : "видео нет"}${other > 0 ? ` · ${other} прочее` : ""}`, bar: null, tone: "",
      parts: [
        { label: "аудио", n: c.audio },
        { label: "субт.", n: c.subs || rawSubs, note: !c.subs && rawSubs ? "в равках" : "" },
        { label: "видео", n: c.video },
        ...(other > 0 ? [{ label: "прочее", n: other }] : []),
      ] },
  ];
}

const DAY = 86400000;
const utcMs = v => {
  const s = String(v || "");
  if (!s) return null;
  const t = Date.parse(s.replace(" ", "T") + (/[zZ]|[+-]\d\d:?\d\d$/.test(s) ? "" : "Z"));
  return Number.isNaN(t) ? null : t;
};
const dueMs = v => {
  const m = String(v || "").match(/^(\d{4}-\d{2}-\d{2})(?:[ T](\d{2}:\d{2}))?/);
  return m ? Date.parse(`${m[1]}T${m[2] ? `${m[2]}:00` : "23:59:59"}+03:00`) : null;
};

export function spanWords(ms) {
  const days = Math.round(ms / DAY);
  if (days >= 1) return `${days} дн.`;
  const hours = Math.round(ms / 3600000);
  return hours >= 1 ? `${hours} ч` : "меньше часа";
}

export function seriesWay({ createdAt, deadline, pipeline, groups, status, now = Date.now() }) {
  const pipe = pipeline || [];
  const closed = status === "completed" || status === "cancelled";
  const start = utcMs(createdAt);
  if (start == null) return null;
  const due = dueMs(deadline);
  const people = [];
  let stageStart = start, stageKnown = true;
  for (const g of groups) {
    const marks = g.map(i => utcMs(pipe[i].done_at || pipe[i].submitted_at));
    g.forEach((i, k) => {
      const s = pipe[i];
      if (marks[k] != null) people.push({ i, at: Math.max(start, marks[k]), wait: stageKnown ? Math.max(0, marks[k] - stageStart) : 0 });
      else if (s.current && !closed) people.push({ i, at: now, pending: true, wait: stageKnown ? Math.max(0, now - stageStart) : 0 });
    });
    stageKnown = marks.every(m => m != null);
    if (stageKnown) stageStart = Math.max(stageStart, ...marks);
  }
  const marked = people.filter(p => !p.pending);
  const last = marked.length ? Math.max(...marked.map(p => p.at)) : null;
  const allDone = !!pipe.length && pipe.every(s => s.done || s.submitted_at);
  const tail = closed ? last ?? due ?? start : now;
  const end = Math.max(tail, due ?? 0, start + 3600000);
  const pos = t => Math.max(0, Math.min(100, (t - start) / (end - start) * 100));
  const clusters = [];
  for (const p of people.sort((a, b) => a.at - b.at)) {
    const c = clusters[clusters.length - 1];
    if (c && pos(p.at) - c.to < 7 + 3 * (Math.min(c.people.length, 5) - 1)) { c.people.push(p); c.to = pos(p.at); }
    else clusters.push({ from: pos(p.at), to: pos(p.at), people: [p] });
  }
  const stops = [start, ...people.map(p => p.at), ...(closed || people.some(p => p.pending) || allDone ? [] : [now])];
  const gaps = stops.slice(1).map((t, k) => ({ from: pos(stops[k]), to: pos(t), ms: t - stops[k] })).filter(g => g.ms >= DAY && g.to - g.from >= 13);
  const worst = gaps.reduce((a, g) => (!a || g.ms > a.ms ? g : a), null);
  const [slow, next] = [...people].sort((a, b) => b.wait - a.wait);
  return {
    clusters, gaps: gaps.map(g => ({ ...g, worst: gaps.length > 1 && g === worst && g.ms >= 3 * DAY })),
    due: due == null ? null : pos(due), now: closed ? null : pos(now), endAt: tail,
    done: pipe.filter(s => s.done || s.submitted_at).length, total: pipe.length, allDone,
    tookMs: allDone && last != null ? last - start : null,
    lateMs: allDone && last != null && due != null ? last - due : null,
    slow: next && slow.wait >= 2 * DAY && slow.wait - next.wait >= DAY / 2 ? slow : null,
  };
}

const isVoice = s => /^даббер/i.test(String(s.role || "").trim());

export function teamState({ assignees, pipeline, tally }) {
  const pipe = pipeline || [];
  const passed = s => !!(s.done || s.submitted_at);
  const stepsOf = id => pipe.filter(s => String(s.telegram_id || "") === id);
  const rows = tally ? tally.rows.map(r => ({ n: r.n, name: r.name, ids: r.telegram_id ? [String(r.telegram_id)] : (r.ids || []).map(String) })) : [];
  const voiceDone = id => {
    const own = stepsOf(id), voice = own.filter(isVoice), list = voice.length ? voice : own;
    return list.length > 0 && list.every(passed);
  };
  const order = { wait: 0, later: 1, done: 2, none: 3 };
  const people = (assignees || []).map((a, i) => {
    const id = String(a.telegram_id), own = stepsOf(id);
    const open = own.filter(s => !passed(s)), current = open.filter(s => s.current);
    const state = !own.length ? "none" : current.length ? "wait" : open.length ? "later" : "done";
    const shown = current.length ? current : open.length ? open : own;
    const times = own.map(s => s.done_at || s.submitted_at).filter(Boolean).sort();
    return {
      id, i, state, name: a.first_name || a.username || `ID ${id}`,
      roles: [...new Set(shown.map(s => s.role).filter(Boolean))],
      at: state === "done" ? times[times.length - 1] || "" : "",
      lines: rows.filter(r => r.ids.includes(id)).reduce((acc, r) => acc + r.n, 0),
    };
  }).sort((a, b) => order[a.state] - order[b.state] || b.lines - a.lines || a.i - b.i);
  const parts = rows.filter(r => r.n > 0).map(r => ({ ...r, done: r.ids.length > 0 && r.ids.every(voiceDone) }))
    .sort((a, b) => Number(b.done) - Number(a.done) || b.n - a.n);
  const sum = list => list.reduce((acc, r) => acc + r.n, 0);
  return { people, parts, total: sum(parts), handed: sum(parts.filter(r => r.done)) };
}

export function groupEvents(events, windowMs = 15 * 60000) {
  const reminders = [], groups = [];
  for (const ev of events || []) {
    if (!ev.actor && /напоминани|просрочк/i.test(ev.action || "")) { reminders.push(ev); continue; }
    const last = groups[groups.length - 1];
    if (last && last.actor === (ev.actor || "") && utcMs(last.from) - utcMs(ev.created_at) <= windowMs) { last.events.push(ev); last.from = ev.created_at; }
    else groups.push({ actor: ev.actor || "", at: ev.created_at, from: ev.created_at, events: [ev] });
  }
  return { groups, reminders };
}
