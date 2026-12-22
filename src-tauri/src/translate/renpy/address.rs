//! «Ты» и «вы» в черновике: правила из паспорта игры и обращение к группе.

use std::collections::HashMap;

use crate::translate::renpy::engine::{conjugate_ty_verb_to_vy, conjugate_vy_verb_to_ty_gender, match_case, singularize_pl_short_pred_ru, AddressRegister};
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
        "hey", "hi", "hello", "thanks", "you", "morning", "evening", "afternoon", "night", "bye", "goodbye", "ok", "okay", "alright", "welcome", "on", "sorry", "listen", "now", "well", "yes", "no", "dear", "cheers", "later",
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

/// «Weren't you heroes?», «you're friends»: о нескольких людях.
pub(crate) fn you_are_many(low: &str) -> bool {
    const BE: &[&str] = &["you're", "you are", "you were", "are you", "were you", "aren't you", "weren't you"];
    const ALL_AUX: &[&str] = &[
        "you've", "you have", "you'd", "you had", "you would", "you'll", "you will",
        "you can", "you could", "you should", "you must", "you might", "you may",
        "have you", "haven't you", "do you", "don't you", "did you", "didn't you",
        "can you", "can't you", "could you", "would you", "will you", "won't you",
    ];
    const MANY: &[&str] = &["heroes", "friends", "lovers", "sisters", "brothers", "siblings", "twins", "partners", "enemies", "strangers", "cowards", "idiots", "hunters", "soldiers", "criminals", "monsters", "animals", "both", "two"];
    let aux_all = ALL_AUX.iter().any(|aux| {
        whole(low, aux).any(|at| {
            let glued = low[at + aux.len()..].starts_with(' ');
            let mut peek = low[at + aux.len()..].split(|c: char| !c.is_alphanumeric() && c != '\'').filter(|w| !w.is_empty());
            let all = peek.next() == Some("all");
            let word = peek.next();
            glued && all && word.is_some_and(|w| {
                !matches!(
                    w,
                    "right" | "alright" | "alone" | "set" | "the" | "this" | "that" | "these" | "those"
                        | "my" | "your" | "our" | "his" | "her" | "their" | "of" | "about" | "over"
                        | "day" | "night" | "week" | "time" | "good" | "fine" | "done" | "ready"
                )
            })
        })
    });
    if aux_all {
        return true;
    }
    BE.iter().any(|be| {
        whole(low, be).any(|at| {
            let mut next = low[at + be.len()..].split(|c: char| !c.is_alphanumeric()).filter(|w| !w.is_empty());
            let glued = low[at + be.len()..].starts_with(' ');
            // «You're all dismissed» — «вы все», но не «you're all right / alone / set / I have».
            let mut peek = low[at + be.len()..].split(|c: char| !c.is_alphanumeric() && c != '\'').filter(|w| !w.is_empty());
            let all = peek.next() == Some("all");
            let word = peek.next();
            // «You're all dressed up / patched up» — про одного человека.
            let up = peek.next() == Some("up");
            if glued && all && !up && word.is_some_and(|w| !matches!(w, "right" | "alone" | "set" | "i" | "i've" | "i'd" | "mine" | "that" | "over" | "yours" | "ears" | "wet" | "red" | "the" | "about" | "in" | "out" | "talk" | "smiles" | "grown" | "good" | "better" | "fine" | "done" | "ready")) {
                return true;
            }
            let first = next.find(|w| !matches!(*w, "just" | "all" | "really" | "still" | "not" | "best" | "good" | "old" | "real" | "my" | "our" | "such" | "true" | "new"));
            // «You're my guests», «you're adults»: существительное во множественном числе.
            let plural = |w: &str| {
                w.len() > 4
                    && w.ends_with('s')
                    && !w.ends_with("ss")
                    && !w.ends_with("us")
                    && !w.ends_with("is")
                    && !w.ends_with("ous")
                    && !matches!(w, "always" | "perhaps" | "sometimes" | "nuts" | "nerves" | "pants" | "whereas" | "seconds" | "minutes" | "hours" | "days" | "years" | "ages" | "miles" | "thanks" | "glasses" | "clothes" | "jeans" | "series" | "news" | "kidding" | "yours" | "hers" | "his" | "ours" | "theirs")
            };
            glued && first.is_some_and(|w| MANY.contains(&w) || plural(w)) && next.next() != Some("with")
        })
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
    // «Ты, должно быть, шутите»: вводные слова не отрывают глагол от «ты».
    let mut ty_waits = false;
    for i in 0..toks.len() {
        if toks[i].1 != Kind::Word {
            if toks[i].0.contains([',', '.', '!', '?', ';', ':', '—', '–', '…', '(', ')', '"', '\n', '*']) {
                let comma = toks[i].0.trim() == ",";
                let aside = matches!(clause.join(" ").as_str(), "должно быть" | "наверное" | "видимо" | "похоже" | "конечно" | "кажется" | "возможно" | "может быть" | "очевидно" | "наверняка");
                let back = comma && aside && ty_waits;
                ty_waits = comma && (clause.last().is_some_and(|w| w == "ты") || aside && ty_waits);
                clause.clear();
                if back {
                    clause.push("ты".into());
                }
            }
            continue;
        }
        let low = toks[i].0.to_lowercase();
        said_ty |= matches!(low.as_str(), "ты" | "тебя" | "тебе" | "тобой" | "твой" | "твоя" | "твоё" | "твои");
        let ty_at = clause.iter().rposition(|w| w == "ты");
        let opens = clause.iter().all(|w| LEAD.contains(&w.as_str())) || clause.last().is_some_and(|w| w == "и" || w == "или");
        let one = if let Some(at) = ty_at {
            let between = &clause[at + 1..];
            let free = between.len() <= 5 && !between.iter().any(|w| (OTHER_SUBJECT.contains(&w.as_str()) && w != "что-то") || matches!(w.as_str(), "и" | "или" | "что" | "кто" | "где" | "все" | "те"))
                // «ты с Кассандрой были»: действуют двое.
                && !between.windows(2).any(|p| matches!(p[0].as_str(), "с" | "со") && p[1].starts_with(NAME));
            let verb = low.ends_with("ли") || low.ends_with("лись") || low.ends_with("те") || low.ends_with("тесь");
            let ate = low == "ели" && clause.last().is_some_and(|w| matches!(w.as_str(), "ты" | "раз" | "уже" | "не" | "что-то" | "что" | "сегодня" | "вчера" | "давно" | "вообще"));
            if free && ate {
                Some(match_case(&toks[i].0, if listener == 'F' { "ела" } else { "ел" }))
            } else {
                (free && verb && low != "или" && low != "если").then(|| conjugate_vy_verb_to_ty_gender(&toks[i].0, listener == 'F')).flatten()
            }
        } else if opens && !asks(&toks, i) {
            // «Не смотрите!» — приказ, а «смотрите» без «не» бывает и вопросом.
            let no = clause.last().is_some_and(|w| w == "не") && matches!(low.as_str(), "смотрите" | "говорите" | "держите" | "носите" | "молчите" | "ходите" | "просите" | "шутите");
            if no { Some(toks[i].0[..toks[i].0.len() - "те".len()].to_string()) } else { imperative(&toks[i].0) }
        } else if low == "сами" && !clause.iter().any(|w| matches!(w.as_str(), "мы" | "вы" | "они")) && clause.iter().any(|w| w.ends_with('ь') || w.ends_with('и') || w.ends_with('й')) && said_ty {
            Some(if listener == 'F' { "сама" } else { "сам" }.to_string())
        } else {
            None
        };
        if let Some(one) = one.filter(|w| *w != toks[i].0) {
            toks[i].0 = one;
            changed = true;
        }
        let name = toks[i].0.starts_with('[') || (!clause.is_empty() && toks[i].0.starts_with(char::is_uppercase) && toks[i].0.chars().any(char::is_lowercase));
        clause.push(if name { format!("{NAME}{}", toks[i].0) } else { toks[i].0.to_lowercase() });
    }
    if !changed {
        return text.to_string();
    }
    toks.into_iter().map(|t| t.0).collect()
}

/// К одному человеку без «ты» в строке: «Спасибо, что пришли» → «Спасибо, что пришёл», «Готовы начать?» → «Готова начать?».
pub(crate) fn finish_one(orig: &str, text: &str, listener: char) -> String {
    let low = orig.to_ascii_lowercase();
    let mut en = low.split(|c: char| !(c.is_alphanumeric() || c == '\'')).filter(|w| !w.is_empty());
    if listener == 'U' || en.any(|w| matches!(w, "we" | "we're" | "they" | "they're" | "them" | "both" | "everyone")) || ["you all", "all of you", "you're all", "all ready", "you guys", "y'all"].iter().any(|p| low.contains(p)) {
        return text.to_string();
    }
    let mut toks = split(text);
    let words: Vec<usize> = (0..toks.len()).filter(|&i| toks[i].1 == Kind::Word).collect();
    let mut changed = false;
    for k in 0..words.len() {
        let i = words[k];
        let one = match toks[i].0.to_lowercase().as_str() {
            "готовы" if low.contains("ready") && asks(&toks, i) && toks[..i].iter().rev().filter(|t| !t.0.trim().is_empty()).map(|t| t.0.trim().ends_with(['.', '!', '?', '…', '—'])).next().unwrap_or(true) => singularize_pl_short_pred_ru(&toks[i].0, listener == 'F'),
            w if k >= 2 && (w.ends_with("ли") || w.ends_with("лись")) && (low.contains("thank you for") || low.contains("thanks for")) => {
                let before: Vec<String> = words[k.saturating_sub(3)..k].iter().map(|&j| toks[j].0.to_lowercase()).collect();
                let near = before.ends_with(&["спасибо".into(), "что".into()]) || before.len() == 3 && before[0] == "спасибо" && before[1] == "что" && before[2] != "вы";
                near.then(|| conjugate_vy_verb_to_ty_gender(&toks[i].0, listener == 'F')).flatten()
            }
            _ => None,
        };
        if let Some(one) = one {
            toks[i].0 = one;
            changed = true;
        }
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
        "простите", "скажете", "здравствуйте", "ходите", "просите", "боитесь", "шутите",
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

/// Приказы, которые в речи на «вы» должны быть во множественном числе. Только однозначные слова.
const ORDERS_VY: &[(&str, &str)] = &[("прости", "простите"), ("извини", "извините"), ("смотри", "смотрите"), ("посмотри", "посмотрите"), ("подожди", "подождите"), ("погоди", "погодите"), ("скажи", "скажите"), ("расскажи", "расскажите"), ("иди", "идите"), ("заходи", "заходите"), ("входи", "входите"), ("проходи", "проходите"), ("приходи", "приходите"), ("уходи", "уходите"), ("возьми", "возьмите"), ("дай", "дайте"), ("помоги", "помогите"), ("послушай", "послушайте"), ("слушай", "слушайте"), ("будь", "будьте"), ("попробуй", "попробуйте"), ("позволь", "позвольте"), ("поверь", "поверьте"), ("проверь", "проверьте"), ("оставь", "оставьте"), ("останови", "остановите"), ("остановись", "остановитесь"), ("успокойся", "успокойтесь"), ("садись", "садитесь"), ("присядь", "присядьте"), ("ложись", "ложитесь"), ("расслабься", "расслабьтесь"), ("переживай", "переживайте"), ("волнуйся", "волнуйтесь"), ("беспокойся", "беспокойтесь"), ("бойся", "бойтесь"), ("забудь", "забудьте"), ("забывай", "забывайте"), ("помни", "помните"), ("запомни", "запомните"), ("представь", "представьте"), ("подумай", "подумайте"), ("думай", "думайте"), ("постарайся", "постарайтесь"), ("старайся", "старайтесь"), ("следуй", "следуйте"), ("следи", "следите"), ("держи", "держите"), ("держись", "держитесь"), ("делай", "делайте"), ("сделай", "сделайте"), ("говори", "говорите"), ("поговори", "поговорите"), ("спроси", "спросите"), ("спрашивай", "спрашивайте"), ("ответь", "ответьте"), ("покажи", "покажите"), ("принеси", "принесите"), ("передай", "передайте"), ("отдай", "отдайте"), ("открой", "откройте"), ("закрой", "закройте"), ("убери", "уберите"), ("убирайся", "убирайтесь"), ("вернись", "вернитесь"), ("возвращайся", "возвращайтесь"), ("собирайся", "собирайтесь"), ("подготовься", "подготовьтесь"), ("приготовься", "приготовьтесь"), ("наслаждайся", "наслаждайтесь"), ("отдохни", "отдохните"), ("отдыхай", "отдыхайте"), ("выбери", "выберите"), ("назови", "назовите"), ("звони", "звоните"), ("позвони", "позвоните"), ("напиши", "напишите"), ("заткнись", "заткнитесь"), ("замолчи", "замолчите"), ("молчи", "молчите"), ("стой", "стойте"), ("беги", "бегите"), ("двигайся", "двигайтесь"), ("поторопись", "поторопитесь"), ("торопись", "торопитесь"), ("берегись", "берегитесь"), ("береги", "берегите"), ("позаботься", "позаботьтесь"), ("пойми", "поймите"), ("знай", "знайте"), ("имей", "имейте"), ("обрати", "обратите"), ("объясни", "объясните"), ("найди", "найдите"), ("ищи", "ищите"), ("начни", "начните"), ("начинай", "начинайте"), ("продолжай", "продолжайте"), ("прекрати", "прекратите"), ("перестань", "перестаньте"), ("поднимись", "поднимитесь"), ("спускайся", "спускайтесь"), ("уйди", "уйдите"), ("отойди", "отойдите"), ("подойди", "подойдите"), ("заметь", "заметьте"), ("учти", "учтите"), ("признай", "признайте"), ("признайся", "признайтесь"), ("надейся", "надейтесь"), ("верь", "верьте"), ("доверься", "доверьтесь"), ("пусти", "пустите"), ("отпусти", "отпустите"), ("впусти", "впустите"), ("дождись", "дождитесь"), ("жди", "ждите"), ("подними", "поднимите"), ("опусти", "опустите")];

/// Предложение уже на «вы», но приказы и прилагательные остались в единственном числе:
/// «Прости, вы готов?» → «Простите, вы готовы?». К группе и полные: «вы красивый» → «вы красивые».
pub(crate) fn finish_vy(text: &str, plural: bool) -> String {
    const LEAD: &[&str] = &["не", "ну", "а", "но", "просто", "пожалуйста", "тогда", "только", "лучше", "сначала", "теперь", "потом", "сейчас", "никогда", "больше", "да", "так", "всегда", "и", "или", "эй"];
    const SHORT: &[(&str, &str, &str)] = &[
        ("готов", "готова", "готовы"), ("должен", "должна", "должны"), ("уверен", "уверена", "уверены"), ("прав", "права", "правы"), ("рад", "рада", "рады"), ("согласен", "согласна", "согласны"),
        ("свободен", "свободна", "свободны"), ("занят", "занята", "заняты"), ("ранен", "ранена", "ранены"), ("знаком", "знакома", "знакомы"), ("способен", "способна", "способны"), ("похож", "похожа", "похожи"),
        ("осторожен", "осторожна", "осторожны"), ("внимателен", "внимательна", "внимательны"), ("голоден", "голодна", "голодны"), ("счастлив", "счастлива", "счастливы"), ("обязан", "обязана", "обязаны"),
        ("жив", "жива", "живы"), ("пьян", "пьяна", "пьяны"), ("болен", "больна", "больны"), ("сам", "сама", "сами"), ("добр", "добра", "добры"), ("красив", "красива", "красивы"), ("нужен", "нужна", "нужны"),
    ];
    let mut toks = split(text);
    let mut clause: Vec<String> = Vec::new();
    let mut changed = false;
    for i in 0..toks.len() {
        if toks[i].1 != Kind::Word {
            if toks[i].0.contains([',', '.', '!', '?', ';', ':', '—', '–', '…', '(', ')', '"', '\n', '*', '«', '»']) {
                clause.clear();
            }
            continue;
        }
        let low = toks[i].0.to_lowercase();
        let vy = clause.iter().rposition(|w| w == "вы" || w == "будьте").filter(|&at| clause.len() - at <= 4 && !clause[at + 1..].iter().any(|w| OTHER_SUBJECT.contains(&w.as_str()) || matches!(w.as_str(), "что" | "кто" | "как" | "чем" | "и" | "или")));
        let opens = clause.iter().all(|w| LEAD.contains(&w.as_str())) && clause.len() <= 3;
        let many = if opens {
            ORDERS_VY.iter().find(|(one, _)| *one == low).map(|(_, m)| m.to_string())
        } else if vy.is_some() {
            let ends = toks.get(i + 1).is_none_or(|t| t.1 != Kind::Word && t.0.trim_start().starts_with([',', '.', '!', '?', '…', ')', '—']));
            SHORT.iter().find(|(m, f, _)| *m == low || *f == low).map(|(_, _, many)| many.to_string()).or_else(|| (plural && ends).then(|| many_full(&low)).flatten())
        } else {
            None
        };
        if let Some(many) = many {
            toks[i].0 = same_case(&toks[i].0, &many);
            changed = true;
        }
        clause.push(toks[i].0.to_lowercase());
    }
    if !changed {
        return text.to_string();
    }
    toks.into_iter().map(|t| t.0).collect()
}

/// «красивый», «красивая» → «красивые», «тихий» → «тихие».
fn many_full(low: &str) -> Option<String> {
    if low.chars().count() < 5 {
        return None;
    }
    let stem = ["ый", "ий", "ая", "яя"].iter().find_map(|e| low.strip_suffix(e))?;
    let soft = low.ends_with("яя") || low.ends_with("ий") || stem.ends_with(['г', 'к', 'х', 'ж', 'ш', 'ч', 'щ']);
    Some(format!("{stem}{}", if soft { "ие" } else { "ые" }))
}

fn same_case(src: &str, to: &str) -> String {
    let loud = src.chars().count() > 1 && src.chars().all(|c| !c.is_lowercase());
    if loud {
        return to.to_uppercase();
    }
    let mut it = to.chars();
    match it.next() {
        Some(f) if src.starts_with(char::is_uppercase) => f.to_uppercase().chain(it).collect(),
        _ => to.to_string(),
    }
}

/// «You and June» — двое: «ты с Джун поладишь» → «вы с Джун поладите», «у тебя с Джун» → «у вас с Джун».
pub(crate) fn fix_pair(orig: &str, text: &str) -> String {
    let named = orig.match_indices("ou and ").any(|(at, m)| {
        let you = at.checked_sub(1).is_some_and(|y| orig.as_bytes()[y].eq_ignore_ascii_case(&b'y'));
        let rest = &orig[at + m.len()..];
        you && rest.starts_with(|c: char| c == '[' || c.is_ascii_uppercase()) && !rest.starts_with("I ") && !rest.starts_with("I'")
    });
    if !named {
        return text.to_string();
    }
    let mut toks = split(text);
    let words: Vec<usize> = (0..toks.len()).filter(|&i| toks[i].1 == Kind::Word).collect();
    let mut changed = false;
    for k in 0..words.len().saturating_sub(2) {
        let (you, with, name) = (words[k], words[k + 1], words[k + 2]);
        let vy = match toks[you].0.to_lowercase().as_str() {
            "ты" => "вы",
            "тебя" => "вас",
            "тебе" => "вам",
            _ => continue,
        };
        let glued = toks[you + 1..name].iter().filter(|t| t.1 != Kind::Word).all(|t| t.0.trim().is_empty());
        if !glued || !matches!(toks[with].0.as_str(), "с" | "со") || !toks[name].0.starts_with(|c: char| c == '[' || c.is_uppercase()) {
            continue;
        }
        toks[you].0 = same_case(&toks[you].0, vy);
        changed = true;
        if vy != "вы" {
            continue;
        }
        // Глагол стоит за именем: «вы с Джун хорошо поладите».
        for &j in words[k + 3..].iter().take(4) {
            if toks[name + 1..j].iter().any(|t| t.1 != Kind::Word && t.0.contains(['.', '!', '?', ';', ':', '—'])) || OTHER_SUBJECT.contains(&toks[j].0.to_lowercase().as_str()) {
                break;
            }
            if let Some(many) = conjugate_ty_verb_to_vy(&toks[j].0) {
                toks[j].0 = many;
                break;
            }
        }
    }
    if !changed {
        return text.to_string();
    }
    toks.into_iter().map(|t| t.0).collect()
}
