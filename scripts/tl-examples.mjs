// Образцы для редактора: похожие принятые правки из всех игр и удачные реплики героев куска.
import fs from "node:fs";
import path from "node:path";

const SIMILAR_MAX = 10;
const HERO_MAX = 5;
const PER_HERO_MAX = 4;
const STYLE_WHYS = new Set(["смысл", "калька", "голос"]);
// Слова, которые есть почти везде и похожесть не показывают.
const STOP = new Set(
  "a an the and or but so to of in on at for with from is are was were be been am it it's its i i'm i'll i'd i've you you're your me my we our he she they them his her this that that's there do does did don't didn't have has had not no yes oh um uh ah hey ok okay well just".split(" "),
);

const plain = (s) => String(s || "").replace(/\{[^{}]*\}/g, "").replace(/\[[^[\]]*\]/g, "");
const words = (s) => plain(s).toLowerCase().replace(/’/g, "'").match(/[a-z]+(?:'[a-z]+)*/g) || [];
const normEn = (s) => words(s).join(" ");

/** Слова и пары слов: пары лучше отдельных слов показывают тот же оборот. */
function features(s) {
  const w = words(s);
  const out = new Set(w.filter((x) => !STOP.has(x)));
  for (let i = 0; i + 1 < w.length; i++) {
    if (!(STOP.has(w[i]) && STOP.has(w[i + 1]))) out.add(`${w[i]} ${w[i + 1]}`);
  }
  for (let i = 0; i + 2 < w.length; i++) out.add(`${w[i]} ${w[i + 1]} ${w[i + 2]}`);
  return out;
}

/** Доля русских слов черновика, доживших до правки. Мелкая правка образцом не служит. */
function keptShare(before, after) {
  const ru = (s) => plain(s).toLowerCase().match(/[а-яё]+/g) || [];
  const a = ru(before);
  const b = new Set(ru(after));
  return a.length ? a.filter((x) => b.has(x)).length / a.length : 1;
}

/** Слова с заглавной не в начале фразы: имена и названия чужой игры в образцы не берём. */
function hasProperName(s) {
  return /[^\s.!?…*"'“(~-][^\S\n]+["'“(]?(?!I\b)[A-Z][a-z]/.test(plain(s)) || /\[/.test(s) || /^\W*[A-Z][a-z]+,\s/.test(plain(s));
}

const chapterOf = (scene) => Number.parseInt((String(scene || "").match(/ch(?:apter)?_?0*(\d+)/i) || [])[1] || "0", 10);

function readJson(p) {
  try {
    return JSON.parse(fs.readFileSync(p, "utf8"));
  } catch {
    return null;
  }
}

/** Все принятые правки всех игр в tl-work. */
export function loadEditPool(workRoot) {
  const pool = [];
  if (!fs.existsSync(workRoot)) return pool;
  for (const g of fs.readdirSync(workRoot, { withFileTypes: true }).filter((d) => d.isDirectory())) {
    const dir = path.join(workRoot, g.name, "chunks");
    if (!fs.existsSync(dir)) continue;
    const names = new Set();
    const first = pool.length;
    for (const af of fs.readdirSync(dir).filter((f) => f.endsWith(".accepted.json")).sort()) {
      const id = af.replace(/\.accepted\.json$/, "");
      const meta = readJson(path.join(dir, `${id}.meta.json`));
      const outPath = path.join(dir, `${id}.out.jsonl`);
      if (!meta || !fs.existsSync(outPath)) continue;
      for (const r of meta.rows) for (const x of String(r.w || "").match(/[A-Z][a-z]{2,}/g) || []) names.add(x);
      const rows = new Map(meta.rows.map((r) => [r.n, r]));
      for (const line of fs.readFileSync(outPath, "utf8").split(/\r?\n/)) {
        if (!line.trim()) continue;
        let o;
        try {
          o = JSON.parse(line);
        } catch {
          continue;
        }
        const r = rows.get(o.n);
        if (!r || typeof o.ru !== "string" || !o.ru.trim() || !STYLE_WHYS.has(o.why)) continue;
        const len = words(r.t).length;
        const kept = keptShare(r.ru_now, o.ru);
        if (len < 4 || len > 18 || kept > 0.6 || r.t.includes("¦")) continue;
        pool.push({ game: g.name, chunk: id, s: r.s, w: r.k === "menu" ? "" : r.w, k: r.k, t: r.t, before: r.ru_now, ru: o.ru, why: o.why, kept, norm: normEn(r.t) });
      }
    }
    for (const p of pool.slice(first)) {
      p.named = hasProperName(p.t) || (plain(p.t).match(/[A-Z][a-z]{2,}/g) || []).some((x) => names.has(x));
    }
  }
  return pool;
}

/**
 * rows — реплики куска ({ t, w, k }), opts — { game, chunk, scene }.
 * similar: правки похожих оборотов, heroes: [{ name, lines }].
 */
export function pickExamples(pool, rows, opts) {
  const own = new Set(rows.map((r) => normEn(r.t)));
  const usable = pool.filter((p) => !(p.game === opts.game && p.chunk === opts.chunk) && !own.has(p.norm));
  if (usable.length === 0) return { similar: [], heroes: [] };

  const df = new Map();
  const feats = usable.map((p) => features(p.t));
  for (const f of feats) for (const x of f) df.set(x, (df.get(x) || 0) + 1);
  const idf = (x) => Math.log(1 + usable.length / (df.get(x) || 1));
  const norms = feats.map((f) => Math.sqrt([...f].reduce((a, x) => a + idf(x) ** 2, 0)) || 1);
  const index = new Map();
  feats.forEach((f, i) => f.forEach((x) => (index.get(x) || index.set(x, []).get(x)).push(i)));

  // Похожесть: косинус по редким словам и оборотам. Нужен общий оборот хотя бы из двух слов.
  const hits = [];
  const best = new Float64Array(usable.length);
  rows.forEach((r, ri) => {
    const f = features(r.t);
    const known = [...f].filter((x) => index.has(x));
    if (known.length === 0) return;
    const norm = Math.sqrt([...f].reduce((a, x) => a + idf(x) ** 2, 0)) || 1;
    const score = new Map();
    const phrase = new Set();
    for (const x of known) {
      const v = idf(x) ** 2;
      for (const i of index.get(x)) {
        score.set(i, (score.get(i) || 0) + v);
        if (x.includes(" ")) phrase.add(i);
      }
    }
    for (const [i, v] of score) {
      const c = v / (norm * norms[i]);
      if (c > best[i]) best[i] = c;
      if (phrase.has(i) && !(usable[i].game !== opts.game && usable[i].named)) hits.push({ ri, i, c });
    }
  });
  hits.sort((a, b) => b.c - a.c || a.i - b.i);

  const similar = [];
  const usedRow = new Set();
  const usedEn = new Set();
  for (const h of hits) {
    if (similar.length >= SIMILAR_MAX || h.c < 0.18) break;
    const p = usable[h.i];
    if (usedRow.has(h.ri) || usedEn.has(p.norm)) continue;
    usedRow.add(h.ri);
    usedEn.add(p.norm);
    similar.push({ ...p, n: h.ri + 1 });
  }

  // Герой: голос виден там, где от черновика мало что осталось. Свежие по сюжету сцены, из каждой
  // не больше одной реплики, ближе к теме куска — выше.
  const count = new Map();
  for (const r of rows) if (r.k !== "menu" && r.w) count.set(r.w, (count.get(r.w) || 0) + 1);
  const chapter = chapterOf(opts.scene);
  const heroes = [];
  for (const [name] of [...count].sort((a, b) => b[1] - a[1]).slice(0, HERO_MAX)) {
    const cand = usable
      .map((p, i) => ({ p, i }))
      .filter(({ p }) => p.game === opts.game && p.w === name && p.why === "голос" && !usedEn.has(p.norm) && words(p.t).length >= 7)
      .filter(({ p }) => !chapter || chapterOf(p.s) <= chapter)
      .map(({ p, i }) => {
        const gap = chapter && chapterOf(p.s) ? chapter - chapterOf(p.s) : 2;
        return { p, score: 0.6 * best[i] + 0.5 * (1 - p.kept) + 0.015 * Math.min(words(p.t).length, 14) - 0.04 * Math.min(gap, 4) };
      })
      .sort((a, b) => b.score - a.score || a.p.chunk.localeCompare(b.p.chunk));
    const lines = [];
    const scenes = new Set();
    for (const { p } of cand) {
      if (lines.length >= PER_HERO_MAX) break;
      if (scenes.has(p.s)) continue;
      scenes.add(p.s);
      usedEn.add(p.norm);
      lines.push(p);
    }
    if (lines.length > 0) heroes.push({ name, lines });
  }
  return { similar, heroes };
}
