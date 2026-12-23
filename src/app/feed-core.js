const HOUR = 60 * 60 * 1000;

const ADMIN = {
  local_render: ["publish", "", "Собирает финал у себя"],
  assemble_start: ["publish", "", "Запущена сборка финала"],
  assemble_cancel: ["publish", "bad", "Сборка финала отменена"],
  report_torrent: ["publish", "", "Раздача скачивается в отчёт"],
  publish_request_approve: ["publish", "ok", "Заявка на заливку одобрена"],
  publish_request_reject: ["publish", "bad", "Заявка на заливку отклонена"],
  kodik_upload: ["publish", "ok", "Отправлено на Kodik"],
  a365_upload: ["publish", "ok", "Залито на Anime 365"],
  a365_reupload: ["publish", "ok", "Перезалито на Anime 365"],
  a365_enqueue: ["publish", "", "В очереди на Anime 365"],
  a365_reupload_enqueue: ["publish", "", "В очереди на замену в Anime 365"],
  a365_cancel: ["publish", "bad", "Заливка на Anime 365 отменена"],
  a365_bind: ["publish", "", "Привязано к Anime 365"],
  a365_manual: ["publish", "", "Перевод на Anime 365 добавлен вручную"],
  a365_newer_dismiss: ["publish", "", "Новая версия для Anime 365 скрыта"],
  autopost_publish: ["publish", "ok", "Автопост опубликован"],
  autopost_undo: ["publish", "bad", "Автопост отменён"],
  report_file_send: ["file", "", "Файл отправлен в Telegram"],
  remind: ["remind", "", "Напоминание исполнителю"],
  delete_report: ["report", "bad", "Отчёт удалён"],
  trash_restore: ["report", "ok", "Восстановлено из корзины"],
  permissions_set: ["admin", "", "Права роли"],
  role_create: ["admin", "ok", "Новая роль"],
  role_delete: ["admin", "bad", "Роль удалена"],
  approve_request: ["admin", "ok", "Заявка на доступ одобрена"],
  grant_access: ["admin", "ok", "Доступ выдан"],
  revoke_access: ["admin", "bad", "Доступ отозван"],
  lockdown_on: ["admin", "bad", "Аварийный режим включён"],
  lockdown_off: ["admin", "ok", "Аварийный режим снят"],
  broadcast_send: ["admin", "ok", "Рассылка команде"],
  broadcast_delete: ["admin", "bad", "Рассылка удалена у всех"],
  title_intro: ["admin", "", "Заставка тайтла"],
  assemble_profile: ["admin", "", "Профиль сборки финала"],
  speed_limits: ["admin", "", "Лимиты скорости"],
  logs_clean: ["admin", "", "Логи очищены"],
  logs_settings: ["admin", "", "Настройки логов"],
  bot_chat_settings: ["admin", "", "Настройки чатов бота"],
  graffiti: ["admin", "", "Граффити в профиле"],
  voice_sample: ["admin", "", "Образец голоса"],
};

const FIELDS = { deadline: "срок", clear_deadline: "срок снят", priority: "приоритет", title: "название", description: "описание", status: "статус" };

export const plainText = s => String(s ?? "").replace(/[\p{Extended_Pictographic}\uFE0F\u200D]+/gu, "").replace(/\s+/g, " ").trim();

const upper = s => s.charAt(0).toUpperCase() + s.slice(1);

export function eventMs(iso) {
  const s = String(iso || "");
  return s ? new Date(s.replace(" ", "T") + (/[zZ]|[+-]\d\d:?\d\d$/.test(s) ? "" : "Z")).getTime() : NaN;
}

function shortDate(text) {
  const m = String(text).match(/(\d\d)\.(\d\d)\.(\d{4})/);
  if (!m) return plainText(text);
  return `${m[1]}.${m[2]}${Number(m[3]) === new Date().getFullYear() ? "" : `.${m[3]}`}`;
}

export function tallySummary(detail) {
  const parts = String(detail || "").split(/\n|,|\s\/\s/).map(x => x.trim()).filter(Boolean);
  if (parts.length < 2) return null;
  let total = 0;
  for (const part of parts) {
    const m = part.match(/^\D.*?\s*[—–:-]\s*(\d{1,4})$/);
    if (!m) return null;
    total += Number(m[1]);
  }
  return { people: parts.length, total };
}

function steps(text) {
  const out = [];
  for (const name of plainText(text).split(/\s*(?:→|\s\+\s)\s*/).filter(Boolean)) {
    const same = out.find(x => x.name === name);
    if (same) same.n++; else out.push({ name, n: 1 });
  }
  return out.map(x => (x.n > 1 ? `${x.name} ×${x.n}` : x.name)).join(" → ");
}

function fileText(detail) {
  const m = plainText(detail).match(/^v(\d+):\s*(.+)$/);
  if (!m) return plainText(detail);
  return Number(m[1]) > 1 ? `${m[2]} · версия ${m[1]}` : m[2];
}

export function describeEvent(ev) {
  const is = (kind, tone, verb, text = "", extra = {}) => ({ kind, tone, verb, text, ...extra });
  if (ev.kind === "admin" || ev.code) {
    const known = ADMIN[ev.code];
    const hasReport = !!ev.public_id;
    const text = ev.code
      ? plainText([hasReport ? "" : ev.target, ev.note].filter(Boolean).join(" · ")).replace(/^#\d+\s+/, "")
      : plainText(ev.detail);
    if (known) return is(known[0], known[1], known[2], /^https?:\/\/\S+$/.test(text) ? "" : text.replace(/\s·\shttps?:\/\/\S+$/, ""));
    return is("admin", "", upper(plainText(ev.action)) || "Настройки", text);
  }
  const label = plainText(ev.action).replace(/\s*\((?:десктоп|мини-апп|бот|desktop|mini-app|miniapp|bot|телеграм|telegram)\)\s*$/i, "");
  const t = label.toLowerCase();
  const text = plainText(ev.detail);
  const tail = label.includes(":") ? label.slice(label.indexOf(":") + 1).trim() : "";
  if (t.startsWith("пайплайн")) {
    if (t.includes("снята отметка")) return is("submit", "bad", "Отметка о сдаче снята", text);
    if (t.includes("авто-отметка")) return is("pipeline", "", "Отмечено автоматически", text);
    if (t.includes("пройден")) return is("pipeline", "ok", "Вся команда сдала");
    if (t.includes("передан")) return is("pipeline", "", "Дальше", text);
    if (t.includes("сдал")) {
      const [role, person = ""] = text.split(" — ");
      return is("submit", "ok", "Сдано", person && person !== plainText(ev.actor) ? `${role} · ${person}` : role);
    }
    return is("pipeline", "", t.includes("без очереди") ? "Команда без очереди" : "Порядок работы", steps(ev.detail));
  }
  if (t.startsWith("добавлена равка")) return is("file", "", upper(tail || "равка"), text);
  if (t.startsWith("удалена равка")) return is("file", "bad", `Удалено: ${(tail || "равка").toLowerCase()}`, text);
  if (t.includes("исходник")) return is("file", t.includes("удал") ? "bad" : "", t.includes("удал") ? "Исходник удалён" : "Исходник", text || tail);
  if (t.startsWith("файл")) return t.includes("удал") ? is("file", "bad", "Файл удалён", fileText(ev.detail)) : is("file", "", "Файл", fileText(ev.detail));
  if (t.includes("статус")) return is("status", "", "Статус", "", { status: text });
  if (t.startsWith("исполнитель")) return t.includes("снят") ? is("people", "bad", "Снято с серии", "", { person: text }) : is("people", "", "В команду", "", { person: text });
  if (t.startsWith("правка")) return is("note", t.includes("снова") ? "warn" : "ok", upper(t), text);
  if (t.includes("заметк")) {
    const verb = t.includes("удал") ? "Заметка удалена" : t.includes("изменен") ? "Заметка изменена" : t.startsWith("ответ") ? "Ответ на заметку" : "Заметка";
    const tally = tallySummary(ev.detail);
    if (tally) return is("note", "", t.includes("изменен") ? "Подсчёт реплик изменён" : "Подсчёт реплик", "", { tally });
    return is("note", t.includes("удал") ? "bad" : "", verb, text);
  }
  if (t.startsWith("чек-лист")) return is("note", "", "Чек-лист", text);
  if (t.includes("просрочк")) return is("overdue", "bad", "Срок прошёл", shortDate(ev.detail));
  if (t.startsWith("удар из прошлого")) return is("remind", "", "Напоминание «Удар из прошлого»", text ? `@${text}` : "");
  if (t.includes("напоминан")) return is("remind", "", "Напоминание о сроке", text ? `до ${shortDate(ev.detail)}` : "");
  if (t.startsWith("отчёт измен") || t.startsWith("отчет измен")) return is("report", "", "Изменено", text.split(/\s*,\s*/).map(f => FIELDS[f] || "").filter(Boolean).join(", ") || "данные серии");
  if (t.includes("создан")) return is("report", "ok", "Новая серия", text);
  return is("report", "", label || "Изменение", text);
}

const RANK = ["overdue", "submit", "status", "publish", "report", "people", "file", "note", "pipeline", "admin", "remind"];

function addLine(story, ev, d) {
  if (d.kind === "status") {
    const line = story.lines.find(l => l.kind === "status");
    if (line) { if (line.chain[0] !== d.status) line.chain.unshift(d.status); return; }
    story.lines.push({ ...d, chain: [d.status] });
    return;
  }
  const line = story.lines.find(l => l.kind === d.kind && l.verb === d.verb);
  if (!line) { story.lines.push({ ...d, texts: d.text ? [d.text] : [], persons: d.person ? [d.person] : [] }); return; }
  if (d.person && !line.persons.includes(d.person)) line.persons.push(d.person);
  if (d.text && !line.texts.includes(d.text)) line.texts.push(d.text);
}

export function buildStories(events, dayOf) {
  const stories = [];
  const open = new Map();
  for (const ev of events || []) {
    const d = describeEvent(ev);
    const ms = eventMs(ev.created_at);
    const actor = ev.actor_telegram_id ? String(ev.actor_telegram_id) : ev.actor || "";
    const bot = !actor || actor === "система";
    const day = dayOf(ms);
    const key = bot ? `bot|${d.kind}|${d.verb}` : ev.public_id ? `${actor}|${ev.public_id}` : `${actor}|${d.verb}`;
    let story = open.get(key);
    if (!story || story.day !== day || story.from - ms > HOUR) {
      story = { key: `${key}|${ms}`, day, bot, ev, actor, at: ms, from: ms, lines: [], reports: [], kinds: new Set() };
      open.set(key, story);
      stories.push(story);
    }
    story.from = ms;
    story.kinds.add(d.kind);
    if (bot) {
      if (!story.lines.length) story.lines.push({ ...d, texts: [], persons: [] });
      const same = story.reports.find(r => r.ev.public_id === ev.public_id);
      if (!same) story.reports.push({ ev, text: d.text });
    } else addLine(story, ev, d);
  }
  for (const s of stories) {
    s.main = RANK.find(k => s.kinds.has(k)) || "report";
    s.lines.sort((a, b) => RANK.indexOf(a.kind) - RANK.indexOf(b.kind));
  }
  return stories;
}

export function countKinds(events) {
  const n = {};
  for (const ev of events || []) {
    const d = describeEvent(ev);
    if (d.kind === "submit" && d.tone !== "ok") continue;
    if (d.kind === "file" && d.tone === "bad") continue;
    n[d.kind] = (n[d.kind] || 0) + 1;
  }
  return n;
}
