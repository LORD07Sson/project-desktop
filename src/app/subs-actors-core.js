
// Actor field of .ass subtitles ↔ title characters and their dubbers. Pure functions, no DOM.

export const normName = s => String(s || "").normalize("NFKC").toLowerCase().replace(/ё/g, "е").replace(/[«»"'`]/g, "").replace(/\s+/g, " ").trim();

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

/** Unique Actor values with how many dialogue lines use each. */
export function assActors(text) {
  const lines = String(text || "").replace(/^﻿/, "").split(/\r?\n/);
  const layout = dialogueLayout(lines);
  const counts = new Map();
  let total = 0, empty = 0;
  lines.forEach((line, i) => {
    const l = layout[i];
    if (!l) return;
    const d = splitDialogue(line, l.fields.length);
    if (!d) return;
    total++;
    const actor = d.parts[l.actor].trim();
    if (!actor) { empty++; return; }
    counts.set(actor, (counts.get(actor) || 0) + 1);
  });
  return { total, empty, actors: [...counts].map(([actor, lines]) => ({ actor, lines })).sort((a, b) => b.lines - a.lines) };
}

/** "Персонаж (Даббер)", "Персонаж - Даббер", "Персонаж | Даббер", "Персонаж / Даббер" or just one name. */
const ACTOR_FORMS = [
  ["dash", /^(.+?)(?:\s+[-–—]\s*|\s*[-–—]\s+)(.+)$/],
  ["bar", /^(.+?)\s*[|/]\s*(.+)$/],
  ["paren", /^(.+?)\s*[([]\s*([^)\]]+?)\s*[)\]]\s*$/],
];
const balanced = s => (s.match(/[([]/g) || []).length === (s.match(/[)\]]/g) || []).length;
export function splitActor(actor) {
  const s = String(actor || "").trim();
  for (const [form, re] of ACTOR_FORMS) {
    const m = re.exec(s);
    if (m && balanced(m[1])) return { left: m[1].trim(), right: m[2].trim(), form };
  }
  return { left: s, right: "", form: "" };
}

function characterIndex(characters) {
  const idx = new Map();
  for (const c of characters || []) {
    const n = normName(c.name);
    if (!n) continue;
    if (!idx.has(n)) idx.set(n, c);
    const first = n.split(" ")[0];
    if (first && first !== n && !idx.has(`~${first}`)) idx.set(`~${first}`, c);
  }
  return idx;
}
function editDistance(a, b) {
  if (Math.abs(a.length - b.length) > 2) return 9;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[b.length];
}
// Subbers spell names their own way: "Ниа" for "Ния Листон", "Линокис" for "Ринокис Фанк".
// Allow 1 typo (2 for long names) against a full name or its first word, only when exactly one character fits.
function fuzzyCharacter(idx, n) {
  const word = n.split(" ")[0];
  if (word.length < 3) return null;
  const limit = word.length >= 8 ? 2 : 1;
  let best = limit + 1, hits = new Set();
  for (const [key, c] of idx) {
    const k = key.startsWith("~") ? key.slice(1) : key;
    const d = editDistance(key.startsWith("~") ? word : n, k);
    if (d < best) { best = d; hits = new Set([c]); } else if (d === best) hits.add(c);
  }
  if (hits.size === 1) return [...hits][0];
  if (!hits.size) {
    // A whole word of the name ("Клоун" for "Жестокий клоун") or its ending ("Хиро" for "Такахиро Сато"); not a
    // beginning: "Люди" (a crowd) must not become "Людивина".
    // 4+ letters, only one character.
    if (word.length < 4) return null;
    const inside = new Set([...idx.values()].filter(c => normName(c.name).split(" ").some(w => w === word || (w.length > word.length && w.endsWith(word)))));
    return inside.size === 1 ? [...inside][0] : null;
  }
  // A tie ("Ниа": Ния or Нил?) goes to the only main character among them, if there is one.
  const main = [...hits].filter(c => c.role === "main");
  return main.length === 1 ? main[0] : null;
}
const findCharacter = (idx, name) => {
  const n = normName(name);
  if (!n) return null;
  const bare = n.replace(/\s*[([][^)\]]*[)\]]\s*$/, "") || n;
  const direct = k => idx.get(k) || idx.get(`~${k}`) || idx.get(`~${k.split(" ")[0]}`);
  return direct(n) || direct(bare) || fuzzyCharacter(idx, bare);
};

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
    const actor = d.parts[l.actor].trim();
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
 * Returns { total, empty, signs, joint, people: [{telegram_id, name, lines, joint, nicks, actors, characters: [{id, name, image_url, lines}]}],
 * groups: [{members, lines, actors}], unknown: [{actor, lines, reason: "unknown" | "unvoiced"}], partial: [{actor, of, lines}] },
 * people and their characters sorted by lines, most first.
 */
// Actor values that mark on-screen text, not a voiced line.
const SIGN_ACTOR_RE = /^(надпис[ьи]|надпись \d+|sign|signs|text|title|caption|титр|титры|примечание|note|comment)$/;

// Separators between several speakers of one line, and "together" fillers.
const JOIN_ACTOR_RE = /\s*(?:[,;&+]|\s(?:и|and|with|с)\s)\s*/i;
const EVERYONE_WORDS = new Set(["все", "всё", "вместе", "хором", "толпа", "all", "everyone", "together", "crowd"]);
const isEveryone = n => { const w = n.replace(/[^a-zа-я0-9 ]+/gi, " ").split(" ").filter(Boolean); return w.length > 0 && w.every(x => EVERYONE_WORDS.has(x)); };
const FILLERS = ["вместе", "хором", "together", "толпа", "массовка", "все", "всё"];
const REMARKS = new Set(["голос", "за кадром", "закадр", "мысли", "мысль", "шепот", "шепотом", "крик", "эхо", "флешбек", "флэшбек", "в прошлом", "в детстве", "по телефону", "по рации", "off", "voice", "vo", "thoughts", "flashback"]);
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
 * → [{ start: "0:03:12", reason: "empty" | "sign" | "unknown" | "unvoiced", actor, text }]
 */
export function assSkippedLines(text, unknown = []) {
  const lines = String(text || "").replace(/^\uFEFF/, "").split(/\r?\n/);
  const layout = dialogueLayout(lines);
  const bad = new Map(unknown.map(u => [u.actor.trim(), u.reason === "unvoiced" ? "unvoiced" : "unknown"]));
  const out = [];
  lines.forEach((line, i) => {
    const l = layout[i];
    if (!l) return;
    const d = splitDialogue(line, l.fields.length);
    if (!d) return;
    const actor = d.parts[l.actor].trim();
    const reason = !actor ? "empty" : SIGN_ACTOR_RE.test(normName(actor)) ? "sign" : bad.get(actor) || "";
    if (!reason) return;
    const si = l.fields.indexOf("start");
    const start = si >= 0 ? d.parts[si].trim().replace(/\.\d+$/, "") : "";
    const body = d.parts[l.fields.length - 1].replace(/\{[^}]*\}/g, "").replace(/\\[Nnh]/g, " ").replace(/\s+/g, " ").trim();
    out.push({ start, reason, actor, text: body });
  });
  return out;
}

/** Dialogue lines in file order: [{ start: "0:03:12", actor, text }]. */
export function assTimedLines(text) {
  const lines = String(text || "").replace(/^\uFEFF/, "").split(/\r?\n/);
  const layout = dialogueLayout(lines);
  const out = [];
  lines.forEach((line, i) => {
    const l = layout[i];
    if (!l) return;
    const d = splitDialogue(line, l.fields.length);
    if (!d) return;
    const si = l.fields.indexOf("start"), ei = l.fields.indexOf("end"), yi = l.fields.indexOf("style");
    const secs = v => { const m = /^(\d+):(\d+):(\d+(?:\.\d+)?)$/.exec(String(v || "").trim()); return m ? +m[1] * 3600 + +m[2] * 60 + +m[3] : null; };
    out.push({
      start: si >= 0 ? d.parts[si].trim().replace(/\.\d+$/, "") : "",
      t0: si >= 0 ? secs(d.parts[si]) : null,
      t1: ei >= 0 ? secs(d.parts[ei]) : null,
      style: yi >= 0 ? d.parts[yi].trim() : "",
      actor: d.parts[l.actor].trim(),
      text: d.parts[l.fields.length - 1].replace(/\{[^}]*\}/g, "").replace(/\\[Nnh]/g, " ").replace(/\s+/g, " ").trim(),
    });
  });
  return out;
}

export function countDubberLines(text, characters, users, aliases = {}) {
  const { total, empty, actors } = assActors(text);
  const idx = characterIndex(characters);
  const voices = new Map((users || []).map(u => [String(u.telegram_id), u]));
  for (const c of characters || []) {
    const tid = c.voiced_by && String(c.voiced_by.telegram_id || "");
    if (tid && !voices.has(tid)) voices.set(tid, { telegram_id: tid, name: String(c.voiced_by.name || c.voiced_by.username || "").replace(/^@/, ""), username: c.voiced_by.username || "" });
  }
  const labels = new Map([...voices.values()].map(u => [u, userLabels(u).map(l => l.replace(/^@/, ""))]));
  const alias = new Map(Object.entries(aliases || {}).map(([k, v]) => [normName(k), String(v)]));
  const key = s => normName(s).replace(/^@/, "");
  const person = name => {
    const n = key(name);
    if (!n) return null;
    const tid = alias.get(n);
    if (tid) return voices.get(tid) || { telegram_id: tid, name: String(name).trim() };
    const one = test => { const hit = [...labels].filter(([, ls]) => ls.some(test)); return hit.length === 1 ? hit[0][0] : null; };
    const loose = n.length >= 5 && !idx.has(n) && !idx.has(`~${n}`);
    return one(l => l === n)
      || one(l => l.split(/[_\s.-]+/)[0] === n)
      || (n.length >= 3 ? one(l => l.startsWith(n)) : null)
      || (loose ? one(l => editDistance(l, n) <= (n.length >= 9 ? 2 : 1)) : null);
  };
  const guests = new Map();
  const knownGuest = name => {
    const k = key(name);
    if (guests.has(k)) return guests.get(k);
    if (k.length < 5) return null;
    const near = [...guests].filter(([g]) => g.length >= 5 && editDistance(g, k) <= 1);
    return near.length === 1 ? near[0][1] : null;
  };
  const guestable = name => {
    const k = key(name);
    return k.length >= 2 && /[a-zа-я]/i.test(k) && !REMARKS.has(k) && !isEveryone(k) && !SIGN_ACTOR_RE.test(k) && !findCharacter(idx, name);
  };
  const who = name => person(name) || knownGuest(name);
  const expand = name => {
    const u = who(name);
    if (u) return [{ user: u, nick: name }];
    const words = name.split(/\s+/).filter(Boolean);
    if (words.length < 2) return null;
    const hit = words.map(who);
    if (hit.every(Boolean)) return hit.map((user, i) => ({ user, nick: words[i] }));
    if (hit[0] && !hit.slice(1).some(Boolean) && !findCharacter(idx, name)) return [{ user: hit[0], nick: words[0] }];
    return null;
  };
  const crew = (side, open = false) => {
    let together = false;
    const names = side.split(JOIN_ACTOR_RE).map(x => { const f = stripFiller(x); together = together || f.together; return f.name; }).filter(Boolean);
    if (!names.length) return null;
    const got = names.map(expand);
    const loose = open || together || got.some(Boolean);
    const out = [], fresh = [];
    for (let i = 0; i < names.length; i++) {
      if (got[i]) { out.push(...got[i]); continue; }
      if (!loose || !guestable(names[i]) || (!open && /\s/.test(names[i]))) return null;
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
    const exact = idx.get(n) || idx.get(`~${n}`);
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
  const resolve = actor => {
    const { left, right, form } = splitActor(actor);
    if (!right) return single(actor);
    const order = dubRight > dubLeft ? [[right, left], [left, right]] : [[left, right], [right, left]];
    if (form === "bar") {
      const a = crew(left), b = a && crew(right);
      if (a && b && !findCharacter(idx, left) && !findCharacter(idx, right)) return { crew: [...a, ...b], character: null };
    }
    for (const [dub, role] of order) {
      const team = crew(dub);
      if (team) return { crew: team, character: findCharacter(idx, role) };
    }
    const lc = findCharacter(idx, left), rc = findCharacter(idx, right);
    let dub = null, role = null;
    if (rc && !lc) [dub, role] = [left, right];
    else if (lc && !rc) [dub, role] = [right, left];
    else if (!lc && !rc && (dubLeft || dubRight)) [dub, role] = order[0];
    const nick = dub && !REMARKS.has(key(dub)) && (form !== "paren" || /^[A-ZА-ЯЁ@]/.test(dub.trim()));
    if (nick) {
      const team = crew(dub, true);
      if (team) return { crew: team, character: findCharacter(idx, role) };
    }
    const ch = lc || rc;
    return ch ? cast(ch) : single(actor);
  };
  const people = new Map(), groups = new Map(), unknown = [], partial = [], everyone = [];
  let signs = 0, joint = 0;
  const credit = ({ user, nick }, character, lines, actor) => {
    const id = String(user.telegram_id);
    const p = people.get(id) || { telegram_id: id, name: user.name || user.username || "", lines: 0, joint: 0, chars: new Map(), actors: new Set(), nicks: new Set() };
    p.lines += lines;
    if (actor) p.actors.add(actor);
    if (nick) p.nicks.add(nick.trim());
    if (character) {
      const c = p.chars.get(character.id) || { id: character.id, name: character.name, image_url: character.image_url || "", lines: 0 };
      c.lines += lines;
      p.chars.set(character.id, c);
    }
    people.set(id, p);
  };
  const together = (members, lines, actor) => {
    const list = [...new Map(members.map(m => [String(m.user.telegram_id), m])).values()];
    if (list.length < 2) { credit(list[0], null, lines, actor); return; }
    joint += lines;
    const id = list.map(m => String(m.user.telegram_id)).sort().join(",");
    const g = groups.get(id) || { members: list.map(m => ({ telegram_id: String(m.user.telegram_id), name: m.user.name || m.user.username || "", nick: m.nick || "" })), lines: 0, actors: new Set() };
    g.lines += lines;
    g.actors.add(actor);
    groups.set(id, g);
  };
  for (const { actor } of actors) if (!SIGN_ACTOR_RE.test(normName(actor)) && !isEveryone(normName(actor))) resolve(actor);
  for (const { actor, lines } of actors) {
    const n = normName(actor);
    if (SIGN_ACTOR_RE.test(n)) { signs += lines; continue; }
    if (isEveryone(n)) { everyone.push({ actor, lines }); continue; }
    const r = resolve(actor);
    if (!r || r.unvoiced) { unknown.push({ actor, lines, reason: r ? "unvoiced" : "unknown", character: r ? r.unvoiced.name : "" }); continue; }
    const ids = new Set(r.crew.map(m => String(m.user.telegram_id)));
    if (ids.size === 1) credit(r.crew[0], r.character, lines, actor);
    else together(r.crew, lines, actor);
    for (const part of r.partial || []) partial.push({ actor: part, of: actor, lines });
  }
  for (const { actor, lines } of everyone) {
    if (people.size < 2) { unknown.push({ actor, lines, reason: "unknown", character: "" }); continue; }
    together([...people.values()].map(p => ({ user: p, nick: "" })), lines, actor);
  }
  const groupList = [...groups.values()].map(g => ({ ...g, actors: [...g.actors] })).sort((a, b) => b.lines - a.lines);
  for (const g of groupList) for (const m of g.members) { const p = people.get(m.telegram_id); if (p) p.joint += g.lines; }
  const list = [...people.values()].map(({ chars, actors, nicks, ...p }) => ({ ...p, actors: [...actors], nicks: [...nicks], characters: [...chars.values()].sort((a, b) => b.lines - a.lines) }));
  return { total, empty, signs, joint, people: list.sort((a, b) => b.lines - a.lines), groups: groupList, unknown, partial };
}

// Why a hand count tends to lose a line, with a base weight. A sign the counter evidently handles (lines with it
// in the counts that matched the file) weighs less, the more such lines there are.
const MISS_SIGNS = [
  { key: "repeat", label: () => "повтор предыдущей строки", w: 5 },
  { key: "rolegap", label: l => `вся роль «${l.role}» — ровно разница`, w: 3 },
  { key: "joint", label: l => `совместная «${l.role}» — могли не засчитать каждому`, w: 3 },
  { key: "sametime", label: () => "тот же тайминг, что у предыдущей своей строки", w: 4 },
  { key: "overlap", label: () => "звучит одновременно с другой репликой", w: 3 },
  { key: "rare", label: l => `редкая роль «${l.role}»`, w: 1.5 },
  { key: "cont", label: () => "продолжение фразы без паузы", w: 2 },
  { key: "style", label: () => "редкий стиль", w: 2 },
  { key: "short", label: () => "очень короткая", w: 1 },
];
const EVIDENCE = 20;

/**
 * Lines a hand count most likely missed.
 * timed: assTimedLines(text); missing: [{ actors: [...], joint: [...], d }] people whose note is short by d lines
 * (joint: Actor values of lines said together, part of actors); matched: [{ actors, joint }] people whose note matched. → per person [{ line, score, why: [labels] }], best first.
 */
export function missCandidates(timed, missing, matched = []) {
  const flat = s => String(s || "").toLowerCase().replace(/[^a-zа-яё0-9]+/gi, "");
  const styleUse = new Map(), actorUse = new Map();
  for (const l of timed) {
    styleUse.set(l.style, (styleUse.get(l.style) || 0) + 1);
    actorUse.set(l.actor, (actorUse.get(l.actor) || 0) + 1);
  }
  const signs = (l, i) => {
    const prev = timed[i - 1];
    const out = new Set();
    if (prev && prev.actor === l.actor && flat(l.text) && flat(prev.text) === flat(l.text)) out.add("repeat");
    if (prev && prev.actor === l.actor && l.t0 != null && prev.t0 != null && Math.abs(l.t0 - prev.t0) < 0.05 && !out.has("repeat")) out.add("sametime");
    if (prev && prev.actor !== l.actor && l.t0 != null && prev.t1 != null && l.t0 < prev.t1 - 0.05) out.add("overlap");
    if (prev && prev.actor === l.actor && l.t0 != null && prev.t1 != null && l.t0 - prev.t1 <= 0.1 && !/[.!?…»"]$/.test(prev.text)) out.add("cont");
    if (l.style && (styleUse.get(l.style) || 0) <= Math.max(2, timed.length * 0.05)) out.add("style");
    if (flat(l.text).length <= 3) out.add("short");
    return out;
  };
  const all = timed.map(signs);
  const seen = new Map();
  const add = k => seen.set(k, (seen.get(k) || 0) + 1);
  const roleCount = p => new Set(p.actors.filter(a => actorUse.has(a) && !(p.joint || []).includes(a))).size;
  for (const p of matched) {
    const own = new Set(p.actors), shared = new Set(p.joint || []), many = roleCount(p) > 1;
    timed.forEach((l, i) => {
      if (!own.has(l.actor)) return;
      all[i].forEach(add);
      if (shared.has(l.actor)) add("joint");
      else if (many && actorUse.get(l.actor) <= 3) { add("rare"); add("rolegap"); }
    });
  }
  const factor = k => EVIDENCE / (EVIDENCE + (seen.get(k) || 0));
  const roleOf = actor => { const { right, left } = splitActor(actor); return right || left; };
  return missing.map(p => {
    const own = new Set(p.actors), shared = new Set(p.joint || []), many = roleCount(p) > 1;
    const list = [];
    timed.forEach((l, i) => {
      if (!own.has(l.actor)) return;
      const keys = new Set(all[i]);
      const uses = actorUse.get(l.actor) || 0;
      if (shared.has(l.actor)) keys.add("joint");
      else if (many && uses <= 3 && uses === p.d) keys.add("rolegap");
      else if (many && uses <= 2) keys.add("rare");
      if (!keys.size) return;
      const info = { role: shared.has(l.actor) ? l.actor : roleOf(l.actor) };
      const weight = k => MISS_SIGNS.find(x => x.key === k).w * factor(k);
      const sorted = [...keys].sort((a, b) => weight(b) - weight(a));
      list.push({ line: l, score: sorted.reduce((a, k) => a + weight(k), 0), why: sorted.map(k => MISS_SIGNS.find(x => x.key === k).label(info)) });
    });
    return list.sort((a, b) => b.score - a.score);
  });
}

export function compareTally(r, tally, timed) {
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
  const fit = each => [matched.filter(p => p.noted === p.lines + (each ? p.joint : 0)).length, -Math.abs(noteSum - sumOf(each))];
  const [mFit, mSum] = fit(true), [sFit, sSum] = fit(false);
  const perMember = !groupRows.length && r.groups.length > 0 && (mFit > sFit || (mFit === sFit && mSum >= sSum));
  const expected = p => p.lines + (perMember ? p.joint : 0);
  const diffs = matched.filter(p => p.noted !== expected(p)).map(p => ({ p, was: p.noted, now: expected(p), d: expected(p) - p.noted }));
  const extra = people.filter(p => p.noted == null).map(p => ({ p, now: expected(p) }));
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
  for (const x of diffs) {
    x.actors = ownActors(x.p);
    if (x.d < 0 && !perMember && x.p.joint >= -x.d) {
      x.hint = `в заметке, похоже, посчитаны и совместные реплики (вместе ${x.p.joint})`;
      x.actors = [...x.actors, ...jointActors(x.p)];
    }
  }
  const explained = new Set(diffs.filter(x => x.hint).map(x => x.p.telegram_id));
  const groups = groupDiffs.filter(g => !(g.was === 0 && g.ids.some(id => explained.has(id))));
  const same = !diffs.length && !groups.length && !absent.length && !extra.length;
  return { same, perMember, noteSum, fileSum, diffs, groupDiffs: groups, absent, extra, unmatched };
}
