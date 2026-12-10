import fs from "node:fs";
import path from "node:path";
import process from "node:process";

const REPO_ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "..");
const TL_WORK_ROOT = path.join(REPO_ROOT, "tl-work");
const GAMES_ROOT = "E:\\GamesS";

const VALID_WHYS = new Set(["смысл", "калька", "голос", "род", "обращение", "термин"]);
const CALQUE_PATTERNS = [
  /близк\w*\s+вызов/i,
  /возьм[её]м\s+это\s+отсюда/i,
  /хорош\w*\s+работ/i,
  /это\s+звучит/i,
  /я\s+предполагаю/i,
  /большо\w*\s+дел/i,
  /в\s+серь[её]зн\w*\s+режим/i,
];
const RE_ALIEN = /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af\u0600-\u06ff\u0590-\u05ff]/;
const RE_TAG = /\{[^{}]*\}/g;
const RE_VAR = /\[[^[\]]*\]/g;
const RE_TY = /\b(ты|тебя|тебе|тобой|твой|твоя|твоё|твои)\b/i;
const RE_VY = /\b(вы|вас|вам|вами|ваш|ваша|ваше|ваши)\b/i;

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
  const stringsJson = info.gameDir ? readJsonSafe(path.join(info.gameDir, "zz_pd_translate.strings.json")) : null;
  let script = stringsJson && Array.isArray(stringsJson.script) && stringsJson.script.length > 0 ? stringsJson.script : null;
  if (!script) {
    const previewPath = path.join(info.workDir, "script_preview.json");
    const preview = readJsonSafe(previewPath);
    if (Array.isArray(preview) && preview.length > 0) script = preview;
  }
  if (!script) {
    throw new Error(`Не найден script ни в ${info.gameDir || "(нет пути)"}, ни в ${path.join(info.workDir, "script_preview.json")}`);
  }
  const ruMap = (info.gameDir && readJsonSafe(path.join(info.gameDir, "zz_pd_translate.ru.json"), {})) || {};
  const atMap = (info.gameDir && readJsonSafe(path.join(info.gameDir, "zz_pd_translate.at.json"), {})) || {};
  const terms = (info.gameDir && readJsonSafe(path.join(info.gameDir, "zz_pd_translate.terms.json"), {})) || {};
  const genders = (info.gameDir && readJsonSafe(path.join(info.gameDir, "zz_pd_translate.genders.json"), {})) || {};
  const voices = (info.gameDir && readJsonSafe(path.join(info.gameDir, "zz_pd_translate.voices.json"), {})) || {};
  const bible = readJsonSafe(path.join(info.workDir, "bible.json"), null);
  return { script, ruMap, atMap, terms, genders, voices, bible };
}

function inferSimpleListeners(script) {
  const out = new Array(script.length).fill("");
  for (let i = 0; i < script.length; i++) {
    const e = script[i];
    if (e.k !== "say" || e.x || e.th || !e.w) continue;
    const others = new Set();
    let seen = 0;
    for (let j = i - 1; j >= 0 && seen < 3; j--) {
      if (script[j].f !== e.f || script[j].s !== e.s) break;
      if (script[j].k === "say" && !script[j].th && script[j].w) {
        seen++;
        if (script[j].w !== e.w) others.add(script[j].w);
      }
    }
    seen = 0;
    for (let j = i + 1; j < script.length && seen < 3; j++) {
      if (script[j].f !== e.f || script[j].s !== e.s) break;
      if (script[j].k === "say" && !script[j].th && script[j].w) {
        seen++;
        if (script[j].w !== e.w) others.add(script[j].w);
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
  if (a.size === 0) return true;
  const b = extractTagsMultiset(ru);
  if (a.size !== b.size) return false;
  for (const [k, v] of a.entries()) {
    if (b.get(k) !== v) return false;
  }
  return true;
}

function stripTagsVars(s) {
  return String(s || "").replace(RE_TAG, "").replace(RE_VAR, "").trim();
}

function checkHardErrors(en, ru) {
  const errs = [];
  if (!ru || !String(ru).trim()) {
    errs.push("empty");
    return errs;
  }
  if (!tagsMatch(en, ru)) errs.push("tags");
  if (RE_ALIEN.test(ru) && !RE_ALIEN.test(en)) errs.push("alien");
  const enPlain = stripTagsVars(en);
  const ruPlain = stripTagsVars(ru);
  if (enPlain.length >= 25 && ruPlain.length < enPlain.length * 0.35) errs.push("length_short");
  if (enPlain.length > 0 && ruPlain.length > Math.max(enPlain.length * 2, enPlain.length + 20) && ru.length > en.length * 2) {
    errs.push("length_long");
  }
  return errs;
}

function checkSoftNotes(en, ru) {
  const notes = [];
  const hard = checkHardErrors(en, ru);
  for (const h of hard) notes.push(`HARD:${h}`);
  if (RE_TY.test(ru) && RE_VY.test(ru)) notes.push("mix");
  for (const rx of CALQUE_PATTERNS) {
    if (rx.test(ru)) {
      notes.push("calque");
      break;
    }
  }
  const enPlain = stripTagsVars(en);
  const ruPlain = stripTagsVars(ru);
  if (enPlain.length >= 4 && /[A-Za-z]{4,}/.test(ruPlain)) {
    const words = ruPlain.match(/[A-Za-z]{4,}/g) || [];
    const nonCap = words.filter((w) => w === w.toLowerCase());
    if (nonCap.length > 0) notes.push("latin");
  }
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

function buildChunks(script) {
  const groups = [];
  let cur = null;
  for (let i = 0; i < script.length; i++) {
    const e = script[i];
    if (e.x) continue;
    if (e.k !== "say" && e.k !== "narr" && e.k !== "menu") continue;
    const key = `${e.f}::${e.s}`;
    if (!cur || cur.key !== key) {
      cur = { key, f: e.f, s: e.s, indices: [] };
      groups.push(cur);
    }
    cur.indices.push(i);
  }
  const chunks = [];
  for (const g of groups) {
    const total = g.indices.length;
    if (total <= 120) {
      chunks.push({ f: g.f, s: g.s, indices: g.indices });
      continue;
    }
    const parts = Math.max(2, Math.ceil(total / 100));
    const target = Math.ceil(total / parts);
    let start = 0;
    while (start < total) {
      let end = Math.min(total, start + target);
      if (total - end < 40 && total - start <= 120) {
        end = total;
      } else if (end < total) {
        let best = end;
        for (let probe = Math.max(start + 80, end - 15); probe <= Math.min(total - 1, start + 120); probe++) {
          if (script[g.indices[probe]].b === 0) {
            best = probe;
            break;
          }
        }
        end = best;
      }
      chunks.push({ f: g.f, s: g.s, indices: g.indices.slice(start, end) });
      start = end;
    }
  }
  return chunks;
}

function padChunkId(num) {
  return String(num).padStart(4, "0");
}

function escCell(s) {
  return String(s || "").replace(/\r?\n/g, "\\n").replace(/\|/g, "¦");
}

function prevEnForIndex(script, idx) {
  const e = script[idx];
  for (let j = idx - 1; j >= 0; j--) {
    const ej = script[j];
    if (ej.f !== e.f || ej.s !== e.s) break;
    if (!ej.x && (ej.k === "say" || ej.k === "narr")) return ej.t;
  }
  return "";
}

function cmdNext(gameArg) {
  const info = resolveGame(gameArg);
  const ctx = loadGameContext(info);
  const chunksDir = path.join(info.workDir, "chunks");
  fs.mkdirSync(chunksDir, { recursive: true });
  const chunks = buildChunks(ctx.script);
  const listeners = inferSimpleListeners(ctx.script);

  const manifest = chunks.map((c, idx) => ({
    id: padChunkId(idx + 1),
    f: c.f,
    s: c.s,
    count: c.indices.length,
    first_line: ctx.script[c.indices[0]].l,
    last_line: ctx.script[c.indices[c.indices.length - 1]].l,
  }));
  fs.writeFileSync(path.join(chunksDir, "manifest.json"), JSON.stringify({ game: info.workKey, total_chunks: chunks.length, chunks: manifest }, null, 2), "utf8");

  let nextIdx = -1;
  for (let i = 0; i < chunks.length; i++) {
    const accPath = path.join(chunksDir, `${padChunkId(i + 1)}.accepted.json`);
    if (!fs.existsSync(accPath)) {
      nextIdx = i;
      break;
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
    if (pe.x) continue;
    prevContext.unshift({
      w: pe.w || pe.k,
      t: pe.t,
      ru: currentRuForShow(pe, ctx.ruMap, ctx.atMap),
    });
  }

  const speakersInChunk = [...new Set(chunk.indices.map((i) => ctx.script[i].w).filter(Boolean))];
  const pairsInChunk = [...new Set(chunk.indices.map((i) => {
    const w = ctx.script[i].w;
    const l = listeners[i];
    return w && l ? `${w} → ${l}` : null;
  }).filter(Boolean))];

  const mdLines = [];
  mdLines.push(`# ${info.workKey} — кусок ${cid} / ${padChunkId(chunks.length)}`);
  mdLines.push(`Сцена: \`${chunk.s || "(без метки)"}\` · Файл: \`${chunk.f}\` · Показов: ${chunk.indices.length}`);
  mdLines.push("");
  if (speakersInChunk.length > 0) {
    const heroInfo = speakersInChunk.map((sp) => {
      const g = ctx.genders[sp.toLowerCase()] || ctx.genders[sp] || "";
      return g ? `${sp} (${g})` : sp;
    });
    mdLines.push(`**Герои:** ${heroInfo.join(", ")}`);
  }
  if (pairsInChunk.length > 0) {
    mdLines.push(`**Пары обращения:** ${pairsInChunk.join("; ")}`);
  }
  const termEntries = Object.entries(ctx.terms || {});
  if (termEntries.length > 0) {
    const shownTerms = termEntries.slice(0, 30).map(([k, v]) => `${k} → ${typeof v === "string" ? v : v.ru || v.dst || ""}`);
    mdLines.push(`**Термины:** ${shownTerms.join("; ")}`);
  }
  if (ctx.bible && ctx.bible.style) {
    mdLines.push(`**Стиль (bible.json):** ${JSON.stringify(ctx.bible.style)}`);
  }
  mdLines.push("");

  if (prevContext.length > 0) {
    mdLines.push("## Контекст (до 10 реплик до куска)");
    for (const p of prevContext) {
      mdLines.push(`- ${p.w}: ${escCell(p.t)} | ${escCell(p.ru)}`);
    }
    mdLines.push("");
  }

  mdLines.push("## Реплики куска");
  const metaRows = [];
  for (let pos = 0; pos < chunk.indices.length; pos++) {
    const si = chunk.indices[pos];
    const e = ctx.script[si];
    const n = pos + 1;
    const ruNow = currentRuForShow(e, ctx.ruMap, ctx.atMap);
    const lst = listeners[si] || "";
    const whoCol = e.k === "menu" ? `[menu m=${e.m} n=${e.n}]` : (e.w ? (lst ? `${e.w} → ${lst}` : e.w) : "[narr]");
    const notes = checkSoftNotes(e.t, ruNow);
    if (e.th) notes.push("thought");
    mdLines.push(`${n} | ${whoCol} | ${escCell(e.t)} | ${escCell(ruNow)} | ${notes.join(",")}`);
    metaRows.push({
      n,
      id: e.id,
      f: e.f,
      l: e.l,
      s: e.s,
      k: e.k,
      w: e.w || "",
      v: e.v || "",
      prev: prevEnForIndex(ctx.script, si),
      t: e.t,
      ru_now: ruNow,
      m: e.m || 0,
      choice_n: e.n || 0,
      b: e.b || 0,
      th: e.th || 0,
    });
  }

  fs.writeFileSync(mdPath, mdLines.join("\n") + "\n", "utf8");
  fs.writeFileSync(metaPath, JSON.stringify({ game: info.workKey, chunk: cid, f: chunk.f, s: chunk.s, rows: metaRows }, null, 2), "utf8");
  console.log(`Кусок ${cid} создан: ${mdPath}`);
  console.log(`Строк: ${metaRows.length} · Сцена: ${chunk.s} · Ответ писать в: ${outPath}`);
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
    if (obj.ru.length > row.t.length * 2 && obj.ru.length > 20) {
      errors.push(`n=${obj.n}: правка длиннее EN более чем в 2 раза (${obj.ru.length} > ${row.t.length * 2})`);
    }
    const hard = checkHardErrors(row.t, obj.ru);
    for (const h of hard) {
      if (h !== "length_long") errors.push(`n=${obj.n}: жёсткая ошибка ${h}`);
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
  let skips = 0;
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
      if (obj.ok === 1 || typeof obj.ru !== "string") continue;
      const row = rowByN.get(obj.n);
      if (!row) continue;
      const rec = {
        t: row.t,
        w: row.k === "menu" || row.k === "narr" ? "" : row.w,
        s: row.s || row.f,
        prev: row.prev || "",
        ru: obj.ru,
        why: obj.why || "смысл",
        by: "editor",
        at: today,
      };
      edits.push(rec);
    }
  }

  const outFile = path.join(info.workDir, "packed_edits.json");
  fs.writeFileSync(outFile, JSON.stringify(edits, null, 2), "utf8");
  console.log(`Собрано правок: ${edits.length} из ${accFiles.length} принятых кусков (пропусков: ${skips})`);
  console.log(`Файл для импорта: ${outFile}`);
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
      pool.push({ chunk: base, n: obj.n, w: row.w || row.k, en: row.t, before: row.ru_now, after: obj.ru || row.ru_now, status: obj.ok ? "ok" : obj.skip ? `skip:${obj.why}` : `edit:${obj.why}` });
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
  if (cmd === "next") cmdNext(arg1);
  else if (cmd === "check") cmdCheck(arg1);
  else if (cmd === "pack") cmdPack(arg1);
  else if (cmd === "status") cmdStatus(arg1);
  else if (cmd === "sample") cmdSample(arg1, arg2);
  else {
    console.error("Использование: node scripts/tl-edit.mjs <next|check|pack|status|sample> ...");
    process.exit(1);
  }
} catch (err) {
  console.error(err && err.message ? err.message : String(err));
  process.exit(1);
}
