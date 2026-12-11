import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { loadEditPool, pickExamples } from "./tl-examples.mjs";
import { CODES, checkRows, loadOtherGames, loadRows, passportGenders, loadTerms } from "./tl-check.mjs";

const REPO_ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "..");
const TL_WORK_ROOT = path.join(REPO_ROOT, "tl-work");
const GAMES_ROOT = "E:\\GamesS";

const VALID_WHYS = new Set(["смысл", "калька", "голос", "род", "обращение", "термин"]);
const RE_ALIEN = /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af\u0600-\u06ff\u0590-\u05ff]/;
const RE_TAG = /\{[^{}]*\}/g;
const RE_VAR = /\[[^[\]]*\]/g;
const RE_TY = /(?<![а-яё])(ты|тебя|тебе|тобой|тобою|твой|твоя|твоё|твое|твои|твоего|твоему|твоей|твою|твоим|твоём|твоем|твоих|твоими)(?![а-яё])/iu;
const RE_VY = /(?<![а-яё])(вы|вас|вам|вами|ваш|ваша|ваше|ваши|вашего|вашему|вашей|вашу|вашим|вашем|ваших|вашими)(?![а-яё])/iu;

function readJsonSafe(filePath, fallback = null) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch {
    return fallback;
  }
}

function resolveGame(arg) {
  if (!arg) throw new Error("Укажите имя или путь игры");
  let gameRoot = null;
  let workKey = arg;
  if (fs.existsSync(arg) && fs.statSync(arg).isDirectory()) {
    gameRoot = path.resolve(arg);
    workKey = path.basename(gameRoot);
  } else if (fs.existsSync(GAMES_ROOT)) {
    const low = arg.toLowerCase();
    const dirs = fs.readdirSync(GAMES_ROOT, { withFileTypes: true }).filter((d) => d.isDirectory());
    const exact = dirs.find((d) => d.name.toLowerCase() === low);
    const pref = dirs.find((d) => d.name.toLowerCase().startsWith(low));
    const inc = dirs.find((d) => d.name.toLowerCase().includes(low));
    const hit = exact || pref || inc;
    if (hit) {
      gameRoot = path.join(GAMES_ROOT, hit.name);
      workKey = arg.toUpperCase() === arg ? arg : hit.name.split(/[-_]/)[0];
    }
  }
  const workDir = path.join(TL_WORK_ROOT, workKey);
  const gameDir = gameRoot ? (fs.existsSync(path.join(gameRoot, "game")) ? path.join(gameRoot, "game") : gameRoot) : null;
  return { workKey, workDir, gameRoot, gameDir };
}

function loadGameContext(info) {
  if (!info.gameDir) {
    throw new Error(`Папка игры не найдена для "${info.workKey}"`);
  }
  const stringsPath = path.join(info.gameDir, "zz_pd_translate.strings.json");
  const stringsJson = readJsonSafe(stringsPath);
  const script = stringsJson && Array.isArray(stringsJson.script) && stringsJson.script.length > 0 ? stringsJson.script : null;
  if (!script) {
    throw new Error(`В ${stringsPath} нет массива script — сначала перегоните игру`);
  }
  const ruMap = readJsonSafe(path.join(info.gameDir, "zz_pd_translate.ru.json"), {}) || {};
  const atMap = readJsonSafe(path.join(info.gameDir, "zz_pd_translate.at.json"), {}) || {};
  const terms = readJsonSafe(path.join(info.gameDir, "zz_pd_translate.terms.json"), {}) || {};
  const genders = readJsonSafe(path.join(info.gameDir, "zz_pd_translate.genders.json"), {}) || {};
  const voices = readJsonSafe(path.join(info.gameDir, "zz_pd_translate.voices.json"), {}) || {};
  const bible = readJsonSafe(path.join(info.workDir, "bible.json"), null);
  const passportPath = path.join(info.workDir, "passport.md");
  const hasPassport = fs.existsSync(passportPath);
  return { script, ruMap, atMap, terms, genders, voices, bible, hasPassport, passportPath };
}

function buildParentMap(script) {
  const parentOf = new Map();
  for (const e of script) {
    if (e.b && e.b !== 0) {
      parentOf.set(`${e.f}::${e.s}::${e.b}`, e.pb || 0);
    }
  }
  return parentOf;
}

function getBranchAncestors(parentOf, f, s, b) {
  const res = new Set([b || 0]);
  let cur = b || 0;
  for (let step = 0; step < 32 && cur !== 0; step++) {
    const p = parentOf.get(`${f}::${s}::${cur}`) || 0;
    if (res.has(p)) break;
    res.add(p);
    cur = p;
  }
  return res;
}

function computePrevEn(script) {
  const parentOf = buildParentMap(script);
  const out = new Array(script.length).fill("");
  for (let i = 0; i < script.length; i++) {
    const e = script[i];
    const anc = getBranchAncestors(parentOf, e.f, e.s, e.b || 0);
    for (let j = i - 1; j >= 0; j--) {
      const ej = script[j];
      if (ej.f !== e.f || ej.s !== e.s) break;
      if (!ej.x && (ej.k === "say" || ej.k === "narr") && anc.has(ej.b || 0)) {
        out[i] = ej.t;
        break;
      }
    }
  }
  return out;
}

function inferSimpleListeners(script) {
  const parentOf = buildParentMap(script);
  const out = new Array(script.length).fill("");
  for (let i = 0; i < script.length; i++) {
    const e = script[i];
    if (e.k !== "say" || e.x || e.th || !e.w) continue;
    const anc = getBranchAncestors(parentOf, e.f, e.s, e.b || 0);
    const others = new Set();
    let seen = 0;
    for (let j = i - 1; j >= 0 && seen < 3; j--) {
      const ej = script[j];
      if (ej.f !== e.f || ej.s !== e.s) break;
      if (ej.k === "say" && !ej.th && ej.w && anc.has(ej.b || 0)) {
        seen++;
        if (ej.w !== e.w) others.add(ej.w);
      }
    }
    seen = 0;
    for (let j = i + 1; j < script.length && seen < 3; j++) {
      const ej = script[j];
      if (ej.f !== e.f || ej.s !== e.s) break;
      if (ej.k === "say" && !ej.th && ej.w && anc.has(ej.b || 0)) {
        seen++;
        if (ej.w !== e.w) others.add(ej.w);
      }
    }
    if (others.size === 1) out[i] = [...others][0];
  }
  return out;
}

function extractTagsMultiset(s) {
  const counts = new Map();
  for (const rx of [RE_TAG, RE_VAR]) {
    const ms = String(s || "").match(rx) || [];
    for (const tok of ms) counts.set(tok, (counts.get(tok) || 0) + 1);
  }
  return counts;
}

function tagsMatch(en, ru) {
  const a = extractTagsMultiset(en);
  const b = extractTagsMultiset(ru);
  if (a.size !== b.size) return false;
  for (const [k, v] of a.entries()) {
    if (b.get(k) !== v) return false;
  }
  return true;
}

/** Имя говорящего без тегов: «{b}Zima{/b}» → «Zima» */
function bareName(w) {
  return String(w || "").replace(RE_TAG, "").trim();
}

function stripTagsVars(s) {
  return String(s || "").replace(RE_TAG, "").replace(RE_VAR, "").trim();
}

/** «it» о вещи: дверь — «она», меч — «он». Род вещи программа не знает, поэтому только подсказывает. */
function itHint(en, ru) {
  if (!/\b(?:it|it's|it'll|itself)\b/i.test(en)) return "";
  const s = stripTagsVars(ru).replace(/(?<![а-яё])оно (?:того |и понятно|и видно)/gi, " ");
  const lone = /(?<![а-яё-])оно(?![а-яё-])/i.test(s) && !/(?<![а-яё])(?:ядро|сердце|тело|место|святилище|существо)/i.test(s);
  const adj = "(?:[а-яё]+(?:ый|ий|ая|яя)|[а-яё]{3,}(?:ен|ён|на|ан|ат|та|ив|ва))(?![а-яё-])";
  const about = new RegExp(`(?<![а-яё-])(?:он|она) (?:(?:так|такой|такая|очень|уже|всё|ещё|совсем|слишком|не) )*${adj}`, "i").test(s);
  const clash = /(?:^|[.!?…(] ?)это (?:[а-яё]+ )?[а-яё]+(?:ый|ий|ая|яя)(?=[.,!?…)]|$)/i.test(s);
  return lone || about || clash ? "проверить род it: о какой вещи речь?" : "";
}

function checkHardErrors(en, ru) {
  const errs = [];
  if (!ru || !String(ru).trim()) {
    errs.push("empty");
    return errs;
  }
  if (!tagsMatch(en, ru)) errs.push("tags");
  if (RE_ALIEN.test(ru) && !RE_ALIEN.test(en)) errs.push("alien");
  if (ru.includes("___") && !en.includes("___")) errs.push("stub");
  const enPlain = stripTagsVars(en);
  const ruPlain = stripTagsVars(ru);
  if (enPlain.length >= 25 && ruPlain.length < enPlain.length * 0.35) errs.push("length_short");
  if (en.length > 0 && ru.length > en.length * 2 && ru.length > 20) errs.push("length_long");
  return errs;
}

function checkPlan4Notes(en, ru) {
  const notes = [];
  if (ru && !tagsMatch(en, ru)) notes.push("tags");
  if (ru && RE_TY.test(ru) && RE_VY.test(ru)) notes.push("mix");
  const enPlain = stripTagsVars(en);
  const ruPlain = stripTagsVars(ru);
  if (ruPlain && enPlain.length >= 4 && /[A-Za-z]{3,}/.test(ruPlain)) notes.push("latin");
  if (ru && en.length > 0 && ru.length > en.length * 2 && ru.length > 20) notes.push("length_long");
  return notes;
}

function currentRuForShow(entry, ruMap, atMap) {
  if (entry.id) {
    const k = entry.k === "menu" ? `${entry.id}\t${entry.t}` : entry.id;
    const hit = atMap[k];
    if (hit && hit.t === entry.t && hit.ru) return hit.ru;
  }
  return ruMap[entry.t] || "";
}

function buildBranchLabels(script) {
  const labels = new Map();
  let lastChoice = null;
  for (let i = 0; i < script.length; i++) {
    const e = script[i];
    if (e.k === "menu" && (e.n || 0) > 0) {
      lastChoice = { f: e.f, s: e.s, text: e.t, m: e.m || 0, n: e.n || 0 };
      continue;
    }
    if (e.b && e.b !== 0) {
      const bKey = `${e.f}::${e.s}::${e.b}`;
      if (!labels.has(bKey)) {
        if (lastChoice && lastChoice.f === e.f && lastChoice.s === e.s) {
          labels.set(bKey, `если выбрали: "${lastChoice.text}"`);
          lastChoice = null;
        } else {
          labels.set(bKey, `ветка b=${e.b}`);
        }
      }
    } else {
      lastChoice = null;
    }
  }
  return labels;
}

function buildChunks(script) {
  const groups = [];
  let cur = null;
  for (let i = 0; i < script.length; i++) {
    const e = script[i];
    if (e.k !== "say" && e.k !== "narr" && e.k !== "menu") continue;
    const key = `${e.f}::${e.s}`;
    if (!cur || cur.key !== key) {
      cur = { key, f: e.f, s: e.s, allIndices: [], transCount: 0 };
      groups.push(cur);
    }
    cur.allIndices.push(i);
    if (!e.x) cur.transCount++;
  }
  const chunks = [];
  for (const g of groups) {
    if (g.transCount === 0) continue;
    if (g.transCount <= 120) {
      chunks.push({ f: g.f, s: g.s, indices: g.allIndices, transCount: g.transCount });
      continue;
    }
    const parts = Math.max(2, Math.ceil(g.transCount / 100));
    const target = Math.ceil(g.transCount / parts);
    let start = 0;
    while (start < g.allIndices.length) {
      let seenTrans = 0;
      let end = start;
      let candidateB0 = -1;
      while (end < g.allIndices.length) {
        const e = script[g.allIndices[end]];
        if (!e.x) seenTrans++;
        end++;
        if (seenTrans >= 80 && seenTrans <= 120 && end < g.allIndices.length && (script[g.allIndices[end]].b || 0) === 0 && (script[g.allIndices[end]].m || 0) === 0) {
          if (seenTrans >= target) {
            candidateB0 = end;
            break;
          }
          candidateB0 = end;
        }
        if (seenTrans >= 120) break;
      }
      let remainingTrans = 0;
      for (let k = end; k < g.allIndices.length; k++) {
        if (!script[g.allIndices[k]].x) remainingTrans++;
      }
      if (remainingTrans < 35 && seenTrans + remainingTrans <= 120) {
        end = g.allIndices.length;
      } else if (candidateB0 > start && seenTrans >= 120) {
        end = candidateB0;
      }
      const slice = g.allIndices.slice(start, end);
      const tc = slice.filter((si) => !script[si].x).length;
      if (tc > 0) chunks.push({ f: g.f, s: g.s, indices: slice, transCount: tc });
      start = end;
    }
  }
  return chunks;
}

/** Порядок файлов из паспорта. Есть строка «Порядок файлов: …» — куски идут по ней, а мелкие соседние сцены склеиваются. */
function passportOrder(passportPath) {
  if (!fs.existsSync(passportPath)) return [];
  const line = fs.readFileSync(passportPath, "utf8").match(/^Порядок файлов: (.+)$/m)?.[1] || "";
  return line.split(",").map((s) => s.trim().replace(/\.$/, "")).filter(Boolean);
}

function orderAndJoin(chunks, order) {
  if (order.length === 0) return chunks;
  const rank = (c) => {
    const at = order.indexOf(path.posix.basename(c.f).replace(/\.rpyc?$/, ""));
    return at === -1 ? order.length : at;
  };
  const out = [];
  for (const c of [...chunks].sort((a, b) => rank(a) - rank(b))) {
    const last = out[out.length - 1];
    if (last && last.f === c.f && last.transCount + c.transCount <= 100) {
      last.s += `, ${c.s}`;
      last.indices.push(...c.indices);
      last.transCount += c.transCount;
    } else {
      out.push({ ...c, indices: [...c.indices] });
    }
  }
  return out;
}

function padChunkId(num) {
  return String(num).padStart(4, "0");
}

function escCell(s) {
  return String(s || "").replace(/\r?\n/g, "\\n").replace(/\|/g, "¦");
}

function loadAcceptedMap(chunksDir) {
  const map = new Map();
  if (!fs.existsSync(chunksDir)) return map;
  const accFiles = fs.readdirSync(chunksDir).filter((f) => f.endsWith(".accepted.json")).sort();
  for (const af of accFiles) {
    const base = af.replace(/\.accepted\.json$/, "");
    const meta = readJsonSafe(path.join(chunksDir, `${base}.meta.json`));
    const outPath = path.join(chunksDir, `${base}.out.jsonl`);
    if (!meta || !fs.existsSync(outPath)) continue;
    const rowByN = new Map(meta.rows.map((r) => [r.n, r]));
    for (const line of fs.readFileSync(outPath, "utf8").split(/\r?\n/).filter((l) => l.trim())) {
      let obj;
      try {
        obj = JSON.parse(line);
      } catch {
        continue;
      }
      if (obj.skip === 1) continue;
      const row = rowByN.get(obj.n);
      if (!row) continue;
      const ruVal = obj.ok === 1 ? row.ru_now : obj.ru;
      if (typeof ruVal !== "string" || !ruVal.trim()) continue;
      const key = `${row.w}::${row.t}`;
      if (!map.has(key)) map.set(key, { ru: ruVal, s: row.s });
    }
  }
  return map;
}

function cmdNext(gameArg, chunkNumArg) {
  const info = resolveGame(gameArg);
  const ctx = loadGameContext(info);
  const chunksDir = path.join(info.workDir, "chunks");
  fs.mkdirSync(chunksDir, { recursive: true });
  const chunks = orderAndJoin(buildChunks(ctx.script), passportOrder(ctx.passportPath));
  const listeners = inferSimpleListeners(ctx.script);
  const prevEn = computePrevEn(ctx.script);
  const branchLabels = buildBranchLabels(ctx.script);
  const acceptedMap = loadAcceptedMap(chunksDir);

  const manifest = chunks.map((c, idx) => ({
    id: padChunkId(idx + 1),
    f: c.f,
    s: c.s,
    count: c.transCount,
    first_line: ctx.script[c.indices[0]].l,
    last_line: ctx.script[c.indices[c.indices.length - 1]].l,
  }));
  fs.writeFileSync(path.join(chunksDir, "manifest.json"), JSON.stringify({ game: info.workKey, total_chunks: chunks.length, chunks: manifest }, null, 2), "utf8");

  let nextIdx = -1;
  if (chunkNumArg) {
    const parsedNum = Number.parseInt(chunkNumArg, 10);
    if (!Number.isInteger(parsedNum) || parsedNum < 1 || parsedNum > chunks.length) {
      throw new Error(`Неверный номер куска: ${chunkNumArg} (доступно 1..${chunks.length})`);
    }
    nextIdx = parsedNum - 1;
  } else {
    for (let i = 0; i < chunks.length; i++) {
      const accPath = path.join(chunksDir, `${padChunkId(i + 1)}.accepted.json`);
      if (!fs.existsSync(accPath)) {
        nextIdx = i;
        break;
      }
    }
  }
  if (nextIdx === -1) {
    console.log(`Все ${chunks.length} кусков для ${info.workKey} уже приняты.`);
    return;
  }

  const chunk = chunks[nextIdx];
  const cid = padChunkId(nextIdx + 1);
  const mdPath = path.join(chunksDir, `${cid}.md`);
  const metaPath = path.join(chunksDir, `${cid}.meta.json`);
  const outPath = path.join(chunksDir, `${cid}.out.jsonl`);

  const firstScriptIdx = chunk.indices[0];
  const prevContext = [];
  for (let j = firstScriptIdx - 1; j >= 0 && prevContext.length < 10; j--) {
    const pe = ctx.script[j];
    // Соседний по алфавиту файл — не предыдущая сцена.
    if (pe.f !== chunk.f) break;
    if (pe.x) continue;
    prevContext.unshift({
      w: bareName(pe.w) || pe.k,
      t: pe.t,
      ru: currentRuForShow(pe, ctx.ruMap, ctx.atMap),
    });
  }

  const speakersInChunk = [...new Set(chunk.indices.map((i) => ctx.script[i].w).filter(Boolean))];
  const pairsInChunk = [...new Set(chunk.indices.map((i) => {
    const w = ctx.script[i].w;
    const l = listeners[i];
    return w && l ? `${bareName(w)} → ${bareName(l)}` : null;
  }).filter(Boolean))];

  const mdLines = [];
  mdLines.push(`# ${info.workKey} — кусок ${cid} / ${padChunkId(chunks.length)}`);
  mdLines.push(`Сцена: \`${chunk.s || "(без метки)"}\` · Файл: \`${chunk.f}\` · Переводимых: ${chunk.transCount}`);
  if (ctx.hasPassport) mdLines.push(`Паспорт: \`${path.relative(REPO_ROOT, ctx.passportPath)}\``);
  mdLines.push("");
  if (speakersInChunk.length > 0) {
    const heroInfo = speakersInChunk.map((sp) => {
      const bare = bareName(sp);
      const g = ctx.genders[bare] || ctx.genders[bare.toLowerCase()] || ctx.genders[sp.toLowerCase()] || ctx.genders[sp] || "";
      return g ? `${bare} (${g})` : bare;
    });
    mdLines.push(`**Герои:** ${heroInfo.join(", ")}`);
  }
  if (pairsInChunk.length > 0) {
    mdLines.push(`**Пары обращения:** ${pairsInChunk.join("; ")}`);
  }
  const termEntries = Object.entries(ctx.terms || {}).filter(([, v]) => typeof v === "string" || v.ru || v.dst);
  if (termEntries.length > 0) {
    const shownTerms = termEntries.slice(0, 30).map(([k, v]) => `${k} → ${typeof v === "string" ? v : v.ru || v.dst || ""}`);
    mdLines.push(`**Термины:** ${shownTerms.join("; ")}`);
  }
  mdLines.push("");

  if (prevContext.length > 0) {
    mdLines.push("## Контекст (до 10 реплик до куска)");
    for (const p of prevContext) {
      mdLines.push(`- ${p.w}: ${escCell(p.t)} | ${escCell(p.ru)}`);
    }
    mdLines.push("");
  }

  const exampleRows = chunk.indices.map((i) => ctx.script[i]).filter((e) => !e.x);
  const examples = pickExamples(loadEditPool(TL_WORK_ROOT), exampleRows, { game: info.workKey, chunk: cid, scene: chunk.s });
  if (examples.similar.length > 0) {
    mdLines.push("## Образцы: похожие обороты из принятых правок");
    mdLines.push("Это образец стиля, а не готовый ответ: бери приём, смысл смотри по своей сцене.");
    for (const x of examples.similar) {
      mdLines.push(`- к n=${x.n}: ${escCell(x.t)} | было: ${escCell(x.before)} | стало: ${escCell(x.ru)}`);
    }
    mdLines.push("");
  }
  if (examples.heroes.length > 0) {
    mdLines.push("## Как герои уже говорят");
    mdLines.push("Держи тот же голос. Если паспорт говорит другое, прав паспорт.");
    for (const h of examples.heroes) {
      mdLines.push(`**${h.name}**`);
      for (const x of h.lines) mdLines.push(`- ${escCell(x.t)} | ${escCell(x.ru)}`);
    }
    mdLines.push("");
  }

  const asRow = (e) => ({ f: e.f, s: e.s, w: e.k === "menu" || e.k === "narr" ? "" : (e.w || "").replace(RE_TAG, "").trim(), k: e.k, th: e.th, t: e.t, ru: currentRuForShow(e, ctx.ruMap, ctx.atMap) });
  const whole = ctx.script.filter((e) => !e.x && ["say", "narr", "menu"].includes(e.k)).map(asRow);
  const suspects = suspectNotes(checkRows(exampleRows.map(asRow), whole, loadOtherGames(info.workKey), passportGenders(info.workKey), loadTerms(info.workKey)).found);
  exampleRows.forEach((e, i) => {
    const hint = e.k === "menu" ? "" : itHint(e.t, currentRuForShow(e, ctx.ruMap, ctx.atMap));
    if (hint) suspects.set(i, [suspects.get(i), hint].filter(Boolean).join("; "));
  });
  if (suspects.size > 0) {
    mdLines.push("## Проверь в первую очередь");
    mdLines.push("Программа считает эти реплики подозрительными. Она может ошибаться: верно по смыслу — оставь.");
    for (const [i, note] of [...suspects].sort((a, b) => a[0] - b[0])) mdLines.push(`- n=${i + 1}: ${note}`);
    mdLines.push("");
  }

  mdLines.push("## Реплики куска");
  const metaRows = [];
  let seqN = 0;
  let lastBranch = 0;
  let lastScene = ctx.script[chunk.indices[0]].s;
  if (chunk.s !== lastScene) mdLines.push(`### Сцена ${lastScene}`);
  for (let pos = 0; pos < chunk.indices.length; pos++) {
    const si = chunk.indices[pos];
    const e = ctx.script[si];
    const curB = e.b || 0;
    if (e.s !== lastScene) {
      mdLines.push(`### Сцена ${e.s}`);
      lastScene = e.s;
      lastBranch = 0;
    }
    if (curB !== lastBranch) {
      if (curB !== 0) {
        const bl = branchLabels.get(`${e.f}::${e.s}::${curB}`) || `ветка b=${curB}`;
        mdLines.push(`> ${bl}`);
      } else {
        mdLines.push("> возврат из ветки");
      }
      lastBranch = curB;
    }
    if (e.x) {
      const whoP = bareName(e.w) || `[${e.k}]`;
      const mTag = e.m ? ` [вопрос меню m=${e.m}]` : "";
      mdLines.push(`— | ${whoP}${mTag} | ${escCell(e.t)} | (пауза) |`);
      continue;
    }
    seqN++;
    const ruNow = currentRuForShow(e, ctx.ruMap, ctx.atMap);
    const lst = listeners[si] || "";
    let whoCol;
    if (e.k === "menu") {
      whoCol = (e.n || 0) === 0 ? `[меню m=${e.m} вопрос]` : `[меню m=${e.m} #${e.n}]`;
    } else if (e.w) {
      whoCol = lst ? `${bareName(e.w)} → ${bareName(lst)}` : bareName(e.w);
      if (e.m) whoCol += ` [вопрос меню m=${e.m}]`;
    } else {
      whoCol = e.m ? `[narr, вопрос меню m=${e.m}]` : "[narr]";
    }
    const notes = checkPlan4Notes(e.t, ruNow);
    if (e.th) notes.push("thought");
    const wNorm = e.k === "menu" || e.k === "narr" ? "" : (e.w || "");
    const prevHit = acceptedMap.get(`${wNorm}::${e.t}`);
    if (prevHit && prevHit.s !== e.s) {
      notes.push(`уже: ${escCell(prevHit.ru)}`);
    }
    mdLines.push(`${seqN} | ${whoCol} | ${escCell(e.t)} | ${escCell(ruNow)} | ${notes.join("; ")}`);
    metaRows.push({
      n: seqN,
      id: e.id,
      f: e.f,
      l: e.l,
      s: e.s,
      k: e.k,
      w: e.k === "menu" || e.k === "narr" ? "" : (e.w || ""),
      v: e.v || "",
      prev: prevEn[si] || "",
      t: e.t,
      ru_now: ruNow,
      m: e.m || 0,
      choice_n: e.n || 0,
      b: curB,
      pb: e.pb || 0,
      th: e.th || 0,
    });
  }

  fs.writeFileSync(mdPath, mdLines.join("\n") + "\n", "utf8");
  fs.writeFileSync(metaPath, JSON.stringify({ game: info.workKey, chunk: cid, f: chunk.f, s: chunk.s, rows: metaRows }, null, 2), "utf8");
  console.log(`Кусок ${cid} создан: ${mdPath}`);
  console.log(`Строк: ${metaRows.length} · Сцена: ${chunk.s} · Ответ писать в: ${outPath}`);
}

/** Пометки по номеру реплики: «калька: чертовски; …» */
function suspectNotes(found) {
  const byRow = new Map();
  for (const x of found) {
    const note = `${CODES[x.code]}${x.hint ? ` (${escCell(x.hint)})` : ""}`;
    byRow.set(x.i, byRow.has(x.i) ? `${byRow.get(x.i)}; ${note}` : note);
  }
  return byRow;
}

function cmdCheck(outFileArg) {
  if (!outFileArg) throw new Error("Укажите путь к .out.jsonl");
  const outPath = path.resolve(outFileArg);
  if (!fs.existsSync(outPath)) throw new Error(`Файл не найден: ${outPath}`);
  const metaPath = outPath.replace(/\.out\.jsonl$/i, ".meta.json");
  if (!fs.existsSync(metaPath)) throw new Error(`Не найден файл метаданных: ${metaPath}`);

  const meta = JSON.parse(fs.readFileSync(metaPath, "utf8"));
  const rowByN = new Map(meta.rows.map((r) => [r.n, r]));
  const rawLines = fs.readFileSync(outPath, "utf8").split(/\r?\n/).filter((l) => l.trim().length > 0);

  const errors = [];
  const warnings = [];
  const seenN = new Set();
  const parsed = [];

  for (let idx = 0; idx < rawLines.length; idx++) {
    let obj;
    try {
      obj = JSON.parse(rawLines[idx]);
    } catch (e) {
      errors.push(`Строка ${idx + 1}: невалидный JSON (${e.message})`);
      continue;
    }
    const n = obj.n;
    if (!Number.isInteger(n) || !rowByN.has(n)) {
      errors.push(`Строка ${idx + 1}: неизвестный или лишний номер n=${n}`);
      continue;
    }
    if (seenN.has(n)) {
      errors.push(`Номер n=${n}: дубликат`);
      continue;
    }
    seenN.add(n);
    parsed.push(obj);
  }

  for (const r of meta.rows) {
    if (!seenN.has(r.n)) errors.push(`Отсутствует номер n=${r.n}`);
  }

  let okCount = 0;
  let editCount = 0;
  let skipCount = 0;
  let okStreak = 0;
  let maxOkStreak = 0;
  const byWhy = {};
  const consistency = new Map();

  parsed.sort((a, b) => a.n - b.n);
  for (const obj of parsed) {
    const row = rowByN.get(obj.n);
    if (obj.ok === 1) {
      okCount++;
      okStreak++;
      if (okStreak > maxOkStreak) maxOkStreak = okStreak;
      if (!row.ru_now || !String(row.ru_now).trim()) {
        errors.push(`n=${obj.n}: нельзя ставить ok, текущий ru пустой`);
      } else if (!tagsMatch(row.t, row.ru_now)) {
        errors.push(`n=${obj.n}: нельзя ставить ok, в текущем ru потеряны или изменены теги`);
      }
      const cKey = `${row.w}::${row.s}::${row.t}`;
      const existing = consistency.get(cKey);
      if (existing && existing.ru !== row.ru_now && !obj.diff_ok) {
        errors.push(`n=${obj.n}: та же EN у «${row.w}» в сцене «${row.s}» переведена иначе, чем в n=${existing.n}`);
      } else if (!existing) {
        consistency.set(cKey, { n: obj.n, ru: row.ru_now });
      }
      continue;
    }
    okStreak = 0;
    if (obj.skip === 1) {
      skipCount++;
      if (!obj.why || !String(obj.why).trim()) {
        errors.push(`n=${obj.n}: skip без причины why`);
      }
      continue;
    }
    if (typeof obj.ru !== "string") {
      errors.push(`n=${obj.n}: нужен ok:1, skip:1 или поле ru`);
      continue;
    }
    editCount++;
    if (!obj.why || !VALID_WHYS.has(obj.why)) {
      errors.push(`n=${obj.n}: недопустимая причина why=${JSON.stringify(obj.why)}`);
    } else {
      byWhy[obj.why] = (byWhy[obj.why] || 0) + 1;
    }
    if (obj.ru === row.ru_now) {
      errors.push(`n=${obj.n}: ru совпадает с прежним переводом`);
    }
    const hard = checkHardErrors(row.t, obj.ru);
    for (const h of hard) {
      errors.push(`n=${obj.n}: жёсткая ошибка ${h}`);
    }
    const cKey = `${row.w}::${row.s}::${row.t}`;
    const existing = consistency.get(cKey);
    if (existing && existing.ru !== obj.ru && !obj.diff_ok) {
      errors.push(`n=${obj.n}: та же EN у «${row.w}» в сцене «${row.s}» переведена иначе, чем в n=${existing.n}`);
    } else if (!existing) {
      consistency.set(cKey, { n: obj.n, ru: obj.ru });
    }
  }

  const total = meta.rows.length;
  const editRatio = total > 0 ? editCount / total : 0;
  if (total >= 20 && editRatio < 0.15) warnings.push(`Мало правок: ${(editRatio * 100).toFixed(1)}% (< 15%)`);
  if (total >= 20 && editRatio > 0.75) warnings.push(`Слишком много правок: ${(editRatio * 100).toFixed(1)}% (> 75%)`);
  if (maxOkStreak >= 25) warnings.push(`Подряд ${maxOkStreak} «ok» (>= 25)`);

  const game = path.basename(path.dirname(path.dirname(outPath)));
  if (errors.length === 0 && fs.existsSync(path.join(TL_WORK_ROOT, game, "chunks"))) {
    const known = loadRows(game, { fill: true });
    const mine = known.filter((r) => r.c === meta.chunk);
    for (const [i, note] of suspectNotes(checkRows(mine, known, loadOtherGames(game), passportGenders(game), loadTerms(game)).found)) {
      warnings.push(`n=${mine[i].n}: ${note} — ${mine[i].ru.slice(0, 90)}`);
    }
  }

  for (const w of warnings) console.log(`WARN: ${w}`);
  if (errors.length > 0) {
    for (const err of errors.slice(0, 40)) console.error(`ERR: ${err}`);
    if (errors.length > 40) console.error(`... и ещё ${errors.length - 40} ошибок`);
    process.exit(1);
  }

  const accPath = outPath.replace(/\.out\.jsonl$/i, ".accepted.json");
  const summary = {
    chunk: meta.chunk,
    total,
    ok: okCount,
    edits: editCount,
    skips: skipCount,
    edit_ratio: Number((editRatio * 100).toFixed(1)),
    by_why: byWhy,
    warnings,
    checked_at: new Date().toISOString().slice(0, 10),
  };
  fs.writeFileSync(accPath, JSON.stringify(summary, null, 2), "utf8");
  console.log(`OK: кусок ${meta.chunk} принят (${total} строк: правок ${editCount} [${summary.edit_ratio}%], ok ${okCount}, skip ${skipCount})`);
}

function cmdPack(gameArg) {
  const info = resolveGame(gameArg);
  const chunksDir = path.join(info.workDir, "chunks");
  if (!fs.existsSync(chunksDir)) throw new Error(`Нет папки кусков: ${chunksDir}`);
  const accFiles = fs.readdirSync(chunksDir).filter((f) => f.endsWith(".accepted.json")).sort();
  const edits = [];
  const seenKeys = new Map();
  let okPacked = 0;
  let skips = 0;
  let conflicts = 0;
  const today = new Date().toISOString().slice(0, 10);

  for (const af of accFiles) {
    const base = af.replace(/\.accepted\.json$/, "");
    const meta = readJsonSafe(path.join(chunksDir, `${base}.meta.json`));
    const outPath = path.join(chunksDir, `${base}.out.jsonl`);
    if (!meta || !fs.existsSync(outPath)) continue;
    const rowByN = new Map(meta.rows.map((r) => [r.n, r]));
    const lines = fs.readFileSync(outPath, "utf8").split(/\r?\n/).filter((l) => l.trim());
    for (const line of lines) {
      const obj = JSON.parse(line);
      if (obj.skip === 1) {
        skips++;
        continue;
      }
      const row = rowByN.get(obj.n);
      if (!row) continue;
      const isOk = obj.ok === 1;
      const ruVal = isOk ? row.ru_now : obj.ru;
      if (typeof ruVal !== "string" || !ruVal.trim()) continue;
      if (isOk) okPacked++;
      const wVal = row.k === "menu" || row.k === "narr" ? "" : row.w;
      const sVal = row.s || row.f;
      const prevVal = row.prev || "";
      const key = `${row.t}\0${wVal.toLowerCase()}\0${sVal.toLowerCase()}\0${prevVal}`;
      const prevRec = seenKeys.get(key);
      if (prevRec && prevRec.ru !== ruVal) {
        conflicts++;
        console.warn(`CONFLICT (${base}#${obj.n} vs ${prevRec.loc}): t=${JSON.stringify(row.t)} w=${JSON.stringify(wVal)} s=${JSON.stringify(sVal)} | "${prevRec.ru}" != "${ruVal}"`);
      } else if (!prevRec) {
        seenKeys.set(key, { ru: ruVal, loc: `${base}#${obj.n}` });
      }
      edits.push({
        t: row.t,
        w: wVal,
        s: sVal,
        prev: prevVal,
        ru: ruVal,
        why: isOk ? "ok" : (obj.why || "смысл"),
        by: "editor",
        at: today,
      });
    }
  }

  const outFile = path.join(info.workDir, "packed_edits.json");
  fs.writeFileSync(outFile, JSON.stringify(edits, null, 2), "utf8");
  console.log(`Собрано записей: ${edits.length} (правок: ${edits.length - okPacked}, ok: ${okPacked}, пропусков: ${skips}, конфликтов: ${conflicts}) из ${accFiles.length} принятых кусков`);
  console.log(`Файл для импорта: ${outFile}`);
}

/** Пол героев из паспорта в файл, который загружает программа. */
function cmdGenders(gameArg) {
  const info = resolveGame(gameArg);
  const genders = Object.fromEntries(passportGenders(info.workKey));
  if (Object.keys(genders).length === 0) throw new Error(`В паспорте ${info.workKey} не найден пол героев: нужен вид «**Имя → Имя** (…, **F**)»`);
  const outPath = path.join(info.workDir, "genders.json");
  fs.writeFileSync(outPath, JSON.stringify(genders, null, 2), "utf8");
  console.log(`Героев с полом: ${Object.keys(genders).length}. Файл: ${outPath}`);
}

/** Таблица паспорта «EN | замена для Google | как вышло → как надо» в файл терминов для программы. */
function cmdTerms(gameArg) {
  const info = resolveGame(gameArg);
  const passport = fs.readFileSync(path.join(info.workDir, "passport.md"), "utf8");
  const table = passport.match(/^## Термины для черновика\r?\n([\s\S]*?)(?=\r?\n## |$(?![\s\S]))/m)?.[1];
  if (!table) throw new Error(`В паспорте ${info.workKey} нет раздела «Термины для черновика»`);
  const terms = {};
  for (const line of table.split(/\r?\n/).filter((l) => l.startsWith("|")).slice(2)) {
    const [names, en = "", pairs = ""] = line.split("|").slice(1, -1).map((c) => c.trim());
    const fix = pairs.split(";").map((p) => p.split("→").map((x) => x.trim())).filter((p) => p.some(Boolean));
    if (!names || (!en && fix.length === 0) || fix.some((p) => p.length !== 2 || !p[0] || !p[1])) throw new Error(`Не понял строку: ${line}`);
    for (const name of names.split(" / ")) terms[name.trim()] = { en, fix };
  }
  const outPath = path.join(info.workDir, "terms.json");
  fs.writeFileSync(outPath, JSON.stringify(terms, null, 2), "utf8");
  console.log(`Терминов: ${Object.keys(terms).length}. Файл: ${outPath}`);
}

/** «Ты» и «вы» из паспорта → address.json для lt_renpy_tl_import_address */
function cmdAddress(gameArg) {
  const info = resolveGame(gameArg);
  const passport = fs.readFileSync(path.join(info.workDir, "passport.md"), "utf8");
  const table = passport.match(/^## Обращения для черновика\r?\n([\s\S]*?)(?=\r?\n## |$(?![\s\S]))/m)?.[1];
  if (!table) throw new Error(`В паспорте ${info.workKey} нет раздела «Обращения для черновика»`);
  const rules = {};
  for (const line of table.split(/\r?\n/).filter((l) => l.startsWith("|")).slice(2)) {
    const [who, to, scenes = "", how = ""] = line.split("|").slice(1, -1).map((c) => c.trim());
    const reg = { ты: "ty", вы: "vy" }[how];
    if (!who || !to || !reg) throw new Error(`Не понял строку: ${line}`);
    const pair = `${who}->${to}`.toLowerCase();
    const list = scenes.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
    for (const key of list.length > 0 ? list.map((s) => `${pair}@${s}`) : [pair]) rules[key] = reg;
  }
  const outPath = path.join(info.workDir, "address.json");
  fs.writeFileSync(outPath, JSON.stringify(rules, null, 2), "utf8");
  console.log(`Правил обращения: ${Object.keys(rules).length}. Файл: ${outPath}`);
}

function cmdStatus(gameArg) {
  const info = resolveGame(gameArg);
  const chunksDir = path.join(info.workDir, "chunks");
  const manifest = readJsonSafe(path.join(chunksDir, "manifest.json"));
  if (!manifest) {
    console.log(`Для ${info.workKey} ещё не запускали next.`);
    return;
  }
  let doneChunks = 0;
  let doneLines = 0;
  let totalLines = 0;
  let totalEdits = 0;
  let totalSkips = 0;
  const byWhy = {};
  const perChunk = [];

  for (const ch of manifest.chunks) {
    totalLines += ch.count;
    const acc = readJsonSafe(path.join(chunksDir, `${ch.id}.accepted.json`));
    if (acc) {
      doneChunks++;
      doneLines += acc.total;
      totalEdits += acc.edits;
      totalSkips += acc.skips;
      for (const [k, v] of Object.entries(acc.by_why || {})) {
        byWhy[k] = (byWhy[k] || 0) + v;
      }
      perChunk.push(`${ch.id}:${acc.edit_ratio}%`);
    }
  }
  console.log(`${info.workKey}: кусков ${doneChunks}/${manifest.total_chunks}, реплик ${doneLines}/${totalLines}, правок ${totalEdits}, пропусков ${totalSkips}`);
  console.log(`По причинам: ${JSON.stringify(byWhy)}`);
  if (perChunk.length > 0) console.log(`Доля правок по кускам: ${perChunk.join(", ")}`);
}

function cmdSample(gameArg, countArg) {
  const info = resolveGame(gameArg);
  const n = Math.max(1, Number.parseInt(countArg || "10", 10) || 10);
  const chunksDir = path.join(info.workDir, "chunks");
  if (!fs.existsSync(chunksDir)) throw new Error(`Нет папки кусков: ${chunksDir}`);
  const accFiles = fs.readdirSync(chunksDir).filter((f) => f.endsWith(".accepted.json")).sort();
  const pool = [];
  for (const af of accFiles) {
    const base = af.replace(/\.accepted\.json$/, "");
    const meta = readJsonSafe(path.join(chunksDir, `${base}.meta.json`));
    const outPath = path.join(chunksDir, `${base}.out.jsonl`);
    if (!meta || !fs.existsSync(outPath)) continue;
    const rowByN = new Map(meta.rows.map((r) => [r.n, r]));
    for (const line of fs.readFileSync(outPath, "utf8").split(/\r?\n/).filter((l) => l.trim())) {
      const obj = JSON.parse(line);
      const row = rowByN.get(obj.n);
      if (!row) continue;
      pool.push({
        chunk: base,
        n: obj.n,
        w: row.w || row.k,
        en: row.t,
        before: row.ru_now,
        after: obj.ru || row.ru_now,
        status: obj.ok ? "ok" : obj.skip ? `skip:${obj.why}` : `edit:${obj.why}`,
      });
    }
  }
  if (pool.length === 0) {
    console.log("Нет принятых реплик для выборки.");
    return;
  }
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  for (const item of pool.slice(0, n)) {
    console.log(`[${item.chunk}#${item.n} ${item.w} ${item.status}]`);
    console.log(`  EN: ${item.en}`);
    console.log(`  ДО: ${item.before}`);
    console.log(`  ПОСЛЕ: ${item.after}`);
  }
}

const [, , cmd, arg1, arg2] = process.argv;
try {
  if (cmd === "next") cmdNext(arg1, arg2);
  else if (cmd === "check") cmdCheck(arg1);
  else if (cmd === "pack") cmdPack(arg1);
  else if (cmd === "genders") cmdGenders(arg1);
  else if (cmd === "terms") cmdTerms(arg1);
  else if (cmd === "address") cmdAddress(arg1);
  else if (cmd === "status") cmdStatus(arg1);
  else if (cmd === "sample") cmdSample(arg1, arg2);
  else {
    console.error("Использование: node scripts/tl-edit.mjs <next|check|pack|genders|terms|address|status|sample> ...");
    process.exit(1);
  }
} catch (err) {
  console.error(err && err.message ? err.message : String(err));
  process.exit(1);
}
