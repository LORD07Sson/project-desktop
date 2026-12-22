
import { state } from "./state.js";
import { nyaaCardsHtml } from "./nyaa-card.js";
import { apiGet, apiPost, apiUpload, openSheet, toast, dialogSkeletonHtml, mediaUrl, askConfirm } from "./api.js";
import { attachHtml, wireAttachments, pickFile, pastedFile, renderPending, tooBig, CLIP_ICON, FILE_MAX_MB } from "./attachments.js";
import { $, esc, relTime, showContextMenu } from "./utils.js";
import { isChatMuted, setChatMuted } from "./chat-notify.js";
import { loadAvatars, openUserProfile } from "./profile.js";
import { openReportDetail } from "./report-detail.js";
import { createFind } from "./messages-find.js";
import { glyph, railDone, still } from "./motion.js";
import { rollText } from "./roll-digits.js";

const POLL_MS = 7000;
const PAGE = 150;
const TEXT_MAX = 2000;
const DRAFT_KEY = "project-ms-drafts";
const SEND_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 12l18-8-8 18-2-8-8-2Z"/></svg>';
const HASH_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 9h14M5 15h14M10 4 8 20M16 4l-2 16"/></svg>';
const TRASH_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/></svg>';
const PLUS_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>';
const CHEVRON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>';
const OPEN_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/></svg>';

let chats = [];
let channels = [];
let people = [];
let canModerate = false;
let canDeleteThreads = false;
let canCreateChannel = false;
const expanded = new Set();
let activeId = null;
let messages = [];
let filter = "all";
let query = "";
let pendingFile = null;
let pollTimer = null;
let replyTo = null;
let info = null;
let hasMore = false;
let olderRun = null;
let freshFrom = null;
let missed = 0;
let awayMark = false;
let find = null;
let drafts = null;
let draftTimer = 0;
let tmpSeq = 0;
let sendChain = Promise.resolve();
const outbox = [];
const REACTIONS = ["👍", "❤️", "😂", "🔥", "🙏", "👀", "✅"];
const REPLY_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10 8 5 12l5 4M5 12h9a5 5 0 0 1 5 5v1"/></svg>';
const SMILE_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><path d="M8.5 14.5a4.5 4.5 0 0 0 7 0M9 9.5h.01M15 9.5h.01"/></svg>';
const PIN_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 4h6l-1 5 3 3v2H7v-2l3-3zM12 14v6"/></svg>';
const COPY_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="8.5" y="8.5" width="11" height="11" rx="2.5"/><path d="M15.5 5.5v-.2A1.8 1.8 0 0 0 13.7 3.5H6.3A1.8 1.8 0 0 0 4.5 5.300v7.400a1.8 1.8 0 0 0 1.8 1.8h.2"/></svg>';
const FIND_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>';
const DOWN_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M6 13l6 6 6-6"/></svg>';
const LIST_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h10"/></svg>';
const CLOCK_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><path class="ms-hand" d="M12 12V7"/></svg>';
const INFO_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><path d="M12 11v5M12 8h.01"/></svg>';
const INFO_KEY = "project_ms_info";
function infoOpen() { try { return localStorage.getItem(INFO_KEY) !== "0"; } catch (_) { return true; } }
function setInfoOpen(on) { try { localStorage.setItem(INFO_KEY, on ? "1" : "0"); } catch (_) { } }
const REPORT_RE = /\bR-\d{6}\b/g;
const reportCache = new Map();


function initial(name) { return esc(String(name || "?").replace(/^@/, "").charAt(0).toUpperCase() || "?"); }
function parseTs(iso) { return new Date(String(iso).replace(" ", "T") + (/[zZ]|[+-]\d\d:?\d\d$/.test(iso) ? "" : "Z")); }
function hhmm(d) { return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`; }
function dayKey(d) { return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`; }
function dayLabel(d) {
  const t = new Date(); const y = new Date(t); y.setDate(t.getDate() - 1);
  if (dayKey(d) === dayKey(t)) return "Сегодня";
  if (dayKey(d) === dayKey(y)) return "Вчера";
  return d.toLocaleDateString("ru-RU", { day: "numeric", month: "long" });
}
function posterSrc(url) { return url ? mediaUrl("/img_proxy", { url }) : ""; }

function findChat(id) {
  const c = chats.find(x => x.id === id);
  if (c) return c;
  for (const ch of channels) {
    const t = (ch.topics || []).find(x => x.id === id);
    if (t) return { ...t, channel_name: ch.name, channel_id: ch.id, poster_url: ch.poster_url, _topic: t, _channel: ch };
  }
  return null;
}
function recountChannel(ch) {
  ch.unread = (ch.topics || []).reduce((s, t) => s + (t.unread || 0), 0);
  ch.mentions = (ch.topics || []).reduce((s, t) => s + (t.mentions || 0), 0);
}

function richText(text) {
  let html = esc(text);
  const nyaaIds = [];
  html = html.replace(/project:\/\/nyaa\/(\d{1,8})/g, (_, id) => { nyaaIds.push(id); return ""; }).trim();
  html = html.replace(/(^|[\s(])((?:\d{1,2}:)?\d{1,2}:\d{2})(?=$|[\s.,!?)])/g,
    (_, pre, tc) => `${pre}<span class="ms-tc">${tc}</span>`);
  html = html.replace(/(^|\s)@([\p{L}\d_]{2,32})/gu, (_, pre, name) => {
    const me = (state.name || "").toLowerCase() === name.toLowerCase();
    return `${pre}<span class="ms-mention${me ? " me" : ""}">@${name}</span>`;
  });
  return html.replace(/\n/g, "<br>").replace(/(<br>)+$/, "") + (nyaaIds.length ? nyaaCardsHtml(nyaaIds) : "");
}


function chatAvatarHtml(c, lg) {
  const cls = lg ? " lg" : "";
  if (c.kind === "general") return `<span class="ms-chat-av general${cls}">${HASH_ICON}</span>`;
  if (c.kind === "dm" && c.peer) return `<span class="avatar-bubble ms-chat-av person${cls}" data-avatar-for="${c.peer.telegram_id}">${initial(c.peer.name)}</span>`;
  if (c.kind === "topic") {
    const src = posterSrc(c.poster_url);
    return src ? `<img class="ms-chat-av poster${cls}" src="${src}" alt="">` : `<span class="ms-chat-av channel${cls}">${HASH_ICON}</span>`;
  }
  return `<span class="ms-chat-av${cls}">${HASH_ICON}</span>`;
}

function authorHtml(author) {
  const id = /^ID (\d+)$/.exec(String(author || ""));
  return id ? `<b class="ms-gone" title="Telegram ID ${id[1]}">не из команды</b>` : `<b>${esc(author)}</b>`;
}

function draftBook() {
  if (drafts && drafts.uid === state.telegramId) return drafts.items;
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem(DRAFT_KEY)); } catch (_) { }
  drafts = saved && saved.uid === state.telegramId && saved.items ? saved : { uid: state.telegramId, items: {} };
  return drafts.items;
}
function setDraft(id, text) {
  const book = draftBook();
  if (text.trim()) book[id] = text; else delete book[id];
  clearTimeout(draftTimer);
  draftTimer = setTimeout(() => { try { localStorage.setItem(DRAFT_KEY, JSON.stringify(drafts)); } catch (_) { } }, 400);
}

function lastLine(c) {
  const draft = c.id !== activeId && draftBook()[c.id];
  if (draft) return `<span class="ms-draft">Черновик:</span> ${esc(draft.slice(0, 120))}`;
  const l = c.last;
  if (!l) return "пока тихо";
  const body = l.text || (l.attach ? `📎 ${l.attach.kind === "image" ? "картинка" : l.attach.name}` : "");
  const who = l.mine ? "Вы" : /^ID \d+$/.test(String(l.author || "")) ? "Не из команды" : l.author;
  return `${esc(who)}: ${esc(body)}`;
}

const MUTED_ICON = `<span class="ms-muted" title="Без уведомлений">🔕</span>`;

function badges(c) {
  return `${isChatMuted(c.id, c.channel_id) ? MUTED_ICON : ""}${c.mentions ? `<span class="ms-badge mention" title="Вас упомянули">@</span>` : ""}${c.unread ? `<span class="ms-badge">${c.unread}</span>` : ""}`;
}

function chatItemHtml(c) {
  return `
    <button type="button" class="ms-chat${c.id === activeId ? " active" : ""}" data-chat="${esc(c.id)}">
      ${chatAvatarHtml(c)}
      <span class="ms-chat-main">
        <span class="ms-chat-top"><b>${esc(c.title)}</b><time>${c.last ? esc(relTime(c.last.created_at)) : ""}</time></span>
        <span class="ms-chat-bottom"><span class="ms-chat-last">${lastLine(c)}</span>${badges(c)}</span>
      </span>
    </button>`;
}

function matches(c, q) {
  if (filter === "unread" && !c.unread) return false;
  if (filter === "mentions" && !(c.mentions || (c.kind === "dm" && c.unread))) return false;
  return !q || `${c.title} ${c.last ? c.last.text : ""}`.toLowerCase().includes(q);
}

function channelHtml(ch, q) {
  const nameHit = !q || ch.name.toLowerCase().includes(q);
  const topics = (ch.topics || []).filter(t => matches(t, nameHit && filter === "all" ? "" : q));
  if (!topics.length && !(nameHit && filter === "all")) return "";
  const open = expanded.has(ch.id) || (q && topics.length) || (ch.topics || []).some(t => t.id === activeId);
  const src = posterSrc(ch.poster_url);
  return `
    <div class="ms-channel${open ? " open" : ""}">
      <button type="button" class="ms-channel-row" data-channel="${ch.id}" aria-expanded="${open}">
        ${src ? `<img class="ms-chat-av poster" src="${src}" alt="">` : `<span class="ms-chat-av channel">${HASH_ICON}</span>`}
        <span class="ms-channel-name">${esc(ch.name)}</span>
        ${isChatMuted(`c:${ch.id}`) ? MUTED_ICON : ""}${ch.mentions ? `<span class="ms-badge mention">@</span>` : ""}${ch.unread ? `<span class="ms-badge">${ch.unread}</span>` : ""}
        <span class="ms-chevron">${CHEVRON}</span>
      </button>
      ${open ? `<div class="ms-topics">
        ${topics.map(t => `
          <button type="button" class="ms-topic${t.id === activeId ? " active" : ""}" data-chat="${esc(t.id)}">
            <span class="ms-topic-hash">#</span>
            <span class="ms-chat-main">
              <span class="ms-chat-top"><b>${esc(t.title)}</b><time>${t.last ? esc(relTime(t.last.created_at)) : ""}</time></span>
              <span class="ms-chat-bottom"><span class="ms-chat-last">${lastLine(t)}</span>${badges(t)}</span>
            </span>
          </button>`).join("")}
        <form class="ms-new-topic" data-new-topic="${ch.id}">
          <input type="text" maxlength="80" placeholder="+ Новая тема" aria-label="Новая тема в канале ${esc(ch.name)}">
        </form>
      </div>` : ""}
    </div>`;
}

function listHtml() {
  const q = query.trim().toLowerCase();
  const general = chats.filter(c => c.kind === "general" && matches(c, q));
  const dms = chats.filter(c => c.kind === "dm" && matches(c, q));
  const chs = channels.map(ch => channelHtml(ch, q)).join("");
  const section = (title, extra) => `<div class="ms-section"><span>${title}</span>${extra || ""}</div>`;
  const html = general.map(chatItemHtml).join("")
    + ((chs || canCreateChannel) ? section("Каналы", canCreateChannel ? `<button type="button" class="ms-section-btn" id="ms-new-channel" title="Новый канал">${PLUS_ICON}</button>` : "") + (chs || `<div class="ms-empty-list small">Каналов пока нет${canCreateChannel ? `<button type="button" class="btn ms-empty-act" data-new-channel>Создать канал</button>` : ""}</div>`) : "")
    + (dms.length ? section("Личные") + dms.map(chatItemHtml).join("") : "");
  return html || `<div class="ms-empty-list">${filter === "all" ? "Ничего не нашлось" : filter === "unread" ? "Всё прочитано" : "Вас пока не упоминали"}</div>`;
}

function renderList() {
  const el = $("#ms-list");
  if (!el) return;
  const html = listHtml();
  if (el.html === html && el.firstElementChild) return;
  el.html = html;
  el.innerHTML = html;
  loadAvatars(el);
  el.querySelectorAll("[data-chat]").forEach(b => b.addEventListener("click", () => openChat(b.dataset.chat)));
  const muteMenu = (e, id, what) => {
    e.preventDefault();
    const on = isChatMuted(id);
    showContextMenu(e.clientX, e.clientY, [{
      label: on ? `Включить уведомления ${what}` : `Без уведомлений ${what}`,
      icon: on ? "bell" : "bellOff",
      action: () => { setChatMuted(id, !on); toast(on ? "Уведомления включены." : "Уведомления выключены, но @упоминания всё равно придут."); },
    }]);
  };
  el.querySelectorAll("[data-chat]").forEach(b => b.addEventListener("contextmenu", e => muteMenu(e, b.dataset.chat, "из этой беседы")));
  el.querySelectorAll("[data-channel]").forEach(b => b.addEventListener("contextmenu", e => muteMenu(e, `c:${b.dataset.channel}`, "из канала (все темы)")));
  el.querySelectorAll("[data-channel]").forEach(b => b.addEventListener("click", () => {
    const id = Number(b.dataset.channel);
    if (expanded.has(id)) expanded.delete(id); else expanded.add(id);
    renderList();
  }));
  el.querySelectorAll("[data-new-topic]").forEach(f => f.addEventListener("submit", async e => {
    e.preventDefault();
    const input = f.querySelector("input");
    const name = input.value.trim();
    if (!name) return;
    input.disabled = true;
    try {
      const r = await apiPost(`/channels/${f.dataset.newTopic}/topics`, { name });
      await refreshLists();
      expanded.add(Number(f.dataset.newTopic));
      await openChat(r.id);
    } catch (err) { toast(err.message, "error"); input.disabled = false; }
  }));
  el.querySelector("#ms-new-channel")?.addEventListener("click", openNewChannelDialog);
  el.querySelector("[data-new-channel]")?.addEventListener("click", openNewChannelDialog);
}


function outgoing(id) { return outbox.filter(o => o.key === id); }

function localHtml(o, grouped) {
  const failed = o.status === "failed";
  return `
    <div class="ms-msg out ms-local${grouped ? " grouped" : ""}${failed ? " failed" : ""}" data-local="${o.id}">
      <div class="ms-msg-col">
        ${grouped ? "" : `<div class="ms-meta"><time>${hhmm(parseTs(o.created_at))}</time></div>`}
        <div class="ms-bubble-row">
          <div class="ms-bubble">${o.reply ? `<div class="ms-quote"><b>${esc(o.reply.author)}</b><span>${esc(o.reply.text)}</span></div>` : ""}<div class="ms-text">${richText(o.text)}</div></div>
          ${failed ? "" : `<span class="ms-sending" role="img" aria-label="Отправляется">${CLOCK_ICON}</span>`}
        </div>
        ${failed ? `<div class="ms-fail"><span>Не отправилось: ${esc(o.error)}</span><button type="button" data-retry="${o.id}">Повторить</button><button type="button" data-drop="${o.id}">Убрать</button></div>` : ""}
      </div>
    </div>`;
}

function messageBlocks(c) {
  const visible = messages.filter(m => m.kind !== "deleted" && m.deleted !== true && m.is_deleted !== true);
  const local = outgoing(c.id);
  if (!visible.length && !local.length) return [["empty", `<div class="ms-empty">Здесь пока пусто, напишите первым.</div>`]];
  const moderated = canModerate && (c.kind === "general" || c.kind === "topic");
  const blocks = [];
  if (hasMore) blocks.push(["older", `<div class="ms-older">${glyph("read").replace(/ style="[^"]*"/, "")}Читаю переписку раньше…</div>`]);
  let lastDay = null;
  let prev = null;
  for (const m of visible.concat(local)) {
    const d = parseTs(m.created_at);
    if (dayKey(d) !== lastDay) {
      lastDay = dayKey(d);
      blocks.push([`d${lastDay}`, `<div class="ms-day"><span>${esc(dayLabel(d))}</span></div>`]);
      prev = null;
    }
    if (freshFrom !== null && String(m.id) === String(freshFrom)) {
      blocks.push(["fresh", `<div class="ms-day ms-fresh"><span>Новые</span></div>`]);
      prev = null;
    }
    const grouped = prev && (prev.mine && m.mine || prev.author_telegram_id === m.author_telegram_id) && d - parseTs(prev.created_at) < 5 * 60000;
    if (m.status) { blocks.push([m.id, localHtml(m, grouped)]); prev = m; continue; }
    const canDelete = m.mine || moderated;
    const reps = state.isAdmin && m.text ? [...new Set(m.text.match(REPORT_RE) || [])].slice(0, 3) : [];
    blocks.push([`m${m.id}`, `
      <div class="ms-msg ${m.mine ? "out" : "in"}${grouped ? " grouped" : ""}${m.pinned ? " pinned" : ""}" data-mid="${m.id}">
        ${m.mine ? "" : `<span class="avatar-bubble ms-av${grouped ? " u-invis" : ""}" data-avatar-for="${m.author_telegram_id || ""}">${initial(m.author)}</span>`}
        <div class="ms-msg-col">
          ${grouped && !m.pinned ? "" : `<div class="ms-meta">${m.mine ? "" : authorHtml(m.author)}<time>${hhmm(d)}</time>${m.pinned ? `<span class="ms-pinned-mark" title="Закреплено">${PIN_ICON}</span>` : ""}</div>`}
          <div class="ms-bubble-row">
            <div class="ms-bubble${m.attach ? " has-att" : ""}${m.attach && !m.text ? " att-only" : ""}"${grouped ? ` title="${hhmm(d)}"` : ""}>${m.reply ? `<button type="button" class="ms-quote" data-goto="${m.reply.id}"><b>${esc(m.reply.author)}</b><span>${esc(m.reply.text)}</span></button>` : ""}${m.attach ? attachHtml(m.attach) : ""}${m.text ? `<div class="ms-text">${richText(m.text)}</div>` : ""}</div>
            <div class="ms-acts">
              <button type="button" data-reply="${m.id}" title="Ответить" aria-label="Ответить">${REPLY_ICON}</button>
              <button type="button" data-react-pick="${m.id}" title="Реакция" aria-label="Реакция">${SMILE_ICON}</button>
              ${m.text ? `<button type="button" data-copy="${m.id}" title="Копировать" aria-label="Копировать">${COPY_ICON}</button>` : ""}
              ${info && info.can_pin ? `<button type="button" data-pin="${m.id}" title="${m.pinned ? "Открепить" : "Закрепить"}" aria-label="Закрепить">${PIN_ICON}</button>` : ""}
              ${canDelete ? `<button type="button" class="ms-del" data-del="${m.id}" title="${m.mine ? "Удалить сообщение" : "Удалить как владелец"}" aria-label="Удалить сообщение">${TRASH_ICON}</button>` : ""}
            </div>
          </div>
          ${reps.length ? `<div class="ms-reps">${reps.map(id => `<button type="button" class="ms-rep" data-rep="${id}"><span class="ms-rep-poster"></span><span class="ms-rep-t"><b>${id}</b><span>загружаю…</span></span></button>`).join("")}</div>` : ""}
          ${(m.reactions || []).length ? `<div class="ms-reacts">${m.reactions.map(r => `<button type="button" class="ms-react${r.mine ? " mine" : ""}" data-react="${m.id}" data-emoji="${esc(r.emoji)}" title="${esc((r.who || []).join(", "))}">${esc(r.emoji)}<b>${r.count}</b></button>`).join("")}</div>` : ""}
        </div>
      </div>`]);
    prev = m;
  }
  return blocks;
}

function patchBlocks(box, blocks) {
  const had = box.blocks || new Map();
  const next = new Map();
  const added = [];
  const tpl = document.createElement("template");
  let cursor = box.firstElementChild;
  for (const [key, html] of blocks) {
    const old = had.get(key);
    let el = old?.el;
    if (!old || old.html !== html) {
      tpl.innerHTML = html.trim();
      el = tpl.content.firstElementChild;
      if (old) {
        if (cursor === old.el) cursor = el;
        old.el.replaceWith(el);
      }
      added.push({ el, key, swap: !!old });
    }
    if (el === cursor) cursor = cursor.nextElementSibling;
    else box.insertBefore(el, cursor);
    next.set(key, { html, el });
  }
  for (const [key, { el }] of had) if (!next.has(key)) el.remove();
  box.blocks = next;
  return added;
}

function peopleWord(n) {
  const m10 = n % 10, m100 = n % 100;
  return m10 === 1 && m100 !== 11 ? "участник" : (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14) ? "участника" : "участников");
}

function threadHeadHtml(c) {
  const title = c.kind === "topic" ? `<span class="ms-head-channel">${esc(c.channel_name)}</span><span class="ms-head-sep">›</span>${esc(c.title)}` : esc(c.title);
  const sub = c.kind === "general" ? `Вся команда · ${c.participants.length} ${peopleWord(c.participants.length)}`
    : c.kind === "dm" ? `Личная переписка${c.peer && c.peer.username ? ` · @${esc(c.peer.username)}` : ""}`
    : `Тема канала${c.created_by ? ` · создал(а) ${esc(c.created_by)}` : ""}`;
  return `
    <div class="ms-head">
      <button type="button" class="icon-btn ms-side-btn" data-side-toggle title="Все беседы" aria-label="Все беседы">${LIST_ICON}</button>
      ${chatAvatarHtml(c, true)}
      <div class="ms-head-text"><b>${title}</b><span>${sub}</span></div>
      <button type="button" class="icon-btn ms-find-btn" data-find-open title="Найти в переписке (Ctrl+F)" aria-label="Найти в переписке">${FIND_ICON}</button>
      <button type="button" class="icon-btn ms-info-btn${infoOpen() ? " active" : ""}" data-info-toggle title="О беседе: закреплённые, файлы, участники" aria-label="О беседе">${INFO_ICON}</button>
      ${c.kind === "general" ? `<div class="ms-people">${c.participants.slice(0, 6).map(p => `<span class="avatar-bubble" data-avatar-for="${p.telegram_id}" title="${esc(p.name)}">${initial(p.name)}</span>`).join("")}${c.participants.length > 6 ? `<span class="ms-people-more">+${c.participants.length - 6}</span>` : ""}</div>` : ""}
      ${c.kind === "dm" && c.peer ? `<button type="button" class="btn" data-open-profile="${c.peer.telegram_id}">${OPEN_ICON}Профиль</button>` : ""}
      ${c.kind === "dm" ? `<button type="button" class="btn" data-clear-dm title="Переписка пропадёт только у вас, у собеседника останется">${TRASH_ICON}Очистить</button>` : ""}
      ${c.kind === "dm" && canDeleteThreads ? `<button type="button" class="btn danger" data-clear-dm-both title="Удалить переписку целиком: у вас и у собеседника">${TRASH_ICON}У обоих</button>` : ""}
      ${c.kind === "topic" && canDeleteThreads ? `
        <button type="button" class="btn" data-del-topic="${c.topic_id}" title="Удалить тему со всей перепиской">${TRASH_ICON}Тему</button>
        <button type="button" class="btn danger" data-del-channel="${c.channel_id}" title="Удалить канал со всеми темами">${TRASH_ICON}Канал</button>` : ""}
    </div>`;
}

const slim = px => window.matchMedia(`(max-width: ${px}px)`).matches;

function drawer(which) {
  const layout = document.querySelector(".ms-layout");
  if (!layout) return;
  const on = which && layout.dataset.over !== which;
  if (on) layout.dataset.over = which; else delete layout.dataset.over;
  if (which === "info") renderInfo();
}

const atEnd = box => box.scrollHeight - box.scrollTop - box.clientHeight < 80;

function toEnd(box, smooth) {
  box.stick = true;
  box.scrollTo({ top: box.scrollHeight, behavior: smooth && !still() ? "smooth" : "auto" });
}

function paintDown(box) {
  const btn = box.parentElement.querySelector(".ms-down");
  const far = box.scrollHeight - box.scrollTop - box.clientHeight > 260;
  if (atEnd(box)) missed = 0;
  const on = far || missed > 0;
  btn.classList.toggle("on", on);
  btn.tabIndex = on ? 0 : -1;
  btn.setAttribute("aria-label", missed ? `К новым сообщениям: ${missed}` : "К последним сообщениям");
  const n = btn.querySelector("b");
  n.hidden = !missed;
  if (missed) rollText(n, missed > 99 ? "99+" : missed);
}

function buildThread(el, c) {
  const placeholder = c.kind === "general" ? "Написать всей команде… @ — упомянуть человека"
    : c.kind === "topic" ? `Написать в тему «${c.title}»… @ — упомянуть` : "Написать сообщение…";
  find?.close();
  find = null;
  el.dataset.chat = c.id;
  delete el.dataset.attWired;
  el.innerHTML = `
    <div class="ms-head-slot"></div>
    <div class="ms-stage">
      <div class="ms-msgs" id="ms-msgs"></div>
      <button type="button" class="ms-down" tabindex="-1">${DOWN_ICON}<b hidden></b></button>
    </div>
    <div class="ms-pending" id="ms-pending"></div>
    <div class="ms-replybar" id="ms-replybar" hidden>${REPLY_ICON}<span></span><button type="button" class="icon-btn" data-reply-cancel aria-label="Не отвечать">✕</button></div>
    <div class="ms-compose">
      <div class="ms-suggest" id="ms-suggest" hidden></div>
      <button type="button" class="icon-btn ms-attach" id="ms-attach" title="Прикрепить файл: картинку, zip, видео или документ до 2 ГБ (или вставьте Ctrl+V)" aria-label="Прикрепить файл">${CLIP_ICON}</button>
      <textarea id="ms-input" rows="1" maxlength="${TEXT_MAX}" placeholder="${esc(placeholder)}"></textarea>
      <span class="ms-left" id="ms-left" hidden></span>
      <button type="button" class="btn primary ms-send" id="ms-send" aria-label="Отправить" title="Отправить (Enter)">${SEND_ICON}</button>
    </div>`;
  wireAttachments(el);
  const box = el.querySelector("#ms-msgs");
  box.stick = true;
  let top = 0;
  box.addEventListener("scroll", () => {
    if (atEnd(box)) box.stick = true;
    else if (box.scrollTop < top) box.stick = false;
    top = box.scrollTop;
    paintDown(box);
    if (box.scrollTop < 240 && hasMore) loadOlder();
  }, { passive: true });
  box.addEventListener("load", () => { if (box.stick) toEnd(box); }, true);
  if (window.ResizeObserver) new window.ResizeObserver(() => { if (box.stick && box.clientHeight) toEnd(box); }).observe(box);
  el.querySelector(".ms-down").addEventListener("click", () => toEnd(box, true));
  const input = el.querySelector("#ms-input");
  input.value = draftBook()[c.id] || "";
  wireMessages(box, c);
  wireCompose(el, c);
  autoGrow(input);
  paintLeft(el);
}

function renderThread({ toBottom = false, quiet = false } = {}) {
  const el = $("#ms-thread");
  if (!el) return;
  const c = findChat(activeId);
  if (!c) { delete el.dataset.chat; el.innerHTML = `<div class="ms-empty">Выберите беседу слева</div>`; return; }
  const first = el.dataset.chat !== c.id || !el.querySelector("#ms-msgs");
  if (first) buildThread(el, c);
  const slot = el.querySelector(".ms-head-slot");
  const head = threadHeadHtml(c);
  if (slot.html !== head) {
    slot.html = head;
    slot.innerHTML = head;
    loadAvatars(slot);
    wireHead(slot, c);
  }
  paintReply(el);
  const box = el.querySelector("#ms-msgs");
  const stick = box.stick;
  const anchor = stick ? null : [...box.children].find(x => x.dataset.mid && x.getBoundingClientRect().bottom > box.getBoundingClientRect().top);
  const was = anchor?.getBoundingClientRect().top;
  const added = patchBlocks(box, messageBlocks(c));
  for (const { el: node, swap } of added) {
    loadAvatars(node);
    if (!first && !quiet && !swap && !anchor && node.matches(".ms-msg")) node.classList.add("ms-in");
  }
  fillReportCards(box);
  if (first && freshFrom !== null && box.querySelector(".ms-fresh")) {
    const mark = box.querySelector(".ms-fresh");
    box.scrollTop += mark.getBoundingClientRect().top - box.getBoundingClientRect().top - box.clientHeight * .3;
    box.stick = atEnd(box);
  } else if (first || toBottom || stick) toEnd(box, !first);
  else if (anchor?.isConnected) box.scrollTop += anchor.getBoundingClientRect().top - was;
  paintDown(box);
  find?.refresh();
  renderInfo();
}

async function loadOlder() {
  if (olderRun) return olderRun;
  if (!hasMore || !messages.length) return false;
  const id = activeId;
  olderRun = (async () => {
    try {
      const d = await apiGet(`/chats/${encodeURIComponent(id)}/messages`, { before: messages[0].id, limit: PAGE });
      if (activeId !== id) return false;
      const got = d.messages || [];
      messages = got.concat(messages);
      hasMore = !!d.has_more && got.length > 0;
      renderThread({ quiet: true });
      return true;
    } catch (_) { return false; }
  })();
  const ok = await olderRun;
  olderRun = null;
  return ok;
}

function takeMessages(d) {
  const fresh = d.messages || [];
  const from = fresh.length ? Number(fresh[0].id) : 0;
  const older = d.has_more ? messages.filter(m => Number(m.id) < from) : [];
  if (!older.length) hasMore = !!d.has_more;
  return older.concat(fresh);
}

function openFind() {
  const el = $("#ms-thread");
  const box = el?.querySelector("#ms-msgs");
  if (!box) return;
  const picked = String(window.getSelection() || "").trim();
  if (!find) {
    find = createFind({ stage: box.parentElement, box, older: loadOlder, hasMore: () => hasMore });
    const shut = find.close;
    find.onclose = () => { shut(); find = null; el.querySelector("[data-find-open]")?.classList.remove("active"); $("#ms-input")?.focus(); };
    el.querySelector("[data-find-open]")?.classList.add("active");
  }
  find.focus(picked.length > 1 && picked.length < 80 && !picked.includes("\n") ? picked : "");
}

document.addEventListener("keydown", e => {
  if (!(e.ctrlKey || e.metaKey) || e.code !== "KeyF" || state.activeTab !== "messages" || document.querySelector(".overlay")) return;
  e.preventDefault();
  openFind();
});


function autoGrow(t) { t.style.height = "auto"; t.style.height = `${Math.min(160, t.scrollHeight)}px`; }

function paintLeft(el) {
  const left = el.querySelector("#ms-left");
  const n = TEXT_MAX - el.querySelector("#ms-input").value.length;
  left.hidden = n > 300;
  left.classList.toggle("low", n < 40);
  if (n <= 300) rollText(left, n);
}

function paintReply(el) {
  const bar = el.querySelector("#ms-replybar");
  bar.hidden = !replyTo;
  if (replyTo) bar.querySelector("span").innerHTML = `Ответ <b>${esc(replyTo.author)}</b>: ${esc(replyTo.text.slice(0, 140))}`;
}

function wireHead(el, c) {
  el.querySelector("[data-info-toggle]")?.addEventListener("click", () => {
    if (slim(1280)) { drawer("info"); return; }
    setInfoOpen(!infoOpen());
    renderThread();
  });
  el.querySelector("[data-side-toggle]").addEventListener("click", () => drawer("side"));
  el.querySelector("[data-find-open]")?.addEventListener("click", () => { if (find) find.onclose(); else openFind(); });
  el.querySelectorAll(".ms-people [data-avatar-for]").forEach(b => b.addEventListener("click", () => openUserProfile(Number(b.dataset.avatarFor))));
  el.querySelector("[data-open-profile]")?.addEventListener("click", e => openUserProfile(Number(e.currentTarget.dataset.openProfile)));
  const clearDm = async both => {
    const who = c.peer ? c.peer.name : "собеседником";
    const q = both
      ? `Удалить всю переписку с ${who} у вас обоих? Вернуть нельзя.`
      : `Очистить переписку с ${who}? Она пропадёт только у вас, у собеседника останется.`;
    if (!await askConfirm(q)) return;
    try {
      await apiPost(`/chats/${encodeURIComponent(c.id)}/clear`, { both });
      toast(both ? "Переписка удалена у обоих" : "Переписка очищена", "success");
      activeId = "general";
      await refreshLists();
      await openChat(activeId);
    } catch (e) { toast(e.message, "error"); }
  };
  el.querySelector("[data-clear-dm]")?.addEventListener("click", () => clearDm(false));
  el.querySelector("[data-clear-dm-both]")?.addEventListener("click", () => clearDm(true));
  el.querySelector("[data-del-topic]")?.addEventListener("click", async () => {
    if (!await askConfirm(`Удалить тему «${c.title}» со всей перепиской? Вернуть нельзя.`)) return;
    try {
      await apiPost(`/topics/${c.topic_id}/delete`, {});
      activeId = "general";
      await refreshLists();
      await openChat(activeId);
    } catch (e) { toast(e.message, "error"); }
  });
  el.querySelector("[data-del-channel]")?.addEventListener("click", async () => {
    if (!await askConfirm(`Удалить канал «${c.channel_name}» со всеми темами и перепиской? Вернуть нельзя.`)) return;
    try {
      await apiPost(`/channels/${c.channel_id}/delete`, {});
      activeId = "general";
      await refreshLists();
      await openChat(activeId);
    } catch (e) { toast(e.message, "error"); }
  });
}

function reactPicker(btn, react) {
  document.querySelector(".ms-react-pop")?.remove();
  const pop = document.createElement("div");
  pop.className = "ms-react-pop";
  pop.innerHTML = REACTIONS.map((x, i) => `<button type="button" data-e="${x}" style="--i:${i}">${x}</button>`).join("");
  btn.closest(".ms-bubble-row").appendChild(pop);
  pop.addEventListener("click", ev => {
    const t = ev.target.closest("[data-e]");
    if (t) { pop.remove(); react(btn.dataset.reactPick, t.dataset.e); }
  });
  setTimeout(() => document.addEventListener("click", () => pop.remove(), { once: true }), 0);
}

function wireMessages(box, c) {
  const key = encodeURIComponent(c.id);
  const findMsg = id => messages.find(x => String(x.id) === String(id));
  const react = async (mid, emoji) => {
    const m = findMsg(mid);
    if (!m) return;
    try {
      const r = await apiPost(`/chats/${key}/messages/${mid}/react`, { emoji });
      m.reactions = r.reactions || [];
      renderThread();
      const chip = [...box.querySelectorAll(`[data-react="${mid}"]`)].find(b => b.dataset.emoji === emoji);
      if (chip && !still()) chip.animate([{ transform: "scale(.6)" }, { transform: "scale(1.18)", offset: .55 }, { transform: "none" }], { duration: 340, easing: "cubic-bezier(.3,1.3,.5,1)" });
    } catch (e) { toast(e.message, "error"); }
  };
  const acts = {
    reply: b => {
      const m = findMsg(b.dataset.reply);
      if (!m) return;
      replyTo = { id: m.id, author: m.author, text: m.text || (m.attach ? `📎 ${m.attach.name || "вложение"}` : "") };
      paintReply($("#ms-thread"));
      $("#ms-input").focus();
    },
    react: b => react(b.dataset.react, b.dataset.emoji),
    reactPick: b => reactPicker(b, react),
    copy: async b => {
      try { await navigator.clipboard.writeText(findMsg(b.dataset.copy)?.text || ""); railDone(b, "Готово"); }
      catch (_) { toast("Не удалось скопировать.", "error"); }
    },
    pin: async b => {
      try {
        const r = await apiPost(`/chats/${key}/messages/${b.dataset.pin}/pin`, {});
        const m = findMsg(b.dataset.pin);
        if (m) m.pinned = r.pinned;
        toast(r.pinned ? "Сообщение закреплено." : "Сообщение откреплено.");
        await loadInfo(c.id);
        renderThread();
      } catch (e) { toast(e.message, "error"); }
    },
    goto: b => gotoMessage(b.dataset.goto),
    rep: b => openReportDetail(b.dataset.rep),
    del: async b => {
      const m = findMsg(b.dataset.del);
      if (!await askConfirm(m && !m.mine ? `Удалить сообщение ${m.author}? Текст сотрётся у всех.` : "Удалить сообщение? Текст сотрётся у всех.")) return;
      b.disabled = true;
      try {
        await apiPost(`/chats/${key}/messages/${b.dataset.del}/delete`, {});
        messages = messages.filter(x => x !== m);
        renderThread();
      } catch (e) { toast(e.message, "error"); b.disabled = false; }
    },
    retry: b => {
      const o = outbox.find(x => x.id === b.dataset.retry);
      if (o) { o.status = "sending"; renderThread({ quiet: true }); sendChain = sendChain.then(() => deliver(o)); }
    },
    drop: b => {
      const i = outbox.findIndex(x => x.id === b.dataset.drop);
      if (i >= 0) outbox.splice(i, 1);
      renderThread();
    },
  };
  box.addEventListener("click", e => {
    const b = e.target.closest("button");
    if (!b || !box.contains(b)) return;
    const name = Object.keys(acts).find(k => b.dataset[k] !== undefined);
    if (!name) return;
    if (name === "reactPick") e.stopPropagation();
    acts[name](b);
  });
}

function queueText(c, text) {
  const o = { key: c.id, id: `tmp-${++tmpSeq}`, text, reply: replyTo, created_at: new Date().toISOString(), mine: true, status: "sending" };
  outbox.push(o);
  replyTo = null;
  freshFrom = null;
  renderThread({ toBottom: true });
  sendChain = sendChain.then(() => deliver(o));
}

function landed(id, r) {
  if (activeId === id) messages = takeMessages(r);
  const list = r.messages || [];
  const c = findChat(id);
  const target = c && (c._topic || chats.find(x => x.id === id));
  if (target && list.length) target.last = list[list.length - 1];
  renderList();
}

async function deliver(o) {
  if (!outbox.includes(o)) return;
  try {
    const r = await apiPost(`/chats/${encodeURIComponent(o.key)}/messages`, { text: o.text, reply_to: o.reply ? o.reply.id : null });
    outbox.splice(outbox.indexOf(o), 1);
    landed(o.key, r);
  } catch (e) {
    o.status = "failed";
    o.error = String(e.message || "нет связи").replace(/[.…]+$/, "");
    if (activeId !== o.key) toast(`Сообщение не отправилось: ${o.error}.`, "error");
  }
  if (activeId === o.key) renderThread({ quiet: true });
}

function wireCompose(el, c) {
  const input = el.querySelector("#ms-input");
  const suggest = el.querySelector("#ms-suggest");
  const pendingBox = el.querySelector("#ms-pending");
  const sendBtn = el.querySelector("#ms-send");
  el.querySelector("[data-reply-cancel]").addEventListener("click", () => { replyTo = null; paintReply(el); });
  const setPending = file => {
    if (file && tooBig(file, { anyFile: true, maxMb: FILE_MAX_MB })) return;
    pendingFile = file;
    renderPending(pendingBox, file, () => setPending(null));
    input.focus();
  };
  renderPending(pendingBox, pendingFile, () => setPending(null));
  el.querySelector("#ms-attach").addEventListener("click", async () => {
    const file = await pickFile();
    if (file) setPending(file);
  });
  input.addEventListener("paste", e => {
    const file = pastedFile(e);
    if (file) { e.preventDefault(); setPending(file); }
  });
  const refill = text => { input.value = text; autoGrow(input); paintLeft(el); setDraft(c.id, text); };
  const send = async () => {
    const text = input.value.trim();
    const file = pendingFile;
    if (sendBtn.disabled || (!text && !file)) return;
    refill("");
    suggest.hidden = true;
    if (!file) { queueText(c, text); return; }
    sendBtn.disabled = true;
    sendBtn.innerHTML = glyph("send");
    try {
      const r = await apiUpload(`/chats/${encodeURIComponent(c.id)}/attach`, file, { text, reply_to: String(replyTo ? replyTo.id : "") });
      landed(c.id, r);
      if (activeId !== c.id) return;
      pendingFile = null;
      replyTo = null;
      freshFrom = null;
      renderPending(pendingBox, null, () => { });
      renderThread({ toBottom: true });
      input.focus();
    } catch (e) {
      if (activeId === c.id) refill(text); else setDraft(c.id, text);
      toast(`Не отправилось: ${e.message}`, "error");
    } finally { sendBtn.disabled = false; sendBtn.innerHTML = SEND_ICON; }
  };
  sendBtn.addEventListener("click", send);
  input.addEventListener("input", () => {
    autoGrow(input);
    paintLeft(el);
    setDraft(c.id, input.value);
    updateSuggest(input, suggest, c);
  });
  input.addEventListener("keydown", e => {
    if (!suggest.hidden && (e.key === "Enter" || e.key === "Tab")) {
      const first = suggest.querySelector("[data-pick]");
      if (first) { e.preventDefault(); pickMention(input, suggest, first.dataset.pick); return; }
    }
    if (e.key === "Escape") {
      if (suggest.hidden && replyTo) { replyTo = null; paintReply(el); }
      suggest.hidden = true;
      return;
    }
    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); }
  });
}

function updateSuggest(input, box, c) {
  const before = input.value.slice(0, input.selectionStart);
  const m = before.match(/(^|\s)@([\p{L}\d_]*)$/u);
  if (!m) { box.hidden = true; return; }
  const q = m[2].toLowerCase();
  const pool = c.kind === "dm" ? (c.participants || []).filter(p => String(p.telegram_id) !== String(state.telegramId)) : people;
  const hits = pool.filter(p => String(p.name).toLowerCase().includes(q)).slice(0, 6);
  if (!hits.length) { box.hidden = true; return; }
  box.innerHTML = hits.map(p => `<button type="button" class="ms-pick" data-pick="${esc(p.name)}"><span class="avatar-bubble" data-avatar-for="${p.telegram_id}">${initial(p.name)}</span>${esc(p.name)}</button>`).join("");
  box.hidden = false;
  loadAvatars(box);
  box.querySelectorAll("[data-pick]").forEach(b => b.addEventListener("mousedown", e => { e.preventDefault(); pickMention(input, box, b.dataset.pick); }));
}

function pickMention(input, box, name) {
  const pos = input.selectionStart;
  const before = input.value.slice(0, pos).replace(/@([\p{L}\d_]*)$/u, `@${name.replace(/\s+/g, "_")} `);
  input.value = before + input.value.slice(pos);
  input.setSelectionRange(before.length, before.length);
  input.dispatchEvent(new window.Event("input"));
  box.hidden = true;
  input.focus();
}


function renderPicker() {
  const q = ($("#ms-picker-q")?.value || "").trim().toLowerCase();
  const list = $("#ms-picker-list");
  const hits = people.filter(p => !q || `${p.name} ${p.username || ""}`.toLowerCase().includes(q));
  list.innerHTML = hits.length ? hits.map(p => `
    <button type="button" class="ms-pick" data-dm="${p.telegram_id}">
      <span class="avatar-bubble" data-avatar-for="${p.telegram_id}">${initial(p.name)}</span>
      <span>${esc(p.name)}${p.username ? ` <i>@${esc(p.username)}</i>` : ""}</span>
    </button>`).join("") : `<div class="ms-empty-list">Никого не нашлось</div>`;
  loadAvatars(list);
  list.querySelectorAll("[data-dm]").forEach(b => b.addEventListener("click", () => startDm(Number(b.dataset.dm))));
}

let pendingDm = null;
export function openDmWith(telegramId) {
  if ($("#ms-list") && chats.length) startDm(telegramId);
  else pendingDm = telegramId;
}

let pendingKey = null;
export function openChatKey(key) {
  if ($("#ms-list") && chats.length && findChat(key)) openChat(key);
  else pendingKey = key;
}

async function startDm(telegramId) {
  $("#ms-picker").hidden = true;
  try {
    const c = await apiPost("/chats/dm", { telegram_id: telegramId });
    if (!chats.some(x => x.id === c.id)) chats.push(c);
    await openChat(c.id);
    $("#ms-input")?.focus();
  } catch (e) { toast(e.message, "error"); }
}


async function openNewChannelDialog() {
  const overlay = openSheet(`<h2>Новый канал</h2>${dialogSkeletonHtml(4)}`);
  const sheet = overlay.querySelector(".sheet");
  sheet.classList.add("ms-channel-sheet");
  let titles = [];
  try { titles = (await apiGet("/channels/titles")).titles || []; } catch (_) { }
  const taken = new Set(channels.map(c => c.title_id).filter(Boolean));
  sheet.innerHTML = `
    <h2>Новый канал</h2>
    <p class="tn-hint">Канал — как папка с темами. Можно сделать канал под тайтл (будет постер) или просто по теме: «Звук», «Общие вопросы». Первая тема «Общее» появится сама.</p>
    <form class="ms-channel-form" id="ms-cf">
      <input id="ms-cf-name" type="text" maxlength="120" placeholder="Своё название, например «Звук»" aria-label="Название канала">
      <button class="btn primary" type="submit">Создать</button>
    </form>
    ${titles.length ? `<div class="ms-cf-label">или под тайтл</div>
    <div class="ms-cf-titles">
      ${titles.map(t => `
        <button type="button" class="ms-cf-title${taken.has(t.id) ? " taken" : ""}" data-title="${t.id}"${taken.has(t.id) ? " disabled title=\"Канал уже есть\"" : ""}>
          ${t.poster_url ? `<img src="${posterSrc(t.poster_url)}" alt="">` : `<span class="ms-chat-av channel">${HASH_ICON}</span>`}
          <span><b>${esc(t.name)}</b><i>${esc(t.season || "")}${taken.has(t.id) ? " · канал уже есть" : ""}</i></span>
        </button>`).join("")}
    </div>` : ""}
    <div class="sheet-actions"><button class="btn" data-close>Отмена</button></div>`;
  sheet.querySelector("[data-close]").addEventListener("click", () => overlay.remove());
  const create = async body => {
    try {
      const r = await apiPost("/channels", body);
      overlay.remove();
      await refreshLists();
      expanded.add(r.id);
      const ch = channels.find(x => x.id === r.id);
      if (ch && ch.topics && ch.topics[0]) await openChat(ch.topics[0].id); else renderList();
      toast("Канал создан.");
    } catch (e) { toast(e.message, "error"); }
  };
  sheet.querySelector("#ms-cf").addEventListener("submit", e => {
    e.preventDefault();
    const name = sheet.querySelector("#ms-cf-name").value.trim();
    if (name) create({ name });
  });
  sheet.querySelectorAll("[data-title]").forEach(b => b.addEventListener("click", () => create({ title_id: Number(b.dataset.title) })));
}


async function loadInfo(id) {
  try {
    const d = await apiGet(`/chats/${encodeURIComponent(id)}/info`);
    if (activeId === id) info = d;
  } catch (_) { info = null; }
}

async function openChat(id) {
  drawer(null);
  activeId = id;
  messages = [];
  pendingFile = null;
  replyTo = null;
  info = null;
  hasMore = false;
  freshFrom = null;
  missed = 0;
  awayMark = false;
  find?.close();
  find = null;
  const infoReady = loadInfo(id);
  renderList();
  const el = $("#ms-thread");
  delete el.dataset.chat;
  el.innerHTML = dialogSkeletonHtml(5);
  try {
    const d = await apiGet(`/chats/${encodeURIComponent(id)}/messages`);
    if (activeId !== id) return;
    messages = d.messages || [];
    hasMore = !!d.has_more;
    const c = findChat(id);
    const unread = (c && (c._topic || c).unread) || 0;
    if (unread) freshFrom = messages.filter(m => !m.mine).slice(-unread)[0]?.id ?? null;
    markRead(id);
    renderThread();
    $("#ms-input")?.focus();
    infoReady.then(() => { if (activeId === id) renderThread(); });
  } catch (e) {
    if (activeId !== id) return;
    el.innerHTML = `<div class="ms-empty">Не удалось открыть беседу: ${esc(e.message)}</div>`;
    renderInfo();
  }
}

function markRead(id) {
  const c = findChat(id);
  const target = c && (c._topic || chats.find(x => x.id === id));
  if (!target || !target.unread) return;
  target.unread = 0;
  target.mentions = 0;
  if (c._channel) recountChannel(c._channel);
  renderList();
  updateNavBadge();
  apiPost(`/chats/${encodeURIComponent(id)}/read`, { last_id: messages.length ? messages[messages.length - 1].id : null }).catch(() => { });
}

function updateNavBadge() {
  const btn = document.querySelector('.tab-btn[data-tab="messages"]');
  if (!btn) return;
  const n = chats.reduce((s, c) => s + (c.unread || 0), 0) + channels.reduce((s, c) => s + (c.unread || 0), 0);
  let b = btn.querySelector(".tab-badge");
  if (!n) { b?.remove(); return; }
  if (!b) { b = document.createElement("span"); b.className = "tab-badge"; btn.appendChild(b); }
  b.textContent = n > 99 ? "99+" : String(n);
}

async function refreshLists() {
  const d = await apiGet("/chats");
  const pending = chats.filter(c => c.kind === "dm" && !c.last && !(d.chats || []).some(x => x.id === c.id));
  chats = (d.chats || []).concat(pending);
  channels = d.channels || [];
  people = d.people || people;
  canModerate = !!d.can_moderate;
  canCreateChannel = !!d.can_create_channel;
  canDeleteThreads = d.can_delete_threads === undefined ? canModerate : !!d.can_delete_threads;
  renderList();
  updateNavBadge();
}

async function poll() {
  if (!document.querySelector("#ms-list")?.isConnected || document.hidden) return;
  if (document.activeElement && document.activeElement.closest?.("[data-new-topic]")) return;
  try {
    await refreshLists();
    if (activeId) {
      const id = activeId;
      const r = await apiGet(`/chats/${encodeURIComponent(id)}/messages`);
      if (activeId !== id || olderRun || outgoing(id).some(o => o.status === "sending")) return;
      const last = messages.length ? Number(messages[messages.length - 1].id) : 0;
      const fresh = takeMessages(r);
      const came = fresh.filter(m => !m.mine && Number(m.id) > last);
      const box = $("#ms-msgs");
      const looking = state.activeTab === "messages" && document.hasFocus();
      const sig = list => list.map(m => `${m.id}:${m.kind}:${m.pinned ? 1 : 0}:${(m.reactions || []).map(r => r.emoji + r.count).join("")}`).join("|");
      const changed = sig(fresh) !== sig(messages);
      if (changed) {
        messages = fresh;
        if (came.length && !looking && !awayMark) { freshFrom = came[0].id; awayMark = true; }
        if (box && !box.stick && came.length) {
          if (!missed && looking) freshFrom = came[0].id;
          missed += came.length;
        }
        renderThread();
      }
      if (looking) awayMark = false;
      if (looking && box?.stick) markRead(id);
    }
  } catch (_) { }
}


async function fillReportCards(root) {
  for (const b of root.querySelectorAll("[data-rep]:not([data-filled])")) {
    b.dataset.filled = "1";
    const id = b.dataset.rep;
    let r = reportCache.get(id);
    if (r === undefined) {
      try { r = await apiGet(`/report/${encodeURIComponent(id)}`); } catch (_) { r = null; }
      reportCache.set(id, r);
    }
    if (!b.isConnected) continue;
    if (!r) { b.remove(); continue; }
    const src = posterSrc(r.poster_url);
    b.querySelector(".ms-rep-poster").outerHTML = src ? `<img class="ms-rep-poster" src="${src}" alt="">` : `<span class="ms-rep-poster"></span>`;
    b.querySelector(".ms-rep-t").innerHTML = `<b>${esc(id)} · ${esc(r.title)}</b><span>${esc(String(r.status_label || "").replace(/^\S+\s/, ""))}${r.deadline ? ` · до ${esc(r.deadline.slice(8, 10))}.${esc(r.deadline.slice(5, 7))}` : ""}</span>`;
  }
}

async function gotoMessage(id) {
  drawer(null);
  const at = () => document.querySelector(`.ms-msg[data-mid="${Number(id)}"]`);
  let el = at();
  for (let i = 0; !el && hasMore && i < 40 && Number(id) < Number(messages[0]?.id || 0); i++) {
    if (!await loadOlder()) break;
    el = at();
  }
  if (!el) { toast("Этого сообщения уже нет."); return; }
  el.scrollIntoView({ block: "center", behavior: "smooth" });
  el.classList.remove("flash");
  void el.offsetWidth;
  el.classList.add("flash");
}

function renderInfo() {
  const box = $("#ms-info");
  const layout = document.querySelector(".ms-layout");
  if (!box || !layout) return;
  const c = findChat(activeId);
  layout.classList.toggle("info-open", infoOpen() && !!c);
  const open = (infoOpen() || layout.dataset.over === "info") && !!c;
  if (!open) { box.innerHTML = box.html = ""; return; }
  const members = c.kind === "dm" ? [c.peer].filter(Boolean) : (c.participants || []);
  const pinned = info ? info.pinned : [];
  const files = info ? info.files : [];
  const html = `
    <div class="ms-info-head">${chatAvatarHtml(c, true)}<div><b>${esc(c.kind === "topic" ? `${c.channel_name} › ${c.title}` : c.title)}</b><span>${c.kind === "general" ? "вся команда" : c.kind === "dm" ? "личная переписка" : "тема канала"}</span></div></div>
    <div class="ms-info-sec"><h4>Закреплено${pinned.length ? ` · ${pinned.length}` : ""}</h4>
      ${pinned.length ? pinned.map(m => `<button type="button" class="ms-pin-item" data-goto="${m.id}"><b>${esc(m.author)} · ${esc(relTime(m.created_at))}</b><span>${esc((m.text || (m.attach ? `📎 ${m.attach.name}` : "")).slice(0, 160))}</span></button>`).join("")
        : `<div class="ms-info-empty">${info && info.can_pin ? "Наведите на сообщение → 📌, чтобы закрепить важное." : "Пока ничего не закреплено."}</div>`}
    </div>
    <div class="ms-info-sec"><h4>Файлы${info && info.files_total ? ` · ${info.files_total}` : ""}</h4>
      ${files.length ? files.slice(0, 8).map(m => `<button type="button" class="ms-file-item" data-goto="${m.id}"><i>${m.attach.kind === "image" ? "🖼" : "📄"}</i><span><b>${esc(m.attach.name || "файл")}</b><em>${esc(m.author)} · ${esc(relTime(m.created_at))}</em></span></button>`).join("")
        : `<div class="ms-info-empty">Картинок и файлов пока нет.</div>`}
    </div>
    ${c.kind !== "dm" && members.length ? `<div class="ms-info-sec"><h4>Участники · ${members.length}</h4>${members.slice(0, 30).map(p => `<button type="button" class="ms-mem" data-open-profile="${p.telegram_id}"><span class="avatar-bubble" data-avatar-for="${p.telegram_id}">${initial(p.name)}</span><span>${esc(p.name)}</span></button>`).join("")}</div>` : ""}`;
  if (box.html === html) return;
  box.html = html;
  box.innerHTML = html;
  loadAvatars(box);
  box.querySelectorAll("[data-goto]").forEach(b => b.addEventListener("click", () => gotoMessage(b.dataset.goto)));
  box.querySelectorAll("[data-open-profile]").forEach(b => b.addEventListener("click", () => openUserProfile(Number(b.dataset.openProfile))));
}

function shellHtml() {
  return `
    <div class="ms-layout">
      <aside class="ms-side">
        <div class="ms-side-head">
          <div class="ms-side-title"><h1>Сообщения</h1><button type="button" class="btn ms-new" id="ms-new" title="Написать человеку лично">${PLUS_ICON}Новый диалог</button></div>
          <div class="ms-picker" id="ms-picker" hidden>
            <input type="search" id="ms-picker-q" placeholder="Кому написать?" aria-label="Кому написать">
            <div class="ms-picker-list" id="ms-picker-list"></div>
          </div>
          <label class="fd-search ms-search">
            <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>
            <input type="search" id="ms-q" placeholder="Канал, тема, человек, текст…" aria-label="Поиск по беседам" value="${esc(query)}">
          </label>
          <div class="seg-toggle ms-filters" role="group" aria-label="Фильтр бесед">
            ${[["all", "Все"], ["unread", "Непрочитанные"], ["mentions", "Упоминания"]].map(([k, l]) => `<button type="button" class="seg-btn${filter === k ? " active" : ""}" data-ms-filter="${k}">${l}</button>`).join("")}
          </div>
        </div>
        <div class="ms-list" id="ms-list"></div>
      </aside>
      <section class="ms-thread" id="ms-thread"></section>
      <div class="ms-shade"></div>
      <aside class="ms-info" id="ms-info"></aside>
    </div>`;
}

export async function loadMessages() {
  const root = $("#messages-body");
  root.innerHTML = shellHtml();
  root.querySelector("#ms-q").addEventListener("input", e => { query = e.target.value; renderList(); });
  root.querySelectorAll("[data-ms-filter]").forEach(b => b.addEventListener("click", () => {
    filter = b.dataset.msFilter;
    root.querySelectorAll("[data-ms-filter]").forEach(x => x.classList.toggle("active", x === b));
    renderList();
  }));
  $("#ms-list").innerHTML = dialogSkeletonHtml(6);
  root.querySelector(".ms-shade").addEventListener("click", () => drawer(null));
  root.querySelector(".ms-layout").addEventListener("keydown", e => { if (e.key === "Escape" && !e.defaultPrevented) drawer(null); });
  root.querySelector("#ms-new").addEventListener("click", () => {
    const pk = $("#ms-picker");
    pk.hidden = !pk.hidden;
    if (!pk.hidden) { renderPicker(); $("#ms-picker-q").focus(); }
  });
  root.querySelector("#ms-picker-q").addEventListener("input", renderPicker);
  root.querySelector("#ms-picker-q").addEventListener("keydown", e => { if (e.key === "Escape") $("#ms-picker").hidden = true; });
  try {
    await refreshLists();
  } catch (e) {
    $("#ms-list").innerHTML = `<div class="ms-empty-list">Не удалось загрузить беседы: ${esc(e.message)}</div>`;
    return false;
  }
  if (!activeId || !findChat(activeId)) activeId = chats[0] ? chats[0].id : null;
  if (pendingDm) { const tid = pendingDm; pendingDm = null; await startDm(tid); }
  else if (pendingKey && findChat(pendingKey)) { const k = pendingKey; pendingKey = null; await openChat(k); }
  else if (activeId) await openChat(activeId); else renderThread();
  window.clearInterval(pollTimer);
  pollTimer = window.setInterval(poll, POLL_MS);
}

document.addEventListener("chat-mute-changed", () => renderList());
