//! Автопаспорт игры: до перевода программа читает весь сценарий и собирает досье на героев.
//! Пол складывается из разных сигналов: что герой говорит о себе, как говорят о нём и как к нему обращаются.
//! Уверенный ответ идёт в черновик сам, спорный попадает в список на проверку.

use std::collections::{HashMap, HashSet};

use serde::Serialize;

use crate::translate::renpy::gender::strip_tags;
use crate::translate::renpy::script::ScriptEntry;

/// С этой уверенности пол принимается без проверки.
const SURE: f64 = 0.9;

/// Сигнал и доля верных ответов на трёх играх, где пол героев известен.
#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug)]
enum Signal {
    AboutSelf,
    Nearby,
    NextLine,
    Called,
    Couple,
    Told,
}

impl Signal {
    const ALL: [Signal; 6] = [Signal::AboutSelf, Signal::Nearby, Signal::NextLine, Signal::Called, Signal::Couple, Signal::Told];

    fn trust(self) -> f64 {
        match self {
            Signal::AboutSelf | Signal::Nearby | Signal::Told => 0.91,
            Signal::NextLine => 0.86,
            Signal::Called => 0.84,
            Signal::Couple => 0.75,
        }
    }

    fn label(self) -> &'static str {
        match self {
            Signal::AboutSelf => "говорит о себе",
            Signal::Nearby => "«он/она» рядом с именем",
            Signal::NextLine => "«он/она» в следующей реплике",
            Signal::Called => "так обращаются",
            Signal::Couple => "муж, жена, пара",
            Signal::Told => "«ты такая» в разговоре",
        }
    }
}

type Votes = HashMap<(char, Signal), usize>;

#[derive(Debug, Serialize, Clone)]
pub struct HeroGuess {
    pub name: String,
    pub lines: usize,
    /// F, M или U
    pub gender: String,
    /// 0–100
    pub sure: u32,
    pub signals: Vec<String>,
    pub against_dictionary: bool,
}

const SELF_F: &[&str] = &["girl", "woman", "lady", "mother", "mom", "sister", "daughter", "queen", "princess", "waitress", "actress", "lesbian", "bitch", "slut"];
const SELF_M: &[&str] = &["guy", "man", "dude", "father", "dad", "brother", "son", "king", "prince", "gentleman", "bachelor"];
const MY_F: &[&str] = &["boobs", "tits", "breasts", "pussy", "clit", "dress", "skirt", "bra", "panties", "lipstick", "makeup", "heels"];
const MY_M: &[&str] = &["dick", "cock", "balls", "beard", "boner", "erection"];
const CALL_F: &[&str] = &[
    "girl", "miss", "ma'am", "lady", "madam", "mistress", "bitch", "queen", "princess", "sis", "sister", "mom", "mommy", "mother", "goddess", "slut", "missy", "grandma", "aunt", "auntie",
];
const CALL_M: &[&str] = &[
    "man", "dude", "bro", "brother", "sir", "mister", "mr", "buddy", "lord", "dad", "daddy", "father", "son", "boy", "king", "pal", "grandpa", "uncle", "handsome", "bastard", "dickhead",
];
const TOLD_F: &[&str] = &["woman", "mother", "mom", "daughter", "sister", "wife"];
const TOLD_M: &[&str] = &["man", "father", "dad", "son", "brother", "husband"];
const THOUGHTS: &[&str] = &["thinking", "thoughts", "your thoughts", "narrator"];
const NOT_NAMES: &[&str] = &["the", "dr", "officer", "doctor", "agent", "captain", "professor", "instructor", "sergeant", "mr", "mrs", "ms", "miss", "lord", "lady", "king", "queen"];

struct Tok {
    word: String,
    low: String,
    /// Перед словом начало строки или знак.
    opens: bool,
    /// После слова знак или конец строки.
    closes: bool,
}

fn tokens(text: &str) -> Vec<Tok> {
    let chars: Vec<char> = strip_tags(text).replace('’', "'").chars().collect();
    let mut out: Vec<Tok> = Vec::new();
    let mut i = 0;
    let mut opens = true;
    while i < chars.len() {
        if chars[i] == '[' {
            while i < chars.len() && chars[i] != ']' {
                i += 1;
            }
            i += 1;
            opens = false;
            continue;
        }
        if chars[i].is_alphanumeric() {
            let start = i;
            while i < chars.len() && (chars[i].is_alphanumeric() || (chars[i] == '\'' && chars.get(i + 1).is_some_and(|c| c.is_alphabetic()))) {
                i += 1;
            }
            let word: String = chars[start..i].iter().collect();
            out.push(Tok { low: word.to_lowercase(), word, opens, closes: false });
            opens = false;
            continue;
        }
        if matches!(chars[i], ',' | '.' | '!' | '?' | '…' | '~' | '-' | '—' | ':' | '"') {
            if let Some(last) = out.last_mut() {
                last.closes = true;
            }
            opens = true;
        }
        i += 1;
    }
    if let Some(last) = out.last_mut() {
        last.closes = true;
    }
    out
}

/// «он» → M, «она» → F; в строке про обоих ответа нет.
fn pronoun(toks: &[Tok]) -> Option<char> {
    let he = toks.iter().any(|t| matches!(t.low.as_str(), "he" | "him" | "his" | "himself" | "he's" | "he'll" | "he'd"));
    let she = toks.iter().any(|t| matches!(t.low.as_str(), "she" | "her" | "hers" | "herself" | "she's" | "she'll" | "she'd"));
    match (he, she) {
        (true, false) => Some('M'),
        (false, true) => Some('F'),
        _ => None,
    }
}

fn says_pronoun(toks: &[Tok]) -> bool {
    toks.iter().any(|t| matches!(t.low.as_str(), "he" | "him" | "his" | "himself" | "he's" | "he'll" | "he'd" | "she" | "her" | "hers" | "herself" | "she's" | "she'll" | "she'd"))
}

/// «I'm just a girl», «my dress», «as a man».
fn about_self(toks: &[Tok], nouns: &[&str], mine: &[&str]) -> bool {
    (0..toks.len()).any(|i| {
        let low = toks[i].low.as_str();
        let next = toks.get(i + 1).map_or("", |t| t.low.as_str());
        if low == "my" {
            return mine.contains(&next);
        }
        if low == "as" && next == "a" {
            return toks.get(i + 2).is_some_and(|t| nouns.contains(&t.low.as_str()));
        }
        let mut at = match low {
            "i'm" => i + 1,
            "i" if matches!(next, "am" | "was") => i + 2,
            _ => return false,
        };
        if toks.get(at).is_some_and(|t| matches!(t.low.as_str(), "just" | "only" | "still" | "also")) {
            at += 1;
        }
        if toks.get(at).is_some_and(|t| matches!(t.low.as_str(), "a" | "an" | "the" | "your" | "his" | "her")) {
            at += 1;
        }
        (at..at + 2).any(|j| toks.get(j).is_some_and(|t| nouns.contains(&t.low.as_str())) && !toks[i..j.min(toks.len())].iter().any(|t| t.closes))
    })
}

fn couple(toks: &[Tok], whose: &[&str], am: &[&str]) -> bool {
    toks.windows(2).any(|p| p[0].low == "my" && whose.contains(&p[1].low.as_str()))
        || toks.windows(3).any(|p| p[0].low == "i'm" && matches!(p[1].low.as_str(), "your" | "his" | "her") && am.contains(&p[2].low.as_str()))
}

/// «Thanks, girl!», «Yes, sir.» — слово закрывает короткое обращение.
fn called(toks: &[Tok], words: &[&str]) -> bool {
    (0..toks.len()).any(|i| toks[i].closes && words.contains(&toks[i].low.as_str()) && (toks[i].opens || (i > 0 && toks[i - 1].opens)))
}

fn told(toks: &[Tok], nouns: &[&str]) -> bool {
    (0..toks.len()).any(|i| {
        let next = toks.get(i + 1).map_or("", |t| t.low.as_str());
        let at = match toks[i].low.as_str() {
            "you're" => i + 1,
            "you" if next == "are" => i + 2,
            "are" if next == "you" => i + 2,
            _ => return false,
        };
        let determiner = toks.get(at).is_some_and(|t| matches!(t.low.as_str(), "a" | "an" | "the" | "such" | "her" | "his" | "my") || t.low.ends_with("'s"));
        determiner
            && (at + 1..at + 4).any(|j| {
                toks.get(j).is_some_and(|t| t.closes && nouns.contains(&t.low.as_str())) && !toks[i..j].iter().any(|t| t.closes || t.low == "not")
            })
    })
}

fn plain(name: &str) -> String {
    strip_tags(name).trim().to_string()
}

/// Голоса за пол каждого говорящего. Ключ — имя без тегов.
fn collect(script: &[ScriptEntry]) -> (HashMap<String, usize>, HashMap<String, Votes>) {
    let who: Vec<String> = script.iter().map(|e| if e.k == "say" { plain(&e.w) } else { String::new() }).collect();
    let toks: Vec<Vec<Tok>> = script.iter().map(|e| tokens(&e.t)).collect();
    let mut lines: HashMap<String, usize> = HashMap::new();
    for w in who.iter().filter(|w| w.chars().any(char::is_alphabetic)) {
        *lines.entry(w.clone()).or_default() += 1;
    }
    // Имя целиком или его часть, если она есть только у одного говорящего.
    let mut owner: HashMap<String, Option<&String>> = HashMap::new();
    for name in lines.keys() {
        for part in name.split(|c: char| !c.is_alphabetic()).filter(|p| p.chars().count() >= 3 && p.starts_with(char::is_uppercase) && !NOT_NAMES.contains(&p.to_lowercase().as_str())) {
            owner.entry(part.to_string()).and_modify(|o| *o = None).or_insert(Some(name));
        }
    }
    for name in lines.keys().filter(|n| n.chars().all(char::is_alphabetic)) {
        owner.insert(name.clone(), Some(name));
    }
    let named = |t: &Tok| owner.get(t.word.strip_suffix("'s").unwrap_or(&t.word)).copied().flatten();

    let mut votes: HashMap<String, Votes> = HashMap::new();
    let mut add = |name: &str, sex: char, signal: Signal| *votes.entry(name.to_string()).or_default().entry((sex, signal)).or_default() += 1;
    for i in 0..script.len() {
        let line = &toks[i];
        let speaker = &who[i];
        if !speaker.is_empty() {
            for (sex, nouns, mine, whose, am) in [('F', SELF_F, MY_F, ["husband", "boyfriend"], ["wife", "girlfriend"]), ('M', SELF_M, MY_M, ["wife", "girlfriend"], ["husband", "boyfriend"])] {
                if about_self(line, nouns, mine) {
                    add(speaker, sex, Signal::AboutSelf);
                }
                if couple(line, &whose, &am) {
                    add(speaker, sex, Signal::Couple);
                }
            }
            let near: HashSet<&str> = (i.saturating_sub(3)..(i + 4).min(script.len()))
                .filter(|&j| script[j].s == script[i].s && !who[j].is_empty() && who[j] != *speaker)
                .map(|j| who[j].as_str())
                .collect();
            if let (1, Some(to)) = (near.len(), near.iter().next()) {
                for (sex, words) in [('F', CALL_F), ('M', CALL_M)] {
                    if called(line, words) {
                        add(to, sex, Signal::Called);
                    }
                }
            }
            let heard: HashSet<&str> = near.iter().copied().filter(|n| !THOUGHTS.contains(&n.to_lowercase().as_str())).collect();
            if let (1, Some(to), false) = (heard.len(), heard.iter().next(), THOUGHTS.contains(&speaker.to_lowercase().as_str())) {
                for (sex, nouns) in [('F', TOLD_F), ('M', TOLD_M)] {
                    if told(line, nouns) {
                        add(to, sex, Signal::Told);
                    }
                }
            }
        }
        let mentioned: Vec<(usize, &String)> = line.iter().enumerate().filter_map(|(j, t)| named(t).map(|n| (j, n))).collect();
        let Some(&(at, name)) = mentioned.first() else { continue };
        if mentioned.iter().any(|(_, n)| *n != name) || name == speaker || (line[at].opens && line[at].closes) {
            continue;
        }
        let rest = &line[at + 1..];
        if says_pronoun(rest) {
            if let Some(sex) = pronoun(rest) {
                add(name, sex, Signal::Nearby);
            }
            continue;
        }
        for j in (i + 1..script.len()).take(2) {
            if script[j].s != script[i].s || toks[j].iter().any(|t| named(t).is_some()) {
                break;
            }
            if says_pronoun(&toks[j]) {
                if let Some(sex) = pronoun(&toks[j]) {
                    add(name, sex, Signal::NextLine);
                }
                break;
            }
        }
    }
    (lines, votes)
}

fn contradicted(votes: Option<&Votes>, by_name: char) -> Option<char> {
    let other = match by_name {
        'F' => 'M',
        'M' => 'F',
        _ => return None,
    };
    let v = votes?;
    let direct: usize = [Signal::Called, Signal::Told].iter().filter_map(|&s| v.get(&(other, s))).sum();
    (direct >= 2 && !v.keys().any(|&(sex, _)| sex == by_name)).then_some(other)
}

/// Пол и уверенность 0..1. `by_name` — пол из словаря имён, 'U' — неизвестно.
fn judge(votes: Option<&Votes>, by_name: char) -> (char, f64) {
    if let Some(sex) = contradicted(votes, by_name) {
        return (sex, Signal::Told.trust());
    }
    let mut score = match by_name {
        'F' => 2.6,
        'M' => -2.6,
        _ => 0.0,
    };
    if let Some(v) = votes {
        for signal in Signal::ALL {
            let f = v.get(&('F', signal)).copied().unwrap_or(0) as f64;
            let m = v.get(&('M', signal)).copied().unwrap_or(0) as f64;
            if f + m > 0.0 {
                let weight = (signal.trust() / (1.0 - signal.trust())).ln() * 0.6;
                // Много одинаковых свидетельств не складываются бесконечно.
                score += weight * (f - m) / (f + m).sqrt();
            }
        }
    }
    let mut sure = 1.0 / (1.0 + (-score.abs()).exp());
    let lean = if score > 0.0 { 'F' } else { 'M' };
    if by_name == 'U' && votes.is_some_and(|v| !v.is_empty() && v.keys().all(|&(sex, signal)| sex == lean && signal == Signal::AboutSelf)) {
        sure = sure.max(Signal::AboutSelf.trust());
    }
    if score > 1e-9 {
        ('F', sure)
    } else if score < -1e-9 {
        ('M', sure)
    } else {
        ('U', 0.0)
    }
}

pub(crate) fn heroes(script: &[ScriptEntry], name_gender: impl Fn(&str) -> char) -> Vec<HeroGuess> {
    let (lines, votes) = collect(script);
    let mut out: Vec<HeroGuess> = lines
        .into_iter()
        .map(|(name, lines)| {
            let v = votes.get(&name);
            let by_name = name_gender(&name);
            let (sex, sure) = judge(v, by_name);
            let mut signals: Vec<String> = Vec::new();
            if by_name != 'U' {
                signals.push(format!("словарь имён: {by_name}"));
            }
            for signal in Signal::ALL {
                let n = |s: char| v.and_then(|v| v.get(&(s, signal))).copied().unwrap_or(0);
                if n('F') + n('M') > 0 {
                    signals.push(format!("{}: Ж {} / М {}", signal.label(), n('F'), n('M')));
                }
            }
            HeroGuess { name, lines, gender: sex.to_string(), sure: (sure * 100.0).floor() as u32, signals, against_dictionary: contradicted(v, by_name).is_some() }
        })
        .collect();
    out.sort_by(|a, b| b.lines.cmp(&a.lines).then_with(|| a.name.cmp(&b.name)));
    out
}

/// Уверенно угаданный пол — в общий список. Паспорт, настройки игры и словарь имён важнее.
pub(crate) fn add_sure_genders(genders: &mut HashMap<String, char>, script: &[ScriptEntry], name_gender: impl Fn(&str) -> char) {
    for hero in heroes(script, &name_gender) {
        let sex = hero.gender.chars().next().unwrap_or('U');
        if sex != 'U' && f64::from(hero.sure) >= SURE * 100.0 && (name_gender(&hero.name) == 'U' || hero.against_dictionary) {
            genders.entry(hero.name.to_ascii_lowercase()).or_insert(sex);
        }
    }
}

/// Досье на героев игры: кто принят сразу, а кого стоит проверить.
#[tauri::command]
pub async fn lt_renpy_tl_passport(path: String) -> Result<Vec<HeroGuess>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let file = std::path::PathBuf::from(&path).join("game").join("zz_pd_translate.strings.json");
        let raw = std::fs::read_to_string(&file).map_err(|e| format!("Сначала запустите перевод игры, сценарий ещё не прочитан ({e})"))?;
        let mut data: serde_json::Value = serde_json::from_str(&raw).map_err(|e| format!("Повреждён {}: {e}", file.display()))?;
        let script: Vec<ScriptEntry> = serde_json::from_value(data["script"].take()).map_err(|e| format!("Неверный сценарий: {e}"))?;
        Ok(heroes(&script, crate::translate::renpy::engine::speaker_gender))
    })
    .await
    .map_err(|e| e.to_string())?
}
