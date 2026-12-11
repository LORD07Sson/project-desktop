//! «Ты» и «вы» в черновике: правила из паспорта игры и обращение к группе.

use std::collections::HashMap;

use crate::translate::renpy::engine::{conjugate_vy_verb_to_ty_gender, AddressRegister};
use crate::translate::renpy::gender::{split, Kind, OTHER_SUBJECT};

/// Правило из паспорта: `rumi->kor`, `adele->*`, `*->adele`. Сцена уточняет пару:
/// `ggname->adele@scene_prologue*`. Чем точнее запись, тем она важнее.
pub(crate) fn from_passport(rules: &HashMap<String, String>, speaker: &str, listener: &str, scene: &str) -> Option<AddressRegister> {
    if rules.is_empty() {
        return None;
    }
    let who = plain(speaker);
    let to = plain(listener);
    let scene = scene.trim().to_ascii_lowercase();
    let pairs = [format!("{who}->{to}"), format!("{who}->*"), format!("*->{to}")];
    pairs.iter().find_map(|pair| by_scene(rules, pair, &scene).or_else(|| rules.get(pair).and_then(|v| register(v))))
}

/// Пункт меню говорит герой, но собеседник не записан. Если в этой сцене кому-то положено «вы», не трогаем.
pub(crate) fn scene_is_formal(rules: &HashMap<String, String>, scene: &str) -> bool {
    let scene = scene.trim().to_ascii_lowercase();
    rules.iter().any(|(key, v)| {
        matches!(register(v), Some(AddressRegister::Vy | AddressRegister::VyPlural))
            && key.split_once('@').is_some_and(|(_, want)| want.strip_suffix('*').map_or(want == scene, |p| scene.starts_with(p)))
    })
}

fn by_scene(rules: &HashMap<String, String>, pair: &str, scene: &str) -> Option<AddressRegister> {
    if scene.is_empty() {
        return None;
    }
    rules
        .iter()
        .filter_map(|(key, v)| {
            let want = key.strip_prefix(pair)?.strip_prefix('@')?;
            let hit = want.strip_suffix('*').map_or(want == scene, |p| scene.starts_with(p));
            hit.then_some((want.len(), v))
        })
        .max_by_key(|(len, _)| *len)
        .and_then(|(_, v)| register(v))
}

pub(crate) fn register(v: &str) -> Option<AddressRegister> {
    match v.trim().to_ascii_lowercase().as_str() {
        "ty" => Some(AddressRegister::Ty),
        "vy" => Some(AddressRegister::Vy),
        "vy_plural" => Some(AddressRegister::VyPlural),
        _ => None,
    }
}

fn plain(name: &str) -> String {
    crate::translate::renpy::gender::strip_tags(name).trim().to_ascii_lowercase()
}

/// К человеку или группе обращаются («Girls, wait!», «Hello everyone.», «Captain Smith, sit down»),
/// а не говорят о них («What do you think of the girls?»). `low` — строка в нижнем регистре.
pub(crate) fn is_called(low: &str, word: &str) -> bool {
    const BEFORE: &[&str] = &[
        "hey", "hi", "hello", "thanks", "you", "morning", "evening", "afternoon", "night", "bye", "goodbye", "ok", "okay", "alright", "welcome", "on", "sorry", "listen", "now", "well", "yes", "no", "dear",
    ];
    const ORDERS: &[&str] = &["just", "get", "stay", "stop", "shut", "calm", "listen", "look", "run", "out", "back", "be", "hold", "stand", "move", "please", "keep", "take", "go", "come", "sit"];
    const ENDS: [char; 12] = [',', '.', '!', '?', '~', '-', '—', '…', '{', '"', ')', '*'];
    whole(low, word).any(|at| {
        let before = low[..at].trim_end();
        let opened = before.is_empty() || before.ends_with([',', '.', '!', '?', '~', '-', '—', '…', '}', '"', '(', '*']);
        let last = before.rsplit(|c: char| !c.is_alphanumeric()).next().unwrap_or("");
        let tail = low[at + word.len()..].trim_start();
        let closed = tail.is_empty() || tail.starts_with(ENDS);
        // «Captain Smith, ...»: после звания одно слово и запятая.
        let named = opened && tail.trim_start_matches(|c: char| c.is_alphanumeric() || matches!(c, '[' | ']' | '_')).starts_with([',', '!', '?']);
        // «Everyone just shut up»: приказ всем.
        let next = tail.split(|c: char| !c.is_alphanumeric()).next().unwrap_or("");
        let ordered = opened && word.starts_with("every") && ORDERS.contains(&next);
        (closed && (opened || BEFORE.contains(&last))) || named || ordered
    })
}

/// «you all» — обращение ко всем, но не «are you all right» и не «give you all the time».
pub(crate) fn you_all(low: &str) -> bool {
    const OTHER: &[&str] = &[
        "right", "alright", "the", "this", "that", "these", "those", "my", "your", "our", "his", "her", "their", "day", "night", "week", "morning", "evening", "about", "over", "along", "of", "alone", "kinds",
        "sorts", "i",
    ];
    whole(low, "you all").any(|at| {
        let next: String = low[at + "you all".len()..].trim_start().chars().take_while(|c| c.is_alphanumeric()).collect();
        !OTHER.contains(&next.as_str())
    })
}

/// «You and Adele will...» — действуют двое, «вы» остаётся.
pub(crate) fn you_and_someone(low: &str) -> bool {
    whole(low, "you and").any(|at| {
        let opens = low[..at].trim_end().is_empty() || low[..at].trim_end().ends_with([',', '.', '!', '?', '-']) || low[..at].trim_end().ends_with("that");
        let rest = low[at + "you and".len()..].trim_start();
        opens && !["i ", "i'", "me", "my ", "we ", "then ", "you "].iter().any(|w| rest.starts_with(w))
    })
}

/// Фраза целыми словами: «some of you», но не «some of your».
pub(crate) fn has_phrase(low: &str, phrase: &str) -> bool {
    whole(low, phrase).next().is_some()
}

fn whole<'a>(low: &'a str, word: &'a str) -> impl Iterator<Item = usize> + 'a {
    let left = word.starts_with(char::is_alphanumeric);
    let right = word.ends_with(char::is_alphanumeric);
    low.match_indices(word).map(|(at, _)| at).filter(move |&at| {
        let glued_left = left && low[..at].ends_with(char::is_alphanumeric);
        let glued_right = right && low[at + word.len()..].starts_with(char::is_alphanumeric);
        !glued_left && !glued_right
    })
}

/// Строка уже на «ты», но часть слов осталась на «вы»: «Отдохните, ты не готов», «ты со всеми познакомились».
pub(crate) fn finish_ty(text: &str, listener: char) -> String {
    const LEAD: &[&str] = &[
        "не", "ну", "а", "но", "просто", "пожалуйста", "тогда", "только", "лучше", "сначала", "теперь", "затем", "потом", "сейчас", "никогда", "больше", "да", "так", "всегда", "и", "или",
    ];
    const NAME: char = '@';
    let mut toks = split(text);
    let mut changed = false;
    let mut said_ty = false;
    let mut clause: Vec<String> = Vec::new();
    for i in 0..toks.len() {
        if toks[i].1 != Kind::Word {
            if toks[i].0.contains([',', '.', '!', '?', ';', ':', '—', '–', '…', '(', ')', '"', '\n', '*']) {
                clause.clear();
            }
            continue;
        }
        let low = toks[i].0.to_lowercase();
        said_ty |= matches!(low.as_str(), "ты" | "тебя" | "тебе" | "тобой" | "твой" | "твоя" | "твоё" | "твои");
        let ty_at = clause.iter().rposition(|w| w == "ты");
        let opens = clause.iter().all(|w| LEAD.contains(&w.as_str())) || clause.last().is_some_and(|w| w == "и" || w == "или");
        let one = if let Some(at) = ty_at {
            let between = &clause[at + 1..];
            let free = between.len() <= 5 && !between.iter().any(|w| OTHER_SUBJECT.contains(&w.as_str()) || matches!(w.as_str(), "и" | "или" | "что" | "кто" | "где" | "все" | "те"))
                // «ты с Кассандрой были»: действуют двое.
                && !between.windows(2).any(|p| matches!(p[0].as_str(), "с" | "со") && p[1].starts_with(NAME));
            let verb = low.ends_with("ли") || low.ends_with("лись") || low.ends_with("те") || low.ends_with("тесь");
            (free && verb && low != "или" && low != "если").then(|| conjugate_vy_verb_to_ty_gender(&toks[i].0, listener == 'F')).flatten()
        } else if opens && !asks(&toks, i) {
            imperative(&toks[i].0)
        } else if low == "сами" && !clause.iter().any(|w| matches!(w.as_str(), "мы" | "вы" | "они")) && clause.iter().any(|w| w.ends_with('ь') || w.ends_with('и') || w.ends_with('й')) && said_ty {
            Some(if listener == 'F' { "сама" } else { "сам" }.to_string())
        } else {
            None
        };
        if let Some(one) = one.filter(|w| *w != toks[i].0) {
            toks[i].0 = one;
            changed = true;
        }
        let name = toks[i].0.starts_with('[') || (!clause.is_empty() && toks[i].0.starts_with(char::is_uppercase));
        clause.push(if name { format!("{NAME}{}", toks[i].0) } else { toks[i].0.to_lowercase() });
    }
    if !changed {
        return text.to_string();
    }
    toks.into_iter().map(|t| t.0).collect()
}

/// Предложение с этим словом — вопрос: «Хотите зайти?» — не приказ.
fn asks(toks: &[(String, Kind)], i: usize) -> bool {
    toks[i..].iter().filter(|t| t.1 != Kind::Word).find_map(|t| t.0.chars().find(|c| matches!(c, '.' | '!' | '?' | '…'))) == Some('?')
}

/// «отдохните» → «отдохни», «развернитесь» → «развернись», «дайте» → «дай».
fn imperative(word: &str) -> Option<String> {
    const NOT_ORDERS: &[&str] = &[
        "хотите", "захотите", "видите", "увидите", "слышите", "услышите", "смотрите", "давайте", "выглядите", "говорите", "сидите", "стоите", "спите", "лежите", "молчите", "держите", "носите", "любите", "верите", "помните", "знаете", "извините",
        "простите", "скажете", "здравствуйте", "ходите", "просите", "боитесь",
    ];
    let low = word.to_lowercase();
    if low.chars().count() < 5 || NOT_ORDERS.contains(&low.as_str()) {
        return None;
    }
    let cut = |n: usize, add: &str| {
        let keep = word.chars().count() - n;
        Some(word.chars().take(keep).collect::<String>() + add)
    };
    if low.ends_with("йте") || low.ends_with("ьте") || low.ends_with("ите") {
        cut(2, "")
    } else if low.ends_with("йтесь") || low.ends_with("ьтесь") {
        cut(4, "ся")
    } else if low.ends_with("итесь") {
        cut(4, "сь")
    } else {
        None
    }
}
