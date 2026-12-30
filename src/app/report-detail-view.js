import { voiceSlotHtml } from "./voice-sample.js";
import { apiGet, apiPost, apiBlob, openSheet, toast, dialogSkeletonHtml } from "./api.js";
import { AUDIO_RE } from "./media-formats.js";
import { attachHtml } from "./attachments.js";
import { can, state } from "./state.js";
import { actionLabel, cleanDetail, nameByUsername } from "./people-names.js";
import { productionNow } from "./report-now-core.js";
import { classifyFiles, isFinalFile, isVideoFile, seriesWay, spanWords, deadlineKpi, teamState, groupEvents } from "./report-overview-core.js";
import { relTime, esc, initials, parseNoteTime, formatWhen, STATUS_COLOR_VAR, plural } from "./utils.js";
import { loadAssignable, userOptionsHtml } from "./titles-admin.js";
import { decodeSubs } from "./subs-core.js";
import { countDubberLines, assTimedLines, compareTally } from "./subs-actors-core.js";
import { loadAvatars } from "./profile.js";
import { linkifyProject } from "./deeplink-core.js";
import { imgProxy } from "./title-page.js";
import { artSlidesHtml } from "./art-slides.js";
import { iconHtml } from "./icons.js";
import { still } from "./motion.js";

export const FILE_ICONS = { photo: "🖼", video: "🎬", audio: "🎵", voice: "🎙", document: "📄" };
export const rawIcon = name => {
  const n = String(name || "").toLowerCase();
  if (/\.(mkv|mp4|mov|avi|webm|m4v|ts)$/.test(n)) return FILE_ICONS.video;
  if (/\.(ass|ssa|srt|vtt)$/.test(n)) return FILE_ICONS.document;
  if (AUDIO_RE.test(n)) return FILE_ICONS.audio;
  if (n.endsWith(".torrent")) return "⬇";
  return "📎";
};
export const RAW_SUBS_RE = /\.(ass|ssa|srt)$/i;
const svg = d => `<svg viewBox="0 0 24 24" aria-hidden="true">${d}</svg>`;
export const FILE_ACT_ICONS = {
  lines: svg('<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>'),
  dubbers: svg('<circle cx="9" cy="8" r="3.2"/><path d="M3.5 19c.8-3.2 3-5 5.5-5s4.7 1.8 5.5 5M16 6.5a3 3 0 0 1 0 5M18.5 4a6.5 6.5 0 0 1 0 10"/>'),
  play: svg('<path d="M8 5.5v13l10.5-6.5z"/>'),
  qc: svg('<path d="M3 12h3l2.5-6 4 12 3-9 2 3H21"/>'),
  send: svg('<path d="M21 3 10 14M21 3l-7 18-4-7-7-4z"/>'),
  download: svg('<path d="M12 4v11m0 0-4.5-4.5M12 15l4.5-4.5M5 20h14"/>'),
  trash: svg('<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/>'),
};
export const prettySize = label => String(label || "").replace(/\.0(?=\s)/, "").replace(/(\d)\.(\d)/, "$1,$2");

const NOTE_INLINE_TC = /(^|[^\w:/.])(\d{1,2}:[0-5]\d(?::[0-5]\d)?)(?![\w:])/g;
const NOTE_INLINE_AT = /(^|[^\w@])@([A-Za-z][A-Za-z0-9_]{3,31})\b/g;
export function decorateNote(escapedHtml) {
  return String(escapedHtml).split(/(<a [^>]*>.*?<\/a>)/).map(part => part.startsWith("<a ") ? part : part
    .replace(NOTE_INLINE_TC, (_, pre, tc) => `${pre}<span class="note-time inline" role="button" data-seek="${tc.split(":").reduce((acc, x) => acc * 60 + Number(x), 0)}" title="Перемотать дорожку на ${tc}">${tc}</span>`)
    .replace(NOTE_INLINE_AT, (_, pre, nick) => `${pre}<span class="note-mention" data-peek="nick:${nick}">@${nick}</span>`)).join("");
}

const TALLY_RE = /([^\s—–\-:\d,;][^—–\n]*?)\s*[—–-]\s*(\d+)(?=[\s,;]|$)/g;
const TALLY_FILLER_RE = /\s+(?:вместе|хором|все|together)\s*$/i;
const TALLY_JOIN_RE = /\s*(?:[;,/&+]|\s(?:и|and)\s)\s*/i;
export function rosterPeople(assignees = [], users = []) {
  const seen = new Map();
  for (const u of [...(assignees || []), ...(users || [])]) {
    const id = String(u.telegram_id || "");
    if (!id || seen.has(id)) continue;
    seen.set(id, { id, name: u.first_name || u.display_name || u.name || u.username || "", names: [u.first_name, u.display_name, u.name, u.username].filter(Boolean) });
  }
  return [...seen.values()];
}
const rosterKey = name => String(name || "").split(/\s+/).filter(Boolean).join(" ").toLowerCase().split("ё").join("е").slice(0, 60);
export function rosterMatch(name, roster) {
  if (!roster) return null;
  const key = rosterKey(name);
  const byId = id => roster.people.find(p => p.id === String(id)) || { id: String(id), name: "" };
  const bound = roster.aliases[key];
  if (bound != null) return byId(bound);
  // "Трагик вместе" / "трагик (хором)" — a bound alias as a whole word of the name.
  const words = key.split(/[^a-zа-я0-9_]+/i).filter(Boolean);
  const viaAlias = [...new Set(Object.entries(roster.aliases).filter(([a]) => words.includes(a)).map(([, id]) => String(id)))];
  if (viaAlias.length === 1) return byId(viaAlias[0]);
  const norm = roster.people.map(p => ({ p, ks: p.names.map(rosterKey) }));
  const pick = test => { const hit = norm.filter(({ ks }) => ks.some(test)); return hit.length === 1 ? hit[0].p : null; };
  const prefix = (a, b) => { let i = 0; while (i < a.length && a[i] === b[i]) i++; return i; };
  return pick(k => k === key)
    || pick(k => k.startsWith(key) || key.startsWith(k) && k.length >= 3)
    || pick(k => k.split(/[_\s.-]+/).includes(key))
    || pick(k => prefix(k, key) >= 3);
}

const castArtCache = new Map();
/** telegram_id → images of every character they voice in this title, in the title's order. Cached per title. */
export function titleCastArt(titleId) {
  if (!castArtCache.has(titleId)) {
    castArtCache.set(titleId, apiGet(`/titles/${titleId}`).then(t => {
      const art = new Map();
      for (const c of t.characters || []) {
        const tid = c.voiced_by && String(c.voiced_by.telegram_id || "");
        if (tid && c.image_url && !c.image_url.includes("/missing")) art.set(tid, [...(art.get(tid) || []), c.image_url]);
      }
      return art;
    }).catch(() => { castArtCache.delete(titleId); return null; }));
  }
  return castArtCache.get(titleId);
}

/** The episode's roll: an .ass among raws or report files, preferring names with "роли"/"роспись", never "надписи". */
export function rollFilePath(publicId, raws, files) {
  const cands = [];
  for (const r of (raws && raws.raws) || []) {
    for (const f of r.files || []) if (ASS_NAME_RE.test(f.name || "")) cands.push({ name: f.name, path: rawFilePath(r.kind, f) });
  }
  for (const f of (files && files.files) || []) {
    if (ASS_NAME_RE.test(f.file_name || "")) cands.push({ name: f.file_name, path: `/report/{id}/files/${f.id}/download` });
  }
  const ok = cands.filter(c => !SIGNS_NAME_RE.test(c.name));
  const best = ok.find(c => /рол|роспис|role|cast/i.test(c.name)) || ok[0];
  return best ? best.path.replace("{id}", publicId) : null;
}

const rollCountCache = new Map();
export function rollCount(publicId, titleId, raws, files, aliases) {
  const path = rollFilePath(publicId, raws, files);
  if (!path) return Promise.resolve(null);
  const key = `${path}|${JSON.stringify(aliases || {})}`;
  if (!rollCountCache.has(key)) {
    rollCountCache.set(key, Promise.all([titleId ? apiGet(`/titles/${titleId}`) : {}, loadAssignable(), apiBlob(path)]).then(async ([title, users, blob]) => {
      const text = decodeSubs(await blob.arrayBuffer());
      return { count: countDubberLines(text, title.characters || [], users, aliases), timed: assTimedLines(text) };
    }).catch(() => { rollCountCache.delete(key); return null; }));
  }
  return rollCountCache.get(key);
}

export function tallyFit(roll, tally) {
  const c = roll && compareTally(roll.count, tally, roll.timed);
  if (!c || c.unmatched.length) return "";
  return c.same ? "ok" : c.firstOnly ? "first" : "off";
}

/** telegram_id → images of the characters they voice in the roll, most lines first. Cached per roll file. */
export async function rollArt(publicId, titleId, raws, files, aliases) {
  const roll = await rollCount(publicId, titleId, raws, files, aliases);
  if (!roll) return null;
  const art = new Map();
  for (const p of roll.count.people) {
    const urls = p.characters.map(c => c.image_url).filter(u => u && !u.includes("/missing"));
    if (urls.length) art.set(String(p.telegram_id), urls);
  }
  return art.size ? art : null;
}

// Newest note that is a tally ("Имя - 12, ..."), names resolved to people for comparing with the file.
export function latestTally(list, roster) {
  const note = (list || []).filter(n => tallyHtml(n.text || "")).sort((a, b) => String(b.created_at || "").localeCompare(String(a.created_at || "")))[0];
  if (!note) return null;
  const rows = [...String(note.text).matchAll(TALLY_RE)].map(m => {
    const name = m[1].trim();
    const parts = name.split(TALLY_JOIN_RE).map(x => x.replace(TALLY_FILLER_RE, "").trim()).filter(Boolean);
    const bound = roster && roster.aliases && roster.aliases[rosterKey(name)] != null;
    if (parts.length > 1 && !bound) {
      const ids = parts.map(part => rosterMatch(part, roster)).map(w => (w && w.id ? String(w.id) : ""));
      return { name, n: Number(m[2]), telegram_id: "", ids: ids.filter(Boolean), group: ids.every(Boolean) ? [...new Set(ids)].sort() : null };
    }
    const who = rosterMatch(name, roster);
    return { name, n: Number(m[2]), telegram_id: who && who.id ? who.id : "" };
  });
  return { author: note.author_name || note.author || "", when: note.created_at ? relTime(note.created_at) : "", rows };
}

const tallyKey = tally => tally.rows
  .map(r => `${r.group ? r.group.join("+") : r.telegram_id || rosterKey(r.name)}=${r.n}`).sort().join("|");

export function findTallyRepeat(text, notes, roster) {
  const next = latestTally([{ text }], roster);
  if (!next) return null;
  const old = (notes || []).filter(n => tallyHtml(n.text || "")).sort((a, b) => String(b.created_at || "").localeCompare(String(a.created_at || "")));
  if (!old.length) return null;
  const total = t => t.rows.reduce((acc, r) => acc + r.n, 0);
  const seen = old.map(note => ({ note, tally: latestTally([note], roster) }));
  const same = seen.find(x => tallyKey(x.tally) === tallyKey(next));
  const hit = same || seen[0];
  return { note: hit.note, same: !!same, next, old: hit.tally, author: hit.tally.author, when: hit.tally.when, oldTotal: total(hit.tally), newTotal: total(next) };
}

export function personLines(notes, roster, telegramId) {
  const tally = latestTally(notes, roster);
  const me = String(telegramId || "");
  if (!tally || !me) return null;
  const mine = tally.rows.filter(r => String(r.telegram_id) === me || (r.ids || []).includes(me));
  if (!mine.length) return null;
  const sum = rows => rows.reduce((acc, r) => acc + r.n, 0);
  return { n: sum(mine), total: sum(tally.rows) };
}

export function tallyHtml(text, roster = null) {
  const rows = [...String(text).matchAll(TALLY_RE)].map(m => ({ name: m[1].trim(), n: Number(m[2]) }));
  if (rows.length < 2) return null;
  if (String(text).replace(TALLY_RE, "").replace(/[\s,;]/g, "")) return null;
  const max = Math.max(...rows.map(r => r.n)) || 1;
  const sum = rows.reduce((acc, r) => acc + r.n, 0);
  const tile = r => {
    const parts = String(r.name).split(TALLY_JOIN_RE).map(x => x.replace(TALLY_FILLER_RE, "").trim()).filter(Boolean);
    const bound = roster && roster.aliases[rosterKey(r.name)] != null;
    const group = parts.length > 1 && !bound ? parts.map(part => ({ part, who: rosterMatch(part, roster) })) : null;
    const who = group ? (group.every(g => g.who) ? { id: "", name: group.map(g => g.who.name || g.part).join(", ") } : null) : rosterMatch(r.name, roster);
    const tipLine = (w, label) => w ? `${label}|${(w.names || [w.name]).find(x => x && rosterKey(x) !== rosterKey(label)) || ""}` : `${label}|не узнали${roster && roster.canBind ? " · нажмите" : ""}`;
    const canBind = roster && roster.canBind;
    const bubble = (w, label) => `<span class="avatar-bubble${w ? "" : " unk"}"${w && w.id ? ` data-avatar-for="${esc(w.id)}"` : ""}>${w ? esc(initials(w.name || label)) : "?"}</span>`;
    const avatars = group
      ? `<span class="nt-avs">${(group.length > 3 ? group.slice(0, 2) : group).map(g => bubble(g.who, g.part)).join("")}${group.length > 3 ? `<span class="avatar-bubble nt-more">+${group.length - 2}</span>` : ""}</span>`
      : bubble(who, r.name);
    // Hover the stacked faces → they fan out into a list (bottom = first person), click a row to bind that one.
    const fan = group ? `<div class="nt-fan" style="--n:${group.length}">${group.map((g, i) => {
      const [, sub] = tipLine(g.who, g.part).split("|");
      return `<div class="nt-fan-row${g.who ? "" : " unk"}" style="--i:${i}"${canBind ? ` role="button" tabindex="0" data-roster-bind="${esc(g.part)}"` : ""}>
        <span class="avatar-bubble${g.who ? "" : " unk"}"${g.who && g.who.id ? ` data-avatar-for="${esc(g.who.id)}"` : ""}>${g.who ? esc(initials(g.who.name || g.part)) : "?"}</span>
        <span class="nt-fan-txt"><b>${esc(g.part)}</b>${sub ? `<small>${esc(sub)}</small>` : ""}</span>
      </div>`;
    }).join("")}</div>` : "";
    const bind = group && canBind ? ` role="button" tabindex="0" data-roster-bind="" data-roster-parts="${esc(parts.join("~~"))}" title="Нажмите, чтобы привязать кого-то из них"` : roster && roster.canBind ? ` role="button" tabindex="0" data-roster-bind="${esc(r.name)}" title="${who ? `${esc(who.name || "привязан")}. Нажмите, чтобы привязать к другому` : "Не узнали. Нажмите, чтобы привязать к человеку"}"` : (who ? ` title="${esc(who.name)}"` : "");
    const artId = who && who.id ? who.id : group ? (group.find(g => g.who && g.who.id && roster.art && roster.art.has(g.who.id)) || {}).who?.id : "";
    const arts = artId && roster && roster.art ? roster.art.get(String(artId)) || [] : [];
    const pctRaw = Math.round(r.n / sum * 100);
    const pctText = r.n > 0 && pctRaw === 0 ? "<1%" : `${pctRaw}%`;
    return `<div class="nt-tile${who ? "" : " unknown"}${group ? " group" : ""}${arts.length ? " art" : ""}"${bind}>${artSlidesHtml(arts.map(imgProxy))}
      ${avatars}${fan}
      <span class="nt-name" title="${esc(r.name)}">${esc(group ? parts.join(", ") : r.name)}</span>
      ${!group && who && who.id ? voiceSlotHtml(who.id, { mini: true }) : ""}
      <b>${r.n}</b>
      <small>${pctText}</small>
      <span class="nt-bar"><i style="width:${(r.n / max * 100).toFixed(1)}%"></i></span>
    </div>`;
  };
  const partsWord = n => (n % 10 === 1 && n % 100 !== 11 ? "позиция" : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? "позиции" : "позиций");
  return `<div class="note-tally tiles">${rows.map(tile).join("")}<div class="nt-sum"><span>Всего <b>${sum}</b></span><span class="nt-sum-sep">·</span><span>${rows.length} ${partsWord(rows.length)}</span></div></div>`;
}

export function bindChoices(people) {
  const team = new Set((state.users || []).map(u => String(u.telegram_id)));
  return team.size ? people.filter(p => team.has(p.id)) : people;
}
export function rosterPartsDialog(parts, people, onDone) {
  const overlay = openSheet(`<h2>Кого привязать?</h2>
    <p class="sheet-sub">В этой строке несколько человек, выберите одного.</p>
    <div class="rb-list">${parts.map(part => `<button type="button" class="rb-row" data-rp="${esc(part)}">${esc(part)}</button>`).join("")}</div>
    <div class="sheet-actions"><button class="btn" data-close>Отмена</button></div>`);
  const sheet = overlay.querySelector(".sheet");
  sheet.querySelectorAll("[data-rp]").forEach(b => b.addEventListener("click", () => { overlay.remove(); rosterBindDialog(b.dataset.rp, people, onDone); }));
  sheet.querySelector("[data-close]").addEventListener("click", () => overlay.remove());
}

export function rosterBindDialog(name, people, onDone) {
  const overlay = openSheet(`<h2>«${esc(name)}» — это кто?</h2>
    <p class="sheet-sub">Привязка запомнится для всех росписей. Реплики будут считаться этому человеку.</p>
    <input class="field-input" id="rb-q" placeholder="Поиск по имени или нику" autocomplete="off">
    <div class="rb-list">${people.map(p => `<button type="button" class="rb-row" data-rb="${esc(p.id)}" data-q="${esc(p.names.join(" ").toLowerCase())}"><span class="avatar-bubble" data-avatar-for="${esc(p.id)}">${esc(initials(p.name))}</span>${esc(p.name)}</button>`).join("")}</div>
    <div class="sheet-actions"><button class="btn ghost" data-rb-clear>Отвязать</button><button class="btn" data-close>Отмена</button></div>`);
  const sheet = overlay.querySelector(".sheet");
  loadAvatars(sheet);
  const save = async telegramId => {
    try {
      await apiPost("/roster/alias", { name, telegram_id: telegramId });
      overlay.remove();
      onDone();
    } catch (e) { toast(`Не удалось привязать: ${e.message}`, "error"); }
  };
  sheet.querySelector("#rb-q").addEventListener("input", e => {
    const q = e.target.value.trim().toLowerCase();
    sheet.querySelectorAll(".rb-row").forEach(b => { b.hidden = !!q && !b.dataset.q.includes(q); });
  });
  sheet.querySelectorAll("[data-rb]").forEach(b => b.addEventListener("click", () => save(b.dataset.rb)));
  sheet.querySelector("[data-rb-clear]").addEventListener("click", () => save(null));
  sheet.querySelector("[data-close]").addEventListener("click", () => overlay.remove());
  sheet.querySelector("#rb-q").focus();
}

export function noteHtml(n, ctx = {}) {
  const t = parseNoteTime(n.text);
  const autoCaption = n.attach && n.text === `📎 ${n.attach.name}`;
  const body = autoCaption ? "" : (t ? t.rest : n.text);
  const who = (state.users || []).find(u => String(u.telegram_id) === String(n.author_telegram_id));
  const author = (who && who.name) || n.author || "система";
  const role = who && who.roles && who.roles.length ? who.roles.join(", ") : "";
  const mine = n.author_telegram_id && String(n.author_telegram_id) === String(ctx.me);
  const isDev = !!(n.author_is_owner || (who && (who.is_owner || who.is_developer)) || (mine && ctx.owner));
  const devBadge = isDev ? `<span class="dev-pill note-dev-pill"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m8 7-5 5 5 5M16 7l5 5-5 5M14 4l-4 16"/></svg>DEV</span>` : "";
  const editing = ctx.editing === n.id;
  const tally = body && !editing ? tallyHtml(body, ctx.roster) : null;
  const text = editing
    ? `<div class="note-edit"><textarea rows="2" data-keep>${esc(n.text)}</textarea><div class="note-edit-act"><button type="button" class="btn ghost" data-note-act="cancel">Отмена</button><button type="button" class="btn" data-note-act="save">Сохранить</button></div></div>`
    : tally || (body ? `<span class="note-text">${decorateNote(linkifyProject(esc(body)))}</span>` : "");
  const canDelete = n.can_delete !== undefined ? !!n.can_delete : (ctx.canEdit && (mine || ctx.owner));
  const acts = !editing && (ctx.canEdit || canDelete) ? `<span class="note-acts">
      ${ctx.canEdit ? `<button type="button" data-note-act="reply">Ответить</button>
      ${n.parent_id ? "" : `<button type="button" data-note-act="resolve" title="${n.resolved_at ? "Вернуть в открытые правки" : "Отметить правку исправленной"}">${n.resolved_at ? "Вернуть" : "✓ Исправлено"}</button>`}
      ${mine || ctx.owner ? `<button type="button" data-note-act="edit">Изменить</button>` : ""}` : ""}
      ${canDelete ? `<button type="button" class="danger" data-note-act="delete">Удалить</button>` : ""}
    </span>` : "";
  return `<div class="note-item${t ? " timed" : ""}${n.resolved_at ? " resolved" : ""}${n.parent_id ? " reply" : ""}" data-note-id="${n.id}">
    <div class="meta">
      <span class="avatar-bubble note-av"${n.author_telegram_id ? ` data-avatar-for="${esc(n.author_telegram_id)}"` : ""}>${esc(initials(author || "?"))}</span>
      <b class="note-author${isDev ? " is-dev" : ""}">${esc(author)}</b>${devBadge}${role ? `<span class="note-role">${esc(role)}</span>` : ""}
      <time title="${esc(formatWhen(n.created_at))}">${esc(relTime(n.created_at))}</time>${n.edited_at ? `<span class="note-edited" title="${esc(formatWhen(n.edited_at))}">· изменено</span>` : ""}
      ${n.resolved_at ? `<span class="note-res" title="${esc(formatWhen(n.resolved_at))}">✓ исправлено${n.resolved_by ? ` · ${esc(n.resolved_by)}` : ""}</span>` : ""}
      ${acts}
    </div>
    <div class="note-body">
      ${t ? `<button type="button" class="note-time" data-seek="${t.seconds}" title="Перемотать дорожку на ${esc(t.label)}">${esc(t.label)}</button>` : ""}
      ${text}
    </div>
    ${n.attach ? `<div class="note-att">${attachHtml(n.attach)}</div>` : ""}
  </div>`;
}

export function pipelineAdvanceHtml(pipeline, assignable, canEdit = true, canAdvance = false, assignees = []) {
  if (!pipeline || !pipeline.length) return "";
  if (!canEdit && !canAdvance) return "";
  const curIdxs = pipeline.map((s, i) => (s.current ? i : -1)).filter(i => i !== -1);
  if (!curIdxs.length) return "";
  const lastCur = curIdxs[curIdxs.length - 1];
  if (lastCur >= pipeline.length - 1) return "";
  const shown = new Map((assignees || []).map(a => [String(a.telegram_id), a.first_name || a.username || ""]));
  const nameOf = s => (s.telegram_id && shown.get(String(s.telegram_id))) || s.user_name || "";
  const waiting = curIdxs.filter(i => !pipeline[i].submitted_at);
  const targetIdxs = waiting.length ? waiting : curIdxs;
  const targetNames = targetIdxs.map(i => nameOf(pipeline[i]) || pipeline[i].role);
  const who = targetNames.length > 3
    ? `<b title="${esc(targetNames.join(", "))}">${targetNames.length} чел.</b>`
    : targetNames.map(n => `<b>${esc(n)}</b>`).join(", ");
  const next = pipeline[lastCur + 1];
  const picker = canEdit
    ? `<select id="pipeline-next-user" class="field-input people-pick">${userOptionsHtml(assignable, next.telegram_id || null)}</select>`
    : next.telegram_id ? `<b>${esc(nameOf(next))}</b>` : "";
  const many = curIdxs.length > 1;
  const label = !waiting.length ? (many ? "Все сдали, передать дальше" : "Передать дальше")
    : many ? `Передать дальше (${curIdxs.length - waiting.length}/${curIdxs.length})` : "Передать без отметки";
  return `<div class="rd-pass">
      <div class="rd-pass-info">${waiting.length ? `Ждём: ${who}` : `Сдано: ${who}`}${targetNames.length > 3 ? "" : "."} Дальше: <b>${esc(next.role)}</b>${next.telegram_id ? "" : " (никто не выбран)"}</div>
      <div class="rd-pass-act">
        ${picker}
        <button class="btn ${waiting.length ? "ghost" : "primary"}" id="btn-pipeline-advance" data-waiting="${waiting.length}">${esc(label)}</button>
      </div>
    </div>`;
}

export const STATUS_PATH = [["draft", "Черновик"], ["review", "Озвучка"], ["working", "В работе"], ["completed", "Готово"]];

export function pipelineGroups(pipeline, parallel) {
  const key = role => { const k = String(role || "").trim().toLowerCase().split("ё").join("е"); return k.startsWith("даббер") ? "даббер" : k; };
  const groups = [];
  pipeline.forEach((s, i) => {
    const last = groups[groups.length - 1];
    if (last && (parallel || key(pipeline[last[0]].role) === key(s.role))) last.push(i);
    else groups.push([i]);
  });
  return groups;
}

export function submittedWhen(at) {
  const d = new Date(String(at).replace(" ", "T") + "Z");
  if (Number.isNaN(d.getTime())) return "";
  const time = d.toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" });
  return d.toDateString() === new Date().toDateString() ? time : `${d.toLocaleDateString("ru-RU", { day: "numeric", month: "short" })} ${time}`;
}

const fmtDay = v => { const m = String(v || "").match(/^(\d{4})-(\d{2})-(\d{2})(?: (\d{2}:\d{2}))?/); return m ? `${m[3]}.${m[2]}${m[4] ? ` ${m[4]}` : ""}` : String(v || ""); };

export function personalDeadlineDialog(publicId, tid, name, current, onDone) {
  const m = String(current && current !== "-" ? current : "").match(/^(\d{4}-\d{2}-\d{2})(?: (\d{2}:\d{2}))?/);
  const overlay = openSheet(`
    <h2>Срок для ${esc(name || "исполнителя")}</h2>
    <p class="ar-hint" style="margin-top:0;">Меняется только у этого человека. Общий срок отчёта и остальные исполнители остаются как есть.</p>
    <div class="row deadline-fields">
      <label class="deadline-field">Дата<input type="date" id="pd-date" value="${esc(m?.[1] || "")}"></label>
      <label class="deadline-field">Время (МСК)<input type="time" id="pd-time" value="${esc(m?.[2] || "")}" step="60"></label>
    </div>
    <div class="sheet-actions">
      ${current ? `<button class="btn ghost" id="pd-reset">Как у отчёта</button>` : ""}
      <button class="btn ghost" id="pd-waive">Снять просрочку</button>
      <button class="btn ghost" data-close>Отмена</button>
      <button class="btn primary" id="pd-save">Сохранить срок</button>
    </div>`);
  const send = async (deadline, msg) => {
    try {
      await apiPost(`/report/${publicId}/personal-deadline`, { telegram_id: Number(tid), deadline });
      toast(msg, "success");
      overlay.remove();
      if (onDone) await onDone();
    } catch (e) { toast(`Не удалось изменить срок: ${e.message}`, "error"); }
  };
  overlay.querySelector("[data-close]").addEventListener("click", () => overlay.remove());
  overlay.querySelector("#pd-waive").addEventListener("click", () => send("-", `Просрочка снята: ${name}. У остальных срок прежний.`));
  overlay.querySelector("#pd-reset")?.addEventListener("click", () => send(null, `${name}: срок снова как у отчёта.`));
  overlay.querySelector("#pd-save").addEventListener("click", () => {
    const d = overlay.querySelector("#pd-date").value;
    const t = overlay.querySelector("#pd-time").value;
    if (!d) { toast("Выберите дату.", "info"); return; }
    send(t ? `${d} ${t}` : d, `${name}: свой срок ${fmtDay(t ? `${d} ${t}` : d)}.`);
  });
}

export function pipelineEntryActs(s, i, canManage) {
  const inStage = s.current || s.submitted_at;
  if (!inStage) return "";
  const extra = !s.submitted_at && s.current ? `<span class="rd-tl-due" data-due-tid="${esc(s.telegram_id || "")}"></span>${canManage && s.telegram_id && !s.mine ? `<button type="button" class="pf-link rd-tl-remind" data-pipe-remind="${esc(s.telegram_id)}" data-role="${esc(s.role || "")}">напомнить</button>` : ""}` : "";
  if (s.submitted_at) {
    const undo = s.mine || canManage ? `<button type="button" class="pf-link rd-tl-undo" data-pipe-undo="${i}">снять</button>` : "";
    return `<div class="rd-tl-ok">✓ Сдано · ${esc(submittedWhen(s.submitted_at))}${s.submitted_by && s.submitted_by !== s.user_name ? ` · кто отметил: ${esc(s.submitted_by)}` : ""} ${undo}</div>`;
  }
  if (s.mine) return `<div class="rd-tl-acts">${extra}<button type="button" class="btn primary rd-tl-sub" data-pipe-submit="${i}">Отметить сдачу</button></div>`;
  return extra || canManage ? `<div class="rd-tl-acts">${extra}${canManage ? `<button type="button" class="pf-link rd-tl-mark" data-pipe-submit="${i}">отметить сдачу</button>` : ""}</div>` : "";
}

const seaHtml = level => `<i class="rd-sea" style="--lv:${level.toFixed(3)}" aria-hidden="true"><svg viewBox="0 0 56 40" preserveAspectRatio="none"><path d="M0 5Q7 0 14 5T28 5T42 5T56 5V40H0Z"/></svg></i>`;

export function pipelineTimelineHtml(pipeline, parallel = false, canManage = false, assignees = []) {
  const shown = new Map((assignees || []).map(a => [String(a.telegram_id), a.first_name || a.username || ""]));
  const who = s => {
    const name = (s.telegram_id && shown.get(String(s.telegram_id))) || s.user_name;
    if (!name) return "не выбран";
    return name !== s.user_name && s.user_name ? `<span title="${esc(s.user_name)}">${esc(name)}</span>` : esc(name);
  };
  const plain = s => (s.telegram_id && shown.get(String(s.telegram_id))) || s.user_name || "";
  const avatar = s => `<span class="avatar-bubble"${s.telegram_id ? ` data-avatar-for="${esc(s.telegram_id)}"` : ""}>${esc(initials(plain(s) || "?"))}</span>`;
  const groups = pipelineGroups(pipeline, parallel);
  const curGroup = groups.findIndex(g => g.some(i => pipeline[i].current));
  const at = curGroup !== -1 ? curGroup : groups.filter(g => g.every(i => pipeline[i].done)).length;
  const p = groups.length > 1 ? Math.min(at, groups.length - 1) / (groups.length - 1) : 0;
  return `<div class="rd-timeline" style="--n:${groups.length};--p:${p}">${groups.map((g, gi) => {
    const done = g.every(i => pipeline[i].done);
    const cur = g.some(i => pipeline[i].current);
    const marked = g.filter(i => pipeline[i].submitted_at).length;
    const remindTargets = canManage
      ? g.map(i => pipeline[i]).filter(s => s.current && !s.submitted_at && s.telegram_id && !s.mine)
      : [];
    if (done && g.every(i => !pipeline[i].submitted_at)) {
      const roles = [...new Set(g.map(i => String(pipeline[i].role || "").trim()))];
      return `
    <div class="rd-tl done past">
      <span class="rd-tl-dot"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg></span>
      <div class="rd-tl-ents"><div class="rd-tl-role">${esc(roles.join(", "))}${g.length > 1 ? ` <b>${g.length}</b>` : ""}</div><div class="rd-tl-past">${g.map(i => `<div class="rd-tl-chip">${avatar(pipeline[i])}<span><b>${who(pipeline[i])}</b>${pipeline[i].done_at ? `<small>${esc(submittedWhen(pipeline[i].done_at))}</small>` : ""}</span></div>`).join("")}</div></div>
    </div>`;
    }
    const parHead = g.length > 1 ? `<div class="rd-tl-head">
        <span class="rd-tl-par">одновременно${(cur || marked) && groups.length > 1 ? ` · сдали <b>${marked}/${g.length}</b><span class="rd-tl-bar"><i style="width:${Math.round(marked / g.length * 100)}%"></i></span>` : ""}</span>
        ${remindTargets.length > 1 ? `<button type="button" class="rd-tl-remind-all" data-pipe-remind-all data-remind-list="${esc(JSON.stringify(remindTargets.map(s => ({ id: Number(s.telegram_id), role: s.role || "" }))))}">Напомнить всем (${remindTargets.length})</button>` : ""}
      </div>` : "";
    return `
    <div class="rd-tl${done ? " done" : ""}${cur ? " cur" : ""}">
      <span class="rd-tl-dot">${done ? `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>` : `${marked ? seaHtml(marked / g.length) : ""}<b>${gi + 1}</b>`}</span>
      <div class="rd-tl-ents${g.length > 1 ? " many" : ""}">${parHead}${g.map(i => `<div class="rd-tl-ent${pipeline[i].submitted_at ? " sub" : ""}">${avatar(pipeline[i])}<div class="rd-tl-p">${who(pipeline[i])}</div><div class="rd-tl-t">${esc(pipeline[i].role)}</div>${pipelineEntryActs(pipeline[i], i, canManage)}</div>`).join("")}</div>
    </div>`;
  }).join("")}</div>`;
}

const rowKey = r => `${r.querySelector(".rd-tl-p")?.textContent}|${r.querySelector(".rd-tl-t")?.textContent}`;

const FLY_ROWS = ".rd-tl-ent, .rd-files .file-item, .raw-list .raw-row";
const FLY_PARTS = ":scope > .avatar-bubble, .rd-tl-p, .rd-tl-t, .rd-tl-ok, .rd-tl-acts > *, .fi-name, .file-by, .raw-ic, .raw-name, .fi-act";
const flyKey = r => r.classList.contains("rd-tl-ent")
  ? `${rowKey(r)}|${r.classList.contains("sub")}`
  : [...(r.querySelector("[data-download-file], [data-raw-dl], [data-source-dl]")?.attributes || [])].filter(a => a.name.startsWith("data-")).map(a => a.value).join("|");

export function flyRows(sheet, seen) {
  if (still()) return;
  const waiting = new Map();
  for (const row of sheet.querySelectorAll(FLY_ROWS)) {
    const key = flyKey(row);
    if (seen.has(key)) continue;
    const moves = [row.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 220, fill: "backwards" })];
    row.querySelectorAll(FLY_PARTS).forEach((part, i) => moves.push(part.animate([
      { opacity: 0, transform: "perspective(600px) translate3d(-34px, 0, -170px) rotateY(58deg)", easing: "cubic-bezier(.2, .7, .3, 1)" },
      { opacity: 1, transform: "perspective(600px) translate3d(2px, 0, 34px) rotateY(-7deg)", offset: .62, easing: "ease-in-out" },
      { opacity: 1, transform: "perspective(600px) translate3d(0, 0, 0) rotateY(0deg)" },
    ], { duration: 460, delay: 40 + i * 55, fill: "backwards" })));
    moves.forEach(m => m.pause());
    waiting.set(row, { key, moves });
  }
  const io = new window.IntersectionObserver(list => {
    list.filter(e => e.isIntersecting).forEach((e, n) => {
      const { key, moves } = waiting.get(e.target);
      io.unobserve(e.target);
      seen.add(key);
      moves.forEach(m => { m.effect.updateTiming({ delay: m.effect.getTiming().delay + n * 60 }); m.play(); });
    });
  });
  waiting.forEach((_, row) => io.observe(row));
}

export function wireSteps(box, from) {
  const keys = [...box.querySelectorAll(".rd-step, .rd-step-side")];
  const now = box.querySelector(".rd-step.cur, .rd-step-side.on");
  if (still()) return;
  if (from == null) keys.forEach((k, i) => k.animate([
    { opacity: 0, transform: "perspective(420px) translate3d(-18px, 12px, -140px) rotateX(-70deg)", easing: "cubic-bezier(.2, .7, .3, 1)" },
    { opacity: 1, transform: "perspective(420px) translate3d(0, -4px, 30px) rotateX(9deg)", offset: .62, easing: "ease-in-out" },
    { opacity: 1, transform: "perspective(420px) translate3d(0, 0, 0) rotateX(0deg)" },
  ], { duration: 520, delay: 60 + i * 65, fill: "backwards" }));
  else if (from) now?.animate([
    { transform: "perspective(420px) translate3d(0, 3px, 0) rotateX(0deg)", easing: "cubic-bezier(.2, .7, .3, 1)" },
    { transform: "perspective(420px) translate3d(0, -9px, 70px) rotateX(16deg)", offset: .45, easing: "cubic-bezier(.5, 0, .7, .6)" },
    { transform: "perspective(420px) translate3d(0, 2px, 0) rotateX(-4deg)", offset: .8, easing: "ease-out" },
    { transform: "perspective(420px) translate3d(0, 0, 0) rotateX(0deg)" },
  ], { duration: 620 });
  for (const k of keys) {
    k.addEventListener("pointermove", e => {
      const r = k.getBoundingClientRect();
      k.style.setProperty("--ry", `${(((e.clientX - r.left) / r.width - .5) * 18).toFixed(1)}deg`);
      k.style.setProperty("--rx", `${((.5 - (e.clientY - r.top) / r.height) * 16).toFixed(1)}deg`);
    });
    k.addEventListener("pointerleave", () => { k.style.removeProperty("--rx"); k.style.removeProperty("--ry"); });
  }
}

export function wirePipeline(line, seen) {
  if (!line) return seen;
  const steps = [...line.children].map(el => ({
    el, dot: el.querySelector(".rd-tl-dot"), done: el.classList.contains("done"), cur: el.classList.contains("cur"),
    rows: [...el.querySelectorAll(".rd-tl-ent")].map(row => ({ row, sub: row.classList.contains("sub"), key: rowKey(row) })),
  }));
  const handed = new Set(steps.flatMap(s => s.rows.filter(r => r.sub || s.done).map(r => r.key)));
  if (steps.length < 2 && (steps[0]?.rows.length || 0) < 2) return handed;
  const news = new Set(seen ? [...handed].filter(k => !seen.has(k)) : []);
  if (!still()) for (const s of steps) {
    const all = s.rows.length, now = s.rows.filter(r => r.sub || s.done).length;
    const was = seen ? s.rows.filter(r => seen.has(r.key)).length : s.done ? now : 0;
    if (!all || was === now) continue;
    s.to = now / all;
    if (!s.dot.querySelector(".rd-sea")) s.dot.insertAdjacentHTML("afterbegin", seaHtml(0));
    s.sea = s.dot.querySelector(".rd-sea");
    s.sea.style.setProperty("--lv", was / all);
    s.dot.classList.toggle("filling", s.done);
  }
  line.insertAdjacentHTML("afterbegin", `<svg class="rd-wires" aria-hidden="true"></svg>`);
  const svgEl = line.querySelector(".rd-wires");
  let fresh = !seen, shown = false;

  const layout = () => {
    const box = line.getBoundingClientRect();
    if (!box.width) return false;
    const k = line.offsetWidth / box.width;
    const at = el => { const r = el.getBoundingClientRect(); return { l: (r.left - box.left) * k, t: (r.top - box.top) * k, w: r.width * k, h: r.height * k }; };
    let html = "";
    steps.forEach((s, i) => {
      const d = at(s.dot), x = +(d.l + d.w / 2).toFixed(1), next = steps[i + 1], many = s.rows.length > 1;
      const from = d.t + d.h + 5, to = next ? at(next.dot).t - 6 : 0;
      const tone = r => (r.sub || s.done ? " ok" : s.cur ? " wait" : "");
      s.rows.forEach((r, n) => {
        const b = at(r.row), y = +(b.t + b.h / 2).toFixed(1), edge = (b.l - 3).toFixed(1);
        r.way = "";
        r.pour = many ? `M${edge} ${y}H${x + 9}Q${x} ${y} ${x} ${Math.max(from - 4, y - 9)}V${from - 8}` : `M${edge} ${y}H${(d.l + d.w - 3).toFixed(1)}`;
        if (!many) { if (next) r.way = `M${x} ${from}V${to}`; return; }
        const arm = next ? `M${edge} ${y}H${x + 9}Q${x} ${y} ${x} ${y + 9}` : `M${x} ${y - 9}Q${x} ${y} ${x + 9} ${y}H${edge}`;
        r.way = next ? `${arm}V${to}` : `M${x} ${from}V${y - 9}Q${x} ${y} ${x + 9} ${y}H${edge}`;
        html += `<path class="arm${tone(r)}" pathLength="1" style="--i:${n + 1}" d="${arm}"/>`;
      });
      const end = next ? to : many ? at(s.rows.at(-1).row).t + at(s.rows.at(-1).row).h / 2 - 9 : 0;
      if (end > from) html = `<path class="stem${s.done ? " ok" : ""}" pathLength="1" d="M${x} ${from}V${end}"/>${html}`;
      s.down = next ? `M${x} ${from - 8}V${to + 10}` : "";
      s.tip = next ? `M${x - 4} ${to - 4.5}L${x} ${to}L${x + 4} ${to - 4.5}` : "";
      if (s.tip) html += `<path class="tip${s.done ? " ok" : ""}" d="${s.tip}"/>`;
    });
    svgEl.innerHTML = `${html}<path class="hot" d=""/>`;
    return true;
  };

  const drip = (way, delay, done) => {
    const size = [5.4, 4.2, 3.1, 2.1];
    line.insertAdjacentHTML("beforeend", `<svg class="rd-wires rd-drip" aria-hidden="true"><defs><filter id="rd-goo" filterUnits="userSpaceOnUse" color-interpolation-filters="sRGB"><feGaussianBlur stdDeviation="2.4"/><feColorMatrix values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 20 -8"/></filter></defs><path d="${way}"/><g filter="url(#rd-goo)">${`<circle r="0"/>`.repeat(size.length + 1)}</g></svg>`);
    const box = line.lastElementChild, path = box.querySelector("path"), drops = [...box.querySelectorAll("circle")], root = drops.pop();
    const long = path.getTotalLength(), b = path.getBBox(), ms = Math.min(1150, 560 + long * 2.2), birth = 240;
    for (const [k, v] of Object.entries({ x: b.x - 18, y: b.y - 18, width: b.width + 36, height: b.height + 36 })) box.querySelector("filter").setAttribute(k, v);
    const start = path.getPointAtLength(0);
    root.setAttribute("cx", start.x); root.setAttribute("cy", start.y);
    const t0 = window.performance.now() + delay;
    const frame = t => {
      if (!box.isConnected) return;
      const at = t - t0;
      if (at >= 0) {
        const go = Math.max(0, at - birth) / ms;
        root.setAttribute("r", Math.max(0, 6.4 * Math.min(1, at / birth) * (1 - go * 3.2)).toFixed(2));
        drops.forEach((c, i) => {
          const f = Math.min(1, Math.max(0, go - i * .045)), e = f < .5 ? 4 * f * f * f : 1 - (-2 * f + 2) ** 3 / 2;
          const p = path.getPointAtLength(e * long);
          c.setAttribute("cx", p.x); c.setAttribute("cy", p.y);
          c.setAttribute("r", (size[i] * Math.min(1, at / birth) * (f >= 1 ? 0 : 1)).toFixed(2));
        });
        if (go >= 1 && done) { done(); done = null; }
        if (go >= 1.2) { box.remove(); return; }
      }
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  };
  const splash = s => {
    s.sea.style.setProperty("--lv", s.to);
    s.sea.firstElementChild.animate([{ transform: "translateX(0) scaleY(1.9)" }, { transform: "translateX(-50%) scaleY(1)" }], { duration: 1500, easing: "cubic-bezier(.2, .7, .3, 1)" });
    s.dot.animate([{ scale: 1 }, { scale: 1.16 }, { scale: 1 }], { duration: 420, easing: "cubic-bezier(.3, 1.6, .5, 1)" });
    if (s.to < 1 || !s.dot.classList.contains("filling")) return;
    setTimeout(() => {
      s.dot.classList.remove("filling");
      s.dot.animate([{ scale: .8 }, { scale: 1.22 }, { scale: 1 }], { duration: 460, easing: "cubic-bezier(.3, 1.5, .5, 1)" });
      s.dot.querySelector("svg:not(.rd-sea svg) path")?.animate([{ strokeDasharray: "24", strokeDashoffset: 24 }, { strokeDasharray: "24", strokeDashoffset: 0 }], { duration: 380, easing: "ease-out" });
      s.sea.remove();
      const next = steps[steps.indexOf(s) + 1];
      if (s.down && next) drip(s.down, 80, () => next.dot.animate([{ scale: 1 }, { scale: 1.2 }, { scale: 1 }], { duration: 420, easing: "cubic-bezier(.3, 1.6, .5, 1)" }));
    }, 760);
  };
  const enter = () => {
    if (!shown || !svgEl.childElementCount) return;
    if (fresh && !still()) { svgEl.classList.add("draw"); setTimeout(() => svgEl.classList.remove("draw"), 1400); }
    fresh = false;
    svgEl.classList.remove("hold");
    for (const s of steps.filter(x => x.sea && !x.ran)) {
      s.ran = true;
      const pour = s.rows.filter(r => news.delete(r.key));
      if (!pour.length) { setTimeout(() => splash(s), 500); continue; }
      const base = Number(s.sea.style.getPropertyValue("--lv")), end = s.to;
      pour.forEach((r, i) => drip(r.pour, 420 + i * 260, () => { s.to = i === pour.length - 1 ? end : base + (end - base) * (i + 1) / pour.length; splash(s); }));
    }
  };

  const light = target => {
    const hot = svgEl.querySelector(".hot");
    if (!hot) return;
    const i = steps.findIndex(s => s.el.contains(target));
    const step = steps[i], prev = steps[i - 1];
    const mine = step?.rows.find(r => r.row.contains(target));
    const waits = prev && !prev.done && (mine || step.dot.contains(target)) ? prev.rows.filter(r => !r.sub) : [];
    const list = waits.length ? waits : mine ? [mine] : [];
    const goal = waits.length ? step : mine ? steps[i + 1] : null;
    const d = list.length ? list.map(r => r.way).join("") + ((waits.length ? prev : step).tip || "") : "";
    if (hot.getAttribute("d") !== d) hot.setAttribute("d", d);
    hot.classList.toggle("on", !!d);
    hot.classList.toggle("ok", !waits.length && !!mine && (mine.sub || step.done));
    steps.forEach(s => {
      s.dot.classList.toggle("lit", s === goal && !!d);
      s.rows.forEach(r => r.row.classList.toggle("holds", waits.includes(r)));
    });
  };
  line.addEventListener("pointerover", e => light(e.target));
  line.addEventListener("pointerleave", () => light(null));

  new ResizeObserver(() => { if (layout()) enter(); }).observe(line);
  new window.IntersectionObserver((list, io) => {
    if (!list.some(e => e.isIntersecting)) return;
    io.disconnect();
    shown = true;
    enter();
  }, { threshold: .2 }).observe(line);
  svgEl.classList.toggle("hold", fresh && !still());
  return handed;
}

const LOG_EMOJI_RE = /[\p{Extended_Pictographic}\uFE0F\u200D]+/gu;
const stripLogIcons = s => String(s ?? "").replace(LOG_EMOJI_RE, "").replace(/\s+/g, " ").trim();

function collapseLogPipe(s) {
  const parts = String(s || "").split(/\s*→\s*/).map(x => x.trim()).filter(Boolean);
  if (parts.length < 3) return s;
  const out = [];
  for (const p of parts) {
    const last = out[out.length - 1];
    if (last && last.k === p) last.n += 1;
    else out.push({ k: p, n: 1 });
  }
  return out.map(x => (x.n > 1 ? `${x.k} ×${x.n}` : x.k)).join(" → ");
}

function logEvVisual(ev) {
  const key = `${ev.action || ""} ${actionLabel(ev.action) || ""}`.toLowerCase();
  if (/overdue|просроч|delete|удал|cancel|отмен|fail|error|ошиб/.test(key)) {
    return { tone: "bad", svg: svg('<path d="M12 4 3 20h18L12 4Z"/><path d="M12 10v4M12 17.2h.01"/>') };
  }
  if (/done|сдал|complet|заверш|approve|одобр|ready|готов|publish|опублик/.test(key)) {
    return { tone: "ok", svg: svg('<path d="M5 12.5l4.5 4.5L19 7.5"/>') };
  }
  if (/pipeline|пайплайн|маршрут|этап|step/.test(key)) {
    return { tone: "pipe", svg: svg('<circle cx="5" cy="12" r="2.2"/><circle cx="19" cy="7" r="2.2"/><circle cx="19" cy="17" r="2.2"/><path d="M7.2 12h4.2l5.4-4M11.4 12l5.4 4"/>') };
  }
  if (/raw|равк|file|файл|upload|загруз|source|audio|дорожк|торрент|torrent|сборк|render/.test(key)) {
    return { tone: "file", svg: svg('<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8Z"/><path d="M14 3v5h5M9 14h6M9 17.5h4"/>') };
  }
  if (/note|заметк|comment|коммент|таймкод/.test(key)) {
    return { tone: "note", svg: svg('<path d="M4 5.5A2.5 2.5 0 0 1 6.5 3h11A2.5 2.5 0 0 1 20 5.5v9a2.5 2.5 0 0 1-2.5 2.5H10l-4.5 3.5V17H6.5A2.5 2.5 0 0 1 4 14.5Z"/><path d="M8 8.5h8M8 12h5"/>') };
  }
  if (/status|статус/.test(key)) {
    return { tone: "status", svg: svg('<path d="M5 8h13l-3.5-3.5M19 16H6l3.5 3.5"/>') };
  }
  if (/assign|назнач|исполнител|снят|участник/.test(key)) {
    return { tone: "team", svg: svg('<circle cx="12" cy="8" r="3.5"/><path d="M5 19.5c.8-3.4 3.4-5.2 7-5.2s6.2 1.8 7 5.2"/>') };
  }
  if (/remind|напомин|deadline|срок|warn|priority|приоритет/.test(key)) {
    return { tone: "warn", svg: svg('<circle cx="12" cy="12" r="8"/><path d="M12 8v4l2.8 1.8"/>') };
  }
  return { tone: "status", svg: svg('<path d="M4 12h4l2.5-5.5L14 17.5 16.5 12H20"/>') };
}

function statusColorForLabel(label, rawKey = "") {
  if (rawKey && STATUS_COLOR_VAR[rawKey]) return STATUS_COLOR_VAR[rawKey];
  const clean = stripLogIcons(label).toLowerCase();
  const hit = (state.statusOptions || []).find(([, l]) => stripLogIcons(l).toLowerCase() === clean);
  if (hit && STATUS_COLOR_VAR[hit[0]]) return STATUS_COLOR_VAR[hit[0]];
  if (clean.includes("озвуч")) return "--s-review";
  if (clean.includes("работ")) return "--s-work";
  if (clean.includes("заверш") || clean.includes("готов")) return "--s-done";
  if (clean.includes("перезап")) return "--s-fix";
  if (clean.includes("отмен")) return "--s-stop";
  return "--s-draft";
}

function parseUtcMs(s) {
  if (!s) return NaN;
  const iso = String(s).replace(" ", "T");
  return Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(iso) ? iso : `${iso}Z`);
}

function fmtDelta(ms) {
  if (!Number.isFinite(ms) || ms < 60000) return "";
  const mins = Math.round(ms / 60000);
  if (mins < 60) return `+${mins} мин`;
  const hrs = Math.round(mins / 60);
  if (hrs < 48) return `+${hrs} ч`;
  return `+${Math.round(hrs / 24)} дн.`;
}

function historyRowsHtml(evs) {
  if (!evs.length) return `<div class="pf-quiet">Пока пусто</div>`;
  return `<div class="rd-log-list rd-hist-list">${evs.map((ev, i) => {
    const lbl = stripLogIcons(ev.new_status_label || "");
    const cVar = statusColorForLabel(lbl, ev.new_status);
    const prev = evs[i + 1];
    const delta = prev ? fmtDelta(parseUtcMs(ev.created_at) - parseUtcMs(prev.created_at)) : "";
    return `<div class="rd-log-row rd-hist-row">
      <span class="rd-log-ic" style="--c:var(${cVar})"><i></i></span>
      <div class="rd-log-main">
        <div class="rd-log-top">
          <span class="rd-log-pill" style="--c:var(${cVar})"><i></i>${esc(lbl || "Статус")}</span>
          ${delta ? `<span class="rd-log-delta" title="Время с предыдущего статуса">${esc(delta)}</span>` : ""}
          <time>${esc(formatWhen(ev.created_at))}</time>
        </div>
        ${ev.comment ? `<div class="rd-log-det">${esc(stripLogIcons(ev.comment))}</div>` : ""}
        <div class="rd-log-meta">${esc(ev.actor || "бот")}</div>
      </div>
    </div>`;
  }).join("")}</div>`;
}

function activityRowsHtml(evs) {
  if (!evs.length) return `<div class="pf-quiet">Пока пусто</div>`;
  return `<div class="rd-log-list">${evs.map(ev => {
    const vis = logEvVisual(ev);
    let title = stripLogIcons(actionLabel(ev.action));
    let src = "";
    const sm = title.match(/\s*\(([^)]+)\)\s*$/);
    if (sm) { src = sm[1]; title = title.slice(0, sm.index).trim(); }
    let kindPill = "";
    const rawM = title.match(/^(добавлена|удалена)\s+равка\s*:\s*(.+)$/i);
    if (rawM) {
      title = `${rawM[1]} равка`;
      kindPill = stripLogIcons(rawM[2]);
    }
    let det = stripLogIcons(ev.detail || "");
    if (vis.tone === "pipe") det = collapseLogPipe(det);
    const statusPillHtml = vis.tone === "status" && det
      ? `<span class="rd-log-pill" style="--c:var(${statusColorForLabel(det)})"><i></i>${esc(det)}</span>`
      : "";
    return `<div class="rd-log-row t-${vis.tone}">
      <span class="rd-log-ic">${vis.svg}</span>
      <div class="rd-log-main">
        <div class="rd-log-top">
          <b>${esc(title)}</b>
          ${kindPill ? `<span class="rd-log-kind">${esc(kindPill)}</span>` : ""}
          ${src ? `<span class="rd-log-src">${esc(src)}</span>` : ""}
          <time>${esc(formatWhen(ev.created_at))}</time>
        </div>
        ${statusPillHtml ? `<div class="rd-log-det">${statusPillHtml}</div>` : det ? `<div class="rd-log-det">${esc(det)}</div>` : ""}
        <div class="rd-log-meta">${esc(ev.actor || "бот")}</div>
      </div>
    </div>`;
  }).join("")}</div>`;
}

export async function fillLogPanel(panel, publicId, kind) {
  if (panel.dataset.loaded) return;
  panel.dataset.loaded = "1";
  panel.innerHTML = dialogSkeletonHtml(4);
  let res;
  try {
    res = await apiGet(`/report/${publicId}/${kind}`, { offset: 0, page_size: kind === "notifications" ? 100 : 20 });
  } catch (e) {
    panel.innerHTML = `<div class="no-assignee">Не удалось загрузить: ${esc(e.message)}</div>`;
    delete panel.dataset.loaded;
    return;
  }
  const evs = res.events || [];
  if (kind === "notifications") { renderNotifications(panel, publicId, res); return; }
  panel.innerHTML = `${kind === "history" ? historyRowsHtml(evs) : activityRowsHtml(evs)}
    ${res.has_more ? `<button class="pf-link" data-log-more style="margin-top:10px;">показать всё →</button>` : ""}`;
  panel.querySelector("[data-log-more]")?.addEventListener("click", () => openReportLogSheet(publicId, kind));
}

function groupNotifications(evs) {
  const groups = [];
  for (const ev of evs) {
    const title = stripLogIcons(ev.title || "Уведомление");
    const bucket = String(ev.created_at || "").slice(0, 16);
    const key = `${ev.ok ? 1 : 0}|${title}|${ev.error || ""}|${ev.source || ""}|${bucket}`;
    const last = groups[groups.length - 1];
    if (last && last.key === key) {
      if (ev.to && !last.recipients.includes(ev.to)) last.recipients.push(ev.to);
      last.count += 1;
    } else {
      groups.push({ key, title, ok: !!ev.ok, error: ev.error || "", source: ev.source || "", created_at: ev.created_at, recipients: ev.to ? [ev.to] : [], count: 1 });
    }
  }
  return groups;
}

export function renderNotifications(panel, publicId, res, filter = "all") {
  const evs = res.events || [];
  const failed = evs.filter(ev => !ev.ok);
  const ok = evs.filter(ev => ev.ok);
  const filtered = filter === "bad" ? failed : filter === "ok" ? ok : [...failed, ...ok];
  const groups = groupNotifications(filtered);
  const checkSvg = svg('<path d="M5 12.5l4.5 4.5L19 7.5"/>');
  const failSvg = svg('<path d="M6 6l12 12M18 6L6 18"/>');
  const sumBar = res.total ? `<div class="rd-nt-sum">
    ${res.failed ? `<button type="button" class="rd-nt-f${filter === "all" ? " on" : ""}" data-nt-filter="all">Все ${res.total}</button>` : ""}
    <button type="button" class="rd-nt-f ok${filter === "ok" ? " on" : ""}" data-nt-filter="ok">✓ доставлено ${res.total - res.failed}</button>
    ${res.failed ? `<button type="button" class="rd-nt-f bad${filter === "bad" ? " on" : ""}" data-nt-filter="bad">✗ ошибки ${res.failed}</button>` : ""}
  </div>` : "";
  panel.innerHTML = `${sumBar}
    <div class="rd-nt">${groups.map(g => `
    <div class="rd-nt-card ${g.ok ? "ok" : "bad"}">
      <i aria-hidden="true">${g.ok ? checkSvg : failSvg}</i>
      <div class="rd-nt-body">
        <div class="rd-nt-top">
          <b>${esc(g.title)}</b>
          ${g.recipients.length > 1 ? `<span class="rd-nt-cnt">${g.recipients.length} ${plural(g.recipients.length, "получатель", "получателя", "получателей")}${g.count > g.recipients.length ? ` · ×${Math.max(2, Math.round(g.count / g.recipients.length))}` : ""}</span>` : g.count > 1 ? `<span class="rd-nt-cnt">×${g.count}</span>` : ""}
          ${g.source ? `<span class="rd-log-src">${esc(g.source)}</span>` : ""}
          <time>${esc(formatWhen(g.created_at))}</time>
        </div>
        ${g.recipients.length ? `<div class="rd-nt-chips">${g.recipients.map(r => `<span class="rd-nt-chip">${esc(r)}</span>`).join("")}</div>` : `<div class="rd-nt-err">Получатель не указан</div>`}
        ${!g.ok ? `<div class="rd-nt-err">${esc(g.error || "Не доставлено")}</div>` : ""}
      </div>
    </div>`).join("") || `<div class="pf-quiet">Уведомлений по этому отчёту ещё не было. Они появятся здесь, когда кто-то сменит статус, загрузит файл, оставит заметку или подойдёт срок.</div>`}</div>
    ${res.has_more ? `<button class="pf-link" data-nt-more style="margin-top:10px;">показать ещё →</button>` : ""}`;
  panel.querySelectorAll("[data-nt-filter]").forEach(b => b.addEventListener("click", () => {
    renderNotifications(panel, publicId, res, b.dataset.ntFilter);
  }));
  panel.querySelector("[data-nt-more]")?.addEventListener("click", async e => {
    const btn = e.currentTarget;
    btn.disabled = true;
    try {
      const more = await apiGet(`/report/${publicId}/notifications`, { offset: evs.length, page_size: 100 });
      renderNotifications(panel, publicId, { ...more, events: evs.concat(more.events || []) }, filter);
    } catch (err) { toast(`Не удалось загрузить: ${err.message}`, "error"); btn.disabled = false; }
  });
}


export function teamHtml(detail, notes, roster, canUnassign) {
  const { people, parts, total, handed } = teamState({ assignees: detail.assignees, pipeline: detail.pipeline, tally: latestTally(notes, roster) });
  const closed = detail.status === "completed" || detail.status === "cancelled";
  const WORD = { wait: closed ? "не отмечено" : "ждём", later: closed ? "не отмечено" : "ещё не очередь", none: "без этапа" };
  const load = total ? `<div class="cw-load" title="Из подсчёта реплик в заметках. Реплика считается сданной, когда человек отметил сдачу">
      <div class="cw-bar">${parts.map(r => `<i class="${r.done ? "on" : ""}" style="flex-grow:${r.n}" title="${esc(r.name)} · ${r.n}"></i>`).join("")}</div>
      <span>Сдано <b>${handed}</b> из ${total} ${plural(total, "реплики", "реплик", "реплик")}</span>
    </div>` : "";
  return `${load}<div class="cw-list">${people.map(p => {
    const sub = [p.roles.join(", "), p.state === "done" ? (p.at ? `сдано ${submittedWhen(p.at)}` : "сдано") : WORD[p.state]].filter(Boolean).join(" · ");
    return `<div class="cw-row ${p.state}" data-assignee="${esc(p.id)}">
      <span class="cw-av"><span class="avatar-bubble" data-avatar-for="${esc(p.id)}">${esc(initials(p.name))}</span>${p.state === "done" ? `<i><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg></i>` : ""}</span>
      <span class="cw-t"><b title="${esc(p.name)}">${esc(p.name)}</b><small title="${esc(sub)}">${esc(sub)}</small></span>
      ${p.lines ? `<span class="cw-n" title="${p.lines} ${plural(p.lines, "реплика", "реплики", "реплик")}">${p.lines}</span>` : ""}
      ${canUnassign ? `<button type="button" class="icon-btn" data-unassign="${esc(p.id)}" title="Снять" aria-label="Снять ${esc(p.name)}">✕</button>` : ""}
    </div>`;
  }).join("")}</div>`;
}

const stripIcons = s => String(s ?? "").replace(/[\p{Extended_Pictographic}\uFE0F\u200D]/gu, "").replace(/\s+/g, " ").trim();

function eventLine(ev, actor) {
  const label = stripIcons(actionLabel(ev.action)).replace(/\s*\([^)]*\)\s*$/, "");
  const text = stripIcons(cleanDetail(ev.detail || "")).replace(/^v\d+:\s*/, "").replace(/^U-\d+$/, "");
  const [head, tail = ""] = label.split(/:\s*/, 2);
  if (/^пайплайн: сдал/i.test(label)) {
    const [role, person = ""] = text.split(" — ");
    return { tone: "ok", b: "Сдано", t: [ev.actor, actor].includes(person) ? role : text };
  }
  if (/^пайплайн/i.test(label)) {
    const steps = [];
    for (const name of text.split(/\s*→\s*/).filter(Boolean)) {
      const last = steps[steps.length - 1];
      if (last && last.name === name) last.n++; else steps.push({ name, n: 1 });
    }
    const t = steps.map(x => `${x.name}${x.n > 1 ? ` ×${x.n}` : ""}`).join(" → ");
    return { tone: /пройден/i.test(label) ? "ok" : /снята/i.test(label) ? "bad" : "", b: tail ? tail[0].toUpperCase() + tail.slice(1) : head, t };
  }
  if (/^добавлена равка/i.test(label)) return { tone: "file", b: tail || head, t: text };
  if (/^файл добавлен/i.test(label)) return { tone: "file", b: "Файл", t: text };
  if (/^заметка добавлена/i.test(label)) return tallyHtml(ev.detail || "") ? { tone: "", b: "Подсчёт реплик", t: "" } : { tone: "", b: "Заметка", t: text };
  if (/^статус/i.test(label)) return { tone: "status", b: "Статус", t: text };
  return { tone: /удал|отмен|ошиб/i.test(label) ? "bad" : "", b: label, t: text };
}

export function recentHtml(events, total) {
  const { groups, reminders } = groupEvents(events);
  const rows = groups.slice(0, 4).map(g => {
    const name = g.actor ? nameByUsername(g.actor) : "бот";
    const who = g.actor && (state.users || []).find(u => u.username === g.actor || u.name === g.actor || u.name === name || u.first_name === g.actor);
    const id = g.events[0].actor_telegram_id || (who && who.telegram_id) || "";
    const lines = g.events.slice(0, 3).map(ev => eventLine(ev, name));
    return `<div class="rv-g">
      ${g.actor ? `<span class="avatar-bubble"${id ? ` data-avatar-for="${esc(id)}"` : ""}>${esc(initials(name) || "•")}</span>` : `<span class="avatar-bubble rv-bot">${iconHtml("bell")}</span>`}
      <div class="rv-b"><div class="rv-h"><b>${esc(name)}</b><time>${esc(formatWhen(g.at))}</time></div>
        ${lines.map(l => `<div class="rv-l ${l.tone}" title="${esc([l.b, l.t].filter(Boolean).join(": "))}"><b>${esc(l.b)}</b>${l.t ? `<span>${esc(l.t)}</span>` : ""}</div>`).join("")}
        ${g.events.length > 3 ? `<div class="rv-more">и ещё ${g.events.length - 3}</div>` : ""}
      </div>
    </div>`;
  }).join("");
  const remind = reminders.length ? `<div class="rv-rem">${iconHtml("bell")}<span>Бот напоминал о сроке, последний раз ${esc(formatWhen(reminders[0].created_at))}</span></div>` : "";
  return `${rows || remind ? rows : `<div class="pf-quiet">Пока пусто</div>`}${remind}
    ${rows || remind ? `<button type="button" class="rd-recent-all" data-rd-all-activity><span>Вся активность${total ? ` · ${total}` : ""}</span><svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg></button>` : ""}`;
}

export function reportNow(detail, fileList, pub = null) {
  const pipe = detail.pipeline || [];
  const { hasFinal, hasVideo } = classifyFiles(fileList);
  if (detail.status === "cancelled" || !(can("reports.assemble") || can("reports.files")) || detail.dub_only && !hasVideo) return null;
  const r = pub?.request?.status === "rejected" ? pub.request : null;
  return productionNow({
    hasVideo, hasFinal, released: detail.status === "completed", hasPipeline: pipe.length > 0,
    pipeLeft: pipe.length && !pipe.every(s => s.done) ? `сдали ${pipe.filter(s => s.done || s.submitted_at).length} из ${pipe.length}` : "",
    canAssemble: can("reports.assemble"), canPost: can("posts.manage"),
    rejected: r && { by: r.reviewed_by_name || "", note: r.review_note || "", finalChanged: !!pub.final_changed },
  });
}

export function wayHtml(detail, now, { overdue = false, canEdit = false, fresh = false } = {}) {
  const pipe = detail.pipeline || [];
  const way = seriesWay({ createdAt: detail.created_at, deadline: detail.deadline, pipeline: pipe, groups: pipe.length ? pipelineGroups(pipe, !!detail.pipeline_parallel) : [], status: detail.status });
  if (!way) return "";
  const names = new Map((detail.assignees || []).map(a => [String(a.telegram_id), a.first_name || a.username || ""]));
  const nameOf = s => (s.telegram_id && names.get(String(s.telegram_id))) || s.user_name || s.role || "?";
  const released = detail.status === "completed", cancelled = detail.status === "cancelled";
  const pipeLeft = pipe.length && !pipe.every(s => s.done) ? `сдали ${way.done} из ${way.total}` : "";
  const due = deadlineKpi(detail.deadline, { status: detail.status, overdue });
  const title = released ? "Серия выпущена" : cancelled ? "Серия отменена" : now && !pipeLeft ? now.title
    : pipeLeft ? `Сдали ${way.done} из ${way.total}` : pipe.length ? "Команда сдала" : "Пайплайн не задан";
  const waiting = [...new Set(pipe.filter(s => s.current && !s.submitted_at).map(nameOf))];
  const sub = [];
  if (pipeLeft && waiting.length && !released && !cancelled) sub.push(`Ждём: ${esc(waiting.slice(0, 4).join(", "))}${waiting.length > 4 ? ` и ещё ${waiting.length - 4}` : ""}.`);
  if (now?.rejected) sub.push(esc(now.sub));
  else if (way.tookMs != null) sub.push(`${title === "Команда сдала" ? "Сдали" : "Команда сдала"} за ${spanWords(way.tookMs)}${way.lateMs == null || way.lateMs > 0 && due.tone === "bad" ? "" : way.lateMs > 0 ? `, на ${spanWords(way.lateMs)} позже срока` : ", в срок"}.`.replace(/\.{2,}$/, "."));
  if (way.slow && !detail.dub_only && !now?.rejected) sub.push(`Дольше всего: <b>${esc(nameOf(pipe[way.slow.i]))}</b>, ${spanWords(way.slow.wait)}`);
  if (!sub.length && now && now.sub) sub.push(esc(now.sub));
  const dueTag = canEdit ? `button type="button" id="chip-deadline" title="Изменить срок"` : "div";
  const go = now?.act && !pipeLeft ? `<button type="button" class="rd-now-go" ${now.act.jump ? `data-rd-jump="${now.act.jump}"` : `data-rd-click="${now.act.click}"`}>${now.label}</button>` : "";
  const bubble = p => {
    const s = pipe[p.i], name = nameOf(s);
    return `<span class="avatar-bubble${p.pending ? " wait" : ""}"${s.telegram_id ? ` data-avatar-for="${esc(s.telegram_id)}"` : ""}>${esc(initials(name))}</span>`;
  };
  const tip = c => c.people.map(p => `${nameOf(pipe[p.i])} · ${pipe[p.i].role || ""} · ${p.pending ? "ждём" : submittedWhen(pipe[p.i].done_at || pipe[p.i].submitted_at)}`).join("\n");
  const cluster = (c, k) => {
    const x = (c.from + c.to) / 2, shown = c.people.length > 5 ? c.people.slice(0, 4) : c.people;
    return `<div class="rw-who${x < 8 ? " l" : x > 92 ? " r" : ""}" style="--x:${x.toFixed(2)}%;--k:${k}" title="${esc(tip(c))}">${shown.map(bubble).join("")}${c.people.length > shown.length ? `<span class="avatar-bubble more">+${c.people.length - shown.length}</span>` : ""}</div>`;
  };
  const day = v => new Date(v).toLocaleDateString("ru-RU", { day: "numeric", month: "short" });
  const near = (a, b) => a != null && b != null && Math.abs(a - b) < 23;
  const nowAt = way.now, endAt = nowAt ?? 100;
  const late = way.due != null && way.due < endAt ? way.due : null;
  const side = x => (x < 8 ? " l" : x > 92 ? " r" : "");
  const labels = [
    way.due != null ? `<span class="rw-lb due${late != null ? " late" : ""}${side(way.due)}" style="--x:${way.due.toFixed(2)}%">срок ${esc(due.date.split(" · ")[0])}</span>` : "",
    nowAt != null && !near(nowAt, way.due) ? `<span class="rw-lb${side(nowAt)}${way.due != null && Math.abs(nowAt - way.due) < 40 ? " tight" : ""}" style="--x:${nowAt.toFixed(2)}%">сегодня</span>` : "",
    nowAt == null && !near(100, way.due) && way.endAt ? `<span class="rw-lb r" style="--x:100%">${esc(day(way.endAt))}</span>` : "",
    !near(0, way.due) && !near(0, nowAt) ? `<span class="rw-lb l" style="--x:0%">${esc(day(Date.parse(String(detail.created_at).replace(" ", "T") + "Z")))}</span>` : "",
  ].join("");
  const track = pipe.length || detail.deadline ? `<div class="rw-track${fresh ? " play" : ""}" style="--now:${endAt.toFixed(2)}%">
      ${way.clusters.map(cluster).join("")}
      <div class="rw-line"><i class="ok" style="left:0;width:${(late ?? endAt).toFixed(2)}%"></i>${late != null ? `<i class="late" style="left:${late.toFixed(2)}%;width:${(endAt - late).toFixed(2)}%"></i>` : ""}</div>
      ${way.clusters.map(c => `<u class="rw-dot${c.people.every(p => p.pending) ? " wait" : ""}" style="--x:${((c.from + c.to) / 2).toFixed(2)}%"></u>`).join("")}
      ${way.due != null ? `<u class="rw-due${late != null ? " late" : ""}" style="--x:${way.due.toFixed(2)}%"></u>` : ""}
      ${way.gaps.map(g => `<span class="rw-gap${g.worst ? " worst" : ""}" style="--x:${((g.from + g.to) / 2).toFixed(2)}%">${spanWords(g.ms)}</span>`).join("")}
      ${labels}
    </div>` : "";
  return `<section class="rd-sec rd-way${now?.rejected && now.tone === "wait" ? " is-rejected" : ""}">
    <div class="rw-top">
      <div class="rw-t"><h3>${esc(title)}</h3>${sub.length ? `<p>${sub.join(" ")}</p>` : ""}</div>
      <${dueTag} class="rw-deadline ${due.tone}"><b>${esc(detail.deadline ? `${due.tone === "soon" || due.tone === "ok" ? "срок " : ""}${due.label}` : canEdit ? "Поставить срок" : "без срока")}</b>${canEdit ? iconHtml("edit") : ""}</${canEdit ? "button" : "div"}>
      ${go}
    </div>
    ${track}
  </section>`;
}

export function productionHtml(detail, fileList, pipeInner = "", rawSubs = 0, now = null, pub = null) {
  if (!can("reports.assemble") && !can("reports.files")) return "";
  const list = fileList || [];
  const { hasFinal, hasVideo, hasSubs: ownSubs, hasAudio, audio, video, subs } = classifyFiles(list);
  const hasSubs = ownSubs || rawSubs > 0;
  const released = detail.status === "completed";
  const pipe = detail.pipeline || [];
  const pipeDone = pipe.filter(s => s.done || s.submitted_at).length;
  const pipeLeft = pipe.length && !pipe.every(s => s.done) ? `сдали ${pipeDone} из ${pipe.length}` : "";
  const sendFile = [...list].reverse().find(isFinalFile) || [...list].reverse().find(isVideoFile);
  const sendBtn = sendFile ? `<button class="rd-add" data-send-file="${sendFile.id}" data-file-name="${esc(sendFile.file_name || "видео")}" title="Бот перешлёт видео выбранным людям">${iconHtml("mail")}Прислать…</button>` : "";
  const nyaa = can("reports.files") && !detail.dub_only && !hasVideo ? `<button class="rd-add rd-nyaa" id="report-nyaa" title="Сервер скачивает видео целиком, это долго и нагружает канал">${iconHtml("download")}<span>Скачать с Nyaa<small>качает сервер</small></span></button>` : "";
  const missing = [pipeLeft ? "озвучку" : "", !hasVideo ? "видео" : ""].filter(Boolean);
  const ready = hasVideo && !hasFinal && !pipeLeft && (detail.pipeline_roles || []).length;
  const voiced = !pipeLeft && (hasAudio || pipe.length > 0);
  const layers = `<span class="rd-iso${hasFinal ? " done" : ""}" title="${esc([hasVideo ? "видео есть" : "нет видео", hasSubs ? "субтитры есть" : "нет субтитров", voiced ? "озвучка сдана" : "озвучка не сдана"].join(", "))}"><i class="${hasVideo ? "on" : ""}"></i><i class="${hasSubs ? "on" : ""}"></i><i class="${voiced ? "on" : ""}"></i></span>`;
  const assemble = can("reports.assemble") ? `${layers}<button class="rd-add${ready ? " primary" : hasVideo ? "" : " idle"}" id="report-assemble"${missing.length && !hasFinal ? ` title="Ждёт: ${esc(missing.join(" и "))}"` : ""}>${iconHtml("film")}${hasFinal ? "Собрать заново" : "Собрать финал"}</button>` : "";
  const post = can("posts.manage") && hasFinal ? `<button class="rd-add" id="report-post">${iconHtml("megaphone")}Пост в канал</button>` : "";
  const postState = pub?.request?.want_post ? { pending: "на проверке", queued: "отправляется", sending: "отправляется", done: "опубликован", failed: "не отправился", rejected: "отклонён", skipped: "без публикации" }[pub.request.post_status] : "";
  const dots = pipe.length ? `<span class="rd-fs-dots">${pipe.map(s => `<i class="${s.done || s.submitted_at ? "on" : ""}" title="${esc((s.user_name || "") + " · " + (s.role || ""))}"></i>`).join("")}</span>` : "";
  const voiceBody = `<div class="rd-fs-lines">
      <span class="${hasSubs ? "ok" : ""}"${!ownSubs && rawSubs ? ` title="Файл субтитров лежит в «Равках и субтитрах», сборка возьмёт его оттуда"` : ""}>Субтитры ${hasSubs ? `${(ownSubs ? subs : rawSubs) > 1 ? ` ${ownSubs ? subs : rawSubs}` : ""} ✓${ownSubs ? "" : " из равок"}` : "—"}</span>
      ${audio ? `<span class="ok">Аудио ${audio} ✓</span>` : ""}
      ${pipe.length ? `<span class="${pipeLeft ? "" : "ok"}">Команда ${pipeDone}/${pipe.length} ${dots}</span>` : audio ? "" : `<span>Звук —</span>`}
    </div>`;
  const voiceState = pipeLeft ? "todo" : hasSubs || hasAudio || pipe.length ? "done" : "opt";
  const steps = [
    { title: "Субтитры и звук", state: voiceState, label: voiceState === "opt" ? "необязательно" : voiceState === "done" && hasSubs ? "всё сдано" : "", body: voiceState === "done" && hasSubs ? "" : voiceBody, f: pipe.length ? pipeDone / pipe.length : hasSubs || hasAudio ? 1 : 0 },
    { title: "Видео", state: hasVideo ? "done" : pipeLeft ? "wait" : "todo", label: hasFinal ? "финал есть" : hasVideo ? (video > 1 ? `прикреплено ${video}` : "прикреплено") : pipeLeft ? "после озвучки" : "нужно добавить", body: sendBtn + nyaa, f: hasVideo ? 1 : 0 },
    { title: "Сборка", state: hasFinal ? "done" : hasVideo && !pipeLeft ? "todo" : "wait", label: hasFinal ? "финал собран" : missing.length ? `ждёт ${missing.join(" и ")}` : "можно собирать", body: assemble, dup: now?.act?.click === "#report-assemble", f: hasFinal ? 1 : 0 },
    { title: "Пост", state: released ? "done" : hasFinal ? "todo" : "wait", label: postState ? postState : released ? "серия выпущена" : now?.rejected ? (now.tone === "go" ? "нужна новая заявка" : "заявка отклонена") : hasFinal ? "можно готовить" : "после сборки", body: post, dup: now?.act?.click === "#report-post", f: released ? 1 : 0 },
  ];
  const cur = released ? -1 : steps.findIndex(x => x.state === "todo");
  const doneCount = steps.filter(x => x.state === "done").length;
  const CHECK = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
  const stepHtml = (x, i) => `<li class="rd-fs ${x.state}${i === cur ? " cur" : ""}" style="--f:${Math.max(0, Math.min(1, x.f)).toFixed(3)}">
      <div class="rd-fs-rail"><span class="rd-fs-n">${x.state === "done" ? CHECK : i + 1}</span>${i < steps.length - 1 ? `<i class="rd-fs-line"></i>` : ""}</div>
      <b>${x.title}</b>
      ${x.label ? `<small>${x.label}</small>` : ""}
      ${x.body ? `<div class="rd-fs-act${x.dup ? " rd-dup" : ""}">${x.body}</div>` : ""}
    </li>`;
  return `<div class="rd-sec rd-prod" id="rd-prod">
    <h3>Выпуск серии <span class="n">${released ? "серия выпущена" : `готово ${doneCount} из ${steps.length}`}</span></h3>
    <ol class="rd-flow">${steps.map(stepHtml).join("")}</ol>
    <div id="rd-prod-asm"></div>
    <div id="rd-prod-pub"></div>
    <div id="rd-live" class="rd-live"></div>
    ${pipeInner ? `<div class="rd-pipe">${pipeInner}</div>` : ""}
  </div>`;
}

const ASS_NAME_RE = /\.(ass|ssa)$/i;
const SIGNS_NAME_RE = /надпис|sign/i;
const rawFilePath = (kind, f) => f.id != null && !f.legacy
  ? `/report/{id}/raws/files/${f.id}/file`
  : `/report/{id}/raws/legacy/${kind}/${Number(f.character_id || 0)}/file`;

export function rawKindsHtml(kinds, { canAdd, addAttr, dlAttr }) {
  const filled = kinds.filter(k => k.entries.length);
  const empty = kinds.filter(k => !k.entries.length);
  const row = (k, f) => dlAttr === "raw"
    ? `<div class="raw-row">
        <span class="raw-ic">${rawIcon(f.name)}</span>
        <span class="raw-name" title="${esc(f.name || "файл")}">${esc(f.name || "файл")}${f.character_name ? ` · ${esc(f.character_name)}` : (f.character_id ? ` · персонаж #${Number(f.character_id)}` : "")}</span>
        <span class="fi-acts">
        ${ASS_NAME_RE.test(f.name || "") && !SIGNS_NAME_RE.test(f.name || "") ? `<button class="icon-btn fi-act" data-count-lines="${esc(rawFilePath(k.kind, f))}" data-file-name="${esc(f.name || k.kind)}" title="Посчитать реплики по дабберам" aria-label="Посчитать реплики">${FILE_ACT_ICONS.lines}</button>` : ""}
        <button class="icon-btn fi-act" data-media-send="${f.id == null ? (f.legacy || f.id == null ? `raws/legacy/${esc(k.kind)}/${Number(f.character_id || 0)}` : `raws/${esc(k.kind)}`) : `raws/files/${esc(f.id)}`}" data-file-name="${esc(f.name || k.kind)}" title="Прислать кому-то" aria-label="Прислать кому-то">${FILE_ACT_ICONS.send}</button>
        <button class="icon-btn fi-act" data-raw-dl="${esc(k.kind)}" data-raw-id="${f.id == null ? "" : esc(f.id)}" data-raw-legacy="${f.legacy || f.id == null ? "1" : "0"}" data-raw-character="${Number(f.character_id || 0)}" data-raw-name="${esc(f.name || k.kind)}" title="Скачать" aria-label="Скачать">${FILE_ACT_ICONS.download}</button>
        ${f.can_delete ? `<button class="icon-btn fi-act fi-del" data-raw-delete data-raw-id="${f.id == null ? "" : esc(f.id)}" data-raw-kind="${esc(k.kind)}" data-raw-character="${Number(f.character_id || 0)}" data-file-name="${esc(f.name || k.kind)}" title="Удалить файл" aria-label="Удалить ${esc(f.name || k.kind)}">${FILE_ACT_ICONS.trash}</button>` : ""}
        </span>
      </div>`
    : `<div class="raw-row">
        <span class="raw-ic">${rawIcon(f.name)}</span>
        <span class="raw-name" title="${esc(f.name || "файл")}">${esc(f.name || "файл")}</span>
        <span class="fi-acts">
        <button class="icon-btn fi-act" data-media-send="sources/files/${esc(f.id)}" data-file-name="${esc(f.name || k.kind)}" title="Прислать кому-то" aria-label="Прислать кому-то">${FILE_ACT_ICONS.send}</button>
        <button class="icon-btn fi-act" data-source-dl="${esc(f.id)}" data-source-name="${esc(f.name || k.kind)}" title="Скачать" aria-label="Скачать">${FILE_ACT_ICONS.download}</button>
        ${f.can_delete ? `<button class="icon-btn fi-act fi-del" data-source-delete="${esc(f.id)}" data-file-name="${esc(f.name || k.kind)}" title="Удалить общий исходник" aria-label="Удалить ${esc(f.name || k.kind)}">${FILE_ACT_ICONS.trash}</button>` : ""}
        </span>
      </div>`;
  return `
  <div class="raw-list">${filled.map(k => `
    <section class="raw-kind">
      <div class="raw-kind-head">
        <span class="raw-label">${esc(k.label)}</span>
        <span class="raw-kind-count">${k.entries.length}</span>
        ${canAdd ? `<button class="rd-add" ${addAttr}="${esc(k.kind)}">+ Добавить файлы</button>` : ""}
      </div>
      ${k.entries.map(f => row(k, f)).join("")}
    </section>`).join("")}</div>
  ${empty.length ? `<div class="rd-chips">${empty.map(k => canAdd
    ? `<button class="rd-chip" ${addAttr}="${esc(k.kind)}" title="Добавить файлы: ${esc(k.label)}">+ ${esc(k.label)}</button>`
    : `<span class="rd-chip off">${esc(k.label)}</span>`).join("")}</div>` : ""}`;
}

export function fileHtml(f, canEdit = true, sub = null, shownName = "") {
  const audioRe = AUDIO_RE;
  const isAudio = audioRe.test(f.file_type || "") || audioRe.test(f.file_name || "");
  const canDelete = f.can_delete === undefined ? canEdit : !!f.can_delete;
  const name = esc(f.file_name || f.file_type || "");
  return `<div class="file-item fi-compact">
    <div class="fi-main"><div class="fi-name">${esc(FILE_ICONS[f.file_type] || "📎")} <span>${esc(f.file_name || f.file_type)}</span> <span class="meta">${esc(prettySize(f.file_size_label))}</span></div>${f.uploaded_by ? `
      <span class="file-by"><span class="avatar-bubble" data-avatar-for="${esc(f.uploaded_by.telegram_id || "")}">${esc(initials(f.uploaded_by.name || "?"))}</span><b${shownName && shownName !== f.uploaded_by.name ? ` title="${esc(f.uploaded_by.name || "")}"` : ""}>${esc(shownName || f.uploaded_by.name || "")}</b>${f.created_at ? `<em>${esc(submittedWhen(f.created_at))}</em>` : ""}${sub ? `<span class="fi-sub" title="Этот человек отметил сдачу в пайплайне">✓ сдача · ${esc(sub)}</span>` : ""}</span>` : ""}</div>
    <div class="fi-acts">
    ${isAudio ? `<button class="icon-btn fi-act" data-play-file="${f.id}" title="Слушать" aria-label="Слушать">${FILE_ACT_ICONS.play}</button>` : ""}
    ${isAudio && canEdit ? `<button class="icon-btn fi-act" data-qc-file="${f.id}" title="AI-проверка звука" aria-label="AI-проверка">${FILE_ACT_ICONS.qc}</button>` : ""}
    ${ASS_NAME_RE.test(f.file_name || "") && !SIGNS_NAME_RE.test(f.file_name || "") ? `<button class="icon-btn fi-act" data-count-lines="/report/{id}/files/${f.id}/download" data-file-name="${name}" title="Посчитать реплики по дабберам" aria-label="Посчитать реплики">${FILE_ACT_ICONS.lines}</button>` : ""}
    ${/\.(ass|ssa)$/i.test(f.file_name || "") ? `<button class="icon-btn fi-act" data-mark-dubbers="${f.id}" data-file-name="${name}" title="Разметить дабберами: допишет к каждой реплике, кто озвучивает персонажа" aria-label="Разметить дабберами">${FILE_ACT_ICONS.dubbers}</button>` : ""}
    <button class="icon-btn fi-act" data-send-file="${f.id}" data-file-name="${name}" title="Прислать кому-то" aria-label="Прислать кому-то">${FILE_ACT_ICONS.send}</button>
    <button class="icon-btn fi-act" data-download-file="${f.id}" data-file-name="${esc(f.file_name || "")}" title="Скачать" aria-label="Скачать">${FILE_ACT_ICONS.download}</button>
    ${canDelete ? `<button class="icon-btn fi-act fi-del danger-zone" data-delete-file="${f.id}" data-file-name="${name}" title="Удалить файл" aria-label="Удалить файл">${FILE_ACT_ICONS.trash}</button>` : ""}
    </div>
    <div id="qc-result-${f.id}" style="width:100%;"></div>
  </div>`;
}

export async function openReportLogSheet(publicId, kind) {
  const title = kind === "history" ? "🕓 История" : "📜 Активность";
  const overlay = openSheet(`<h2>${title}</h2>${dialogSkeletonHtml(5)}`);
  const sheet = overlay.querySelector(".sheet");

  let offset = 0;
  const pageSize = 20;
  let events = [];

  function eventLineHtml(ev) {
    if (kind === "history") {
      return `<div class="note-item">
        <div class="meta">${esc(ev.actor)} · ${esc(formatWhen(ev.created_at))}</div>
        <div>${esc(ev.new_status_label || "")}${ev.comment ? `: ${esc(ev.comment)}` : ""}</div>
      </div>`;
    }
    return `<div class="note-item">
      <div class="meta">${esc(ev.actor)} · ${esc(formatWhen(ev.created_at))}</div>
      <div>${esc(ev.action || "")}${ev.detail ? ` — ${esc(ev.detail)}` : ""}</div>
    </div>`;
  }

  async function loadMore() {
    const res = await apiGet(`/report/${publicId}/${kind}`, { offset, page_size: pageSize });
    events = events.concat(res.events || []);
    offset += (res.events || []).length;
    sheet.innerHTML = `
      <h2>${title}</h2>
      <div id="log-list">${events.map(eventLineHtml).join("") || `<div class="no-assignee">Пока пусто</div>`}</div>
      ${res.has_more ? `<div class="sheet-actions"><button class="btn" id="log-more">Показать ещё</button></div>` : ""}
      <div class="sheet-actions"><button class="btn" data-close>Закрыть</button></div>
    `;
    sheet.querySelectorAll("[data-close]").forEach(b => b.addEventListener("click", () => overlay.remove()));
    const moreBtn = sheet.querySelector("#log-more");
    if (moreBtn) moreBtn.addEventListener("click", async () => {
      moreBtn.disabled = true;
      moreBtn.textContent = "Загрузка…";
      try {
        await loadMore();
      } catch (e) {
        toast(`Не удалось загрузить ещё: ${e.message}`, "error");
        moreBtn.disabled = false;
        moreBtn.textContent = "Показать ещё";
      }
    });
  }

  try {
    await loadMore();
  } catch (e) {
    sheet.innerHTML = `<div style="color:var(--s-stop);">Не удалось загрузить: ${esc(e.message)}</div><div class="sheet-actions"><button class="btn" data-close>Закрыть</button></div>`;
    sheet.querySelector("[data-close]").addEventListener("click", () => overlay.remove());
  }
}

