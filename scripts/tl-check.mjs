// Ищет подозрительные реплики в готовом переводе. Текст не меняет, только показывает.
// Пол героев, «ты/вы» между ними и написание имён берутся из самих принятых кусков.
//
//   node scripts/tl-check.mjs ИГРА [--code=gender_i,mix] [--chunk=0001-0040] [--limit=50] [--draft]
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";

const TL_WORK_ROOT = path.join(path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), ".."), "tl-work");

export const CODES = {
  gender_i: "говорящий сказал о себе не в том роде",
  gender_you: "к собеседнику обратились не в том роде",
  gender_they: "о герое сказано не в том роде",
  agree: "«ты» стоит с глаголом или словом на «вы»",
  menu: "пункт меню звучит как приказ",
  mix: "«ты» и «вы» в одной реплике",
  address: "в этой сцене герой обращается иначе",
  name: "имя написано не так, как везде",
  number: "число не совпадает с оригиналом",
  calque: "калька",
  question: "вопрос стал не вопросом",
  caps: "пропал крик заглавными",
  dup: "соседние разные реплики переведены одинаково",
  tags: "потерян или изменён тег, переменная",
  english: "кусок остался на английском",
  length: "перевод подозрительно короткий или длинный",
  term: "термин переведён не так, как в паспорте или по всей игре",
  typo: "повтор слова, латинская буква в русском слове или лишний пробел",
};

const L = "а-яё";
const word = (body, flags = "iu") => new RegExp(`(?<![${L}-])(?:${body})(?![${L}-])`, flags);
const RE_TY = word("ты|тебя|тебе|тобой|тобою|тво(?:й|я|ё|е|и|его|ему|ей|ю|им|ём|ем|их|ими)");
const RE_VY = word("вы|вас|вам|вами|ваш(?:а|е|и|его|ему|ей|у|им|ем|их|ими)?");
// «Вы с Джун», «у вас с ней»: двое, а не уважительное «вы».
const RE_VY_PAIR = word("(?:вы|вас|вам|вами) (?:оба|обе|двое|все|со?|вдво[её]м)");
const RE_EN_PAIR = /\b(?:you(?:'re|r)?|your) (?:and|or)\b|\band you\b|\b(?:with|and) (?:her|him|them|yours?)\b/i;
// Чужие слова курсивом: герой кого-то изображает.
const RE_QUOTED = /^\s*\{i\}(?!\*)[^{}]*\{\/i\}\s*$/;
const manyPeople = (en, ru) => RE_EN_PLURAL.test(en) || RE_EN_PAIR.test(en) || RE_VY_PAIR.test(ru);
const RE_EN_QUESTION = /(?:^|[.!?…,;-]\s*|\b(?:so|and|but|well|hey|wait|then|ok|okay|oh)\s+)(?:who|what|where|when|why|how|which|whose|is|are|am|do|does|did|can|could|would|will|should|have|has|was|were|isn't|aren't|don't|doesn't|didn't|can't|won't)\b[^.!?…]*\?["')\s]*$/i;
const RE_EN_PLURAL = /\b(guys|girls|ladies|gentlemen|all|everyone|everybody|both|two|three|four|team|boys|folks|kids|people|parents|family|y'all|yall|together|each other|bitches|assholes|idiots|fellas|lovebirds|children|students|company|firm|ma'?am|sir|themselves|yourselves|group|crew|friends|sisters|brothers|lads|bastards|cowards|warriors|soldiers|hunters)\b/i;

const IRREGULAR = [
  ["мог", "могла"], ["смог", "смогла"], ["помог", "помогла"], ["шёл", "шла"], ["шел", "шла"], ["пошёл", "пошла"], ["пошел", "пошла"],
  ["пришёл", "пришла"], ["пришел", "пришла"], ["ушёл", "ушла"], ["ушел", "ушла"], ["нашёл", "нашла"], ["нашел", "нашла"], ["зашёл", "зашла"],
  ["вышел", "вышла"], ["подошёл", "подошла"], ["дошёл", "дошла"], ["прошёл", "прошла"], ["перешёл", "перешла"], ["принёс", "принесла"],
  ["привёз", "привезла"], ["спас", "спасла"], ["лёг", "легла"], ["привык", "привыкла"], ["замёрз", "замёрзла"], ["промок", "промокла"],
  ["должен", "должна"], ["рад", "рада"], ["готов", "готова"], ["согласен", "согласна"], ["уверен", "уверена"], ["сам", "сама"], ["прав", "права"],
  ["виноват", "виновата"], ["знаком", "знакома"], ["занят", "занята"], ["жив", "жива"], ["голоден", "голодна"], ["способен", "способна"],
  ["обязан", "обязана"], ["благодарен", "благодарна"], ["пьян", "пьяна"], ["здоров", "здорова"], ["болен", "больна"],
];
// Похожи на прошедшее время, но это другие слова.
const NOT_FORMS = new Set(["стол", "пол", "гол", "зал", "бал", "скала", "школа", "сила", "зла", "зло", "мила", "села", "дела", "тела", "металл", "футбол", "мил", "цел", "цела", "тёпл", "светл", "стала-то", "угол", "узел", "осёл", "козёл", "пила", "пил", "план", "член", "обмен", "ген", "бел", "смола", "канал", "финал", "материал", "персонал", "сериал", "журнал", "сигнал", "арсенал", "потенциал", "идеал", "нал", "вал", "кал", "мала", "мал", "ствол", "ствола", "правил", "правила", "подвал", "подвала", "запал", "провал", "провала", "развал", "квартал", "перевал", "интервал", "обвал", "завал", "привал", "навал", "похвал", "похвала", "вена", "цена", "сцена", "стена", "измена", "смена", "пена", "жена"]);

function collectForms(texts) {
  const seen = new Map();
  for (const t of texts) for (const w of t.toLowerCase().match(/[а-яё]+/g) || []) seen.set(w, (seen.get(w) || 0) + 1);
  const forms = new Map();
  const pair = (m, f) => {
    if (NOT_FORMS.has(m) || NOT_FORMS.has(f)) return;
    forms.set(m, { g: "M", other: f });
    forms.set(f, { g: "F", other: m });
  };
  for (const w of seen.keys()) {
    if (w.length < 4) continue;
    if (/[аеёиоуыэюя]л$/.test(w) && seen.has(`${w}а`)) pair(w, `${w}а`);
    else if (/(?:[тлчнр]ив|[аяе]н)$/.test(w) && w.length >= 6 && !NOT_FORMS.has(w)) {
      for (const f of [`${w}а`, `${w.slice(0, -2)}на`]) if (f !== w && w.length >= 6 && seen.has(f) && !forms.has(w)) {
        forms.set(w, { g: "M", other: f, weak: true });
        if (!forms.has(f)) forms.set(f, { g: "F", other: w, weak: true });
      }
    }
    else if (w.endsWith("лся") && seen.has(`${w.slice(0, -2)}ась`)) pair(w, `${w.slice(0, -2)}ась`);
  }
  for (const [m, f] of [["был", "была"], ["дал", "дала"], ["взял", "взяла"], ["ел", "ела"], ["жил", "жила"], ["ждал", "ждала"], ["знал", "знала"], ...IRREGULAR]) pair(m, f);
  return forms;
}

const plain = (s) => String(s || "").replace(/\{[^{}]*\}/g, "").replace(/\*[^*]{1,60}\*/g, " ");
const cleanRu = (s) => plain(s).replace(/«[^»]*»/g, " ").replace(/"[^"]*"/g, " ");
const clauses = (s) => s.split(/[.!?…,;:—–()\n"«»]+/).map((c) => c.trim()).filter(Boolean);
const tokens = (c) => c.toLowerCase().match(/\[[^\]]*\]|[а-яёa-z]+(?:-[а-яёa-z]+)*/g) || [];

// Слова, после которых подлежащее уже не «я» / «ты».
const BARRIER = new Set(["он", "она", "оно", "они", "мы", "вы", "кто", "что", "который", "которая", "которое", "чтобы", "если", "как", "когда", "где", "пока", "и", "а", "но", "или", "это", "ли", "никто", "кое-кто", "кто-то"]);
const SKIP_HEAD = new Set(["не", "ни", "уже", "тоже", "просто", "только", "ещё", "еще", "и", "а", "но", "да", "ну", "вот", "всё", "все", "так", "правда", "реально", "чуть", "почти", "едва", "наконец", "наконец-то", "даже", "типа", "сто", "вообще", "давно", "всегда", "никогда", "хотя", "то"]);

const PREPOSITION = new Set(["с", "со", "от", "до", "для", "из", "без", "у", "на", "в", "во", "к", "о", "об", "по", "за", "под", "над"]);

/** Форма рода, согласованная с местоимением `pron` внутри одной части предложения. */
function formsNear(toks, pron, forms) {
  const out = [];
  const other = pron === "я" ? "ты" : "я";
  for (let i = 0; i < toks.length; i++) {
    if (toks[i] !== pron) continue;
    for (let j = i + 1; j < toks.length && j <= i + 6; j++) {
      if (BARRIER.has(toks[j]) || toks[j] === other || toks[j].startsWith("[")) break;
      const hit = PREPOSITION.has(toks[j - 1]) || toks[j - 1] === "самого" ? null : forms.get(toks[j]);
      if (hit && toks[j - 1] === "ни") break;
      if (hit?.weak && j > i + 2) continue;
      if (hit) {
        out.push({ w: toks[j], ...hit });
        break;
      }
    }
    const before = forms.get(toks[i - 1]);
    if (before && !out.length && (i === 1 || toks[i - 2] === "не")) out.push({ w: toks[i - 1], ...before });
  }
  return out;
}

/** «Не думал, что…»: сказано о себе без «я». */
function formsImplied(ru, en, forms) {
  if (!/\bI\b|\bI'/.test(en) || /\b(he|she|him|her|it|who|you|your|they|we|that|this|there|my|someone|one)\b/i.test(en)) return [];
  const out = [];
  for (const c of clauses(ru)) {
    const t = tokens(c);
    if (["я", "ты", "у", "мне", "сама", "сам"].some((x) => t.includes(x))) continue;
    let i = 0;
    while (i < t.length && SKIP_HEAD.has(t[i])) i++;
    const hit = forms.get(t[i]);
    if (hit?.weak) continue;
    if (hit && !t.slice(i + 1, i + 3).some((x) => BARRIER.has(x) && !["что", "как", "и", "а", "но", "если", "когда", "чтобы", "где"].includes(x))) out.push({ w: t[i], ...hit });
  }
  return out;
}

/** Короткие ответы без местоимения: «Рад, что…», «Ты уверен?» ← «Sure?» */
const SHORT = new Map([["рад", "рада"], ["уверен", "уверена"], ["готов", "готова"], ["согласен", "согласна"], ["прав", "права"]].flatMap(([m, f]) => [[m, { g: "M", other: f }], [f, { g: "F", other: m }]]));
const RE_SELF_SHORT = /^\W*(?:\w+,? )?(?:so |just |real(?:ly)? |always )?(?:glad|happy|agreed|excited|ready when|sorry|nice to)\b/i;
const RE_YOU_SHORT = /(?:^|[.!?…,] *)(?:you |are you |you're )?(?:sure|ready|right|positive|certain)\b[^.!?]{0,30}\?/i;
function formsShort(ru, en, side) {
  if (!(side === "я" ? RE_SELF_SHORT : RE_YOU_SHORT).test(en)) return [];
  return clauses(ru).flatMap((c) => {
    const t = tokens(c);
    while (t.length && (SKIP_HEAD.has(t[0]) || t[0] === side)) t.shift();
    const hit = SHORT.get(t[0]);
    return hit ? [{ w: t[0], ...hit }] : [];
  }).slice(0, 1);
}

const RE_SHORT_PLURAL = new Set(["готовы", "правы", "уверены", "рады", "должны", "согласны", "заняты", "знакомы", "свободны", "пьяны", "живы", "голодны", "уважительны", "способны", "обязаны", "виноваты", "были", "могли", "хотели", "сами"]);
/** «ты схватываете», «ты готовы» */
function brokenTy(ru) {
  for (const c of clauses(ru)) {
    const t = tokens(c);
    for (let i = t.indexOf("ты"); i >= 0 && i < t.length; i = t.length) {
      for (let j = i + 1; j < t.length && j <= i + 4; j++) {
        if (BARRIER.has(t[j]) || t[j] === "я" || t[j] === "с" || t[j] === "со") break;
        if (RE_SHORT_PLURAL.has(t[j]) || /[аеиуюя](?:ете|ёте|ите)$|(?:[жшчщлнрдтвбмпс][ие]те|йте)$/.test(t[j]) && !/(?:свете|ответе|совете|билете|комитете|университете|предмете|портрете|интернете|туалете|кабинете|буфете|секрете|планете|букете|бюджете|сюжете|пакете|диете|газете|ракете|конфете|монете|анкете|элите|визите|лимите|кредите|орбите|защите|свите)$/.test(t[j])) return t[j];
        if (/(?:ешь|ёшь|ишь)(?:ся)?$/.test(t[j]) || /л[аи]?(?:сь|ся)?$/.test(t[j])) break;
      }
    }
  }
  return "";
}

const RE_EN_SPEECH = /\b(?:I|me|my|you|your|we|us|our|let's)\b|'/i;
/** «Игнорируйте это» вместо «Не обращать внимания». */
function orderInMenu(en, ru) {
  if (RE_EN_SPEECH.test(en) || /^\W*(?:maybe|a|an|the|press|lead)\b/i.test(en)) return "";
  const m = ru.match(/^[^а-яё]*(?:не )?([а-яё]+)/iu);
  const w = (m?.[1] || "").toLowerCase();
  if (/(?:[аеиоуюя]й|ь|[жшчщлнрдтвбмпсзк]и)те(?:сь)?$/.test(w)) return w;
  if (/^(?:[а-яё]+(?:ай|яй|уй|юй)(?:ся)?|скажи|спроси|попроси|иди|уйди|возьми|покажи|помоги|найди|посмотри|смотри|говори|пни|ударь|поставь|оставь|останься|останови|подожди|поцелуй|обними|расскажи|извини|прости|держи|войди|выйди|веди|приди|позвони)$/.test(w) && !/^(?:чай|случай|урожай|край|май|попугай|трамвай|обычай|знай)$/.test(w)) return w;
  return "";
}

const opposite = (g) => (g === "M" ? "F" : "M");

/** Пол героев по большинству их собственных слов о себе. */
function learnGenders(rows, forms) {
  const tally = new Map();
  for (const r of rows) {
    if (!r.w) continue;
    for (const c of clauses(cleanRu(r.ru))) {
      for (const f of formsNear(tokens(c), "я", forms)) {
        const t = tally.get(r.w) || { M: 0, F: 0 };
        t[f.g]++;
        tally.set(r.w, t);
      }
    }
  }
  const out = new Map();
  for (const [w, t] of tally) {
    const n = t.M + t.F;
    // Google по умолчанию пишет в мужском роде, поэтому для «M» нужно больше подтверждений.
    if (n >= 2 && t.F / n >= 0.8) out.set(w, "F");
    else if (n >= 4 && t.M / n >= 0.95) out.set(w, "M");
  }
  return out;
}

/** Собеседник: названный в реплике или единственный второй голос рядом. */
function learnListeners(rows, nameOf) {
  return rows.map((r, i) => {
    if (!r.w || r.th) return null;
    const other = (dir) => {
      for (let k = 1; k <= 6; k++) {
        const x = rows[i + dir * k];
        if (!x || x.s !== r.s || x.f !== r.f) return null;
        if (x.w && !x.th && x.w !== r.w) return x.w;
      }
      return null;
    };
    const before = other(-1);
    const after = other(1);
    const only = before && after ? (before === after ? before : null) : before || after;
    if (!only) return null;
    const called = nameOf(r.t);
    return called && called !== only ? null : only;
  });
}

function distance(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i]);
  for (let j = 0; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
}

const stem = (w) => w.replace(/(?:ами|ями|ой|ей|ом|ем|ою|ам|ям|ах|ях|ов|ев|[аяоеуюыий])$/u, "");

/** Как в переводе пишется каждое английское имя: самая частая основа. */
function learnNames(rows) {
  const speakers = new Set(rows.flatMap((r) => (r.w || "").split(/\s+/)).filter((w) => /^[A-Z][a-zë]{2,}$/.test(w)));
  const total = new Map();
  for (const r of rows) for (const w of new Set((plain(r.ru).match(/(?<![а-яё-])[А-ЯЁ][а-яё]{2,}/g) || []).map(stem))) total.set(w, (total.get(w) || 0) + 1);
  const out = new Map();
  for (const n of speakers) {
    const re = new RegExp(`\\b${n}\\b`);
    const c = new Map();
    let seen = 0;
    for (const r of rows) {
      if (!re.test(r.t)) continue;
      seen++;
      for (const w of new Set((plain(r.ru).match(/(?<![а-яё-])[А-ЯЁ][а-яё]{2,}/g) || []).map(stem))) c.set(w, (c.get(w) || 0) + 1);
    }
    const best = [...c].sort((a, b) => b[1] * (b[1] / total.get(b[0])) - a[1] * (a[1] / total.get(a[0])))[0];
    if (best && best[1] >= 4 && best[1] / seen >= 0.4 && best[1] / total.get(best[0]) >= 0.4) out.set(n, best[0]);
  }
  return out;
}

const CALQUES = [
  ["близкий вызов"], ["возьм[её]м это отсюда"], ["больш(?:ое|ая) дело", /big deal/i], ["в серь[её]зном режиме"], ["я в порядке с", /okay with|ok with|fine with/i],
  ["имеет смысл", /makes? sense/i], ["делает смысл"], ["не имеет (?:никакого )?смысла", /make(?:s)? (?:any |no )?sense/i], ["в конце дня", /at the end of the day/i],
  ["вы, ребята", /you guys/i], ["брать (?:свое|своё|тво[её]) время", /take your time/i], ["иметь это в виду"], ["хорош(?:ая|ей) работ(?:а|ы)[.!,]", /good job/i],
  ["позволь(?:те)? мне", /let me/i], ["я имею в виду", /^\W*I mean/i], ["чертовски"], ["ч[её]рт возьми, (?:да|нет)"], ["это вс[её], что я", /all I/i],
  ["прохладный[.!,]", /\bcool\b/i], ["святое дерьмо"], ["сын суки"], ["для протокола", /for the record/i], ["в порядке вещей"],
  ["это то, что (?:это|оно) есть"], ["дай(?:те)? мне знать", /let me know/i], ["полностью", /^\W*totally\W*$/i],
  ["на одной странице", /same page/i], ["ломает? (?:мне|тебе) сердце"], ["звучит как план", /sounds like a plan/i], ["не в первый раз", /not .* first rodeo/i], ["сказал(?:а)? никто никогда"],
].map(([ru, en]) => ({ ru: new RegExp(`(?<![${L}])(?:${ru})(?![${L}])`, "iu"), en }));

const NUM_WORDS = /\b(hundred|thousand|million|billion|grand|k|dozen|am|pm|a\.m|p\.m|inch|foot|feet|mile|pounds?|lbs?|gallon|yards?|ounce|fahrenheit|degrees)\b|\d[km]\b|\$|%/i;

/** Имя в именительном падеже: самая частая запись основы. */
function nominatives(names, rows) {
  const c = new Map();
  for (const r of rows) for (const w of plain(r.ru).match(/(?<![а-яё-])[А-ЯЁ][а-яё]{2,}/g) || []) c.set(w, (c.get(w) || 0) + 1);
  return new Map([...names].map(([en, st]) => [en, [...c].filter(([w]) => stem(w) === st).sort((a, b) => b[1] - a[1])[0]?.[0] || st]));
}

/** «Киндра сказал» */
function formsAbout(ru, who, forms) {
  for (const c of clauses(ru)) {
    const t = c.match(/\[[^\]]*\]|[А-ЯЁа-яё]+(?:-[а-яё]+)*/g) || [];
    for (let i = 0; i < t.length; i++) {
      const g = who.get(t[i]);
      // «сосед Джун написал»: перед именем другое слово, скорее всего речь о нём.
      if (!g || (t[i - 1] && !/^(?:что|если|когда|как|хотя|но|а|да|ага|думаю|потому|где|пока|раз|наверное|может|кажется|это|зачем|почему|ну|чёрт|блин|вот|уверена?|знаю)$/i.test(t[i - 1]) && !/^[А-ЯЁ]/.test(t[i - 1]))) continue;
      for (let j = i + 1; j < t.length && j <= i + 3; j++) {
        const w = t[j].toLowerCase();
        if (BARRIER.has(w) || w === "я" || w === "ты" || PREPOSITION.has(w) || /^[А-ЯЁ[]/.test(t[j])) break;
        const hit = forms.get(w);
        if (hit && !hit.weak) {
          if (hit.g !== g) return { who: t[i], w, ...hit };
          break;
        }
      }
    }
  }
  return null;
}

/**
 * @param rows [{c,n,f,s,w,t,ru,k,th}] по порядку сценария.
 * @param learnFrom реплики той же игры, по которым узнаём пол героев и имена.
 * @param known пол героев из паспорта: он важнее выведенного из текста.
 * @param moreText переводы других игр: нужны только формы слов.
 */
export function checkRows(rows, learnFrom = rows, moreText = [], known = new Map(), fixes = {}) {
  const terms = learnTerms(learnFrom, fixes);
  const forms = collectForms([...learnFrom, ...moreText].map((r) => plain(r.ru)));
  const genders = new Map([...learnGenders(learnFrom, forms), ...known]);
  const names = learnNames(learnFrom);
  const who = new Map([...nominatives(names, learnFrom)].filter(([en]) => genders.has(en)).map(([en, ru]) => [ru, genders.get(en)]));
  const heroes = [...new Set(rows.map((r) => r.w).filter(Boolean))];
  const single = heroes.filter((w) => /^[A-Z][a-zë]{2,}$/.test(w));
  const main = [...learnFrom.reduce((m, r) => m.set(r.w, (m.get(r.w) || 0) + (r.w ? 1 : 0)), new Map())].sort((a, b) => b[1] - a[1])[0]?.[0];
  const nameOf = (t) => (/\[name\]/.test(t) ? main : single.find((w) => new RegExp(`(?:^|[,.!?] ?)${w}(?=[,.!?])`).test(plain(t))) || null);
  const listeners = learnListeners(rows, nameOf);
  const out = [];
  const add = (i, code, hint = "") => out.push({ i, code, hint });

  // Обращение: сколько раз герой сказал «ты» и «вы» этому собеседнику в этой сцене.
  const addr = new Map();
  const formOf = (r) => {
    const t = cleanRu(r.ru);
    const ty = RE_TY.test(t);
    const vy = RE_VY.test(t);
    return ty === vy ? "" : ty ? "ты" : "вы";
  };
  rows.forEach((r, i) => {
    const f = listeners[i] && !manyPeople(r.t, cleanRu(r.ru)) ? formOf(r) : "";
    if (!f) return;
    const k = `${r.f}|${r.s}|${r.w}|${listeners[i]}`;
    const a = addr.get(k) || { ты: 0, вы: 0 };
    a[f]++;
    addr.set(k, a);
  });

  const counts = new Map();
  for (const r of learnFrom) for (const w of plain(r.ru).match(/(?<![а-яё-])[А-ЯЁ][а-яё]{2,}/g) || []) counts.set(stem(w), (counts.get(stem(w)) || 0) + 1);

  rows.forEach((r, i) => {
    const en = plain(r.t);
    const ru = plain(r.ru);
    if (!ru.trim()) return;
    const talk = cleanRu(r.ru);
    const g = genders.get(r.w);
    if (g && !RE_QUOTED.test(r.t)) {
      const hits = clauses(talk).flatMap((c) => formsNear(tokens(c), "я", forms)).concat(formsImplied(talk, en, forms), formsShort(talk, en, "я"));
      const bad = hits.find((h) => h.g === opposite(g));
      if (bad) add(i, "gender_i", `${bad.w} → ${bad.other}`);
    }
    const lis = listeners[i];
    const lg = lis && genders.get(lis);
    if (lg) {
      const bad = clauses(talk).flatMap((c) => formsNear(tokens(c), "ты", forms)).concat(formsShort(talk, en, "ты")).find((h) => h.g === opposite(lg));
      if (bad) add(i, "gender_you", `${lis}: ${bad.w} → ${bad.other}`);
    }
    const about = r.k === "menu" ? null : formsAbout(talk, who, forms);
    if (about) add(i, "gender_they", `${about.who} ${about.w} → ${about.other}`);
    const broken = brokenTy(talk);
    if (broken) add(i, "agree", broken);
    const order = r.k === "menu" && orderInMenu(en, ru);
    if (order) add(i, "menu", order);
    if (RE_TY.test(talk) && RE_VY.test(talk) && !manyPeople(en, talk)) add(i, "mix");
    if (lis && /\byou/i.test(en) && !manyPeople(en, talk)) {
      const f = formOf(r);
      const a = addr.get(`${r.f}|${r.s}|${r.w}|${lis}`);
      if (f && a) {
        const o = f === "ты" ? "вы" : "ты";
        if (a[o] >= 3 && a[o] >= a[f] * 4) add(i, "address", `${r.w} → ${lis}: обычно «${o}»`);
      }
    }
    for (const [n, st] of names) {
      if (!new RegExp(`\\b${n}\\b`).test(en)) continue;
      const words = ru.match(/(?<![а-яё-])[А-ЯЁ][а-яё]{2,}/g) || [];
      if (words.some((w) => stem(w) === st || w.startsWith(st))) continue;
      const near = words.find((w) => stem(w).length >= 3 && distance(stem(w), st) <= (st.length >= 5 ? 2 : 1) && (counts.get(stem(w)) || 0) <= 5);
      if (near) add(i, "name", `${near}: везде «${st}…»`);
    }
    const digits = (s) => (s.replace(/(\d)[ , ](?=\d{3}(?!\d))/g, "$1").match(/\d+(?:[.,]\d+)?/g) || []).map((x) => x.replace(",", "."));
    const dr = digits(ru.replace(/\[[^\]]*\]/g, ""));
    // 11:50PM → 23:50
    const de = digits(en.replace(/\[[^\]]*\]/g, "").replace(/(\d{1,2})(:\d\d)?\s*(AM|PM)\b/gi, (_, h, m, ap) => (Number(h) % 12) + (ap.toUpperCase() === "PM" ? 12 : 0) + (m || "")));
    if (de.length && dr.length && !NUM_WORDS.test(en)) {
      const extra = dr.find((d) => !de.includes(d));
      const lost = de.find((d) => !dr.includes(d));
      if (extra && lost) add(i, "number", `${lost} → ${extra}`);
    }
    for (const c of CALQUES) if (c.ru.test(ru) && (!c.en || c.en.test(en))) {
      add(i, "calque", (ru.match(c.ru) || [""])[0]);
      break;
    }
    if (RE_EN_QUESTION.test(en) && !/\?/.test(ru) && !/you know\?/i.test(en) && en.length > 12) add(i, "question");
    const loud = (s, re) => (s.replace(/\[[^\]]*\]/g, "").match(re) || []).length;
    if (loud(en, /\b[A-Z]{4,}\b/g) >= 2 && !/[А-ЯЁ]{3,}/.test(ru) && !/[A-Z]{4,}/.test(ru)) add(i, "caps");
    if (marks(r.t) !== marks(r.ru)) add(i, "tags");
    const left = englishLeft(en, ru);
    if (left) add(i, "english", left);
    const ratio = letters(ru) / Math.max(1, letters(en));
    if (letters(en) >= 25 && (ratio < 0.45 || ratio > 1.9)) add(i, "length", `${Math.round(ratio * 100)}% от оригинала`);
    const term = wrongTerm(en, ru, terms);
    if (term) add(i, "term", term);
    const p = rows[i - 1];
    if (p && p.s === r.s && p.w === r.w && r.k !== "menu" && p.ru === r.ru && p.t !== r.t && ru.trim().length >= 12) add(i, "dup", p.t);
    const twice = ru.match(/(?<![а-яё-])([а-яё]{2,}) \1(?![а-яё-])/iu);
    const mixed = ru.match(/[а-яё][a-z]|[a-z][а-яё]/iu);
    const EN_TWICE = /\b(\w+)[ ,.!-]+\1\b/i;
    if (twice && !EN_TWICE.test(en) && !/^(?:да|нет|ха|хо|хе|очень|еле|чуть|так|ну|все|вот|едва|только|совсем)$/i.test(twice[1])) add(i, "typo", twice[0]);
    else if (mixed) add(i, "typo", mixed[0]);
    else if (/\S {2,}\S| [,.!?;](?![.,\d])/.test(String(r.ru).replace(/\{[^{}]*\}/g, "")) && !/\S {2,}\S| [,.!?;]/.test(String(r.t).replace(/\{[^{}]*\}/g, ""))) add(i, "typo", "пробел");
  });
  return { found: out, genders, names };
}

/** Теги и переменные по порядку не важны, важен набор. Паузы {w} и {nw} тоже считаются. */
const marks = (s) => (String(s).match(/\{[^{}]*\}|\[[^[\]]*\]/g) || []).sort().join("");
const letters = (s) => (s.replace(/\[[^\]]*\]/g, "").match(/\p{L}/gu) || []).length;

/** Обычные английские слова строчными буквами: названия и сокращения не считаются. */
function englishLeft(en, ru) {
  const words = ru.replace(/\[[^\]]*\]|https?:\S+|\S+@\S+|\S+\.(?:com|net|org|gg)\S*/g, " ").match(/(?<![\p{L}\d.'-])[a-z]{3,}(?![\p{L}\d'-])/gu) || [];
  const same = words.filter((w) => new RegExp(`\\b${w}\\b`, "i").test(en));
  return same.length >= 2 || (same.length === 1 && !/[а-яё]/i.test(ru)) ? same.slice(0, 3).join(" ") : "";
}

/** Термины из паспорта: неверные формы, которые программа уже знает, и общий перевод названия по всей игре. */
function wrongTerm(en, ru, terms) {
  for (const { re, capital, bad, stems } of terms) {
    if (!re.test(en)) continue;
    // «darkness» строчными — просто темнота, а «Darkness» — имя.
    const wrong = bad.find((x) => word(x.from, "u").test(ru) && (x.from.toLowerCase() !== x.to.toLowerCase() || capital.test(en)));
    if (wrong) return `${wrong.from} → ${wrong.to}`;
    if (stems && !stems.some((s) => ru.toLowerCase().includes(s))) return `обычно «${stems[0]}…»`;
  }
  return "";
}

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Как название с большой буквы переводят по всей игре: основа, которая есть почти в каждой строке с ним. */
export function learnTerms(rows, fixes = {}) {
  const out = Object.entries(fixes).map(([en, t]) => ({ re: new RegExp(`\\b${esc(en)}s?\\b`, "i"), capital: new RegExp(`\\b${esc(en[0].toUpperCase() + en.slice(1))}`), bad: (t.fix || []).map(([from, to]) => ({ from, to })) })).filter((t) => t.bad.length > 0);
  const people = new Set(rows.flatMap((r) => r.w.split(/\W+/)));
  const seen = new Map();
  for (const r of rows) {
    const en = plain(r.t);
    if (seen.has(en)) continue;
    const found = new Set([...en.matchAll(/(?<=[a-z,] )(?!I\b)[A-Z][a-z]{3,}(?: (?:of (?:the )?)?[A-Z][a-z]{2,})*/g)].map((m) => m[0]));
    seen.set(en, { ru: plain(r.ru).toLowerCase(), found });
  }
  const lines = new Map();
  for (const { ru, found } of seen.values()) for (const t of found) lines.set(t, [...(lines.get(t) || []), ru]);
  const all = [...seen.values()].map((x) => x.ru);
  for (const [term, list] of lines) {
    // Героя можно назвать «он», поэтому имена проверяет правило name.
    if (list.length < 5 || people.has(term.split(" ")[0])) continue;
    const count = new Map();
    for (const ru of list) for (const s of new Set((ru.match(/[а-яё]{4,}/g) || []).map((w) => w.slice(0, w.length <= 5 ? w.length - 1 : w.length - 2)))) count.set(s, (count.get(s) || 0) + 1);
    // Основа должна быть у этого названия, а не в каждой второй строке игры.
    const best = [...count].filter(([s, n]) => n >= list.length * 0.8 && all.filter((x) => x.includes(s)).length <= n * 3).sort((a, b) => b[1] - a[1] || b[0].length - a[0].length)[0];
    if (best) out.push({ re: new RegExp(`(?<=[a-z,] )${esc(term)}\\b`), bad: [], stems: [best[0]] });
  }
  return out;
}

/** Все реплики черновика прямо из папки игры: сценарий и перевод, который видит игрок. */
export function loadGameRows(root) {
  const read = (name) => JSON.parse(fs.readFileSync(path.join(root, "game", `zz_pd_translate.${name}.json`), "utf8"));
  const ru = read("ru");
  return read("strings").script.filter((e) => !e.x).map((e) => ({ c: path.basename(e.f).replace(/\.rpyc?$/, ""), n: e.l, f: e.f, s: e.s, w: (e.w || "").replace(/\{[^}]*\}/g, "").trim(), k: e.k, th: e.th || /^\W*\(.*\)\W*$/.test(e.t), t: e.t, ru: ru[e.t] || "" }));
}

/** Термины паспорта с готовыми парами форм: tl-work/ИГРА/terms.json */
export function loadTerms(game) {
  const file = path.join(TL_WORK_ROOT, game, "terms.json");
  return game && fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {};
}

/** Пол героев из паспорта: «**Cassie / Cassandra → Кэсси** (`cas`, **F**)». */
export function passportGenders(game) {
  const file = path.join(TL_WORK_ROOT, game, "passport.md");
  const out = new Map();
  if (!fs.existsSync(file)) return out;
  for (const m of fs.readFileSync(file, "utf8").matchAll(/\*\*([^*→]+?) → [^*]+\*\*[^()*\n]{0,40}\(([^()]*)\)/g)) {
    const g = m[2].match(/(?:^|[\s*,])([FM])(?=$|[\s*,;)])/)?.[1];
    if (g) for (const name of m[1].split(/\/|, /)) out.set(name.replace(/\([^)]*\)/g, "").trim(), g);
  }
  // В сценарии часто только имя: «Amrit Swain» → «Amrit».
  for (const [name, g] of [...out]) {
    const first = name.match(/^([A-Z][a-zë]{2,}) [A-Z]/)?.[1];
    if (first && !out.has(first) && !/^(?:Aunt|Uncle|Mayor|Rival|Doctor|Miss|Mister|Major|Officer|Naughty|Honest|Drunk)$/.test(first)) out.set(first, g);
  }
  return out;
}

/** Принятые реплики всех игр, кроме `except`. */
export function loadOtherGames(except = "") {
  if (!fs.existsSync(TL_WORK_ROOT)) return [];
  return fs
    .readdirSync(TL_WORK_ROOT, { withFileTypes: true })
    .filter((d) => d.isDirectory() && d.name !== except && fs.existsSync(path.join(TL_WORK_ROOT, d.name, "chunks")))
    .flatMap((d) => loadRows(d.name));
}

/** `draft` — черновик Google вместо правок, `fill` — правка, а где её ещё нет, черновик. */
export function loadRows(game, { draft = false, fill = false } = {}) {
  const dir = path.join(TL_WORK_ROOT, game, "chunks");
  const rows = [];
  for (const file of fs.readdirSync(dir).filter((f) => f.endsWith(".meta.json")).sort()) {
    const c = file.slice(0, 4);
    const outPath = path.join(dir, `${c}.out.jsonl`);
    const done = new Map();
    if (fs.existsSync(outPath)) for (const line of fs.readFileSync(outPath, "utf8").split(/\r?\n/)) if (line.trim()) {
      try {
        const o = JSON.parse(line);
        done.set(o.n, o);
      } catch { /* битую строку покажет tl-edit check */ }
    }
    for (const r of JSON.parse(fs.readFileSync(path.join(dir, file), "utf8")).rows) {
      const o = done.get(r.n);
      if (!o && !draft && !fill) continue;
      rows.push({ c, n: r.n, f: r.f, s: r.s, w: (r.w || "").replace(/\{[^}]*\}/g, "").trim(), k: r.k, th: r.th || /^\W*\(.*\)\W*$/.test(r.t), t: r.t, ru: (!draft && o?.ru) || r.ru_now || "" });
    }
  }
  return rows;
}

function main(argv) {
  const game = argv.find((a) => !a.startsWith("--"));
  const opt = Object.fromEntries(argv.filter((a) => a.startsWith("--")).map((a) => a.slice(2).split("=")));
  if (!game) throw new Error("Укажите игру: node scripts/tl-check.mjs ARTEMIS");
  // Папка игры вместо имени: проверить весь черновик, который видит игрок.
  const whole = fs.existsSync(path.join(game, "game", "zz_pd_translate.ru.json"));
  const rows = whole ? loadGameRows(game) : loadRows(game, { draft: "draft" in opt });
  const work = whole ? fs.readdirSync(TL_WORK_ROOT).find((d) => path.basename(game).toLowerCase().startsWith(d.toLowerCase())) || "" : game;
  const { found, genders } = checkRows(rows, "draft" in opt ? loadRows(work, { fill: true }) : rows, loadOtherGames(work), passportGenders(work), loadTerms(work));
  const codes = opt.code ? opt.code.split(",") : null;
  const [from, to] = (opt.chunk || "0000-9999").split("-");
  const show = found.filter((x) => (!codes || codes.includes(x.code)) && (whole || (rows[x.i].c >= from && rows[x.i].c <= (to || from))));
  const tally = {};
  for (const x of show) tally[x.code] = (tally[x.code] || 0) + 1;
  console.log(`Реплик: ${rows.length}. Подозрительных: ${new Set(show.map((x) => x.i)).size}`);
  for (const [k, v] of Object.entries(tally).sort((a, b) => b[1] - a[1])) console.log(`  ${k} ${v} — ${CODES[k]}`);
  if ("genders" in opt) console.log([...genders].map(([w, g]) => `${w}=${g}`).join(", "));
  for (const x of show.slice(0, Number(opt.limit ?? 40))) {
    const r = rows[x.i];
    console.log(`${r.c}/${r.n} [${x.code}${x.hint ? `: ${x.hint}` : ""}] ${r.w || r.k}\n    ${plain(r.t)}\n    ${plain(r.ru)}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main(process.argv.slice(2));
