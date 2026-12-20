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
        let low: Vec<String> = words.iter().map(|&j| toks[j].0.to_lowercase()).collect();
        let me = low.iter().position(|w| w == "я");
        let self_lead = myself && me.is_none() && low.first().is_some_and(|w| w == "сам" || w == "сама");
        let other = low.iter().position(|w| {
            !(w == "сам" && (me.is_some() || self_lead)) && (OTHER_SUBJECT.contains(&w.as_str()) || w.starts_with('['))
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
        let other = low.iter().position(|w| {
            w != "ты" && !(w == "сам" && ty.is_some()) && (w == "я" || OTHER_SUBJECT.contains(&w.as_str()) || w.starts_with('['))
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
    const NOUNS: &[&str] = &["предел", "отдел", "раздел", "карнавал", "коктейл", "провал", "перевал", "обвал", "завал", "похвал", "бокал", "накал", "запал", "развал"];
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

/// «с Коко произошёл случай», «Пейдж нужен кофеин»: имя есть, но действует не героиня.
pub(crate) fn name_is_not_subject(text: &str, name: &str) -> bool {
    let toks = split(text);
    let word_idxs: Vec<usize> = toks.iter().enumerate().filter(|(_, t)| t.1 == Kind::Word).map(|(i, _)| i).collect();
    let words: Vec<String> = word_idxs.iter().map(|&i| toks[i].0.clone()).collect();
    words.iter().enumerate().filter(|(_, w)| w.as_str() == name).any(|(pos, _)| {
        let tok_i = word_idxs[pos];
        let prev = pos.checked_sub(1).map(|p| words[p].to_lowercase()).unwrap_or_default();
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
