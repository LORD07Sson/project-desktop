
// Actor field of .ass subtitles ↔ title characters and their dubbers. Pure functions, no DOM.

const LOOK_LAT = "abcehkmoptxy", LOOK_CYR = "авсенкмортху";
const swapLook = (w, from, to) => w.replace(/./gu, ch => { const i = from.indexOf(ch); return i < 0 ? ch : to[i]; });
function oneScript(low) {
  const lat = (low.match(/[a-z]/g) || []).length, cyr = (low.match(/[а-яё]/g) || []).length;
  if (!lat || !cyr) return low;
  return low.replace(/[a-zа-яё]+/g, w => {
    const l = (w.match(/[a-z]/g) || []).length;
    if (l && l < w.length) return l * 2 > w.length ? swapLook(w, LOOK_CYR, LOOK_LAT) : swapLook(w, LOOK_LAT, LOOK_CYR);
    if (w.length > 1) return w;
    return cyr > lat ? swapLook(w, LOOK_LAT, LOOK_CYR) : swapLook(w, LOOK_CYR, LOOK_LAT);
  });
}
const lowName = s => oneScript(String(s || "").normalize("NFKC").toLowerCase()).replace(/[«»"'`]/g, "").replace(/\s+/g, " ").trim();
export const normName = s => lowName(s).replace(/ё/g, "е");

const ROMAJI = [
  [/sh/g, "ш"], [/ch/g, "ч"], [/ts/g, "ц"], [/j/g, "дж"], [/ya/g, "я"], [/yu/g, "ю"], [/yo/g, "ё"], [/th/g, "т"], [/ph/g, "ф"], [/ck/g, "к"], [/q/g, "к"], [/x/g, "кс"], [/w/g, "в"],
];
const LATIN = Object.fromEntries([..."abcdefghiklmnoprstuvyz"].map((ch, i) => [ch, [..."абкдефгхиклмнопрстувиз"][i]]));
const toCyrillic = s => (/[a-z]/.test(s) ? ROMAJI.reduce((a, [re, to]) => a.replace(re, to), s).replace(/[a-z]/g, ch => LATIN[ch] || ch) : s);
const AFTER_SIBILANT = { а: "я", у: "ю", о: "ё", э: "е" };
const soundKey = s => toCyrillic(lowName(s))
  .replace(/(дж|[шчж])([ауоэ])/g, (_, c, v) => c + AFTER_SIBILANT[v])
  .replace(/тс/g, "ц").replace(/дж|ж/g, "дз").replace(/[шщ]/g, "с").replace(/ч/g, "т")
  .replace(/(^|[^д])з/g, "$1дз")
  .replace(/э/g, "е").replace(/й[оё]/g, "ё").replace(/й/g, "и")
  .replace(/н(?=[мбп])/g, "м").replace(/([оё])у/g, "$1").replace(/у(?=[иеа])/g, "в").replace(/([а-яё])\1+/g, "$1");
const looseKey = k => k.replace(/ё/g, "е").replace(/л/g, "р").replace(/в/g, "б").replace(/ц(?=[ие])/g, "с").replace(/ь/g, "");

function dialogueLayout(lines) {
  let section = "", fields = null;
  return lines.map(line => {
    const head = /^\s*\[([^\]]+)\]/.exec(line);
    if (head) { section = head[1].toLowerCase(); fields = null; return null; }
    if (section !== "events") return null;
    if (/^\s*Format\s*:/i.test(line)) { fields = line.slice(line.indexOf(":") + 1).split(",").map(f => f.trim().toLowerCase()); return null; }
    if (!fields || !/^\s*Dialogue\s*:/i.test(line)) return null;
    const actor = fields.indexOf("name") >= 0 ? fields.indexOf("name") : fields.indexOf("actor");
    return actor >= 0 ? { fields, actor } : null;
  });
}

function splitDialogue(line, count) {
  const colon = line.indexOf(":");
  const prefix = line.slice(0, colon + 1);
  const parts = [];
  let rest = line.slice(colon + 1);
  for (let i = 0; i < count - 1; i++) {
    const c = rest.indexOf(",");
    if (c < 0) return null;
    parts.push(rest.slice(0, c));
    rest = rest.slice(c + 1);
  }
  parts.push(rest);
  return { prefix, parts };
}

const HIDDEN_RE = /[\u00ad\u200b-\u200f\u2060\ufeff]/g;
const DRAWING_RE = /\{[^}]*\\p[1-9][^}]*\}/;
const FX_EFFECT_RE = /^(?:fx|karaoke|template\b|code\b)/i;
const STRICT_SIGN_STYLE_RE = /^(?:signs?|sign[\s_-].*|надпис[ьи].*|титр[ы]?.*|credits?.*|karaoke.*|romaji.*|примечан.*|notes?.*|logo.*|watermark.*|screen.*)$/i;
const SIGN_STYLE_RE = /^(?:signs?|sign[\s_-].*|надпис[ьи].*|титр[ы]?.*|title.*|credits?.*|karaoke.*|romaji.*|lyrics.*|opening.*|ending.*|op(?:[\s_-].*)?|ed(?:[\s_-].*)?|песня.*|примечан.*|notes?.*|logo.*|watermark.*|screen.*)$/i;

function parseAssSecs(v) {
  const m = /^(\d+):(\d+):(\d+(?:\.\d+)?)$/.exec(String(v || "").trim());
  return m ? +m[1] * 3600 + +m[2] * 60 + +m[3] : null;
}

function cleanAssText(raw) {
  return String(raw || "").replace(/\{[^}]*\}/g, "").replace(/\\[Nnh]/g, " ").replace(/\s+/g, " ").trim();
}

function parseDialogueRows(text) {
  const lines = String(text || "").replace(/^\uFEFF/, "").split(/\r?\n/);
  const layout = dialogueLayout(lines);
  const rows = [];
  lines.forEach((line, i) => {
    const l = layout[i];
    if (!l) return;
    const d = splitDialogue(line, l.fields.length);
    if (!d) return;
    const si = l.fields.indexOf("start");
    const ei = l.fields.indexOf("end");
    const yi = l.fields.indexOf("style");
    const fi = l.fields.indexOf("effect");
    const rawText = d.parts[l.fields.length - 1];
    const actor = d.parts[l.actor].replace(HIDDEN_RE, "").trim();
    const style = yi >= 0 ? d.parts[yi].trim() : "";
    const effect = fi >= 0 ? d.parts[fi].trim() : "";
    const cleanText = cleanAssText(rawText);
    const t0 = si >= 0 ? parseAssSecs(d.parts[si]) : null;
    const t1 = ei >= 0 ? parseAssSecs(d.parts[ei]) : null;
    const dur = t0 != null && t1 != null && t1 > t0 ? t1 - t0 : 0;
    const isDrawing = DRAWING_RE.test(rawText);
    const isFx = !!effect && FX_EFFECT_RE.test(effect);
    const isEmptyText = !cleanText;
    const isStrictSignStyle = !!style && STRICT_SIGN_STYLE_RE.test(style);
    const isSignStyle = isStrictSignStyle || (!!style && SIGN_STYLE_RE.test(style));
    const isSignActor = !!actor && SIGN_ACTOR_RE.test(normName(actor));
    const nonSpeech = isDrawing ? "drawing" : isFx ? "fx" : isEmptyText ? "empty_text" : "";
    const isSign = !nonSpeech && (isSignActor || isStrictSignStyle || (!actor && isSignStyle));
    rows.push({
      lineNo: i + 1,
      start: si >= 0 ? d.parts[si].trim().replace(/\.\d+$/, "") : "",
      t0,
      t1,
      dur,
      style,
      actor,
      text: cleanText,
      words: cleanText ? cleanText.split(/\s+/).filter(Boolean).length : 0,
      nonSpeech,
      isSign,
    });
  });
  return rows;
}

export function assActors(text) {
  const rows = parseDialogueRows(text);
  const counts = new Map();
  const styles = new Map();
  let total = 0, empty = 0, signs = 0, nonSpeech = 0;
  for (const row of rows) {
    if (row.nonSpeech) { nonSpeech += 1; continue; }
    total += 1;
    if (row.style) styles.set(row.style, (styles.get(row.style) || 0) + 1);
    if (row.isSign) { signs += 1; continue; }
    if (!row.actor) { empty += 1; continue; }
    const cur = counts.get(row.actor) || { lines: 0, dur: 0, words: 0 };
    cur.lines += 1;
    cur.dur += row.dur;
    cur.words += row.words;
    counts.set(row.actor, cur);
  }
  return {
    total,
    empty,
    signs,
    nonSpeech,
    styles: [...styles].map(([name, lines]) => ({ name, lines })).sort((a, b) => b.lines - a.lines),
    actors: [...counts].map(([actor, stat]) => ({ actor, lines: stat.lines, dur: stat.dur, words: stat.words })).sort((a, b) => b.lines - a.lines),
  };
}

/** "Персонаж (Даббер)", "[Даббер] Персонаж", "Персонаж - Даббер", "Даббер: Персонаж", "Персонаж | Даббер", "Персонаж / Даббер" or just one name. */
const ACTOR_FORMS = [
  ["lead", /^[([]\s*([^)\]]+?)\s*[)\]]\s*[-–—:]?\s*(.+)$/],
  ["dash", /^(.+?)(?:\s+[-–—]\s*|\s*[-–—]\s+)(.+)$/],
  ["bar", /^(.+?)\s*[|/]\s*(.+)$/],
  ["colon", /^(.+?)\s*:\s*(.+)$/],
  ["paren", /^(.+?)\s*[([]\s*([^)\]]+?)\s*[)\]]\s*$/],
];
const balanced = s => (s.match(/[([]/g) || []).length === (s.match(/[)\]]/g) || []).length;
export function splitActor(actor) {
  const s = String(actor || "").trim();
  for (const [form, re] of ACTOR_FORMS) {
    const m = re.exec(s);
    if (m && balanced(m[1]) && !(form === "lead" && REMARKS.has(normName(m[1])))) return { left: m[1].trim(), right: m[2].trim(), form };
  }
  return { left: s, right: "", form: "" };
}

const SAME_WORD = [
  ["мать", /^(?:мать|мама|мамаша|мамочка)$/], ["отец", /^(?:отец|папа|папаша|батя)$/], ["мужчина", /^(?:мужчина|мужик|мужичок)$/],
  ["бабушка", /^(?:бабушка|бабуля|бабка)$/], ["дедушка", /^(?:дедушка|дед|дедуля)$/], ["девочка", /^девочка$/], ["девушка", /^девушка$/],
  ["женщина", /^(?:женщина|тетка|тетя)$/], ["парень", /^парень$/], ["мальчик", /^(?:мальчик|пацан)$/], ["брат", /^(?:брат|братик)$/], ["сестра", /^(?:сестра|сестричка)$/],
  ["старик", /^старик$/], ["ребенок", /^ребенок$/], ["младший", /^младш(?:ий|ая)$/], ["старший", /^старш(?:ий|ая)$/], ["голос", /^голос$/],
];
const NARRATOR_RE = /^(?:рассказчи(?:к|ца)|нарратор|narrator|диктор|(?:голос )?за кадром|закадровый голос)$/;
const plainWord = w => (SAME_WORD.find(([, re]) => re.test(w)) || [w])[0];
const isCommon = w => SAME_WORD.some(([to]) => to === w);
const nameWords = s => {
  const n = normName(s);
  return NARRATOR_RE.test(n) ? ["рассказчик"] : n.split(/[^a-zа-я0-9]+/).filter(Boolean).map(plainWord);
};
const soundWords = s => (NARRATOR_RE.test(normName(s)) ? ["рассказчик"] : lowName(s).split(/[^a-zа-яё0-9]+/).filter(Boolean).map(w => (isCommon(plainWord(normName(w))) ? plainWord(normName(w)) : soundKey(w))));

function characterIndex(characters) {
  const exact = new Map(), list = [];
  for (const c of characters || []) {
    const n = normName(c.name);
    if (!n) continue;
    if (!exact.has(n)) exact.set(n, c);
    const words = nameWords(c.name), sounds = soundWords(c.name);
    if (words.length) list.push({ c, words, sounds, loose: sounds.map(looseKey) });
  }
  const byWord = n => { const hits = list.filter(x => x.words[0] === n && !(isCommon(n) && x.words.length > 1)); return hits.length ? hits[0].c : null; };
  return { exact, list, named: n => exact.get(n) || (n.includes(" ") ? null : byWord(n)) };
}
const isSwap = (a, b) => a.length === b.length && [...a].sort().join("") === [...b].sort().join("");
function editDistance(a, b, swaps = true) {
  if (Math.abs(a.length - b.length) > 2) return 9;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i), older = prev;
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (swaps && i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) cur[j] = Math.min(cur[j], older[j - 2] + 1);
    }
    older = prev;
    prev = cur;
  }
  return prev[b.length];
}
const CROWD_ROLE_RE = /^(?:люди$|толпа|массовка|дети|жител[ьи]|студент|школьни|учени|посетител|официант|продав|работни|рыцар|солдат|демон|пират|прохож|клиент|прислуг|горничн|коллег|фон|рандом|охран|служ|авантюрист|одноклассни|пассажир|человек|чел$|шеф$|босс$|капитан|пилот|куртизанк|голос|объявлени|оповещени|мужчина|женщина|девушка|парень|мальчик|девочка|ребенок|старик|дедушка|бабушка)/;
const only = hits => {
  const set = [...new Set(hits)];
  if (set.length < 2) return set[0] || null;
  const main = set.filter(c => c.role === "main");
  return main.length === 1 ? main[0] : null;
};
const consonants = w => w.replace(/[аеёиоуыэюяйьъ]/g, "").replace(/(.)\1+/g, "$1");
const closeWord = (a, b) => {
  if (a === b) return true;
  const min = Math.min(a.length, b.length);
  if (min < 3 || isCommon(a) || isCommon(b)) return false;
  if (min <= 5 && a[0] !== b[0] && !a.endsWith(b) && !b.endsWith(a)) return false;
  if (min <= 4 && a[0] === b[0] && consonants(a) !== consonants(b)) return false;
  return editDistance(a, b, false) <= (min >= 8 ? 2 : 1);
};
function findCharacter(idx, name) {
  const n = normName(name);
  if (!n || !idx.list.length) return null;
  const bare = n.replace(/\s*[([][^)\]]*[)\]]\s*$/, "") || n;
  const exact = idx.exact.get(n) || idx.exact.get(bare);
  if (exact) return exact;
  const cut = String(name).replace(/\s*[([][^)\]]*[)\]]\s*$/, "") || String(name);
  const words = nameWords(cut), sounds = soundWords(cut), loose = sounds.map(looseKey);
  if (!words.length) return null;
  const common = isCommon(words[0]);
  const forms = [["words", words], ["sounds", sounds], ["loose", loose]];
  for (const [field, own] of forms) {
    const same = idx.list.filter(x => x[field].length === own.length && own.every(w => x[field].includes(w)));
    if (same.length) return only(same.map(x => x.c));
    if (own.length > 1) {
      const inside = idx.list.filter(x => own.every(w => x[field].includes(w)));
      if (inside.length) return only(inside.map(x => x.c));
    }
  }
  if (common) {
    if (words.length < 2) return null;
    return only(idx.list.filter(x => x.loose.length === loose.length && loose.every((w, i) => closeWord(w, x.loose[i]))).map(x => x.c));
  }
  for (const [field, own] of forms) {
    if (own[0].length < 2) continue;
    const first = idx.list.filter(x => x[field][0] === own[0]);
    if (first.length) return only(first.map(x => x.c)) || (field === "words" ? first[0].c : null);
    const any = own.length === 1 && own[0].length > 2 ? idx.list.filter(x => x[field].includes(own[0]) && !isCommon(x.words[0])) : [];
    if (any.length) return only(any.map(x => x.c));
  }
  if (/[a-z]/.test(cut.toLowerCase())) return null;
  const w = loose[0], crowd = CROWD_ROLE_RE.test(words[0]);
  if (w.length < 3 || crowd) return null;
  const starts = words.length === 1 && words[0].length >= 4 ? idx.list.filter(x => x.words[0].startsWith(words[0])) : [];
  const near = idx.list.map(x => ({ c: x.c, d: Math.min(closeWord(w, x.loose[0]) ? editDistance(w, x.loose[0], false) : 9, closeWord(words[0], x.words[0]) ? editDistance(words[0], x.words[0], false) : 9) })).filter(x => x.d < 9);
  if (near.length) { const best = Math.min(...near.map(x => x.d)); return only([...near.filter(x => x.d === best), ...starts].map(x => x.c)); }
  if (starts.length) return only(starts.map(x => x.c));
  if (words.length > 1 || w.length < 4) return null;
  const tail = idx.list.filter(x => x.loose.some(k => k.length > w.length && k.endsWith(w)));
  if (tail.length) return only(tail.map(x => x.c));
  const surname = w.length >= 5 ? idx.list.filter(x => x.loose.slice(1).some(k => closeWord(w, k)) && !isCommon(x.words[0])) : [];
  if (surname.length) return only(surname.map(x => x.c));
  return w.length >= 5 ? only(idx.list.filter(x => x.loose[0].startsWith(w)).map(x => x.c)) : null;
}

function userLabels(u) {
  return [u.name, u.username, u.username && `@${u.username}`].map(normName).filter(Boolean);
}
function findUser(users, name) {
  const n = normName(name);
  if (!n) return null;
  return (users || []).find(u => userLabels(u).includes(n))
    || (users || []).find(u => userLabels(u).some(l => l.split(" ")[0] === n)) || null;
}

/**
 * Import plan: which characters get which dubber, based on Actor values.
 * Returns { pairs: [{actor, lines, character, user}], unknownCharacters: [actor], unknownDubbers: [{actor, dubber}] }.
 */
export function planImport(actors, characters, users) {
  const idx = characterIndex(characters);
  const pairs = [], unknownCharacters = [], unknownDubbers = [];
  const taken = new Set();
  for (const { actor, lines } of actors) {
    const { left, right } = splitActor(actor);
    let character = findCharacter(idx, left), dubberName = right;
    if (!character && right) { character = findCharacter(idx, right); dubberName = left; }
    if (!character) { unknownCharacters.push(actor); continue; }
    if (!dubberName) continue;
    const user = findUser(users, dubberName);
    if (!user) { unknownDubbers.push({ actor, dubber: dubberName }); continue; }
    if (taken.has(character.id)) continue;
    taken.add(character.id);
    pairs.push({ actor, lines, character, user });
  }
  return { pairs, unknownCharacters, unknownDubbers };
}

/**
 * Rewrites Actor of every dialogue line whose character is known.
 * mode: "both" → "Персонаж (Даббер)", "dubber" → "Даббер".
 * Returns { text, changed, noActor, unknownActors: [actor], unvoiced: [character name] }.
 */
export function applyDubbers(text, characters, mode = "both") {
  const src = String(text || "");
  const bom = src.startsWith("﻿") ? "﻿" : "";
  const eol = /\r\n/.test(src) ? "\r\n" : "\n";
  const lines = src.slice(bom.length).split(/\r?\n/);
  const layout = dialogueLayout(lines);
  const idx = characterIndex(characters);
  const unknown = new Set(), unvoiced = new Set();
  let changed = 0, noActor = 0;
  const out = lines.map((line, i) => {
    const l = layout[i];
    if (!l) return line;
    const d = splitDialogue(line, l.fields.length);
    if (!d) return line;
    const actor = d.parts[l.actor].replace(HIDDEN_RE, "").trim();
    if (!actor) { noActor++; return line; }
    const { left, right } = splitActor(actor);
    const character = findCharacter(idx, left) || (right ? findCharacter(idx, right) : null);
    if (!character) { unknown.add(actor); return line; }
    const dubber = character.voiced_by && String(character.voiced_by.name || character.voiced_by.username || "").trim().replace(/^@/, "");
    if (!dubber) { unvoiced.add(character.name); return line; }
    const next = (mode === "dubber" ? dubber : `${character.name} (${dubber})`).replace(/,/g, " ");
    if (next === d.parts[l.actor]) return line;
    d.parts[l.actor] = next;
    changed++;
    return d.prefix + d.parts.join(",");
  });
  return { text: bom + out.join(eol), changed, noActor, unknownActors: [...unknown], unvoiced: [...unvoiced] };
}

/**
 * Dialogue lines per dubber, from the Actor field.
 * Actor may be "Даббер - Персонаж", "Персонаж (Даббер)", just "Персонаж" (dubber from the title's casting) or just "Даббер".
 * users: [{telegram_id, name, username}].
 * Returns { total, empty, signs, joint, dur, people: [{telegram_id, name, lines, joint, nicks, actors, jointActors, characters: [{id, name, image_url, lines}]}],
 * groups: [{members, lines, actors}] (a joint line is already in lines of every member), unknown: [{actor, lines, reason: "unknown" | "unvoiced" | "nodub"}], partial: [{actor, of, lines}] },
 * people and their characters sorted by lines, most first.
 */
// Actor values that mark on-screen text, not a voiced line.
const SIGN_ACTOR_RE = /^(надпис[ьи]|надпись \d+|экран|вывеска|табличка|экранный текст|название|заголовок|глава|эпизод|опенинг|эндинг|песня|op|ed|sfx|fx|karaoke|sign|signs|[a-zа-яё]*sign\d*|(?:next)?ep(?:isode)?\s*title\d*|editor\s*note(?:\s*builder)?\d*|text|title|caption|subtitle|титр|титры|примечание|note|comment|credit|credits)$/;

// Separators between several speakers of one line, and "together" fillers.
const JOIN_ACTOR_RE = /\s*(?:[,;&+]|\s(?:и|and|with|с)\s)\s*/i;
const EVERYONE_WORDS = new Set(["все", "всё", "вместе", "хором", "толпа", "all", "everyone", "together", "crowd"]);
const isEveryone = n => { const w = n.replace(/[^a-zа-я0-9 ]+/gi, " ").split(" ").filter(Boolean); return w.length > 0 && w.every(x => EVERYONE_WORDS.has(x)); };
const FILLERS = ["вместе", "хором", "together", "толпа", "массовка", "все", "всё"];
const REMARKS = new Set(["голос", "за кадром", "закадр", "мысли", "мысль", "шепот", "шепотом", "крик", "эхо", "флешбек", "флэшбек", "в прошлом", "в детстве", "по телефону", "по рации", "off", "voice", "vo", "thoughts", "flashback"]);
const AGE_RE = /(?<=\S)\s*[([]?(?:в (?:детстве|прошлом|молодости|юности)|мл\.?|ребенок|ребёнок|\d+|\?+)[)\]]?\s*$/i;
const fillerWord = w => {
  const x = normName(w).replace(/[^a-zа-я]/g, "");
  return !!x && FILLERS.some(f => x === f || (f.length >= 5 && x.length >= 5 && editDistance(x, f) <= 1));
};
function stripFiller(s) {
  let name = String(s || "").trim(), together = false;
  for (;;) {
    const m = /^(.*?)[\s([]*([^\s()[\]]+)[)\]]*\s*$/.exec(name);
    if (!m || !m[1].trim() || !fillerWord(m[2])) break;
    name = m[1].trim();
    together = true;
  }
  return { name, together };
}

/**
 * Dialogue lines the tally skips, in file order, so the roll can be fixed in Aegisub:
 * empty Actor, signs, and Actor values that matched nobody (pass countDubberLines(...).unknown).
 * → [{ start: "0:03:12", reason: "empty" | "sign" | "unknown" | "unvoiced" | "nodub", actor, text }]
 */
export function assSkippedLines(text, unknown = []) {
  const rows = parseDialogueRows(text);
  const bad = new Map(unknown.map(u => [u.actor.trim(), u.reason]));
  const out = [];
  for (const row of rows) {
    if (row.nonSpeech) continue;
    const reason = row.isSign ? "sign" : !row.actor ? "empty" : bad.get(row.actor) || "";
    if (!reason) continue;
    out.push({ start: row.start, reason, actor: row.actor, text: row.text, style: row.style });
  }
  return out;
}

export function assTimedLines(text) {
  return parseDialogueRows(text)
    .filter(row => !row.nonSpeech)
    .map(row => ({
      lineNo: row.lineNo,
      start: row.start,
      t0: row.t0,
      t1: row.t1,
      dur: row.dur,
      style: row.style,
      actor: row.actor,
      text: row.text,
      isSign: row.isSign,
    }));
}

export function countDubberLines(text, characters, users, aliases = {}) {
  const { total, empty, signs: preSigns, nonSpeech, styles, actors } = assActors(text);
  const idx = characterIndex(characters);
  const voices = new Map((users || []).map(u => [String(u.telegram_id), u]));
  for (const c of characters || []) {
    const tid = c.voiced_by && String(c.voiced_by.telegram_id || "");
    if (tid && !voices.has(tid)) voices.set(tid, { telegram_id: tid, name: String(c.voiced_by.name || c.voiced_by.username || "").replace(/^@/, ""), username: c.voiced_by.username || "" });
  }
  const labels = new Map([...voices.values()].map(u => [u, userLabels(u).map(l => l.replace(/^@/, ""))]));
  const alias = new Map(Object.entries(aliases || {}).map(([k, v]) => [normName(k), String(v)]));
  const key = s => normName(s).replace(/^@/, "");
  const one = test => { const hit = [...labels].filter(([, ls]) => ls.some(test)); return hit.length === 1 ? hit[0][0] : null; };
  const used = new Map(), partners = new Map(), present = [];
  const apart = (n, user) => (user && partners.get(n)?.size >= 3 && present.some(x => x.nick !== n && String(x.user.telegram_id) === String(user.telegram_id)) ? null : user);
  const person = name => {
    const n = key(name);
    if (!n) return null;
    const tid = alias.get(n);
    if (tid) return voices.get(tid) || { telegram_id: tid, name: String(name).trim() };
    const loose = n.length >= 4 && !idx.named(n);
    const typo = l => l.length >= 4 && (n.length >= 5 || l[0] === n[0] || isSwap(l, n)) && editDistance(l, n) <= (n.length >= 9 ? 2 : 1);
    const nearAlias = () => {
      const hit = [...new Set([...alias].filter(([k]) => typo(k)).map(([, id]) => id))];
      return hit.length === 1 ? voices.get(hit[0]) || { telegram_id: hit[0], name: [...alias].find(([k, id]) => id === hit[0] && typo(k))[0] } : null;
    };
    return one(l => l === n)
      || one(l => l.split(/[_\s.-]+/)[0] === n)
      || (n.length >= 3 ? one(l => l.startsWith(n)) : null)
      || (loose ? apart(n, one(typo) || nearAlias()) : null);
  };
  const guests = new Map();
  const knownGuest = name => {
    const k = key(name);
    if (guests.has(k)) return guests.get(k);
    if (k.length < 5) return null;
    const near = [...guests].filter(([g]) => g.length >= 5 && editDistance(g, k) <= 1);
    return near.length === 1 ? near[0][1] : null;
  };
  const serial = name => [...(partners.get(key(name)) || [])].filter(x => !person(x)).length >= 3;
  const guestable = (name, trusted = false) => {
    const k = key(name);
    return k.length >= 2 && /[a-zа-я]/i.test(k) && !REMARKS.has(k) && !isEveryone(k) && !SIGN_ACTOR_RE.test(k)
      && (trusted || !findCharacter(idx, name) || serial(name));
  };
  let paired = false;
  for (const { actor } of actors) {
    const { left, right } = splitActor(actor);
    const names = new Set([left, right].flatMap(side => side.split(JOIN_ACTOR_RE)).flatMap(x => { const { name } = stripFiller(x); return [name, ...name.split(/\s+/)]; }).map(key).filter(Boolean));
    for (const n of names) used.set(n, (used.get(n) || 0) + 1);
    if (right) for (const [n, other] of [[key(left), key(right)], [key(right), key(left)]]) partners.set(n, (partners.get(n) || new Set()).add(other));
  }
  for (const n of used.keys()) {
    const hit = alias.has(n) || [...labels.values()].some(ls => ls.includes(n) || ls.some(l => l.split(/[_\s.-]+/)[0] === n || (n.length >= 3 && l.startsWith(n)))) ? person(n) : null;
    if (hit && !present.some(x => x.nick === n)) present.push({ nick: n, user: hit });
  }
  const sameSound = (a, b) => /[a-z]/.test(a) !== /[a-z]/.test(b) && soundKey(a) === soundKey(b);
  const nearPresent = name => {
    const n = key(name);
    if (!paired || n.length < 3 || REMARKS.has(n) || idx.list.some(x => x.words.includes(n)) || CROWD_ROLE_RE.test(n)) return null;
    const pick = test => { const hit = present.filter(x => (used.get(n) || 0) <= used.get(x.nick) && test(x.nick)); return new Set(hit.map(x => String(x.user.telegram_id))).size === 1 ? hit[0].user : null; };
    return one(l => sameSound(l, n)) || pick(l => sameSound(l, n)) || apart(n, pick(l => l.length >= 3 && editDistance(l, n) <= (Math.min(l.length, n.length) >= 6 ? 2 : 1)));
  };
  const who = name => person(name) || nearPresent(name) || knownGuest(name);
  const expand = name => {
    const u = who(name);
    if (u) return [{ user: u, nick: name }];
    const words = name.split(/\s+/).filter(Boolean);
    if (words.length < 2) return null;
    const alone = paired;
    paired = paired || words.some(person);
    const hit = words.map(who);
    paired = alone;
    if (hit.every(Boolean)) return hit.map((user, i) => ({ user, nick: words[i] }));
    if (hit[0] && !hit.slice(1).some(Boolean) && !findCharacter(idx, name)) return [{ user: hit[0], nick: words[0] }];
    return null;
  };
  const crew = (side, open = false) => {
    let together = false;
    const names = side.split(JOIN_ACTOR_RE).map(x => { const f = stripFiller(x); together = together || f.together; return f.name; }).filter(Boolean);
    if (!names.length) return null;
    const alone = paired;
    paired = paired || names.length > 1 || together;
    const got = names.map(expand);
    paired = alone;
    const loose = open || together || got.some(Boolean), trusted = got.filter(Boolean).length >= 2;
    const out = [], fresh = [];
    for (let i = 0; i < names.length; i++) {
      if (got[i]) { out.push(...got[i]); continue; }
      if (!loose || !guestable(names[i], trusted) || (!open && /\s/.test(names[i]))) return null;
      fresh.push(names[i]);
      out.push({ guest: names[i], nick: names[i] });
    }
    for (const name of fresh) if (!knownGuest(name)) guests.set(key(name), { telegram_id: `name:${key(name)}`, name: name.trim().replace(/^@/, "") });
    return out.map(x => (x.guest ? { user: knownGuest(x.guest), nick: x.nick } : x));
  };
  const cast = character => {
    const tid = character.voiced_by && String(character.voiced_by.telegram_id || "");
    return tid ? { crew: [{ user: voices.get(tid) || { telegram_id: tid, name: character.voiced_by.name || "" }, nick: "" }], character } : { unvoiced: character };
  };
  let dubLeft = 0, dubRight = 0;
  for (const { actor, lines } of actors) {
    const { left, right } = splitActor(actor);
    if (!right) continue;
    const strict = side => side.split(JOIN_ACTOR_RE).map(x => stripFiller(x).name).filter(Boolean).every(n => person(n));
    if (strict(left)) dubLeft += lines;
    else if (strict(right)) dubRight += lines;
  }
  const single = actor => {
    const n = normName(actor);
    const exact = idx.named(n);
    if (exact) return cast(exact);
    const team = crew(actor);
    if (team) return { crew: team, character: null };
    const parts = actor.split(JOIN_ACTOR_RE).map(x => stripFiller(x).name).filter(Boolean);
    if (parts.length > 1) {
      const hits = [], missed = [];
      for (const part of parts) {
        const r = single(part);
        if (r && r.crew) hits.push(...r.crew); else missed.push(part);
      }
      if (hits.length) return { crew: hits, character: null, partial: missed };
    }
    const near = findCharacter(idx, actor);
    return near ? cast(near) : null;
  };
  const hero = role => (role && (idx.exact.get(normName(role)) || idx.exact.get(normName(role.replace(AGE_RE, ""))))) || findCharacter(idx, role) || (role && AGE_RE.test(role) ? findCharacter(idx, role.replace(AGE_RE, "")) : null);
  const resolve = actor => {
    const { left, right, form } = splitActor(actor);
    paired = !!right;
    if (!right) return single(actor);
    const order = dubRight > dubLeft ? [[right, left], [left, right]] : [[left, right], [right, left]];
    if (form === "bar") {
      const a = crew(left), b = a && crew(right);
      if (a && b && !findCharacter(idx, left) && !findCharacter(idx, right)) return { crew: [...a, ...b], character: null };
    }
    const sure = order.filter(([dub]) => dub.split(JOIN_ACTOR_RE).map(x => stripFiller(x).name).filter(Boolean).some(expand));
    for (const [dub, role] of sure.length === 1 ? [...sure, ...order.filter(x => x !== sure[0])] : order) {
      const team = crew(dub);
      if (team) return { crew: team, character: hero(role), roleName: role ? role.trim() : "" };
    }
    const many = order.filter(([dub]) => serial(dub));
    if (many.length === 1) {
      const team = crew(many[0][0], true);
      if (team) return { crew: team, character: hero(many[0][1]), roleName: many[0][1].trim() };
    }
    const lc = findCharacter(idx, left), rc = findCharacter(idx, right);
    let dub = null, role = null;
    if (rc && !lc) [dub, role] = [left, right];
    else if (lc && !rc) [dub, role] = [right, left];
    else if (!lc && !rc && (dubLeft || dubRight)) [dub, role] = order[0];
    const nick = dub && !REMARKS.has(key(dub)) && (form !== "paren" || /^[A-ZА-ЯЁ@]/.test(dub.trim()));
    if (nick) {
      const team = crew(dub, true);
      if (team) return { crew: team, character: hero(role), roleName: role ? role.trim() : "" };
    }
    const ch = lc || rc;
    return ch ? cast(ch) : single(actor);
  };
  const people = new Map(), groups = new Map(), unknown = [], partial = [], everyone = [];
  let signs = preSigns, joint = 0, dur = 0;
  const credit = ({ user, nick }, character, roleName, stat, actor) => {
    const id = String(user.telegram_id);
    const p = people.get(id) || { telegram_id: id, name: user.name || user.username || "", lines: 0, dur: 0, words: 0, joint: 0, chars: new Map(), actors: new Set(), jointActors: new Set(), nicks: new Set() };
    p.lines += stat.lines;
    p.dur += stat.dur || 0;
    p.words += stat.words || 0;
    if (actor) p.actors.add(actor);
    if (nick) p.nicks.add(nick.trim());
    if (character) {
      const ck = `c:${character.id}`;
      const c = p.chars.get(ck) || { id: character.id, name: character.name, image_url: character.image_url || "", lines: 0, matched: true, actors: [] };
      c.lines += stat.lines;
      if (actor) c.actors.push(actor);
      p.chars.set(ck, c);
    } else if (roleName && !REMARKS.has(key(roleName))) {
      const rk = `r:${soundWords(roleName).join(" ") || normName(roleName)}`;
      const c = p.chars.get(rk) || { id: null, name: roleName.replace(/\s+/g, " ").trim(), image_url: "", lines: 0, matched: false, actors: [] };
      c.lines += stat.lines;
      if (actor) c.actors.push(actor);
      p.chars.set(rk, c);
    }
    people.set(id, p);
    return p;
  };
  const together = (members, stat, actor) => {
    const list = [...new Map(members.map(m => [String(m.user.telegram_id), m])).values()];
    dur += stat.dur || 0;
    if (list.length < 2) { credit(list[0], null, "", stat, actor); return; }
    joint += stat.lines;
    for (const m of list) {
      const p = credit(m, null, "", stat, actor);
      p.joint += stat.lines;
      p.jointActors.add(actor);
    }
    const id = list.map(m => String(m.user.telegram_id)).sort().join(",");
    const g = groups.get(id) || { members: list.map(m => ({ telegram_id: String(m.user.telegram_id), name: m.user.name || m.user.username || "", nick: m.nick || "" })), lines: 0, dur: 0, actors: new Set() };
    g.lines += stat.lines;
    g.dur += stat.dur || 0;
    g.actors.add(actor);
    groups.set(id, g);
  };
  for (const { actor } of actors) if (!SIGN_ACTOR_RE.test(normName(actor)) && !isEveryone(normName(actor))) resolve(actor);
  for (const row of actors) {
    const { actor, lines } = row;
    const n = normName(actor);
    if (SIGN_ACTOR_RE.test(n)) { signs += lines; continue; }
    if (isEveryone(n)) { everyone.push(row); continue; }
    const r = resolve(actor);
    if (!r || r.unvoiced) {
      const reason = r ? "unvoiced" : (dubLeft || dubRight) && !splitActor(actor).right ? "nodub" : "unknown";
      unknown.push({ actor, lines, reason, character: r ? r.unvoiced.name : "" });
      continue;
    }
    const ids = new Set(r.crew.map(m => String(m.user.telegram_id)));
    if (ids.size === 1) { dur += row.dur || 0; credit(r.crew[0], r.character, r.roleName || "", row, actor); } else together(r.crew, row, actor);
    for (const part of r.partial || []) partial.push({ actor: part, of: actor, lines });
  }
  for (const row of everyone) {
    if (people.size < 2) { unknown.push({ actor: row.actor, lines: row.lines, reason: "unknown", character: "" }); continue; }
    together([...people.values()].map(p => ({ user: p, nick: "" })), row, row.actor);
  }
  const groupList = [...groups.values()].map(g => ({ ...g, actors: [...g.actors] })).sort((a, b) => b.lines - a.lines);
  const list = [...people.values()].map(({ chars, actors, jointActors, nicks, ...p }) => ({ ...p, actors: [...actors], jointActors: [...jointActors], nicks: [...nicks], characters: [...chars.values()].sort((a, b) => b.lines - a.lines) }));
  const typos = [];
  for (const p of list) {
    const uses = nick => actors.filter(x => p.actors.includes(x.actor) && [splitActor(x.actor).left, splitActor(x.actor).right].some(v => key(v) === key(nick))).reduce((a, x) => a + x.lines, 0);
    const own = [...new Map(p.nicks.map(n => [key(n), n])).values()].map(n => ({ nick: n, lines: uses(n) })).filter(x => x.lines);
    const known = n => alias.has(key(n)) || [...labels.values()].some(ls => ls.includes(key(n)));
    for (const x of own) {
      const right = own.find(y => y !== x && y.lines > x.lines && editDistance(key(y.nick), key(x.nick)) <= 2);
      const near = right ? right.nick : [...alias.keys()].concat(...labels.values()).find(l => editDistance(l, key(x.nick)) === 1);
      const shown = near && [...voices.values()].flatMap(u => [u.name, u.username]).find(v => v && key(v) === near);
      if (near && !known(x.nick)) typos.push({ nick: x.nick, right: shown || near, lines: x.lines, person: p.name });
    }
  }
  return { total, empty, signs, nonSpeech, styles, joint, dur, people: list.sort((a, b) => b.lines - a.lines), groups: groupList, unknown, partial, typos };
}

export function rollIssues(r, timed, characters = []) {
  const owner = new Map(), role = new Map();
  for (const p of r.people) for (const a of p.actors) if (!p.jointActors.includes(a)) owner.set(a, p);
  for (const p of r.people) for (const c of p.characters) for (const a of c.actors || []) role.set(a, c);
  const lines = timed.filter(l => !l.isSign && l.t0 != null && l.t1 != null).slice().sort((a, b) => a.t0 - b.t0);
  const overlaps = [], fast = [];
  lines.forEach((a, i) => {
    const own = owner.get(a.actor);
    for (let j = i + 1; own && j < lines.length && lines[j].t0 < a.t1 - 0.3; j++) {
      const b = lines[j];
      if (owner.get(b.actor) !== own) continue;
      const secs = Math.min(a.t1, b.t1) - b.t0;
      if (secs < 0.3) continue;
      overlaps.push({ person: own, a, b, secs, same: role.get(a.actor) === role.get(b.actor) });
    }
    const letters = String(a.text || "").replace(/\([^)]*\)/g, "").replace(/[^a-zа-яё0-9]+/gi, "").length;
    if (own && a.dur > 0 && letters >= 14 && letters / a.dur > 21) fast.push({ person: own, line: a, cps: letters / a.dur });
  });
  const voices = new Map();
  for (const p of r.people) for (const c of p.characters) {
    const key = c.id != null ? `c:${c.id}` : `r:${soundWords(c.name).join(" ")}`;
    const v = voices.get(key) || { name: c.name, id: c.id, by: [] };
    v.by.push({ person: p, lines: c.lines, actors: c.actors || [] });
    voices.set(key, v);
  }
  const split = [...voices.values()]
    .filter(v => v.id != null && v.by.length > 1)
    .map(v => { const by = v.by.slice().sort((a, b) => b.lines - a.lines); return { ...v, by, stray: by.slice(1).filter(x => x.lines <= 3 && by[0].lines >= x.lines * 5) }; })
    .sort((a, b) => b.by.reduce((x, y) => x + y.lines, 0) - a.by.reduce((x, y) => x + y.lines, 0));
  const recast = [];
  for (const c of characters || []) {
    const tid = c.voiced_by && String(c.voiced_by.telegram_id || "");
    const v = tid && voices.get(`c:${c.id}`);
    if (!v || v.by.some(x => x.person.telegram_id === tid)) continue;
    recast.push({ id: c.id, name: c.name, cast: String(c.voiced_by.name || c.voiced_by.username || "").replace(/^@/, ""), by: v.by });
  }
  return { overlaps: overlaps.sort((a, b) => a.a.t0 - b.a.t0), fast: fast.sort((a, b) => b.cps - a.cps), split, recast, count: overlaps.length + split.length + r.typos.length };
}

const MISS_SIGNS = [
  { key: "repeat", label: () => "повтор предыдущей строки", w: 5 },
  { key: "no_words", label: () => "только знаки препинания (без слов)", w: 4.5 },
  { key: "rolegap", label: l => `вся роль «${l.role}» — ровно разница`, w: 4 },
  { key: "sametime", label: () => "тот же тайминг, что у соседней реплики", w: 4 },
  { key: "cont_mid", label: () => "продолжение одной фразы", w: 3.5 },
  { key: "joint", label: l => `совместная «${l.role}» — могли не засчитать каждому`, w: 3 },
  { key: "overlap", label: () => "звучит одновременно с другой репликой", w: 2.8 },
  { key: "cont", label: () => "продолжение фразы без паузы", w: 2.2 },
  { key: "style", label: () => "нестандартный стиль", w: 1.8 },
  { key: "rare", label: l => `редкая роль «${l.role}»`, w: 1.5 },
  { key: "short", label: () => "короткая реплика", w: 1.2 },
];
const EVIDENCE = 8;

function baseStyleName(s) {
  return String(s || "")
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+(?:сверху|снизу|top|bot|bottom|up|down|left|right|alt|center|центре?)$/i, "")
    .replace(/[\s_-]+(?:сверху|снизу|top|bot|bottom)$/i, "")
    .trim();
}

export function missCandidates(timed, missing, matched = []) {
  const flat = s => String(s || "").toLowerCase().replace(/[^a-zа-яё0-9]+/gi, "");
  const ordered = timed
    .filter(l => !l.isSign)
    .slice()
    .sort((a, b) => (a.t0 ?? Infinity) - (b.t0 ?? Infinity) || (a.lineNo || 0) - (b.lineNo || 0));
  const styleUse = new Map(), actorUse = new Map();
  for (const l of ordered) {
    const bs = baseStyleName(l.style);
    if (bs) styleUse.set(bs, (styleUse.get(bs) || 0) + 1);
    actorUse.set(l.actor, (actorUse.get(l.actor) || 0) + 1);
  }
  const analyze = (l, i) => {
    const out = new Set();
    const ctxByKey = {};
    let prevOwn = null;
    for (let j = i - 1; j >= 0; j--) {
      const cand = ordered[j];
      if (l.t0 != null && cand.t0 != null && l.t0 - cand.t0 > 12) break;
      if (cand.actor === l.actor) { prevOwn = cand; break; }
      if (l.t0 == null && i - j >= 4) break;
    }
    const cleanFlat = flat(l.text);
    if (!cleanFlat) out.add("no_words");
    if (prevOwn && cleanFlat && flat(prevOwn.text) === cleanFlat && (l.t0 == null || prevOwn.t0 == null || Math.abs(l.t0 - prevOwn.t0) < 8)) {
      out.add("repeat");
      ctxByKey.repeat = prevOwn;
    }
    if (prevOwn && l.t0 != null && prevOwn.t0 != null && Math.abs(l.t0 - prevOwn.t0) < 0.05 && !out.has("repeat")) {
      out.add("sametime");
      ctxByKey.sametime = prevOwn;
    }
    if (l.t0 != null) {
      let overlapHit = null;
      for (let j = i - 1; j >= 0; j--) {
        const other = ordered[j];
        if (other.t0 == null || l.t0 - other.t0 > 12) break;
        if (other.actor !== l.actor && other.t1 != null && l.t0 >= other.t0 && l.t0 < other.t1 - 0.15) {
          overlapHit = other;
          break;
        }
      }
      if (!overlapHit && l.t1 != null) {
        for (let j = i + 1; j < ordered.length; j++) {
          const other = ordered[j];
          if (other.t0 == null || other.t0 >= l.t1 - 0.15) break;
          if (other.actor !== l.actor) { overlapHit = other; break; }
        }
      }
      if (overlapHit) {
        out.add("overlap");
        ctxByKey.overlap = overlapHit;
      }
    }
    if (prevOwn && l.t0 != null && prevOwn.t1 != null && !out.has("repeat") && !out.has("sametime")) {
      const gap = l.t0 - prevOwn.t1;
      const prevTail = String(prevOwn.text || "").replace(/[»"')\]]+$/, "").trim();
      const prevEllipsis = /(?:\.{2,}|…|[-–—])$/.test(prevTail);
      const prevOpen = prevEllipsis || !/[.!?]$/.test(prevTail);
      const startsLower = /^[«"'(–—-]*[а-яёa-z]/.test(l.text);
      const startsCont = /^(?:\.{2,}|…|[-–—])/.test(String(l.text || "").trim());
      if (gap <= 0.35 && prevOpen && (startsLower || prevEllipsis || startsCont)) {
        out.add("cont_mid");
        ctxByKey.cont_mid = prevOwn;
      } else if (gap <= 0.15 && prevOpen) {
        out.add("cont");
        ctxByKey.cont = prevOwn;
      }
    }
    const bs = baseStyleName(l.style);
    if (bs && (styleUse.get(bs) || 0) <= Math.max(2, ordered.length * 0.03)) out.add("style");
    if (cleanFlat && cleanFlat.length <= 3) out.add("short");
    return { keys: out, ctxByKey };
  };
  const all = ordered.map(analyze);
  const seen = new Map();
  const add = k => seen.set(k, (seen.get(k) || 0) + 1);
  const roleCount = p => new Set(p.actors.filter(a => actorUse.has(a) && !(p.joint || []).includes(a))).size;
  for (const p of matched) {
    const own = new Set(p.actors), shared = new Set(p.joint || []), many = roleCount(p) > 1;
    ordered.forEach((l, i) => {
      if (!own.has(l.actor)) return;
      all[i].keys.forEach(add);
      if (shared.has(l.actor)) add("joint");
      else if (many && actorUse.get(l.actor) <= 3) { add("rare"); add("rolegap"); }
    });
  }
  const factor = k => EVIDENCE / (EVIDENCE + (seen.get(k) || 0));
  const roleOf = actor => { const { right, left } = splitActor(actor); return right || left; };
  return missing.map(p => {
    const own = new Set(p.actors), shared = new Set(p.joint || []), many = roleCount(p) > 1;
    const list = [];
    ordered.forEach((l, i) => {
      if (!own.has(l.actor)) return;
      const keys = new Set(all[i].keys);
      const uses = actorUse.get(l.actor) || 0;
      if (shared.has(l.actor)) keys.add("joint");
      else if (many && uses <= 3 && uses === p.d) keys.add("rolegap");
      else if (many && uses <= 2) keys.add("rare");
      if (!keys.size) return;
      const info = { role: shared.has(l.actor) ? l.actor : roleOf(l.actor) };
      const weight = k => MISS_SIGNS.find(x => x.key === k).w * factor(k);
      const sorted = [...keys].sort((a, b) => weight(b) - weight(a));
      const ctxKey = sorted.find(k => all[i].ctxByKey[k]);
      const ctxLine = ctxKey ? all[i].ctxByKey[ctxKey] : null;
      const ctx = ctxLine ? { kind: ctxKey, start: ctxLine.start, actor: ctxLine.actor, text: ctxLine.text } : null;
      list.push({ line: l, ctx, score: sorted.reduce((a, k) => a + weight(k), 0), why: sorted.map(k => MISS_SIGNS.find(x => x.key === k).label(info)) });
    });
    return list.sort((a, b) => b.score - a.score);
  });
}

function withoutLine(r, actor) {
  const own = r.people.find(p => p.actors.includes(actor));
  if (own) return { owner: { ids: [own.telegram_id], name: own.name }, r: { ...r, people: r.people.map(p => (p === own ? { ...p, lines: p.lines - 1 } : p)).filter(p => p.lines || p.joint) } };
  const group = r.groups.find(g => g.actors.includes(actor));
  if (!group) return null;
  const ids = group.members.map(m => m.telegram_id);
  return {
    owner: { ids, name: group.members.map(m => m.name).join(", "), group: true },
    r: {
      ...r,
      people: r.people.map(p => (ids.includes(p.telegram_id) ? { ...p, joint: p.joint - 1 } : p)),
      groups: r.groups.map(g => (g === group ? { ...g, lines: g.lines - 1 } : g)).filter(g => g.lines),
    },
  };
}

const sameIds = (a, b) => a.length === b.length && a.every(id => b.includes(id));

const soloOnly = r => ({
  ...r,
  people: r.people.map(p => ({ ...p, lines: p.lines - p.joint, actors: p.actors.filter(a => !p.jointActors.includes(a)) })),
});

export function compareTally(count, tally, timed) {
  const r = soloOnly(count);
  const base = matchTally(r, tally, timed);
  const first = timed && timed[0];
  if (!base || base.same || !first || first.isSign || !first.actor) return base;
  const cut = withoutLine(r, first.actor);
  if (!cut) return base;
  const alt = matchTally(cut.r, tally, timed.slice(1));
  const { ids, group, name } = cut.owner;
  if (!group && alt.extra.some(x => x.p.telegram_id === ids[0])) return base;
  if (group && alt.groupDiffs.some(g => !g.was && sameIds(g.ids, ids))) return base;
  const cost = c => 2 * Math.abs(c.fileSum - c.noteSum)
    + c.diffs.reduce((a, x) => a + Math.abs(x.d), 0)
    + c.groupDiffs.reduce((a, g) => a + Math.abs(g.now - g.was), 0)
    + c.absent.reduce((a, x) => a + x.n, 0)
    + c.extra.reduce((a, x) => a + x.now, 0);
  if (cost(alt) >= cost(base)) return base;
  const each = !group || alt.perMember;
  return {
    ...alt,
    same: false,
    firstOnly: alt.same,
    lost: { line: first, name },
    fileSum: alt.fileSum + (group && alt.perMember ? ids.length : 1),
    diffs: alt.diffs.map(x => (each && ids.includes(x.p.telegram_id) ? { ...x, now: x.now + 1 } : x)),
    groupDiffs: alt.groupDiffs.map(g => (group && sameIds(g.ids, ids) ? { ...g, now: g.now + 1 } : g)),
  };
}

function matchTally(r, tally, timed) {
  if (!tally || !tally.rows || !tally.rows.length) return null;
  const key = s => normName(s).replace(/^@/, "");
  const isSigns = row => /^(надпис|sign)/i.test(String(row.name).trim());
  const rows = tally.rows.filter(row => !isSigns(row));
  const people = r.people.map(p => ({ ...p, noted: null }));
  const byTid = new Map(people.map(p => [p.telegram_id, p]));
  const names = p => new Set([p.name, ...(p.nicks || [])].map(key).filter(Boolean));
  const byName = name => {
    const k = key(name);
    if (!k) return null;
    const exact = people.filter(p => names(p).has(k));
    if (exact.length === 1) return exact[0];
    const near = k.length >= 3 ? people.filter(p => [...names(p)].some(x => x.length >= 3 && (x.startsWith(k) || k.startsWith(x)))) : [];
    return near.length === 1 ? near[0] : null;
  };
  const canon = new Map();
  const groupRows = [], unmatched = [], absent = [];
  for (const row of rows) {
    if (row.group) { groupRows.push({ ...row, ids: row.group.map(String) }); continue; }
    const parts = row.telegram_id ? [] : String(row.name).split(/\s*(?:[;,/&+]|\s(?:и|and)\s)\s*/i).map(x => stripFiller(x).name).filter(Boolean);
    if (parts.length > 1) {
      const members = parts.map(byName);
      if (members.every(Boolean)) groupRows.push({ ...row, ids: members.map(m => m.telegram_id) }); else unmatched.push(row);
      continue;
    }
    const p = (row.telegram_id && byTid.get(String(row.telegram_id))) || byName(row.name);
    if (p) {
      p.noted = (p.noted || 0) + row.n;
      if (row.telegram_id) canon.set(String(row.telegram_id), p.telegram_id);
      continue;
    }
    if (row.telegram_id) absent.push(row);
    else unmatched.push(row);
  }
  const gkey = ids => [...new Set(ids.map(id => canon.get(String(id)) || String(id)))].sort().join(",");
  const matched = people.filter(p => p.noted != null);
  const noteSum = rows.reduce((a, row) => a + row.n, 0);
  const sumOf = each => r.people.reduce((a, p) => a + p.lines, 0) + r.groups.reduce((a, g) => a + g.lines * (each ? g.members.length : 1), 0);
  const fit = each => {
    let over = 0, hits = 0;
    for (const p of matched) {
      const exp = p.lines + (each ? p.joint : 0);
      if (p.noted > exp) over += 1;
      if (p.noted === exp) hits += 1;
    }
    return [-over, hits, -Math.abs(noteSum - sumOf(each))];
  };
  const better = (a, b) => a[0] !== b[0] ? a[0] > b[0] : a[1] !== b[1] ? a[1] > b[1] : a[2] >= b[2];
  const perMember = !groupRows.length && r.groups.length > 0 && better(fit(true), fit(false));
  const expected = p => p.lines + (perMember ? p.joint : 0);
  const diffs = matched.filter(p => p.noted !== expected(p)).map(p => ({ p, was: p.noted, now: expected(p), d: expected(p) - p.noted }));
  const extra = people.filter(p => p.noted == null && expected(p)).map(p => ({ p, now: expected(p) }));
  const fileGroups = new Map(r.groups.map(g => [gkey(g.members.map(m => m.telegram_id)), g]));
  const groupDiffs = [];
  if (!perMember) {
    const noted = new Set();
    for (const row of groupRows) {
      const k = gkey(row.ids);
      noted.add(k);
      const g = fileGroups.get(k);
      if ((g ? g.lines : 0) !== row.n) groupDiffs.push({ name: g ? g.members.map(m => m.name).join(", ") : row.name, ids: g ? g.members.map(m => m.telegram_id) : [], was: row.n, now: g ? g.lines : 0 });
    }
    for (const [k, g] of fileGroups) if (!noted.has(k)) groupDiffs.push({ name: g.members.map(m => m.name).join(", "), ids: g.members.map(m => m.telegram_id), was: 0, now: g.lines });
  }
  const fileSum = sumOf(perMember);
  const jointActors = p => r.groups.filter(g => g.members.some(m => m.telegram_id === p.telegram_id)).flatMap(g => g.actors);
  const ownActors = p => [...(p.actors || []), ...(perMember ? jointActors(p) : [])];
  const shorts = diffs.filter(x => x.d > 0);
  const shared = p => (perMember ? jointActors(p) : []);
  const ok = matched.filter(p => p.noted === expected(p)).map(p => ({ actors: ownActors(p), joint: shared(p) }));
  const ranked = missCandidates(timed, shorts.map(x => ({ actors: ownActors(x.p), joint: shared(x.p), d: x.d })), ok);
  shorts.forEach((x, k) => {
    const best = ranked[k].slice(0, Math.max(3, x.d));
    x.candidates = best;
    x.sure = best.length >= x.d && best[x.d - 1].score >= 4 && (best.length === x.d || best[x.d - 1].score >= 2 * best[x.d].score);
  });
  const uses = new Map();
  for (const l of timed || []) if (!l.isSign) uses.set(l.actor, (uses.get(l.actor) || 0) + 1);
  const wholeRole = (p, n) => {
    const hit = p.actors.filter(a => uses.get(a) === n);
    if (hit.length !== 1) return "";
    const { left, right } = splitActor(hit[0]);
    return right ? ((p.nicks || []).some(k => key(k) === key(right)) ? left : right).trim() : left.trim();
  };
  for (const x of shorts) {
    if (x.d < 3) continue;
    const from = diffs.filter(y => y.d === -x.d), to = shorts.filter(y => y.d === x.d);
    const role = wholeRole(x.p, x.d);
    if (from.length === 1 && to.length === 1) {
      x.hint = `похоже, ${role ? `роль «${role}» (${x.d}) раньше была записана` : `${x.d} реплик раньше были записаны`} на «${from[0].p.name}»`;
      from[0].hint = `похоже, ${role ? `роль «${role}» (${x.d}) теперь записана` : `${x.d} реплик теперь записаны`} на «${x.p.name}»`;
      x.moved = from[0].moved = true;
    } else if (perMember && x.p.joint === x.d) x.hint = `в заметке не засчитаны совместные реплики (${x.d})`;
    else if (role) x.hint = `в заметке нет всей роли «${role}» (${x.d})`;
    if (x.hint) x.candidates = [];
  }
  for (const x of diffs) {
    x.actors = ownActors(x.p);
    if (x.moved) continue;
    if (x.d < 0 && !perMember && x.p.joint >= -x.d) {
      x.hint = `в заметке, похоже, посчитаны и совместные реплики (вместе ${x.p.joint})`;
      x.actors = [...x.actors, ...jointActors(x.p)];
    }
  }
  const explained = new Set(diffs.filter(x => x.hint && x.d < 0).map(x => x.p.telegram_id));
  const groups = groupDiffs.filter(g => !(g.was === 0 && g.ids.some(id => explained.has(id))));
  const same = !diffs.length && !groups.length && !absent.length && !extra.length;
  return { same, perMember, apart: groupRows.length > 0, noteSum, fileSum, diffs, groupDiffs: groups, absent, extra, unmatched };
}
