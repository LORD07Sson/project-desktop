//! Правила, выученные из принятых правок редактора (план 10).
//!
//! Последний шаг обработки черновика Google. К ручным правкам и правкам редактора не
//! применяется: они не проходят через `polish_line_full`. Каждое правило сверено с готовыми
//! переводами и повторный проход ничего не меняет.

#[derive(Clone, Debug, PartialEq)]
enum Tok {
    /// Слово из букв и дефисов внутри него.
    Word(String),
    /// Всё остальное: знаки, пробелы, теги `{..}` и переменные `[..]` целиком.
    Other(String),
}

impl Tok {
    fn as_str(&self) -> &str {
        match self {
            Tok::Word(s) | Tok::Other(s) => s,
        }
    }
}

/// Делит строку на слова, знаки и теги. Склейка кусков даёт исходную строку.
fn tokenize(s: &str) -> Vec<Tok> {
    let chars: Vec<char> = s.chars().collect();
    let mut out = Vec::new();
    let mut i = 0;
    while i < chars.len() {
        let c = chars[i];
        let start = i;
        let close = match c {
            '{' => Some('}'),
            '[' => Some(']'),
            _ => None,
        };
        if let Some(end) = close {
            if let Some(off) = chars[i..].iter().position(|&x| x == end) {
                i += off + 1;
                out.push(Tok::Other(chars[start..i].iter().collect()));
                continue;
            }
        }
        if c.is_alphabetic() {
            while i < chars.len()
                && (chars[i].is_alphabetic()
                    || (matches!(chars[i], '-' | '\'' | '’')
                        && chars.get(i + 1).is_some_and(|n| n.is_alphabetic())))
            {
                i += 1;
            }
            out.push(Tok::Word(chars[start..i].iter().collect()));
            continue;
        }
        i += 1;
        out.push(Tok::Other(c.to_string()));
    }
    out
}

fn join(toks: &[Tok]) -> String {
    toks.iter().map(Tok::as_str).collect()
}

fn capitalize(s: &str) -> String {
    let mut it = s.chars();
    match it.next() {
        Some(f) => f.to_uppercase().chain(it).collect(),
        None => String::new(),
    }
}

/// Переносит регистр исходного слова: КАПС, Первая заглавная или строчные.
fn with_case(src: &str, repl: &str) -> String {
    let letters: Vec<char> = src.chars().filter(|c| c.is_alphabetic()).collect();
    if letters.len() > 1 && letters.iter().all(|c| c.is_uppercase()) {
        repl.to_uppercase()
    } else if letters.first().is_some_and(|c| c.is_uppercase()) {
        capitalize(repl)
    } else {
        repl.to_string()
    }
}

/// Английские слова строки в нижнем регистре, без тегов и переменных.
fn en_words(orig: &str) -> Vec<String> {
    tokenize(orig)
        .into_iter()
        .filter_map(|t| match t {
            Tok::Word(w) => Some(w.to_lowercase().replace('’', "'")),
            Tok::Other(_) => None,
        })
        .collect()
}

fn has_phrase(words: &[String], phrase: &[&str]) -> bool {
    words.windows(phrase.len()).any(|w| w.iter().zip(phrase).all(|(a, b)| a == b))
}

/// Первое слово строки и знак сразу за ним.
fn first_word_with_next(toks: &[Tok]) -> Option<(usize, char)> {
    let idx = toks.iter().position(|t| matches!(t, Tok::Word(_)))?;
    let next = toks.get(idx + 1).and_then(|t| t.as_str().chars().next()).unwrap_or('\0');
    Some((idx, next))
}

/// Номер следующего слова, если между ним и `i` только пробелы.
fn next_word_idx(toks: &[Tok], i: usize) -> Option<usize> {
    let mut j = i + 1;
    while let Some(Tok::Other(s)) = toks.get(j) {
        if !s.chars().all(char::is_whitespace) {
            return None;
        }
        j += 1;
    }
    matches!(toks.get(j), Some(Tok::Word(_))).then_some(j)
}

fn word_low(toks: &[Tok], i: usize) -> String {
    toks.get(i).map(|t| t.as_str().to_lowercase()).unwrap_or_default()
}

/// «хахаха» → «ха-ха-ха», число слогов сохраняется.
fn laugh(low: &str) -> Option<String> {
    let body = low.strip_suffix('х').filter(|b| b.ends_with('а')).unwrap_or(low);
    let n = body.chars().count();
    let ok = n >= 4 && n % 2 == 0 && body.chars().enumerate().all(|(i, c)| c == if i % 2 == 0 { 'х' } else { 'а' });
    ok.then(|| vec!["ха"; n / 2].join("-"))
}

/// «аххх» → «ахх», «мммм» → «мм».
fn short_moan(low: &str) -> Option<&'static str> {
    let n = low.chars().count();
    if n >= 4 && low.starts_with('а') && low.chars().skip(1).all(|c| c == 'х') {
        return Some("ахх");
    }
    if n >= 3 && low.chars().all(|c| c == 'м') {
        return Some("мм");
    }
    None
}

fn is_moan_en(w: &str) -> bool {
    w == "hah"
        || w.starts_with("ngh")
        || (w.len() >= 2 && w.starts_with('a') && w[1..].bytes().all(|b| b == b'h'))
}

fn stage_direction(en: &str) -> Option<&'static str> {
    Some(match en {
        "sigh" | "sighs" => "вздыхает",
        "chuckle" | "chuckles" => "усмехается",
        "giggle" | "giggles" => "хихикает",
        "exhale" | "exhales" => "выдыхает",
        "inhale" | "inhales" => "вдыхает",
        "snort" | "snorts" | "scoff" | "scoffs" => "фыркает",
        "gasp" | "gasps" => "ахает",
        "ahem" => "откашливается",
        "cough" | "coughs" => "кашляет",
        "groan" | "groans" | "moan" | "moans" => "стонет",
        "grunt" | "grunts" => "кряхтит",
        "whimper" | "whimpers" => "скулит",
        "snivel" | "snivels" => "шмыгает носом",
        "sob" | "sobs" => "всхлипывает",
        "sobbing" => "рыдает",
        "yawn" | "yawns" => "зевает",
        "laugh" | "laughs" => "смеётся",
        "ugh" => "угх",
        _ => return None,
    })
}

/// Участки `*...*`: границы текста между звёздочками в байтах.
fn star_spans(s: &str) -> Vec<(usize, usize)> {
    let stars: Vec<usize> = s.match_indices('*').map(|(i, _)| i).collect();
    if stars.len() % 2 != 0 {
        return Vec::new();
    }
    stars
        .chunks(2)
        .map(|p| (p[0] + 1, p[1]))
        .filter(|&(a, b)| !s[a..b].trim().is_empty() && s[a..b].chars().count() <= 40)
        .collect()
}

/// Звук или действие в звёздочках: «*Сопля*» → «*шмыгает носом*».
fn fix_stage_directions(orig: &str, text: &str) -> String {
    let en = star_spans(orig);
    let ru = star_spans(text);
    if en.is_empty() || en.len() != ru.len() {
        return text.to_string();
    }
    let mut out = String::with_capacity(text.len());
    let mut pos = 0;
    for (&(ea, eb), &(ra, rb)) in en.iter().zip(&ru) {
        out.push_str(&text[pos..ra]);
        pos = rb;
        let cur = &text[ra..rb];
        let bare = |c: char| !c.is_alphabetic();
        let key = orig[ea..eb].trim_matches(bare).to_lowercase();
        let body = match stage_direction(&key) {
            Some(v) => {
                let tail = cur.trim_end_matches(|c: char| matches!(c, '!' | '.' | '?' | '~' | '…'));
                format!("{v}{}", &cur[tail.len()..])
            }
            None => cur.to_string(),
        };
        // КАПС и протяжные «ВВВффф» остаются как есть. Реплику без тега открывает
        // заглавная, как начало фразы. В остальных случаях строчная.
        let letters: Vec<char> = cur.chars().filter(|c| c.is_alphabetic()).collect();
        let caps = letters.len() > 1 && letters[0].is_uppercase() && letters[1].is_uppercase();
        if caps {
            out.push_str(&if body == cur { body } else { body.to_uppercase() });
        } else if text[..ra - 1].trim().is_empty() {
            let upper = cur.chars().find(|c| c.is_alphabetic()).is_some_and(|c| c.is_uppercase());
            out.push_str(&if upper { capitalize(&body) } else { body });
        } else {
            let mut it = body.chars();
            let first = it.next().map(|c| c.to_lowercase().collect::<String>()).unwrap_or_default();
            out.push_str(&first);
            out.push_str(it.as_str());
        }
    }
    out.push_str(&text[pos..]);
    out
}

/// Пункт меню — действие, а не приказ.
fn menu_choice(orig: &str) -> Option<&'static str> {
    Some(match orig.trim().to_lowercase().as_str() {
        "say nothing" => "Промолчать",
        "joke" => "Отшутиться",
        "flirt" => "Пофлиртовать",
        "tease her" => "Поддразнить её",
        "check her out" => "Оценить её",
        "cum" => "Кончить",
        "cum inside" => "Кончить внутрь",
        "cum outside" => "Кончить наружу",
        "leave" => "Уйти",
        "stay" => "Остаться",
        _ => return None,
    })
}

/// После этих слов «все» — всегда «всё».
const VSYO_NEXT: &[&str] = &[
    "ещё", "еще", "равно", "же", "это", "хорошо", "нормально", "идёт", "идет", "прошло", "будет", "было",
    "остальное", "время", "началось", "закончилось", "понятно", "готово", "получится", "получилось",
    "случилось", "изменилось", "стало", "кончено",
];

fn looks_plural(w: &str) -> bool {
    const ENDS: &[&str] = &["ют", "ят", "ут", "ат", "ли", "лись", "те", "тесь", "тся", "ые", "ие", "ых", "их", "ем", "им", "ы", "и"];
    matches!(w, "мы" | "вы" | "они" | "те" | "кто" | "такие") || ENDS.iter().any(|e| w.ends_with(e))
}

fn fix_vsyo(en: &[String], toks: &mut [Tok]) {
    let en_all = en.iter().any(|w| w == "everything")
        || [
            &["it", "all"][..],
            &["it's", "all"],
            &["that's", "all"],
            &["all", "this"],
            &["all", "that"],
            &["all", "of", "it"],
            &["all", "of", "this"],
            &["all", "of", "that"],
        ]
        .iter()
        .any(|p| has_phrase(en, p));
    let en_people = en.iter().any(|w| matches!(w.as_str(), "everyone" | "everybody" | "everyone's" | "everybody's" | "them" | "y'all"))
        || [&["you", "all"][..], &["we", "all"], &["they", "all"], &["all", "of", "you"], &["all", "of", "us"], &["you", "guys"]]
            .iter()
            .any(|p| has_phrase(en, p));
    for i in 0..toks.len() {
        if word_low(toks, i) != "все" {
            continue;
        }
        let next = next_word_idx(toks, i);
        let next_low = next.map(|j| word_low(toks, j)).unwrap_or_default();
        let after = next.and_then(|j| next_word_idx(toks, j)).map(|j| word_low(toks, j)).unwrap_or_default();
        // «все хорошо знают»: речь о людях.
        let people_verb = matches!(next_low.as_str(), "хорошо" | "нормально" | "это" | "время") && looks_plural(&after);
        let fixed_next = VSYO_NEXT.contains(&next_low.as_str()) && !people_verb;
        let in_order = next_low == "в" && after == "порядке";
        let by_en = en_all && !en_people && !looks_plural(&next_low);
        if fixed_next || in_order || by_en {
            let src = toks[i].as_str().to_string();
            toks[i] = Tok::Word(with_case(&src, "всё"));
        }
    }
}

/// «о чем» → «о чём», «обо всем» → «обо всём», «насчет» → «насчёт».
/// «Не о чем беспокоиться» пишется через «е».
fn fix_yo(toks: &mut [Tok]) {
    for i in 0..toks.len() {
        let low = word_low(toks, i);
        let negated = i >= 2 && matches!(word_low(toks, i - 2).as_str(), "не" | "ни");
        let repl = match low.as_str() {
            "насчет" => Some((i, "насчёт")),
            "о" | "об" | "в" | "на" | "обо" | "во" | "при" => next_word_idx(toks, i).and_then(|j| match word_low(toks, j).as_str() {
                "чем" if !negated && matches!(low.as_str(), "о" | "об" | "в" | "на") => Some((j, "чём")),
                "всем" if matches!(low.as_str(), "обо" | "во" | "при") => Some((j, "всём")),
                _ => None,
            }),
            _ => None,
        };
        if let Some((j, r)) = repl {
            let src = toks[j].as_str().to_string();
            toks[j] = Tok::Word(with_case(&src, r));
        }
    }
}

/// Оборванная на полуслове фраза: в оригинале дефис, по-русски тире.
fn fix_cut_off(orig: &str, text: &str) -> String {
    let strip = |s: &str| -> usize {
        let mut end = s.trim_end().len();
        while s[..end].ends_with('}') {
            match s[..end].rfind('{') {
                Some(p) => end = p,
                None => break,
            }
        }
        end
    };
    let en = &orig[..strip(orig)];
    let cut = en.strip_suffix('-').is_some_and(|p| p.chars().last().is_some_and(char::is_alphabetic));
    if !cut {
        return text.to_string();
    }
    let end = strip(text);
    let (head, tags) = text.split_at(end);
    let body = head.trim_end();
    let base = body.trim_end_matches(['.', '…', '-']);
    if base.len() == body.len() || !base.trim_end().chars().last().is_some_and(|c| c.is_alphabetic() || c == ']' || c == '}') {
        return text.to_string();
    }
    format!("{}—{}", base.trim_end(), tags)
}

/// Правила черновика по принятым правкам редактора. `kind` — say, menu, ui, narr.
pub(crate) fn apply_learned_ru(orig: &str, text: &str, kind: &str) -> String {
    if kind == "menu" {
        if let Some(v) = menu_choice(orig) {
            return v.to_string();
        }
    }
    if kind == "ui" || text.trim().is_empty() {
        return text.to_string();
    }
    let staged = fix_stage_directions(orig, text);
    let en = en_words(orig);
    let en_has = |w: &str| en.iter().any(|x| x == w);
    let mut toks = tokenize(&staged);

    let moaning = en.iter().any(|w| is_moan_en(w));
    for i in 0..toks.len() {
        let Tok::Word(src) = &toks[i] else { continue };
        let src = src.clone();
        let low = src.to_lowercase();
        let repl: Option<String> = if let Some(l) = laugh(&low) {
            Some(l)
        } else if let Some(m) = short_moan(&low) {
            Some(m.to_string())
        } else {
            match low.as_str() {
                "хах" => Some("ха".into()),
                "угу" if moaning && (en_has("mhm") || en_has("mhmm")) => Some("мм".into()),
                "х-хм" if en_has("h-huh") => Some("ч-что".into()),
                "вау" if en_has("wow") => Some("ого".into()),
                "дерьмо" if en_has("shit") => {
                    let next = toks.get(i + 1).and_then(|t| t.as_str().chars().next());
                    let opens = toks[..i]
                        .iter()
                        .rev()
                        .flat_map(|t| if t.as_str().starts_with(['{', '[']) { None } else { t.as_str().chars().last() })
                        .find(|c| !c.is_whitespace())
                        .map_or(true, |c| matches!(c, '.' | '!' | '?' | '…' | '(' | '*' | '—'));
                    (opens && matches!(next, Some('.' | '!' | ',' | '?' | '…' | ')') | None)).then(|| "чёрт".into())
                }
                _ => None,
            }
        };
        if let Some(r) = repl {
            toks[i] = Tok::Word(with_case(&src, &r));
        }
    }

    if en_has("wow") {
        let mut i = 0;
        while i < toks.len() {
            if word_low(&toks, i) == "ух" {
                if let Some(j) = next_word_idx(&toks, i).filter(|&j| word_low(&toks, j) == "ты") {
                    let src = toks[i].as_str().to_string();
                    toks.splice(i..=j, [Tok::Word(with_case(&src, "ого"))]);
                }
            }
            i += 1;
        }
    }

    let en_toks = tokenize(orig);
    if let (Some((ei, enext)), Some((ri, _))) = (first_word_with_next(&en_toks), first_word_with_next(&toks)) {
        let lead = word_low(&en_toks, ei);
        let ru_low = word_low(&toks, ri);
        let agree = matches!(lead.as_str(), "alright" | "okay" | "ok") && ru_low == "хорошо";
        let fine = lead == "fine" && !enext.is_whitespace() && matches!(ru_low.as_str(), "отлично" | "хорошо" | "прекрасно");
        if agree || fine {
            let src = toks[ri].as_str().to_string();
            toks[ri] = Tok::Word(with_case(&src, "ладно"));
        }
    }

    fix_vsyo(&en, &mut toks);
    fix_yo(&mut toks);
    fix_cut_off(orig, &join(&toks))
}
