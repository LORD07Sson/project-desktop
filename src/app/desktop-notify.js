
import { sendNotification } from "./tauri.js";

const KEY = "project_desktop_notify";

export function desktopNotifyEnabled() {
  try { return localStorage.getItem(KEY) !== "0"; } catch (_) { return true; }
}

export function setDesktopNotifyEnabled(on) {
  try { localStorage.setItem(KEY, on ? "1" : "0"); } catch (_) { }
}

export const NOTIFY_KINDS = {
  assign: ["Назначили на серию", "новая серия на вас — в том числе у взятых тайтлов"],
  work: ["Действия по моим сериям", "статус и «на перезапись», заметки и правки, файлы и равки, срок, исходники серии"],
  at: ["Упоминания @вас", "в общем чате и темах каналов — приходят даже из заглушённых бесед"],
  chat: ["Личные сообщения", ""],
  chatmsg: ["Сообщения в чатах", "общий чат и темы каналов; отдельный чат или канал — правый клик по нему → «Без уведомлений»"],
  due: ["Сроки", "завтра, сегодня и просрочка"],
  price: ["Цены в желаемом", "цена достигла цели или началась скидка"],
  gupdate: ["Обновления и выход игр", "новая сборка или выход игры из желаемого и из тех, за которыми вы следите"],
  team: ["Дни рождения", "коллег по команде"],
  parser: ["Загрузчик видео", "файл скачался на сервере или загрузка не удалась"],
};
const KINDS_KEY = "project_notify_kinds";
const QUIET_KEY = "project_notify_quiet";

export function notifyKinds() {
  let off = [];
  try { off = JSON.parse(localStorage.getItem(KINDS_KEY) || "[]"); } catch (_) { off = []; }
  return Object.fromEntries(Object.keys(NOTIFY_KINDS).map(k => [k, !off.includes(k)]));
}
export function setNotifyKind(kind, on) {
  const cur = notifyKinds();
  cur[kind] = on;
  try { localStorage.setItem(KINDS_KEY, JSON.stringify(Object.keys(cur).filter(k => !cur[k]))); } catch (_) { }
}

export function quietHours() {
  try { return { on: false, from: "23:00", to: "09:00", ...JSON.parse(localStorage.getItem(QUIET_KEY) || "{}") }; } catch (_) { return { on: false, from: "23:00", to: "09:00" }; }
}
export function setQuietHours(q) {
  try { localStorage.setItem(QUIET_KEY, JSON.stringify(q)); } catch (_) { }
}
function inQuietHours(now = new Date()) {
  const q = quietHours();
  if (!q.on) return false;
  const mins = t => { const [h, m] = String(t).split(":").map(Number); return (h || 0) * 60 + (m || 0); };
  const cur = now.getHours() * 60 + now.getMinutes();
  const from = mins(q.from), to = mins(q.to);
  return from <= to ? cur >= from && cur < to : cur >= from || cur < to;
}

export function notifyDesktop(title, body, kind) {
  if (!desktopNotifyEnabled() || document.hasFocus()) return;
  if (kind && notifyKinds()[kind] === false) return;
  if (inQuietHours()) return;
  try { sendNotification({ title, body }); } catch (_) { }
}
