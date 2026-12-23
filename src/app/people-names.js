
import { apiGet } from "./api.js";

const ACTIONS = {
  a365_upload: "залито на Anime 365", a365_reupload: "перезалито на Anime 365", a365_enqueue: "поставлено в очередь на Anime 365",
  a365_reupload_enqueue: "поставлено на перезаливку на Anime 365", a365_cancel: "заливка на Anime 365 отменена",
  a365_bind: "тайтл привязан к Anime 365", a365_manual: "перевод добавлен на Anime 365 вручную",
  approve_request: "заявка одобрена", grant_access: "доступ выдан", revoke_access: "доступ отозван",
  permissions_set: "изменены права", role_create: "создана роль", role_delete: "удалена роль",
  delete_report: "отчёт удалён", trash_restore: "восстановлено из корзины", lockdown_on: "включена блокировка", lockdown_off: "снята блокировка", broadcast_send: "отправлена рассылка", broadcast_delete: "рассылка удалена у всех",
  assemble_start: "запущена сборка финала", assemble_cancel: "сборка финала отменена", assemble_profile: "изменён профиль сборки",
  autopost_publish: "опубликован автопост", autopost_undo: "автопост отменён", local_render: "финал собран локально",
  speed_limits: "изменены лимиты скорости", logs_clean: "логи очищены", logs_settings: "изменены настройки логов",
  bot_chat_settings: "изменены настройки чатов бота", title_intro: "изменена заставка тайтла",
  report_file_send: "файл отчёта отправлен", report_torrent: "добавлен торрент отчёта",
  publish_request_approve: "заявка на заливку одобрена", publish_request_reject: "заявка на заливку отклонена",
  kodik_upload: "отправлено на Kodik", a365_newer_dismiss: "скрыта новая версия для Anime 365",
  remind: "отправлено напоминание", graffiti: "граффити в профиле", voice_sample: "образец голоса", lua_cache_settings: "изменены настройки кэша Lua",
};

const SOURCES = { desktop: "десктоп", "mini-app": "мини-апп", miniapp: "мини-апп" };

export const cleanDetail = detail => String(detail ?? "").replace(/^(?:[\p{Extended_Pictographic}️‍]\s*)+/u, "").replace(/\s+/g, " ").trim();

export function actionLabel(action) {
  const raw = String(action || "").trim();
  if (!/^[a-z0-9_]+$/.test(raw)) return raw.replace(/\(([^)]+)\)\s*$/, (m, s) => `(${SOURCES[s.toLowerCase()] || s})`);
  if (ACTIONS[raw]) return ACTIONS[raw];
  if (raw.startsWith("archive_") || raw.includes("archive")) return "изменены настройки архива";
  return "служебное действие";
}

let names = null;
let at = 0;

export async function loadPeopleNames() {
  if (names && Date.now() - at < 600000) return names;
  try {
    const d = await apiGet("/team");
    names = new Map((d.users || []).flatMap(u => [[String(u.telegram_id), u.name], ...(u.username ? [[`@${u.username}`, u.name]] : [])]));
    at = Date.now();
  } catch (_) { names = names || new Map(); }
  return names;
}

export function forgetPeopleNames() { names = null; }

export const nameByUsername = username => (names && names.get(`@${username}`)) || username;

export const personName = (telegramId, fallback) => (names && telegramId != null && names.get(String(telegramId))) || fallback;

export function humanizeEvents(events) {
  for (const ev of events || []) {
    ev.actor = personName(ev.actor_telegram_id, ev.actor);
    ev.action = actionLabel(ev.action);
  }
  return events;
}
