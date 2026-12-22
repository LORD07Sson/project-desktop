//! Род говорящего там, где «я» стоит далеко или пропущено: «я, честно говоря, не думал»,
//! «Извини, забыл предупредить». Близкие случаи уже правит `fix_female_first_person`.
//! Здесь же пол героев, которых нет в словаре имён: по «Ms.», «Mr.» и полному имени.

use std::collections::{HashMap, HashSet};

use crate::translate::renpy::script::ScriptEntry;
use crate::translate::renpy::engine::{adjust_past_verb_gender_ru, is_past_verb_only_ru, match_case, resolve_speaker_gender, singularize_pl_short_pred_ru};

/// Слова, которые бывают подлежащим вместо «я».
pub(crate) const OTHER_SUBJECT: &[&str] = &[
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

const NOT_CALL: &[&str] = &[
    "ой", "ох", "ах", "ух", "уф", "эх", "эм", "хм", "ага", "угу", "нет", "ладно", "хорошо", "окей", "ок", "боже", "чёрт", "черт", "блин", "блядь",
    "прости", "извини", "простите", "извините", "конечно", "наверное", "возможно", "значит", "короче", "честно", "кстати", "итак", "вау",
];

#[derive(Clone, Copy, PartialEq)]
pub(crate) enum Kind {
    Word,
    Break,
    Other,
}

pub(crate) fn split(text: &str) -> Vec<(String, Kind)> {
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
    let mut before = "";
    for w in low.split(|c: char| !(c.is_ascii_alphanumeric() || c == '\'')).filter(|w| !w.is_empty()) {
        let object = w.eq_ignore_ascii_case("it") && matches!(before, "to" | "of" | "with" | "about" | "for");
        before = w;
        if object {
            continue;
        }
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
    let orig = &orig.replace('’', "'");
    let words: Vec<String> = orig
        .split(|c: char| !(c.is_ascii_alphanumeric() || c == '\''))
        .filter(|w| !w.is_empty())
        .take(3)
        .map(str::to_ascii_lowercase)
        .collect();
    let states = !orig.contains('?');
    let at = words.iter().position(|w| {
        !matches!(w.as_str(), "just" | "only" | "almost" | "so" | "oh" | "and" | "but" | "well" | "yeah" | "okay" | "also") && !(states && w == "not")
    });
    let head = at.map(|i| &words[i]);
    if states
        && head.is_some_and(|w| {
            matches!(w.as_str(), "ready" | "sure" | "couldn't")
                || (w == "got" && at.and_then(|i| words.get(i + 1)).is_some_and(|n| matches!(n.as_str(), "it" | "him" | "her" | "them")))
        })
    {
        return true;
    }
    head.is_some_and(|w| matches!(w.as_str(), "understood" | "heard" | "told" | "forgot" | "thought" | "figured" | "wanted" | "saw" | "glad" | "happy" | "pleased" | "tired" | "hate" | "lost" | "kept"))
}

/// «предел», «отдел»: похожи на глагол, но перед ними определение или предлог.
fn noun_position(prev: Option<&String>) -> bool {
    prev.is_some_and(|p| {
        ["ый", "ий", "ого", "его"].iter().any(|e| p.ends_with(e) && p != "его")
            || matches!(p.as_str(), "мой" | "свой" | "твой" | "наш" | "ваш" | "весь" | "такой" | "какой" | "другой" | "в" | "на" | "за" | "под" | "про" | "через" | "из" | "с" | "к" | "от" | "до" | "для" | "о")
    })
}

fn closes_sentence(before: &[(String, Kind)]) -> bool {
    before.iter().rev().filter(|t| t.1 != Kind::Word).find_map(|t| t.0.trim().chars().last()).is_some_and(|c| matches!(c, '.' | '!' | '?' | '…'))
}

/// Имя, которого нет в словаре, русскими буквами: «Rumi» → «Руми». Нужно, чтобы узнать его в переводе.
pub(crate) fn sounds_like(name: &str) -> Option<String> {
    const PAIRS: &[(&str, &str)] = &[("sh", "ш"), ("ch", "ч"), ("zh", "ж"), ("kh", "х"), ("th", "т"), ("ph", "ф"), ("ya", "я"), ("yu", "ю"), ("ee", "и"), ("oo", "у"), ("ck", "к")];
    const ONE: &str = "aаbбcкdдeеfфgгhхiиjдkкlлmмnнoоpпqкrрsсtтuуvвwвxксyиzз";
    let low = name.to_lowercase();
    if low.chars().count() < 3 || !low.chars().all(|c| c.is_ascii_lowercase()) {
        return None;
    }
    let mut out = String::new();
    let mut rest = low.as_str();
    while let Some(c) = rest.chars().next() {
        if let Some((from, to)) = PAIRS.iter().find(|(from, _)| rest.starts_with(from)) {
            out.push_str(to);
            rest = &rest[from.len()..];
            continue;
        }
        let at = ONE.find(c)? + 1;
        out.extend(ONE[at..].chars().take_while(|c| !c.is_ascii()));
        rest = &rest[1..];
    }
    Some(upper_first(&out))
}

fn starts_with_duty(orig: &str) -> bool {
    let low = orig.replace('’', "'").to_ascii_lowercase();
    let low = strip_tags(&low);
    let low = low.trim_start_matches(|c: char| !c.is_ascii_alphabetic());
    ["i must ", "i have to ", "i've got to ", "i gotta ", "i should ", "i need to "].iter().any(|p| low.starts_with(p))
}

fn sentence_asks(toks: &[(String, Kind)], end: usize) -> bool {
    let stop = |t: &(String, Kind)| matches!(t.0.as_str(), "." | "!" | "?" | "…");
    toks[end.min(toks.len())..].iter().skip_while(|t| !stop(t)).take_while(|t| stop(t)).any(|t| t.0 == "?")
}

fn has_she_subject(low: &[String]) -> bool {
    low.iter().enumerate().any(|(k, w)| {
        let predicate = (w.chars().count() > 5 && ["ена", "ана", "ята", "ыта", "ута"].iter().any(|e| w.ends_with(e))) || is_past_dir(w, false);
        predicate && k.checked_sub(1).is_some_and(|p| low[p].chars().count() > 2 && !FILLER.contains(&low[p].as_str()) && low[p].ends_with(['а', 'я', 'ь']))
    })
}

fn fem_who(text: &str, from: &str, to: &str) -> String {
    let Some(at) = text.find(from) else { return text.to_string() };
    let after = at + from.len();
    if text[..at].ends_with(char::is_alphabetic) || !text[after..].starts_with(' ') {
        return text.to_string();
    }
    let word: String = text[after + 1..].chars().take_while(|c| c.is_alphabetic()).collect();
    let fem = short_form_dir(&word, &[], true).or_else(|| if is_past_dir(&word, true) { adjust_past_verb_gender_ru(&word, true) } else { None });
    format!("{}{to} {}{}", &text[..at], fem.as_deref().unwrap_or(&word), &text[after + 1 + word.len()..])
}

/// Обороты о себе, где слово в роде стоит не рядом с «я».
fn fem_phrases(text: &str) -> String {
    let mut s = text.to_string();
    for (m, f) in [
        ("делай меня своим", "делай меня своей"), ("делайте меня своим", "делайте меня своей"), ("делал меня своим", "делал меня своей"),
        ("тот же старый я", "та же старая я"), ("все та же старая я", "всё та же старая я"), ("Все та же старая я", "Всё та же старая я"),
        ("умру следующим", "умру следующей"), ("буду следующим", "буду следующей"), ("стану следующим", "стану следующей"),
        ("умру первым", "умру первой"), ("пойду первым", "пойду первой"), ("буду первым", "буду первой"), ("умру последним", "умру последней"),
        (", как должен был", ", как должна была"), ("я тебе противен", "я тебе противна"), ("Я тебе противен", "Я тебе противна"),
    ] {
        if let Some(at) = s.find(m) {
            if !s[at + m.len()..].starts_with(char::is_alphabetic) {
                s.replace_range(at..at + m.len(), f);
            }
        }
    }
    for (m, f) in [("я тот, кто", "я та, кто"), ("Я тот, кто", "Я та, кто")] {
        s = fem_who(&s, m, f);
    }
    s
}

fn only_you(orig: &str) -> bool {
    const OBJ_BEFORE_YOU: &[&str] = &[
        "to", "for", "with", "at", "on", "in", "of", "from", "about", "by", "like", "than",
        "without", "against", "around", "behind", "beside", "between", "near", "over", "under",
        "see", "saw", "seen", "meet", "met", "find", "found", "tell", "told", "ask", "asked",
        "call", "called", "help", "helped", "miss", "missed", "love", "loved", "hate", "hated",
        "need", "needed", "want", "wanted", "expect", "expected", "know", "knew", "remember",
        "forgot", "hear", "heard", "watch", "watched", "let", "make", "made", "give", "gave",
        "show", "showed", "leave", "left", "keep", "kept", "hold", "held", "touch", "touched",
        "hurt", "kill", "save", "saved", "stop", "stopped", "owe", "owed",
        "blame", "forgive", "trust", "trusted", "believe", "believed", "follow", "followed",
        "join", "joined", "warn", "warned", "promise", "promised", "thought", "figured",
    ];
    let low = orig.replace('’', "'");
    let words: Vec<&str> = low
        .split(|c: char| !(c.is_ascii_alphanumeric() || c == '\''))
        .filter(|w| !w.is_empty())
        .collect();
    let mut you = false;
    for (idx, &w) in words.iter().enumerate() {
        let lw = w.to_ascii_lowercase();
        if matches!(lw.as_str(), "you're" | "you've" | "you'd" | "you'll" | "yourself") {
            you = true;
        } else if lw == "you" {
            let prev = idx.checked_sub(1).map(|p| words[p].to_ascii_lowercase());
            if prev.as_deref().is_none_or(|p| !OBJ_BEFORE_YOU.contains(&p)) {
                you = true;
            }
        } else if matches!(w, "I" | "I'm" | "I've" | "I'd" | "I'll")
            || matches!(
                lw.as_str(),
                "he" | "she" | "he's" | "she's" | "he'd" | "she'd" | "it" | "it's" | "who" | "who's"
                    | "someone" | "somebody" | "everyone" | "nobody" | "guy" | "man" | "dude"
                    | "woman" | "girl" | "boy" | "father" | "dad" | "brother" | "mother" | "mom" | "sister"
                    | "they" | "they're" | "they've" | "they'd"
            )
        {
            return false;
        }
    }
    you
}

fn drops_you(orig: &str) -> bool {
    let low = orig.replace('’', "'");
    let words: Vec<String> = low
        .split(|c: char| !(c.is_ascii_alphanumeric() || c == '\''))
        .filter(|w| !w.is_empty())
        .map(str::to_ascii_lowercase)
        .collect();
    if words.is_empty() || words.len() > 6 {
        return false;
    }
    if words.iter().any(|w| {
        matches!(
            w.as_str(),
            "i" | "i'm" | "i've" | "i'd" | "i'll" | "he" | "she" | "he's" | "she's" | "it" | "it's" | "they" | "they're" | "we" | "we're"
        )
    }) {
        return false;
    }
    let head = words.iter().find(|w| {
        !matches!(
            w.as_str(),
            "hey" | "so" | "well" | "still" | "already" | "just" | "finally" | "really" | "not" | "never" | "ever"
        )
    });
    head.is_some_and(|w| {
        matches!(
            w.as_str(),
            "ready" | "sure" | "done" | "finished" | "awake" | "forgot" | "understood" | "heard" | "missed" | "glad" | "happy" | "tired" | "hungry" | "slept" | "got" | "did"
        )
    })
}

fn dates(words: &[String], at: usize) -> bool {
    matches!(words[at].as_str(), "тот" | "этот" | "весь") && words.get(at + 1).is_some_and(|w| matches!(w.as_str(), "же" | "день" | "вечер" | "год" | "раз"))
}

pub(crate) fn fix_far_first_person(orig: &str, text: &str, female: bool) -> String {
    if text.contains('«') {
        return text.to_string();
    }
    let text = if female { fem_phrases(text) } else { text.to_string() };
    let alone = only_self(orig);
    let dropped = drops_i(orig);
    let duty = starts_with_duty(orig);
    let en = orig.replace('’', "'").to_ascii_lowercase();
    let myself = en.contains("myself");
    let me_alone = en.contains("me alone");
    let glad = ["Рад ", "Рада ", "Рад,", "Рада,", "Согласен", "Согласна", "Благодарен", "Благодарна"].iter().any(|w| text.contains(w));
    let has_conj = [" и ", " но ", " а ", " или ", " да "].iter().any(|w| text.contains(w));
    if !dropped && !glad && !me_alone && !has_conj && !orig.contains('I') {
        return text;
    }
    let mut toks = split(&text);
    let mut changed = false;
    let mut she_before = false;
    let mut other_before = false;
    let mut me_hesitated = false;
    let mut me_in_sentence = false;
    let mut i = 0;
    while i < toks.len() {
        let end = (i..toks.len()).find(|&j| toks[j].1 == Kind::Break).unwrap_or(toks.len());
        let words: Vec<usize> = (i..end).filter(|&j| toks[j].1 == Kind::Word).collect();
        let low: Vec<String> = words.iter().map(|&j| bare(&toks[j].0.to_lowercase()).to_string()).collect();
        let me = low.iter().position(|w| w == "я");
        let self_lead = myself && me.is_none() && low.first().is_some_and(|w| w == "сам" || w == "сама");
        let other = low.iter().enumerate().position(|(n, w)| {
            !(w == "сам" && (me.is_some() || self_lead)) && !dates(&low, n) && (OTHER_SUBJECT.contains(&w.as_str()) || w.starts_with('['))
        });
        let closes = toks.get(end).is_none_or(|t| !matches!(t.0.as_str(), "«" | "\""));
        for (k, &j) in words.iter().enumerate() {
            let after_me = me.is_some_and(|m| m < k && other.is_none_or(|o| o < m))
                || (me_hesitated && me.is_none() && other.is_none());
            if female && me_alone && low[k] == "одного" && k + 1 == words.len() && low[..k].iter().any(|w| w == "меня") {
                toks[j].0 = "одну".into();
                changed = true;
                continue;
            }
            if me.is_some_and(|m| k < m && low[k + 1..m].iter().all(|w| matches!(w.as_str(), "ли" | "ль" | "бы" | "же"))) && k == 0 {
                if let Some(rep) = short_form_dir(&low[k], &[], female) {
                    toks[j].0 = if toks[j].0.starts_with(char::is_uppercase) { upper_first(&rep) } else { rep };
                    changed = true;
                    continue;
                }
            }
            if (after_me || (self_lead && k == 0)) && ((female && low[k] == "сам") || (!female && low[k] == "сама")) {
                let rep = if female { "сама" } else { "сам" };
                toks[j].0 = if toks[j].0.chars().next().is_some_and(char::is_uppercase) { upper_first(rep) } else { rep.into() };
                changed = true;
                continue;
            }
            if after_me && (me.is_some() || me_hesitated) {
                let between = if let Some(m) = me { &low[m + 1..k] } else { &low[..k] };
                let last = k + 1 == words.len() && closes;
                let adj = short_form_dir(&low[k], between, female)
                    .or_else(|| if female && last { full_form(&low[k], between) } else { None });
                if let Some(rep) = adj {
                    toks[j].0 = if toks[j].0.chars().next().is_some_and(char::is_uppercase) { upper_first(&rep) } else { rep };
                    if female && k > 0 {
                        if low[k - 1] == "таким" {
                            toks[words[k - 1]].0 = "такой".into();
                        } else if low[k - 1] == "такой" && low[k].ends_with(['й']) {
                            toks[words[k - 1]].0 = "такая".into();
                        }
                    }
                    changed = true;
                    continue;
                }
            }
            let leads = low[..k].iter().all(|w| matches!(w.as_str(), "не" | "ещё" | "очень" | "так" | "пока" | "совсем"))
                && (i == 0 || closes_sentence(&toks[..words[0]]));
            let own_glad = other.is_none()
                && matches!(low[k].as_str(), "рад" | "рада" | "согласен" | "согласна" | "благодарен" | "благодарна")
                && !sentence_asks(&toks, end);
            let own_duty = duty && i == 0 && k == 0 && me.is_none() && other.is_none() && matches!(low[k].as_str(), "должен" | "должна");
            if leads && own_duty {
                if let Some(rep) = short_form_dir(&low[k], &[], female) {
                    toks[j].0 = if toks[j].0.starts_with(char::is_uppercase) { upper_first(&rep) } else { rep };
                    changed = true;
                    continue;
                }
            }
            if leads && (dropped || own_glad) {
                let is_lead_short = if female {
                    matches!(low[k].as_str(), "рад" | "счастлив" | "доволен" | "готов" | "уверен" | "согласен" | "благодарен")
                } else {
                    matches!(low[k].as_str(), "рада" | "счастлива" | "довольна" | "готова" | "уверена" | "согласна" | "благодарна")
                };
                if is_lead_short {
                    if let Some(rep) = short_form_dir(&low[k], &[], female) {
                        toks[j].0 = if toks[j].0.starts_with(char::is_uppercase) { upper_first(&rep) } else { rep };
                        changed = true;
                        continue;
                    }
                }
            }
            if !is_past_dir(&low[k], female) || noun_position(k.checked_sub(1).map(|p| &low[p])) {
                continue;
            }
            let Some(rep) = adjust_past_verb_gender_ru(&toks[j].0, female).filter(|f| *f != toks[j].0) else { continue };
            let near_me = me.is_some_and(|m| m < k && other.is_none_or(|o| o < m))
                || (me_hesitated && me.is_none() && other.is_none());
            let opens = me.is_none()
                && other.is_none()
                && !other_before
                && (female || !she_before)
                && low[..k].iter().enumerate().all(|(n, w)| FILLER.contains(&w.as_str()) || (n == 0 && self_lead))
                && !low[..k].iter().any(|w| w == "меня")
                && !matches!(low[k].as_str(), "был" | "была");
            let coord = other.is_none()
                && k >= 2
                && (0..k - 1).any(|v| {
                    let prev_w = toks[words[v]].0.to_lowercase();
                    is_past_dir(&prev_w, !female)
                        && low[v + 1..k].iter().any(|w| matches!(w.as_str(), "и" | "а" | "но" | "да" | "или"))
                        && low[v + 1..k].iter().all(|w| {
                            matches!(w.as_str(), "и" | "а" | "но" | "да" | "или" | "сразу" | "потом" | "затем" | "вдруг" | "быстро" | "тихо")
                                || FILLER.contains(&w.as_str())
                        })
                });
            let sub_me = me_in_sentence
                && me.is_none()
                && other.is_none()
                && !other_before
                && k >= 1
                && low[..k].iter().all(|w| {
                    matches!(
                        w.as_str(),
                        "где" | "куда" | "откуда" | "когда" | "как" | "сколько" | "что" | "чтобы" | "если" | "хотя" | "пока" | "потому" | "поэтому"
                    ) || FILLER.contains(&w.as_str())
                })
                && !matches!(low[k].as_str(), "был" | "была");
            let next_is_name = words.get(k + 1).is_some_and(|&n| toks[n].0.chars().next().is_some_and(char::is_uppercase));
            if near_me || coord || (sub_me && !next_is_name) || (opens && !next_is_name && (alone || dropped)) {
                toks[j].0 = rep;
                changed = true;
            }
        }
        if !words.is_empty() {
            let lone_name = words.len() == 1 && i > 0 && toks[words[0]].0.chars().next().is_some_and(char::is_uppercase) && !FILLER.contains(&low[0].as_str());
            let thanks = low.iter().any(|w| matches!(w.as_str(), "спасибо" | "благодарю"));
            other_before = other.is_some() || lone_name || thanks;
            if me.is_some() {
                she_before = false;
            } else if has_she_subject(&low) {
                she_before = true;
            }
            if me.is_some() && other.is_none() {
                me_in_sentence = true;
            } else if other.is_some() {
                me_in_sentence = false;
            }
            let pause_break = toks.get(end).is_some_and(|t| {
                matches!(t.0.as_str(), "…" | "—" | "–")
                    || (t.0 == "." && toks.get(end + 1).is_some_and(|n| n.0 == "."))
            });
            me_hesitated = pause_break && other.is_none() && low.last().is_some_and(|w| w == "я");
        }
        if toks.get(end).is_some_and(|t| matches!(t.0.as_str(), "." | "!" | "?" | "…")) {
            she_before = false;
            me_in_sentence = false;
            let paused = toks[end].0 == "…" || toks.get(end + 1).is_some_and(|t| t.0 == ".");
            let goes_on = paused
                && toks[end..].iter().find(|t| t.1 == Kind::Word).is_some_and(|t| t.0 == "или");
            if words.len() > 1 && !goes_on {
                other_before = false;
            }
        }
        i = end + 1;
    }
    if !changed {
        return text;
    }
    toks.into_iter().map(|(s, _)| s).collect()
}

pub(crate) fn fix_far_second_person(orig: &str, text: &str, female: bool) -> String {
    const EXTRA_FILLER: &[&str] = &[
        "где", "куда", "откуда", "зачем", "почему", "что-то", "разве", "неужели",
        "всё-таки", "все-таки", "хорошо", "отлично", "плохо", "быстро", "долго",
        "тут", "здесь", "там", "уж", "хоть", "ведь", "ли", "ль", "еще",
    ];
    if text.contains('«') {
        return text.to_string();
    }
    let alone = only_you(orig);
    let drops = drops_you(orig);
    let awake = orig.to_ascii_lowercase().contains("awake");
    let text = &if female { fem_who(text, "была тем, кто", "была той, кто") } else { text.to_string() };
    let mut toks = split(text);
    let mut changed = false;
    let mut other_before = false;
    let mut thanks_before = false;
    let mut vocative_before = false;
    let mut ty_hesitated = false;
    let mut i = 0;
    while i < toks.len() {
        let end = (i..toks.len()).find(|&j| toks[j].1 == Kind::Break).unwrap_or(toks.len());
        let words: Vec<usize> = (i..end).filter(|&j| toks[j].1 == Kind::Word).collect();
        let low: Vec<String> = words.iter().map(|&j| toks[j].0.to_lowercase()).collect();
        let asks = sentence_asks(&toks, end);
        let dropped = drops && (asks || awake);
        let ty = low.iter().position(|w| w == "ты");
        let other = low.iter().enumerate().position(|(n, w)| {
            w != "ты" && !(w == "сам" && ty.is_some()) && !dates(&low, n) && (w == "я" || OTHER_SUBJECT.contains(&w.as_str()) || w.starts_with('['))
        });
        let closes = toks.get(end).is_none_or(|t| !matches!(t.0.as_str(), "«" | "\""));
        for (k, &j) in words.iter().enumerate() {
            let after_ty = ty.is_some_and(|t| t < k && other.is_none_or(|o| o < t))
                || (ty_hesitated && ty.is_none() && other.is_none());
            if after_ty && ((female && low[k] == "сам") || (!female && low[k] == "сама")) {
                let rep = if female { "сама" } else { "сам" };
                toks[j].0 = if toks[j].0.chars().next().is_some_and(char::is_uppercase) { upper_first(rep) } else { rep.into() };
                changed = true;
                continue;
            }
            let before_ty = ty.is_some_and(|t| {
                k < t
                    && t - k <= 3
                    && other.is_none_or(|o| o > t)
                    && low[k + 1..t].iter().all(|w| {
                        matches!(
                            w.as_str(),
                            "ли" | "ль" | "бы" | "же" | "уже" | "ещё" | "еще" | "не" | "ни" | "тоже" | "всё" | "все" | "так"
                        )
                    })
            });
            if after_ty && (ty.is_some() || ty_hesitated) {
                let between = if let Some(t) = ty { &low[t + 1..k] } else { &low[..k] };
                let last = k + 1 == words.len() && closes;
                let adj = short_form_dir(&low[k], between, female)
                    .or_else(|| if female && last { full_form(&low[k], between) } else { None });
                if let Some(rep) = adj {
                    toks[j].0 = if toks[j].0.chars().next().is_some_and(char::is_uppercase) { upper_first(&rep) } else { rep };
                    if female && k > 0 {
                        if low[k - 1] == "таким" {
                            toks[words[k - 1]].0 = "такой".into();
                        } else if low[k - 1] == "такой" && low[k].ends_with(['й']) {
                            toks[words[k - 1]].0 = "такая".into();
                        }
                    }
                    changed = true;
                    continue;
                }
            }
            if before_ty {
                if let Some(rep) = short_form_dir(&low[k], &[], female) {
                    toks[j].0 = if toks[j].0.chars().next().is_some_and(char::is_uppercase) { upper_first(&rep) } else { rep };
                    changed = true;
                    continue;
                }
            }
            let pro_drop = ty.is_none()
                && other.is_none()
                && !other_before
                && (alone || dropped || thanks_before || vocative_before)
                && low[..k].iter().all(|w| FILLER.contains(&w.as_str()) || EXTRA_FILLER.contains(&w.as_str()))
                && !low[..k].iter().any(|w| matches!(w.as_str(), "меня" | "мне"))
                && !low.iter().any(|w| matches!(w.as_str(), "тебя" | "тебе" | "тобой" | "тобою"));
            let next_is_name = words.get(k + 1).is_some_and(|&n| toks[n].0.chars().next().is_some_and(char::is_uppercase));
            if pro_drop && !next_is_name && !thanks_before && (asks || !matches!(low[k].as_str(), "рад" | "рада")) {
                if let Some(rep) = short_form_dir(&low[k], &[], female) {
                    toks[j].0 = if toks[j].0.chars().next().is_some_and(char::is_uppercase) { upper_first(&rep) } else { rep };
                    changed = true;
                    continue;
                }
            }
            if !is_past_dir(&low[k], female) || noun_position(k.checked_sub(1).map(|p| &low[p])) {
                continue;
            }
            let Some(rep) = adjust_past_verb_gender_ru(&toks[j].0, female).filter(|f| *f != toks[j].0) else { continue };
            let allow_byl = !matches!(low[k].as_str(), "был" | "была")
                || low[..k].iter().any(|w| matches!(w.as_str(), "где" | "куда" | "откуда" | "зачем" | "почему" | "когда"));
            if after_ty || before_ty || (pro_drop && !next_is_name && allow_byl) {
                toks[j].0 = rep;
                changed = true;
            }
        }
        if !words.is_empty() {
            let thanks_now = low.iter().any(|w| matches!(w.as_str(), "спасибо" | "благодарю"));
            let not_voc_word = |w: &str| {
                matches!(
                    w,
                    "да" | "нет" | "ну" | "ладно" | "хорошо" | "конечно" | "понятно" | "ясно"
                        | "верно" | "точно" | "правда" | "честно" | "кстати" | "короче" | "вообще"
                        | "значит" | "итак" | "прости" | "извини" | "подожди" | "погоди" | "стой"
                        | "смотри" | "знаешь" | "видишь" | "понимаешь" | "думаю" | "знаю" | "помню"
                        | "кажется" | "наверное" | "видимо" | "возможно" | "привет" | "пока"
                        | "блин" | "чёрт" | "черт" | "боже" | "господи" | "ой" | "ах" | "ох" | "эх"
                        | "хм" | "эм" | "понял" | "поняла" | "забыл" | "забыла" | "слышал" | "слышала"
                        | "видел" | "видела" | "знал" | "знала" | "думал" | "думала" | "хотел" | "хотела"
                        | "мог" | "могла" | "был" | "была" | "стал" | "стала"
                )
            };
            let voc_now = words.len() <= 2
                && toks.get(end).is_some_and(|t| t.0 == ",")
                && ((words.len() == 1
                    && toks[words[0]].0.chars().next().is_some_and(char::is_uppercase)
                    && !FILLER.contains(&low[0].as_str())
                    && !NOT_CALL.contains(&low[0].as_str())
                    && !not_voc_word(&low[0]))
                    || low.iter().any(|w| {
                        matches!(
                            w.as_str(),
                            "эй" | "слушай" | "послушай" | "милый" | "милая" | "дорогой" | "дорогая" | "детка" | "малыш" | "малышка" | "бро" | "дружище"
                        )
                    }));
            thanks_before = thanks_now || (thanks_before && voc_now);
            vocative_before = voc_now;
            other_before = other.is_some() && !thanks_now && !voc_now;
            let pause_break = toks.get(end).is_some_and(|t| {
                matches!(t.0.as_str(), "…" | "—" | "–")
                    || (t.0 == "." && toks.get(end + 1).is_some_and(|n| n.0 == "."))
            });
            ty_hesitated = pause_break && other.is_none() && low.last().is_some_and(|w| w == "ты");
        }
        if toks.get(end).is_some_and(|t| matches!(t.0.as_str(), "." | "!" | "?" | "…")) && words.len() > 1 {
            other_before = false;
            thanks_before = false;
            vocative_before = false;
        }
        i = end + 1;
    }
    if !changed {
        return text.to_string();
    }
    toks.into_iter().map(|(s, _)| s).collect()
}

const LINKS: &[&str] = &[
    "очень", "такой", "такая", "таким", "немного", "немножко", "слишком", "более", "самым", "вполне", "довольно", "совсем", "как", "будто", "какой-то",
    "каким-то", "просто", "действительно", "по-настоящему", "ещё", "уже", "не", "всегда", "пожалуйста", "же", "так", "чуть", "иногда", "крайне",
    "настолько", "тоже", "самая", "самый", "на", "самом", "деле", "правда", "себя",
];

const SHORT_PAIRS: &[(&str, &str)] = &[
    ("готов", "готова"), ("уверен", "уверена"), ("осторожен", "осторожна"), ("внимателен", "внимательна"), ("вежлив", "вежлива"),
    ("нежен", "нежна"), ("честен", "честна"), ("добр", "добра"), ("спокоен", "спокойна"), ("аккуратен", "аккуратна"),
    ("свободен", "свободна"), ("терпелив", "терпелива"), ("снисходителен", "снисходительна"), ("щедр", "щедра"), ("здоров", "здорова"),
];

fn stem(word: &str) -> String {
    word.chars().take(word.chars().count().saturating_sub(2)).collect()
}

pub(crate) fn fem_full(low: &str) -> Option<String> {
    if low.chars().count() < 4 || matches!(low, "герой" | "гений" | "изгой" | "плейбой" | "ковбой" | "конвой" | "покой" | "строй") {
        return None;
    }
    let base = stem(low);
    if base.ends_with(['а', 'е', 'ё', 'и', 'о', 'у', 'ы', 'э', 'ю', 'я']) {
        None
    } else if low.ends_with("ый") || low.ends_with("ой") || low.ends_with("ий") && base.ends_with(['ж', 'ш', 'щ', 'ч', 'к', 'г', 'х']) {
        Some(format!("{base}ая"))
    } else if low.ends_with("ний") {
        Some(format!("{base}яя"))
    } else {
        None
    }
}

fn fem_instrumental(low: &str) -> Option<String> {
    if low.chars().count() < 4 {
        return None;
    }
    let base = stem(low);
    if low.ends_with("ым") || low.ends_with("им") && base.ends_with(['к', 'г', 'х']) {
        Some(format!("{base}ой"))
    } else if low.ends_with("им") {
        Some(format!("{base}ей"))
    } else {
        None
    }
}

fn plural_en(orig: &str) -> bool {
    let low = orig.to_ascii_lowercase();
    let words: Vec<&str> = low.split(|c: char| !c.is_ascii_alphabetic()).filter(|w| !w.is_empty()).collect();
    words.iter().any(|w| matches!(*w, "both" | "guys" | "girls" | "everyone" | "everybody" | "ladies"))
        || words.iter().enumerate().any(|(i, w)| *w == "all" && !(i > 0 && matches!(words[i - 1], "at" | "with")) && words.get(i + 1) != Some(&"your"))
        || low.contains("you two")
}

pub(crate) fn bare(word: &str) -> &str {
    match word.rsplit_once('-') {
        Some((head, tail)) if head.chars().count() <= 2 && head != "по" && head.chars().next().is_some_and(|c| tail.starts_with(c)) => tail,
        _ => word,
    }
}

pub(crate) fn agree_more(orig: &str, text: &str, speaker: char, listener: char) -> String {
    let mut toks = split(text);
    let mut changed = false;
    let words: Vec<usize> = (0..toks.len()).filter(|&i| toks[i].1 == Kind::Word).collect();
    let low: Vec<String> = words
        .iter()
        .map(|&i| bare(&toks[i].0.to_lowercase()).to_string())
        .collect();
    let gap = |toks: &[(String, Kind)], a: usize, b: usize| toks[a + 1..b].iter().any(|t| t.1 == Kind::Break);
    let next_of = |toks: &[(String, Kind)], n: usize| (n + 1 < words.len() && !gap(toks, words[n], words[n + 1])).then_some(n + 1);
    let ends = |toks: &[(String, Kind)], n: usize| {
        let quoted = toks[words[n] + 1..].iter().find(|t| !t.0.trim().is_empty()).is_some_and(|t| matches!(t.0.as_str(), "«" | "\""));
        !quoted && next_of(toks, n).is_none_or(|m| {
            matches!(low[m].as_str(), "и" | "а" | "но" | "чем" | "чтобы" | "для" | "из-за" | "из" | "от" | "сегодня" | "сейчас" | "внутри" | "этим")
                || toks[words[m]].0.starts_with(|c: char| c.is_uppercase() || c == '[')
        })
    };
    let singular = !plural_en(orig);
    let en_low = orig.to_ascii_lowercase();
    let sorry = en_low.contains("sorry") || en_low.contains("forgive") || en_low.contains("apolog");
    let own_reason = ["i'm ", "i am ", "i feel "].iter().any(|w| en_low.replace('\u{2019}', "'").contains(w))
        && en_low.split_once("from ").is_some_and(|(_, rest)| rest.split_whitespace().next().is_some_and(|w| w.ends_with("ing")));
    let mut put = |toks: &mut Vec<(String, Kind)>, n: usize, new: &str| {
        let old = toks[words[n]].0.clone();
        let tail = old.rsplit('-').next().unwrap_or(&old);
        let head = &old[..old.len() - tail.len()];
        let fixed = if tail.starts_with(char::is_uppercase) { upper_first(new) } else { new.to_string() };
        if tail.to_lowercase() != new {
            toks[words[n]].0 = format!("{head}{fixed}");
            changed = true;
        }
    };
    for n in 0..words.len() {
        let word = low[n].as_str();
        if singular && matches!(listener, 'M' | 'F') && word == "будь" {
            let mut at = next_of(&toks, n);
            while let Some(m) = at {
                let cur = low[m].clone();
                if let Some(pair) = SHORT_PAIRS.iter().find(|p| p.0 == cur || p.1 == cur) {
                    put(&mut toks, m, if listener == 'F' { pair.1 } else { pair.0 });
                } else if let Some(fem) = fem_instrumental(&cur).filter(|_| listener == 'F' && ends(&toks, m)) {
                    put(&mut toks, m, &fem);
                } else if !LINKS.contains(&cur.as_str()) && cur != "и" {
                    break;
                }
                at = next_of(&toks, m);
            }
        }
        if singular && listener == 'F' {
            let ty_back = (1..=4).any(|d| {
                n >= d && low[n - d] == "ты" && (n - d + 1..n).all(|k| LINKS.contains(&low[k].as_str())) && !gap(&toks, words[n - d], words[n])
            });
            if ty_back && matches!(word, "такой" | "такая") {
                if let Some(m) = next_of(&toks, n) {
                    let cur = low[m].clone();
                    if matches!(cur.as_str(), "милашка" | "умница" | "прелесть" | "лапочка" | "неряха") {
                        put(&mut toks, n, "такая");
                    } else if let Some(fem) = fem_full(&cur).filter(|_| ends(&toks, m)) {
                        put(&mut toks, n, "такая");
                        put(&mut toks, m, &fem);
                    } else if cur.ends_with("ая") && ends(&toks, m) {
                        put(&mut toks, n, "такая");
                    }
                }
            } else if ty_back && next_of(&toks, n).is_some_and(|m| toks[words[m]].0.starts_with(char::is_uppercase)) {
                if let Some(fem) = fem_full(word) {
                    put(&mut toks, n, &fem);
                }
            }
        }
        let reflexive = next_of(&toks, n).is_some_and(|m| low[m] == "себя");
        let linking = match word {
            "выглядела" | "казалась" | "была" | "стала" | "осталась" | "оказалась" => true,
            "чувствовала" => reflexive,
            "выглядишь" | "кажешься" | "становишься" => singular && listener == 'F',
            "чувствуешь" => reflexive && singular && listener == 'F',
            "выгляжу" | "кажусь" | "становлюсь" => speaker == 'F',
            "чувствую" => reflexive && speaker == 'F',
            _ => false,
        };
        if linking {
            let mut chain: Vec<(usize, String)> = Vec::new();
            let mut at = next_of(&toks, n);
            let mut last = None;
            while let Some(m) = at {
                let cur = low[m].as_str();
                if cur == "этим" || cur == "одним" {
                    break;
                } else if cur == "таким" {
                    chain.push((m, "такой".to_string()));
                } else if let Some(fem) = fem_instrumental(cur) {
                    chain.push((m, fem));
                    last = Some(m);
                } else if !LINKS.contains(&cur) && cur != "и" {
                    break;
                }
                at = next_of(&toks, m);
            }
            if last.is_some_and(|m| ends(&toks, m)) {
                for (m, fem) in chain {
                    put(&mut toks, m, &fem);
                }
            }
        }
        let apology = sorry && matches!(word, "прости" | "извини" | "простите" | "извините");
        let reason = own_reason && matches!(word, "того" | "из-за") && n > 0 && matches!(low[n - 1].as_str(), "от" | "из-за");
        if matches!(speaker, 'M' | 'F') && (apology || reason) {
            if let Some(that) = (n + 1..words.len().min(n + 3)).find(|&m| low[m] == "что") {
                let mut at = next_of(&toks, that);
                while let Some(m) = at {
                    let cur = low[m].clone();
                    if matches!(cur.as_str(), "ты" | "он" | "она" | "вы" | "мы" | "они" | "это") {
                        break;
                    }
                    if ["л", "ла", "лся", "лась"].iter().any(|e| cur.ends_with(e)) || matches!(cur.as_str(), "смог" | "мог" | "помог") {
                        if let Some(rep) = adjust_past_verb_gender_ru(&cur, speaker == 'F') {
                            put(&mut toks, m, &rep);
                        }
                        break;
                    }
                    at = next_of(&toks, m);
                }
            }
        }
        if let Some(m) = next_of(&toks, n) {
            match (word, low[m].as_str()) {
                ("должна", "был") => put(&mut toks, m, "была"),
                ("был", "должна") => put(&mut toks, n, "была"),
                ("была", "должен") => put(&mut toks, m, "должна"),
                _ => {}
            }
        }
    }
    if !changed {
        return text.to_string();
    }
    toks.into_iter().map(|t| t.0).collect()
}

pub(crate) fn agree_chain(text: &str, speaker: char, listener: char) -> String {
    const SKIP: &[&str] = &[
        "не", "теперь", "снова", "опять", "потом", "затем", "тогда", "ещё", "уже", "даже", "тоже", "также", "просто", "сразу", "так", "же", "всё", "все",
        "вдруг", "только", "сам", "сама", "вчера", "сегодня", "наконец", "чуть", "почти", "лучше", "сказать", "это",
    ];
    const JOIN: &[&str] = &["и", "а", "но", "да", "или"];
    const SUB: &[&str] = &["что", "когда", "чтобы", "если", "пока", "где", "который", "которая", "которую", "которое", "которые", "которого", "которой", "которым"];
    const OTHER: &[&str] = &["он", "она", "оно", "они", "мы", "вы", "кто", "никто", "спасибо", "как"];
    let mut toks = split(text);
    let mut changed = false;
    let low: Vec<String> = toks.iter().map(|t| bare(&t.0.to_lowercase()).to_string()).collect();
    let past = |word: &str| [(true, 'M'), (false, 'F')].into_iter().find(|&(female, _)| is_past_dir(word, female)).map(|p| p.1);
    let mut subject: Option<char> = None;
    let mut chain: Vec<usize> = Vec::new();
    let mut joined = false;
    let mut comma = false;
    let mut subordinate = false;
    let mut clause_sub = false;
    let mut earlier = false;
    let mut object_of = false;
    let mut settle = |toks: &mut Vec<(String, Kind)>, chain: &mut Vec<usize>, who: Option<char>| {
        let genders: Vec<char> = chain.iter().filter_map(|&i| past(bare(&toks[i].0.to_lowercase()))).collect();
        if genders.iter().any(|g| *g != genders[0]) {
            let known = match who {
                Some('я') => speaker,
                _ => listener,
            };
            let want = if matches!(known, 'M' | 'F') { known } else { genders[0] };
            for &i in chain.iter() {
                let word = toks[i].0.clone();
                if past(bare(&word.to_lowercase())).is_some_and(|g| g != want) {
                    if let Some(new) = adjust_past_verb_gender_ru(&word, want == 'F') {
                        toks[i].0 = if word.starts_with(char::is_uppercase) { upper_first(&new) } else { new };
                        changed = true;
                        if matches!(word.to_lowercase().as_str(), "был" | "была") {
                            let tail = toks[i + 1..].iter_mut().take_while(|t| t.1 != Kind::Break).filter(|t| t.1 == Kind::Word).take(4);
                            for t in tail {
                                if let Some(short) = crate::translate::renpy::engine::adjust_short_pred_gender_ru(&t.0, want == 'F') {
                                    t.0 = short;
                                }
                            }
                        }
                    }
                }
            }
        }
        chain.clear();
    };
    for i in 0..toks.len() {
        if toks[i].1 == Kind::Break {
            if matches!(toks[i].0.as_str(), "«" | "»" | "\"" | "“" | "”" | "„") {
                continue;
            }
            if matches!(toks[i].0.as_str(), "," | "—" | "–") {
                comma = true;
                clause_sub = false;
            } else {
                settle(&mut toks, &mut chain, subject);
                (subject, joined, comma, clause_sub, earlier, subordinate, object_of) = (None, false, false, false, false, false, false);
            }
            continue;
        }
        if toks[i].1 != Kind::Word {
            continue;
        }
        let word = low[i].as_str();
        if object_of && word != "что" && !SKIP.contains(&word) {
            object_of = false;
            let ends = toks[i + 1..].iter().find(|t| matches!(t.1, Kind::Word | Kind::Break)).is_none_or(|t| t.1 == Kind::Break);
            if past(word).is_some() && ends {
                chain.push(i);
                continue;
            }
            settle(&mut toks, &mut chain, subject);
            subject = None;
        }
        if word == "ты" || word == "я" {
            settle(&mut toks, &mut chain, subject);
            subordinate = clause_sub;
            subject = (!(subordinate && earlier)).then(|| if word == "я" { 'я' } else { 'т' });
            earlier = true;
            joined = false;
            comma = false;
        } else if OTHER.contains(&word) {
            settle(&mut toks, &mut chain, subject);
            subject = None;
        } else if SUB.contains(&word) {
            clause_sub = true;
            if matches!(word, "которого" | "которую") && subject.is_some() && !chain.is_empty() {
                object_of = true;
            } else if word.starts_with("котор") || word == "что" && low[..i].iter().rev().find(|w| w.chars().any(char::is_alphabetic)).is_some_and(|w| matches!(w.as_str(), "того" | "тот" | "такого")) {
                settle(&mut toks, &mut chain, subject);
                subject = None;
            }
        } else if JOIN.contains(&word) {
            joined = true;
        } else if past(word).is_some() {
            earlier = true;
            let named = toks[i + 1..]
                .iter()
                .take_while(|t| t.1 != Kind::Break)
                .find(|t| t.1 == Kind::Word)
                .is_some_and(|t| t.0.starts_with(char::is_uppercase));
            if !named && subject.is_some() && (chain.is_empty() || joined || comma && !subordinate) {
                chain.push(i);
                joined = false;
                comma = false;
            } else {
                settle(&mut toks, &mut chain, subject);
                subject = None;
            }
        } else if word == "чем" && low[i + 1..].iter().find(|w| w.chars().any(char::is_alphabetic)).is_some_and(|w| w.starts_with("мог") || w.starts_with("смог")) {
            continue;
        } else if word == "это" {
            subordinate = false;
            let copula = low[i + 1..].iter().find(|w| w.chars().any(char::is_alphabetic)).is_some_and(|w| w.starts_with("был") || w.starts_with("оказал"));
            if copula {
                settle(&mut toks, &mut chain, subject);
                subject = None;
            }
        } else if !SKIP.contains(&word) {
            joined = false;
            comma = false;
        }
    }
    settle(&mut toks, &mut chain, subject);
    if !changed {
        return text.to_string();
    }
    toks.into_iter().map(|t| t.0).collect()
}

pub(crate) fn agree_clauses(text: &str, speaker: char, listener: char) -> String {
    const HARMLESS: &[&str] = &[
        "не", "ни", "бы", "б", "же", "ли", "ведь", "уже", "ещё", "еще", "тоже", "даже", "просто", "так", "только", "всё", "все", "сам", "вчера", "сегодня", "наконец", "чуть", "почти", "никогда",
        "всегда", "очень", "тут", "там", "здесь", "раньше", "сейчас", "правда", "действительно", "вообще", "совсем", "совершенно", "случайно", "немного", "вряд", "меня", "мне", "тебя", "тебе",
        "вас", "вам", "нас", "нам", "себя", "себе", "это", "этого", "этому", "то", "того", "тому", "ничего", "чего-то", "что-то", "чем-нибудь", "что-нибудь", "чего-нибудь", "многого", "сразу",
        "снова", "опять", "теперь", "потом", "тогда", "заранее", "правильно", "однажды", "особо", "похоже", "кажется", "понятия", "сильно", "быстро", "долго", "точно", "наверное", "буду",
        "будешь", "до", "сих", "пор", "раз", "самом", "деле",
    ];
    const PREP: &[&str] = &["в", "во", "на", "до", "к", "ко", "с", "со", "за", "для", "без", "о", "об", "от", "у", "по", "из", "про", "при", "под", "над", "перед"];
    const LINK: &[&str] = &[
        "и", "а", "но", "да", "или", "что", "чтобы", "почему", "как", "будто", "словно", "чем", "чего", "когда", "поэтому", "если", "пока", "потому", "сколько", "которые", "которую", "которых",
        "которого", "которым",
    ];
    const OTHER: &[&str] = &["он", "она", "оно", "они", "мы", "вы", "кто", "кто-то", "никто", "спасибо", "него", "неё", "нее", "них"];
    const RELATIVE: &[&str] = &["который", "которая", "которое"];
    const OBJECT: &[&str] = &["меня", "мне", "тебя", "тебе", "нас", "нам", "вас", "вам", "это"];
    const AFTER: &[&str] = &[
        "меня", "мне", "тебя", "тебе", "вас", "вам", "это", "этого", "то", "всё", "все", "весь", "всю", "что", "что-то", "как", "когда", "если", "чтобы", "здесь", "там", "так", "тогда",
        "сегодня", "раньше", "один", "был", "в", "во", "на", "до", "к", "ко", "с", "со", "за", "для", "без", "о", "об", "от", "у", "по", "из", "про", "ни", "ничего",
    ];
    let mut toks = split(text);
    let low: Vec<String> = toks.iter().map(|t| bare(&t.0.to_lowercase()).to_string()).collect();
    let short = |w: &str| w != "один" && !w.starts_with("нуж") && !["ый", "ий", "ой", "ым", "им", "ая", "ые", "ие", "ы", "и"].iter().any(|end| w.ends_with(end));
    let female = |i: usize| low[i].chars().count() > 2 && short(&low[i]) && (is_past_dir(&low[i], true) || crate::translate::renpy::engine::adjust_short_pred_gender_ru(&low[i], true).is_some());
    let predicate = |i: usize| female(i) || short(&low[i]) && (is_past_dir(&low[i], false) || crate::translate::renpy::engine::adjust_short_pred_gender_ru(&low[i], false).is_some());
    let mut who: Option<bool> = None;
    let (mut noun, mut verb, mut object, mut blocked, mut relative, mut which, mut quoted, mut changed) = (false, false, false, false, false, false, false, false);
    let (mut phrase, mut gap) = (0u8, 0usize);
    let (mut switched, mut after_comma, mut was_be) = (false, false, false);
    let (mut joined_by_and, mut previous) = (false, "");
    let mut complement = false;
    let mut first: Option<bool> = None;
    for i in 0..toks.len() {
        if toks[i].1 == Kind::Break {
            match toks[i].0.as_str() {
                "«" | "„" | "“" => quoted = true,
                "»" | "”" => quoted = false,
                "\"" => quoted = !quoted,
                mark => {
                    if !matches!(mark, "," | "—" | "–") || relative {
                        who = None;
                        relative = false;
                    }
                    after_comma = matches!(mark, "," | "—" | "–");
                    if !after_comma {
                        first = None;
                    }
                    switched &= after_comma;
                    (noun, verb, object, blocked, which, phrase, gap, was_be) = (false, false, false, false, false, 0, 0, false);
                }
            }
            continue;
        }
        if toks[i].1 != Kind::Word || quoted {
            continue;
        }
        let word = low[i].as_str();
        let next: Vec<usize> = (i + 1..toks.len()).take_while(|&j| toks[j].1 != Kind::Break).filter(|&j| toks[j].1 == Kind::Word).take(2).collect();
        let before = previous;
        previous = word;
        if word == "что" {
            let mut back = low[..i].iter().rev().filter(|w| w.chars().any(char::is_alphabetic));
            complement = back.next().is_some_and(|w| w == "то") && back.next().is_some_and(|w| PREP.contains(&w.as_str()));
        }
        if after_comma && switched && matches!(word, "и" | "а" | "но" | "поэтому") {
            who = None;
        }
        after_comma = false;
        if word == "что" && matches!(before, "того" | "тот" | "такого") {
            who = None;
        }
        let ends = next.is_empty();
        let seen_as = match before {
            "меня" => speaker,
            "тебя" => listener,
            _ => 'U',
        };
        if word == "таким" && ends && seen_as == 'F' {
            toks[i].0 = "такой".to_string();
            changed = true;
            continue;
        }
        let feminine_noun = next.first().is_some_and(|&j| matches!(low[j].as_str(), "женщина" | "девушка" | "девочка"));
        if who.map(|me| if me { speaker } else { listener }) == Some('F') && !blocked {
            let new = if word == "такой" && ends && low[..i].iter().any(|w| w == "кто") {
                Some("такая".to_string())
            } else if word.ends_with("ым") && matches!(before, "буду" | "будешь") {
                Some(format!("{}ой", &word[..word.len() - "ым".len()]))
            } else if feminine_noun && ["ый", "ий", "ой"].iter().any(|end| word.ends_with(end)) {
                fem_full(word)
            } else if was_be && ["ен", "ён", "ан", "ят", "ыт"].iter().any(|end| word.ends_with(end)) {
                Some(format!("{word}а"))
            } else {
                None
            };
            if let Some(new) = new {
                toks[i].0 = if toks[i].0.starts_with(char::is_uppercase) { upper_first(&new) } else { new };
                changed = true;
                continue;
            }
        }
        if word == "я" || word == "ты" {
            let me = word == "я";
            switched |= who.is_some_and(|earlier| earlier != me);
            who = Some(me);
            first = first.or(who);
            relative = which;
            (noun, verb, object, phrase, gap) = (false, false, false, 0, 0);
        } else if OTHER.contains(&word) {
            who = None;
        } else if RELATIVE.contains(&word) && !PREP.contains(&before) {
            blocked = true;
            which = true;
        } else if LINK.contains(&word) {
            if word == "поэтому" {
                who = first;
            }
            which |= word.starts_with("котор");
            joined_by_and = matches!(word, "и" | "а");
            (noun, verb, object, phrase, gap) = (false, false, false, 0, 0);
        } else if predicate(i) && phrase < 2 {
            phrase = 0;
            let asked = match next[..] {
                [a, b] if low[a] == "ли" && (low[b] == "я" || low[b] == "ты") => Some(low[b] == "я"),
                _ => None,
            };
            let subject = asked.or(who);
            let known = subject.map(|me| if me { speaker } else { listener });
            let copula = verb && word == "был";
            let about_this = before == "это" && (word.starts_with("долж") || word.starts_with("был"));
            let something_was = word == "был" && next.first().is_some_and(|&j| !low[j].ends_with("ть") && !low[j].ends_with("ться") && !AFTER.contains(&low[j].as_str()) && !["ен", "ён", "ан", "ят", "ыт", "ом", "ым", "ой", "ей", "очень", "ли", "рядом", "одна", "бы"].iter().any(|end| low[j].ends_with(end)));
            let owner_follows = next.iter().any(|&j| matches!(low[j].as_str(), "мой" | "твой" | "наш" | "ваш"));
            if known == Some('F') && !noun && !blocked && !about_this && !something_was && !owner_follows && (!verb || copula) {
                let open = asked.is_some()
                    || next.first().is_none_or(|&j| {
                        let after = low[j].as_str();
                        AFTER.contains(&after) || after.ends_with("ть") || after.ends_with("ться") || !object && (gap == 0 && (joined_by_and || complement) || !toks[j].0.starts_with(char::is_uppercase))
                    });
                if open && female(i) {
                    let old = toks[i].0.clone();
                    let new = crate::translate::renpy::engine::adjust_short_pred_gender_ru(&old, true).or_else(|| adjust_past_verb_gender_ru(&old, true));
                    if let Some(new) = new {
                        toks[i].0 = if old.starts_with(char::is_uppercase) { upper_first(&new) } else { new };
                        changed = true;
                        was_be = matches!(word, "был");
                        if let Some(&j) = next.first().filter(|&&j| low[j] == "один") {
                            toks[j].0 = "одна".to_string();
                        }
                    }
                }
            } else if noun && !verb && ["л", "ла", "лся", "лась"].iter().any(|end| word.ends_with(end)) {
                who = None;
            }
            verb = true;
        } else {
            object |= OBJECT.contains(&word);
            gap += 1;
            if PREP.contains(&word) {
                phrase = 2;
            } else if HARMLESS.contains(&word) {
                phrase = phrase.saturating_sub(1);
            } else if phrase > 0 {
                phrase -= 1;
            } else if !verb {
                noun = true;
            }
        }
    }
    if !changed {
        return text.to_string();
    }
    toks.into_iter().map(|t| t.0).collect()
}

pub(crate) fn said_by_name(text: &str, name: &str) -> String {
    const SPOKE: &[&str] = &["сказал", "говорил", "рассказал", "рассказывал", "задумал", "придумал", "сделал", "спросил", "ответил", "написал"];
    const BETWEEN: &[&str] = &["же", "уже", "однажды", "тогда", "именно", "вчера", "мне", "тебе"];
    if !text.contains(name) {
        return text.to_string();
    }
    let mut toks = split(text);
    let words: Vec<usize> = (0..toks.len()).filter(|&i| toks[i].1 == Kind::Word).collect();
    let mut changed = false;
    for n in 1..words.len() {
        let verb = words[n - 1];
        if toks[words[n]].0 != name || !SPOKE.contains(&toks[verb].0.to_lowercase().as_str()) {
            continue;
        }
        let mut before = words[..n - 1].iter().rev().map(|&i| toks[i].0.to_lowercase()).skip_while(|w| BETWEEN.contains(&w.as_str()));
        if before.next().is_some_and(|w| w == "что" || w == "это") && before.next().is_none_or(|w| w != "то") {
            toks[verb].0.push('а');
            changed = true;
        }
    }
    if !changed {
        return text.to_string();
    }
    toks.into_iter().map(|t| t.0).collect()
}

pub(crate) fn agree_list(text: &str, speaker: char, listener: char) -> String {
    const FILLER: &[&str] = &["и", "а", "же", "ещё", "очень", "такая", "такой", "самая", "самый"];
    const NOT_QUALITY: &[&str] = &["мой", "твой", "свой", "какой", "другой"];
    let mut toks = split(text);
    let low: Vec<String> = toks.iter().map(|t| bare(&t.0.to_lowercase()).to_string()).collect();
    let mut changed = false;
    let mut i = 0;
    while i < toks.len() {
        let known = match low[i].as_str() {
            "ты" => listener,
            "я" => speaker,
            _ => 'U',
        };
        if known != 'F' {
            i += 1;
            continue;
        }
        let mut list = Vec::new();
        let (mut takes_noun, mut closed) = (false, true);
        let mut j = i + 1;
        while j < toks.len() {
            let word = low[j].as_str();
            if toks[j].1 == Kind::Break {
                if matches!(word, "." | "!" | "?" | "…" | ";" | ":") {
                    break;
                }
                takes_noun = false;
            } else if toks[j].1 == Kind::Word && !FILLER.contains(&word) {
                let quality = !NOT_QUALITY.contains(&word) && (matches!(word, "мил" | "мила" | "милы") || word.chars().count() > 3 && ["ый", "ий", "ой", "ая", "яя"].iter().any(|end| word.ends_with(end)));
                if quality {
                    list.push(j);
                    takes_noun = word.starts_with("достой") || word.starts_with("полн");
                } else if takes_noun {
                    takes_noun = false;
                } else {
                    closed = toks[..j].iter().rev().find(|t| t.1 != Kind::Other).is_some_and(|t| t.1 == Kind::Break);
                    break;
                }
            }
            j += 1;
        }
        if list.len() >= 3 && closed {
            for k in list {
                let new = if matches!(low[k].as_str(), "мил" | "милы") { Some("мила".to_string()) } else { fem_full(&low[k]) };
                if let Some(new) = new {
                    toks[k].0 = if toks[k].0.starts_with(char::is_uppercase) { upper_first(&new) } else { new };
                    changed = true;
                }
            }
        }
        i = j.max(i + 1);
    }
    if !changed {
        return text.to_string();
    }
    toks.into_iter().map(|t| t.0).collect()
}

const STRESSED_ADJ: &[&str] = &[
    "другой", "такой", "молодой", "большой", "плохой", "крутой", "смешной", "дорогой", "родной", "больной", "прямой", "простой", "святой", "злой",
    "немой", "слепой", "пустой", "живой", "глухой", "сухой", "босой", "худой", "седой", "чужой", "дурной", "голубой", "озорной", "шальной",
    "тугой", "тупой", "густой", "кривой", "лихой",
];

fn masculine_adj(low: &str) -> bool {
    STRESSED_ADJ.contains(&low)
        || low.chars().count() >= 4 && low != "гений" && ["ый", "жий", "ший", "щий", "чий", "кий", "гий", "хий", "ний"].iter().any(|end| low.ends_with(end))
}

fn feminine_adj(low: &str) -> bool {
    low.chars().count() >= 4 && (low.ends_with("ая") || low.ends_with("яя"))
}

fn as_masculine(low: &str) -> String {
    let base = stem(low);
    let stressed = format!("{base}ой");
    if STRESSED_ADJ.contains(&stressed.as_str()) {
        stressed
    } else if low.ends_with("яя") || base.ends_with(['к', 'г', 'х', 'ж', 'ш', 'щ', 'ч']) {
        format!("{base}ий")
    } else {
        format!("{base}ый")
    }
}

pub(crate) fn named_subject(orig: &str, text: &str, english: &str, name: &str) -> String {
    const ACTS: &[&str] = &[
        "said", "says", "did", "does", "has", "had", "is", "was", "wrote", "gave", "came", "went", "taught", "told", "made", "thought", "would", "will",
        "can", "could", "just", "also", "knew", "found", "took", "brought", "sent", "built", "got", "put", "left", "saw", "bought",
    ];
    const AUX: &[&str] = &["did", "does", "would", "will", "could", "can", "has", "had", "is", "was"];
    const BETWEEN: &[&str] = &["же", "уже", "однажды", "тогда", "именно", "вчера", "мне", "тебе", "это", "меня", "тебя", "нам", "нас"];
    if !text.contains(name) {
        return text.to_string();
    }
    let low = strip_tags(orig).to_lowercase();
    let said: Vec<&str> = low.split(|c: char| !c.is_ascii_alphabetic()).filter(|w| !w.is_empty()).collect();
    let english = english.to_lowercase();
    let acts = (0..said.len()).filter(|&p| said[p] == english).any(|p| {
        let prev = if p > 0 { said[p - 1] } else { "" };
        let next = said.get(p + 1).copied().unwrap_or("");
        let object = matches!(prev, "to" | "with" | "for" | "about" | "at" | "of" | "from" | "like");
        !object && (ACTS.contains(&next) || next.len() > 3 && next.ends_with("ed"))
            || AUX.contains(&prev) && !next.is_empty()
            || prev == "said" && p > 1 && !matches!(said[p - 2], "i" | "you" | "he" | "she" | "we" | "they")
    });
    if !acts {
        return text.to_string();
    }
    let mut toks = split(text);
    let words: Vec<usize> = (0..toks.len()).filter(|&i| toks[i].1 == Kind::Word).collect();
    let mut changed = false;
    for n in 1..words.len() {
        if toks[words[n]].0 != name {
            continue;
        }
        let Some(v) = (0..n).rev().find(|&v| !BETWEEN.contains(&toks[words[v]].0.to_lowercase().as_str())) else { continue };
        let verb = toks[words[v]].0.clone();
        let own = v > 0 && matches!(toks[words[v - 1]].0.to_lowercase().as_str(), "я" | "ты" | "он");
        if own || toks[words[v] + 1..words[n]].iter().any(|t| t.1 == Kind::Break) || !is_past_dir(&verb.to_lowercase(), true) {
            continue;
        }
        if let Some(new) = adjust_past_verb_gender_ru(&verb, true) {
            toks[words[v]].0 = new;
            changed = true;
        }
    }
    if !changed {
        return text.to_string();
    }
    toks.into_iter().map(|t| t.0).collect()
}

pub(crate) fn agree_rest(orig: &str, text: &str, speaker: char, listener: char) -> String {
    const LINKING: &[&str] = &["выглядишь", "выгляжу", "чувствую", "чувствуешь", "стала", "стал", "становишься", "кажешься", "кажусь", "был", "была", "будешь", "буду"];
    const ADVERBS: &[&str] = &["сегодня", "сейчас", "всё", "все", "ещё", "всегда", "вся", "весь", "какой-то", "какая-то"];
    const PLURALS: &[(&str, &str, &str)] = &[
        ("вошли", "вошёл", "вошла"), ("открыли", "открыл", "открыла"), ("легли", "лёг", "легла"), ("поднялись", "поднялся", "поднялась"),
        ("зашли", "зашёл", "зашла"), ("вышли", "вышел", "вышла"), ("пришли", "пришёл", "пришла"),
    ];
    let en = strip_tags(orig).to_lowercase().replace('\u{2019}', "'");
    let said: Vec<&str> = en.split(|c: char| !(c.is_ascii_alphabetic() || c == '\'')).filter(|w| !w.is_empty()).collect();
    let singular = !plural_en(orig);
    let others = said.iter().any(|w| matches!(*w, "they" | "we" | "us" | "them" | "both"));
    let mut toks = split(text);
    let words: Vec<usize> = (0..toks.len()).filter(|&i| toks[i].1 == Kind::Word).collect();
    let low: Vec<String> = words.iter().map(|&i| bare(&toks[i].0.to_lowercase()).to_string()).collect();
    let count = words.len();
    let marks = |toks: &[(String, Kind)], a: usize, b: usize| toks[a + 1..b].iter().filter(|t| t.1 == Kind::Break).map(|t| t.0.clone()).collect::<String>();
    let next_of = |toks: &[(String, Kind)], n: usize| (n + 1 < count && marks(toks, words[n], words[n + 1]).is_empty()).then_some(n + 1);
    let prev_mark = |toks: &[(String, Kind)], n: usize| toks[..words[n]].iter().rev().find(|t| t.1 != Kind::Other && !t.0.trim().is_empty()).map(|t| t.0.clone()).unwrap_or_default();
    let next_mark = |toks: &[(String, Kind)], n: usize| toks[words[n] + 1..].iter().find(|t| t.1 != Kind::Other && !t.0.trim().is_empty()).map(|t| t.0.clone()).unwrap_or_default();
    let ends = |toks: &[(String, Kind)], n: usize| match next_of(toks, n) {
        None => true,
        Some(m) => {
            matches!(low[m].as_str(), "и" | "а" | "но" | "чем" | "чтобы" | "когда" | "для" | "от" | "из-за" | "сегодня" | "сейчас" | "внутри")
                || low[m] == "в" && next_of(toks, m).is_some_and(|k| low[k] == "себе")
                || toks[words[m]].0.starts_with(|c: char| c.is_uppercase())
        }
    };
    let mut changed = false;
    let mut put = |toks: &mut Vec<(String, Kind)>, n: usize, new: &str| {
        let old = toks[words[n]].0.clone();
        let core = bare(&old);
        let head = &old[..old.len() - core.len()];
        if core.to_lowercase() != new {
            let fixed = if core.starts_with(char::is_uppercase) { upper_first(new) } else { new.to_string() };
            toks[words[n]].0 = format!("{head}{fixed}");
            changed = true;
        }
    };
    let gendered = |known: char| matches!(known, 'M' | 'F');
    for n in 0..count {
        let known = match low[n].as_str() {
            "я" => speaker,
            "ты" if singular => listener,
            _ => continue,
        };
        if !gendered(known) {
            continue;
        }
        let mut links: Vec<usize> = Vec::new();
        let (mut copula, mut seen) = (false, false);
        let mut at = n;
        while at + 1 < count && matches!(marks(&toks, words[at], words[at + 1]).as_str(), "" | "—" | "–") || seen && at + 1 < count && marks(&toks, words[at], words[at + 1]) == "," {
            at += 1;
            let cur = low[at].clone();
            let last = ends(&toks, at);
            let linking = LINKING.contains(&cur.as_str());
            let agreeing = matches!(cur.as_str(), "такой" | "такая" | "самый" | "самая" | "какой-то" | "какая-то");
            copula |= linking;
            if linking || ADVERBS.contains(&cur.as_str()) && !agreeing || LINKS.contains(&cur.as_str()) && !agreeing || agreeing && !last || seen && matches!(cur.as_str(), "и" | "а") {
                if agreeing {
                    links.push(at);
                }
                continue;
            }
            let masculine = masculine_adj(&cur) && !(copula && cur.ends_with("ой"));
            let feminine = feminine_adj(&cur);
            if !masculine && !feminine {
                break;
            }
            let mixed_masculine = links.iter().any(|&k| matches!(low[k].as_str(), "такой" | "самый" | "какой-то"));
            let mixed_feminine = links.iter().any(|&k| matches!(low[k].as_str(), "такая" | "самая" | "какая-то"));
            if last && known == 'F' && (masculine || mixed_masculine) {
                if masculine {
                    if let Some(new) = fem_full(&cur) {
                        put(&mut toks, at, &new);
                    } else {
                        break;
                    }
                }
                for &k in &links {
                    let new = match low[k].as_str() {
                        "такой" => "такая",
                        "самый" => "самая",
                        "какой-то" => "какая-то",
                        _ => continue,
                    };
                    put(&mut toks, k, new);
                }
            } else if last && known == 'M' && !copula && feminine && mixed_masculine {
                put(&mut toks, at, &as_masculine(&cur));
            } else if last && known == 'M' && !copula && masculine && mixed_feminine {
                for &k in &links {
                    let new = match low[k].as_str() {
                        "такая" => "такой",
                        "самая" => "самый",
                        "какая-то" => "какой-то",
                        _ => continue,
                    };
                    put(&mut toks, k, new);
                }
            }
            seen = true;
            links.clear();
        }
    }
    let (mut you_acted, mut you) = (false, false);
    for n in 0..count {
        let word = low[n].clone();
        let next = next_of(&toks, n);
        if n > 0 && marks(&toks, words[n - 1], words[n]).contains(['.', '!', '?']) {
            (you, you_acted) = (false, false);
        }
        you |= word == "ты";
        you_acted |= you && (is_past_dir(&word, true) || is_past_dir(&word, false));
        if singular && !others && you_acted && (prev_mark(&toks, n) == "," || n > 0 && low[n - 1] == "и") {
            if let Some(&(_, he, she)) = PLURALS.iter().find(|p| p.0 == word) {
                if gendered(listener) {
                    put(&mut toks, n, if listener == 'F' { she } else { he });
                }
            }
        }
        let third = next.and_then(|m| next_of(&toks, m));
        if gendered(speaker) && next.is_some_and(|m| matches!(low[m].as_str(), "бы" | "ли" | "б")) && third.is_some_and(|k| low[k] == "я") {
            if let Some(new) = adjust_past_verb_gender_ru(&word, speaker == 'F') {
                put(&mut toks, n, &new.to_lowercase());
            }
        }
        if singular && gendered(listener) && matches!(word.as_str(), "понял" | "поняла" | "уяснил" | "уяснила") && prev_mark(&toks, n) == "," && next_mark(&toks, n) == "?" {
            let new = match (word.starts_with("понял"), listener) {
                (true, 'F') => "поняла",
                (true, _) => "понял",
                (false, 'F') => "уяснила",
                (false, _) => "уяснил",
            };
            put(&mut toks, n, new);
        }
        if gendered(speaker)
            && matches!(word.as_str(), "сам" | "сама")
            && next.is_some_and(|m| low[m] == "того")
            && (n + 1..count).take_while(|&k| !marks(&toks, words[k - 1], words[k]).contains(['.', '!', '?'])).any(|k| low[k] == "я")
        {
            put(&mut toks, n, if speaker == 'F' { "сама" } else { "сам" });
        }
        if gendered(listener)
            && matches!(word.as_str(), "сам" | "сама")
            && (en.contains("by yourself") || en.contains("yourself"))
            && n > 0
            && (low[n - 1].ends_with("ть") || low[n - 1].ends_with("ться"))
        {
            put(&mut toks, n, if listener == 'F' { "сама" } else { "сам" });
        }
        if gendered(speaker) && en.contains("sure i ") && matches!(word.as_str(), "уверен" | "уверена") {
            if let Some(that) = Some(n + 1).filter(|&m| m < count && low[m] == "что") {
                if let Some(mut k) = next_of(&toks, that) {
                    if low[k] == "не" {
                        k = next_of(&toks, k).unwrap_or(k);
                    }
                    if is_past_dir(&low[k], speaker == 'F') {
                        if let Some(new) = adjust_past_verb_gender_ru(&low[k], speaker == 'F') {
                            put(&mut toks, k, &new);
                        }
                    }
                }
                put(&mut toks, n, if speaker == 'F' { "уверена" } else { "уверен" });
            }
        }
        let opening = (0..n).rev().take_while(|&k| !marks(&toks, words[k], words[k + 1]).contains(['.', '!', '?'])).all(|k| matches!(low[k].as_str(), "о" | "да" | "ну" | "и" | "а" | "что"));
        if gendered(speaker) && opening {
            for (english, he, she) in [("i'm glad", "рад", "рада"), ("i am glad", "рад", "рада"), ("i'm sure", "уверен", "уверена"), ("i am sure", "уверен", "уверена")] {
                if en.contains(english) && (word == he || word == she) {
                    put(&mut toks, n, if speaker == 'F' { she } else { he });
                }
            }
        }
        if matches!(word.as_str(), "какой" | "такой") {
            let pronoun = next.and_then(|m| if low[m] == "же" { next_of(&toks, m) } else { Some(m) }).filter(|&m| matches!(low[m].as_str(), "ты" | "я"));
            if let Some(p) = pronoun {
                let known = if low[p] == "я" { speaker } else if singular { listener } else { 'U' };
                if let Some(a) = next_of(&toks, p) {
                    let adjective = known != 'M' && feminine_adj(&low[a]) && ends(&toks, a);
                    let essence = known == 'F' && word == "какой" && low[a] == "есть";
                    if adjective || essence {
                        put(&mut toks, n, if word == "какой" { "какая" } else { "такая" });
                    }
                    if essence && n > 1 && low[n - 1] == "такой" && low[n - 2].starts_with("нрави") {
                        put(&mut toks, n - 1, "то");
                        if matches!(low[n - 2].as_str(), "нравился" | "нравилась") {
                            put(&mut toks, n - 2, "нравилось");
                        }
                    }
                }
            }
        }
        if matches!(word.as_str(), "обещал" | "обещала") && next.is_none() && n > 0 && (low[n - 1] == "как" || n > 1 && low[n - 1] == "и" && low[n - 2] == "как") {
            let who = if en.contains("as promised") || en.contains("as i promised") {
                speaker
            } else if en.contains("as you promised") {
                listener
            } else {
                'U'
            };
            if gendered(who) {
                put(&mut toks, n, if who == 'F' { "обещала" } else { "обещал" });
            }
        }
        if listener == 'M' && (word.starts_with("вид") || word.starts_with("увид")) && next.is_some_and(|m| low[m] == "тебя") {
            if let Some(k) = third.filter(|&k| matches!(low[k].as_str(), "другой" | "такой") && ends(&toks, k)) {
                let new = if low[k] == "другой" { "другим" } else { "таким" };
                put(&mut toks, k, new);
            }
        }
        if listener == 'F' && word == "мой" && prev_mark(&toks, n) == "," && said.contains(&"my") {
            if let Some(k) = next.filter(|&k| masculine_adj(&low[k]) && matches!(next_mark(&toks, k).as_str(), "" | "." | "!" | "?" | "…")) {
                if let Some(new) = fem_full(&low[k]) {
                    put(&mut toks, n, "моя");
                    put(&mut toks, k, &new);
                }
            }
        }
        if matches!(word.as_str(), "хочешь" | "хочу") && n + 3 < count && low[n + 1] == "чтобы" && matches!(low[n + 2].as_str(), "свела" | "свёл" | "свел") && low[n + 3] == "меня" {
            put(&mut toks, n + 2, "свести");
            for t in words[n] + 1..=words[n + 1] + 1 {
                if t == words[n + 1] || toks[t].0 == "," || t > words[n + 1] && toks[t].0 == " " {
                    toks[t].0.clear();
                }
            }
        }
    }
    if !changed {
        return text.to_string();
    }
    toks.into_iter().map(|t| t.0).collect()
}

fn upper_first(s: &str) -> String {
    let mut it = s.chars();
    it.next().map(|c| c.to_uppercase().chain(it).collect()).unwrap_or_default()
}

fn short_form_dir(low: &str, between: &[String], female: bool) -> Option<String> {
    const SHORT: &[(&str, &str)] = &[
        ("прав", "права"), ("здоров", "здорова"), ("мокр", "мокра"), ("гол", "гола"),
        ("обнажён", "обнажена"), ("обнажен", "обнажена"), ("развращён", "развращена"), ("развращен", "развращена"),
        ("похотлив", "похотлива"), ("страстен", "страстна"), ("нежен", "нежна"), ("горяч", "горяча"),
        ("влажен", "влажна"), ("сладок", "сладка"), ("послушен", "послушна"), ("непослушен", "непослушна"),
        ("покорен", "покорна"), ("удовлетворён", "удовлетворена"), ("удовлетворен", "удовлетворена"),
        ("неудовлетворён", "неудовлетворена"), ("неудовлетворен", "неудовлетворена"),
        ("испорчен", "испорчена"), ("сломлен", "сломлена"), ("унижен", "унижена"), ("привязан", "привязана"),
        ("обездвижен", "обездвижена"), ("расслаблен", "расслаблена"),
        ("разгорячён", "разгорячена"), ("разгорячен", "разгорячена"),
        ("истощён", "истощена"), ("истощен", "истощена"),
        ("опустошён", "опустошена"), ("опустошен", "опустошена"),
        ("заведён", "заведена"), ("заведен", "заведена"),
        ("увлечён", "увлечена"), ("увлечен", "увлечена"),
        ("соблазнён", "соблазнена"), ("соблазнен", "соблазнена"),
        ("околдован", "околдована"), ("заворожён", "заворожена"), ("заворожен", "заворожена"),
        ("опьянён", "опьянена"), ("опьянен", "опьянена"),
        ("ослеплён", "ослеплена"), ("ослеплен", "ослеплена"),
        ("поглощён", "поглощена"), ("поглощен", "поглощена"),
        ("охвачен", "охвачена"), ("покрыт", "покрыта"), ("испачкан", "испачкана"),
        ("залит", "залита"), ("наполнен", "наполнена"), ("переполнен", "переполнена"),
        ("зажат", "зажата"), ("прижат", "прижата"), ("пойман", "поймана"),
        ("схвачен", "схвачена"), ("брошен", "брошена"), ("покинут", "покинута"),
        ("похищен", "похищена"), ("вынужден", "вынуждена"),
        ("принуждён", "принуждена"), ("принужден", "принуждена"),
        ("наказан", "наказана"), ("вознаграждён", "вознаграждена"), ("вознагражден", "вознаграждена"),
        ("разоблачён", "разоблачена"), ("разоблачен", "разоблачена"),
        ("нагл", "нагла"), ("скромен", "скромна"), ("робок", "робка"), ("игрив", "игрива"), ("невредим", "невредима"),
        ("возбуждён", "возбуждена"), ("возбужден", "возбуждена"), ("мёртв", "мертва"), ("мертв", "мертва"), ("хорош", "хороша"), ("плох", "плоха"),
        ("честен", "честна"), ("намерен", "намерена"), ("уверен", "уверена"), ("готов", "готова"), ("рад", "рада"), ("должен", "должна"),
        ("согласен", "согласна"), ("виноват", "виновата"), ("занят", "занята"), ("свободен", "свободна"), ("счастлив", "счастлива"), ("голоден", "голодна"),
        ("жив", "жива"), ("зол", "зла"), ("пьян", "пьяна"), ("удивлён", "удивлена"), ("удивлен", "удивлена"), ("смущён", "смущена"), ("смущен", "смущена"),
        ("расстроен", "расстроена"), ("раздосадован", "раздосадована"), ("ошарашен", "ошарашена"), ("шокирован", "шокирована"), ("впечатлён", "впечатлена"),
        ("впечатлен", "впечатлена"), ("польщён", "польщена"), ("польщен", "польщена"), ("тронут", "тронута"), ("убеждён", "убеждена"), ("убежден", "убеждена"),
        ("осведомлён", "осведомлена"), ("осведомлен", "осведомлена"), ("потрясён", "потрясена"), ("потрясен", "потрясена"), ("напуган", "напугана"),
        ("измотан", "измотана"), ("взволнован", "взволнована"), ("обеспокоен", "обеспокоена"), ("заинтригован", "заинтригована"), ("разочарован", "разочарована"),
        ("благодарен", "благодарна"), ("способен", "способна"), ("застенчив", "застенчива"), ("ревнив", "ревнива"), ("ленив", "ленива"), ("осторожен", "осторожна"),
        ("доволен", "довольна"), ("знаком", "знакома"), ("одинок", "одинока"), ("влюблён", "влюблена"), ("влюблен", "влюблена"), ("обязан", "обязана"),
        ("терпелив", "терпелива"), ("подавлен", "подавлена"), ("ранен", "ранена"), ("спокоен", "спокойна"), ("ошеломлён", "ошеломлена"), ("ошеломлен", "ошеломлена"),
        ("стабилен", "стабильна"), ("нестабилен", "нестабильна"), ("невиновен", "невиновна"), ("виновен", "виновна"), ("силён", "сильна"), ("силен", "сильна"), ("слаб", "слаба"), ("достоин", "достойна"), ("устал", "устала"), ("предан", "предана"), ("бессилен", "бессильна"), ("беспомощен", "беспомощна"), ("болен", "больна"), ("красив", "красива"), ("умён", "умна"), ("умен", "умна"), ("глуп", "глупа"), ("смел", "смела"), ("храбр", "храбра"), ("груб", "груба"), ("жесток", "жестока"), ("вежлив", "вежлива"), ("серьёзен", "серьёзна"), ("внимателен", "внимательна"), ("опасен", "опасна"), ("полезен", "полезна"), ("бесполезен", "бесполезна"), ("безоружен", "безоружна"), ("одержим", "одержима"), ("осквернён", "осквернена"), ("проклят", "проклята"), ("спасён", "спасена"), ("обречён", "обречена"), ("потерян", "потеряна"), ("поражён", "поражена"), ("возмущён", "возмущена"), ("взбешён", "взбешена"), ("озадачен", "озадачена"), ("восхищён", "восхищена"), ("очарован", "очарована"), ("настроен", "настроена"), ("подготовлен", "подготовлена"), ("вооружён", "вооружена"), ("наслышан", "наслышана"), ("безумен", "безумна"), ("невинен", "невинна"), ("наивен", "наивна"), ("упрям", "упряма"), ("горд", "горда"), ("сыт", "сыта"), ("трезв", "трезва"), ("одет", "одета"), ("раздет", "раздета"), ("прощён", "прощена"), ("прощен", "прощена"), ("противен", "противна"), ("создан", "создана"), ("рождён", "рождена"), ("рожден", "рождена"), ("избран", "избрана"),         ("приговорён", "приговорена"), ("заперт", "заперта"), ("связан", "связана"),
        ("великолепен", "великолепна"), ("прекрасен", "прекрасна"), ("чудесен", "чудесна"),
        ("восхитителен", "восхитительна"), ("очарователен", "очаровательна"),
        ("привлекателен", "привлекательна"), ("удивителен", "удивительна"),
        ("замечателен", "замечательна"), ("идеален", "идеальна"), ("безупречен", "безупречна"),
        ("неотразим", "неотразима"), ("уникален", "уникальна"), ("талантлив", "талантлива"),
        ("ужасен", "ужасна"), ("отвратителен", "отвратительна"), ("жалок", "жалка"),
        ("мил", "мила"), ("дорог", "дорога"), ("близок", "близка"),
        ("верен", "верна"), ("неверен", "неверна"), ("любопытен", "любопытна"),
        ("общителен", "общительна"), ("волен", "вольна"),
        ("молод", "молода"), ("стар", "стара"), ("добр", "добра"),
        ("похож", "похожа"), ("нужен", "нужна"), ("важен", "важна"),
        ("интересен", "интересна"), ("приятен", "приятна"), ("неприятен", "неприятна"),
        ("склонен", "склонна"), ("привычен", "привычна"),
        ("заинтересован", "заинтересована"), ("испуган", "испугана"),
        ("утомлён", "утомлена"), ("утомлен", "утомлена"),
        ("обижен", "обижена"), ("рассержен", "рассержена"),
        ("раздражён", "раздражена"), ("раздражен", "раздражена"),
        ("сосредоточен", "сосредоточена"), ("растерян", "растеряна"),
    ];
    if between.iter().any(|w| w == "кто" || w == "как") {
        return None;
    }
    if female {
        SHORT.iter().find(|(m, _)| *m == low).map(|(_, f)| f.to_string())
    } else {
        SHORT.iter().find(|(_, f)| *f == low).map(|(m, _)| m.to_string())
    }
}

/// «я такой настойчивый» → «такая настойчивая», «быть таким глупым» → «такой глупой»
fn full_form(low: &str, between: &[String]) -> Option<String> {
    const DEGREE: &[&str] = &[
        "такой", "такая", "таким", "же", "очень", "слишком", "довольно", "не", "просто", "немного", "достаточно", "самый", "самая", "самым", "настолько",
        "всегда", "была", "быть", "могла", "буду", "кажусь", "казалась", "кажешься", "выгляжу", "выглядишь", "бы", "уже", "всё", "ещё", "совсем", "ужасно", "чертовски", "реально", "действительно", "стала", "и", "тоже", "здесь", "тут",
    ];
    if !between.iter().all(|w| DEGREE.contains(&w.as_str())) || low.chars().count() < 5 {
        return None;
    }
    let soft = |stem: &str| stem.ends_with('н') && matches!(stem, "последн" | "лишн" | "син" | "крайн" | "искренн" | "древн");
    if let Some(stem) = low.strip_suffix("ый") {
        if low == "который" {
            return None;
        }
        return Some(format!("{stem}ая"));
    }
    if let Some(stem) = low.strip_suffix("ий") {
        if soft(stem) {
            return Some(format!("{stem}яя"));
        }
        if stem.ends_with(['к', 'г', 'х', 'ш', 'щ', 'ч', 'ж']) {
            return Some(format!("{stem}ая"));
        }
        return None;
    }
    let was = between.iter().any(|w| matches!(w.as_str(), "быть" | "была" | "буду" | "стала" | "кажусь" | "казалась" | "кажешься" | "выгляжу" | "выглядишь"));
    if was {
        let odd = [("твоим", "твоей"), ("моим", "моей"), ("своим", "своей"), ("одним", "одной"), ("самим", "самой"), ("чужим", "чужой"), ("большим", "большой")];
        if let Some((_, fem)) = odd.iter().find(|(m, _)| *m == low) {
            return Some(fem.to_string());
        }
        if let Some(stem) = low.strip_suffix("ым") {
            return Some(format!("{stem}ой"));
        }
        if let Some(stem) = low.strip_suffix("им") {
            let hiss = stem.ends_with(['ш', 'щ', 'ж', 'ч']) || soft(stem);
            return Some(if hiss { format!("{stem}ей") } else { format!("{stem}ой") });
        }
    }
    None
}

fn is_past_dir(low: &str, female: bool) -> bool {
    const NOUNS: &[&str] = &["сначала", "догола", "дотла", "добела", "предел", "отдел", "раздел", "карнавал", "коктейл", "провал", "перевал", "обвал", "завал", "похвал", "бокал", "накал", "запал", "развал"];
    if low.contains('-') || NOUNS.contains(&low) {
        return false;
    }
    is_past_verb_only_ru(low, female)
}

/// Женские имена героев в нижнем регистре: по ним правится «Киндра сказал».
pub(crate) fn add_heroine_names<'a>(genders: &mut HashMap<String, char>, speakers: impl Iterator<Item = &'a str>, gender_of: impl Fn(&str) -> char) {
    for who in speakers {
        let who = strip_tags(who);
        let who = who.trim();
        let single = who.len() >= 3 && who.chars().all(char::is_alphabetic);
        if single && !genders.contains_key(&who.to_ascii_lowercase()) && gender_of(who) == 'F' {
            genders.insert(who.to_ascii_lowercase(), 'F');
        }
    }
}

/// Герой игры — кто говорит чаще всех. Ключ «» — реплики без имени: меню, подсказки, мысли.
pub(crate) fn add_hero(genders: &mut HashMap<String, char>, script: &[ScriptEntry]) {
    let mut lines: HashMap<&str, usize> = HashMap::new();
    let said = script.iter().filter(|e| e.k == "say" && !e.w.trim().is_empty());
    for e in said.clone() {
        *lines.entry(e.w.as_str()).or_default() += 1;
    }
    let mut top: Vec<(&str, usize)> = lines.into_iter().collect();
    top.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(b.0)));
    let Some(&(who, n)) = top.first() else { return };
    let next = top.get(1).map_or(0, |t| t.1);
    if n * 5 < said.count() || n * 2 < next * 3 {
        return;
    }
    let sex = resolve_speaker_gender(who, genders);
    if sex != 'U' {
        genders.entry(String::new()).or_insert(sex);
    }
}

/// «Ты готовы?», «Готовы ли ты» — после замены «вы» на «ты» остаётся множественное число.
pub(crate) fn singular_after_ty(text: &str, listener: char) -> String {
    let mut toks = split(text);
    let mut changed = false;
    let is_break = |t: &(String, Kind)| t.1 != Kind::Word && t.0.contains([',', '.', '!', '?', ';', ':', '—', '–', '…', '(', ')', '\n']);
    for i in 0..toks.len() {
        if toks[i].1 != Kind::Word
            || !matches!(
                toks[i].0.to_lowercase().as_str(),
                "ты" | "будь" | "будешь" | "станешь" | "останешься" | "выглядишь"
            )
        {
            continue;
        }
        let ahead: Vec<usize> = (i + 1..toks.len()).take_while(|&j| !is_break(&toks[j])).filter(|&j| toks[j].1 == Kind::Word).take(5).collect();
        let back: Vec<usize> = (0..i).rev().take_while(|&j| !is_break(&toks[j])).filter(|&j| toks[j].1 == Kind::Word).take(3).collect();
        for side in [ahead, back] {
            for j in side {
                let low = toks[j].0.to_lowercase();
                if matches!(low.as_str(), "и" | "или" | "что" | "чтобы" | "кто" | "где" | "все") || OTHER_SUBJECT.contains(&low.as_str()) {
                    break;
                }
                if let Some(one) = singularize_pl_short_pred_ru(&toks[j].0, listener == 'F') {
                    toks[j].0 = one;
                    changed = true;
                    break;
                }
            }
        }
    }
    if !changed {
        return text.to_string();
    }
    toks.into_iter().map(|t| t.0).collect()
}

fn same_case(src: &str, word: &str) -> String {
    let letters: Vec<char> = src.chars().filter(|c| c.is_alphabetic()).collect();
    if letters.len() > 1 && letters.iter().all(|c| c.is_uppercase()) {
        return word.to_uppercase();
    }
    match_case(src, word)
}

fn swear_ranks(orig: &str) -> Vec<bool> {
    orig.to_lowercase()
        .split(|c: char| !c.is_ascii_alphabetic())
        .filter_map(|w| {
            if w.starts_with("fuck") || w.starts_with("motherfuck") {
                Some(true)
            } else if w.starts_with("damn") || w.starts_with("goddam") || w.starts_with("shit") || w.ends_with("shit") || matches!(w, "dammit" | "hell" | "heck" | "crap" | "hella") {
                Some(false)
            } else {
                None
            }
        })
        .collect()
}

fn soften_strong(hit: &str, text: &str, level: u8) -> String {
    let had = hit.to_lowercase().replace('ё', "е");
    let mut toks = split(text);
    let words: Vec<usize> = (0..toks.len()).filter(|&i| toks[i].1 == Kind::Word).collect();
    for (k, &at) in words.iter().enumerate() {
        let src = toks[at].0.clone();
        let low = src.to_lowercase().replace('ё', "е");
        if level >= 2 && had.contains(&low) {
            continue;
        }
        let prev = if k > 0 { toks[words[k - 1]].0.to_lowercase() } else { String::new() };
        let new = if let Some(end) = low.strip_prefix("ебан").filter(|e| matches!(*e, "ый" | "ая" | "ое" | "ые" | "ую" | "ой" | "ого" | "ому" | "ым" | "ом" | "ых" | "ыми")) {
            if level >= 2 {
                format!("грёбан{end}")
            } else {
                let end = match end {
                    "ый" => "",
                    "ая" => "а",
                    "ое" => "о",
                    "ые" => "ы",
                    "ую" => "у",
                    e => e,
                };
                format!("чёртов{end}")
            }
        } else if let Some(end) = low.strip_prefix("хуйн").filter(|e| matches!(*e, "я" | "ю" | "и" | "е" | "ей")) {
            if level >= 2 {
                format!("херн{}", if end == "ей" { "ёй" } else { end })
            } else {
                let end = match end {
                    "я" => "а",
                    "ю" => "у",
                    "и" => "ы",
                    "ей" => "ой",
                    e => e,
                };
                format!("ерунд{end}")
            }
        } else if level >= 2 {
            continue;
        } else {
            match low.as_str() {
                "блядь" | "бля" => {
                    let aside = k > 0 && toks[words[k - 1] + 1..at].iter().any(|t| t.0.contains(',')) && prev.chars().count() > 2 && !matches!(prev.as_str(), "блядь" | "чёрт" | "нет" | "вот");
                    if aside { "чёрт возьми" } else { "чёрт" }.to_string()
                }
                "нахуй" => "к чёрту".to_string(),
                "хуя" if prev == "какого" => "чёрта".to_string(),
                "охуеть" => "ого".to_string(),
                _ => continue,
            }
        };
        toks[at].0 = same_case(&src, &new);
    }
    toks.into_iter().map(|t| t.0).collect()
}

pub(crate) fn fit_swear(orig: &str, hit: &str, text: &str, level: u8) -> String {
    let low = orig.to_lowercase();
    if !low.contains("fuck") && !low.contains("bullshit") {
        return text.to_string();
    }
    let text = if level >= 3 { text.to_string() } else { soften_strong(hit, text, level) };
    if level >= 2 && !low.contains("fuck budd") {
        strong_swear(orig, &text, level)
    } else {
        text
    }
}

fn strong_swear(orig: &str, text: &str, level: u8) -> String {
    const DEGREE: &[&str] = &["нрав", "понрав", "любл", "люби", "хоч", "хоте", "раздраж", "бес", "скуча", "ненави", "бою", "боиш", "боит", "бол", "горж", "горд", "уста", "пуга", "завид"];
    const GOOD: &[&str] = &["хорош", "крут", "мил", "идеальн", "красив", "приятн", "классн", "вкусн", "горяч", "сексуальн", "потряс", "смешн", "умн", "весел"];
    const FLAT: &[&str] = &["лучш", "мертв", "правд", "прав", "серьезн", "перв", "последн"];
    const ADJ_ENDS: &[&str] = &["ый", "ий", "ой", "ая", "яя", "ое", "ее", "ые", "ие", "ого", "его", "ому", "ему", "ым", "им", "ом", "ем", "ую", "юю", "ых", "их", "ыми", "ими"];
    let full = level >= 3;
    let cry = if full { "блядь" } else { "бля" };
    let away = if full { "нахуй" } else { "на хрен" };
    let ranks = swear_ranks(orig);
    if !ranks.contains(&true) {
        return text.to_string();
    }
    let low_en = orig.to_lowercase();
    let has = |list: &[&str]| low_en.split(|c: char| !c.is_ascii_alphabetic()).any(|w| list.contains(&w));
    let mut toks = split(text);
    let words: Vec<usize> = (0..toks.len()).filter(|&i| toks[i].1 == Kind::Word).collect();
    let low: Vec<String> = words.iter().map(|&i| toks[i].0.to_lowercase().replace('ё', "е")).collect();
    let near = |toks: &[(String, Kind)], a: usize, b: usize| toks[words[a] + 1..words[b]].iter().all(|t| t.0.trim().is_empty());
    let strong_word = |w: &str| {
        ["бляд", "хуй", "хуе", "хуя", "хую", "хуи", "пизд", "ебан", "ебат", "ебну", "ебл", "ебок", "ебис", "еба", "бля", "хрен", "трах", "дерьм", "херн", "охрен", "сран", "говн"].iter().any(|p| w.contains(p))
    };
    let mut found: Vec<(usize, bool)> = Vec::new();
    for k in 0..low.len() {
        let w = low[k].rsplit('-').next().unwrap_or("");
        let prev = (k > 0 && near(&toks, k - 1, k)).then(|| low[k - 1].as_str());
        let next = (k + 1 < low.len() && near(&toks, k, k + 1)).then(|| low[k + 1].as_str());
        let soft = match w {
            "черт" | "чертовски" => true,
            "черту" => prev == Some("к") && has(&["fuck"]),
            "черта" => prev == Some("какого"),
            "хрена" => full && matches!(prev, Some("какого" | "ни")),
            "отвали" | "отвалите" => full && low_en.contains("fuck off"),
            "иди" => next == Some("ты") && low_en.contains("fuck you"),
            _ => w.strip_prefix("чертов").is_some_and(|e| matches!(e, "" | "а" | "о" | "ы" | "у" | "ой" | "ого" | "ому" | "ым" | "ом" | "ых" | "ыми")),
        };
        if soft || strong_word(w) {
            found.push((k, soft));
        }
    }
    let only_fuck = !ranks.contains(&false);
    let paired = ranks.len() == found.len();
    let mut changed = false;
    for (n, &(k, soft)) in found.iter().enumerate() {
        if !soft {
            continue;
        }
        let w = low[k].rsplit('-').next().unwrap_or("").to_string();
        let sure = if only_fuck {
            true
        } else if paired {
            ranks[n]
        } else if w.starts_with("чертов") {
            has(&["fucking", "fuckin"]) && !has(&["damn", "damned", "goddamn", "goddam", "hell", "hella"])
        } else if matches!(w.as_str(), "черта" | "хрена") {
            low_en.contains("the fuck") && !low_en.contains("the hell") && !low_en.contains("the heck")
        } else {
            false
        };
        if !sure {
            continue;
        }
        let at = words[k];
        let src = toks[at].0.clone();
        let prev = (k > 0 && near(&toks, k - 1, k)).then_some(k.wrapping_sub(1));
        let next = (k + 1 < low.len() && near(&toks, k, k + 1)).then_some(k + 1);
        let next_low = next.map(|n| low[n].clone()).unwrap_or_default();
        let clear = |toks: &mut Vec<(String, Kind)>, from: usize, to: usize| {
            for t in &mut toks[from..to] {
                t.0.clear();
            }
        };
        match w.as_str() {
            "черт" => {
                if next_low == "бы" || next_low == "его" || next_low == "знает" {
                    continue;
                }
                if next_low == "с" {
                    toks[at].0 = same_case(&src, if full { "хуй" } else { "хрен" });
                } else if matches!(next_low.as_str(), "возьми" | "побери") {
                    let end = words[next.unwrap_or(k)];
                    let object = (k + 2 < low.len() && near(&toks, k + 1, k + 2)).then(|| low[k + 2].clone());
                    let thrown = object.is_some_and(|o| matches!(o.as_str(), "это" | "эту" | "этот" | "их" | "его" | "ее" | "тебя" | "все"));
                    toks[at].0 = same_case(&src, if thrown { away } else { cry });
                    clear(&mut toks, at + 1, end + 1);
                } else if let Some((head, _)) = src.rsplit_once('-') {
                    let letter = if head.starts_with(char::is_uppercase) { "Б" } else { "б" };
                    let head: Vec<&str> = head.split('-').map(|_| letter).collect();
                    toks[at].0 = format!("{}-{cry}", head.join("-"));
                } else {
                    toks[at].0 = same_case(&src, cry);
                }
                changed = true;
            }
            "черту" => {
                let Some(p) = prev else { continue };
                let lead = toks[words[p]].0.clone();
                toks[words[p]].0 = if src.chars().all(char::is_uppercase) { away.to_uppercase() } else { match_case(&lead, away) };
                clear(&mut toks, words[p] + 1, at + 1);
                changed = true;
            }
            "черта" | "хрена" => {
                let Some(p) = prev else { continue };
                if low[p] == "ни" {
                    let lead = toks[words[p]].0.clone();
                    toks[words[p]].0 = if src.chars().all(char::is_uppercase) { "НИХУЯ".to_string() } else { match_case(&lead, "нихуя") };
                    clear(&mut toks, words[p] + 1, at + 1);
                } else {
                    toks[at].0 = same_case(&src, if full { "хуя" } else { "хрена" });
                }
                changed = true;
            }
            "отвали" => {
                toks[at].0 = same_case(&src, "отъебись");
                changed = true;
            }
            "отвалите" => {
                toks[at].0 = same_case(&src, "отъебитесь");
                changed = true;
            }
            "иди" => {
                let after = (k + 2 < low.len() && near(&toks, k + 1, k + 2)).then(|| low[k + 2].clone()).unwrap_or_default();
                if matches!(after.as_str(), "к" | "в" | "на" | "нахуй" | "отсюда") {
                    continue;
                }
                let you = words[k + 1];
                toks[you].0 = same_case(&toks[you].0.clone(), away);
                changed = true;
            }
            "чертовски" => {
                let forms = crate::translate::renpy::dict::forms();
                let after_so = prev.is_some_and(|p| ["так", "таки", "настолько", "слишком"].contains(&low[p].as_str()) || (low[p].starts_with("так") || low[p].starts_with("как")) && low[p].chars().count() <= 6 && low[p] != "также");
                let verb = !after_so && (forms.verb.contains_key(&next_low) || forms.verb_unsure.contains(&next_low));
                let whole = next_low.chars().count() > 3 && ADJ_ENDS.iter().any(|e| next_low.ends_with(e));
                let short = forms.short.contains_key(&next_low) || forms.short_one.contains_key(&next_low) || matches!(next_low.as_str(), "рад" | "рада" | "рады");
                let good = GOOD.iter().any(|g| next_low.starts_with(g));
                let how = if full { "пиздец как" } else { "охренеть как" };
                let very = if full { "охуенно" } else { "охренительно" };
                let glued = prev.is_some_and(|p| matches!(low[p].as_str(), "в" | "на" | "с" | "к" | "за" | "по" | "от"));
                let act = verb && !short && !DEGREE.iter().any(|d| next_low.starts_with(d));
                if next.is_none() {
                    toks[at].0 = same_case(&src, cry);
                } else if (act || FLAT.iter().any(|f| next_low.starts_with(f))) && !glued {
                    toks[at].0 = format!("{},", same_case(&src, cry));
                    if let Some(p) = prev {
                        toks[words[p]].0.push(',');
                    }
                } else if after_so || good || glued {
                    toks[at].0 = same_case(&src, very);
                } else if whole && !verb {
                    let agreed = if next_low.ends_with("ый") || next_low.ends_with("ий") || next_low.ends_with("ой") {
                        "ой"
                    } else if next_low.ends_with("ая") || next_low.ends_with("яя") {
                        "ая"
                    } else if next_low.ends_with("ые") || next_low.ends_with("ие") {
                        "ие"
                    } else if next_low.ends_with("ое") || next_low.ends_with("ее") {
                        "ое"
                    } else {
                        ""
                    };
                    toks[at].0 = same_case(&src, &if agreed.is_empty() { very.to_string() } else { format!("{how}{agreed}") });
                } else {
                    toks[at].0 = same_case(&src, if verb || short || next_low.ends_with('о') || next_low.ends_with("ски") { how } else { very });
                }
                changed = true;
            }
            _ => {
                let end = match &w["чертов".len()..] {
                    "" => "ый",
                    "а" => "ая",
                    "о" => "ое",
                    "ы" => "ые",
                    "у" => "ую",
                    e => e,
                };
                if next_low.starts_with("бог") && prev.is_some_and(|p| low[p] == "клянусь") {
                    toks[at].0 = format!("{cry},");
                    if let Some(p) = prev {
                        toks[words[p]].0.push(',');
                    }
                } else {
                    toks[at].0 = same_case(&src, &format!("{}{end}", if full { "ёбан" } else { "грёбан" }));
                }
                changed = true;
            }
        }
    }
    if !changed {
        return text.to_string();
    }
    toks.into_iter().map(|t| t.0).collect::<String>().replace("Блядь, да!", "Да, блядь!").replace("Блядь, да.", "Да, блядь.").replace("Бля, да!", "Да, бля!").replace("Бля, да.", "Да, бля.")
}

pub(crate) fn after_masculine(text: &str, noun: &str) -> bool {
    let low = text.to_lowercase();
    let words: Vec<&str> = low.split_whitespace().collect();
    words.windows(2).any(|p| p[1].trim_matches(|c: char| !c.is_alphabetic()) == noun && (masculine_adj(p[0]) || matches!(p[0], "этот" | "весь" | "твой" | "мой" | "такой" | "свой")))
}

pub(crate) fn accusative_after(text: &str, noun: &str, accusative: &str) -> String {
    let mut toks = split(text);
    let words: Vec<usize> = (0..toks.len()).filter(|&i| toks[i].1 == Kind::Word).collect();
    let mut changed = false;
    for p in words.windows(2) {
        let before = toks[p[0]].0.to_lowercase();
        let near = toks[p[0] + 1..p[1]].iter().all(|t| t.0.trim().is_empty());
        if near && toks[p[1]].0.to_lowercase() == noun && (before.ends_with("ую") || matches!(before.as_str(), "эту" | "всю" | "мою" | "твою" | "свою")) {
            toks[p[1]].0 = match_case(&toks[p[1]].0, accusative);
            changed = true;
        }
    }
    if !changed {
        return text.to_string();
    }
    toks.into_iter().map(|t| t.0).collect()
}

pub(crate) fn agree_by_forms(orig: &str, text: &str, speaker: char, listener: char, one_listener: bool) -> String {
    const BETWEEN: &[&str] = &[
        "не", "ни", "очень", "слишком", "так", "уже", "ещё", "еще", "всё", "все", "всегда", "никогда", "даже", "просто", "совсем", "вообще", "сегодня", "сейчас", "теперь", "тоже", "бы", "же", "ли", "правда",
        "тут", "там", "здесь", "почти", "больше", "меня", "мне", "мной", "тебя", "тебе", "тобой", "его", "ему", "её", "ей", "их", "им", "нас", "нам", "вас", "вам", "себя", "себе", "это", "опять", "снова", "вечно", "явно",
        "реально", "чертовски", "действительно", "сам", "сама", "сами", "оба", "обе", "часто", "тогда", "потом", "сразу", "скоро", "завтра", "вчера", "наконец", "только", "лишь", "вместе", "полностью", "вполне", "весьма", "практически", "крайне", "безумно",
    ];
    const NOT_ADVERB: &[&str] = &["кто", "что", "чего", "кого", "никто", "ничего", "ничто", "него", "этого", "того", "всего", "одного", "моего", "твоего", "место", "дело", "тело", "лицо", "слово"];
    const ASIDE: &[&str] = &[
        "знаешь", "знаете", "видишь", "видите", "понимаешь", "понимаете", "думаешь", "думаете", "представляешь", "представляете", "веришь", "поверишь", "скажешь", "думаю", "надеюсь", "знаю", "помню", "полагаю",
        "боюсь", "говорят", "может", "значит", "кажется", "считаю", "бывает", "получается", "выходит", "говорю", "клянусь", "признаю", "признаюсь", "уверяю", "обещаю", "прошу",
    ];
    const AFTER_TRAIT: &[&str] = &["и", "а", "но", "что", "как", "когда", "если", "для", "в", "во", "с", "со", "на", "сегодня", "сейчас", "чтобы", "потому", "из", "от", "после", "без", "по"];
    const SUCH: &[(&str, &str, &str)] = &[("такой", "такая", "такие"), ("самый", "самая", "самые")];
    let forms = crate::translate::renpy::dict::forms();
    let low_text = text.to_lowercase();
    let compared = low_text.split(|c: char| !c.is_alphabetic()).any(|w| matches!(w, "такой" | "такая" | "такое" | "такие" | "таких" | "вроде" | "кто-то" | "никто"));
    let low_en = orig.to_ascii_lowercase();
    let en: Vec<&str> = low_en.split(|c: char| !c.is_ascii_alphabetic()).collect();
    let many_en = en.iter().any(|w| matches!(*w, "they" | "we")) && !en.iter().any(|w| matches!(*w, "he" | "she" | "it"));
    let mut toks = split(text);
    let mut changed = false;
    for i in 0..toks.len() {
        if toks[i].1 != Kind::Word {
            continue;
        }
        let who = toks[i].0.to_lowercase();
        let (person, past) = match who.as_str() {
            "я" => (0, usize::MAX),
            "ты" if one_listener => (1, if listener == 'F' { 7 } else { 6 }),
            "он" if !many_en => (2, 6),
            "она" if !many_en => (2, 7),
            "мы" => (3, 8),
            "вы" => (4, 8),
            "они" => (5, 8),
            _ => continue,
        };
        let before = (0..i).rev().find(|&j| !toks[j].0.trim().is_empty()).filter(|&j| toks[j].1 == Kind::Word).map(|j| toks[j].0.to_lowercase());
        match before.as_deref() {
            Some("и" | "или" | "ни" | "не" | "чем") => continue,
            Some("как") if compared => continue,
            _ => {}
        }
        let mut such: Option<usize> = None;
        for j in i + 1..toks.len() {
            if toks[j].0.trim().is_empty() {
                continue;
            }
            if toks[j].1 != Kind::Word {
                break;
            }
            let low = toks[j].0.to_lowercase();
            if SUCH.iter().any(|s| low == s.0 || low == s.1 || low == s.2) {
                such = Some(j);
                continue;
            }
            let next = (j + 1..toks.len()).find(|&n| !toks[n].0.trim().is_empty()).filter(|&n| toks[n].1 == Kind::Word).map(|n| toks[n].0.to_lowercase());
            let key = low.replace('ё', "е");
            if forms.verb_unsure.contains(&key) {
                break;
            }
            if let Some(&(row, slot)) = forms.verb.get(&key) {
                let want = if slot < 6 { person } else { past };
                let other_subject = next.as_deref().is_some_and(|n| matches!(n, "я" | "ты" | "он" | "она" | "мы" | "вы" | "они"));
                let keeps = person == 1 && slot == 7 || person == 1 && slot == 6;
                if want < 9 && want != slot && !keeps && !other_subject && !ASIDE.contains(&low.as_str()) && such.is_none() {
                    let to = &forms.verbs[row][want];
                    if !to.is_empty() {
                        toks[j].0 = match_case(&toks[j].0, to);
                        changed = true;
                    }
                }
                break;
            }
            if let Some(&(m, f)) = forms.short.get(&key) {
                let to = match person {
                    1 if key == "беременны" => "беременна",
                    1 => if listener == 'F' { f } else { m },
                    2 => if past == 7 { f } else { m },
                    0 if speaker == 'F' => f,
                    0 if speaker == 'M' => m,
                    _ => break,
                };
                toks[j].0 = match_case(&toks[j].0, to);
                changed = true;
                break;
            }
            if let Some(pl) = forms.short_one.get(&key) {
                let to = match person {
                    2 => forms.short.get(&pl.replace('ё', "е")).map(|&(m, f)| if past == 7 { f } else { m }),
                    3..=5 => Some(pl.as_str()),
                    _ => None,
                };
                if let Some(to) = to.filter(|t| t.replace('ё', "е") != key) {
                    toks[j].0 = match_case(&toks[j].0, to);
                    changed = true;
                }
                break;
            }
            if let Some(&(row, slot)) = forms.adj.get(&key) {
                if next.as_deref().is_some_and(|n| !AFTER_TRAIT.contains(&n)) {
                    break;
                }
                let want = match person {
                    0 if slot == 2 && speaker == 'F' => 1,
                    0 if slot == 2 && speaker == 'M' => 0,
                    1 if slot == 2 => usize::from(listener == 'F'),
                    2 => usize::from(past == 7),
                    3 | 5 => 2,
                    _ => slot,
                };
                if want != slot {
                    toks[j].0 = match_case(&toks[j].0, &forms.adjs[row][want]);
                    changed = true;
                }
                if let Some(s) = such {
                    let now = toks[s].0.to_lowercase();
                    let set = SUCH.iter().find(|x| now == x.0 || now == x.1 || now == x.2).map(|x| [x.0, x.1, x.2][want]);
                    if let Some(to) = set.filter(|t| *t != now) {
                        toks[s].0 = match_case(&toks[s].0, to);
                        changed = true;
                    }
                }
                break;
            }
            let adverb = low.chars().count() > 3 && low.ends_with('о') && !NOT_ADVERB.contains(&low.as_str());
            if !adverb && !BETWEEN.contains(&low.as_str()) {
                break;
            }
        }
    }
    if !changed {
        return text.to_string();
    }
    toks.into_iter().map(|t| t.0).collect()
}

/// «с Коко произошёл случай», «Пейдж нужен кофеин»: имя есть, но действует не героиня.
pub(crate) fn name_is_not_subject(text: &str, name: &str) -> bool {
    let toks = split(text);
    let word_idxs: Vec<usize> = toks.iter().enumerate().filter(|(_, t)| t.1 == Kind::Word).map(|(i, _)| i).collect();
    let words: Vec<String> = word_idxs.iter().map(|&i| toks[i].0.clone()).collect();
    words.iter().enumerate().filter(|(_, w)| w.as_str() == name).any(|(pos, _)| {
        let tok_i = word_idxs[pos];
        let glued = pos.checked_sub(1).is_some_and(|p| toks[word_idxs[p] + 1..tok_i].iter().all(|t| t.0.trim().is_empty()));
        let prev = pos.checked_sub(1).filter(|&p| glued && !(p == 0 && words[p] == "И")).map(|p| words[p].to_lowercase()).unwrap_or_default();
        let next = words.get(pos + 1).map(|w| w.to_lowercase()).unwrap_or_default();
        let prev_punct = toks[..tok_i].iter().rev().find(|t| !t.0.trim().is_empty()).map(|t| t.0.as_str()).unwrap_or("");
        let next_punct = toks[tok_i + 1..].iter().find(|t| !t.0.trim().is_empty()).map(|t| t.0.as_str()).unwrap_or("");
        let is_vocative = (prev_punct == "," && (next_punct.is_empty() || matches!(next_punct, "." | "!" | "?" | "…")))
            || (pos == 0 && next_punct == ",");
        is_vocative
            || matches!(
                prev.as_str(),
                "с" | "со" | "у" | "от" | "для" | "к" | "ко" | "о" | "об" | "обо" | "про" | "за" | "на" | "в" | "во" | "из" | "без" | "и" | "чем"
                    | "до" | "после" | "против" | "ради" | "возле" | "рядом" | "вместо" | "кроме" | "между" | "перед" | "над" | "под" | "через" | "при"
                    | "сказал" | "сказала" | "спросил" | "спросила" | "ответил" | "ответила" | "дал" | "дала" | "помог" | "помогла"
                    | "видел" | "видела" | "увидел" | "увидела" | "нашёл" | "нашел" | "нашла" | "встретил" | "встретила"
                    | "позвал" | "позвала" | "попросил" | "попросила" | "предупредил" | "предупредила" | "обнял" | "обняла"
                    | "поцеловал" | "поцеловала" | "ударил" | "ударила" | "спас" | "спасла" | "любил" | "любила"
                    | "люблю" | "вижу" | "знаю" | "помню" | "жду" | "ищу" | "зову" | "прошу" | "благодарю"
                    | "позови" | "спроси" | "помоги" | "оставь" | "трогай" | "проверь" | "найди" | "спаси" | "защити"
                    | "навестить" | "увидеть" | "спросить" | "позвать" | "помочь" | "сказать" | "отдать" | "передать"
                    | "пригласить" | "поблагодарить" | "поздравить" | "обнять" | "поцеловать" | "остановить" | "простить"
                    | "извинить" | "понять" | "слушать" | "послушать"
            )
            || next.starts_with("нужн")
            || next == "нужен"
            || matches!(
                next.as_str(),
                "надо" | "нравится" | "нравятся" | "понравился" | "понравилась" | "понравилось" | "понравились"
                    | "придётся" | "придется" | "пришлось" | "стоит" | "пора" | "хватит" | "досталось" | "повезло"
                    | "жаль" | "больно" | "плохо" | "хорошо" | "весело" | "скучно" | "страшно" | "стыдно" | "неловко"
                    | "комфортно" | "некомфортно" | "уютно" | "приятно" | "неприятно" | "холодно" | "жарко" | "тепло"
            )
    })
}

/// Пол говорящих, которых не знает словарь имён: «Mr. Molina», «Dr. Claire Karahadian».
/// `name_gender` отвечает за отдельное имя, 'U' — неизвестно.
pub(crate) fn add_titled_speakers(genders: &mut HashMap<String, char>, script: &[ScriptEntry], name_gender: impl Fn(&str) -> char) {
    const NOT_NAMES: &[&str] = &[
        "Mr", "Mister", "Ms", "Mrs", "Miss", "Dr", "Doctor", "Lt", "Sgt", "Mayor", "Major", "Sergeant", "Officer", "Instructor", "Captain", "Agent", "The", "Park", "Ranger", "Training", "Rival",
    ];
    let speakers: HashSet<&str> = script.iter().map(|e| e.w.trim()).filter(|w| !w.is_empty()).collect();
    let mut owner: HashMap<&str, Option<&str>> = HashMap::new();
    for &who in &speakers {
        for part in who.split(|c: char| !c.is_alphabetic()).filter(|p| p.chars().count() >= 3 && !NOT_NAMES.contains(p)) {
            owner.entry(part).and_modify(|o| *o = None).or_insert(Some(who));
        }
    }
    let mut votes: HashMap<&str, (usize, usize)> = HashMap::new();
    for e in script {
        let text = strip_tags(&e.t);
        let words: Vec<&str> = text.split_whitespace().collect();
        for pair in words.windows(2) {
            let clean = |w: &str| w.trim_matches(|c: char| !c.is_alphabetic()).to_string();
            // Знак между словами разрывает пару, кроме точки в «Mr.».
            let (first, last) = (clean(pair[0]), clean(pair[1]));
            let last = last.split(['\'', '’']).next().unwrap_or_default();
            let Some(Some(who)) = owner.get(last) else { continue };
            let sex = match first.as_str() {
                "Mr" | "Mister" => 'M',
                "Ms" | "Mrs" | "Miss" => 'F',
                _ if pair[0].ends_with(|c: char| !c.is_alphabetic()) || NOT_NAMES.contains(&first.as_str()) || speakers.contains(first.as_str()) => 'U',
                name if name.chars().next().is_some_and(char::is_uppercase) => name_gender(name),
                _ => 'U',
            };
            let v = votes.entry(who).or_default();
            match sex {
                'F' => v.0 += 1,
                'M' => v.1 += 1,
                _ => {}
            }
        }
    }
    for (who, (f, m)) in votes {
        let sex = if f >= 1 && f >= 4 * m { 'F' } else if m >= 1 && m >= 4 * f { 'M' } else { continue };
        let key = strip_tags(who).trim().to_ascii_lowercase();
        if name_gender(who) == 'U' {
            genders.entry(key).or_insert(sex);
        }
    }
}

pub(crate) fn unmask_speakers(script: &mut [ScriptEntry]) -> HashMap<String, String> {
    const INTROS: [&str; 5] = ["i'm ", "i am ", "my name is ", "my name's ", "call me "];
    let hidden = |who: &str| {
        let low = who.to_ascii_lowercase();
        low.contains('?') || ["mysterious", "unknown", "stranger", "voice"].iter().any(|h| low.contains(h))
    };
    let speakers: HashSet<String> = script.iter().map(|e| strip_tags(&e.w).trim().to_string()).collect();
    let mut local: HashMap<(String, String), HashSet<String>> = HashMap::new();
    let mut global: HashMap<String, HashSet<String>> = HashMap::new();
    for e in script.iter().filter(|e| e.k == "say" && hidden(&e.w)) {
        let text = strip_tags(&e.t).replace('\u{2019}', "'");
        let low = text.to_ascii_lowercase();
        for intro in INTROS {
            for (at, _) in low.match_indices(intro) {
                if low[..at].ends_with(|c: char| c.is_ascii_alphabetic()) {
                    continue;
                }
                let rest = text[at + intro.len()..].trim_start();
                let name: String = rest.chars().take_while(|c| c.is_alphabetic()).collect();
                if rest[name.len()..].starts_with('\'') || hidden(&name) || !speakers.contains(&name) {
                    continue;
                }
                local.entry((e.v.clone(), e.s.clone())).or_default().insert(name.clone());
                global.entry(e.v.clone()).or_default().insert(name);
            }
        }
    }
    let mut own_since: HashMap<(String, String), usize> = HashMap::new();
    for (i, e) in script.iter().enumerate().filter(|(_, e)| e.k == "say" && !hidden(&e.w)) {
        own_since.entry((e.s.clone(), strip_tags(&e.w).trim().to_string())).or_insert(i);
    }
    for (i, e) in script.iter().enumerate().filter(|(_, e)| e.k == "say" && hidden(&e.w)) {
        let text = strip_tags(&e.t);
        let bare = text.trim_matches(|c: char| !c.is_alphabetic());
        let mut parts: Vec<&str> = bare.split('-').collect();
        let Some(name) = parts.pop() else { continue };
        let stutter = parts.iter().all(|p| !p.is_empty() && name.to_lowercase().starts_with(&p.to_lowercase()));
        if stutter && text.trim_end().ends_with(['.', '…']) && speakers.contains(name) && own_since.get(&(e.s.clone(), name.to_string())).is_some_and(|&j| j > i) {
            local.entry((e.v.clone(), e.s.clone())).or_default().insert(name.to_string());
        }
    }
    let only = |set: Option<&HashSet<String>>| set.filter(|s| s.len() == 1).and_then(|s| s.iter().next().cloned());
    let mut by_text: HashMap<String, Option<String>> = HashMap::new();
    for e in script.iter_mut().filter(|e| e.k == "say") {
        let found = if hidden(&e.w) {
            only(local.get(&(e.v.clone(), e.s.clone())))
                .or_else(|| if e.w.chars().all(|c| c == '?') { None } else { only(global.get(&e.v)) })
        } else {
            None
        };
        by_text
            .entry(e.t.clone())
            .and_modify(|n| if *n != found { *n = None })
            .or_insert_with(|| found.clone());
        if let Some(name) = found {
            e.w = name;
        }
    }
    by_text.into_iter().filter_map(|(t, n)| n.map(|n| (t, n))).collect()
}

pub(crate) fn fix_female_words(orig: &str, text: &str, speaker: char, listener: char) -> String {
    let low = orig.to_ascii_lowercase().replace('\u{2019}', "'");
    let en: Vec<&str> = low.split(|c: char| !(c.is_ascii_alphabetic() || c == '\'')).filter(|w| !w.is_empty()).collect();
    let me = speaker == 'F' && en.iter().any(|w| matches!(*w, "i" | "i'm" | "i've" | "i'd" | "i'll"));
    let her = listener == 'F' && en.iter().any(|w| matches!(*w, "you" | "you're" | "you've"));
    if !me && !her {
        return text.to_string();
    }
    let alone = low.contains("alone") || low.contains("by myself") || low.contains("on my own");
    let you_alone = low.contains("alone") || low.contains("by yourself") || low.contains("on your own");
    let first = en.contains(&"first");
    let slave = low.contains("slave");
    let to_be = en.iter().any(|w| matches!(*w, "be" | "being" | "become"));
    let mut toks = split(text);
    let mut changed = false;
    for i in 0..toks.len() {
        if toks[i].1 != Kind::Word {
            continue;
        }
        let back: Vec<usize> = (0..i).rev().take_while(|&j| toks[j].1 != Kind::Break).filter(|&j| toks[j].1 == Kind::Word).collect();
        let before: Vec<String> = back.iter().map(|&j| toks[j].0.to_lowercase()).collect();
        let prev = before.first().map(String::as_str).unwrap_or("");
        let ends = toks[i + 1..].iter().find(|t| !t.0.trim().is_empty()).is_none_or(|t| t.1 != Kind::Word);
        let has = |list: &[&str]| before.iter().any(|w| list.contains(&w.as_str()));
        let mine = me && !has(&["ты", "он", "вы", "они"]) && before.iter().any(|w| w == "я" || w.ends_with('у') || w.ends_with('ю') || w.ends_with("ла") || w.ends_with("лась") || w == "был" && low.contains("i was"));
        let after_ty = before.iter().position(|w| w == "ты").is_some_and(|at| before[..at].iter().all(|w| matches!(w.as_str(), "очень" | "такая" | "такой" | "самый" | "самая" | "на" | "самом" | "деле" | "действительно" | "правда" | "довольно" | "так" | "не")));
        let word = toks[i].0.to_lowercase();
        let one = match word.as_str() {
            "один" if alone && mine && (ends || prev.starts_with("остал") || prev.starts_with("остан")) && !matches!(prev, "ещё" | "хотя" | "только") => Some("одна".to_string()),
            "один" | "первым" if her && !me && ends && before.iter().any(|w| w == "ты")
                && !has(&["я", "он", "мы", "вы", "они", "кто", "никто", "ни", "ещё", "хотя", "только"])
                && if word == "один" { you_alone && !low.contains("alone with") } else { first && !low.contains("me first") } =>
            {
                Some(if word == "один" { "одна" } else { "первой" }.to_string())
            }
            "раб" if slave && (mine && ends && has(&["я"]) || her && (prev == "ты" || prev.ends_with("ый") && before.get(1).is_some_and(|w| w == "ты"))) => Some("рабыня".to_string()),
            "рабом" if slave && matches!(prev, "была" | "стала") => Some("рабыней".to_string()),
            w if her && after_ty && ends && (w.ends_with("ый") || w.ends_with("ий") && w.trim_end_matches("ий").ends_with(['ж', 'ш', 'щ', 'ч', 'к', 'г', 'х'])) => {
                let stem: String = w.chars().take(w.chars().count() - 2).collect();
                Some(format!("{stem}ая"))
            }
            w if to_be && mine && ends && matches!(prev, "быть" | "стать") && (w.ends_with("ым") || w.ends_with("им")) && !has(&["его", "тебя", "вас", "их", "ему", "тебе", "им"]) => {
                let stem: String = w.chars().take(w.chars().count() - 2).collect();
                let soft = w.ends_with("им") && stem.ends_with(['ж', 'ш', 'щ', 'ч']);
                Some(format!("{stem}{}", if soft { "ей" } else { "ой" }))
            }
            _ => None,
        };
        if let Some(one) = one {
            if word == "раб" && prev.ends_with("ый") {
                if let Some(&j) = back.first() {
                    let stem: String = prev.chars().take(prev.chars().count() - 2).collect();
                    toks[j].0 = format!("{stem}ая");
                }
            }
            if word == "один" && prev == "был" {
                if let Some(&j) = back.first() {
                    toks[j].0.push('а');
                }
            }
            toks[i].0 = one;
            changed = true;
        }
    }
    if !changed {
        return text.to_string();
    }
    toks.into_iter().map(|t| t.0).collect()
}

fn feminine_modifier(word: &str, genitive: bool) -> Option<String> {
    let low = word.to_lowercase();
    let fixed = match low.as_str() {
        "мой" => "моя",
        "твой" => "твоя",
        "свой" => "своя",
        "один" => "одна",
        "моим" | "моему" => "моей",
        "твоим" | "твоему" => "твоей",
        "своим" | "своему" => "своей",
        "моего" => if genitive { "моей" } else { "мою" },
        "твоего" => if genitive { "твоей" } else { "твою" },
        "своего" => if genitive { "своей" } else { "свою" },
        _ => {
            let n = low.chars().count();
            let cut = |k: usize| low.chars().take(n.saturating_sub(k)).collect::<String>();
            return if n >= 4 && (low.ends_with("ый") || low.ends_with("ий") || low.ends_with("ой")) {
                Some(match_case(word, &format!("{}ая", cut(2))))
            } else if n >= 4 && (low.ends_with("ым") || low.ends_with("им") || low.ends_with("ому")) {
                Some(match_case(word, &format!("{}ой", cut(if low.ends_with("ому") { 3 } else { 2 }))))
            } else if n >= 5 && low.ends_with("ого") {
                Some(match_case(word, &format!("{}{}", cut(3), if genitive { "ой" } else { "ую" })))
            } else {
                None
            };
        }
    };
    Some(match_case(word, fixed))
}

pub(crate) fn fix_partner_ru(orig: &str, text: &str, speaker: char, listener: char) -> String {
    let low = strip_tags(orig).to_ascii_lowercase().replace('\u{2019}', "'");
    let en: Vec<&str> = low.split(|c: char| !(c.is_ascii_alphabetic() || c == '\'')).filter(|w| !w.is_empty()).collect();
    let herself = speaker == 'F' && ["i'm your partner", "i am your partner", "i could be your partner", "i can be your partner", "me his partner", "me your partner"].iter().any(|p| low.contains(p));
    if !en.iter().any(|w| *w == "partner") || !herself && en.iter().any(|w| matches!(*w, "he" | "him" | "his" | "he's")) {
        return text.to_string();
    }
    let about_her = ["she's", "she is"].iter().any(|p| low.split(['.', '!', '?']).any(|part| part.find(p).is_some_and(|at| part[at..].contains("partner"))));
    let to_her = listener == 'F' && speaker != 'F' && (low.contains("my partner") || low.contains("my first") || speaker == 'M' && en.as_slice() == ["partner"])
        || speaker == 'M' && listener != 'M' && low.contains("my first");
    if !about_her && !to_her && !herself {
        return text.to_string();
    }
    let mut toks = split(text);
    let mut changed = false;
    for i in 0..toks.len() {
        let word = toks[i].0.to_lowercase().replace('ё', "е");
        if toks[i].1 != Kind::Word || !matches!(word.as_str(), "партнер" | "партнера" | "партнеру" | "партнером" | "партнере") {
            continue;
        }
        let back: Vec<usize> = (0..i).rev().filter(|&j| toks[j].1 == Kind::Word).take(4).collect();
        let head = back.iter().map(|&j| toks[j].0.to_lowercase()).find(|w| feminine_modifier(w, false).is_none()).unwrap_or_default();
        let genitive = matches!(head.as_str(), "у" | "для" | "от" | "без" | "из" | "до");
        let one = match word.as_str() {
            "партнер" => "партнёрша",
            "партнера" => if genitive { "партнёрши" } else { "партнёршу" },
            "партнером" => "партнёршей",
            _ => "партнёрше",
        };
        toks[i].0 = match_case(&toks[i].0, one);
        if word == "партнер" {
            if let Some(j) = (0..i).rev().find(|&j| toks[j].0.to_lowercase() == "появился") {
                toks[j].0 = match_case(&toks[j].0, "появилась");
            }
        }
        for j in back {
            let Some(fixed) = feminine_modifier(&toks[j].0, genitive) else { break };
            toks[j].0 = fixed;
        }
        changed = true;
    }
    if !changed {
        return text.to_string();
    }
    toks.into_iter().map(|t| t.0).collect()
}

pub(crate) fn strip_tags(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut depth = 0usize;
    for c in s.chars() {
        match c {
            '{' => depth += 1,
            '}' => depth = depth.saturating_sub(1),
            _ if depth == 0 => out.push(c),
            _ => {}
        }
    }
    out
}
