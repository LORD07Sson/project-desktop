
export function kindOf(it) {
  if (it.stage === "done") return it.newer ? "newer" : "done";
  if (it.stage === "queued" || it.stage === "uploading") return "queue";
  if (it.twin) return "elsewhere";
  if (it.stage === "failed" && !(it.check && it.check.dup)) return "bad";
  if (!it.check) return it.unbound ? "unbound" : "unchecked";
  if (!it.check.ok && it.check.dup) return "elsewhere";
  if (it.unbound) return "unbound";
  return it.check.ok ? "ready" : "bad";
}

export const isOn365 = it => ["done", "newer", "elsewhere"].includes(kindOf(it));

export function summarize(items) {
  const n = { on: 0, newer: 0, ready: 0, queue: 0, bad: 0, unbound: 0, unchecked: 0 };
  for (const it of items) {
    const k = kindOf(it);
    if (k === "done" || k === "elsewhere") n.on++;
    else n[k]++;
  }
  const segments = [["on", "На 365"], ["newer", "Новая версия"], ["ready", "Можно залить"], ["queue", "В очереди"],
    ["bad", "Проблемы"], ["unbound", "Не привязано"], ["unchecked", "Не проверено"]]
    .map(([key, label]) => ({ key, label, count: n[key] }))
    .filter(s => s.count > 0);
  return { total: items.length, onSite: n.on + n.newer, segments, ...n };
}

export function checkFacts(lines) {
  return (lines || []).map(line => {
    const raw = String(line);
    const warn = raw.includes("⚠");
    const text = raw.replace(/[✅⚠️]/gu, "").trim();
    if (/^Нашей озвучки .* нет$/.test(text)) return { text: "Дубля нет", tone: "ok" };
    const season = text.match(/^Сезон: (.+?)(?: — совпадает)?$/);
    if (season) return { text: `Сезон ${season[1]}`, tone: "ok" };
    const episode = text.match(/^Серия: (.+)$/);
    if (episode) return { text: `Серия ${episode[1]}`, tone: "ok" };
    return { text, tone: warn ? "warn" : "ok" };
  }).filter(f => f.text);
}

export const sameTitle = (a, b) =>
  String(a || "").trim().toLowerCase().replace(/\s+/g, " ") === String(b || "").trim().toLowerCase().replace(/\s+/g, " ");

const GROUPS = [["ready", "Можно заливать"], ["newer", "Есть новая версия"], ["queue", "В очереди"], ["bad", "Нужно разобраться"],
  ["unchecked", "Ещё не проверено"], ["unbound", "Не привязано"], ["on", "На 365"]];

export function groupItems(items) {
  const groupOf = it => { const k = kindOf(it); return k === "done" || k === "elsewhere" ? "on" : k; };
  return GROUPS.map(([key, title]) => ({ key, title, items: items.filter(it => groupOf(it) === key) }))
    .filter(g => g.items.length);
}

const NOISE = /(?<![\p{L}\p{N}])(?:1080p?|720p?|480p?|2160p?|4k|x26[45]|h\.?26[45]|hevc|avc|aac|web-?rip|web-?dl|bd-?rip|raw|final|финал|dreamyvoice|рус(?:ская)?|озвучка)(?![\p{L}\p{N}])/giu;
const plain = t => String(t || "").toLowerCase().replace(/ё/g, "е").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const stem = file => String(file || "").replace(/\.[a-z0-9]{2,4}$/i, "").replace(/(\sTV\s*)\((\d{1,3})\)/, "$1$2 ").replace(/\d{4}-\d\d-\d\d.*$/, " ").replace(/\[[^\]]*\]|\([^)]*\)/g, " ")
  .replace(/[_.]+/g, " ").replace(/^\s*(?:erai raws|subsplease|judas|horriblesubs)\s+/i, "").replace(/(\D)\s(?:2160|1080|720|480)p?(?=\s|$).*$/i, "$1").replace(/(\d)\s(?:2160|1080|720|480)p(?=\s|$).*$/i, "$1")
  .replace(NOISE, " ").replace(/[\s!?~,;-]+$/, "").trim();

export function parseVideoName(file) {
  let rest = stem(file);
  if (/(?<![\p{L}\p{N}])(?:intro|интро|trailer|трейлер|тизер|teaser|opening|опенинг|ending|эндинг)(?![\p{L}\p{N}])/iu.test(rest)) return { title: rest, number: null, season: null };
  let number = null;
  let season = null;
  const take = (re, use) => { const m = rest.match(re); if (m) { use(m); rest = rest.replace(m[0], " "); } return !!m; };
  take(/\bs(\d{1,2})\s*e(\d{1,3})\b/i, m => { season = Number(m[1]); number = Number(m[2]); });
  if (season == null) take(/(\d{1,2})\s*(?:-?й)?\s*(?:сезон|season)|(?:сезон|season)\s*(\d{1,2})/iu, m => { season = Number(m[1] || m[2]); });
  if (number == null) take(/(\d{1,3})\s*(?:-?я)?\s*(?:серия|эпизод)|(?:серия|эпизод|episode|ep)\s*(\d{1,3})/iu, m => { number = Number(m[1] || m[2]); });
  if (number == null) take(/\s-\s*(\d{1,3})(?=\s|$)/, m => { number = Number(m[1]); });
  if (number == null) take(/(\d{1,3})(?:\s*v\d)?\s*$/i, m => { number = Number(m[1]); });
  if (number == null) take(/^\s*(\d{1,3})(?=\D)/, m => { number = Number(m[1]); });
  if (number == null && (rest.match(/\d+/g) || []).length === 1) take(/(?<!\d)(\d{1,2})(?!\d)/, m => { number = Number(m[1]); });
  return { title: rest.replace(/[\s-]+$/, "").replace(/\s(?:TV|ТВ)$/, "").replace(/\s+/g, " ").trim(), number, season };
}

export function guessByFile(file, items) {
  const parsed = parseVideoName(file);
  const same = items.find(it => it.file && String(it.file).toLowerCase() === String(file).toLowerCase());
  if (same) return { ...parsed, number: Number(same.episode) || parsed.number, item: same };
  const name = plain(parsed.title);
  if (!name) return { ...parsed, item: null };
  const item = items.find(it => it.file && plain(parseVideoName(it.file).title) === name)
    || items.find(it => [it.title, it.series_title].some(t => plain(t) === name))
    || (name.length >= 5 ? items.find(it => [it.title, it.series_title].some(t => plain(t).startsWith(name))) : null);
  return { ...parsed, item: item || null };
}

export function rankSeries(list, wanted, season) {
  const want = new Set(plain(wanted).split(" ").filter(w => w.length > 1));
  const score = s => {
    const best = Math.max(...[s.title, s.romaji].map(t => {
      const words = plain(t).split(" ").filter(w => w.length > 1);
      if (!words.length || !want.size) return 0;
      const hit = words.filter(w => want.has(w)).length;
      return hit / Math.max(words.length, want.size);
    }));
    return best + (season && s.season_number === Number(season) ? 0.5 : 0);
  };
  return list.map((s, i) => ({ s, i, n: score(s) })).sort((a, b) => b.n - a.n || a.i - b.i).map(x => x.s);
}
