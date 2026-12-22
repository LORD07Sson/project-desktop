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

/// Фраза стоит отдельно: после неё знак или конец строки, а не продолжение.
/// Слова, которые бывают только с «ё»: «идет» → «идёт». Собраны по принятым правкам.
fn fix_yo_words(toks: &mut [Tok]) {
    static WORDS: std::sync::OnceLock<std::collections::HashMap<String, &'static str>> = std::sync::OnceLock::new();
    let words = WORDS.get_or_init(|| include_str!("data/yo_words.txt").lines().map(str::trim).filter(|w| !w.is_empty()).map(|w| (w.replace('ё', "е"), w)).collect());
    for tok in toks.iter_mut() {
        let Tok::Word(src) = tok else { continue };
        let Some(right) = words.get(&src.to_lowercase()).filter(|w| w.chars().count() == src.chars().count()) else { continue };
        let fixed: String = src.chars().zip(right.chars()).map(|(s, r)| match (s, r) { ('е', 'ё') => 'ё', ('Е', 'ё') => 'Ё', _ => s }).collect();
        *src = fixed;
    }
}

/// Слова `seq` подряд → `to`, заглавная буква остаётся.
fn replace_run(toks: &mut Vec<Tok>, seq: &[&str], to: &str) {
    if let Some((i, end)) = (0..toks.len()).find_map(|i| match_loose(toks, i, seq).map(|end| (i, end))) {
        let src = toks[i].as_str().to_string();
        toks.splice(i..=end, [Tok::Word(if src.chars().count() > 1 { with_case(&src, to) } else { with_first(&src, to) })]);
    }
}

fn phrase_closed(toks: &[Tok], phrase: &[&str]) -> bool {
    (0..toks.len()).any(|i| {
        match_seq(toks, i, phrase).is_some_and(|end| {
            toks.get(end + 1)
                .and_then(|t| t.as_str().chars().next())
                .map_or(true, |c| matches!(c, '.' | '!' | '?' | ',' | '…' | '{' | ')'))
        })
    })
}

/// Слова `seq` подряд через пробелы, начиная с `i`. Возвращает место последнего.
fn match_seq(toks: &[Tok], i: usize, seq: &[&str]) -> Option<usize> {
    let mut at = i;
    for (k, w) in seq.iter().enumerate() {
        if k > 0 {
            at = next_word_idx(toks, at)?;
        }
        if !matches!(toks.get(at), Some(Tok::Word(_))) || word_low(toks, at).replace('’', "'") != *w {
            return None;
        }
    }
    Some(at)
}

fn replace_seq(toks: &mut Vec<Tok>, seq: &[&str], repl: &str) {
    let mut i = 0;
    while i < toks.len() {
        if let Some(end) = match_seq(toks, i, seq) {
            let src = toks[i].as_str().to_string();
            toks.splice(i..=end, [Tok::Word(with_case(&src, repl))]);
        }
        i += 1;
    }
}

/// Слово открывает фразу: перед ним начало строки или знак конца фразы.
fn opens_clause(toks: &[Tok], i: usize) -> bool {
    toks[..i]
        .iter()
        .rev()
        .filter(|t| !t.as_str().starts_with(['{', '[']))
        .filter_map(|t| t.as_str().chars().last())
        .find(|c| !c.is_whitespace())
        .map_or(true, |c| matches!(c, '.' | '!' | '?' | '…' | '(' | '*' | '—' | '«'))
}

fn next_char(toks: &[Tok], i: usize) -> Option<char> {
    toks.get(i + 1).and_then(|t| t.as_str().chars().next())
}

/// «Я думаю, что пора» → «Думаю, пора». «Что я думаю» и «как я думаю» не трогаем.
fn fix_i_think(toks: &mut Vec<Tok>, verbs: &[&str], repl: &str) {
    let mut i = 0;
    while i < toks.len() {
        let hit = verbs.iter().find_map(|v| match_seq(toks, i, &["я", v]));
        if let Some(end) = hit {
            let prev = toks[..i].iter().rev().find(|t| !t.as_str().trim().is_empty());
            let free = match prev {
                Some(Tok::Word(w)) => matches!(w.to_lowercase().as_str(), "и" | "но" | "а" | "ну" | "да"),
                _ => true,
            };
            if free {
                let src = toks[i].as_str().to_string();
                let loud = with_case(toks[end].as_str(), repl);
                let new = if loud == repl.to_uppercase() { loud } else { with_first(&src, repl) };
                toks.splice(i..=end, [Tok::Word(new)]);
                let comma = toks.get(i + 1).is_some_and(|t| t.as_str() == ",");
                let space = toks.get(i + 2).is_some_and(|t| t.as_str() == " ");
                if comma && space && word_low(toks, i + 3) == "что" && toks.get(i + 4).is_some_and(|t| t.as_str() == " ") {
                    toks.drain(i + 3..=i + 4);
                }
            }
        }
        i += 1;
    }
}

/// Заглавная по первой букве: у слова «Я» она есть всегда, КАПС по нему не узнать.
fn with_first(src: &str, repl: &str) -> String {
    if src.chars().next().is_some_and(char::is_uppercase) {
        capitalize(repl)
    } else {
        repl.to_string()
    }
}

/// Обороты, где русское слово зависит от английского.
fn fix_phrases(en: &[String], en_toks: &[Tok], toks: &mut Vec<Tok>) {
    let has = |w: &str| en.iter().any(|x| x == w);
    if has_phrase(en, &["is", "everything"]) {
        for all in ["все", "всё"] {
            replace_seq(toks, &[all, "ли", "в", "порядке"], "всё в порядке");
        }
    }
    if has_phrase(en, &["trick", "or", "treat"]) {
        for purse in ["кошелек", "кошелёк"] {
            replace_seq(toks, &[purse, "или", "жизнь"], "сладость или гадость");
        }
    }
    if phrase_closed(en_toks, &["come", "in"]) {
        replace_seq(toks, &["войди"], "заходи");
        replace_seq(toks, &["войдите"], "заходите");
    }
    if has_phrase(en, &["speaking", "of"]) {
        for what in ["чем", "чём"] {
            replace_seq(toks, &["говоря", "о", what], "кстати об этом");
        }
        for prep in ["о", "об"] {
            replace_seq(toks, &["говоря", prep], &format!("кстати {prep}"));
        }
    }
    if has_phrase(en, &["fucking", "hell"]) {
        for adj in ["чёртов", "чертов", "ёбаный", "грёбаный", "гребаный"] {
            replace_seq(toks, &[adj, "ад"], "пиздец");
        }
    }
    if has_phrase(en, &["i", "bet"]) {
        for seq in [&["я", "могу", "поспорить"][..], &["могу", "поспорить"], &["я", "держу", "пари"], &["держу", "пари"]] {
            replace_seq(toks, seq, "спорю");
        }
    }
    if has_phrase(en, &["shut", "up"]) {
        replace_seq(toks, &["замолчи"], "заткнись");
    }
    if phrase_closed(en_toks, &["it's", "fine"]) || phrase_closed(en_toks, &["that's", "fine"]) {
        if let Some(i) = (0..toks.len()).find(|&i| {
            opens_clause(toks, i) && match_seq(toks, i, &["это", "нормально"]).is_some_and(|e| matches!(next_char(toks, e), Some('.' | '!' | '…') | None))
        }) {
            let end = match_seq(toks, i, &["это", "нормально"]).unwrap_or(i);
            let src = toks[i].as_str().to_string();
            toks.splice(i..=end, [Tok::Word(with_case(&src, "ничего страшного"))]);
        }
    }
    if phrase_closed(en_toks, &["i", "mean", "it"]) || phrase_closed(en_toks, &["i", "mean", "that"]) {
        replace_seq(toks, &["имею", "в", "виду", "это"], "серьёзно");
        replace_seq(toks, &["имею", "в", "виду", "именно", "это"], "серьёзно");
    }
    if has_phrase(en, &["i", "think"]) {
        fix_i_think(toks, &["думаю"], "думаю");
    }
    if has_phrase(en, &["i", "guess"]) && !has("think") {
        fix_i_think(toks, &["думаю", "полагаю"], "наверное");
    }
    if phrase_closed(en_toks, &["what", "a", "shame"]) {
        replace_seq(toks, &["какой", "позор"], "как жаль");
    }
    if has_phrase(en, &["watch", "your", "mouth"]) || has_phrase(en, &["watch", "your", "language"]) {
        replace_seq(toks, &["за", "своим", "ртом"], "за языком");
        replace_seq(toks, &["за", "своим", "языком"], "за языком");
    }
    if en.first().is_some_and(|w| w == "not") && (has_phrase(en, &["not", "that", "i", "recall"]) || has_phrase(en, &["not", "that", "i", "remember"])) {
        replace_seq(toks, &["не", "то", "чтобы", "я", "помнил"], "не припоминаю");
    }
    if phrase_closed(en_toks, &["that's", "all", "for", "now"]) {
        for all in ["все", "всё"] {
            replace_seq(toks, &["это", all, "пока", "что"], "пока это всё");
        }
    }
    if has_phrase(en, &["understand", "each", "other"]) {
        replace_seq(toks, &["понимаем", "ли", "мы", "друг", "друга"], "мы понимаем друг друга");
    }
    fix_teasing(en, toks);
    fix_literal(en_toks, toks);
    short_answer(en_toks, toks);
    replace_seq(toks, &["конечно", "же"], "конечно");
    fix_small_talk(en, en_toks, toks);
}

/// Первое слово сразу за знаком: «Я знаю, что …» — не отдельная фраза.
fn words_after(toks: &[Tok], i: usize) -> Vec<String> {
    toks[i + 1..].iter().find_map(|t| match t { Tok::Word(w) => Some(w.to_lowercase()), Tok::Other(_) => None }).into_iter().collect()
}

/// Грубые и разговорные обороты, в которых Google берёт прямой смысл слова.
fn fix_teasing(en: &[String], toks: &mut Vec<Tok>) {
    let follows = |phrase: &[&str], next: &[&str]| en.windows(phrase.len() + 1).any(|w| w.iter().zip(phrase).all(|(a, b)| a == b) && next.contains(&w[phrase.len()].as_str()));
    // «I'm fucking with you» — подкалывает, а не спит.
    if follows(&["fucking", "with"], &["me", "you", "us", "him", "her", "them"]) || follows(&["fuckin", "with"], &["me", "you", "us", "him", "her", "them"]) {
        for end in ["юсь", "ешься", "ется", "емся", "ются", "ться", "лся", "лась", "лись"] {
            for (with, over) in [(&["со", "мной"][..], "надо мной"), (&["с", "тобой"], "над тобой"), (&["с", "нами"], "над нами"), (&["с", "ним"], "над ним"), (&["с", "ней"], "над ней"), (&["с", "ними"], "над ними")] {
                let verb = format!("траха{end}");
                let mut seq = vec![verb.as_str()];
                seq.extend_from_slice(with);
                replace_seq(toks, &seq, &format!("прикалыва{end} {over}"));
            }
        }
    }
    let date = en.iter().any(|w| matches!(w.as_str(), "offered" | "asked" | "date" | "sex" | "flirt" | "flirted" | "flirting" | "invited"));
    if date && ["me", "him", "her", "you", "them"].iter().any(|who| has_phrase(en, &["shot", who, "down"])) {
        for (from, to) in [("застрелил", "отшил"), ("застрелила", "отшила"), ("подстрелил", "отшил"), ("подстрелила", "отшила"), ("сбил", "отшил"), ("сбила", "отшила")] {
            replace_seq(toks, &[from], to);
        }
    }
    if has_phrase(en, &["pet", "name"]) || has_phrase(en, &["pet", "names"]) {
        replace_seq(toks, &["называть", "имена", "домашних", "животных"], "придумывать ласковые прозвища");
        replace_seq(toks, &["имена", "домашних", "животных"], "ласковые прозвища");
        replace_seq(toks, &["имя", "домашнего", "животного"], "ласковое прозвище");
    }
    if has_phrase(en, &["being", "a", "pussy"]) || has_phrase(en, &["such", "a", "pussy"]) || has_phrase(en, &["be", "a", "pussy"]) {
        replace_seq(toks, &["киской"], "тряпкой");
    }
    if has_phrase(en, &["play", "dumb"]) {
        for seq in [&["притворяйся", "со", "мной", "дураком"][..], &["притворяйся", "дураком"], &["притворяйся", "глупым"], &["играй", "глупо"], &["прикидывайся", "дураком"]] {
            replace_seq(toks, seq, "прикидывайся дурачком");
        }
        for seq in [&["притворяйся", "со", "мной", "дурой"][..], &["притворяйся", "дурой"], &["притворяйся", "глупой"], &["прикидывайся", "дурой"]] {
            replace_seq(toks, seq, "прикидывайся дурочкой");
        }
    }
    // «Don't tell me you're giving up», но не «Don't tell me what to do».
    if follows(&["don't", "tell", "me"], &["you", "you're", "you've", "you'll", "they", "they're", "he", "he's", "she", "she's", "it", "it's"]) {
        for (from, to) in [("говори", "только не говори"), ("говорите", "только не говорите")] {
            let at = (0..toks.len()).find(|&i| opens_clause(toks, i) && match_seq(toks, i, &["не", from, "мне"]).is_some_and(|e| next_char(toks, e) == Some(',')));
            if let Some((i, end)) = at.and_then(|i| match_seq(toks, i, &["не", from, "мне"]).map(|e| (i, e))) {
                let src = toks[i].as_str().to_string();
                toks.splice(i..=end, [Tok::Word(with_case(&src, to))]);
            }
            replace_seq(toks, &["только", "не", from, "мне"], to);
        }
    }
    if has_phrase(en, &["a", "few", "days"]) || has_phrase(en, &["a", "couple", "days"]) || has_phrase(en, &["couple", "of", "days"]) {
        replace_seq(toks, &["несколько", "дней"], "пару дней");
    }
    if en.iter().any(|w| w == "different") {
        replace_seq(toks, &["совершенно"], "совсем");
    }
    if en.iter().any(|w| w == "then") {
        replace_seq(toks, &["затем"], "потом");
    }
    if en.iter().any(|w| w == "since") {
        replace_seq(toks, &["поскольку"], "раз");
    }
    if en.iter().any(|w| w == "besides") {
        if let Some((i, end)) = (0..toks.len()).find_map(|i| match_seq(toks, i, &["кроме", "того"]).map(|e| (i, e))) {
            let src = toks[i].as_str().to_string();
            let comma = usize::from(next_char(toks, end) == Some(','));
            toks.splice(i..=end + comma, [Tok::Word(with_case(&src, "к тому же"))]);
        }
    }
    // «I know.» отдельной фразой; «It hurts, I know» оставляем.
    if has_phrase(en, &["i", "know", "i", "know"]) {
        replace_run(toks, &["я", "знаю", "я", "знаю"], "знаю, знаю");
    }
    if has_phrase(en, &["i", "know"]) {
        if let Some((i, end)) = (0..toks.len()).find_map(|i| match_seq(toks, i, &["я", "знаю"]).filter(|&e| opens_clause(toks, i) && matches!(next_char(toks, e), None | Some('.' | '!' | '…' | ','))).map(|e| (i, e))) {
            if !has_phrase(&words_after(toks, end), &["что"]) {
                let src = toks[i].as_str().to_string();
                toks.splice(i..=end, [Tok::Word(with_first(&src, "знаю"))]);
            }
        }
    }
    if has_phrase(en, &["sensitive", "subject"]) || has_phrase(en, &["sensitive", "topic"]) {
        for (from, to) in [(["щекотливая", "тема"], "больная тема"), (["щекотливую", "тему"], "больную тему"), (["щекотливой", "теме"], "больной теме"), (["щекотливой", "темы"], "больной темы")] {
            replace_seq(toks, &from, to);
        }
    }
    if has_phrase(en, &["goes", "off"]) || has_phrase(en, &["going", "off"]) {
        replace_seq(toks, &["сирена", "выключается"], "срабатывает сирена");
        replace_seq(toks, &["сигнализация", "выключается"], "срабатывает сигнализация");
    }
    // «Cumcumcum!» — выкрик «Кончаю-кончаю!», а не «сперма».
    if en.iter().any(|w| w.len() >= 6 && w.replace("cum", "").is_empty()) {
        for from in ["сперма-сперма", "сперма-сперма-сперма", "спермаспермасперма", "кумкумкум", "кум-кум-кум", "сперма"] {
            replace_seq(toks, &[from], "кончаю-кончаю");
        }
    }
    if en.iter().any(|w| w == "cumming") {
        replace_seq(toks, &["кончую"], "кончаю");
    }
    if en.iter().any(|w| w.starts_with("cuu") && w.ends_with('m') && w[1..w.len() - 1].bytes().all(|b| b == b'u')) {
        for from in ["куум", "кууум", "куууум"] {
            replace_seq(toks, &[from], "кончааай");
        }
    }
    if en.first().is_some_and(|w| w == "cum") {
        replace_seq(toks, &["а", "также"], "кончай");
        replace_seq(toks, &["кум"], "кончай");
    }
    if has_phrase(en, &["big", "guy"]) {
        replace_seq(toks, &["большой", "парень"], "здоровяк");
    }
    if has_phrase(en, &["if", "you", "ask", "me"]) {
        for (you, ask) in [("ты", "спросишь"), ("вы", "спросите")] {
            replace_seq(toks, &["если", you, ask, "меня"], "как по мне");
        }
    }
    if has_phrase(en, &["way", "i", "see", "it"]) || has_phrase(en, &["as", "far", "as", "i'm", "concerned"]) {
        for verb in ["понимаю", "вижу", "знаю"] {
            replace_seq(toks, &["насколько", "я", verb], "по-моему");
        }
    }
    if has_phrase(en, &["don't", "miss", "us"]) || has_phrase(en, &["don't", "miss", "me"]) {
        for (who, to) in [("нас", "не скучай без нас"), ("меня", "не скучай без меня")] {
            replace_seq(toks, &["не", "пропусти", who], to);
        }
    }
    if has_phrase(en, &["to", "hell", "and", "back"]) {
        for (from, to) in [("побывали", "прошли"), ("побывал", "прошёл"), ("побывала", "прошла")] {
            replace_seq(toks, &[from, "в", "аду", "и"], &format!("{to} через ад и"));
        }
    }
    if has_phrase(en, &["how", "about", "we"]) {
        replace_seq(toks, &["как", "насчёт", "нас"], "может, мы");
    }
    if has_phrase(en, &["that's", "a", "shame"]) {
        replace_seq(toks, &["это", "позор"], "обидно");
    }
    if en.iter().any(|w| w == "chop-chop") {
        replace_seq(toks, &["чоп-чоп"], "живо");
    }
}

/// Обороты, которые Google переводит дословно. Английская фраза должна стоять отдельно.
const LITERAL: &[(&[&str], &[&str], &str)] = &[
    (&["you", "have", "no", "idea"], &["ты", "понятия", "не", "имеешь"], "ты даже не представляешь"),
    (&["you", "have", "no", "idea"], &["ты", "не", "представляешь"], "ты даже не представляешь"),
    (&["you", "can", "do", "it"], &["ты", "можешь", "это", "сделать"], "ты справишься"),
    (&["here", "goes", "nothing"], &["тут", "ничего", "не", "выходит"], "была не была"),
    (&["here", "goes", "nothing"], &["здесь", "ничего", "не", "происходит"], "была не была"),
    (&["rise", "and", "shine"], &["восстань", "и", "сияй"], "подъём"),
    (&["i", "know", "right"], &["я", "точно", "знаю"], "правда ведь"),
    (&["i", "know", "right"], &["я", "знаю", "да"], "правда ведь"),
    (&["you're", "still", "hard"], &["тебе", "всё", "ещё", "тяжело"], "у тебя всё ещё стоит"),
    (&["you're", "still", "hard"], &["тебе", "все", "еще", "тяжело"], "у тебя всё ещё стоит"),
    (&["rise", "and", "shine"], &["вставай", "и", "сияй"], "подъём"),
    (&["whenever", "you're", "ready"], &["всякий", "раз", "когда", "ты", "будешь", "готов"], "как будешь готов"),
    (&["whenever", "you're", "ready"], &["всякий", "раз", "когда", "ты", "будешь", "готова"], "как будешь готова"),
    (&["sorry", "for", "your", "loss"], &["я", "сожалею", "о", "твоей", "потере"], "соболезную"),
    (&["sorry", "for", "your", "loss"], &["сожалею", "о", "твоей", "потере"], "соболезную"),
    (&["sorry", "for", "your", "loss"], &["мне", "жаль", "твою", "потерю"], "соболезную"),
    (&["excellent"], &["отличный"], "отлично"),
    (&["perfect"], &["идеальный"], "идеально"),
    (&["ready"], &["готовый"], "готов"),
    (&["i've", "been", "better"], &["мне", "стало", "лучше"], "бывало и лучше"),
    (&["i've", "been", "better"], &["мне", "было", "лучше"], "бывало и лучше"),
    (&["i've", "been", "better"], &["я", "был", "лучше"], "бывало и лучше"),
    (&["go", "ahead"], &["вперёд", "продолжать"], "давай"),
    (&["go", "ahead"], &["вперед", "продолжать"], "давай"),
    (&["let", "me", "know"], &["дай", "мне", "знать"], "дай знать"),
    (&["let", "me", "know"], &["дайте", "мне", "знать"], "дайте знать"),
    (&["good", "job"], &["хорошая", "работа"], "молодец"),
    (&["makes", "sense"], &["имеет", "смысл"], "логично"),
    (&["makes", "sense"], &["это", "имеет", "смысл"], "логично"),
    (&["hell", "yeah"], &["чёрт", "возьми", "да"], "ещё бы"),
    (&["hell", "yes"], &["чёрт", "возьми", "да"], "ещё бы"),
    (&["let", "me", "help", "you"], &["позволь", "мне", "помочь", "тебе"], "давай помогу"),
    (&["let", "me", "help"], &["позволь", "мне", "помочь"], "давай помогу"),
    (&["welcome", "back"], &["добро", "пожаловать"], "с возвращением"),
    (&["welcome", "back"], &["добро", "пожаловать", "обратно"], "с возвращением"),
    (&["that's", "what", "i", "thought"], &["вот", "что", "я", "думал"], "я так и думал"),
    (&["that's", "what", "i", "thought"], &["вот", "что", "я", "думала"], "я так и думала"),
    (&["that's", "what", "i", "thought"], &["это", "то", "что", "я", "думал"], "я так и думал"),
    (&["that's", "what", "i", "thought"], &["это", "то", "что", "я", "думала"], "я так и думала"),
    (&["is", "that", "so"], &["это", "так"], "вот как"),
    (&["i'll", "pass"], &["я", "передам"], "я пас"),
    (&["i'll", "pass"], &["я", "пройду"], "я пас"),
    (&["not", "on", "my", "watch"], &["не", "на", "моих", "часах"], "не в мою смену"),
    (&["no", "shit"], &["никакого", "дерьма"], "да ладно"),
    (&["we", "did", "it"], &["мы", "сделали", "это"], "у нас получилось"),
    (&["we", "did", "it"], &["мы", "это", "сделали"], "у нас получилось"),
    (&["done"], &["сделанный"], "готово"),
    (&["die"], &["умереть"], "сдохни"),
    (&["quiet"], &["тихий"], "тихо"),
    (&["speaking", "of", "which"], &["кстати", "говоря"], "кстати об этом"),
    (&["roger", "roger"], &["роджер", "роджер"], "вас понял"),
    (&["roger", "that"], &["роджер"], "вас понял"),
    (&["as", "you", "wish"], &["как", "ты", "пожелаешь"], "как пожелаешь"),
    (&["defend", "yourself"], &["защити", "себя"], "защищайся"),
    (&["defend", "yourself"], &["защищай", "себя"], "защищайся"),
    (&["explain", "yourself"], &["объясни", "себя"], "объяснись"),
    (&["explain", "yourself"], &["объясните", "себя"], "объяснитесь"),
    (&["take", "that"], &["возьми", "это"], "получай"),
    (&["all", "ears"], &["я", "весь", "в", "ушах"], "я весь внимание"),
    (&["all", "ears"], &["я", "вся", "в", "ушах"], "я вся внимание"),
    (&["all", "ears"], &["мы", "все", "уши"], "мы все внимание"),
    (&["i", "will"], &["я", "буду"], "обязательно"),
    (&["i", "won't"], &["я", "не", "буду"], "не буду"),
    (&["you", "do"], &["ты", "делаешь"], "правда"),
    (&["i", "sure", "do"], &["я", "уверен", "что", "да"], "ещё бы"),
    (&["i", "sure", "do"], &["я", "уверена", "что", "да"], "ещё бы"),
    (&["she", "sure", "is"], &["она", "уверена", "что", "так", "оно", "и", "есть"], "ещё бы"),
    (&["he", "sure", "is"], &["он", "уверен", "что", "так", "оно", "и", "есть"], "ещё бы"),
    (&["she", "does"], &["она", "так", "и", "делает"], "да"),
    (&["he", "does"], &["он", "так", "и", "делает"], "да"),
    (&["of", "course", "i", "will"], &["конечно", "я", "это", "сделаю"], "конечно"),
    (&["of", "course", "i", "do"], &["конечно", "да"], "конечно"),
    (&["that", "depends"], &["это", "зависит"], "как посмотреть"),
    (&["pretty", "much"], &["в", "значительной", "степени"], "в общем, да"),
    (&["care", "to", "explain"], &["хочешь", "объяснить"], "объяснишь"),
    (&["care", "to", "explain"], &["не", "хочешь", "объяснить"], "объяснишь"),
    (&["why", "is", "that"], &["почему", "это"], "почему"),
    (&["be", "my", "guest"], &["будь", "моим", "гостем"], "пожалуйста"),
    (&["it's", "a", "deal"], &["это", "сделка"], "по рукам"),
    (&["it's", "a", "deal"], &["тогда", "это", "сделка"], "тогда по рукам"),
    (&["let's", "do", "this"], &["давай", "сделаем", "это"], "погнали"),
    (&["you", "wish"], &["ты", "желаешь"], "мечтай"),
    (&["missed"], &["пропущенный"], "мимо"),
    (&["that's", "the", "spirit"], &["вот", "это", "дух"], "вот это настрой"),
    (&["that's", "the", "spirit"], &["это", "дух"], "вот это настрой"),
    (&["not", "even", "close"], &["даже", "близко"], "и близко нет"),
    (&["not", "even", "close"], &["даже", "не", "близко"], "и близко нет"),
    (&["i", "see", "how", "it", "is"], &["я", "вижу", "как", "это", "происходит"], "вот оно что"),
    (&["i", "see", "how", "it", "is"], &["я", "вижу", "как", "это"], "вот оно что"),
    (&["you", "can", "say", "that"], &["ты", "можешь", "так", "сказать"], "можно и так сказать"),
    (&["how", "about", "that"], &["как", "насчёт", "этого"], "а как тебе это"),
    (&["whatever", "you", "say"], &["что", "бы", "ты", "ни", "говорила"], "как скажешь"),
    (&["whatever", "you", "say"], &["что", "бы", "ты", "ни", "говорил"], "как скажешь"),
    (&["whatever", "you", "say"], &["что", "бы", "ты", "ни", "сказала"], "как скажешь"),
    (&["whatever", "you", "say"], &["что", "бы", "ты", "ни", "сказал"], "как скажешь"),
    (&["if", "you", "say", "so"], &["если", "ты", "так", "говоришь"], "как скажешь"),
    (&["that's", "it", "for", "today"], &["вот", "и", "все", "на", "сегодня"], "на сегодня всё"),
    (&["that's", "it", "for", "today"], &["вот", "и", "всё", "на", "сегодня"], "на сегодня всё"),
    (&["that's", "it", "for", "today"], &["это", "все", "на", "сегодня"], "на сегодня всё"),
    (&["i'm", "here", "for", "training"], &["я", "здесь", "на", "тренировке"], "я на тренировку"),
    (&["call", "it", "a", "draw"], &["назовем", "это", "ничьей"], "объявим ничью"),
    (&["call", "it", "a", "draw"], &["назовём", "это", "ничьей"], "объявим ничью"),
    (&["i", "got", "this"], &["я", "понял", "это"], "я справлюсь"),
    (&["i", "got", "this"], &["я", "поняла", "это"], "я справлюсь"),
    (&["i", "got", "this"], &["я", "понял"], "я справлюсь"),
    (&["i", "got", "this"], &["я", "поняла"], "я справлюсь"),
    (&["i've", "got", "this"], &["я", "понял", "это"], "я справлюсь"),
    (&["i've", "got", "this"], &["я", "поняла", "это"], "я справлюсь"),
    (&["i", "hear", "you"], &["я", "слышу", "тебя"], "ясно"),
    (&["i", "hear", "you"], &["я", "тебя", "слышу"], "ясно"),
    (&["silly"], &["глупо"], "глупышка"),
    (&["silly"], &["глупый"], "глупышка"),
    (&["silly"], &["глупая"], "глупышка"),
    (&["shall", "we"], &["мы", "будем"], "начнём"),
    (&["gah"], &["га"], "кха"),
    (&["gah"], &["ага"], "кха"),
    (&["i'm", "sorry"], &["мне", "очень", "жаль"], "прости"),
    (&["i'm", "sorry"], &["мне", "жаль"], "прости"),
    (&["i'm", "so", "sorry"], &["мне", "очень", "жаль"], "прости, пожалуйста"),
    (&["i'm", "so", "sorry"], &["мне", "так", "жаль"], "прости, пожалуйста"),
    (&["i", "promise"], &["я", "обещаю"], "обещаю"),
    (&["i", "don't", "know"], &["я", "не", "знаю"], "не знаю"),
    (&["i'll", "think", "about", "it"], &["я", "подумаю", "об", "этом"], "я подумаю"),
    (&["oh", "wow"], &["ох", "ого"], "ого"),
    (&["alright", "alright"], &["ладно", "хорошо"], "ладно, ладно"),
    (&["okay", "okay"], &["ладно", "хорошо"], "ладно, ладно"),
    (&["what's", "wrong"], &["в", "чём", "дело"], "что случилось"),
    (&["what's", "wrong"], &["в", "чем", "дело"], "что случилось"),
    (&["awesome"], &["потрясающий"], "супер"),
    (&["interesting"], &["интересный"], "интересно"),
    (&["unbelievable"], &["невероятный"], "невероятно"),
    (&["amazing"], &["удивительный"], "потрясающе"),
    (&["congratulations"], &["поздравления"], "поздравляю"),
    (&["agreed"], &["согласованный"], "верно"),
    (&["agreed"], &["согласовано"], "верно"),
    (&["drive", "safe"], &["двигайся", "безопасно"], "аккуратнее за рулём"),
    (&["drive", "safe"], &["езжай", "безопасно"], "аккуратнее за рулём"),
    (&["not", "at", "all"], &["нисколько"], "вовсе нет"),
    (&["crap"], &["дерьмо"], "блин"),
    (&["jesus"], &["иисус"], "господи"),
    (&["one", "sec"], &["одна", "секунда"], "секунду"),
    (&["one", "second"], &["одна", "секунда"], "секунду"),
    (&["what", "time", "is", "it"], &["который", "сейчас", "час"], "который час"),
    (&["it's", "not", "that"], &["это", "не", "то"], "дело не в этом"),
    (&["hopefully"], &["с", "надеждой"], "надеюсь"),
    (&["forget", "it"], &["забудь", "это"], "забудь"),
    (&["forget", "it"], &["забудь", "об", "этом"], "забудь"),
    (&["for", "fuck's", "sake"], &["ради", "бога"], "да твою ж мать"),
    (&["for", "fucks", "sake"], &["ради", "бога"], "да твою ж мать"),
    (&["count", "me", "in"], &["рассчитывай", "на", "меня"], "я в деле"),
    (&["shoo"], &["шу"], "кыш"),
    (&["works", "for", "me"], &["у", "меня", "работает"], "меня устраивает"),
    (&["works", "for", "me"], &["у", "меня", "это", "работает"], "меня устраивает"),
    (&["that's", "correct"], &["это", "правильно"], "всё верно"),
    (&["easy"], &["легкий"], "полегче"),
    (&["easy"], &["лёгкий"], "полегче"),
    (&["easy"], &["легкий"], "полегче"),
    (&["you", "caught", "me"], &["ты", "поймал", "меня"], "ты меня подловил"),
    (&["you", "caught", "me"], &["ты", "поймала", "меня"], "ты меня подловила"),
    (&["noted"], &["отмеченный"], "принято"),
    (&["noted"], &["отмечено"], "принято"),
    (&["lame"], &["хромой"], "отстой"),
    (&["hello", "again"], &["здравствуй", "ещё", "раз"], "и снова привет"),
    (&["hello", "again"], &["здравствуй", "еще", "раз"], "и снова привет"),
    (&["hello", "again"], &["привет", "ещё", "раз"], "и снова привет"),
    (&["hello", "again"], &["привет", "еще", "раз"], "и снова привет"),
    (&["attagirl"], &["красивая", "девушка"], "умница"),
    (&["atta", "boy"], &["атта", "мальчик"], "молодец"),
    (&["done", "and", "done"], &["готово", "и", "сделано"], "готово"),
    (&["what", "just", "happened"], &["что", "только", "что", "произошло"], "что это сейчас было"),
    (&["what", "can", "i", "say"], &["что", "я", "могу", "сказать"], "что тут скажешь"),
    (&["that's", "enough"], &["этого", "достаточно"], "хватит"),
    (&["oh", "i", "see"], &["ага", "понятно"], "а, понятно"),
    (&["no", "hard", "feelings"], &["никаких", "обид"], "без обид"),
    (&["no", "hard", "feelings"], &["никаких", "обид", "чувств"], "без обид"),
    (&["long", "time", "no", "see"], &["давно", "не", "виделись"], "сколько лет, сколько зим"),
    (&["long", "story"], &["длинная", "история"], "долгая история"),
    (&["my", "bad"], &["мой", "плохой"], "мой косяк"),
    (&["my", "bad"], &["моя", "вина"], "мой косяк"),
    (&["my", "pleasure"], &["моё", "удовольствие"], "не за что"),
    (&["my", "pleasure"], &["мое", "удовольствие"], "не за что"),
    (&["my", "pleasure"], &["с", "удовольствием"], "не за что"),
    (&["nice", "try"], &["хорошая", "попытка"], "неплохая попытка"),
    (&["good", "point"], &["хороший", "момент"], "дельная мысль"),
    (&["fair", "enough"], &["достаточно", "справедливо"], "справедливо"),
    (&["fair", "enough"], &["довольно", "справедливо"], "справедливо"),
    (&["you", "bet"], &["ты", "ставишь"], "ещё бы"),
    (&["you", "bet"], &["ты", "держишь", "пари"], "ещё бы"),
    (&["suit", "yourself"], &["подойди", "себе"], "как знаешь"),
    (&["suit", "yourself"], &["устраивайся", "поудобнее"], "как знаешь"),
    (&["suit", "yourself"], &["поступай", "как", "знаешь"], "как знаешь"),
    (&["knock", "it", "off"], &["сбей", "это"], "прекращай"),
    (&["cut", "it", "out"], &["вырежи", "это"], "прекращай"),
    (&["get", "lost"], &["потеряйся"], "проваливай"),
    (&["get", "lost"], &["заблудись"], "проваливай"),
    (&["get", "a", "room"], &["снимите", "комнату"], "снимите себе номер"),
    (&["get", "a", "room"], &["получите", "комнату"], "снимите себе номер"),
    (&["hang", "on"], &["держись"], "погоди"),
    (&["never", "mind"], &["не", "берите", "в", "голову"], "неважно"),
    (&["never", "mind"], &["не", "обращай", "внимания"], "неважно"),
    (&["nevermind"], &["не", "обращай", "внимания"], "неважно"),
    (&["same", "here"], &["то", "же", "самое", "здесь"], "я тоже"),
    (&["here", "we", "go"], &["вот", "и", "мы"], "поехали"),
    (&["bingo"], &["бинго"], "в точку"),
    (&["big", "deal"], &["большое", "дело"], "подумаешь"),
    (&["no", "big", "deal"], &["нет", "ничего", "страшного"], "ничего страшного"),
    (&["no", "big", "deal"], &["ничего", "особенного"], "ничего страшного"),
    (&["you're", "on"], &["ты", "включен"], "идёт"),
    (&["you're", "on"], &["ты", "в", "деле"], "идёт"),
    (&["check"], &["проверять"], "есть"),
    (&["deal"], &["иметь", "дело"], "по рукам"),
    (&["deal"], &["сделка"], "по рукам"),
    (&["it's", "on", "me"], &["это", "на", "мне"], "я угощаю"),
    (&["my", "treat"], &["моё", "угощение"], "я угощаю"),
    (&["my", "treat"], &["мое", "угощение"], "я угощаю"),
    (&["after", "you"], &["после", "тебя"], "только после тебя"),
    (&["tell", "me", "about", "it"], &["расскажи", "мне", "об", "этом"], "и не говори"),
    (&["you", "tell", "me"], &["ты", "мне", "скажи"], "это ты мне скажи"),
    (&["says", "who"], &["кто", "говорит"], "кто сказал"),
    (&["way", "to", "go"], &["путь", "вперёд"], "молодец"),
    (&["way", "to", "go"], &["путь", "вперед"], "молодец"),
    (&["hell", "no"], &["чёрт", "возьми", "нет"], "да ни за что"),
    (&["hell", "no"], &["черт", "возьми", "нет"], "да ни за что"),
    (&["hell", "no"], &["чёрт", "нет"], "да ни за что"),
    (&["hell", "no"], &["черт", "нет"], "да ни за что"),
    (&["fuck", "no"], &["чёрт", "возьми", "нет"], "да ни за что"),
    (&["fuck", "no"], &["черт", "возьми", "нет"], "да ни за что"),
    (&["fuck", "no"], &["блядь", "нет"], "да ни за что"),
    (&["fuck", "yeah"], &["чёрт", "возьми", "да"], "охуенно"),
    (&["fuck", "yeah"], &["черт", "возьми", "да"], "охуенно"),
    (&["bullshit"], &["фигня"], "чушь собачья"),
    (&["screw", "it"], &["к", "чёрту", "это"], "да пошло оно"),
    (&["screw", "it"], &["к", "черту", "это"], "да пошло оно"),
    (&["fuck", "it"], &["к", "чёрту", "это"], "да пошло оно"),
    (&["fuck", "it"], &["к", "черту", "это"], "да пошло оно"),
    (&["damn", "right"], &["чертовски", "верно"], "ещё как"),
    (&["damn", "right"], &["чертовски", "правильно"], "ещё как"),
    (&["i'm", "starving"], &["я", "умираю", "с", "голоду"], "умираю с голоду"),
    (&["for", "real"], &["по-настоящему"], "серьёзно"),
    (&["for", "real"], &["на", "самом", "деле"], "серьёзно"),
    (&["seriously"], &["серьезно"], "серьёзно"),
    (&["i", "knew", "it"], &["я", "знал", "это"], "я так и знал"),
    (&["i", "knew", "it"], &["я", "знала", "это"], "я так и знала"),
    (&["i", "knew", "it"], &["я", "это", "знал"], "я так и знал"),
    (&["i", "knew", "it"], &["я", "это", "знала"], "я так и знала"),
    (&["kiss-ass"], &["чёртов", "поцелуй"], "подлиза"),
    (&["better", "now"], &["лучше", "сейчас"], "теперь лучше"),
    (&["that's", "better"], &["это", "лучше"], "так лучше"),
    (&["you", "see"], &["ну", "видишь"], "ну, понимаешь"),
    (&["you", "see"], &["ну", "видите"], "ну, понимаете"),
    (&["i'm", "close"], &["я", "близко"], "я уже почти"),
    (&["i'm", "so", "close"], &["я", "так", "близко"], "я уже почти"),
    (&["one", "day"], &["один", "день"], "когда-нибудь"),
    (&["more"], &["более"], "ещё"),
    (&["i'm", "not", "a", "pussy"], &["я", "не", "киска"], "я не тряпка"),
    (&["took", "you", "long", "enough"], &["это", "заняло", "у", "тебя", "достаточно", "много", "времени"], "долго же ты"),
    (&["i", "can", "take", "it"], &["я", "могу", "это", "принять"], "я выдержу"),
    (&["i", "can", "take", "it"], &["я", "могу", "это", "взять"], "я выдержу"),
    (&["what", "do", "you", "mean"], &["что", "ты", "имеешь", "в", "виду"], "в смысле"),
    (&["don't", "be"], &["не", "будь"], "не надо"),
    (&["there", "you", "go"], &["вот", "и", "всё"], "вот так"),
];

fn fix_literal(en_toks: &[Tok], toks: &mut Vec<Tok>) {
    for (en, ru, to) in LITERAL {
        if !phrase_closed(en_toks, en) {
            continue;
        }
        let at = (0..toks.len()).find_map(|i| match_loose(toks, i, ru).filter(|_| opens_clause(toks, i) || prev_word_low(toks, i).is_empty()).map(|end| (i, end)));
        let Some((i, end)) = at else { continue };
        if next_char(toks, end).is_some_and(|c| !matches!(c, '.' | '!' | '?' | ',' | '…' | ')' | '{' | '~' | '-' | '—')) {
            continue;
        }
        // «I'm close, there's one spot left»: это о месте, а «What do you mean, hmm?» — уже другой вопрос.
        if matches!(*to, "я уже почти" | "в смысле") && next_char(toks, end) == Some(',') {
            continue;
        }
        let src = toks[i].as_str().to_string();
        let loud = join(&toks[i..=end]);
        let case = if src.chars().count() > 1 { with_case(&src, to) } else { with_first(&src, to) };
        toks.splice(i..=end, [Tok::Word(if end > i && loud.chars().all(|c| !c.is_lowercase()) { to.to_uppercase() } else { case })]);
    }
}

/// Пункт меню: «Попросите о помощи» → «Попросить о помощи». Спряжение узнаём по концу слова,
/// где оно однозначно, остальное оставляем как есть.
pub(crate) fn order_to_action(text: &str) -> Option<String> {
    const WHOLE: &[(&str, &str)] = &[("проводите", "провести"), ("подождите", "подождать"), ("подожди", "подождать"), ("начните", "начать"), ("найдите", "найти"), ("войдите", "войти"), ("выйдите", "выйти")];
    const ENDS: &[(&str, &str)] = &[
        ("руйте", "ровать"), ("айте", "ать"), ("яйте", "ять"), ("ляните", "лянуть"), ("тяните", "тянуть"), ("росите", "росить"), ("твлеките", "твлечь"),
        ("мените", "менить"), ("цените", "ценить"), ("ложите", "ложить"), ("лучите", "лучить"), ("учите", "учить"),
        ("упите", "упить"), ("новите", "новить"), ("ворите", "ворить"), ("авьте", "авить"), ("овьте", "овить"), ("росьте", "росить"), ("верьте", "верить"),
    ];
    const SPEECH: &[&str] = &["давайте", "подавайте", "дайте", "передайте", "создайте", "продайте", "отдайте", "сдайте", "здравствуйте", "прощайте", "рассчитывайте"];
    let end = text.find(|c: char| !c.is_alphabetic()).unwrap_or(text.len());
    let word = &text[..end];
    let low = word.to_lowercase();
    if SPEECH.contains(&low.as_str()) || !word.starts_with(char::is_uppercase) || word.chars().nth(1).is_some_and(char::is_uppercase) {
        return None;
    }
    let act = WHOLE
        .iter()
        .find(|(from, _)| *from == low)
        .map(|(_, to)| to.to_string())
        .or_else(|| ENDS.iter().find_map(|(from, to)| low.strip_suffix(from).map(|stem| format!("{stem}{to}"))))?;
    Some(format!("{}{}", with_first(word, &act), &text[end..]))
}

fn single_order(low: &str) -> String {
    let low = low.replace('ё', "е");
    low.strip_suffix("тесь")
        .map(|s| if s.ends_with('и') || s.ends_with('ь') { format!("{s}сь") } else { format!("{s}ся") })
        .or_else(|| low.strip_suffix("те").map(str::to_string))
        .unwrap_or_else(|| low.clone())
}

fn order_form(low: &str) -> Option<&'static str> {
    let forms = crate::translate::renpy::dict::forms();
    let one = single_order(low);
    let many = low.ends_with("те") || low.ends_with("тесь");
    forms.order.get(&one).or_else(|| forms.order_pl.get(&one).filter(|_| many)).copied()
}

pub(crate) fn second_order(text: &str) -> String {
    const OWN: &[(&str, &str)] = &[("иди", "пойти"), ("смотри", "смотреть"), ("помоги", "помочь"), ("дай", "дать")];
    let Some(at) = text.find(" и ").map(|p| p + " и ".len()) else {
        return text.to_string();
    };
    if text[..at].contains(['.', '!', '?', '"', '«', '[']) {
        return text.to_string();
    }
    let end = text[at..].find(|c: char| !c.is_alphabetic()).map_or(text.len(), |p| at + p);
    let one = single_order(&text[at..end]);
    let act = OWN.iter().find(|(from, _)| *from == one).map(|(_, to)| *to).or_else(|| order_form(&text[at..end]));
    act.map_or_else(|| text.to_string(), |act| format!("{}{act}{}", &text[..at], &text[end..]))
}

pub(crate) fn order_by_forms(orig: &str, text: &str) -> Option<String> {
    const SPEECH_RU: &[&str] = &["давай", "прости", "прощай", "извини", "забей", "отстань", "отвали", "веди", "здравствуй", "постой", "погоди", "смотри", "пошли", "знай", "пускай", "нажми", "хоти"];
    const SPEECH_EN: &[&str] = &["i", "i'm", "i'll", "me", "my", "mine", "us", "we", "we'll", "let's", "please", "sorry", "a", "an", "the", "bye", "goodbye", "see", "nevermind", "thanks", "damn", "fuck", "almost"];
    const DONE: &[(&str, &str)] = &[
        ("присоединяться", "присоединиться"), ("наслаждаться", "насладиться"), ("передавать", "передать"), ("вступать", "вступить"), ("отправляться", "отправиться"), ("утешать", "утешить"),
        ("спускаться", "спуститься"), ("вторгаться", "вторгнуться"), ("завершать", "завершить"), ("хватать", "схватить"), ("признаваться", "признаться"), ("соглашаться", "согласиться"),
        ("отказываться", "отказаться"), ("возвращаться", "вернуться"), ("извиняться", "извиниться"), ("раздеваться", "раздеться"), ("подниматься", "подняться"), ("прощаться", "попрощаться"),
    ];
    let low_en = orig.to_ascii_lowercase().replace('’', "'");
    let en: Vec<&str> = low_en.split(|c: char| !(c.is_ascii_alphanumeric() || c == '\'')).filter(|w| !w.is_empty()).collect();
    let sorry = en.first() == Some(&"apologize") || low_en.contains("excuse yourself");
    if orig.trim_end().ends_with('!') || en.first().is_none_or(|w| SPEECH_EN.contains(w)) || en.iter().any(|w| matches!(*w, "i" | "i'm" | "i'll" | "me" | "my" | "us" | "let's")) {
        return None;
    }
    let forms = crate::translate::renpy::dict::forms();
    let (no, rest) = match text.strip_prefix("Не ") {
        Some(rest) => (true, rest),
        None => (false, text),
    };
    let end = rest.find(|c: char| !c.is_alphabetic()).unwrap_or(rest.len());
    let word = &rest[..end];
    if !no && (!word.starts_with(char::is_uppercase) || word.chars().nth(1).is_some_and(char::is_uppercase)) {
        return None;
    }
    let one = single_order(&word.to_lowercase());
    if SPEECH_RU.contains(&one.as_str()) && !(sorry && one == "извини") {
        return None;
    }
    if one == "будь" {
        let tail = rest[end..].trim_start();
        let stop = tail.find(|c: char| !c.is_alphabetic()).unwrap_or(tail.len());
        let trait_ru = tail[..stop].to_lowercase();
        let made = if let Some(base) = trait_ru.strip_suffix("ыми").or_else(|| trait_ru.strip_suffix("ими")) {
            format!("{base}{}", if trait_ru.ends_with("ыми") { "ым" } else { "им" })
        } else if forms.short.contains_key(&trait_ru.replace('ё', "е")) {
            format!("{trait_ru}м")
        } else if let Some(pl) = forms.short.iter().find(|(_, (m, _))| m.replace('ё', "е") == trait_ru.replace('ё', "е")).map(|(pl, _)| pl) {
            format!("{pl}м")
        } else {
            return None;
        };
        return Some(format!("{}{made}{}", if no { "Не быть " } else { "Быть " }, &tail[stop..]));
    }
    let act = if sorry && one == "извини" { "извиниться" } else { order_form(&word.to_lowercase())? };
    let act = if no { act.to_string() } else { with_first(word, DONE.iter().find(|(from, _)| *from == act).map_or(act, |(_, to)| *to)) };
    Some(format!("{}{act}{}", if no { "Не " } else { "" }, &rest[end..]))
}

/// Как `match_seq`, но между словами допускается запятая: «Вперёд, продолжать».
fn match_loose(toks: &[Tok], i: usize, seq: &[&str]) -> Option<usize> {
    let mut at = i;
    for (k, w) in seq.iter().enumerate() {
        if k > 0 {
            at = (at + 1..toks.len()).find(|&j| !matches!(toks[j].as_str(), " " | ","))?;
        }
        if !matches!(toks.get(at), Some(Tok::Word(_))) || word_low(toks, at) != *w {
            return None;
        }
    }
    Some(at)
}

/// Две точки — опечатка автора: «Ну..» → «Ну...». «?..», «..?» и сокращения вроде «C.X.» не трогаем.
fn fix_dots(text: &str) -> String {
    let chars: Vec<char> = text.chars().collect();
    let mut out = String::with_capacity(text.len() + 4);
    let mut i = 0;
    while i < chars.len() {
        let run = chars[i..].iter().take_while(|c| **c == '.').count();
        if run == 0 {
            out.push(chars[i]);
            i += 1;
            continue;
        }
        let marks = |c: Option<&char>| matches!(c, Some('?' | '!'));
        let short = i >= 2 && chars[i - 2] == '.' && chars[i - 1].is_alphabetic();
        let typo = run == 2 && !short && !marks(i.checked_sub(1).and_then(|p| chars.get(p))) && !marks(chars.get(i + run));
        out.push_str(&".".repeat(if typo { 3 } else { run }));
        i += run;
    }
    out
}

/// Короткий ответ в начале реплики: «It is. ...» → «Это. ...» → «Так и есть. ...»
fn short_answer(en_toks: &[Tok], toks: &mut Vec<Tok>) {
    const ANSWERS: &[(&[&str], &[&str], &str)] = &[
        (&["it", "is"], &["это"], "так и есть"),
        (&["true"], &["истинный"], "верно"),
        (&["true"], &["истинно"], "верно"),
        (&["i", "did"], &["я", "сделал"], "да"),
        (&["i", "did"], &["я", "сделала"], "да"),
        (&["i", "do"], &["я", "делаю"], "да"),
        (&["i", "am"], &["я"], "да"),
        (&["you", "are"], &["ты"], "да"),
        (&["that's", "right"], &["это", "верно"], "верно"),
    ];
    let (Some((e, _)), Some((r, _))) = (first_word_with_next(en_toks), first_word_with_next(toks)) else { return };
    for (en, ru, to) in ANSWERS {
        let asked = match_seq(en_toks, e, en).is_some_and(|end| next_char(en_toks, end) == Some('.') && next_char(en_toks, end + 1) != Some('.'));
        let Some(end) = match_seq(toks, r, ru).filter(|&end| asked && next_char(toks, end) == Some('.')) else { continue };
        let src = toks[r].as_str().to_string();
        toks.splice(r..=end, [Tok::Word(with_first(&src, to))]);
        return;
    }
}

/// Слово перед `i`, если между ними только пробелы.
fn prev_word_low(toks: &[Tok], i: usize) -> String {
    match toks[..i].iter().rev().find(|t| !t.as_str().trim().is_empty()) {
        Some(Tok::Word(w)) => w.to_lowercase(),
        _ => String::new(),
    }
}

/// Мелкие разговорные обороты: «прости», «не знаю», «не переживай».
fn fix_small_talk(en: &[String], en_toks: &[Tok], toks: &mut Vec<Tok>) {
    let has = |w: &str| en.iter().any(|x| x == w);
    if has("sorry") {
        replace_seq(toks, &["извини"], "прости");
    }
    if has("dunno") {
        let mut i = 0;
        while i < toks.len() {
            if match_seq(toks, i, &["я", "не", "знаю"]).is_some() {
                let src = toks[i].as_str().to_string();
                if let Some(j) = next_word_idx(toks, i) {
                    let no = with_first(&src, toks[j].as_str());
                    toks.splice(i..=j, [Tok::Word(no)]);
                }
            }
            i += 1;
        }
    }
    if has("maybe") {
        let mut i = 0;
        while i < toks.len() {
            if let Some(end) = match_seq(toks, i, &["может", "быть"]) {
                let goes_on = next_char(toks, end) == Some(',')
                    && toks.get(end + 2).is_some_and(|t| t.as_str() == " ")
                    && toks.get(end + 3).is_some_and(|t| matches!(t, Tok::Word(_)) || t.as_str().starts_with('['));
                if goes_on && !matches!(prev_word_low(toks, i).as_str(), "не" | "это" | "этого") {
                    toks.drain(i + 1..=end);
                }
            }
            i += 1;
        }
    }
    if has_phrase(en, &["don't", "worry"]) {
        for (verb, repl) in [("беспокойся", "не переживай"), ("волнуйся", "не переживай"), ("беспокойтесь", "не переживайте"), ("волнуйтесь", "не переживайте")] {
            replace_seq(toks, &["не", verb, "об", "этом"], repl);
            let mut i = 0;
            while i < toks.len() {
                if let Some(end) = match_seq(toks, i, &["не", verb]) {
                    let about = next_word_idx(toks, end).map(|j| word_low(toks, j)).unwrap_or_default();
                    if !matches!(about.as_str(), "о" | "об" | "обо") {
                        let src = toks[i].as_str().to_string();
                        toks.splice(i..=end, [Tok::Word(with_case(&src, repl))]);
                    }
                }
                i += 1;
            }
        }
    }
    if has_phrase(en, &["what", "the", "fuck"]) {
        for devil in ["чёрта", "черта"] {
            replace_seq(toks, &["какого", devil], "какого хрена");
        }
    }
    if has_phrase(en, &["one", "more", "thing"]) || has_phrase(en, &["one", "last", "thing"]) {
        for more in ["ещё", "еще"] {
            for one in ["одна", "одну"] {
                replace_seq(toks, &[more, one, "вещь"], "ещё кое-что");
            }
        }
    }
    if has("great") || has("good") {
        replace_seq(toks, &["звучит", "великолепно"], "звучит отлично");
    }
    if has("finally") {
        replace_seq(toks, &["окончательно"], "наконец-то");
    }
    if has("kinda") || has_phrase(en, &["kind", "of"]) || has_phrase(en, &["sort", "of"]) {
        replace_seq(toks, &["своего", "рода"], "вроде");
        replace_seq(toks, &["вроде", "как"], "вроде");
    }
    if phrase_closed(en_toks, &["cool"]) {
        for cold in ["прохладный", "прохладно"] {
            if let Some(i) = (0..toks.len()).find(|&i| word_low(toks, i) == cold && opens_clause(toks, i) && matches!(next_char(toks, i), Some('.' | '!' | ',' | '…'))) {
                let src = toks[i].as_str().to_string();
                toks[i] = Tok::Word(with_case(&src, "круто"));
            }
        }
    }
    if has_phrase(en, &["you", "guys"]) {
        let mut i = 0;
        while i + 3 < toks.len() {
            if word_low(toks, i) == "вы" && toks[i + 1].as_str() == "," && toks[i + 2].as_str() == " " && word_low(toks, i + 3) == "ребята" {
                let comma = toks.get(i + 4).is_some_and(|t| t.as_str() == ",");
                toks.drain(i + 1..=i + 3 + usize::from(comma));
            }
            i += 1;
        }
    }
    if en.len() > 3 && en[0] == "i" && en[1] == "mean" && !matches!(en[2].as_str(), "it" | "that" | "this" | "a" | "an" | "the" | "no" | "every" | "what" | "to" | "nothing") && !phrase_closed(&en_toks[..en_toks.len().min(8)], &["i", "mean"]) {
        if let Some((i, _)) = first_word_with_next(toks) {
            if let Some(end) = match_seq(toks, i, &["я", "имею", "в", "виду"]).filter(|&e| next_char(toks, e) == Some(',')) {
                let src = toks[i].as_str().to_string();
                let end = if word_low(toks, end + 3) == "что" { end + 3 } else { end };
                let comma = if word_low(toks, end) == "что" { ",".to_string() } else { String::new() };
                toks.splice(i..=end, [Tok::Word(with_first(&src, &format!("ну{comma}")))]);
            }
        }
    }
    // «I mean, ...» в начале реплики: «Я имею в виду, ...» → «Ну, ...».
    if en.len() > 2 && en[0] == "i" && en[1] == "mean" && phrase_closed(&en_toks[..en_toks.len().min(8)], &["i", "mean"]) {
        if let Some((i, _)) = first_word_with_next(toks) {
            let end = match_seq(toks, i, &["я", "имею", "в", "виду"]).or_else(|| match_seq(toks, i, &["имею", "в", "виду"]));
            if let Some(end) = end.filter(|&e| next_char(toks, e) == Some(',')) {
                let src = toks[i].as_str().to_string();
                toks.splice(i..=end, [Tok::Word(with_first(&src, "ну"))]);
            }
        }
    }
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
    let hyphens = low.matches('-').count();
    if n >= 3 && hyphens != 1 && low.chars().all(|c| matches!(c, 'м' | '-')) {
        return Some("мм");
    }
    // «ммммлн», «мммнгх», «ллнн»: такой стон по-русски не прочитать.
    if n >= 4 && low.starts_with(['м', 'л']) && low.ends_with(['н', 'л']) && low.chars().all(|c| matches!(c, 'м' | 'н' | 'л')) || n >= 5 && low.starts_with("мм") && low.contains('н') && low.chars().all(|c| matches!(c, 'м' | 'н' | 'л' | 'г' | 'х')) {
        return Some("ммм");
    }
    if n >= 2 && low.chars().all(|c| c == 'э') {
        return Some("э-э");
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
        // «sign», «chucke» — опечатки авторов.
        "sigh" | "sighs" | "sign" | "signs" => "вздыхает",
        "chuckle" | "chuckles" | "chucke" | "chukle" => "усмехается",
        "soft chuckle" => "тихо усмехается",
        "mischievous chuckle" => "лукаво усмехается",
        "giggle" | "giggles" | "giggling" | "snicker" | "snickers" => "хихикает",
        "exhale" | "exhales" => "выдыхает",
        "deep exhale" => "глубоко выдыхает",
        "inhale" | "inhales" => "вдыхает",
        "sharp inhale" => "резко вдыхает",
        "chuckling" => "посмеивается",
        "under breath" | "under her breath" | "under his breath" => "себе под нос",
        "deep inhale" | "deep breath" => "глубоко вдыхает",
        "huffs" | "huffing" => "пыхтит",
        "snort" | "snorts" | "scoff" | "scoffs" | "chuffs" => "фыркает",
        "gasp" | "gasps" => "ахает",
        "ahem" | "clears throat" => "откашливается",
        "cough" | "coughs" | "cough cough" => "кашляет",
        "groan" | "groans" | "moan" | "moans" | "moaning" => "стонет",
        "grunt" | "grunts" | "grunting" => "кряхтит",
        "whimper" | "whimpers" => "скулит",
        "bark" | "barks" => "лает",
        "howl" | "howls" => "воет",
        "growl" | "growls" => "рычит",
        "hiss" | "hisses" => "шипит",
        "shriek" | "shrieks" | "shrieking" => "визжит",
        "snore" | "snores" | "snoring" => "храпит",
        "sniffing" => "принюхивается",
        "whisper" | "whispers" | "whispering" => "шёпотом",
        "mumbling" | "mumbles" => "бормочет",
        "fast mumbling" => "быстро бормочет",
        "cheering" | "cheers" => "радостные крики",
        "phew" => "фух",
        "snivel" | "snivels" => "шмыгает носом",
        "gulp" | "gulps" | "glup" => "сглатывает",
        "sniff" | "sniffs" | "snif" => "шмыгает",
        "hic" | "hiccup" => "икает",
        "sip" | "sips" => "отпивает",
        "knock" | "knock knock" => "тук-тук",
        "breathing" | "breathes" => "дышит",
        "sob" | "sobs" => "всхлипывает",
        "sobbing" => "рыдает",
        "yawn" | "yawns" => "зевает",
        "laugh" | "laughs" => "смеётся",
        "muffled laughter" => "приглушённо смеётся",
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
        .filter(|&(a, b)| !(s[a..b].starts_with(char::is_whitespace) && s[..a - 1].ends_with(char::is_alphabetic)))
        .collect()
}

/// Звук или действие в звёздочках: «*Сопля*» → «*шмыгает носом*».
fn fix_stage_directions(orig: &str, text: &str) -> String {
    let marks_only = orig.contains('*') && orig.split('*').skip(1).all(|after| !after.starts_with(char::is_alphabetic));
    if marks_only {
        return fix_marked_actions(orig, text);
    }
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

fn marked_word(head: &str) -> &str {
    let body = head.trim_end_matches(['.', '…', '~', '!']);
    let at = body.char_indices().rev().take_while(|(_, c)| c.is_alphabetic() || *c == '-').last().map_or(body.len(), |(i, _)| i);
    &body[at..]
}

fn fix_marked_actions(orig: &str, text: &str) -> String {
    let en: Vec<&str> = orig.split('*').collect();
    let ru: Vec<&str> = text.split('*').collect();
    if en.len() != ru.len() {
        return text.to_string();
    }
    let mut out = String::with_capacity(text.len() + 16);
    for (i, part) in ru.iter().enumerate() {
        if i > 0 {
            out.push('*');
        }
        let word = en.get(i).filter(|_| i + 1 < ru.len()).map_or("", |head| marked_word(head));
        let found = marked_word(part);
        match stage_direction(&word.to_lowercase()) {
            Some(v) if !found.is_empty() => {
                let at = found.as_ptr() as usize - part.as_ptr() as usize;
                out.push_str(&part[..at]);
                let upper = found.chars().next().is_some_and(char::is_uppercase);
                out.push_str(&if upper { capitalize(v) } else { v.to_string() });
                out.push_str(&part[at + found.len()..]);
            }
            _ => out.push_str(part),
        }
    }
    out
}

/// Пункт меню — действие, а не приказ.
fn menu_choice(orig: &str) -> Option<&'static str> {
    let key = orig.trim().trim_end_matches(['.', '!', '…']).to_lowercase();
    Some(match key.as_str() {
        "say nothing" => "Промолчать",
        "go back" => "Назад",
        "sit" => "Сесть",
        "enter" => "Войти",
        "approach" => "Подойти",
        "show" => "Показать",
        "update" => "Обновить",
        "joke" | "funny response" => "Отшутиться",
        "flirt" | "be flirty" | "flirty response" => "Пофлиртовать",
        "tease her" => "Поддразнить её",
        "check her out" => "Оценить её",
        "turn her down" => "Отказать ей",
        "decline" | "decline offer" | "refuse" => "Отказаться",
        "apologize" => "Извиниться",
        "play along" => "Подыграть",
        "be cordial" | "cordial" => "Вежливо",
        "give in" => "Сдаться",
        "hold out" => "Держаться",
        "maybe not" => "Пожалуй, нет",
        "maybe next time" => "В другой раз",
        "better not" | "i'd better not" => "Лучше не надо",
        "pet" => "Погладить",
        "cum" => "Кончить",
        "cum inside" => "Кончить внутрь",
        "cum outside" => "Кончить наружу",
        "pull out" => "Вытащить",
        "just the tip" => "На полшишечки",
        "doggy" | "doggystyle" | "doggy style" => "Раком",
        "anal" => "Анал",
        "leave" => "Уйти",
        "leave room" | "leave the room" => "Выйти из комнаты",
        "don't" => "Не надо",
        "stay" => "Остаться",
        "do you want to save?" => "Сохранить игру?",
        _ => return None,
    })
}

/// После этих слов «все» — всегда «всё».
const VSYO_NEXT: &[&str] = &[
    "ещё", "еще", "равно", "же", "это", "хорошо", "нормально", "идёт", "идет", "прошло", "будет", "было",
    "остальное", "время", "началось", "закончилось", "понятно", "готово", "получится", "получилось",
    "случилось", "изменилось", "стало", "кончено",
];

/// «всё моё», «всё пойдёт», «всё сложилось»: дальше слово в единственном числе.
fn neuter_next(w: &str) -> bool {
    const NOT: &[&str] = &["более", "далее", "менее", "нет", "лет", "привет", "совет", "ответ", "свет", "двое", "трое", "вместе", "мое", "ее", "её", "уже", "вроде"];
    if w == "моё" || w == "твоё" || w == "наше" || w == "возможное" || w == "такое" {
        return true;
    }
    w.chars().count() >= 4 && !NOT.contains(&w) && ["ое", "ет", "ёт", "ит", "ется", "ётся", "ится", "лось"].iter().any(|e| w.ends_with(e))
}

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
            &["whole", "thing"],
        ]
        .iter()
        .any(|p| has_phrase(en, p));
    let all_people = [&["we", "are", "all"][..], &["we're", "all"], &["you", "are", "all"], &["you're", "all"], &["they", "are", "all"], &["they're", "all"], &["we", "all"], &["you", "all"], &["they", "all"]]
        .iter()
        .any(|p| has_phrase(en, p));
    let all_people = all_people && !has_phrase(en, &["all", "right"]);
    let everyone_ok = all_people
        || ["everyone", "everybody"].iter().any(|who| has_phrase(en, &["is", who]) || ["is", "ok", "okay", "alright", "fine", "well"].iter().any(|then| has_phrase(en, &[who, then])))
        || en.iter().any(|w| matches!(w.as_str(), "everyone's" | "everybody's"));
    let en_people = en.iter().any(|w| matches!(w.as_str(), "everyone" | "everybody" | "everyone's" | "everybody's" | "them" | "y'all"))
        || [&["you", "all"][..], &["we", "all"], &["they", "all"], &["all", "of", "you"], &["all", "of", "us"], &["you", "guys"]]
            .iter()
            .any(|p| has_phrase(en, p));
    for i in 0..toks.len() {
        let low = word_low(toks, i);
        let next = next_word_idx(toks, i);
        let next_low = next.map(|j| word_low(toks, j)).unwrap_or_default();
        if low == "всё" && all_people && matches!(prev_word_low(toks, i).as_str(), "мы" | "вы" | "они") && matches!(next_low.as_str(), "здесь" | "тут" | "вместе" | "в" | "заняты" | "были" | "будем" | "будете" | "будут") {
            let src = toks[i].as_str().to_string();
            toks[i] = Tok::Word(with_case(&src, "все"));
            continue;
        }
        let head = match low.strip_suffix("все") {
            Some("") => "",
            Some("в-") => "в-",
            _ => continue,
        };
        let after = next.and_then(|j| next_word_idx(toks, j)).map(|j| word_low(toks, j)).unwrap_or_default();
        // «все хорошо знают»: речь о людях.
        let people_verb = matches!(next_low.as_str(), "хорошо" | "нормально" | "это") && looks_plural(&after) && !(next_low == "это" && en_all && !all_people);
        let fixed_next = VSYO_NEXT.contains(&next_low.as_str()) && !people_verb;
        let in_order = next_low == "в" && after == "порядке" && !everyone_ok;
        let by_en = en_all && !en_people && !looks_plural(&next_low);
        let prev = prev_word_low(toks, i);
        let sign = next_char(toks, i);
        let that = sign == Some(',') && toks.get(i + 2).is_some_and(|t| t.as_str() == " ") && word_low(toks, i + 3) == "что";
        let closed = matches!(sign, None | Some('.' | '!' | '?' | ',' | '…' | ')'));
        let doing = matches!(prev.as_str(), "сделаю" | "сделал" | "сделала" | "сделали" | "сделать" | "сделаем" | "сделает" | "сделай" | "делаю" | "делать" | "делает" | "делаешь" | "делал" | "делала" | "сделаешь") && (closed || next_low == "возможное");
        let ended = closed && (prev == "и" && i.checked_sub(4).is_some_and(|k| word_low(toks, k) == "вот") || prev == "это");
        let lone = closed && !that && sign != Some('?') && prev.is_empty() && opens_clause(toks, i) && !en_people;
        let growing = matches!(prev.as_str(), "становится" | "стало" | "становилось" | "станет") && (next_low.ends_with("ее") || matches!(next_low.as_str(), "больше" | "меньше" | "хуже" | "лучше" | "тише" | "ближе" | "дальше" | "выше"));
        if fixed_next || in_order || by_en || that || doing || ended || lone || growing || neuter_next(&next_low) {
            let src = toks[i].as_str().to_string();
            toks[i] = Tok::Word(with_case(&src, &format!("{head}всё")));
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
            "белье" | "жилье" | "вранье" | "нытье" | "ружье" | "копье" | "старье" | "питье" => {
                let located = (i.saturating_sub(6)..i).any(|k| matches!(word_low(toks, k).as_str(), "в" | "во" | "на" | "о" | "об" | "при"));
                (!located).then(|| match low.as_str() {
                    "белье" => (i, "бельё"),
                    "жилье" => (i, "жильё"),
                    "вранье" => (i, "враньё"),
                    "нытье" => (i, "нытьё"),
                    "ружье" => (i, "ружьё"),
                    "копье" => (i, "копьё"),
                    "старье" => (i, "старьё"),
                    _ => (i, "питьё"),
                })
            }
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
    let base = body.trim_end_matches(['.', '…', '-', '?', '!']);
    if body.ends_with('—') || !base.trim_end().chars().last().is_some_and(|c| c.is_alphabetic() || c == ']' || c == '}') {
        return text.to_string();
    }
    format!("{}—{}", base.trim_end(), tags)
}

/// Правила черновика по принятым правкам редактора. `kind` — say, menu, ui, narr.
/// Замены, найденные в правках трёх игр и проверенные на строках, которых не было при поиске.
/// `master` / `mistress` в обращении («Yes, master~», «my master») — «господин» / «госпожа»,
/// а не «хозяин», «мастер» или «любовница». «The master's», «Master Kor» не трогаем.
fn fix_master(orig: &str, toks: &mut Vec<Tok>) {
    let en = tokenize(orig);
    let (mut he, mut she) = (false, false);
    for i in 0..en.len() {
        let w = match &en[i] {
            Tok::Word(w) => w.to_lowercase(),
            _ => continue,
        };
        if w != "master" && w != "mistress" {
            continue;
        }
        let after = match en.get(i + 1) {
            None => true,
            Some(Tok::Other(s)) => s.trim_start().starts_with([',', '.', '!', '?', '~', '…']) || s.trim().is_empty() && i + 2 >= en.len(),
            Some(Tok::Word(_)) => false,
        };
        let before = en[..i].iter().rev().find(|t| !t.as_str().trim().is_empty());
        let mine = matches!(before, Some(Tok::Word(p)) if matches!(p.to_lowercase().as_str(), "my" | "your"));
        if !after && !mine {
            return;
        }
        if w == "master" {
            he = true;
        } else {
            she = true;
        }
    }
    const HE: &[(&str, &str)] = &[
        ("хозяин", "господин"), ("хозяина", "господина"), ("хозяину", "господину"), ("хозяином", "господином"), ("хозяине", "господине"),
        ("мастер", "господин"), ("мастера", "господина"), ("мастеру", "господину"), ("мастером", "господином"), ("мастере", "господине"),
    ];
    const SHE: &[(&str, &str)] = &[
        ("любовница", "госпожа"), ("любовницу", "госпожу"), ("любовницей", "госпожой"), ("любовницы", "госпожи"), ("любовнице", "госпоже"),
        ("хозяйка", "госпожа"), ("хозяйку", "госпожу"), ("хозяйкой", "госпожой"), ("хозяйки", "госпожи"), ("хозяйке", "госпоже"),
    ];
    for tok in toks.iter_mut() {
        if let Tok::Word(w) = tok {
            let low = w.to_lowercase();
            let hit = he.then(|| HE.iter().find(|(a, _)| *a == low)).flatten().or_else(|| she.then(|| SHE.iter().find(|(a, _)| *a == low)).flatten());
            if let Some((_, to)) = hit {
                *w = with_first(w, to);
            }
        }
    }
}

/// Одиночное «Fuck!» — «Блядь!», а не смягчённое «Чёрт!» или «Ебать!»; «Fu-u-uck…» — «Бля-я-ядь…».
fn fix_fuck(orig: &str, toks: &mut Vec<Tok>) {
    let is_fuck = |w: &str| {
        let mut s = w.to_lowercase();
        while s.starts_with("f-") {
            s = s[2..].to_string();
        }
        let s: String = s.chars().filter(|&c| c != '-').collect();
        let b = s.trim_start_matches('f');
        let c = b.trim_start_matches('u');
        let d = c.trim_start_matches('c');
        s.starts_with('f') && b.starts_with('u') && d.starts_with('k') && d.trim_start_matches('k').is_empty()
    };
    let ends = |t: Option<&Tok>| match t {
        None => true,
        Some(t) => t.as_str().trim_start().starts_with(['.', '!', '?', '…']),
    };
    let en = tokenize(orig);
    let alone: Vec<usize> = (0..en.len())
        .filter(|&i| matches!(&en[i], Tok::Word(w) if is_fuck(w)))
        .filter(|&i| {
            // Знаки между прошлым словом и «fuck»: «But... fuck.» — ещё та же фраза, там «чёрт» уместен.
            let gap: String = en[..i].iter().rev().take_while(|t| matches!(t, Tok::Other(_))).map(|t| t.as_str()).collect::<Vec<_>>().into_iter().rev().collect();
            let gap = gap.trim_end();
            let starts = en[..i].iter().all(|t| matches!(t, Tok::Other(_)))
                || (gap.ends_with(['.', '!', '?', '*', '"']) && !gap.contains("..") && !gap.contains('…'));
            starts && ends(en.get(i + 1))
        })
        .collect();
    if alone.len() != 1 {
        return;
    }
    let word = match &en[alone[0]] {
        Tok::Word(w) => w.to_lowercase(),
        _ => return,
    };
    let stretch = word.contains("uu") || word.contains("u-u");
    let soft = |w: &str| {
        let l = w.to_lowercase();
        let base = match l.char_indices().nth(1) {
            Some((k, '-')) => l[k + 1..].to_string(),
            _ => l.clone(),
        };
        matches!(base.as_str(), "чёрт" | "черт" | "ебать" | "блин" | "фу-у-у" | "фууу")
    };
    let hits: Vec<usize> = (0..toks.len())
        .filter(|&i| matches!(&toks[i], Tok::Word(w) if soft(w)))
        .filter(|&i| ends(toks.get(i + 1)))
        .collect();
    if hits.len() != 1 {
        return;
    }
    let i = hits[0];
    let old = toks[i].as_str().to_string();
    let stutter = old.chars().nth(1) == Some('-') && !old.to_lowercase().starts_with("фу-");
    let mut s = String::new();
    if stutter {
        s.push_str("б-");
    }
    s.push_str(if stretch { "бля-я-ядь" } else { "блядь" });
    let s = if old.chars().filter(|c| c.is_alphabetic()).count() > 1 && !old.chars().any(char::is_lowercase) {
        s.to_uppercase()
    } else {
        with_first(&old, &s)
    };
    toks[i] = Tok::Word(s);
}

/// `AI` в английском — «ИИ», а не «искусственный интеллект» в любом падеже.
fn fix_ai(en: &[String], toks: &mut Vec<Tok>) {
    if !en.iter().any(|w| w == "ai" || w == "ai's") {
        return;
    }
    let mut i = 0;
    while i < toks.len() {
        if word_low(toks, i).starts_with("искусственн") {
            if let Some(j) = (i + 1..toks.len()).find(|&j| !toks[j].as_str().trim().is_empty()) {
                if j == i + 2 && word_low(toks, j).starts_with("интеллект") {
                    toks.splice(i..=j, [Tok::Word("ИИ".to_string())]);
                }
            }
        }
        i += 1;
    }
}

/// 0 — где угодно, 1 — только в начале фразы, 2 — только перед знаком препинания,
/// 3 — только после «мне/тебе/вам/нам», 4 — только если в строке нет других «я/он/она/мы/они»,
/// 5 — только если фраза продолжается («Скажи мне, что…», но не «Скажи мне.»).
/// Английский: `need` — нужен хотя бы один оборот, `deny` — ни одного («Indeed!» оставляет «Действительно!»).
const MINED: &[(&[&str], &str, u8, &[&str], &[&str])] = &[
    (&["ой", "!"], "о!", 1, &["oh"], &[]),
    (&["пыхтит"], "тяжело дышит", 0, &[], &[]),
    (&["я", "уверен"], "уверен", 1, &[], &[]),
    (&["какого", "черта"], "какого хрена", 0, &[], &[]),
    (&["(", "тихий", "шёпот"], "(тихим шёпотом", 0, &[], &[]),
    (&["окей"], "ладно", 0, &["okay", "ok"], &[]),
    (&["ладно", ",", "хорошо"], "ладно, ладно", 0, &[], &[]),
    (&["ты", "можешь"], "можешь", 1, &[], &[]),
    (&["мне", "жаль"], "прости", 2, &[], &["sorry you", "sorry that", "sorry to", "sorry about", "sorry for"]),
    (&["действительно"], "правда", 0, &[], &["indeed"]),
    (&["о", ",", "нет"], "о нет", 0, &[], &[]),
    (&["или", "что-то", "в", "этом", "роде"], "или что-то такое", 0, &[], &[]),
    (&["к", "черту"], "к чёрту", 0, &[], &[]),
    (&["я", "кончу"], "я сейчас кончу", 0, &[], &[]),
    (&["перестань"], "хватит", 0, &[], &["stop it", "knock it", "cut it"]),
    (&["–", "это"], "— это", 0, &[], &[]),
    (&["как", "будто"], "будто", 0, &[], &[]),
    (&["покажи", "мне"], "покажи", 0, &[], &[]),
    (&["можем", "ли", "мы"], "можем", 0, &[], &[]),
    (&["несколько", "часов"], "пару часов", 0, &["few"], &[]),
    (&["скажи", "мне"], "скажи", 5, &[], &[]),
    (&["ааа"], "ахх", 0, &[], &[]),
    (&["подожди", ","], "погоди,", 0, &[], &[]),
    (&["вместо", "того", ","], "вместо того", 0, &[], &[]),
    (&["смотри", "."], "слушай.", 0, &[], &[]),
    (&["это", "нравится"], "нравится", 3, &[], &[]),
    (&["если", "ты", "не"], "если не", 4, &[], &[]),
    (&["позволь", "мне"], "дай мне", 1, &[], &[]),
    (&["конечно", ",", "ты", "можешь"], "конечно, можешь", 0, &[], &[]),
    (&["собираюсь", "кончить"], "сейчас кончу", 0, &["cum"], &[]),
    // «You're dismissed» — отпускают, а не увольняют.
    (&["уволены"], "свободны", 0, &["dismissed"], &["fired"]),
    (&["уволен"], "свободен", 0, &["dismissed"], &["fired"]),
    (&["уволена"], "свободна", 0, &["dismissed"], &["fired"]),
];

/// Токены подряд, между ними только пробелы. Слова без учёта регистра, знаки — как есть.
fn match_mined(toks: &[Tok], i: usize, seq: &[&str]) -> Option<usize> {
    let mut at = i;
    for (k, w) in seq.iter().enumerate() {
        if k > 0 {
            at = (at + 1..toks.len()).find(|&j| !toks[j].as_str().chars().all(char::is_whitespace))?;
        }
        let ok = match toks.get(at)? {
            Tok::Word(s) => s.to_lowercase() == *w,
            Tok::Other(s) => s == w,
        };
        if !ok {
            return None;
        }
    }
    Some(at)
}

fn fix_mined(en: &[String], toks: &mut Vec<Tok>) {
    // «я не расстроюсь, если ты не захочешь»: без «ты» непонятно, о ком речь.
    let others = (0..toks.len()).any(|j| matches!(word_low(toks, j).as_str(), "я" | "он" | "она" | "мы" | "они"));
    let said = |list: &[&str]| list.iter().any(|ph| has_phrase(en, &ph.split(' ').collect::<Vec<_>>()));
    for (seq, to, place, need, deny) in MINED {
        if (!need.is_empty() && !said(need)) || said(deny) {
            continue;
        }
        let mut i = 0;
        while i < toks.len() {
            let glued = i > 0 && matches!(toks[i - 1], Tok::Word(_)) && matches!(toks[i], Tok::Word(_));
            let Some(end) = match_mined(toks, i, seq).filter(|_| !glued) else {
                i += 1;
                continue;
            };
            let free = match place {
                1 => opens_clause(toks, i),
                2 => matches!(next_char(toks, end), Some('.' | '!' | '?' | ',' | '…') | None),
                3 => matches!(prev_word_low(toks, i).as_str(), "мне" | "тебе" | "вам" | "нам"),
                4 => !others,
                5 => match toks.get(end + 1).map(|t| t.as_str()) {
                    Some(",") => true,
                    Some(" ") => matches!(toks.get(end + 2), Some(Tok::Word(_))),
                    _ => false,
                },
                _ => true,
            };
            if !free {
                i += 1;
                continue;
            }
            let src = toks[i].as_str().to_string();
            let caps = |s: &str| s.chars().filter(|c| c.is_alphabetic()).count() > 1 && !s.chars().any(char::is_lowercase);
            let loud = caps(&join(&toks[i..=end]));
            let repl = if loud { to.to_uppercase() } else if src.starts_with(char::is_uppercase) { with_first(&src, to) } else { to.to_string() };
            toks.splice(i..=end, [Tok::Word(repl)]);
            i += 1;
        }
    }
}

pub(crate) fn apply_learned_ru(orig: &str, text: &str, kind: &str) -> String {
    if kind == "menu" {
        if let Some(v) = menu_choice(orig) {
            let tail = text.trim_end_matches(['.', '!', '…']);
            let end = if v.ends_with('?') { "" } else { &text[tail.len()..] };
            return format!("{v}{end}");
        }
    }
    if text.trim().is_empty() {
        return text.to_string();
    }
    if kind == "ui" {
        let mut toks = tokenize(text);
        fix_yo_words(&mut toks);
        return join(&toks);
    }
    // «Shall we?» Google отдаёт с пропуском: «А не ___ ли нам?»
    let staged = fix_stage_directions(orig, &text.replace("А не ___ ли нам", "Ну что, начнём"));
    let en = en_words(orig);
    let en_has = |w: &str| en.iter().any(|x| x == w);
    let mut toks = tokenize(&staged);

    let en_toks = tokenize(orig);
    let moaning = en.iter().any(|w| is_moan_en(w));
    let all_of = |w: &str, first: char, rest: char| {
        w.len() >= 2 && w.starts_with(first) && w[1..].chars().all(|c| c == rest)
    };
    let umm = en.iter().any(|w| all_of(w, 'u', 'm')) && !en.iter().any(|w| all_of(w, 'h', 'm') || w.starts_with("uh") || w.starts_with("mhm"));
    let great = phrase_closed(&en_toks, &["great"]);
    let right = has_phrase(&en, &["oh", "right"]) || (en.first().is_some_and(|w| w == "right") && first_word_with_next(&en_toks).is_some_and(|(_, c)| matches!(c, '.' | '!' | ',' | '…')));
    let ah_right = en.len() > 1 && en[0] == "oh" && en[1] == "right";
    let possible = en.iter().any(|w| w.starts_with("possib"));
    let maybe = en_has("maybe") && !possible;
    let probably = en_has("probably") && !en_has("maybe") && !possible;
    let en_ooh = en.iter().any(|w| w.len() >= 3 && w.starts_with("oo") && w.chars().all(|c| matches!(c, 'o' | 'h')));
    let ugh = en.first().is_some_and(|w| w == "ugh") && !en.iter().any(|w| matches!(w.as_str(), "gross" | "disgusting" | "nasty" | "smell" | "smells" | "stink" | "stinks" | "reek" | "reeks" | "ew" | "eww"));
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
                "вау" if en_has("wow") || en_has("whoa") || en_has("woah") => Some("ого".into()),
                "дерьмо" if en_has("shit") => {
                    let closed = matches!(next_char(&toks, i), Some('.' | '!' | ',' | '?' | '…' | ')') | None);
                    (closed && opens_clause(&toks, i)).then(|| "чёрт".into())
                }
                "большой" | "великолепно" | "здорово" if great => {
                    let closed = matches!(next_char(&toks, i), Some('.' | '!' | ',' | '…'));
                    (closed && opens_clause(&toks, i)).then(|| "отлично".into())
                }
                "хм" | "хмм" | "хммм" | "гм" if umm => Some("эм".into()),
                "верно" if right && next_char(&toks, i) != Some('?') => Some("точно".into()),
                "ой" if en.first().is_some_and(|w| w == "oi") && next_char(&toks, i) == Some('!') => Some("эй".into()),
                "ох" | "фу" | "блин" if ugh && first_word_with_next(&toks).is_some_and(|(f, _)| f == i) => Some("угх".into()),
                "ой" | "оу" if en_has("ow") => Some("ай".into()),
                "нет" if en_has("nope") && matches!(next_char(&toks, i), Some('.' | '!' | ',' | '…')) => Some("неа".into()),
                w if w.chars().count() >= 4 && w.starts_with('э') && w.chars().skip(1).all(|c| c == 'м') => Some("эм".into()),
                "о" | "ой" | "ох" if ah_right && opens_clause(&toks, i) && next_char(&toks, i) == Some(',') => Some("а".into()),
                "все-таки" => Some("всё-таки".into()),
                "возможно" | "вероятно" if probably => Some("наверное".into()),
                "возможно" if maybe => {
                    let fixed = toks[..i].iter().rev().find(|t| !t.as_str().trim().is_empty()).is_some_and(
                        |t| matches!(t.as_str().to_lowercase().as_str(), "это" | "если" | "как" | "насколько" | "не" | "вполне" | "всё" | "все"),
                    );
                    (!fixed).then(|| "может".into())
                }
                w if en_ooh && w.chars().count() >= 3 && w.trim_end_matches('х').chars().all(|c| c == 'о') => Some("о-о".into()),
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

    // «*вздыхает* Хорошо, ...», «Ха-ха, окей»: согласие после звука, а не в самом начале.
    let sound_en = |w: &str| matches!(w, "haha" | "hahaha" | "heh" | "hah" | "oh" | "well" | "um" | "uh" | "yeah" | "sigh" | "sighs" | "chuckle" | "chuckles" | "giggle" | "giggles" | "exhale" | "exhales");
    let sound_ru = |w: &str| {
        w.starts_with("ха-") || matches!(w, "хех" | "ха" | "о" | "ой" | "ох" | "ну" | "эм" | "э-э" | "да" | "ага" | "вздыхает" | "усмехается" | "хихикает" | "выдыхает")
    };
    if let Some(k) = en.iter().position(|w| !sound_en(w)).filter(|&k| k > 0) {
        if matches!(en[k].as_str(), "alright" | "okay" | "ok") {
            let word = (0..toks.len()).find(|&i| matches!(toks[i], Tok::Word(_)) && !sound_ru(&word_low(&toks, i)));
            if let Some(i) = word.filter(|&i| matches!(word_low(&toks, i).as_str(), "хорошо" | "окей") && matches!(next_char(&toks, i), Some('.' | '!' | ',' | '…'))) {
                let src = toks[i].as_str().to_string();
                toks[i] = Tok::Word(with_case(&src, "ладно"));
            }
        }
    }

    if let (Some((ei, enext)), Some((ri, _))) = (first_word_with_next(&en_toks), first_word_with_next(&toks)) {
        let lead = word_low(&en_toks, ei);
        let ru_low = word_low(&toks, ri);
        let agree = matches!(lead.as_str(), "alright" | "okay" | "ok") && ru_low == "хорошо";
        let fine = lead == "fine" && !enext.is_whitespace() && matches!(ru_low.as_str(), "отлично" | "хорошо" | "прекрасно");
        let nah = lead == "nah" && ru_low == "нет" && matches!(next_char(&toks, ri), Some('.' | ',' | '…'));
        if agree || fine || nah {
            let src = toks[ri].as_str().to_string();
            toks[ri] = Tok::Word(with_case(&src, if nah { "не" } else { "ладно" }));
        }
    }

    // «Let's see what you're made of» → «Посмотрим, на что ты способен».
    if has_phrase(&en, &["let's", "see"]) {
        replace_run(&mut toks, &["давай", "посмотрим"], "посмотрим");
    }
    if has_phrase(&en, &["you're", "made", "of"]) {
        replace_run(&mut toks, &["из", "чего", "ты", "сделан"], "на что ты способен");
        replace_run(&mut toks, &["из", "чего", "ты", "сделана"], "на что ты способна");
    }
    fix_phrases(&en, &en_toks, &mut toks);
    fix_vsyo(&en, &mut toks);
    fix_yo(&mut toks);
    fix_yo_words(&mut toks);
    fix_mined(&en, &mut toks);
    fix_ai(&en, &mut toks);
    fix_fuck(orig, &mut toks);
    fix_master(orig, &mut toks);
    fix_dots(&fix_cut_off(orig, &join(&toks)))
}
