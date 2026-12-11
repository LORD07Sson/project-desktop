//! Род говорящего там, где «я» стоит далеко или пропущено: «я, честно говоря, не думал»,
//! «Извини, забыл предупредить». Близкие случаи уже правит `fix_female_first_person`.

use crate::renpy_translate::adjust_past_verb_gender_ru;

/// Слова, которые бывают подлежащим вместо «я».
const OTHER_SUBJECT: &[&str] = &[
    "ты", "он", "она", "оно", "мы", "вы", "они", "кто", "никто", "кто-то", "кто-нибудь", "каждый", "всякий", "что-то",
    "который", "тот", "этот", "сам", "один", "ничто", "другой", "весь", "мой", "твой", "наш", "ваш",
];

/// Могут стоять между началом фразы и глаголом, подлежащим не бывают.
const FILLER: &[&str] = &[
    "не", "ни", "и", "а", "но", "да", "ну", "вот", "уже", "ещё", "тоже", "также", "просто", "только", "даже", "давно", "всегда",
    "никогда", "потом", "затем", "сначала", "чуть", "почти", "едва", "как", "что", "пока", "когда", "если", "то", "бы", "же",
    "действительно", "реально", "правда", "честно", "наконец", "наконец-то", "снова", "опять", "случайно", "специально", "вчера",
    "сегодня", "недавно", "раньше", "всё", "все", "так", "вообще", "немного", "особо", "совсем", "точно", "должно", "быть",
    "об", "этом", "это", "тебя", "тебе", "меня", "мне", "его", "её", "их", "ему", "ей", "им", "вас", "вам", "себя", "себе", "чего", "потому", "хотя", "или", "кажется",
];

#[derive(Clone, Copy, PartialEq)]
enum Kind {
    Word,
    Break,
    Other,
}

fn split(text: &str) -> Vec<(String, Kind)> {
    let chars: Vec<char> = text.chars().collect();
    let mut out = Vec::new();
    let mut i = 0;
    while i < chars.len() {
        let start = i;
        let close = match chars[i] {
            '{' => Some('}'),
            '[' => Some(']'),
            _ => None,
        };
        if let Some(len) = close.and_then(|end| chars[i..].iter().position(|&c| c == end)) {
            i += len + 1;
            // Переменная вроде [name] сама бывает подлежащим.
            let kind = if chars[start] == '[' { Kind::Word } else { Kind::Other };
            out.push((chars[start..i].iter().collect(), kind));
        } else if chars[i].is_alphabetic() {
            while i < chars.len() && (chars[i].is_alphabetic() || (chars[i] == '-' && chars.get(i + 1).is_some_and(|c| c.is_alphabetic()))) {
                i += 1;
            }
            out.push((chars[start..i].iter().collect(), Kind::Word));
        } else {
            i += 1;
            let kind = if matches!(chars[start], '.' | ',' | '!' | '?' | '…' | ';' | ':' | '(' | ')' | '—' | '–' | '«' | '»' | '"' | '*' | '\n') { Kind::Break } else { Kind::Other };
            out.push((chars[start].to_string(), kind));
        }
    }
    out
}

/// В оригинале говорят о себе и нет другого деятеля, к которому мог бы относиться глагол.
fn only_self(orig: &str) -> bool {
    let low = orig.replace('’', "'");
    let mut me = false;
    for w in low.split(|c: char| !(c.is_ascii_alphanumeric() || c == '\'')).filter(|w| !w.is_empty()) {
        if matches!(w, "I" | "I'm" | "I've" | "I'd" | "I'll") {
            me = true;
        } else if matches!(
            w.to_ascii_lowercase().as_str(),
            "he" | "she" | "he's" | "she's" | "he'd" | "she'd" | "it" | "it's" | "who" | "who's" | "someone" | "somebody" | "everyone" | "nobody" | "guy" | "man" | "dude" | "father" | "dad" | "brother"
        ) {
            return false;
        }
    }
    me
}

/// «Forgot to tell you», «Understood.»: о себе, но без «I».
fn drops_i(orig: &str) -> bool {
    let words: Vec<String> = orig
        .split(|c: char| !(c.is_ascii_alphanumeric() || c == '\''))
        .filter(|w| !w.is_empty())
        .take(3)
        .map(str::to_ascii_lowercase)
        .collect();
    let head = words.iter().find(|w| !matches!(w.as_str(), "just" | "only" | "almost" | "so" | "oh" | "and" | "but" | "well" | "yeah" | "okay" | "also"));
    head.is_some_and(|w| matches!(w.as_str(), "understood" | "heard" | "told" | "forgot" | "thought" | "figured" | "wanted" | "saw"))
}

/// «предел», «отдел»: похожи на глагол, но перед ними определение или предлог.
fn noun_position(prev: Option<&String>) -> bool {
    prev.is_some_and(|p| {
        ["ый", "ий", "ого", "его"].iter().any(|e| p.ends_with(e) && p != "его")
            || matches!(p.as_str(), "мой" | "свой" | "твой" | "наш" | "ваш" | "весь" | "такой" | "какой" | "другой" | "в" | "на" | "за" | "под" | "про" | "через" | "из" | "с" | "к" | "от" | "до" | "для" | "о")
    })
}

pub(crate) fn fix_far_first_person(orig: &str, text: &str) -> String {
    // Чужая речь в кавычках остаётся как есть.
    if text.contains('«') {
        return text.to_string();
    }
    let alone = only_self(orig);
    let dropped = drops_i(orig);
    if !dropped && !orig.contains('I') {
        return text.to_string();
    }
    let mut toks = split(text);
    let mut changed = false;
    // Кто действовал в прошлой части предложения, кроме «я».
    let mut other_before = false;
    let mut i = 0;
    while i < toks.len() {
        let end = (i..toks.len()).find(|&j| toks[j].1 == Kind::Break).unwrap_or(toks.len());
        let words: Vec<usize> = (i..end).filter(|&j| toks[j].1 == Kind::Word).collect();
        let low: Vec<String> = words.iter().map(|&j| toks[j].0.to_lowercase()).collect();
        let me = low.iter().position(|w| w == "я");
        let other = low.iter().position(|w| OTHER_SUBJECT.contains(&w.as_str()) || w.starts_with('['));
        for (k, &j) in words.iter().enumerate() {
            if !is_past(&low[k]) || noun_position(k.checked_sub(1).map(|p| &low[p])) {
                continue;
            }
            let Some(fem) = adjust_past_verb_gender_ru(&toks[j].0, true).filter(|f| *f != toks[j].0) else { continue };
            let near_me = me.is_some_and(|m| m < k && other.is_none_or(|o| o < m));
            let opens = me.is_none()
                && other.is_none()
                && !other_before
                && low[..k].iter().all(|w| FILLER.contains(&w.as_str()))
                && !low[..k].iter().any(|w| w == "меня")
                // «Вечер, безусловно, был приятным»
                && low[k] != "был";
            let next_is_name = words.get(k + 1).is_some_and(|&n| toks[n].0.chars().next().is_some_and(char::is_uppercase));
            if near_me || (opens && !next_is_name && (alone || dropped)) {
                toks[j].0 = fem;
                changed = true;
            }
        }
        if !words.is_empty() {
            let lone_name = words.len() == 1 && i > 0 && toks[words[0]].0.chars().next().is_some_and(char::is_uppercase);
            // «Спасибо, что проверил»: речь о собеседнике.
            let thanks = low.iter().any(|w| matches!(w.as_str(), "спасибо" | "благодарю"));
            other_before = other.is_some() || lone_name || thanks;
        }
        if toks.get(end).is_some_and(|t| matches!(t.0.as_str(), "." | "!" | "?" | "…")) && words.len() > 1 {
            other_before = false;
        }
        i = end + 1;
    }
    if !changed {
        return text.to_string();
    }
    toks.into_iter().map(|(s, _)| s).collect()
}

fn is_past(low: &str) -> bool {
    const NOUNS: &[&str] = &["предел", "отдел", "раздел", "карнавал", "коктейл", "провал", "перевал", "обвал", "завал", "похвал", "бокал", "накал", "запал", "развал"];
    if low.contains('-') || NOUNS.contains(&low) {
        return false;
    }
    low.ends_with('л') || low.ends_with("лся") || matches!(low, "мог" | "смог" | "помог" | "принёс" | "принес" | "спас" | "привык" | "ошибся" | "залез")
}

/// Женские имена героев в нижнем регистре: по ним правится «Киндра сказал».
pub(crate) fn add_heroine_names<'a>(genders: &mut std::collections::HashMap<String, char>, speakers: impl Iterator<Item = &'a str>, gender_of: impl Fn(&str) -> char) {
    for who in speakers {
        let who = who.trim();
        let single = who.len() >= 3 && who.chars().all(char::is_alphabetic);
        if single && !genders.contains_key(&who.to_ascii_lowercase()) && gender_of(who) == 'F' {
            genders.insert(who.to_ascii_lowercase(), 'F');
        }
    }
}

/// «с Коко произошёл случай», «Пейдж нужен кофеин»: имя есть, но действует не героиня.
pub(crate) fn name_is_not_subject(text: &str, name: &str) -> bool {
    let toks = split(text);
    let words: Vec<String> = toks.into_iter().filter(|t| t.1 == Kind::Word).map(|t| t.0).collect();
    words.iter().enumerate().filter(|(_, w)| w.as_str() == name).any(|(i, _)| {
        let prev = i.checked_sub(1).map(|p| words[p].to_lowercase()).unwrap_or_default();
        let next = words.get(i + 1).map(|w| w.to_lowercase()).unwrap_or_default();
        matches!(prev.as_str(), "с" | "со" | "у" | "от" | "для" | "к" | "о" | "об" | "про" | "за" | "на" | "в" | "из" | "без" | "и" | "чем") || next.starts_with("нужен")
    })
}
