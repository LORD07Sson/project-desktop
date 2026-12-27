use std::collections::{BTreeSet, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};

pub(crate) use crate::translate::renpy::dict::{
    base_dict, base_dict_lookup, builtin_ui_lookup, game_ui_lookup, fold_latin, name_dict_lookup,
    name_gender_big, names_dict, phrasebook_lookup,
};
pub(crate) use crate::translate::renpy::voice::{
    apply_voice_profile_ru, infer_speaker_profiles, load_game_voices, replace_leading_ru_word,
    replace_ru_phrase, stable_line_hash, SpeakerProfile,
};
pub use crate::translate::renpy::glossary::{AutoGlossaryResult, GlossaryEntry};
pub(crate) use crate::translate::renpy::glossary::{
    build_titled_surname_glossary, glossary_exact_match, glossary_exact_match_filtered,
    load_glossary, save_glossary, shield_glossary,
};
pub(crate) use crate::translate::renpy::mood::{
    apply_character_flavor_ru, apply_mood_ru, apply_sprite_emotion_scores, best_mood_from_scores,
    detect_line_mood, infer_dynamic_moods, score_line_moods, LineMood, LINE_MOOD_COUNT,
};

const RENPY_TL_MOD: &str = include_str!("game/translate.rpy");
const RENPY_TL_FILE: &str = "zz_pd_translate.rpy";
const RENPY_TL_PREFIX: &str = "zz_pd_translate.";
const GODOT_TL_KEEP: &str = "zz_pd_translate.keep.json";
const GODOT_TL_MINE: &str = "zz_pd_translate.mine.json";
const RENPY_TL_STRINGS: &str = "zz_pd_translate.strings.json";
pub(crate) const RENPY_TL_GENDERS: &str = "zz_pd_translate.genders.json";
pub(crate) const RENPY_TL_TERMS: &str = "zz_pd_translate.terms.json";
pub(crate) const RENPY_TL_VOICES: &str = "zz_pd_translate.voices.json";
const RENPY_TL_RU: &str = "zz_pd_translate.ru.json";
const RENPY_TL_EXTRACT: &str = "zz_pd_translate.extract";
const RENPY_TL_FONT: &str = "zz_pd_translate.font.ttf";

const MAX_BATCH_ITEMS: usize = 45;
const MAX_BATCH_BYTES: usize = 4200;
const DEFAULT_WORKERS: usize = 8;

fn default_true() -> bool {
    true
}

#[derive(Clone, Serialize, Deserialize)]
pub struct RenpyTlConfig {
    #[serde(default)]
    pub workers: usize,
    #[serde(default = "default_true")]
    pub auto_glossary: bool,
    #[serde(default = "default_true")]
    pub colloquial: bool,
}

impl Default for RenpyTlConfig {
    fn default() -> Self {
        Self {
            workers: DEFAULT_WORKERS,
            auto_glossary: true,
            colloquial: true,
        }
    }
}

#[derive(Clone, Serialize)]
pub struct WordStat {
    pub word: String,
    pub count: usize,
    pub translation: Option<String>,
}

#[derive(Clone, Serialize)]
pub struct TlSearchHit {
    pub orig: String,
    pub tr: String,
}

#[derive(Clone, Serialize)]
pub struct RenpyTlState {
    pub enabled: bool,
    pub running: bool,
    pub phase: String,
    pub total: usize,
    pub translated: usize,
    pub cached: usize,
    pub failed: usize,
    pub speed: f32,
    pub eta_sec: u64,
    pub error: Option<String>,
    pub base_dict_size: usize,
    pub engine: String,
    pub engine_label: String,
}

struct JobTracker {
    cancel: Arc<AtomicBool>,
    running: AtomicBool,
    total: AtomicUsize,
    translated: AtomicUsize,
    cached: AtomicUsize,
    failed: AtomicUsize,
    newly_done: AtomicUsize,
    started_at: Mutex<Instant>,
    phase: Mutex<String>,
    error: Mutex<Option<String>>,
    engine: String,
    engine_label: String,
}

impl JobTracker {
    fn new(engine: &str, engine_label: &str) -> Self {
        Self {
            cancel: Arc::new(AtomicBool::new(false)),
            running: AtomicBool::new(false),
            total: AtomicUsize::new(0),
            translated: AtomicUsize::new(0),
            cached: AtomicUsize::new(0),
            failed: AtomicUsize::new(0),
            newly_done: AtomicUsize::new(0),
            started_at: Mutex::new(Instant::now()),
            phase: Mutex::new("idle".to_string()),
            error: Mutex::new(None),
            engine: engine.to_string(),
            engine_label: engine_label.to_string(),
        }
    }

    fn snapshot(&self, enabled: bool) -> RenpyTlState {
        let total = self.total.load(Ordering::Relaxed);
        let translated = self.translated.load(Ordering::Relaxed);
        let cached = self.cached.load(Ordering::Relaxed);
        let failed = self.failed.load(Ordering::Relaxed);
        let newly_done = self.newly_done.load(Ordering::Relaxed);
        let running = self.running.load(Ordering::Relaxed);
        let elapsed = self
            .started_at
            .lock()
            .map(|t| t.elapsed().as_secs_f32())
            .unwrap_or(0.0);
        let speed = if running && elapsed > 0.5 && newly_done > 0 {
            newly_done as f32 / elapsed
        } else {
            0.0
        };
        let remaining = total.saturating_sub(translated + failed);
        let eta_sec = if running && speed > 0.1 {
            (remaining as f32 / speed).ceil() as u64
        } else {
            0
        };
        RenpyTlState {
            enabled,
            running,
            phase: self.phase.lock().map(|p| p.clone()).unwrap_or_else(|_| "idle".into()),
            total,
            translated,
            cached,
            failed,
            speed,
            eta_sec,
            error: self.error.lock().ok().and_then(|e| e.clone()),
            base_dict_size: base_dict().len() + names_dict().len(),
            engine: self.engine.clone(),
            engine_label: self.engine_label.clone(),
        }
    }
}

fn jobs_map() -> &'static Mutex<HashMap<String, Arc<JobTracker>>> {
    static JOBS: OnceLock<Mutex<HashMap<String, Arc<JobTracker>>>> = OnceLock::new();
    JOBS.get_or_init(|| Mutex::new(HashMap::new()))
}

#[derive(Clone, Debug, Default, Deserialize)]
pub(crate) struct GameTerm {
    #[serde(default)]
    ru: String,
    #[serde(default)]
    plural: String,
    #[serde(default)]
    gender: String,
    #[serde(default)]
    decl: String,
    #[serde(default)]
    keep: bool,
    #[serde(default)]
    ru_variants: Vec<String>,
    #[serde(default)]
    speakers: Vec<String>,
    #[serde(default, rename = "else")]
    else_ru: String,
    /// Чем заменить термин в английской строке перед Google.
    #[serde(default)]
    pub(crate) en: String,
    /// Пары форм «как вышло» → «как надо».
    #[serde(default)]
    pub(crate) fix: Vec<(String, String)>,
}

fn load_game_terms(game_dir: &Path) -> HashMap<String, GameTerm> {
    let mut out = HashMap::new();
    let p = game_dir.join(RENPY_TL_TERMS);
    let Ok(raw) = std::fs::read_to_string(&p) else { return out };
    match serde_json::from_str::<HashMap<String, GameTerm>>(&raw) {
        Ok(map) => {
            for (k, v) in map {
                let kt = k.trim();
                if !kt.is_empty() {
                    out.insert(kt.to_string(), v);
                }
            }
        }
        Err(e) => {
            log::warn!("failed to parse {}: {}", p.display(), e);
        }
    }
    out
}

fn decline_single_ru_word(base: &str, decl: &str, case_idx: usize) -> String {
    if case_idx == 0 || decl == "none" || decl == "keep" || base.is_empty() {
        return base.to_string();
    }
    if !base.chars().any(is_cyrillic_char) {
        return base.to_string();
    }
    let low = base.to_lowercase();
    if low.ends_with('и')
        || low.ends_with('о')
        || low.ends_with('у')
        || low.ends_with('е')
        || low.ends_with('э')
        || low.ends_with("их")
        || low.ends_with("ых")
        || low.ends_with("ко")
    {
        return base.to_string();
    }
    if decl == "f_cons" {
        return base.to_string();
    }
    let effective = if decl.is_empty() {
        if low.ends_with('а') || low.ends_with('я') {
            "a"
        } else if low.ends_with('ы') {
            "m_pl"
        } else {
            "m"
        }
    } else {
        decl
    };
    let stem_without_last = |s: &str| -> String {
        let mut chs: Vec<char> = s.chars().collect();
        chs.pop();
        chs.into_iter().collect()
    };
    match effective {
        "a" => {
            if low.ends_with("ия") {
                let stem = stem_without_last(base);
                let suf = match case_idx {
                    1 | 2 | 5 => "и",
                    3 => "ю",
                    4 => "ей",
                    _ => "я",
                };
                format!("{stem}{suf}")
            } else if low.ends_with('а') {
                let stem = stem_without_last(base);
                let last = stem.to_lowercase().chars().last().unwrap_or(' ');
                let velar_or_sibilant = matches!(last, 'г' | 'к' | 'х' | 'ж' | 'ч' | 'ш' | 'щ');
                let sibilant = matches!(last, 'ж' | 'ч' | 'ш' | 'щ' | 'ц');
                let suf = match case_idx {
                    1 => if velar_or_sibilant { "и" } else { "ы" },
                    2 | 5 => "е",
                    3 => "у",
                    4 => if sibilant { "ей" } else { "ой" },
                    _ => "а",
                };
                format!("{stem}{suf}")
            } else if low.ends_with('я') {
                let stem = stem_without_last(base);
                let suf = match case_idx {
                    1 => "и",
                    2 | 5 => "е",
                    3 => "ю",
                    4 => "ей",
                    _ => "я",
                };
                format!("{stem}{suf}")
            } else {
                base.to_string()
            }
        }
        "m" => {
            if low.ends_with('а') || low.ends_with('я') {
                return decline_single_ru_word(base, "a", case_idx);
            }
            if low.ends_with('й') {
                let stem = stem_without_last(base);
                let suf = match case_idx {
                    1 | 3 => "я",
                    2 => "ю",
                    4 => "ем",
                    5 => "е",
                    _ => "й",
                };
                format!("{stem}{suf}")
            } else {
                let suf = match case_idx {
                    1 | 3 => "а",
                    2 => "у",
                    4 => "ом",
                    5 => "е",
                    _ => "",
                };
                format!("{base}{suf}")
            }
        }
        "m_pl" => {
            let stem = if low.ends_with('ы') || low.ends_with('и') {
                stem_without_last(base)
            } else {
                base.to_string()
            };
            let suf = match case_idx {
                1 | 3 => "ов",
                2 => "ам",
                4 => "ами",
                5 => "ах",
                _ => "ы",
            };
            format!("{stem}{suf}")
        }
        _ => base.to_string(),
    }
}

fn decline_ru_name(base: &str, decl: &str, case_idx: usize) -> String {
    if case_idx == 0 || decl == "none" || decl == "keep" {
        return base.to_string();
    }
    if decl == "phrase" || base.contains(' ') {
        return base
            .split(' ')
            .map(|w| decline_single_ru_word(w, "", case_idx))
            .collect::<Vec<_>>()
            .join(" ");
    }
    decline_single_ru_word(base, decl, case_idx)
}

fn apply_game_terms_ru(orig: &str, text: &str, speaker: &str, terms: &HashMap<String, GameTerm>) -> String {
    if terms.is_empty() {
        return text.to_string();
    }
    let en_low = en_lower(orig);
    let spk_low = speaker.trim().to_ascii_lowercase();
    let mut s = crate::translate::renpy::terms::fix_forms(orig, text, terms);
    let mut keys: Vec<&String> = terms.keys().collect();
    keys.sort_by(|a, b| b.len().cmp(&a.len()).then_with(|| a.cmp(b)));
    for key in keys {
        let term = &terms[key];
        let klow = key.to_ascii_lowercase();
        let matched = if klow.contains(' ') || klow.contains('.') {
            en_low.contains(&klow)
        } else {
            contains_en_word(&en_low, &klow)
        };
        if !matched {
            continue;
        }
        let target_ru = if !term.speakers.is_empty() {
            if term.speakers.iter().any(|sp| sp.trim().to_ascii_lowercase() == spk_low) {
                term.ru.as_str()
            } else if !term.else_ru.is_empty() {
                term.else_ru.as_str()
            } else {
                continue;
            }
        } else if term.keep {
            key.as_str()
        } else {
            term.ru.as_str()
        };
        if target_ru.is_empty() {
            continue;
        }
        if term.keep {
            for v in &term.ru_variants {
                if !v.is_empty() {
                    s = replace_ru_word(&s, &v.to_lowercase(), target_ru);
                }
            }
            continue;
        }
        if !term.plural.is_empty() && contains_en_word(&en_low, &format!("{klow}s")) {
            s = replace_ascii_word(&s, &format!("{key}s"), &term.plural);
            s = replace_ascii_word(&s, &format!("{klow}s"), &term.plural.to_lowercase());
            for v in &term.ru_variants {
                let vl = v.to_lowercase();
                if vl.is_empty() {
                    continue;
                }
                for ci in 0..6 {
                    let v_form = decline_ru_name(&vl, "m_pl", ci).to_lowercase();
                    let t_form = decline_ru_name(&term.plural, "m_pl", ci);
                    s = replace_ru_word(&s, &v_form, &t_form);
                }
            }
        }
        s = replace_ascii_word(&s, key, target_ru);
        if let Some(first) = target_ru.chars().next() {
            let low_ru = format!("{}{}", first.to_lowercase(), &target_ru[first.len_utf8()..]);
            s = replace_ascii_word(&s, &klow, &low_ru);
        }
        for v in &term.ru_variants {
            let vl = v.to_lowercase();
            if vl.is_empty() {
                continue;
            }
            for ci in 0..6 {
                let v_form = decline_ru_name(&vl, "", ci).to_lowercase();
                let t_form = decline_ru_name(target_ru, &term.decl, ci);
                s = replace_ru_word(&s, &v_form, &t_form);
            }
        }
    }
    s
}

fn load_game_genders(game_dir: &Path) -> HashMap<String, char> {
    let mut out = HashMap::new();
    let p = game_dir.join(RENPY_TL_GENDERS);
    let Ok(raw) = std::fs::read_to_string(&p) else { return out };
    let Ok(map) = serde_json::from_str::<HashMap<String, String>>(&raw) else { return out };
    for (k, v) in map {
        if let Some(ch) = v.trim().chars().next().map(|c| c.to_ascii_uppercase()) {
            if matches!(ch, 'F' | 'M' | 'U') {
                out.insert(k.trim().to_ascii_lowercase(), ch);
            }
        }
    }
    out
}

fn en_words(l: &str) -> Vec<String> {
    l.replace(['\u{2019}', '\u{2018}'], "'")
        .split(|c: char| !(c.is_ascii_alphabetic() || c == '\''))
        .map(|w| w.trim_matches('\'').to_ascii_lowercase())
        .filter(|w| !w.is_empty())
        .collect()
}

fn bare_noun(w: &str) -> String {
    let w = w.strip_suffix("'s").unwrap_or(w);
    w.strip_suffix('s').filter(|r| r.len() >= 3).unwrap_or(w).to_string()
}

pub(crate) fn text_name_genders(lines: &[&str]) -> HashMap<String, (char, usize)> {
    let mut stats: HashMap<String, (usize, u32, u32)> = HashMap::new();
    let mut lower: HashMap<String, usize> = HashMap::new();
    for l in lines {
        let (mut f, mut m) = (0u32, 0u32);
        let mut caps: HashSet<String> = HashSet::new();
        let mut start = true;
        let mut word = String::new();
        for c in l.chars().chain(std::iter::once(' ')) {
            if c.is_ascii_alphabetic() {
                word.push(c);
                continue;
            }
            if !word.is_empty() {
                match word.to_ascii_lowercase().as_str() {
                    "she" | "her" | "hers" | "herself" => f += 1,
                    "he" | "him" | "his" | "himself" => m += 1,
                    _ => {}
                }
                let mut cs = word.chars();
                if word.len() >= 3 && cs.next().is_some_and(|c| c.is_ascii_uppercase()) && cs.all(|c| c.is_ascii_lowercase()) {
                    if !start {
                        caps.insert(word.to_ascii_lowercase());
                    }
                } else if word.chars().all(|c| c.is_ascii_lowercase()) {
                    *lower.entry(word.clone()).or_default() += 1;
                }
                start = false;
                word.clear();
            }
            if matches!(c, '.' | '!' | '?' | '…' | '"' | '(' | '\n' | ':' | '“') {
                start = true;
            }
        }
        for c in caps {
            let e = stats.entry(c).or_default();
            e.0 += 1;
            e.1 += f;
            e.2 += m;
        }
    }
    stats
        .into_iter()
        .filter(|(name, s)| s.0 >= 3 && lower.get(name).copied().unwrap_or(0) * 3 < s.0)
        .filter_map(|(name, (n, f, m))| {
            if f >= 2 && f >= m * 2 {
                Some((name, ('F', n)))
            } else if m >= 2 && m >= f * 2 {
                Some((name, ('M', n)))
            } else {
                match speaker_gender(&name) {
                    g @ ('F' | 'M') => Some((name, (g, n))),
                    _ => None,
                }
            }
        })
        .collect()
}

pub(crate) fn main_pair<'a>(people: impl Iterator<Item = (&'a str, char, usize)>) -> Option<(String, String)> {
    let mut best: HashMap<char, (&str, usize)> = HashMap::new();
    for (name, g, n) in people {
        let e = best.entry(g).or_insert((name, 0));
        if n > e.1 {
            *e = (name, n);
        }
    }
    Some((best.get(&'F')?.0.to_string(), best.get(&'M')?.0.to_string()))
}

pub(crate) fn text_line_genders<'a>(lines: &[&'a str], unknown: impl Fn(&str) -> bool, her: &str, him: &str) -> HashMap<&'a str, char> {
    let mut owned: HashMap<String, (u32, u32)> = HashMap::new();
    for l in lines {
        let w = en_words(l);
        for (i, x) in w.iter().enumerate() {
            let owner = if x == &format!("{her}'s") || (x == "her" && w[..i].iter().any(|y| y == her)) {
                Some(true)
            } else if x == &format!("{him}'s") || (x == "his" && w[..i].iter().any(|y| y == him)) {
                Some(false)
            } else {
                None
            };
            if let (Some(fem), Some(noun)) = (owner, w.get(i + 1)) {
                let e = owned.entry(bare_noun(noun)).or_default();
                if fem {
                    e.0 += 1;
                } else {
                    e.1 += 1;
                }
            }
        }
    }
    let mut out = HashMap::new();
    for &l in lines {
        if !unknown(l) {
            continue;
        }
        let w = en_words(l);
        let has = |n: &str| w.iter().any(|x| x == n || x == &format!("{n}'s"));
        let mut g = match (has(her), has(him)) {
            (true, false) => Some('M'),
            (false, true) => Some('F'),
            _ => None,
        };
        if g.is_none() {
            for (i, x) in w.iter().enumerate() {
                if x == "my" {
                    if let Some(&(f, m)) = w.get(i + 1).and_then(|n| owned.get(&bare_noun(n))) {
                        if f > 0 && m == 0 {
                            g = Some('F');
                        } else if m > 0 && f == 0 {
                            g = Some('M');
                        }
                    }
                }
            }
        }
        if let Some(g) = g {
            out.insert(l, g);
        }
    }
    out
}

fn renpy_text_genders(items: &[ExtractedItem], gg_map: &mut HashMap<String, char>) -> HashMap<String, char> {
    let texts: Vec<&str> = items.iter().map(|it| it.t.as_str()).collect();
    let from_text = text_name_genders(&texts);
    for it in items {
        let who = crate::translate::renpy::gender::strip_tags(&it.w).trim().to_ascii_lowercase();
        if !who.is_empty() && resolve_speaker_gender(&it.w, gg_map) == 'U' {
            if let Some(&(g, _)) = from_text.get(&who) {
                gg_map.insert(who, g);
            }
        }
    }
    for (n, &(g, _)) in &from_text {
        let dict = speaker_gender(n);
        if !gg_map.contains_key(n) && (dict == 'U' || dict == g) {
            gg_map.insert(n.clone(), g);
        }
    }
    let mut spoken: HashMap<String, (char, usize)> = HashMap::new();
    let mut unknown: HashSet<&str> = HashSet::new();
    for it in items {
        let who = crate::translate::renpy::gender::strip_tags(&it.w).trim().to_ascii_lowercase();
        if who.is_empty() {
            continue;
        }
        match resolve_speaker_gender(&it.w, gg_map) {
            g @ ('F' | 'M') => spoken.entry(who).or_insert((g, 0)).1 += 1,
            _ => {
                unknown.insert(it.t.as_str());
            }
        }
    }
    let pair = main_pair(spoken.iter().map(|(n, &(g, c))| (n.as_str(), g, c))).or_else(|| main_pair(from_text.iter().map(|(n, &(g, c))| (n.as_str(), g, c))));
    let Some((her, him)) = pair else { return HashMap::new() };
    text_line_genders(&texts, |l| unknown.contains(l), &her, &him).into_iter().map(|(l, g)| (l.to_string(), g)).collect()
}

fn plain_text_items(corpus: &[String], gg_map: &mut HashMap<String, char>) -> Vec<ExtractedItem> {
    let texts: Vec<&str> = corpus.iter().map(|s| s.as_str()).collect();
    let from_text = text_name_genders(&texts);
    for (n, &(g, _)) in &from_text {
        let dict = speaker_gender(n);
        if dict == 'U' || dict == g {
            gg_map.entry(n.clone()).or_insert(g);
        }
    }
    let title = |n: &str| {
        let mut cs = n.chars();
        cs.next().map(|c| c.to_uppercase().collect::<String>() + cs.as_str()).unwrap_or_default()
    };
    let pair = main_pair(from_text.iter().map(|(n, &(g, c))| (n.as_str(), g, c)));
    let lines = match &pair {
        Some((her, him)) => text_line_genders(&texts, |_| true, her, him),
        None => HashMap::new(),
    };
    corpus
        .iter()
        .map(|t| {
            let w = match (lines.get(t.as_str()), &pair) {
                (Some('F'), Some((her, _))) => title(her),
                (Some('M'), Some((_, him))) => title(him),
                _ => String::new(),
            };
            ExtractedItem { t: t.clone(), w, k: "say".into(), e: String::new(), c: String::new() }
        })
        .collect()
}

#[derive(Clone)]
pub(crate) struct PlainCtx {
    pub speaker: String,
    pub gender: char,
    pub listener: char,
    pub mood: LineMood,
    pub address: AddressRegister,
    pub nsfw: bool,
}

pub(crate) fn plain_contexts(
    items: &[ExtractedItem],
    game_genders: &HashMap<String, char>,
    voices: &crate::translate::renpy::voice::GameVoicesConfig,
) -> (HashMap<String, PlainCtx>, HashMap<String, crate::translate::renpy::voice::SpeakerProfile>) {
    let moods = infer_dynamic_moods(items);
    let nsfw = infer_scene_nsfw(items);
    let listeners = infer_listeners(items);
    let listener_genders = infer_listener_genders(items, &listeners, game_genders);
    let address = infer_address_registers(items, &listeners, &voices.address);
    let profiles = infer_speaker_profiles(items, &nsfw, &voices.profiles);
    let mut out: HashMap<String, PlainCtx> = HashMap::new();
    for (i, it) in items.iter().enumerate() {
        let gender = if it.w.trim().is_empty() { 'U' } else { resolve_speaker_gender(&it.w, game_genders) };
        let ctx = PlainCtx { speaker: it.w.clone(), gender, listener: listener_genders[i], mood: moods[i], address: address[i], nsfw: nsfw[i] };
        match out.get_mut(&it.t) {
            None => {
                out.insert(it.t.clone(), ctx);
            }
            Some(prev) => {
                if prev.gender != ctx.gender {
                    prev.gender = 'U';
                    prev.speaker.clear();
                }
                if prev.listener != ctx.listener {
                    prev.listener = 'U';
                }
            }
        }
    }
    (out, profiles)
}

pub(crate) fn unreal_items(texts: &crate::translate::unreal::UnrealTexts, g: &UnrealGenders) -> Vec<ExtractedItem> {
    let title = |n: &str| {
        let mut cs = n.chars();
        cs.next().map(|c| c.to_uppercase().collect::<String>() + cs.as_str()).unwrap_or_default()
    };
    texts
        .sequence()
        .into_iter()
        .map(|(t, who, scene)| {
            let w = if let Some(name) = g.key_names.get(&who) {
                title(name)
            } else {
                match (g.by_line.get(&t), &g.pair) {
                    (Some('F'), Some((her, _))) => title(her),
                    (Some('M'), Some((_, him))) => title(him),
                    _ => String::new(),
                }
            };
            ExtractedItem { t, w, k: "say".into(), e: String::new(), c: scene }
        })
        .collect()
}

pub(crate) struct UnrealGenders {
    pub by_key: HashMap<String, char>,
    pub by_line: HashMap<String, char>,
    pub names: HashMap<String, char>,
    pub key_names: HashMap<String, String>,
    pub pair: Option<(String, String)>,
}

pub(crate) fn unreal_speaker_genders(texts: &crate::translate::unreal::UnrealTexts, game_dir: &Path) -> UnrealGenders {
    let mut by_key = HashMap::new();
    let mut by_line = HashMap::new();
    let game_genders = load_game_genders(game_dir);
    let lines = texts.strings();
    let from_text = text_name_genders(&lines);
    let mut names = game_genders.clone();
    for (n, &(g, _)) in &from_text {
        names.entry(n.clone()).or_insert(g);
    }
    let empty = HashMap::new();
    let speakers = texts.speakers().unwrap_or(&empty);
    let mut key_names: HashMap<String, String> = HashMap::new();
    let mut known: HashSet<String> = from_text.keys().cloned().collect();
    for l in &lines {
        for w in l.split(|c: char| !c.is_ascii_alphabetic()) {
            let mut cs = w.chars();
            if w.len() >= 3 && cs.next().is_some_and(|c| c.is_ascii_uppercase()) && cs.all(|c| c.is_ascii_lowercase()) {
                known.insert(w.to_ascii_lowercase());
            }
        }
    }
    known.extend(game_genders.keys().filter(|k| !k.is_empty()).cloned());
    known.extend(["mom", "mother", "mama", "dad", "father", "papa", "sister", "brother"].map(String::from));
    let mut spoken: HashMap<String, (char, usize)> = HashMap::new();
    let keys: HashSet<&String> = speakers.values().flatten().collect();
    for key in keys {
        let name = if names.contains_key(key.as_str()) {
            key.clone()
        } else {
            known.iter().filter(|n| key.contains(n.as_str())).max_by_key(|n| n.len()).cloned().unwrap_or_else(|| key.clone())
        };
        let g = names.get(&name).copied().unwrap_or_else(|| resolve_speaker_gender(&name, &game_genders));
        by_key.insert(key.clone(), g);
        key_names.insert(key.clone(), name.clone());
        if matches!(g, 'F' | 'M') {
            let n = speakers.values().filter(|w| w.contains(key)).count();
            spoken.entry(name).or_insert((g, 0)).1 += n;
        }
    }
    for (line, who) in speakers {
        let gs: HashSet<char> = who.iter().map(|w| by_key.get(w).copied().unwrap_or('U')).collect();
        if gs.len() == 1 {
            if let Some(&g) = gs.iter().next().filter(|g| matches!(g, 'F' | 'M')) {
                by_line.insert(line.clone(), g);
            }
        }
    }
    let pair = main_pair(spoken.iter().map(|(n, &(g, c))| (n.as_str(), g, c))).or_else(|| main_pair(from_text.iter().map(|(n, &(g, c))| (n.as_str(), g, c))));
    if let Some((her, him)) = &pair {
        for (l, g) in text_line_genders(&lines, |l| !speakers.contains_key(l), her, him) {
            by_line.insert(l.to_string(), g);
        }
    }
    UnrealGenders { by_key, by_line, names, key_names, pair }
}

pub(crate) fn unreal_adjust_gender(g: &UnrealGenders, ctx: &HashMap<String, PlainCtx>, orig: &str, ru: &str, who: &str) -> String {
    let mut ru = fix_named_third_person_gender(orig, ru, &g.names);
    let c = ctx.get(orig);
    let speaker = g.by_key.get(who).copied().filter(|x| matches!(x, 'F' | 'M')).or_else(|| c.map(|c| c.gender));
    if let Some(x @ ('F' | 'M')) = speaker {
        ru = apply_first_person_gender(&ru, x == 'F');
    }
    if let Some(l @ ('F' | 'M')) = c.map(|c| c.listener) {
        ru = fix_listener_gender(orig, &ru, l);
    }
    ru
}

pub(crate) fn resolve_speaker_gender(who: &str, game_genders: &HashMap<String, char>) -> char {
    // Имя бывает в тегах: «{b}Zima{/b}».
    let bare = crate::translate::renpy::gender::strip_tags(who);
    let trimmed = bare.trim();
    if trimmed.is_empty() {
        // Меню, подсказки и мысли без имени — от лица героя.
        return game_genders.get("").copied().unwrap_or('U');
    }
    let low = trimmed.to_ascii_lowercase();
    if let Some(&g) = game_genders.get(&low) {
        return g;
    }
    if low == "your thoughts" || low == "thoughts" || low == "mc" {
        return 'M';
    }
    match speaker_gender(trimmed) {
        'U' if matches!(low.as_str(), "n" | "narrator") => game_genders.get("").copied().unwrap_or('U'),
        g => g,
    }
}

fn fix_named_third_person_gender(orig: &str, text: &str, game_genders: &HashMap<String, char>) -> String {
    if game_genders.is_empty() {
        return text.to_string();
    }
    let dict = names_dict();
    let mut out = text.to_string();
    for (k, &g) in game_genders {
        if g != 'F' && g != 'M' {
            continue;
        }
        let mut ru_name: Option<String> = None;
        if k.chars().any(is_cyrillic_char) {
            let mut chs = k.chars();
            if let Some(first) = chs.next() {
                ru_name = Some(format!("{}{}", first.to_uppercase(), chs.as_str()));
            }
        } else {
            let mut chs = k.chars();
            if let Some(first) = chs.next() {
                let key = format!("{}{}", first.to_ascii_uppercase(), chs.as_str());
                if let Some(&(ru, _)) = dict.get(key.as_str()) {
                    ru_name = Some(ru.to_string());
                } else {
                    ru_name = crate::translate::renpy::gender::sounds_like(&key);
                }
            }
        }
        if let Some(rn) = ru_name {
            if g == 'F' {
                out = keep_female_name_ru(&out, &rn);
                out = crate::translate::renpy::gender::said_by_name(&out, &rn);
                out = crate::translate::renpy::gender::named_subject(orig, &out, k, &rn);
            }
            if out.contains(&rn) && !crate::translate::renpy::gender::name_is_not_subject(&out, &rn) {
                out = adjust_pronoun_clauses(&out, &[rn.as_str()], g == 'F');
            }
        }
    }
    out
}

fn keep_female_name_ru(text: &str, name: &str) -> String {
    let (stem, endings): (&str, &[&str]) = match name.strip_suffix('й') {
        Some(stem) => (stem, &["я", "ю", "ем", "е"]),
        None if name.ends_with(['б', 'в', 'г', 'д', 'ж', 'з', 'к', 'л', 'м', 'н', 'п', 'р', 'с', 'т', 'ф', 'х', 'ц', 'ч', 'ш', 'щ']) => (name, &["ом", "ым"]),
        None => return text.to_string(),
    };
    if !text.contains(stem) {
        return text.to_string();
    }
    crate::translate::renpy::gender::split(text)
        .into_iter()
        .map(|(tok, _)| match tok.strip_prefix(stem) {
            Some(end) if endings.contains(&end) => name.to_string(),
            _ => tok,
        })
        .collect()
}

fn feminine_label(ru: &str) -> Option<String> {
    const ROLES: &[(&str, &str)] = &[
        ("житель", "жительница"), ("незнакомец", "незнакомка"), ("торговец", "торговка"), ("крестьянин", "крестьянка"),
        ("горожанин", "горожанка"), ("гражданин", "гражданка"), ("ученик", "ученица"), ("учитель", "учительница"),
        ("работник", "работница"), ("слуга", "служанка"), ("зритель", "зрительница"), ("посетитель", "посетительница"),
        ("продавец", "продавщица"), ("монах", "монахиня"), ("наёмник", "наёмница"), ("разбойник", "разбойница"),
    ];
    let mut words: Vec<String> = ru.split(' ').map(str::to_string).collect();
    let at = words.iter().position(|w| ROLES.iter().any(|r| r.0 == w.to_lowercase()))?;
    let role = ROLES.iter().find(|r| r.0 == words[at].to_lowercase())?;
    words[at] = match_case(&words[at], role.1);
    for word in words.iter_mut().take(at) {
        if let Some(fem) = crate::translate::renpy::gender::fem_full(&word.to_lowercase()) {
            *word = match_case(word, &fem);
        }
    }
    Some(words.join(" "))
}

pub(crate) fn speaker_gender(who: &str) -> char {
    let folded = fold_latin(who.trim());
    let w = folded.as_str();
    if w.is_empty() {
        return 'U';
    }
    let low = w.to_ascii_lowercase();
    for tok in low.split(|c: char| !c.is_ascii_alphabetic()).filter(|s| !s.is_empty()) {
        match tok {
            "mom" | "mother" | "mama" | "stepmom" | "stepmother" | "aunt" | "auntie" | "sister"
            | "stepsis" | "stepsister" | "sis" | "girl" | "woman" | "lady" | "miss" | "mrs" | "ms"
            | "queen" | "princess" | "mistress" | "goddess" | "wife" | "girlfriend" | "gf"
            | "daughter" | "grandma" | "nurse" | "maid" | "waitress" | "actress" | "female"
            | "milf" | "landlady" | "niece" | "widow" | "bride" | "witch" | "succubus"
            | "stripper" | "hooker" | "cheerleader" | "babysitter" | "nanny" | "hostess" | "nun"
            | "priestess" | "sorceress" | "empress" | "duchess" | "countess" | "cowgirl"
            | "schoolgirl" | "catgirl" | "bunnygirl" | "elfgirl" | "heroine" | "demoness"
            | "vampiress" | "elfess" | "foxgirl" | "wolfgirl" | "doggirl" | "dragongirl"
            | "slimegirl" | "monstergirl" | "valkyrie" | "mermaid" | "dryad" | "harpy" | "lamia" => {
                return 'F';
            }
            "dad" | "father" | "papa" | "stepdad" | "uncle" | "brother" | "stepbro"
            | "stepbrother" | "bro" | "boy" | "man" | "guy" | "dude" | "mr" | "sir" | "lord"
            | "king" | "prince" | "master" | "husband" | "boyfriend" | "bf" | "son"
            | "grandpa" | "male" | "schoolboy" | "catboy" | "dogboy" | "wolfboy" | "foxboy"
            | "bunnyboy" | "incubus" | "beastman" => {
                return 'M';
            }
            _ => {}
        }
    }
    let dict = names_dict();
    for tok in w.split(|c: char| !c.is_ascii_alphabetic()).filter(|s| s.len() >= 2) {
        let mut chs = tok.chars();
        if let Some(first) = chs.next() {
            let key = format!("{}{}", first.to_ascii_uppercase(), chs.as_str().to_ascii_lowercase());
            if let Some(&(_, g)) = dict.get(key.as_str()) {
                if g != 'U' {
                    return g;
                }
            }
        }
    }
    // Нет в основном словаре — смотрим большую базу, но только первое слово: «Mayor Molina» — фамилия, не имя.
    // Имя, которое бывает обоих полов, не решает.
    const NEUTRAL_TITLES: &[&str] = &[
        "dr", "doctor", "prof", "professor", "officer", "captain", "capt", "lt", "lieutenant",
        "sgt", "sergeant", "major", "mayor", "agent", "detective", "inspector", "instructor",
        "coach", "chief", "boss", "general", "colonel", "admiral", "commander", "the", "little",
        "young", "old",
    ];
    let big = name_gender_big();
    for tok in w
        .split(|c: char| !c.is_ascii_alphabetic())
        .filter(|s| !s.is_empty() && !NEUTRAL_TITLES.contains(&s.to_ascii_lowercase().as_str()))
        .take(1)
        .filter(|s| s.len() >= 2)
    {
        let mut chs = tok.chars();
        if let Some(first) = chs.next() {
            let key = format!("{}{}", first.to_ascii_uppercase(), chs.as_str().to_ascii_lowercase());
            if let Some(&g) = big.get(key.as_str()) {
                if g != 'U' {
                    return g;
                }
            }
        }
    }
    'U'
}

pub(crate) fn adjust_short_pred_gender_ru(word: &str, female: bool) -> Option<String> {
    let low = word.to_lowercase();
    const SHORT_PRED: &[(&str, &str)] = &[
        ("готов", "готова"), ("рад", "рада"), ("должен", "должна"),
        ("уверен", "уверена"), ("согласен", "согласна"), ("виноват", "виновата"),
        ("прав", "права"), ("свободен", "свободна"), ("занят", "занята"),
        ("счастлив", "счастлива"), ("голоден", "голодна"), ("болен", "больна"),
        ("жив", "жива"), ("зол", "зла"), ("сыт", "сыта"),
        ("удивлён", "удивлена"), ("удивлен", "удивлена"),
        ("смущён", "смущена"), ("смущен", "смущена"),
        ("влюблён", "влюблена"), ("влюблен", "влюблена"),
        ("возбуждён", "возбуждена"), ("возбужден", "возбуждена"),
        ("разозлён", "разозлена"), ("разозлен", "разозлена"),
        ("взбешён", "взбешена"), ("взбешен", "взбешена"),
        ("расстроен", "расстроена"),
        ("оскорблён", "оскорблена"), ("оскорблен", "оскорблена"),
        ("поражён", "поражена"), ("поражен", "поражена"),
        ("потрясён", "потрясена"), ("потрясен", "потрясена"),
        ("напряжён", "напряжена"), ("напряжен", "напряжена"),
        ("испуган", "испугана"), ("напуган", "напугана"),
        ("взволнован", "взволнована"), ("растерян", "растеряна"),
        ("озадачен", "озадачена"), ("обеспокоен", "обеспокоена"),
        ("утомлён", "утомлена"), ("утомлен", "утомлена"),
        ("измотан", "измотана"), ("пьян", "пьяна"),
        ("обижен", "обижена"), ("разочарован", "разочарована"),
        ("заинтересован", "заинтересована"), ("благодарен", "благодарна"),
        ("серьёзен", "серьёзна"), ("серьезен", "серьёзна"),
        ("красив", "красива"), ("спокоен", "спокойна"),
        ("одинок", "одинока"), ("доволен", "довольна"), ("недоволен", "недовольна"),
        ("нужен", "нужна"), ("похож", "похожа"),
        ("склонен", "склонна"), ("способен", "способна"), ("достоин", "достойна"),
        ("знаком", "знакома"), ("незнаком", "незнакома"),
        ("связан", "связана"), ("одет", "одета"), ("раздет", "раздета"),
        ("великолепен", "великолепна"), ("прекрасен", "прекрасна"), ("чудесен", "чудесна"),
        ("восхитителен", "восхитительна"), ("очарователен", "очаровательна"),
        ("привлекателен", "привлекательна"), ("удивителен", "удивительна"),
        ("замечателен", "замечательна"), ("идеален", "идеальна"), ("безупречен", "безупречна"),
        ("неотразим", "неотразима"), ("уникален", "уникальна"), ("талантлив", "талантлива"),
        ("ужасен", "ужасна"), ("отвратителен", "отвратительна"), ("жалок", "жалка"),
        ("мил", "мила"), ("дорог", "дорога"), ("близок", "близка"),
        ("верен", "верна"), ("неверен", "неверна"), ("любопытен", "любопытна"),
        ("общителен", "общительна"), ("волен", "вольна"),
        ("тупой", "тупая"), ("глупый", "глупая"), ("такой", "такая"),
        ("лучший", "лучшая"), ("первый", "первая"), ("первым", "первой"),
        ("один", "одна"), ("пьяный", "пьяная"), ("сильный", "сильная"),
        ("слабый", "слабая"), ("злой", "злая"), ("добрый", "добрая"),
        ("милый", "милая"), ("красивый", "красивая"), ("усталый", "усталая"),
        ("взрослый", "взрослая"), ("мёртвый", "мёртвая"), ("мертвый", "мёртвая"),
        ("живой", "живая"), ("счастливый", "счастливая"), ("одинокий", "одинокая"),
        ("грустный", "грустная"), ("свободный", "свободная"),
        ("серьёзный", "серьёзная"), ("серьезный", "серьёзная"),
        ("честный", "честная"), ("плохой", "плохая"), ("хороший", "хорошая"),
        ("мокрый", "мокрая"), ("мокр", "мокра"), ("голый", "голая"), ("гол", "гола"),
        ("обнажён", "обнажена"), ("обнажен", "обнажена"),
        ("развращён", "развращена"), ("развращен", "развращена"),
        ("развратный", "развратная"), ("похотливый", "похотливая"), ("похотлив", "похотлива"),
        ("страстный", "страстная"), ("страстен", "страстна"),
        ("нежный", "нежная"), ("нежен", "нежна"), ("горячий", "горячая"), ("горяч", "горяча"),
        ("влажный", "влажная"), ("влажен", "влажна"), ("сладкий", "сладкая"), ("сладок", "сладка"),
        ("послушный", "послушная"), ("послушен", "послушна"),
        ("непослушный", "непослушная"), ("непослушен", "непослушна"),
        ("покорный", "покорная"), ("покорен", "покорна"),
        ("удовлетворён", "удовлетворена"), ("удовлетворен", "удовлетворена"),
        ("неудовлетворён", "неудовлетворена"), ("неудовлетворен", "неудовлетворена"),
        ("испорчен", "испорчена"), ("испорченный", "испорченная"),
        ("сломлен", "сломлена"), ("унижен", "унижена"), ("привязан", "привязана"),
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
        ("дерзкий", "дерзкая"), ("наглый", "наглая"), ("нагл", "нагла"),
        ("скромный", "скромная"), ("скромен", "скромна"),
        ("робкий", "робкая"), ("робок", "робка"), ("игривый", "игривая"), ("игрив", "игрива"),
        ("ласковый", "ласковая"), ("грубый", "грубая"), ("жёсткий", "жёсткая"), ("жесткий", "жесткая"),
        ("невинный", "невинная"), ("опытный", "опытная"), ("неопытный", "неопытная"),
        ("потный", "потная"), ("сонный", "сонная"), ("уставший", "уставшая"),
        ("здоровый", "здоровая"), ("здоров", "здорова"), ("невредим", "невредима"),
        ("натурал", "натуралка"), ("бисексуал", "бисексуалка"),
        ("гомосексуал", "гомосексуалка"), ("асексуал", "асексуалка"),
        ("пансексуал", "пансексуалка"), ("дебил", "дебилка"), ("нахал", "нахалка"),
        ("профессионал", "профессионалка"),
    ];
    for &(m, f) in SHORT_PRED {
        if female && low == m {
            return Some(match_case(word, f));
        }
        if !female && low == f {
            return Some(match_case(word, m));
        }
    }
    None
}

pub(crate) fn adjust_past_verb_gender_ru(word: &str, female: bool) -> Option<String> {
    if let Some(hit) = adjust_short_pred_gender_ru(word, female) {
        return Some(hit);
    }
    let low = word.to_lowercase();
    const IRREG: &[(&str, &str)] = &[
        ("был", "была"), ("дал", "дала"), ("сел", "села"), ("жил", "жила"),
        ("пил", "пила"), ("пел", "пела"), ("ел", "ела"), ("лёг", "легла"), ("лег", "легла"),
        ("прилёг", "прилегла"), ("прилег", "прилегла"),
        ("шёл", "шла"), ("шел", "шла"), ("нёс", "несла"), ("нес", "несла"),
        ("вёл", "вела"), ("вел", "вела"), ("мог", "могла"), ("смог", "смогла"), ("помог", "помогла"),
        ("пошёл", "пошла"), ("пошел", "пошла"),
        ("пришёл", "пришла"), ("пришел", "пришла"),
        ("ушёл", "ушла"), ("ушел", "ушла"),
        ("нашёл", "нашла"), ("нашел", "нашла"),
        ("прошёл", "прошла"), ("прошел", "прошла"),
        ("зашёл", "зашла"), ("зашел", "зашла"),
        ("дошёл", "дошла"), ("дошел", "дошла"),
        ("вышел", "вышла"), ("вошёл", "вошла"), ("вошел", "вошла"),
        ("сошёл", "сошла"), ("сошел", "сошла"), ("обошёл", "обошла"), ("обошел", "обошла"),
        ("отошёл", "отошла"), ("отошел", "отошла"), ("подошёл", "подошла"), ("подошел", "подошла"),
        ("перешёл", "перешла"), ("перешел", "перешла"),
        ("разошёлся", "разошлась"), ("разошелся", "разошлась"),
        ("сошёлся", "сошлась"), ("сошелся", "сошлась"),
        ("предпочёл", "предпочла"), ("предпочел", "предпочла"),
        ("прочёл", "прочла"), ("прочел", "прочла"),
        ("сочёл", "сочла"), ("сочел", "сочла"),
        ("учёл", "учла"), ("учел", "учла"),
        ("принёс", "принесла"), ("принес", "принесла"),
        ("унёс", "унесла"), ("унес", "унесла"),
        ("спас", "спасла"), ("ошибся", "ошиблась"),
        ("привык", "привыкла"), ("исчез", "исчезла"),
        ("замёрз", "замёрзла"), ("замерз", "замерзла"),
        ("умер", "умерла"), ("проклял", "прокляла"),
        ("залез", "залезла"), ("вылез", "вылезла"), ("слез", "слезла"), ("влез", "влезла"),
        ("ёбся", "еблась"), ("ебся", "еблась"),
        ("трахнул", "трахнула"), ("отъебал", "отъебала"), ("отъебался", "отъебалась"),
        ("выебал", "выебала"), ("выебался", "выебалась"),
        ("заебал", "заебала"), ("заебался", "заебалась"),
        ("наебался", "наебалась"), ("приебался", "приебалась"),
        ("кончил", "кончила"), ("отсосал", "отсосала"),
        ("кринжанул", "кринжанула"), ("заигнорил", "заигнорила"),
        ("охуел", "охуела"), ("ахуел", "ахуела"), ("прихуел", "прихуела"),
        ("разъебал", "разъебала"), ("угарнул", "угарнула"),
        ("рофлил", "рофлила"), ("чиллил", "чиллила"), ("флексил", "флексила"),
        ("симпил", "симпила"), ("заскамил", "заскамила"),
        ("слился", "слилась"), ("сгорел", "сгорела"),
        ("блядский", "блядская"),
        ("кончал", "кончала"), ("мастурбировал", "мастурбировала"),
        ("дрочил", "дрочила"), ("подрочил", "подрочила"),
        ("отлизал", "отлизала"), ("трахался", "трахалась"), ("разделся", "разделась"),
        ("завёл", "завела"), ("завел", "завела"), ("завёлся", "завелась"), ("завелся", "завелась"),
        ("довёл", "довела"), ("довел", "довела"), ("привёл", "привела"), ("привел", "привела"),
        ("провёл", "провела"), ("провел", "провела"), ("увёл", "увела"), ("увел", "увела"),
        ("подвёл", "подвела"), ("подвел", "подвела"), ("отвёл", "отвела"), ("отвел", "отвела"),
        ("развёл", "развела"), ("развел", "развела"), ("свёл", "свела"), ("свел", "свела"),
        ("вывел", "вывела"),
        ("тёк", "текла"), ("тек", "текла"), ("потёк", "потекла"), ("потек", "потекла"),
        ("истёк", "истекла"), ("истек", "истекла"),
        ("промок", "промокла"), ("намок", "намокла"), ("размок", "размокла"),
        ("проник", "проникла"), ("приник", "приникла"), ("возник", "возникла"), ("поник", "поникла"),
        ("достиг", "достигла"), ("настиг", "настигла"), ("постиг", "постигла"),
        ("увлёкся", "увлеклась"), ("увлекся", "увлеклась"),
        ("отвлёкся", "отвлеклась"), ("отвлекся", "отвлеклась"),
        ("привлёк", "привлекла"), ("привлек", "привлекла"),
        ("развлёкся", "развлеклась"), ("развлекся", "развлеклась"),
        ("обжёг", "обожгла"), ("обжег", "обожгла"), ("обжёгся", "обожглась"), ("обжегся", "обожглась"),
        ("сжёг", "сожгла"), ("сжег", "сожгла"), ("поджёг", "подожгла"), ("поджег", "подожгла"),
        ("разжёг", "разожгла"), ("разжег", "разожгла"),
        ("разлёгся", "разлеглась"), ("разлегся", "разлеглась"),
        ("улёгся", "улеглась"), ("улегся", "улеглась"), ("залёг", "залегла"), ("залег", "залегла"),
        ("тёр", "тёрла"), ("тер", "терла"), ("тёрся", "тёрлась"), ("терся", "терлась"),
        ("притёрся", "притёрлась"), ("потёрся", "потёрлась"),
        ("вытер", "вытерла"), ("стёр", "стёрла"), ("стер", "стерла"),
        ("растёр", "растёрла"), ("растер", "растерла"),
        ("запер", "заперла"), ("заперся", "заперлась"), ("отпер", "отперла"),
        ("упёрся", "упёрлась"), ("уперся", "уперлась"), ("замёр", "замерла"), ("замер", "замерла"),
        ("внёс", "внесла"), ("внес", "внесла"), ("ввёл", "ввела"), ("ввел", "ввела"),
        ("привёз", "привезла"), ("привез", "привезла"), ("отвёз", "отвезла"), ("отвез", "отвезла"),
        ("довёз", "довезла"), ("довез", "довезла"), ("зажёг", "зажгла"), ("зажег", "зажгла"),
        ("вынес", "вынесла"), ("перенёс", "перенесла"), ("перенес", "перенесла"),
        ("отнёс", "отнесла"), ("отнес", "отнесла"), ("отнёсся", "отнеслась"), ("отнесся", "отнеслась"),
        ("занёс", "занесла"), ("занес", "занесла"), ("понёс", "понесла"), ("понес", "понесла"),
        ("снёс", "снесла"), ("снес", "снесла"),
        ("тряс", "трясла"), ("трясся", "тряслась"), ("потряс", "потрясла"),
        ("полз", "ползла"), ("дополз", "доползла"), ("приполз", "приползла"),
        ("уполз", "уползла"), ("подполз", "подползла"), ("грыз", "грызла"),
        ("рос", "росла"), ("вырос", "выросла"), ("подрос", "подросла"),
        ("отвык", "отвыкла"), ("умолк", "умолкла"), ("замолк", "замолкла"),
        ("притих", "притихла"), ("затих", "затихла"), ("утих", "утихла"),
        ("высох", "высохла"), ("пересох", "пересохла"), ("опух", "опухла"),
        ("ослаб", "ослабла"), ("окреп", "окрепла"), ("ослеп", "ослепла"),
        ("осип", "осипла"), ("охрип", "охрипла"), ("погиб", "погибла"),
        ("прилип", "прилипла"), ("залип", "залипла"), ("влип", "влипла"),
        ("спасся", "спаслась"), ("ушибся", "ушиблась"), ("сдох", "сдохла"),
        ("начал", "начала"), ("съел", "съела"), ("поел", "поела"), ("доел", "доела"),
        ("наелся", "наелась"), ("объелся", "объелась"),
    ];
    for &(m, f) in IRREG {
        if female && low == m {
            return Some(match_case(word, f));
        }
        if !female && low == f {
            return Some(match_case(word, m));
        }
    }
    const NOUN_STOP_M: &[&str] = &[
        "стол", "стул", "пол", "зал", "бал", "вал", "мел", "цел", "мил", "пыл", "тыл",
        "гол", "кол", "мол", "вол", "дол", "гул", "мул", "аул", "узел", "ангел", "дятел",
        "орёл", "орел", "козёл", "козел", "осёл", "осел", "пепел", "факел", "сигнал",
        "финал", "канал", "журнал", "скандал", "кристалл", "металл", "генерал", "адмирал",
        "материал", "сериал", "идеал", "оригинал", "глагол", "символ", "протокол",
        "футбол", "караул", "титул", "консул", "вокзал", "подвал", "провал", "привал",
        "штурвал", "интервал", "фестиваль", "ритуал", "портал", "квартал", "капитал",
        "потенциал", "персонал", "арсенал", "трибунал", "терминал", "филиал",
        "натурал", "бисексуал", "гомосексуал", "асексуал", "пансексуал", "транссексуал",
        "метросексуал", "интеллектуал", "профессионал", "маргинал", "неформал", "либерал",
        "радикал", "вандал", "каннибал", "вассал", "феодал", "амбал", "нахал", "дебил",
        "идол", "дьявол", "маршал", "капрал", "кардинал", "оракул", "бокал", "кинжал",
        "прикол", "укол", "раскол", "предел", "беспредел", "отдел", "раздел", "удел",
        "прицел", "ствол", "чехол", "посол", "умысел", "вымысел", "замысел", "котёл", "котел",
    ];
    const NOUN_STOP_F: &[&str] = &[
        "школа", "сила", "пила", "скала", "стрела", "пчела", "игла", "метла", "смола",
        "акула", "формула", "молекула", "капсула", "гранула", "дела", "тела", "вилла",
        "горилла", "могила", "текила", "перила", "чернила", "правила", "крыла", "зола",
        "пола", "кола", "юла", "тула", "дула", "начала", "сначала", "мала", "цела", "мила",
    ];
    let char_len = low.chars().count();
    if female {
        if NOUN_STOP_M.contains(&low.as_str()) {
            return None;
        }
        if char_len >= 5 && low.ends_with("лся") {
            let stem = &low[..low.len() - "лся".len()];
            return Some(match_case(word, &format!("{stem}лась")));
        }
        if char_len >= 4
            && (low.ends_with("ал")
                || low.ends_with("ял")
                || low.ends_with("ил")
                || low.ends_with("ел")
                || low.ends_with("ол")
                || low.ends_with("ул")
                || low.ends_with("ыл"))
        {
            return Some(match_case(word, &format!("{low}а")));
        }
    } else {
        if NOUN_STOP_F.contains(&low.as_str()) || low.strip_suffix('а').is_some_and(|s| s.ends_with("зал") && s != "сказал" && !s.ends_with("казал") && !s.ends_with("вязал") && !s.ends_with("резал") && !s.ends_with("лизал") && !s.ends_with("мазал") || NOUN_STOP_M.contains(&s)) {
            return None;
        }
        if char_len >= 6 && low.ends_with("лась") {
            let stem = &low[..low.len() - "лась".len()];
            return Some(match_case(word, &format!("{stem}лся")));
        }
        if char_len >= 5
            && (low.ends_with("ала")
                || low.ends_with("яла")
                || low.ends_with("ила")
                || low.ends_with("ела")
                || low.ends_with("ола")
                || low.ends_with("ула")
                || low.ends_with("ыла"))
        {
            let stem = &low[..low.len() - "а".len()];
            return Some(match_case(word, stem));
        }
    }
    None
}

pub(crate) fn is_past_verb_only_ru(word: &str, female: bool) -> bool {
    let low = word.to_lowercase();
    if low.contains('-') {
        return false;
    }
    if adjust_short_pred_gender_ru(word, female).is_some() {
        return false;
    }
    adjust_past_verb_gender_ru(word, female).is_some()
}

fn has_clause_break_punct(s: &str) -> bool {
    let chars: Vec<char> = s.chars().collect();
    for (idx, &c) in chars.iter().enumerate() {
        if matches!(c, ',' | '!' | '?' | ';' | ':' | '—' | '\n') {
            return true;
        }
        if c == '.' {
            let prev_dot = idx > 0 && chars[idx - 1] == '.';
            let next_dot = idx + 1 < chars.len() && chars[idx + 1] == '.';
            if !prev_dot && !next_dot {
                return true;
            }
        }
    }
    false
}

fn adjust_pronoun_clauses(text: &str, pronouns: &[&str], female: bool) -> String {
    const BRIDGE: &[&str] = &[
        "бы", "же", "ведь", "уже", "ещё", "еще", "тоже", "даже", "просто", "так",
        "всё", "все", "никогда", "всегда", "только", "не", "ни", "себя", "тебя",
        "тебе", "меня", "мне", "его", "её", "ее", "их", "ему", "ей", "им", "тут",
        "здесь", "там", "почти", "чуть", "прямо", "реально", "правда", "точно",
        "лично", "сразу", "давно", "опять", "снова",
        "вдруг", "внезапно", "действительно", "серьёзно", "серьезно", "буквально",
        "совсем", "совершенно", "абсолютно", "полностью", "целиком",
        "очень", "сильно", "слабо", "немного", "немножко", "чуток", "слегка", "едва", "еле",
        "слишком", "довольно", "весьма", "крайне", "жутко", "ужасно", "страшно",
        "безумно", "дико", "чертовски", "чёртовски",
        "явно", "очевидно", "наверняка", "наверное", "наверно", "видимо", "вроде",
        "будто", "словно", "якобы",
        "быстро", "медленно", "тихо", "громко", "резко", "долго", "недавно", "наконец", "впервые",
        "постоянно", "часто", "редко", "обычно", "иногда", "раньше", "потом", "теперь",
        "сейчас", "сегодня", "вчера", "утром", "днём", "днем", "вечером", "ночью",
        "случайно", "нарочно", "специально", "спокойно", "уверенно", "честно",
        "откровенно", "искренне", "напрасно", "зря",
        "вообще", "вовсе", "ничуть", "отнюдь", "именно", "лишь", "хоть", "уж", "разве", "неужели",
        "туда", "сюда", "домой", "дома", "назад", "вперёд", "вперед", "вниз", "вверх",
        "внутрь", "наружу", "вокруг", "рядом", "вместе",
        "почему", "зачем", "куда", "откуда", "где", "когда", "как", "что", "чего",
        "то", "нибудь", "либо", "таки", "ли", "ль",
        "больше", "меньше", "лучше", "хуже", "скорее", "позже", "более", "менее", "легко", "разу",
        "нам", "нас", "вам", "вас", "собой", "мной", "тобой", "ним", "ней", "ними",
        "это", "этого", "этому", "этим", "того", "тому", "тем",
        "всего", "всему", "всем", "ничего", "ничему", "ничем",
        "по", "настоящему", "впритык",
        "об", "о", "этом", "много", "мало", "хорошо", "плохо", "тайно", "несколько", "дней",
        "также", "изначально", "какое", "предварительно", "одновременно", "особо", "и", "остро", "сначала",
    ];
    let mut tokens: Vec<(String, bool)> = Vec::new();
    let mut cur = String::new();
    let mut cur_cyr = false;
    for ch in text.chars() {
        let is_c = is_cyrillic_char(ch);
        if cur.is_empty() {
            cur.push(ch);
            cur_cyr = is_c;
        } else if is_c == cur_cyr {
            cur.push(ch);
        } else {
            tokens.push((std::mem::take(&mut cur), cur_cyr));
            cur.push(ch);
            cur_cyr = is_c;
        }
    }
    if !cur.is_empty() {
        tokens.push((cur, cur_cyr));
    }
    let n = tokens.len();
    let mut i = 0;
    while i < n {
        if tokens[i].1 && pronouns.contains(&tokens[i].0.as_str()) {
            let mut j = i + 1;
            let mut steps = 0usize;
            while j < n && steps < 8 {
                if !tokens[j].1 {
                    if has_clause_break_punct(&tokens[j].0) {
                        break;
                    }
                    j += 1;
                    continue;
                }
                let lw = tokens[j].0.to_lowercase();
                if female && lw == "сам" {
                    tokens[j].0 = match_case(&tokens[j].0, "сама");
                    steps += 1;
                    j += 1;
                    continue;
                }
                if !female && lw == "сама" {
                    tokens[j].0 = match_case(&tokens[j].0, "сам");
                    steps += 1;
                    j += 1;
                    continue;
                }
                let is_ru_adverb = lw.chars().count() >= 5
                    && (lw.ends_with("но") || lw.ends_with("ски") || lw.ends_with("ьно"))
                    && !matches!(
                        lw.as_str(),
                        "окно" | "вино" | "кино" | "зерно" | "пятно" | "полотно" | "судно"
                    );
                if lw == "сам" || lw == "сама" || BRIDGE.contains(&lw.as_str()) || is_ru_adverb {
                    if !matches!(lw.as_str(), "то" | "нибудь" | "либо" | "таки") {
                        steps += 1;
                    }
                    j += 1;
                    continue;
                }
                if (female && lw == "такой") || (!female && lw == "такая") {
                    let mut p = j + 1;
                    while p < n && !tokens[p].1 && tokens[p].0.chars().all(|c| c == ' ') {
                        p += 1;
                    }
                    if adj_then_noun(&tokens, p) {
                        steps += 1;
                        j += 1;
                        continue;
                    }
                    let modifies_noun = p < n
                        && tokens[p].1
                        && tokens[p].0.to_lowercase() != "неряха"
                        && next_cyr_word_is_noun(&tokens[p].0);
                    if !modifies_noun {
                        tokens[j].0 = match_case(&tokens[j].0, if female { "такая" } else { "такой" });
                        steps += 1;
                        j += 1;
                        continue;
                    }
                }
                let mut matched_verb = false;
                let next_word_is_subject = |idx: usize, toks: &[(String, bool)]| -> bool {
                    let mut p = idx + 1;
                    while p < toks.len() && !toks[p].1 {
                        if has_clause_break_punct(&toks[p].0) {
                            return false;
                        }
                        p += 1;
                    }
                    if p >= toks.len() || !toks[p].1 {
                        return false;
                    }
                    let w = &toks[p].0;
                    let wlow = w.to_lowercase();
                    matches!(wlow.as_str(), "он" | "она" | "оно" | "они" | "мы" | "вы" | "ты" | "я")
                        || w.chars().next().map(|c| c.is_uppercase()).unwrap_or(false)
                };
                let is_full_adj = lw.ends_with("ый")
                    || lw.ends_with("ий")
                    || lw.ends_with("ой")
                    || lw.ends_with("ая")
                    || lw.ends_with("яя")
                    || lw == "один";
                let adj_modifies_noun = is_full_adj && {
                    let mut p = j + 1;
                    while p < n && !tokens[p].1 && tokens[p].0.chars().all(|c| c == ' ') {
                        p += 1;
                    }
                    p < n
                        && tokens[p].1
                        && tokens[p].0.to_lowercase() != "неряха"
                        && next_cyr_word_is_noun(&tokens[p].0)
                };
                if !adj_modifies_noun {
                    if let Some(adj) = adjust_past_verb_gender_ru(&tokens[j].0, female) {
                        tokens[j].0 = adj;
                        matched_verb = true;
                    } else if adjust_past_verb_gender_ru(&tokens[j].0, !female).is_some() {
                        matched_verb = true;
                    }
                }
                if matched_verb {
                    if matches!(lw.as_str(), "был" | "была" | "стал" | "стала" | "оказался" | "оказалась") {
                        let mut k = j + 1;
                        let mut psteps = 0usize;
                        while k < n && psteps < 4 {
                            if !tokens[k].1 {
                                if has_clause_break_punct(&tokens[k].0) {
                                    break;
                                }
                                k += 1;
                                continue;
                            }
                            let plw = tokens[k].0.to_lowercase();
                            if BRIDGE.contains(&plw.as_str()) {
                                psteps += 1;
                                k += 1;
                                continue;
                            }
                            if female && plw == "такой" && tokens.get(k + 2).is_some_and(|t| t.1 && t.0.to_lowercase().ends_with("ой")) {
                                break;
                            }
                            if let Some(padj) = adjust_short_pred_gender_ru(&tokens[k].0, female).filter(|_| !adj_then_noun(&tokens, k) && !(plw.ends_with("ой") && tokens.get(k + 2).is_some_and(|t| tokens[k + 1].0.trim().is_empty() && t.1 && t.0.to_lowercase().ends_with("ой")))) {
                                tokens[k].0 = padj;
                            }
                            break;
                        }
                    }
                    let mut k = j + 1;
                    while k < n && !tokens[k].1 {
                        if has_clause_break_punct(&tokens[k].0) {
                            k = n;
                            break;
                        }
                        k += 1;
                    }
                    if k < n && tokens[k].1 && tokens[k].0.to_lowercase() == "и" {
                        j = k + 1;
                        steps = steps.min(4);
                        continue;
                    }
                    let mut s_idx = j + 1;
                    let mut s_words = 0usize;
                    let mut saw_comma = false;
                    let mut saw_degree = false;
                    let mut sub_target = None;
                    while s_idx < n && s_words < 5 {
                        if !tokens[s_idx].1 {
                            let p = &tokens[s_idx].0;
                            if p.chars().any(|c| matches!(c, '!' | '?' | ';' | ':' | '—' | '\n'))
                                || (p.contains('.') && has_clause_break_punct(p))
                            {
                                break;
                            }
                            if p.contains(',') {
                                saw_comma = true;
                            }
                            s_idx += 1;
                            continue;
                        }
                        let sw = tokens[s_idx].0.to_lowercase();
                        if saw_comma && ((sw == "что" && saw_degree) || sw == "чтобы" || sw == "когда") {
                            sub_target = Some((s_idx + 1, sw == "когда"));
                            break;
                        }
                        if saw_comma {
                            break;
                        }
                        if matches!(
                            sw.as_str(),
                            "так" | "столько" | "настолько" | "слишком" | "такой" | "такая" | "такое" | "такие"
                        ) {
                            saw_degree = true;
                        }
                        s_words += 1;
                        s_idx += 1;
                    }
                    if let Some((next_j, is_kogda)) = sub_target {
                        let mut q = next_j;
                        let mut qsteps = 0usize;
                        while q < n && qsteps < 5 {
                            if !tokens[q].1 {
                                if has_clause_break_punct(&tokens[q].0) {
                                    break;
                                }
                                q += 1;
                                continue;
                            }
                            let qlw = tokens[q].0.to_lowercase();
                            if BRIDGE.contains(&qlw.as_str()) {
                                qsteps += 1;
                                q += 1;
                                continue;
                            }
                            let has_sub = next_word_is_subject(q, &tokens) || (is_kogda && {
                                let mut p = q + 1;
                                while p < n && !tokens[p].1 && tokens[p].0.chars().all(|c| c == ' ') {
                                    p += 1;
                                }
                                if p < n && tokens[p].1 {
                                    let nw = tokens[p].0.to_lowercase();
                                    let is_inf_or_prep = nw.ends_with("ть")
                                        || nw.ends_with("ться")
                                        || nw.ends_with("ти")
                                        || nw.ends_with("чь")
                                        || nw.ends_with('у')
                                        || nw.ends_with('ю')
                                        || matches!(
                                            nw.as_str(),
                                            "в" | "к" | "с" | "у" | "о" | "об" | "на" | "по" | "за" | "из" | "от" | "до" | "про" | "под" | "над" | "через" | "перед" | "его" | "её" | "ее" | "их" | "меня" | "тебя" | "себя" | "это"
                                        );
                                    !is_inf_or_prep && next_cyr_word_is_noun(&tokens[p].0)
                                } else {
                                    false
                                }
                            });
                            if !has_sub {
                                if let Some(qadj) = adjust_past_verb_gender_ru(&tokens[q].0, female) {
                                    tokens[q].0 = qadj;
                                }
                            }
                            break;
                        }
                    }
                }
                break;
            }
        }
        i += 1;
    }
    let mut out = String::with_capacity(text.len() + 16);
    for (tok, _) in tokens {
        out.push_str(&tok);
    }
    out
}

fn apply_first_person_gender(text: &str, female: bool) -> String {
    let mut out = swap_gender_pairs(text, FIRST_PERSON_PAIRS.iter().copied(), female);
    out = adjust_pronoun_clauses(&out, &["я", "Я"], female);
    if !female {
        out = masculinize_byl_instrumental(&out);
    }
    if female {
        out = feminize_byla_instrumental(&out);
        for &(m, f) in &[
            ("Я. Пришёл", "Я. Пришла"),
            ("Я. Пришел", "Я. Пришла"),
            ("Я. Сделал", "Я. Сделала"),
            ("Я. Был", "Я. Была"),
            ("Я. Понял", "Я. Поняла"),
            ("Я. Знаю", "Я. Знаю"),
        ] {
            if out.contains(m) {
                out = out.replace(m, f);
            }
        }
    }
    out
}

/// Пары «ты сделал» → «ты сделала» со словами между ними. Строятся один раз.
fn second_person_pairs() -> &'static [(String, String)] {
    static PAIRS: std::sync::OnceLock<Vec<(String, String)>> = std::sync::OnceLock::new();
    PAIRS.get_or_init(build_second_person_pairs)
}

fn build_second_person_pairs() -> Vec<(String, String)> {
    let pairs = FIRST_PERSON_PAIRS.iter().filter_map(|&(m, f)| {
        let (head, m_rest, f_rest) = if let (Some(a), Some(b)) = (m.strip_prefix("Я "), f.strip_prefix("Я ")) {
            ("Ты ", a, b)
        } else if let (Some(a), Some(b)) = (m.strip_prefix("я "), f.strip_prefix("я ")) {
            ("ты ", a, b)
        } else {
            return None;
        };
        let tail = |s: &str| s.trim_end_matches([' ', '.', ',', '!']).to_string();
        Some((format!("{head}{}", tail(m_rest)), format!("{head}{}", tail(f_rest))))
    });
    const GAP: &[&str] = &[
        "себя", "бы", "же", "ведь", "уже", "ещё", "тоже", "даже", "просто", "так", "всё", "никогда",
        "вдруг", "действительно", "совсем", "очень", "реально", "серьёзно", "правда",
    ];
    let mut owned: Vec<(String, String)> = Vec::new();
    let mut seen: HashSet<(String, String)> = HashSet::new();
    for (m, f) in pairs {
        let (head, m_rest) = m.split_at(m.find(' ').map(|i| i + 1).unwrap_or(0));
        let f_rest = &f[head.len()..];
        for gap in GAP {
            let p = (format!("{head}{gap} {m_rest}"), format!("{head}{gap} {f_rest}"));
            if seen.insert(p.clone()) {
                owned.push(p);
            }
        }
        let p = (m, f);
        if seen.insert(p.clone()) {
            owned.push(p);
        }
    }
    owned
}

fn apply_second_person_gender(text: &str, female: bool) -> String {
    let mut out = swap_gender_pairs(text, second_person_pairs().iter().map(|(a, b)| (a.as_str(), b.as_str())), female);
    out = adjust_pronoun_clauses(&out, &["ты", "Ты"], female);
    if female {
        out = feminize_ty_takoy(&out);
        out = feminize_byla_instrumental(&out);
    } else {
        out = masculinize_byl_instrumental(&out);
    }
    out
}

fn adj_then_noun(tokens: &[(String, bool)], at: usize) -> bool {
    let (Some(adj), Some(gap), Some(noun)) = (tokens.get(at), tokens.get(at + 1), tokens.get(at + 2)) else { return false };
    adj.1
        && ["ый", "ий", "ой", "ая", "яя"].iter().any(|e| adj.0.to_lowercase().ends_with(e))
        && gap.0.chars().all(|c| c == ' ')
        && noun.1
        && next_cyr_word_is_noun(&noun.0)
}

fn next_cyr_word_is_noun(rest: &str) -> bool {
    let rest = rest.trim_start_matches(' ');
    let w: String = rest.chars().take_while(|c| is_cyrillic_char(*c)).collect();
    if w.chars().count() < 2 {
        return false;
    }
    let lw = w.to_lowercase();
    if lw.ends_with("ски")
        || lw.ends_with("но")
        || lw.ends_with("ьно")
        || matches!(
            lw.as_str(),
            "очень" | "слишком" | "совсем" | "просто" | "реально" | "прямо"
                | "довольно" | "весьма" | "крайне" | "жутко" | "ужасно" | "страшно"
                | "безумно" | "дико" | "немного" | "чуть" | "почти" | "едва"
                | "такой" | "такая"
        )
    {
        return false;
    }
    const ADJ_END: &[&str] = &["ый", "ий", "ой", "ая", "яя", "ое", "ее", "ые", "ие", "ым", "им", "ую", "юю"];
    const NOT_NOUN: &[&str] = &[
        "и", "а", "но", "же", "ли", "бы", "как", "что", "чтобы", "если", "когда", "то", "так",
        "уже", "ещё", "тоже", "даже", "вообще", "сейчас", "сегодня", "тогда", "раньше", "потом",
        "после", "до", "для", "из", "без", "при", "под", "над", "через", "перед", "между", "про", "ради",
        "на", "во", "со", "от", "об", "ко", "за", "по", "не", "ни", "там", "тут", "здесь", "теперь", "всегда", "иногда", "никогда",
        "потому", "лишь", "только", "ты", "он", "мы", "вы", "сам", "сама", "порой", "редко", "часто",
    ];
    !ADJ_END.iter().any(|e| lw.ends_with(e)) && !NOT_NOUN.contains(&lw.as_str())
}

fn feminize_byla_instrumental(text: &str) -> String {
    const ADVERBS: &[&str] = &["довольно", "очень", "слишком", "совсем", "так", "реально", "ужасно", "просто", "всегда", "немного", "вполне", "настолько"];
    const MIDDLE: &[&str] = &[
        "", "не ", "никогда не ", "уже ", "всегда ", "же ", "ведь ", "тоже ", "даже ", "просто ", "так ",
        "бы ", "уже не ", "ещё не ", "же не ",
    ];
    let mut heads: Vec<String> = Vec::new();
    heads.push("была ".to_string());
    heads.push("Была ".to_string());
    heads.push("осталась ".to_string());
    heads.push("Осталась ".to_string());
    heads.push("стала ".to_string());
    heads.push("Стала ".to_string());
    for ty in ["Ты ", "ты ", "Я ", "я "] {
        for mid in MIDDLE {
            heads.push(format!("{ty}{mid}была "));
        }
    }
    let mut out = text.to_string();
    for head in heads.iter().map(|h| h.as_str()) {
        let mut res = String::with_capacity(out.len() + 8);
        let mut rest = out.as_str();
        while let Some(idx) = rest.find(head) {
            let glued_left = prev_is_letter(&res, &rest[..idx]);
            res.push_str(&rest[..idx + head.len()]);
            let mut after = &rest[idx + head.len()..];
            if glued_left {
                rest = after;
                continue;
            }
            let mut pre_orig = String::new();
            let mut pre_fem = String::new();
            loop {
                let w: String = after.chars().take_while(|c| is_cyrillic_char(*c)).collect();
                let lw = w.to_lowercase();
                let tail = &after[w.len()..];
                if !w.is_empty() && ADVERBS.contains(&lw.as_str()) && tail.starts_with(' ') {
                    pre_orig.push_str(&w);
                    pre_orig.push(' ');
                    pre_fem.push_str(&w);
                    pre_fem.push(' ');
                    after = &tail[1..];
                } else if lw == "таким" && tail.starts_with(' ') {
                    pre_orig.push_str(&w);
                    pre_orig.push(' ');
                    pre_fem.push_str(&w[..w.len() - "им".len()]);
                    pre_fem.push_str("ой ");
                    after = &tail[1..];
                } else {
                    break;
                }
            }
            let w: String = after.chars().take_while(|c| is_cyrillic_char(*c)).collect();
            let tail = &after[w.len()..];
            let fem_end = if w.chars().count() < 5 || next_cyr_word_is_noun(tail) {
                None
            } else if w.ends_with("ым") {
                Some("ой")
            } else if w.ends_with("им") {
                let stem_last = w[..w.len() - "им".len()].chars().last().unwrap_or(' ');
                Some(if matches!(stem_last, 'г' | 'к' | 'х') || matches!(w.as_str(), "одним" | "самим" | "чужим" | "большим") { "ой" } else { "ей" })
            } else {
                None
            };
            if let Some(end) = fem_end {
                res.push_str(&pre_fem);
                res.push_str(&w[..w.len() - "ым".len()]);
                res.push_str(end);
                after = tail;
            } else {
                res.push_str(&pre_orig);
            }
            rest = after;
        }
        res.push_str(rest);
        out = res;
    }
    out
}

/// «Ты был такой красивой» → «Ты был таким красивым». На «-ой» кончаются и существительные («был звездой»),
/// поэтому прилагательные — только из списка.
fn masculinize_byl_instrumental(text: &str) -> String {
    const BEFORE: &[&str] = &[
        "не", "никогда", "уже", "всегда", "же", "ведь", "тоже", "даже", "просто", "так", "бы", "ещё",
    ];
    const ADVERBS: &[&str] = &[
        "довольно", "очень", "слишком", "совсем", "так", "реально", "ужасно", "просто", "всегда", "немного", "вполне", "настолько",
    ];
    const ADJ: &[&str] = &[
        "красивой", "милой", "доброй", "злой", "умной", "глупой", "смелой", "храброй", "сильной", "слабой", "грустной",
        "одинокой", "голодной", "пьяной", "трезвой", "больной", "здоровой", "наивной", "молодой", "старой", "грубой",
        "жестокой", "холодной", "нежной", "ласковой", "забавной", "смешной", "странной", "упрямой", "ленивой", "занятой",
        "честной", "верной", "осторожной", "беспечной", "спокойной", "нервной", "расстроенной", "уверенной", "испуганной",
        "маленькой", "большой", "тихой", "гордой", "щедрой", "жадной", "бедной", "богатой", "взрослой", "послушной",
        "счастливой", "ревнивой", "терпеливой", "серьёзной", "хорошей", "плохой",
    ];
    let word_at = |s: &str| -> String { s.chars().take_while(|c| is_cyrillic_char(*c)).collect() };
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(idx) = rest.find("был ") {
        let (head, after) = rest.split_at(idx + "был ".len());
        out.push_str(head);
        rest = after;
        let before = &out[..out.len() - "был ".len()];
        let clause = before.rsplit(|c: char| !(is_cyrillic_char(c) || c == ' ')).next().unwrap_or("");
        let subject = clause.split_whitespace().rev().find(|w| !BEFORE.contains(&w.to_lowercase().as_str()));
        if !(before.ends_with(' ') && subject.is_some_and(|w| matches!(w, "Ты" | "ты" | "Я" | "я"))) {
            continue;
        }
        let mut pre = String::new();
        let mut tail = after;
        loop {
            let w = word_at(tail);
            let next = &tail[w.len()..];
            if w.is_empty() || !next.starts_with(' ') {
                break;
            }
            if w == "такой" {
                pre.push_str("таким ");
            } else if ADVERBS.contains(&w.as_str()) {
                pre.push_str(&w);
                pre.push(' ');
            } else {
                break;
            }
            tail = &next[1..];
        }
        let masculine = |s: &str| -> Option<(String, usize)> {
            let w = word_at(s);
            let following = s[w.len()..].strip_prefix(' ').map(word_at).unwrap_or_default();
            // «был такой красивой женщиной»: дальше существительное, к нему и относится слово.
            let noun_follows = ["ой", "ей", "ью"].iter().any(|e| following.ends_with(e)) || next_cyr_word_is_noun(&s[w.len()..]);
            if !(ADJ.contains(&w.as_str()) || w.ends_with("вшей")) || noun_follows {
                return None;
            }
            let stem = &w[..w.len() - "ой".len()];
            let hard = w.ends_with("ой") && !stem.ends_with(['г', 'к', 'х', 'ж', 'ш', 'щ', 'ч']);
            Some((format!("{stem}{}", if hard { "ым" } else { "им" }), w.len()))
        };
        const SEPS: [&str; 3] = [" и ", ", но ", ", "];
        let Some((first, len)) = masculine(tail) else { continue };
        let mut fixed = pre + &first;
        let mut left = &tail[len..];
        while let Some((sep, (word, len))) = SEPS
            .iter()
            .find_map(|sep| left.strip_prefix(sep).and_then(masculine).map(|m| (*sep, m)))
        {
            fixed.push_str(sep);
            fixed.push_str(&word);
            left = &left[sep.len() + len..];
        }
        // «был красивой и умной женщиной»: весь ряд относится к существительному.
        if SEPS.iter().any(|sep| left.strip_prefix(sep).is_some_and(|s| ADJ.contains(&word_at(s).as_str()))) {
            continue;
        }
        out.push_str(&fixed);
        rest = left;
    }
    out.push_str(rest);
    out
}

fn feminize_ty_takoy(text: &str) -> String {
    const NOUN_STOP: &[&str] = &["гений", "герой", "злодей", "лентяй", "негодяй", "чародей"];
    let mut out = text.to_string();
    for (from, to) in [
        ("Ты такой", "Ты такая"),
        ("ты такой", "ты такая"),
        ("Какой ты", "Какая ты"),
        ("какой ты", "какая ты"),
        ("Ты самый", "Ты самая"),
        ("ты самый", "ты самая"),
    ] {
        let mut res = String::with_capacity(out.len() + 8);
        let mut rest = out.as_str();
        while let Some(idx) = rest.find(from) {
            res.push_str(&rest[..idx]);
            let after = &rest[idx + from.len()..];
            if prev_is_letter(&res, "") || after.chars().next().map(is_cyrillic_char).unwrap_or(false) {
                res.push_str(from);
                rest = after;
                continue;
            }
            let gap: String = after.chars().take_while(|c| *c == ' ').collect();
            let word: String = after[gap.len()..].chars().take_while(|c| is_cyrillic_char(*c)).collect();
            let lw = word.to_lowercase();
            let noun_follows = next_cyr_word_is_noun(&after[gap.len() + word.len()..]);
            let fem_word = if word.chars().count() >= 4 && !NOUN_STOP.contains(&lw.as_str()) && !noun_follows {
                let stem: String = word.chars().take(word.chars().count() - 2).collect();
                let last_stem = stem.chars().last().unwrap_or(' ');
                if lw.ends_with("ый") || lw.ends_with("ой") {
                    Some(format!("{stem}ая"))
                } else if lw.ends_with("ий") {
                    if matches!(last_stem, 'к' | 'г' | 'х' | 'ж' | 'ш' | 'щ' | 'ч') {
                        Some(format!("{stem}ая"))
                    } else {
                        Some(format!("{stem}яя"))
                    }
                } else {
                    None
                }
            } else {
                None
            };
            match fem_word {
                Some(fw) => {
                    res.push_str(to);
                    res.push_str(&gap);
                    res.push_str(&fw);
                    rest = &after[gap.len() + word.len()..];
                }
                None if word.is_empty() || lw == "же" => {
                    res.push_str(to);
                    rest = after;
                }
                None => {
                    res.push_str(from);
                    rest = after;
                }
            }
        }
        res.push_str(rest);
        out = res;
    }
    out
}

pub(crate) fn prev_is_letter(done: &str, before: &str) -> bool {
    before.chars().last().or_else(|| done.chars().last()).map(|c| c.is_alphabetic()).unwrap_or(false)
}

fn swap_gender_pairs<'a>(text: &str, pairs: impl Iterator<Item = (&'a str, &'a str)>, female: bool) -> String {
    let mut out = text.to_string();
    for (male, fem) in pairs {
        let (from, to) = if female { (male, fem) } else { (fem, male) };
        if out.contains(from) {
            let mut res = String::with_capacity(out.len() + 8);
            let mut rest = out.as_str();
            while let Some(idx) = rest.find(from) {
                res.push_str(&rest[..idx]);
                let after = &rest[idx + from.len()..];
                let next_is_cyr = after.chars().next().map(is_cyrillic_char).unwrap_or(false);
                let glued_left = prev_is_letter(&res, &rest[..idx]);
                if glued_left || (next_is_cyr && !from.ends_with(' ') && !from.ends_with('.') && !from.ends_with(',') && !from.ends_with('!')) {
                    res.push_str(from);
                } else {
                    res.push_str(to);
                }
                rest = after;
            }
            res.push_str(rest);
            out = res;
        }
    }
    out
}

const FIRST_PERSON_PAIRS: &[(&str, &str)] = &[
    ("Я был ", "Я была "), ("я был ", "я была "),
    ("Я устал", "Я устала"), ("я устал", "я устала"),
    ("Я рад ", "Я рада "), ("я рад ", "я рада "),
    ("Я рад,", "Я рада,"), ("Я рад.", "Я рада."), ("Я рад!", "Я рада!"),
    ("я рад,", "я рада,"), ("я рад.", "я рада."), ("я рад!", "я рада!"),
    ("Я готов ", "Я готова "), ("я готов ", "я готова "),
    ("Я готов.", "Я готова."), ("Я готов!", "Я готова!"),
    ("Я уверен", "Я уверена"), ("я уверен", "я уверена"),
    ("Я знал", "Я знала"), ("я знал", "я знала"),
    ("Я думал", "Я думала"), ("я думал", "я думала"),
    ("Я хотел", "Я хотела"), ("я хотел", "я хотела"),
    ("Я сделал", "Я сделала"), ("я сделал", "я сделала"),
    ("Я сказал", "Я сказала"), ("я сказал", "я сказала"),
    ("Я видел", "Я видела"), ("я видел", "я видела"),
    ("Я слышал", "Я слышала"), ("я слышал", "я слышала"),
    ("Я понял", "Я поняла"), ("я понял", "я поняла"),
    ("Я пришёл", "Я пришла"), ("я пришёл", "я пришла"),
    ("Я ушёл", "Я ушла"), ("я ушёл", "я ушла"),
    ("Я пошёл", "Я пошла"), ("я пошёл", "я пошла"),
    ("Я нашёл", "Я нашла"), ("я нашёл", "я нашла"),
    ("Я кончил", "Я кончила"), ("я кончил", "я кончила"),
    ("Я возбуждён", "Я возбуждена"), ("я возбуждён", "я возбуждена"),
    ("Я смущён", "Я смущена"), ("я смущён", "я смущена"),
    ("Я удивлён", "Я удивлена"), ("я удивлён", "я удивлена"),
    ("Я влюблён", "Я влюблена"), ("я влюблён", "я влюблена"),
    ("Я пьян", "Я пьяна"), ("я пьян", "я пьяна"),
    ("Я свободен", "Я свободна"), ("я свободен", "я свободна"),
    ("Я счастлив", "Я счастлива"), ("я счастлив", "я счастлива"),
    ("Я должен", "Я должна"), ("я должен", "я должна"),
    ("Я скучал", "Я скучала"), ("я скучал", "я скучала"),
    ("Я ждал", "Я ждала"), ("я ждал", "я ждала"),
    ("Я пытался", "Я пыталась"), ("я пытался", "я пыталась"),
    ("Я старался", "Я старалась"), ("я старался", "я старалась"),
    ("Я боялся", "Я боялась"), ("я боялся", "я боялась"),
    ("Я надеялся", "Я надеялась"), ("я надеялся", "я надеялась"),
    ("Я решил", "Я решила"), ("я решил", "я решила"),
    ("Я забыл", "Я забыла"), ("я забыл", "я забыла"),
    ("Я потерял", "Я потеряла"), ("я потерял", "я потеряла"),
    ("Я чувствовал", "Я чувствовала"), ("я чувствовал", "я чувствовала"),
    ("Я любил", "Я любила"), ("я любил", "я любила"),
    ("Я верил", "Я верила"), ("я верил", "я верила"),
    ("Я обещал", "Я обещала"), ("я обещал", "я обещала"),
    ("Я просил", "Я просила"), ("я просил", "я просила"),
    ("Я занят", "Я занята"), ("я занят", "я занята"),
    ("Я согласен", "Я согласна"), ("я согласен", "я согласна"),
    ("Я виноват", "Я виновата"), ("я виноват", "я виновата"),
    ("Я благодарен", "Я благодарна"), ("я благодарен", "я благодарна"),
    ("Я прав.", "Я права."), ("Я прав,", "Я права,"), ("Я прав!", "Я права!"),
    ("я прав.", "я права."), ("я прав,", "я права,"), ("я прав!", "я права!"),
    ("Я мокрый", "Я мокрая"), ("я мокрый", "я мокрая"),
    ("Я голый", "Я голая"), ("я голый", "я голая"),
    ("Я не был", "Я не была"), ("я не был", "я не была"),
    ("Я не знал", "Я не знала"), ("я не знал", "я не знала"),
    ("Я не хотел", "Я не хотела"), ("я не хотел", "я не хотела"),
    ("Я не думал", "Я не думала"), ("я не думал", "я не думала"),
    ("Я не делал", "Я не делала"), ("я не делал", "я не делала"),
    ("Я не видел", "Я не видела"), ("я не видел", "я не видела"),
    ("Я не уверен", "Я не уверена"), ("я не уверен", "я не уверена"),
    ("Я не готов", "Я не готова"), ("я не готов", "я не готова"),
    ("Я не должен", "Я не должна"), ("я не должен", "я не должна"),
    ("Я не мог", "Я не могла"), ("я не мог", "я не могла"),
    ("Я смог", "Я смогла"), ("я смог", "я смогла"),
    ("Я мог", "Я могла"), ("я мог", "я могла"),
    ("Я вёл", "Я вела"), ("я вёл", "я вела"),
    ("Я вел", "Я вела"), ("я вел", "я вела"),
    ("Я просто хотел", "Я просто хотела"), ("я просто хотел", "я просто хотела"),
    ("Я просто пошутил", "Я просто пошутила"), ("я просто пошутил", "я просто пошутила"),
    ("Я уже был", "Я уже была"), ("я уже был", "я уже была"),
    ("Я так устал", "Я так устала"), ("я так устал", "я так устала"),
    ("Я очень рад", "Я очень рада"), ("я очень рад", "я очень рада"),
    ("Я почти кончил", "Я почти кончила"), ("я почти кончил", "я почти кончила"),
    ("Я так близок", "Я так близка"), ("я так близок", "я так близка"),
    ("Я близок ", "Я близка "), ("я близок ", "я близка "),
    ("Я спал", "Я спала"), ("я спал", "я спала"),
    ("Я лежал", "Я лежала"), ("я лежал", "я лежала"),
    ("Я сидел", "Я сидела"), ("я сидел", "я сидела"),
    ("Я стоял", "Я стояла"), ("я стоял", "я стояла"),
    ("Я смотрел", "Я смотрела"), ("я смотрел", "я смотрела"),
    ("Я слушал", "Я слушала"), ("я слушал", "я слушала"),
    ("Я говорил", "Я говорила"), ("я говорил", "я говорила"),
    ("Я спросил", "Я спросила"), ("я спросил", "я спросила"),
    ("Я ответил", "Я ответила"), ("я ответил", "я ответила"),
    ("Я заметил", "Я заметила"), ("я заметил", "я заметила"),
    ("Я встретил", "Я встретила"), ("я встретил", "я встретила"),
    ("Я взял", "Я взяла"), ("я взял", "я взяла"),
    ("Я дал", "Я дала"), ("я дал", "я дала"),
    ("Я начал", "Я начала"), ("я начал", "я начала"),
    ("Я закончил", "Я закончила"), ("я закончил", "я закончила"),
    ("Я вернулся", "Я вернулась"), ("я вернулся", "я вернулась"),
    ("Я проснулся", "Я проснулась"), ("я проснулся", "я проснулась"),
    ("Я оделся", "Я оделась"), ("я оделся", "я оделась"),
    ("Я разделся", "Я разделась"), ("я разделся", "я разделась"),
    ("Я ошибся", "Я ошиблась"), ("я ошибся", "я ошиблась"),
    ("Я испугался", "Я испугалась"), ("я испугался", "я испугалась"),
    ("Я согласился", "Я согласилась"), ("я согласился", "я согласилась"),
    ("Я отказался", "Я отказалась"), ("я отказался", "я отказалась"),
    ("Я влюбился", "Я влюбилась"), ("я влюбился", "я влюбилась"),
    ("Я напился", "Я напилась"), ("я напился", "я напилась"),
    ("Я голоден", "Я голодна"), ("я голоден", "я голодна"),
    ("Я стонал", "Я стонала"), ("я стонал", "я стонала"),
    ("Я дрожал", "Я дрожала"), ("я дрожал", "я дрожала"),
    ("Я сосал", "Я сосала"), ("я сосал", "я сосала"),
    ("Я сам ", "Я сама "), ("я сам ", "я сама "),
];

fn fix_female_first_person(text: &str) -> String {
    apply_first_person_gender(text, true)
}

fn fix_male_first_person(text: &str) -> String {
    apply_first_person_gender(text, false)
}

pub(crate) fn has_plural_or_formal_en(orig: &str) -> bool {
    let low = en_lower(orig);
    for w in [
        "everyone", "everybody", "boys", "girls", "kids", "students", "bitches", "sluts", "losers", "idiots", "guys",
        "professor", "officer", "detective", "dean", "principal", "doctor", "boss", "master", "mistress", "teacher",
        "captain", "commander", "director",
    ] {
        if crate::translate::renpy::address::is_called(&low, w) {
            return true;
        }
    }
    for w in ["ladies", "gentlemen", "folks", "sir", "ma'am", "madam", "senpai", "sensei", "y'all", "ya'll"] {
        if contains_en_word(&low, w) {
            return true;
        }
    }
    for ph in [
        "you two", "you both", "you three", "you guys", "you girls", "you boys", "you kids", "yourselves", "all of you",
        "both of you", "either of you", "neither of you", "any of you", "some of you", "most of you", "none of you", "one of you", "each of you",
        "alright class", "listen class", "good morning class", "hello class",
        "mr.", "mrs.", "ms.", "dr.", "your honor", "your majesty", "my lord", "my lady",
        ", people", "people,", "people!", "you people",
        ", team", "team,", "team!",
        ", judge", "yes, judge", "no, judge",
        "i assure you", "terms of the agreement", "appreciate your concern",
    ] {
        if crate::translate::renpy::address::has_phrase(&low, ph) {
            return true;
        }
    }
    has_direct_plural_address_en(orig) || crate::translate::renpy::address::you_and_someone(&low)
}

const PAST_PL_STEMS: &[(&str, &str, &str)] = &[
    ("сожгли", "сжёг", "сожгла"), ("подожгли", "поджёг", "подожгла"), ("жгли", "жёг", "жгла"),
    ("стигли", "стиг", "стигла"), ("вергли", "верг", "вергла"), ("двигли", "двиг", "двигла"), ("берегли", "берёг", "берегла"),
    ("зошли", "зошёл", "зошла"), ("ошли", "ошёл", "ошла"), ("ашли", "ашёл", "ашла"),
    ("несли", "нёс", "несла"), ("везли", "вёз", "везла"), ("лезли", "лез", "лезла"), ("росли", "рос", "росла"),
    ("влекли", "влёк", "влекла"), ("пекли", "пёк", "пекла"), ("стерли", "стёр", "стёрла"), ("стёрли", "стёр", "стёрла"),
    ("перли", "пер", "перла"), ("мокли", "мок", "мокла"), ("чезли", "чез", "чезла"), ("пили", "пил", "пила"), ("били", "бил", "била"),
];

fn past_pl_stem(word: &str, female: bool) -> Option<String> {
    let low = word.to_lowercase();
    PAST_PL_STEMS.iter().find_map(|&(pl, masc, fem)| {
        low.strip_suffix(pl).map(|head| match_case(word, &format!("{head}{}", if female { fem } else { masc })))
    })
}

fn conjugate_vy_verb_to_ty(word: &str) -> Option<String> {
    let low = word.to_lowercase();
    const NOUN_STOP: &[&str] = &[
        "вдали", "издали", "неужели", "ежели", "коли", "если", "или",
        "недели", "родители", "учители", "жители", "строители", "водители", "зрители",
        "цели", "двери", "мысли", "ели", "детали", "печали", "медали", "капли",
        "земли", "туфли", "петли", "модели", "отели", "метели", "постели", "боли", "роли",
        "соли", "доли", "воли", "моли", "пыли", "тылы", "эмали", "спирали",
        "морали", "педали", "сандали", "скрижали", "фестивали", "качели", "панели",
        "тоннели", "туннели", "шинели", "фланели", "карамели", "акварели", "параллели",
        "колыбели", "карусели", "газели", "форели", "апрели", "трели", "щели", "хмели",
        "дуэли", "пули", "нули", "рули", "кули", "грабли", "сабли", "корабли", "журавли",
        "короли", "пароли", "контроли", "мозоли", "фасоли", "гастроли", "антресоли",
        "усилители", "хранители", "любители", "победители", "посетители", "представители",
        "исполнители", "руководители", "преподаватели", "следователи", "спасители",
        "носители", "мстители", "предатели", "создатели", "писатели", "читатели",
        "покупатели", "обитатели", "приятели", "свидетели", "нарушители", "разрушители",
        "искатели", "спасатели", "двигатели", "носители",
        "выберите", "заберите", "подберите", "соберите", "уберите",
        "возьмите", "примите", "снимите", "поднимите", "обнимите",
        "найдите", "подойдите", "идите", "пойдите", "скажите", "помогите",
        "подождите", "напишите", "покажите", "расскажите", "запишите",
        "принесите", "отнесите", "позовите", "сожгите", "подожгите", "прочтите", "живите",
        "зайдите", "сотрите", "выйдите", "войдите", "отойдите", "перейдите", "обойдите",
        "пройдите", "вытрите", "протрите", "отоприте", "заприте", "умрите", "прожгите",
        "университете", "факультете", "комитете", "авторитете", "суверенитете", "приоритете",
        "иммунитете", "менталитете", "паритете", "раритете", "кабинете", "интернете",
        "секрете", "предмете", "портрете", "сюжете", "бюджете", "билете", "пакете",
        "букете", "банкете", "браслете", "туалете", "скелете", "рулете", "омлете",
        "жилете", "берете", "совете", "ответе", "свете", "цвете", "привете", "запрете",
        "планете", "монете", "ракете", "газете", "кассете", "диете", "моменте",
        "клиенте", "агенте", "студенте", "инциденте", "документе", "аргументе",
        "фрагменте", "элементе", "инструменте", "континенте", "комплименте", "фундаменте",
        "регламенте", "департаменте", "парламенте", "апартаменте", "эксперименте",
        "месте", "тесте", "тексте", "контексте", "протесте", "аресте",
        "элите", "защите", "орбите", "плите", "свите", "магните", "граните",
        "визите", "кредите", "дефиците", "аппетите",
        "полёте", "самолёте", "счёте", "расчёте", "учёте", "зачёте", "отчёте", "почёте", "переплёте",
    ];
    if NOUN_STOP.contains(&low.as_str()) {
        return None;
    }
    const IRREG: &[(&str, &str)] = &[
        ("видете", "видишь"), ("хотите", "хочешь"), ("можете", "можешь"), ("дадите", "дашь"), ("едите", "ешь"),
        ("спите", "спишь"), ("видите", "видишь"), ("слышите", "слышишь"), ("смотрите", "смотришь"),
        ("стоите", "стоишь"), ("лежите", "лежишь"), ("сидите", "сидишь"), ("молчите", "молчишь"),
        ("кричите", "кричишь"), ("держите", "держишь"), ("дышите", "дышишь"), ("боитесь", "боишься"),
        ("жили", "жил"), ("дали", "дал"), ("шутите", "шутишь"),
        ("были", "был"), ("могли", "мог"), ("смогли", "смог"), ("помогли", "помог"),
        ("шли", "шёл"), ("пошли", "пошёл"), ("пришли", "пришёл"), ("ушли", "ушёл"),
        ("нашли", "нашёл"), ("прошли", "прошёл"), ("зашли", "зашёл"), ("вышли", "вышел"),
        ("вошли", "вошёл"), ("сели", "сел"), ("легли", "лёг"), ("умерли", "умер"),
        ("предпочли", "предпочёл"), ("прочли", "прочёл"), ("сочли", "сочёл"),
        ("учли", "учёл"), ("почли", "почёл"),
        ("умрете", "умрёшь"), ("умрёте", "умрёшь"), ("пойдёте", "пойдёшь"), ("пойдете", "пойдёшь"),
        ("найдёте", "найдёшь"), ("найдете", "найдёшь"), ("возьмёте", "возьмёшь"), ("возьмете", "возьмёшь"),
        ("поймёте", "поймёшь"), ("поймете", "поймёшь"), ("начнёте", "начнёшь"), ("начнете", "начнёшь"),
        ("вернётесь", "вернёшься"), ("вернетесь", "вернёшься"), ("ошиблись", "ошибся"), ("подошли", "подошёл"), ("отошли", "отошёл"), ("дошли", "дошёл"), ("перешли", "перешёл"),
        ("спасли", "спас"), ("привыкли", "привык"), ("принесли", "принёс"), ("выросли", "вырос"),
        ("убьёте", "убьёшь"), ("убьете", "убьёшь"), ("имеете", "имеешь"),
        ("проведете", "проведёшь"), ("проведёте", "проведёшь"),
    ];
    for &(pl, sg) in IRREG {
        if low == pl {
            return Some(match_case(word, sg));
        }
    }
    if let Some(one) = past_pl_stem(word, false) {
        return Some(one);
    }
    let char_len = low.chars().count();
    if char_len < 5 {
        return None;
    }
    for &(suf, rep) in &[
        ("етесь", "ешься"), ("итесь", "ишься"), ("ётесь", "ёшься"),
        ("ете", "ешь"), ("ите", "ишь"), ("ёте", "ёшь"),
        ("лись", "лся"),
        ("али", "ал"), ("яли", "ял"), ("или", "ил"), ("ели", "ел"), ("оли", "ол"), ("ули", "ул"), ("ыли", "ыл"),
    ] {
        if let Some(stem) = low.strip_suffix(suf) {
            if stem.chars().count() >= 2 {
                return Some(match_case(word, &format!("{stem}{rep}")));
            }
        }
    }
    None
}

pub(crate) fn conjugate_vy_verb_to_ty_gender(word: &str, female: bool) -> Option<String> {
    let sg = conjugate_vy_verb_to_ty(word)?;
    if !female {
        return Some(sg);
    }
    if let Some(f) = past_pl_stem(word, true) {
        return Some(f);
    }
    if let Some(f) = adjust_past_verb_gender_ru(&sg, true) {
        return Some(f);
    }
    Some(sg)
}

fn is_second_person_pl_present_ru(word: &str) -> bool {
    const NOUN_STOP: &[&str] = &[
        "свете", "цвете", "ответе", "совете", "билете", "пакете", "кабинете", "интернете",
        "сайте", "байте", "лайте", "файте", "кайте", "тайте", "месте", "тесте", "тексте",
        "лето", "лете", "диете", "планете", "монете", "ракете", "газете", "кассете",
        "секрете", "предмете", "портрете", "привете", "сюжете", "бюджете", "комитете",
        "университете", "факультете", "авторитете", "приоритете", "иммунитете",
        "моменте", "клиенте", "агенте", "студенте", "инциденте", "документе", "аргументе",
        "элите", "защите", "орбите", "плите", "ните", "выходите", "приходите",
        "полёте", "самолёте", "счёте", "расчёте", "учёте", "зачёте", "налёте", "взлёте",
        "перелёте", "пролёте", "отлёте", "прилёте", "слёте", "почёте", "отчёте",
        "недочёте", "пересчёте", "подсчёте", "прочёте", "вертолёте", "звездолёте",
        "космолёте", "гнёте", "помёте", "намёте", "переплёте",
    ];
    let low = word.to_lowercase();
    if low.chars().count() < 5 || NOUN_STOP.contains(&low.as_str()) {
        return false;
    }
    const EXTRA_2PL: &[&str] = &[
        "выглядите", "хотите", "захотите", "видите", "слышите",
        "можете", "сможете", "будете", "расскажете",
        "уйдете", "уйдёте", "вдохнете", "вдохнёте", "дадите", "верите", "любите",
        "терпите", "носите",
    ];
    if EXTRA_2PL.contains(&low.as_str()) {
        return true;
    }
    low.ends_with("уете")
        || low.ends_with("аете")
        || low.ends_with("яете")
        || low.ends_with("еете")
        || low.ends_with("ёте")
        || low.ends_with("етесь")
        || low.ends_with("ётесь")
}

pub(crate) fn singularize_pl_short_pred_ru(word: &str, female: bool) -> Option<String> {
    let low = word.to_lowercase();
    const PL_SHORT_PRED: &[(&str, &str, &str)] = &[
        ("виноваты", "виноват", "виновата"),
        ("обязаны", "обязан", "обязана"),
        ("защищены", "защищён", "защищена"),
        ("полны", "полон", "полна"),
        ("намерены", "намерен", "намерена"),
        ("честны", "честен", "честна"),
        ("красивы", "красив", "красива"),
        ("сильны", "силён", "сильна"),
        ("ранены", "ранен", "ранена"),
        ("готовы", "готов", "готова"),
        ("должны", "должен", "должна"),
        ("уверены", "уверен", "уверена"),
        ("согласны", "согласен", "согласна"),
        ("правы", "прав", "права"),
        ("рады", "рад", "рада"),
        ("свободны", "свободен", "свободна"),
        ("заняты", "занят", "занята"),
        ("счастливы", "счастлив", "счастлива"),
        ("благодарны", "благодарен", "благодарна"),
        ("живы", "жив", "жива"),
        ("больны", "болен", "больна"),
        ("голодны", "голоден", "голодна"),
        ("довольны", "доволен", "довольна"),
        ("знакомы", "знаком", "знакома"),
        ("способны", "способен", "способна"),
        ("достойны", "достоин", "достойна"),
        ("нужны", "нужен", "нужна"),
        ("похожи", "похож", "похожа"),
        ("связаны", "связан", "связана"),
        ("одеты", "одет", "одета"),
        ("раздеты", "раздет", "раздета"),
        ("пьяны", "пьян", "пьяна"),
        ("серьёзны", "серьёзен", "серьёзна"),
        ("серьезны", "серьёзен", "серьёзна"),
        ("спокойны", "спокоен", "спокойна"),
        ("одиноки", "одинок", "одинока"),
        ("обижены", "обижен", "обижена"),
        ("расстроены", "расстроен", "расстроена"),
        ("испуганы", "испуган", "испугана"),
        ("напуганы", "напуган", "напугана"),
        ("удивлены", "удивлён", "удивлена"),
        ("разочарованы", "разочарован", "разочарована"),
        ("заинтересованы", "заинтересован", "заинтересована"),
        ("осторожны", "осторожен", "осторожна"),
        ("внимательны", "внимателен", "внимательна"),
        ("конкретны", "конкретен", "конкретна"),
        ("терпеливы", "терпелив", "терпелива"),
        ("вежливы", "вежлив", "вежлива"),
        ("добры", "добр", "добра"),
        ("любезны", "любезен", "любезна"),
        ("благоразумны", "благоразумен", "благоразумна"),
        ("храбры", "храбр", "храбра"),
        ("смелы", "смел", "смела"),
        ("откровенны", "откровенен", "откровенна"),
        ("испорчены", "испорчен", "испорчена"),
        ("обучены", "обучен", "обучена"),
        ("вольны", "волен", "вольна"),
        ("взволнованы", "взволнован", "взволнована"),
        ("умны", "умён", "умна"),
        ("общительны", "общителен", "общительна"),
        ("неспособны", "неспособен", "неспособна"),
        ("уникальны", "уникален", "уникальна"),
        ("глупы", "глуп", "глупа"),
        ("неправы", "неправ", "неправа"),
        ("недовольны", "недоволен", "недовольна"),
        ("неуверены", "неуверен", "неуверена"),
        ("незнакомы", "незнаком", "незнакома"),
        ("невиновны", "невиновен", "невиновна"),
        ("виновны", "виновен", "виновна"),
        ("полезны", "полезен", "полезна"),
        ("бесполезны", "бесполезен", "бесполезна"),
        ("опасны", "опасен", "опасна"),
        ("безопасны", "безопасен", "безопасна"),
        ("прекрасны", "прекрасен", "прекрасна"),
        ("ужасны", "ужасен", "ужасна"),
        ("очаровательны", "очарователен", "очаровательна"),
        ("привлекательны", "привлекателен", "привлекательна"),
        ("удивительны", "удивителен", "удивительна"),
        ("замечательны", "замечателен", "замечательна"),
        ("восхитительны", "восхитителен", "восхитительна"),
        ("подозрительны", "подозрителен", "подозрительна"),
        ("решительны", "решителен", "решительна"),
        ("чувствительны", "чувствителен", "чувствительна"),
        ("изобретательны", "изобретателен", "изобретательна"),
        ("убедительны", "убедителен", "убедительна"),
        ("соблазнительны", "соблазнителен", "соблазнительна"),
        ("сексуальны", "сексуален", "сексуальна"),
        ("нормальны", "нормален", "нормальна"),
        ("идеальны", "идеален", "идеальна"),
        ("лояльны", "лоялен", "лояльна"),
        ("верны", "верен", "верна"),
        ("неверны", "неверен", "неверна"),
        ("скромны", "скромен", "скромна"),
        ("упрямы", "упрям", "упряма"),
        ("наивны", "наивен", "наивна"),
        ("любопытны", "любопытен", "любопытна"),
        ("скрытны", "скрытен", "скрытна"),
        ("приятны", "приятен", "приятна"),
        ("неприятны", "неприятен", "неприятна"),
        ("активны", "активен", "активна"),
        ("пассивны", "пассивен", "пассивна"),
        ("агрессивны", "агрессивен", "агрессивна"),
        ("импульсивны", "импульсивен", "импульсивна"),
        ("талантливы", "талантлив", "талантлива"),
        ("застенчивы", "застенчив", "застенчива"),
        ("стеснительны", "стеснителен", "стеснительна"),
        ("настойчивы", "настойчив", "настойчива"),
        ("доверчивы", "доверчив", "доверчива"),
        ("ревнивы", "ревнив", "ревнива"),
        ("милы", "мил", "мила"),
        ("злы", "зол", "зла"),
        ("слабы", "слаб", "слаба"),
        ("молоды", "молод", "молода"),
        ("стары", "стар", "стара"),
        ("богаты", "богат", "богата"),
        ("бедны", "беден", "бедна"),
        ("здоровы", "здоров", "здорова"),
        ("усталы", "устал", "устала"),
        ("обеспокоены", "обеспокоен", "обеспокоена"),
        ("встревожены", "встревожен", "встревожена"),
        ("смущены", "смущён", "смущена"),
        ("шокированы", "шокирован", "шокирована"),
        ("поражены", "поражён", "поражена"),
        ("восхищены", "восхищён", "восхищена"),
        ("очарованы", "очарован", "очарована"),
        ("увлечены", "увлечён", "увлечена"),
        ("сосредоточены", "сосредоточен", "сосредоточена"),
        ("измучены", "измучен", "измучена"),
        ("истощены", "истощён", "истощена"),
        ("освобождены", "освобождён", "освобождена"),
        ("приглашены", "приглашён", "приглашена"),
        ("прощены", "прощён", "прощена"),
        ("убеждены", "убеждён", "убеждена"),
        ("вынуждены", "вынужден", "вынуждена"),
        ("вооружены", "вооружён", "вооружена"),
        ("окружены", "окружён", "окружена"),
        ("пойманы", "пойман", "поймана"),
        ("арестованы", "арестован", "арестована"),
        ("сами", "сам", "сама"),
    ];
    for &(pl, m, f) in PL_SHORT_PRED {
        if low == pl {
            return Some(match_case(word, if female { f } else { m }));
        }
    }
    None
}

fn has_plural_subject_before(tokens: &[(String, bool)], verb_idx: usize) -> bool {
    const PLURAL_SUBJ: &[&str] = &[
        "они", "мы", "люди", "родители", "друзья", "ребята", "парни",
        "девушки", "девочки", "мальчики", "дети", "враги", "студенты", "учителя",
        "солдаты", "охранники", "стражники", "монстры", "гости", "соседи",
        "коллеги", "родственники", "братья", "сёстры", "сестры", "мужчины",
        "женщины", "остальные", "многие", "некоторые", "оба", "обе",
    ];
    let mut k = verb_idx;
    let mut steps = 0usize;
    while k > 0 && steps < 5 {
        k -= 1;
        if !tokens[k].1 {
            if has_clause_break_punct(&tokens[k].0) {
                break;
            }
            continue;
        }
        let lw = tokens[k].0.to_lowercase();
        if PLURAL_SUBJ.contains(&lw.as_str()) || (steps == 0 && lw == "все") {
            return true;
        }
        steps += 1;
    }
    false
}

fn convert_vy_clauses_to_ty(text: &str, force_standalone_vy: bool, listener: char) -> String {
    let fem = listener == 'F';
    const GAP: &[&str] = &[
        "бы", "не", "ни", "же", "ведь", "уже", "ещё", "еще", "тоже", "даже", "просто", "так",
        "всё", "все", "никогда", "всегда", "только", "его", "её", "ее", "их", "меня", "мне",
        "себя", "тут", "здесь", "там", "правда", "реально", "действительно", "точно", "сразу",
        "опять", "снова", "вдруг", "ли", "либо", "наверное", "может", "больше", "меньше",
        "сами", "это", "что", "равно", "сейчас", "слепо", "всё-таки", "все-таки",
        "кого", "кому", "кем", "нибудь", "чего", "чему", "чем",
        "когда", "каждый", "день", "раз", "год", "вечер", "утро", "ночь",
        "постоянно", "вечно", "обычно", "часто", "редко", "иногда", "вообще", "совсем", "почти",
        "теперь", "никому", "никого", "ничем", "обязательно", "также", "потом", "тогда",
        "дальше", "скоро", "пока", "наконец", "кстати", "поэтому", "значит", "наверняка",
        "возможно", "видимо", "кажется", "добровольно", "лично",
        "вполне", "серьёзно", "серьезно", "уж", "вот", "вряд",
    ];
    let mut tokens: Vec<(String, bool)> = Vec::new();
    let mut cur = String::new();
    let mut cur_cyr = false;
    for ch in text.chars() {
        let is_c = is_cyrillic_char(ch);
        if cur.is_empty() {
            cur.push(ch);
            cur_cyr = is_c;
        } else if is_c == cur_cyr {
            cur.push(ch);
        } else {
            tokens.push((std::mem::take(&mut cur), cur_cyr));
            cur.push(ch);
            cur_cyr = is_c;
        }
    }
    if !cur.is_empty() {
        tokens.push((cur, cur_cyr));
    }
    let n = tokens.len();
    for i in 0..n {
        if tokens[i].1 && matches!(tokens[i].0.as_str(), "вы" | "Вы" | "ВЫ" | "ты" | "Ты" | "ТЫ") {
            let ends_phrase = if i + 1 >= n {
                true
            } else if !tokens[i + 1].1 {
                let after = tokens[i + 1].0.trim();
                (after.is_empty() && i + 2 >= n)
                    || after.starts_with('.')
                    || after.starts_with(',')
                    || after.starts_with('!')
                    || after.starts_with('?')
                    || after.starts_with(';')
                    || after.starts_with(':')
                    || after.starts_with('—')
                    || after.starts_with('{')
                    || after.starts_with('[')
                    || after.starts_with('»')
                    || after.starts_with('"')
                    || after.starts_with(')')
                    || after.contains('\n')
            } else {
                false
            };
            let mut back = i;
            let mut bsteps = 0usize;
            let mut saw_particle = false;
            while back > 0 && bsteps < 3 {
                back -= 1;
                if !tokens[back].1 {
                    if has_clause_break_punct(&tokens[back].0) {
                        break;
                    }
                    continue;
                }
                let blw = tokens[back].0.to_lowercase();
                if matches!(blw.as_str(), "бы" | "ли" | "же" | "не") {
                    if matches!(blw.as_str(), "бы" | "ли") {
                        saw_particle = true;
                    }
                    bsteps += 1;
                    continue;
                }
                let allow_back = saw_particle || (ends_phrase && !has_plural_subject_before(&tokens, back));
                if allow_back {
                    if let Some(sg) = conjugate_vy_verb_to_ty_gender(&tokens[back].0, fem) {
                        tokens[back].0 = sg;
                        if matches!(tokens[i].0.as_str(), "вы" | "Вы" | "ВЫ") {
                            tokens[i].0 = match_case(&tokens[i].0, "ты");
                        }
                        if matches!(blw.as_str(), "будете" | "были") {
                            let mut p = back;
                            let mut psteps = 0usize;
                            while p > 0 && psteps < 2 {
                                p -= 1;
                                if !tokens[p].1 {
                                    if has_clause_break_punct(&tokens[p].0) {
                                        break;
                                    }
                                    continue;
                                }
                                let plw = tokens[p].0.to_lowercase();
                                if matches!(plw.as_str(), "не" | "же" | "бы" | "ли") {
                                    psteps += 1;
                                    continue;
                                }
                                if let Some(sp) = singularize_pl_short_pred_ru(&tokens[p].0, fem) {
                                    tokens[p].0 = sp;
                                }
                                break;
                            }
                        }
                    }
                }
                break;
            }
        }
    }
    let mut i = 0;
    while i < n {
        if tokens[i].1 && matches!(tokens[i].0.as_str(), "вы" | "Вы" | "ВЫ" | "ты" | "Ты" | "ТЫ") {
            let was_vy = matches!(tokens[i].0.as_str(), "вы" | "Вы" | "ВЫ");
            let mut j = i + 1;
            let mut steps = 0usize;
            let mut matched_verb = false;
            while j < n && steps < 7 {
                if !tokens[j].1 {
                    if has_clause_break_punct(&tokens[j].0) {
                        break;
                    }
                    j += 1;
                    continue;
                }
                let lw = tokens[j].0.to_lowercase();
                if GAP.contains(&lw.as_str()) {
                    steps += 1;
                    j += 1;
                    continue;
                }
                let sg_opt = conjugate_vy_verb_to_ty_gender(&tokens[j].0, fem);
                let already_ty_verb = !was_vy
                    && sg_opt.is_none()
                    && (lw.ends_with('л') || lw.ends_with("ла") || lw.ends_with("лся") || lw.ends_with("лась"));
                if let Some(sg) = sg_opt {
                    if was_vy {
                        tokens[i].0 = match_case(&tokens[i].0, "ты");
                    }
                    tokens[j].0 = sg;
                    matched_verb = true;
                }
                if matched_verb || already_ty_verb {
                    let mut s_scan = j + 1;
                    let mut s_steps = 0usize;
                    while s_scan < n && s_steps < 12 {
                        if !tokens[s_scan].1 {
                            if has_clause_break_punct(&tokens[s_scan].0) {
                                let comma_alt = tokens[s_scan].0.trim() == ","
                                    && s_scan + 1 < n
                                    && tokens[s_scan + 1].1
                                    && matches!(
                                        tokens[s_scan + 1].0.to_lowercase().as_str(),
                                        "либо" | "или" | "когда" | "и" | "а" | "но" | "что" | "сколько" | "чтобы"
                                    );
                                if !comma_alt {
                                    break;
                                }
                            }
                            s_scan += 1;
                            continue;
                        }
                        let slw = tokens[s_scan].0.to_lowercase();
                        if slw == "сами" {
                            tokens[s_scan].0 = match_case(&tokens[s_scan].0, if fem { "сама" } else { "сам" });
                        } else if matches!(
                            slw.as_str(),
                            "и" | "а" | "но" | "либо" | "или" | "когда" | "что" | "сколько" | "чтобы"
                        ) {
                            let mut c_scan = s_scan + 1;
                            let mut c_steps = 0usize;
                            while c_scan < n && c_steps < 5 {
                                if !tokens[c_scan].1 {
                                    if has_clause_break_punct(&tokens[c_scan].0) {
                                        break;
                                    }
                                    c_scan += 1;
                                    continue;
                                }
                                let clw = tokens[c_scan].0.to_lowercase();
                                if matches!(
                                    clw.as_str(),
                                    "меня" | "нас" | "его" | "её" | "ее" | "их" | "они" | "мы" | "он" | "она" | "я" | "вы" | "все" | "люди" | "родители" | "другой"
                                ) {
                                    break;
                                }
                                if GAP.contains(&clw.as_str()) {
                                    c_steps += 1;
                                    c_scan += 1;
                                    continue;
                                }
                                if let Some(csg) = conjugate_vy_verb_to_ty_gender(&tokens[c_scan].0, fem) {
                                    tokens[c_scan].0 = csg;
                                }
                                break;
                            }
                            break;
                        }
                        s_steps += 1;
                        s_scan += 1;
                    }
                }
                break;
            }
            if !matched_verb && was_vy && force_standalone_vy {
                tokens[i].0 = match_case(&tokens[i].0, "ты");
                let mut s_scan = i + 1;
                let mut s_steps = 0usize;
                while s_scan < n && s_steps < 5 {
                    if !tokens[s_scan].1 {
                        if has_clause_break_punct(&tokens[s_scan].0) {
                            break;
                        }
                        s_scan += 1;
                        continue;
                    }
                    let slw = tokens[s_scan].0.to_lowercase();
                    if slw == "и" {
                        let mut c_scan = s_scan + 1;
                        let mut c_steps = 0usize;
                        while c_scan < n && c_steps < 4 {
                            if !tokens[c_scan].1 {
                                if has_clause_break_punct(&tokens[c_scan].0) {
                                    break;
                                }
                                c_scan += 1;
                                continue;
                            }
                            let clw = tokens[c_scan].0.to_lowercase();
                            if GAP.contains(&clw.as_str()) {
                                c_steps += 1;
                                c_scan += 1;
                                continue;
                            }
                            if let Some(csg) = conjugate_vy_verb_to_ty_gender(&tokens[c_scan].0, fem) {
                                tokens[c_scan].0 = csg;
                            }
                            break;
                        }
                        break;
                    }
                    s_steps += 1;
                    s_scan += 1;
                }
            }
        }
        i += 1;
    }
    if force_standalone_vy {
        let has_ty_and = (0..n).any(|k| {
            tokens[k].1
                && matches!(tokens[k].0.to_lowercase().as_str(), "ты")
                && k + 2 < n
                && !tokens[k + 1].1
                && !has_clause_break_punct(&tokens[k + 1].0)
                && tokens[k + 2].1
                && tokens[k + 2].0.eq_ignore_ascii_case("и")
        });
        if !has_ty_and {
            for k in 0..n {
                if tokens[k].1
                    && is_second_person_pl_present_ru(&tokens[k].0)
                    && !has_plural_subject_before(&tokens, k)
                {
                    if let Some(sg) = conjugate_vy_verb_to_ty_gender(&tokens[k].0, fem) {
                        tokens[k].0 = sg;
                    }
                }
            }
        }
    }
    let mut out = String::with_capacity(text.len() + 8);
    for (tok, _) in tokens {
        out.push_str(&tok);
    }
    out
}

pub(crate) fn conjugate_ty_verb_to_vy(word: &str) -> Option<String> {
    let low = word.to_lowercase();
    const IRREG: &[(&str, &str)] = &[
        ("хочешь", "хотите"), ("можешь", "можете"), ("дашь", "дадите"), ("ешь", "едите"),
        ("спишь", "спите"), ("видишь", "видите"), ("слышишь", "слышите"), ("смотришь", "смотрите"),
        ("стоишь", "стоите"), ("лежишь", "лежите"), ("сидишь", "сидите"), ("молчишь", "молчите"),
        ("кричишь", "кричите"), ("держишь", "держите"), ("дышишь", "дышите"), ("боишься", "боитесь"),
        ("был", "были"), ("была", "были"), ("мог", "могли"), ("могла", "могли"),
        ("смог", "смогли"), ("смогла", "смогли"), ("помог", "помогли"), ("помогла", "помогли"),
        ("шёл", "шли"), ("шел", "шли"), ("шла", "шли"), ("пошёл", "пошли"), ("пошла", "пошли"),
        ("пришёл", "пришли"), ("пришла", "пришли"), ("ушёл", "ушли"), ("ушла", "ушли"),
        ("нашёл", "нашли"), ("нашла", "нашли"), ("прошёл", "прошли"), ("прошла", "прошли"),
        ("зашёл", "зашли"), ("зашла", "зашли"), ("вышел", "вышли"), ("вышла", "вышли"),
        ("вошёл", "вошли"), ("вошла", "вошли"), ("сел", "сели"), ("села", "сели"),
        ("лёг", "легли"), ("легла", "легли"), ("умрёшь", "умрёте"), ("пойдёшь", "пойдёте"),
        ("найдёшь", "найдёте"), ("возьмёшь", "возьмёте"), ("поймёшь", "поймёте"),
        ("начнёшь", "начнёте"), ("вернёшься", "вернётесь"), ("убьёшь", "убьёте"),
        ("имеешь", "имеете"), ("проведёшь", "проведёте"), ("должен", "должны"), ("должна", "должны"),
        ("готов", "готовы"), ("готова", "готовы"), ("уверен", "уверены"), ("уверена", "уверены"),
        ("рад", "рады"), ("рада", "рады"), ("прав", "правы"), ("права", "правы"),
    ];
    for &(sg, pl) in IRREG {
        if low == sg {
            return Some(match_case(word, pl));
        }
    }
    let char_len = low.chars().count();
    if char_len < 4 {
        return None;
    }
    for &(suf, rep) in &[
        ("ешься", "етесь"), ("ишься", "итесь"), ("ёшься", "ётесь"),
        ("ешь", "ете"), ("ишь", "ите"), ("ёшь", "ёте"),
        ("лся", "лись"), ("лась", "лись"),
        ("ала", "али"), ("яла", "яли"), ("ила", "или"), ("ела", "ели"), ("ола", "оли"), ("ула", "ули"), ("ыла", "ыли"),
        ("ал", "али"), ("ял", "яли"), ("ил", "или"), ("ел", "ели"), ("ол", "оли"), ("ул", "ули"), ("ыл", "ыли"),
    ] {
        if let Some(stem) = low.strip_suffix(suf) {
            if stem.chars().count() >= 2 {
                return Some(match_case(word, &format!("{stem}{rep}")));
            }
        }
    }
    None
}

fn is_second_person_sg_present_ru(word: &str) -> bool {
    const NOUN_STOP: &[&str] = &["плешь", "брешь", "флешь", "тишь", "шишь", "мышь", "вещь", "глушь", "чушь", "тушь", "сушь", "вошь", "ложь", "рожь", "дрожь", "брошь", "мощь", "ночь", "дочь", "печь", "речь", "течь", "дичь", "помощь"];
    let low = word.to_lowercase();
    if low.chars().count() < 4 || NOUN_STOP.contains(&low.as_str()) {
        return false;
    }
    low.ends_with("ешь")
        || low.ends_with("ишь")
        || low.ends_with("ёшь")
        || low.ends_with("ешься")
        || low.ends_with("ишься")
        || low.ends_with("ёшься")
}

/// Предложение на «вы» целиком: местоимения, глаголы, приказы и прилагательные.
fn to_vy(text: &str, plural: bool) -> String {
    crate::translate::renpy::address::finish_vy(&convert_ty_clauses_to_vy(text), plural)
}

fn convert_ty_clauses_to_vy(text: &str) -> String {
    const GAP: &[&str] = &[
        "бы", "не", "же", "ведь", "уже", "ещё", "еще", "тоже", "даже", "просто", "так",
        "всё", "все", "всем", "всём", "никогда", "всегда", "только", "его", "её", "ее", "их",
        "меня", "мне", "себя", "тут", "здесь", "там", "правда", "реально", "действительно",
        "точно", "сразу", "опять", "снова", "вдруг", "ли", "либо", "наверное", "может",
        "больше", "меньше", "сам", "сама", "это", "что", "равно", "сейчас",
        "ничего", "никем", "никому", "обо", "об", "о", "этом", "этого", "эту", "этот",
    ];
    let mut tokens: Vec<(String, bool)> = Vec::new();
    let mut cur = String::new();
    let mut cur_cyr = false;
    for ch in text.chars() {
        let is_c = is_cyrillic_char(ch);
        if cur.is_empty() {
            cur.push(ch);
            cur_cyr = is_c;
        } else if is_c == cur_cyr {
            cur.push(ch);
        } else {
            tokens.push((std::mem::take(&mut cur), cur_cyr));
            cur.push(ch);
            cur_cyr = is_c;
        }
    }
    if !cur.is_empty() {
        tokens.push((cur, cur_cyr));
    }
    let n = tokens.len();
    for i in 0..n {
        if tokens[i].1 && is_second_person_sg_present_ru(&tokens[i].0) {
            if let Some(pl) = conjugate_ty_verb_to_vy(&tokens[i].0) {
                tokens[i].0 = pl;
            }
        }
    }
    let mut i = 0;
    while i < n {
        if tokens[i].1 && matches!(tokens[i].0.as_str(), "ты" | "Ты" | "ТЫ") {
            let prev_interj = {
                let mut p = i;
                let mut found = false;
                while p > 0 {
                    p -= 1;
                    if tokens[p].1 {
                        let plw = tokens[p].0.to_lowercase();
                        found = matches!(plw.as_str(), "ух" | "ох" | "ах" | "эх");
                        break;
                    }
                    if has_clause_break_punct(&tokens[p].0) {
                        break;
                    }
                }
                found
            };
            if prev_interj {
                i += 1;
                continue;
            }
            tokens[i].0 = match_case(&tokens[i].0, "вы");
            let mut j = i + 1;
            let mut steps = 0usize;
            while j < n && steps < 7 {
                if !tokens[j].1 {
                    let t = tokens[j].0.trim();
                    let is_ellipsis = t == "..." || t == ".." || t == "....";
                    if !is_ellipsis && has_clause_break_punct(&tokens[j].0) {
                        break;
                    }
                    j += 1;
                    continue;
                }
                let lw = tokens[j].0.to_lowercase();
                if GAP.contains(&lw.as_str()) {
                    if lw == "сам" || lw == "сама" {
                        tokens[j].0 = match_case(&tokens[j].0, "сами");
                    }
                    steps += 1;
                    j += 1;
                    continue;
                }
                if let Some(pl) = conjugate_ty_verb_to_vy(&tokens[j].0) {
                    tokens[j].0 = pl;
                }
                break;
            }
        }
        i += 1;
    }
    let mut out = String::with_capacity(text.len() + 8);
    for (tok, _) in tokens {
        out.push_str(&tok);
    }
    for &(from, to) in &[
        ("тебя", "вас"),
        ("тебе", "вам"),
        ("тобой", "вами"),
        ("тобою", "вами"),
        ("твой", "ваш"),
        ("твоя", "ваша"),
        ("твоё", "ваше"),
        ("твое", "ваше"),
        ("твои", "ваши"),
        ("твоего", "вашего"),
        ("твоей", "вашей"),
        ("твоему", "вашему"),
        ("твою", "вашу"),
        ("твоим", "вашим"),
        ("твоих", "ваших"),
        ("твоими", "вашими"),
    ] {
        out = replace_ru_word(&out, from, to);
    }
    let words_out: Vec<String> = out
        .split(|c: char| !is_cyrillic_char(c))
        .filter(|w| !w.is_empty())
        .map(|w| w.to_lowercase())
        .collect();
    let mut leftover_ty = false;
    for (wi, w) in words_out.iter().enumerate() {
        if w == "ты" && wi > 0 && matches!(words_out[wi - 1].as_str(), "ух" | "ох" | "ах" | "эх") {
            continue;
        }
        if matches!(
            w.as_str(),
            "ты" | "тебя" | "тебе" | "тобой" | "тобою" | "твой" | "твоя" | "твоё" | "твое"
                | "твои" | "твоего" | "твоей" | "твоему" | "твою" | "твоим" | "твоих" | "твоими"
        ) || is_second_person_sg_present_ru(w)
        {
            leftover_ty = true;
            break;
        }
    }
    if leftover_ty {
        return text.to_string();
    }
    out
}

pub(crate) fn fix_dialogue_ty(orig: &str, text: &str, force_ty: bool, listener: char) -> String {
    if has_plural_or_formal_en(orig) {
        return text.to_string();
    }
    const PAIRS: &[(&str, &str)] = &[
        ("Не останавливайтесь", "Не останавливайся"),
        ("не останавливайтесь", "не останавливайся"),
        ("Поцелуйте меня", "Поцелуй меня"),
        ("поцелуйте меня", "поцелуй меня"),
        ("Трахните меня", "Трахни меня"),
        ("трахните меня", "трахни меня"),
        ("Я вас люблю", "Я тебя люблю"),
        ("я вас люблю", "я тебя люблю"),
        ("Я вас хочу", "Я тебя хочу"),
        ("я вас хочу", "я тебя хочу"),
        ("Возьмите меня", "Возьми меня"),
        ("возьмите меня", "возьми меня"),
        ("Не трогайте меня", "Не трогай меня"),
        ("не трогайте меня", "не трогай меня"),
        ("Вы шутите", "Ты шутишь"),
        ("вы шутите", "ты шутишь"),
        ("Вы уверены?", "Ты уверен?"),
        ("вы уверены?", "ты уверен?"),
        ("Вы уверены", "Ты уверен"),
        ("вы уверены", "ты уверен"),
        ("Вы в порядке", "Ты в порядке"),
        ("вы в порядке", "ты в порядке"),
        ("Вы издеваетесь", "Ты издеваешься"),
        ("вы издеваетесь", "ты издеваешься"),
        ("Вы серьёзно", "Ты серьёзно"),
        ("вы серьёзно", "ты серьёзно"),
        ("Вы с ума сошли", "Ты в своём уме"),
        ("вы с ума сошли", "ты в своём уме"),
        ("Можете ли вы ", "Можешь "),
        ("можете ли вы ", "можешь "),
        ("Не могли бы вы ", "Можешь "),
        ("не могли бы вы ", "можешь "),
        ("Хотите ли вы ", "Хочешь "),
        ("хотите ли вы ", "хочешь "),
        ("Знаете ли вы", "Ты знаешь"),
        ("знаете ли вы", "ты знаешь"),
        ("Понимаете ли вы", "Ты понимаешь"),
        ("понимаете ли вы", "ты понимаешь"),
        ("Помните ли вы", "Ты помнишь"),
        ("помните ли вы", "ты помнишь"),
        ("Вы собираетесь ", "Ты собираешься "),
        ("вы собираетесь ", "ты собираешься "),
        ("Вы пытаетесь ", "Ты пытаешься "),
        ("вы пытаетесь ", "ты пытаешься "),
        ("Вы боитесь", "Ты боишься"),
        ("вы боитесь", "ты боишься"),
        ("Перестаньте ", "Перестань "),
        ("перестаньте ", "перестань "),
        ("Прекратите ", "Прекрати "),
        ("прекратите ", "прекрати "),
        ("Послушайте,", "Послушай,"),
        ("послушайте,", "послушай,"),
        ("Подождите", "Подожди"),
        ("подождите", "подожди"),
        ("Успокойтесь", "Успокойся"),
        ("успокойтесь", "успокойся"),
        ("Расслабьтесь", "Расслабься"),
        ("расслабьтесь", "расслабься"),
        ("Не волнуйтесь", "Не волнуйся"),
        ("не волнуйтесь", "не волнуйся"),
        ("Не переживайте", "Не переживай"),
        ("не переживайте", "не переживай"),
        ("Не пугайтесь", "Не пугайся"),
        ("не пугайтесь", "не пугайся"),
        ("Не стесняйтесь", "Не стесняйся"),
        ("не стесняйтесь", "не стесняйся"),
        ("Не теряйте ", "Не теряй "),
        ("не теряйте ", "не теряй "),
        ("рискните!", "рискни!"),
        ("Рискните!", "Рискни!"),
        ("воспользуйтесь своим шансом", "используй свой шанс"),
        ("используйте свой шанс", "используй свой шанс"),
        ("и говорите ", "и говори "),
        ("и обсудите ", "и обсуди "),
        ("Поговорите с ", "Поговори с "),
        ("поговорите с ", "поговори с "),
        ("Давайте по-быстрому", "Давай по-быстрому"),
        ("давайте по-быстрому", "давай по-быстрому"),
        ("Давайте закончим", "Давай закругляться"),
        ("давайте закончим", "давай закругляться"),
        ("Давайте отложим", "Давай отложим"),
        ("давайте отложим", "давай отложим"),
        ("Давайте перенесём", "Давай перенесём"),
        ("давайте перенесём", "давай перенесём"),
        ("Давайте уйдём", "Давай уйдём"),
        ("давайте уйдём", "давай уйдём"),
        ("Давайте попробуем", "Давай попробуем"),
        ("давайте попробуем", "давай попробуем"),
        ("Вам знакомо это имя", "Тебе знакомо это имя"),
        ("О чём вы думаете", "О чём ты думаешь"),
        ("о чём вы думаете", "о чём ты думаешь"),
        ("Что вы делаете", "Что ты делаешь"),
        ("что вы делаете", "что ты делаешь"),
        ("делайте всё, что хотите", "делай всё, что хочешь"),
        ("Вы можете ", "Ты можешь "),
        ("вы можете ", "ты можешь "),
        ("Вы хотите ", "Ты хочешь "),
        ("вы хотите ", "ты хочешь "),
        ("Вы знаете ", "Ты знаешь "),
        ("вы знаете ", "ты знаешь "),
        ("Вы знаете,", "Ты знаешь,"),
        ("вы знаете,", "ты знаешь,"),
        ("Вы думаете ", "Ты думаешь "),
        ("вы думаете ", "ты думаешь "),
        ("Вы думаете,", "Ты думаешь,"),
        ("вы думаете,", "ты думаешь,"),
        ("Вы помните ", "Ты помнишь "),
        ("вы помните ", "ты помнишь "),
        ("Вы понимаете", "Ты понимаешь"),
        ("вы понимаете", "ты понимаешь"),
        ("Вы видите ", "Ты видишь "),
        ("вы видите ", "ты видишь "),
        ("Вы слышите", "Ты слышишь"),
        ("вы слышите", "ты слышишь"),
        ("Вы выглядите ", "Ты выглядишь "),
        ("вы выглядите ", "ты выглядишь "),
        ("Вы чувствуете ", "Ты чувствуешь "),
        ("вы чувствуете ", "ты чувствуешь "),
        ("Вы идёте ", "Ты идёшь "),
        ("вы идёте ", "ты идёшь "),
        ("Вы говорите ", "Ты говоришь "),
        ("вы говорите ", "ты говоришь "),
        ("Вы будете ", "Ты будешь "),
        ("вы будете ", "ты будешь "),
        ("Вы сможете ", "Ты сможешь "),
        ("вы сможете ", "ты сможешь "),
        ("У вас ", "У тебя "),
        ("у вас ", "у тебя "),
        ("Для вас", "Для тебя"),
        ("для вас", "для тебя"),
        ("С вами", "С тобой"),
        ("с вами", "с тобой"),
        ("К вам", "К тебе"),
        ("к вам", "к тебе"),
        ("О вас", "О тебе"),
        ("о вас", "о тебе"),
        ("Вам нужно", "Тебе нужно"),
        ("вам нужно", "тебе нужно"),
        ("Вам придётся", "Тебе придётся"),
        ("вам придётся", "тебе придётся"),
        ("Вам придется", "Тебе придётся"),
        ("вам придется", "тебе придётся"),
        ("Вам не нужно", "Тебе не нужно"),
        ("вам не нужно", "тебе не нужно"),
        ("Вам нравится", "Тебе нравится"),
        ("вам нравится", "тебе нравится"),
        ("Я вам ", "Я тебе "),
        ("я вам ", "я тебе "),
        ("Посмотрите ", "Посмотри "),
        ("посмотрите ", "посмотри "),
        ("Посмотрите,", "Посмотри,"),
        ("посмотрите,", "посмотри,"),
        ("Скажите мне", "Скажи мне"),
        ("скажите мне", "скажи мне"),
        ("Помогите мне", "Помоги мне"),
        ("помогите мне", "помоги мне"),
        ("Дайте мне", "Дай мне"),
        ("дайте мне", "дай мне"),
        ("Поверьте мне", "Поверь мне"),
        ("поверьте мне", "поверь мне"),
        ("Простите меня", "Прости меня"),
        ("простите меня", "прости меня"),
        ("Извините меня", "Извини меня"),
        ("извините меня", "извини меня"),
        ("Извините за это", "Прости за это"),
        ("извините за это", "прости за это"),
        ("Простите за это", "Прости за это"),
        ("простите за это", "прости за это"),
        ("Извините...", "Прости..."),
        ("Извините.", "Прости."),
        ("Извините,", "Извини,"),
        ("Простите...", "Прости..."),
        ("Простите.", "Прости."),
        ("Простите,", "Прости,"),
        ("Вы больше не ", "Ты больше не "),
        ("вы больше не ", "ты больше не "),
        ("Вы в чёрном списке", "Ты в чёрном списке"),
        ("Вы в черном списке", "Ты в чёрном списке"),
        ("Подготовьте своё", "Подготовь своё"),
        ("подготовьте своё", "подготовь своё"),
        ("Подготовьте свой", "Подготовь свой"),
        ("подготовьте свой", "подготовь свой"),
        ("Не судите меня", "Не суди меня"),
        ("не судите меня", "не суди меня"),
        ("Не обольщайтесь", "Не обольщайся"),
        ("не обольщайтесь", "не обольщайся"),
        ("Закончите это предложение", "Договаривай"),
        ("Не делайте это странным", "Не нагнетай"),
        ("не делайте это странным", "не нагнетай"),
        ("Присядьте", "Присаживайся"),
        ("присядьте", "присаживайся"),
        ("Лягте ", "Ложись "),
        ("лягте ", "ложись "),
        ("Нажмите на спусковой крючок", "Нажми на курок"),
        ("нажмите на спусковой крючок", "нажми на курок"),
        ("Вы помните", "Ты помнишь"),
        ("вы помните", "ты помнишь"),
        ("от вас", "от тебя"),
        ("От вас", "От тебя"),
        ("Не бойтесь", "Не бойся"),
        ("не бойтесь", "не бойся"),
        ("Не уходите", "Не уходи"),
        ("не уходите", "не уходи"),
        ("Не торопитесь", "Не торопись"),
        ("не торопитесь", "не торопись"),
        ("Не забывайте", "Не забывай"),
        ("не забывайте", "не забывай"),
        ("Не забудьте", "Не забудь"),
        ("не забудьте", "не забудь"),
        ("Берегите себя", "Береги себя"),
        ("берегите себя", "береги себя"),
        ("А вы?", "А ты?"),
        ("а вы?", "а ты?"),
        ("Скажите, что вы хотите", "Говори, что хочешь"),
        ("скажите, что вы хотите", "говори, что хочешь"),
        ("Вы должны быть благодарны", "Ты должен быть благодарен"),
        ("вы должны быть благодарны", "ты должен быть благодарен"),
        ("Не принимайте это на свой счёт", "Не принимай это на свой счёт"),
        ("не принимайте это на свой счёт", "не принимай это на свой счёт"),
    ];
    let mut s = text.to_string();
    for &(from, to) in PAIRS {
        s = crate::translate::renpy::voice::replace_ru_phrase(&s, from, to);
    }
    let has_ty = s
        .split(|c: char| !is_cyrillic_char(c))
        .any(|w| {
            matches!(
                w.to_lowercase().as_str(),
                "ты" | "тебя" | "тебе" | "тобой" | "тобою" | "твой" | "твоя" | "твоё" | "твое"
                    | "твои" | "твоего" | "твоей" | "твоему" | "твою" | "твоим" | "твоих" | "твоими"
                    | "перестань" | "послушай" | "посмотри" | "смотри" | "скажи" | "подожди" | "возьми"
                    | "сделай" | "отойди" | "отпусти" | "прекрати" | "поверь" | "прости" | "извини"
                    | "успокойся" | "расслабься" | "заткнись" | "убирайся" | "шевелись" | "забудь" | "попробуй"
            )
        });
    let align_ty = force_ty || has_ty;
    if align_ty {
        let orig_low = en_lower(orig);
        let collective = ["your team", "your group", "your club", "your gang", "your squad"]
            .iter()
            .any(|p| orig_low.contains(p));
        if !collective {
            for &(from, to) in &[
                ("ваш", "твой"),
                ("ваша", "твоя"),
                ("ваше", "твоё"),
                ("ваши", "твои"),
                ("вашего", "твоего"),
                ("вашей", "твоей"),
                ("вашему", "твоему"),
                ("вашу", "твою"),
                ("вашим", "твоим"),
                ("ваших", "твоих"),
                ("вашими", "твоими"),
                ("вашем", "твоём"),
            ] {
                if s.to_lowercase().contains(from) {
                    s = replace_ru_word(&s, from, to);
                }
            }
        }
        if s.to_lowercase().contains("помните") {
            let is_q = orig.contains('?')
                || orig_low.contains("do you remember")
                || orig_low.contains("did you remember")
                || orig_low.contains("don't you remember")
                || orig_low.contains("remember when");
            s = replace_ru_word(&s, "помните", if is_q { "помнишь" } else { "помни" });
        }
        s = singularize_mixed_imperatives_ru(&s, align_ty, !collective, listener);
    }
    s
}

fn singularize_mixed_imperatives_ru(text: &str, force_ty: bool, replace_vash: bool, listener: char) -> String {
    const NOUN_STOP: &[&str] = &["сайте", "байте", "лайте", "файте", "кайте", "тайте"];
    const TE_VERBS: &[&str] = &[
        "отправьте", "забудьте", "будьте", "верьте", "ставьте", "оставьте",
        "приготовьте", "поправьте", "добавьте", "представьте", "проверьте",
        "поверьте", "поставьте", "доставьте", "уберите", "пощадите", "посмотрите",
        "скажите", "помогите", "подождите", "возьмите", "идите", "пойдите",
        "приходите", "уходите", "заходите", "выходите", "позвоните", "напишите",
        "покажите", "расскажите", "держите", "живите", "говорите",
        "найдите", "сожгите", "подойдите", "выберите", "заберите", "подберите",
        "соберите", "примите", "снимите", "поднимите", "обнимите", "принесите",
        "отнесите", "положите", "позовите", "отпустите", "пустите", "пропустите",
        "запомните", "вспомните", "напомните", "подожгите", "запишите", "прочтите",
        "проглотите", "переместите", "выведите", "обратите", "цените", "тратьте", "поймите",
        "извините", "пришлите", "позвольте", "назовите", "посетите", "заслужите",
        "продолжите", "закончите", "повторите", "простите", "закройте", "откройте",
        "укройте", "помойте", "вымойте", "спойте", "налейте", "разбейте", "убейте",
        "выпейте", "ответьте", "встретьте", "заметьте", "бросьте", "сядьте", "встаньте",
        "достаньте", "перестаньте", "учтите", "почтите", "схватите", "впустите",
        "включите", "выключите", "изучите", "научите", "попросите", "спросите",
        "зайдите", "прикончите", "сотрите", "выйдите", "войдите", "перейдите",
        "обойдите", "отойдите", "пройдите", "догоните", "прогоните", "вытрите",
        "протрите", "отоприте", "заприте", "умрите", "прожгите",
    ];
    const TES_SOFT: &[&str] = &[
        "готовьтесь", "избавьтесь", "расслабьтесь", "подвиньтесь", "сосредоточьтесь", "приготовьтесь",
        "прославьтесь", "останьтесь", "двиньтесь", "оденьтесь", "разденьтесь", "устройтесь",
        "успокойтесь", "бойтесь", "познакомьтесь",
    ];
    const TES_I: &[&str] = &[
        "остановитесь", "садитесь", "ложитесь", "повернитесь", "улыбнитесь",
        "присоединитесь", "оглянитесь", "отвернитесь",
        "притворитесь", "откажитесь", "относитесь", "молитесь", "заткнитесь",
        "держитесь", "вернитесь", "согласитесь", "убедитесь", "разберитесь",
        "поторопитесь", "торопитесь",
    ];
    let pre_converted = if force_ty {
        convert_vy_clauses_to_ty(text, true, listener)
    } else {
        text.to_string()
    };
    let mut out = String::with_capacity(pre_converted.len());
    let mut chars = pre_converted.char_indices().peekable();
    while let Some((start, c)) = chars.next() {
        if is_cyrillic_char(c) {
            let mut end = start + c.len_utf8();
            while let Some(&(idx, nc)) = chars.peek() {
                if is_cyrillic_char(nc) {
                    end = idx + nc.len_utf8();
                    chars.next();
                } else {
                    break;
                }
            }
            let w = &pre_converted[start..end];
            let lw = w.to_lowercase();
            let clen = lw.chars().count();
            if !NOUN_STOP.contains(&lw.as_str())
                && clen >= 6
                && (lw.ends_with("айте") || lw.ends_with("яйте") || lw.ends_with("уйте") || lw.ends_with("ейте"))
            {
                out.push_str(&w[..w.len() - "те".len()]);
            } else if clen >= 8
                && (lw.ends_with("айтесь") || lw.ends_with("яйтесь") || lw.ends_with("уйтесь") || lw.ends_with("ейтесь"))
            {
                out.push_str(&w[..w.len() - "тесь".len()]);
                out.push_str("ся");
            } else if TE_VERBS.contains(&lw.as_str()) {
                out.push_str(&w[..w.len() - "те".len()]);
            } else if TES_SOFT.contains(&lw.as_str()) {
                out.push_str(&w[..w.len() - "тесь".len()]);
                out.push_str("ся");
            } else if TES_I.contains(&lw.as_str()) {
                let clause_has_esli = lw == "относитесь"
                    && out
                        .rsplit(|ch: char| matches!(ch, '.' | '!' | '?' | ';' | ':' | '\n'))
                        .next()
                        .unwrap_or("")
                        .to_lowercase()
                        .split(|ch: char| !is_cyrillic_char(ch))
                        .any(|tok| tok == "если");
                if clause_has_esli {
                    out.push_str(&match_case(w, "относишься"));
                } else {
                    out.push_str(&w[..w.len() - "тесь".len()]);
                    out.push_str("сь");
                }
            } else {
                out.push_str(w);
            }
        } else {
            out.push(c);
        }
    }
    let has_ty = ["ты", "тебя", "тебе", "твой", "твоя", "твоё", "твои", "давай", "следуй", "расслабься", "перестань", "попробуй", "садись", "ложись"]
        .iter()
        .any(|w| {
            out.split(|c: char| !is_cyrillic_char(c))
                .any(|tok| tok.eq_ignore_ascii_case(w) || tok.to_lowercase() == *w)
        });
    if force_ty || has_ty {
        out = convert_vy_clauses_to_ty(&out, force_ty, listener);
        out = replace_ru_word(&out, "вам", "тебе");
        out = replace_ru_word(&out, "вас", "тебя");
        out = replace_ru_word(&out, "вами", "тобой");
        if replace_vash {
            for &(from, to) in &[
                ("ваш", "твой"),
                ("ваша", "твоя"),
                ("ваше", "твоё"),
                ("ваши", "твои"),
                ("вашего", "твоего"),
                ("вашей", "твоей"),
                ("вашему", "твоему"),
                ("вашу", "твою"),
                ("вашим", "твоим"),
                ("ваших", "твоих"),
                ("вашими", "твоими"),
                ("вашем", "твоём"),
            ] {
                out = replace_ru_word(&out, from, to);
            }
        }
        out = out.replace("быть слепыми", "быть слепым");
    }
    out
}

fn split_lead_renpy_tags(s: &str) -> (&str, &str) {
    let bytes = s.as_bytes();
    let mut i = 0usize;
    while i < bytes.len() {
        while i < bytes.len() && bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        if i < bytes.len() && bytes[i] == b'{' {
            if let Some(rel) = s[i..].find('}') {
                i += rel + 1;
                continue;
            }
        }
        break;
    }
    (&s[..i], &s[i..])
}

fn fix_menu_choice(orig: &str, text: &str) -> String {
    let (_, orig_body) = split_lead_renpy_tags(orig.trim());
    let ot = orig_body.trim();
    if ot.starts_with('"') || ot.starts_with('\'') || ot.to_ascii_lowercase().starts_with("bless you") {
        return text.to_string();
    }
    let (lead_tags, body) = split_lead_renpy_tags(text);
    let (lead_tags, body) = match body.strip_prefix('(') {
        Some(rest) if ot.starts_with('(') => (&text[..lead_tags.len() + 1], rest),
        _ => (lead_tags, body),
    };
    const LEADS: &[(&str, &str)] = &[
        ("Поговорите ", "Поговорить "),
        ("Поговори ", "Поговорить "),
        ("Поцелуйте ", "Поцеловать "),
        ("Поцелуй ", "Поцеловать "),
        ("Посмотрите ", "Посмотреть "),
        ("Посмотри ", "Посмотреть "),
        ("Смотрите, ", "Смотреть, "),
        ("Смотри, ", "Смотреть, "),
        ("Смотрите ", "Смотреть "),
        ("Смотри ", "Смотреть "),
        ("Спросите ", "Спросить "),
        ("Спроси ", "Спросить "),
        ("Скажите ", "Сказать "),
        ("Скажи ", "Сказать "),
        ("Возьмите ", "Взять "),
        ("Возьми ", "Взять "),
        ("Откройте ", "Открыть "),
        ("Открой ", "Открыть "),
        ("Закройте ", "Закрыть "),
        ("Закрой ", "Закрыть "),
        ("Подойдите ", "Подойти "),
        ("Подойди ", "Подойти "),
        ("Уйдите ", "Уйти "),
        ("Уйди ", "Уйти "),
        ("Останьтесь ", "Остаться "),
        ("Останься ", "Остаться "),
        ("Попробуйте ", "Попробовать "),
        ("Попробуй ", "Попробовать "),
        ("Помогите ", "Помочь "),
        ("Помоги ", "Помочь "),
        ("Расскажите ", "Рассказать "),
        ("Расскажи ", "Рассказать "),
        ("Покажите ", "Показать "),
        ("Покажи ", "Показать "),
        ("Дайте ", "Дать "),
        ("Дай ", "Дать "),
        ("Идите ", "Пойти "),
        ("Иди ", "Пойти "),
        ("Следуйте ", "Проследовать "),
        ("Проверьте ", "Проверить "),
        ("Проверь ", "Проверить "),
        ("Выберите ", "Выбрать "),
        ("Выбери ", "Выбрать "),
        ("Остановитесь", "Остановиться"),
        ("Согласитесь", "Согласиться"),
        ("Откажитесь", "Отказаться"),
        ("Обнимите ", "Обнять "),
        ("Обними ", "Обнять "),
        ("Обнимаю ", "Обнять "),
        ("Вернитесь ", "Вернуться "),
        ("Вернись ", "Вернуться "),
        ("Позвоните ", "Позвонить "),
        ("Позвони ", "Позвонить "),
        ("Оставьте ", "Оставить "),
        ("Оставь ", "Оставить "),
        ("Проявите ", "Проявить "),
        ("Прояви ", "Проявить "),
        ("Позвольте ", "Позволить "),
        ("Позволь ", "Позволить "),
        ("Будь серьёзен", "Быть серьёзным"),
        ("Будь серьезен", "Быть серьёзным"),
        ("Будь осторожен", "Быть осторожным"),
        ("Будь честен", "Быть честным"),
        ("Будь добр", "Быть добрым"),
        ("Будь вежлив", "Быть вежливым"),
        ("Будь спокоен", "Быть спокойным"),
        ("Будь терпелив", "Быть терпеливым"),
        ("Будь уверен", "Быть уверенным"),
        ("Будь готов", "Быть готовым"),
        ("Будь силён", "Быть сильным"),
        ("Будь смел", "Быть смелым"),
        ("Будь скромен", "Быть скромным"),
        ("Будь груб", "Быть грубым"),
        ("Будь мил", "Быть милым"),
        ("Заплатите ", "Заплатить "),
        ("Заплати ", "Заплатить "),
        ("Прикоснитесь ", "Прикоснуться "),
        ("Снимите ", "Снять "),
        ("Вставьте ", "Вставить "),
        ("Лижите ", "Вылизать "),
        ("Вылижите ", "Вылизать "),
        ("Пососите ", "Пососать "),
        ("Трахните ", "Трахнуть "),
        ("Шлёпните ", "Шлёпнуть "),
        ("Отшлёпайте ", "Отшлёпать "),
        ("Придушите ", "Придушить "),
        ("Кончите ", "Кончить "),
        ("Вытащите ", "Вытащить "),
        ("Продолжайте ", "Продолжить "),
        ("Переверните ", "Перевернуть "),
        ("Толкните ", "Толкнуть "),
        ("Прижмите ", "Прижать "),
        ("Разденьте ", "Раздеть "),
        ("Раздевайтесь", "Раздеться"),
        ("Наденьте ", "Надеть "),
        ("Позвоните ", "Позвонить "),
        ("Напишите ", "Написать "),
        ("Отправьте ", "Отправить "),
        ("Пригласите ", "Пригласить "),
        ("Извинитесь", "Извиниться"),
        ("Признайтесь", "Признаться"),
        ("Соврите", "Соврать"),
        ("Улыбнитесь", "Улыбнуться"),
        ("Подмигните", "Подмигнуть"),
    ];
    for &(from, to) in LEADS {
        if let Some(rest) = body.strip_prefix(from) {
            return format!("{lead_tags}{}", crate::translate::renpy::learned::second_order(&format!("{to}{rest}")));
        }
    }
    let act = crate::translate::renpy::learned::order_to_action(body)
        .or_else(|| crate::translate::renpy::learned::order_by_forms(ot, body))
        .or_else(|| body.strip_prefix("Будь ").map(|rest| format!("Быть {rest}")));
    if let Some(act) = act {
        return format!("{lead_tags}{}", crate::translate::renpy::learned::second_order(&act));
    }
    text.to_string()
}

fn renpy_tags_valid(s: &str) -> bool {
    let chars: Vec<char> = s.chars().collect();
    let n = chars.len();
    let mut i = 0usize;
    let mut stack: Vec<String> = Vec::new();
    while i < n {
        if chars[i] == '{' {
            if i + 1 < n && chars[i + 1] == '{' {
                i += 2;
                continue;
            }
            let Some(rel_end) = chars[i + 1..].iter().position(|&c| c == '}') else {
                return false;
            };
            let end = i + 1 + rel_end;
            let body: String = chars[i + 1..end].iter().collect();
            let b = body.trim();
            if let Some(rest) = b.strip_prefix('/') {
                let tag = rest.split('=').next().unwrap_or("").trim().to_ascii_lowercase();
                if tag.is_empty() {
                    if stack.pop().is_none() {
                        return false;
                    }
                } else {
                    match stack.last() {
                        Some(top) if top == &tag => {
                            stack.pop();
                        }
                        _ => return false,
                    }
                }
            } else {
                let tag = b.split('=').next().unwrap_or("").trim().to_ascii_lowercase();
                if matches!(
                    tag.as_str(),
                    "b" | "i" | "u" | "s" | "color" | "size" | "font" | "alpha" | "outlinecolor" | "a" | "k" | "cps" | "plain" | "rt" | "rb" | "sc" | "alt" | "noalt"
                ) {
                    stack.push(tag);
                }
            }
            i = end + 1;
            continue;
        }
        i += 1;
    }
    stack.is_empty()
}

fn format_placeholders_match(orig: &str, tr: &str) -> bool {
    let extract = |s: &str| -> Vec<String> {
        let b = s.as_bytes();
        let mut out = Vec::new();
        let mut i = 0usize;
        while i < b.len() {
            if b[i] == b'%' {
                if i + 1 < b.len() && b[i + 1] == b'%' {
                    i += 2;
                    continue;
                }
                if i + 1 < b.len() && b[i + 1] == b'(' {
                    if let Some(end) = s[i + 2..].find(')') {
                        let mut after = i + 2 + end + 1;
                        while after < b.len() && matches!(b[after], b'-' | b'+' | b'#' | b'.' | b'0'..=b'9') {
                            after += 1;
                        }
                        if after < b.len() && matches!(b[after], b's' | b'd' | b'f' | b'i' | b'r') {
                            out.push(s[i..=after].to_string());
                            i = after + 1;
                            continue;
                        }
                    }
                } else {
                    let mut after = i + 1;
                    while after < b.len() && matches!(b[after], b'-' | b'+' | b'#' | b'.' | b'0'..=b'9') {
                        after += 1;
                    }
                    if after < b.len() && matches!(b[after], b's' | b'd' | b'f' | b'i' | b'r') {
                        out.push(s[i..=after].to_string());
                        i = after + 1;
                        continue;
                    }
                }
            }
            i += 1;
        }
        out.sort();
        out
    };
    extract(orig) == extract(tr)
}

fn find_untranslated_common_en(orig: &str, tr: &str) -> Vec<String> {
    const ALLOWED_LOANS: &[&str] = &[
        "ok", "okay", "vip", "rpg", "npc", "fps", "cpu", "gpu", "pdf", "url", "app", "pro",
        "max", "mini", "plus", "club", "bar", "pub", "spa", "sex", "top", "pop", "rap", "rock",
        "jazz", "boss", "game", "start", "stop", "menu", "save", "load", "auto", "skip", "back",
        "exit", "quit", "play", "music", "audio", "video", "photo", "email", "mail", "chat",
        "post", "like", "link", "site", "web", "online", "wifi", "phone", "smart", "super",
        "mega", "ultra", "cyber", "neon", "star", "bro", "dude", "hey", "wow", "oops", "hmm",
        "ugh", "meh", "nah", "yep", "yup", "nope", "bye", "hello", "enter", "space", "shift",
        "ctrl", "alt", "tab", "esc",
    ];
    let bd = base_dict();
    let nd = names_dict();
    let mut toks: Vec<(String, usize, usize)> = Vec::new();
    let chars: Vec<char> = tr.chars().collect();
    let mut in_tag = false;
    let mut idx = 0usize;
    while idx < chars.len() {
        let c = chars[idx];
        if c == '{' || c == '[' || c == '⟦' {
            in_tag = true;
            idx += 1;
            continue;
        }
        if in_tag {
            if c == '}' || c == ']' || c == '⟧' {
                in_tag = false;
            }
            idx += 1;
            continue;
        }
        if c.is_ascii_alphabetic() {
            let start = idx;
            while idx < chars.len() && chars[idx].is_ascii_alphabetic() {
                idx += 1;
            }
            let w: String = chars[start..idx].iter().collect();
            toks.push((w, start, idx));
        } else {
            idx += 1;
        }
    }
    let is_title_tok = |w: &str| w.len() >= 2 && w.chars().next().is_some_and(|ch| ch.is_ascii_uppercase());
    let mut found = Vec::new();
    for t in 0..toks.len() {
        let (ref word, start, end) = toks[t];
        if word.len() < 3 || !word.chars().next().is_some_and(|ch| ch.is_ascii_uppercase()) {
            continue;
        }
        let prev_title = t > 0
            && is_title_tok(&toks[t - 1].0)
            && chars[toks[t - 1].2..start].iter().all(|c| c.is_whitespace() || *c == '-');
        let next_title = t + 1 < toks.len()
            && is_title_tok(&toks[t + 1].0)
            && chars[end..toks[t + 1].1].iter().all(|c| c.is_whitespace() || *c == '-');
        if prev_title || next_title {
            continue;
        }
        let lw = word.to_ascii_lowercase();
        let is_common = bd.contains_key(lw.as_str())
            || matches!(lw.as_str(), "fucking" | "fuckin" | "freaking" | "goddamn");
        if is_common
            && !ALLOWED_LOANS.contains(&lw.as_str())
            && !nd.contains_key(word.as_str())
            && contains_en_word(&orig.to_ascii_lowercase(), &lw)
            && !found.contains(word)
        {
            found.push(word.clone());
        }
    }
    found
}

fn lowercase_en_words(shielded: &str, targets: &[String]) -> String {
    let mut out = String::with_capacity(shielded.len());
    let mut in_tok = false;
    let mut word = String::new();
    for c in shielded.chars() {
        if c == '⟦' {
            if !word.is_empty() {
                if targets.iter().any(|t| t == &word) {
                    out.push_str(&word.to_ascii_lowercase());
                } else {
                    out.push_str(&word);
                }
                word.clear();
            }
            in_tok = true;
            out.push(c);
            continue;
        }
        if in_tok {
            if c == '⟧' {
                in_tok = false;
            }
            out.push(c);
            continue;
        }
        if c.is_ascii_alphabetic() {
            word.push(c);
        } else {
            if !word.is_empty() {
                if targets.iter().any(|t| t == &word) {
                    out.push_str(&word.to_ascii_lowercase());
                } else {
                    out.push_str(&word);
                }
                word.clear();
            }
            out.push(c);
        }
    }
    if !word.is_empty() {
        if targets.iter().any(|t| t == &word) {
            out.push_str(&word.to_ascii_lowercase());
        } else {
            out.push_str(&word);
        }
    }
    out
}

fn restore_lead_cap_ru(orig: &str, tr: &str) -> String {
    let (_, ob) = split_lead_renpy_tags(orig.trim());
    let orig_up = ob.chars().next().is_some_and(|c| c.is_ascii_uppercase());
    if !orig_up {
        return tr.to_string();
    }
    let (lt, tb) = split_lead_renpy_tags(tr);
    let mut chs = tb.chars();
    let Some(first) = chs.next() else { return tr.to_string() };
    if first.is_lowercase() {
        format!("{lt}{}{}", first.to_uppercase(), chs.as_str())
    } else {
        tr.to_string()
    }
}

fn translation_is_suspect(orig: &str, tr: &str) -> bool {
    let t = tr.trim();
    if t.is_empty() || t.contains('⟦') || t.contains('⟧') {
        return true;
    }
    if orig.matches('{').count() != t.matches('{').count()
        || orig.matches('}').count() != t.matches('}').count()
        || orig.matches('[').count() != t.matches('[').count()
        || orig.matches(']').count() != t.matches(']').count()
    {
        return true;
    }
    if orig.contains('{') && renpy_tags_valid(orig) && !renpy_tags_valid(t) {
        return true;
    }
    if orig.contains('%') && !format_placeholders_match(orig, t) {
        return true;
    }
    let mut en_run = 0usize;
    let mut in_tag = false;
    let mut word = String::new();
    for c in shield_angle_tags(t, &mut Vec::new()).chars() {
        if c == '{' || c == '[' {
            in_tag = true;
            word.clear();
            continue;
        }
        if in_tag {
            if c == '}' || c == ']' {
                in_tag = false;
            }
            continue;
        }
        if c.is_ascii_alphabetic() {
            word.push(c);
        } else {
            if word.len() >= 3 {
                en_run += 1;
                if en_run >= 5 {
                    return true;
                }
            } else if is_cyrillic_char(c) {
                en_run = 0;
            }
            word.clear();
        }
    }
    if word.len() >= 3 && en_run + 1 >= 5 {
        return true;
    }
    false
}

pub(crate) fn match_case(orig: &str, ru: &str) -> String {
    let trimmed = orig.trim();
    if trimmed.is_empty() || ru.is_empty() {
        return ru.to_string();
    }
    let alpha: Vec<char> = trimmed.chars().filter(|c| c.is_alphabetic()).collect();
    if !alpha.is_empty() && alpha.iter().all(|c| c.is_uppercase()) && alpha.len() >= 2 {
        return ru.to_uppercase();
    }
    if alpha.first().map(|c| c.is_uppercase()).unwrap_or(false) {
        let mut chs = ru.chars();
        if let Some(first) = chs.next() {
            let mut out = String::with_capacity(ru.len() + 2);
            for up in first.to_uppercase() {
                out.push(up);
            }
            out.push_str(chs.as_str());
            return out;
        }
    }
    ru.to_string()
}

pub(crate) fn is_cyrillic_char(c: char) -> bool {
    ('\u{0400}'..='\u{04FF}').contains(&c)
}

pub(crate) fn replace_ru_word(text: &str, from: &str, to: &str) -> String {
    let chars: Vec<char> = text.chars().collect();
    let needle: Vec<char> = from.chars().collect();
    let nlen = needle.len();
    let len = chars.len();
    if nlen == 0 || len < nlen {
        return text.to_string();
    }
    let mut out = String::with_capacity(text.len());
    let mut i = 0;
    let mut in_tag = false;
    let mut changed = false;
    while i < len {
        if chars[i] == '{' || chars[i] == '[' {
            in_tag = true;
            out.push(chars[i]);
            i += 1;
            continue;
        }
        if in_tag {
            if chars[i] == '}' || chars[i] == ']' {
                in_tag = false;
            }
            out.push(chars[i]);
            i += 1;
            continue;
        }
        if i + nlen <= len {
            let prev_ok = i == 0 || !is_cyrillic_char(chars[i - 1]);
            let next_ok = i + nlen == len || !is_cyrillic_char(chars[i + nlen]);
            if prev_ok && next_ok {
                let mut eq = true;
                for k in 0..nlen {
                    if chars[i + k].to_lowercase().next() != needle[k].to_lowercase().next() {
                        eq = false;
                        break;
                    }
                }
                if eq {
                    let cap = chars[i].is_uppercase();
                    if cap {
                        let mut tc = to.chars();
                        if let Some(f) = tc.next() {
                            for up in f.to_uppercase() {
                                out.push(up);
                            }
                            out.push_str(tc.as_str());
                        }
                    } else {
                        out.push_str(to);
                    }
                    i += nlen;
                    changed = true;
                    continue;
                }
            }
        }
        out.push(chars[i]);
        i += 1;
    }
    if changed { out } else { text.to_string() }
}

pub(crate) fn contains_en_word(haystack_lower: &str, word: &str) -> bool {
    let bytes = haystack_lower.as_bytes();
    let wb = word.as_bytes();
    if wb.is_empty() || bytes.len() < wb.len() {
        return false;
    }
    let mut start = 0;
    while let Some(pos) = haystack_lower[start..].find(word) {
        let idx = start + pos;
        let prev_ok = idx == 0 || !bytes[idx - 1].is_ascii_alphanumeric();
        let end = idx + wb.len();
        let next_ok = end == bytes.len() || !bytes[end].is_ascii_alphanumeric();
        if prev_ok && next_ok {
            return true;
        }
        start = idx + 1;
    }
    false
}

fn drop_dot_comma_unless_abbrev(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut rest = s;
    while let Some(idx) = rest.find(".,") {
        let before = &rest[..idx];
        let token: String = before.chars().rev().take_while(|c| c.is_alphanumeric() || *c == '.').collect();
        let last_seg = token.split('.').next().unwrap_or("");
        let abbrev = !last_seg.is_empty() && (last_seg.chars().count() <= 2 || token.contains('.'));
        out.push_str(before);
        out.push_str(if abbrev { ".," } else { "." });
        rest = &rest[idx + 2..];
    }
    out.push_str(rest);
    out
}

fn fix_ru_punctuation(text: &str) -> String {
    let mut s = text.to_string();
    for (bad, good) in [
        (",.", "."),
        (",!", "!"),
        (",?", "?"),
        (",,", ","),
    ] {
        if s.contains(bad) {
            s = s.replace(bad, good);
        }
    }
    s = drop_dot_comma_unless_abbrev(&s);
    s = drop_space_before_closing_punct(&s);

    let chars: Vec<char> = s.chars().collect();
    let mut spaced = String::with_capacity(s.len() + 8);
    let mut brace_depth = 0usize;
    let mut bracket_depth = 0usize;
    for i in 0..chars.len() {
        let c = chars[i];
        if c == '{' {
            brace_depth += 1;
        } else if c == '}' {
            brace_depth = brace_depth.saturating_sub(1);
        } else if c == '[' {
            bracket_depth += 1;
        } else if c == ']' {
            bracket_depth = bracket_depth.saturating_sub(1);
        }
        spaced.push(c);
        if brace_depth == 0
            && bracket_depth == 0
            && matches!(c, ',' | ';' | ':' | '!' | '?')
        {
            if let Some(&next) = chars.get(i + 1) {
                if is_cyrillic_char(next) {
                    spaced.push(' ');
                }
            }
        }
    }

    let mut out = String::with_capacity(spaced.len() + 8);
    let mut i = 0usize;
    let mut b_depth = 0usize;
    let mut k_depth = 0usize;
    let mut last_word_start = 0usize;
    let mut in_cyr_word = false;

    while i < spaced.len() {
        let ch = spaced[i..].chars().next().unwrap();
        let clen = ch.len_utf8();
        if ch == '{' {
            b_depth += 1;
            in_cyr_word = false;
            out.push(ch);
            i += clen;
            continue;
        }
        if ch == '}' {
            b_depth = b_depth.saturating_sub(1);
            in_cyr_word = false;
            out.push(ch);
            i += clen;
            continue;
        }
        if ch == '[' {
            k_depth += 1;
            in_cyr_word = false;
            out.push(ch);
            i += clen;
            continue;
        }
        if ch == ']' {
            k_depth = k_depth.saturating_sub(1);
            in_cyr_word = false;
            out.push(ch);
            i += clen;
            continue;
        }

        if ch == ' ' && b_depth == 0 && k_depth == 0 && in_cyr_word {
            let prev_word = spaced[last_word_start..i].to_lowercase();
            let rest = &spaced[i + 1..];
            let next_word = rest
                .split(|c: char| !is_cyrillic_char(c))
                .next()
                .unwrap_or("")
                .to_lowercase();
            let need_comma = match next_word.as_str() {
                "но" => !matches!(prev_word.as_str(), "и" | "а" | "но"),
                "чтобы" => !matches!(
                    prev_word.as_str(),
                    "для" | "того" | "так" | "то" | "да" | "и" | "а" | "но" | "или" | "лишь" | "не" | "ради"
                        | "просто" | "только" | "именно" | "даже" | "хотя"
                ),
                "потому" => {
                    rest.to_lowercase().starts_with("потому что")
                        && !matches!(
                            prev_word.as_str(),
                            "и" | "а" | "но" | "не" | "просто" | "лишь" | "только" | "именно" | "это"
                                | "основном" | "отчасти" | "частично" | "всё" | "все" | "раз" | "даже"
                        )
                }
                "который" | "которая" | "которое" | "которые" | "которого" | "которой"
                | "которых" | "которому" | "которым" | "которую" | "которыми" => !matches!(
                    prev_word.as_str(),
                    "в" | "во" | "на" | "с" | "со" | "из" | "о" | "об" | "обо" | "по" | "к"
                        | "ко" | "от" | "ото" | "у" | "за" | "при" | "для" | "через" | "про"
                        | "над" | "под" | "подо" | "перед" | "передо" | "между" | "без"
                        | "до" | "после" | "кроме" | "вместо" | "ради" | "возле" | "около"
                        | "вокруг" | "среди" | "против" | "мимо" | "и" | "а" | "но" | "или"
                ),
                _ => false,
            };
            if need_comma {
                out.push(',');
            }
            in_cyr_word = false;
            out.push(' ');
            i += 1;
            continue;
        }

        if is_cyrillic_char(ch) {
            if !in_cyr_word {
                last_word_start = i;
                in_cyr_word = true;
            }
        } else {
            in_cyr_word = false;
        }
        out.push(ch);
        i += clen;
    }
    out
}

fn sentence_start_at(s: &str, idx: usize) -> bool {
    let before = s[..idx].trim_end_matches(' ');
    before.is_empty() || (before.len() < idx && before.ends_with(['.', '!', '?', '…']))
}

fn has_sentence(text: &str, sentence: &str) -> bool {
    let mut start = 0;
    while let Some(p) = text[start..].find(sentence) {
        let idx = start + p;
        let end = idx + sentence.len();
        let next_ok = end == text.len() || text[end..].starts_with(' ');
        if sentence_start_at(text, idx) && next_ok {
            return true;
        }
        start = idx + 1;
        while !text.is_char_boundary(start) {
            start += 1;
        }
    }
    false
}

fn replace_sentence(text: &str, bad: &str, good: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest_start = 0;
    let mut start = 0;
    while let Some(p) = text[start..].find(bad) {
        let idx = start + p;
        let end = idx + bad.len();
        let next_ok = end == text.len() || text[end..].starts_with(' ');
        if sentence_start_at(text, idx) && next_ok {
            out.push_str(&text[rest_start..idx]);
            out.push_str(good);
            rest_start = end;
            start = end;
        } else {
            start = idx + bad.chars().next().map(|c| c.len_utf8()).unwrap_or(1);
        }
    }
    out.push_str(&text[rest_start..]);
    out
}

fn replace_before_punct(text: &str, from: &str, to: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(idx) = rest.find(from) {
        let after = &rest[idx + from.len()..];
        out.push_str(&rest[..idx]);
        if after.starts_with([',', '.', '…', '-', '—', '!', '?']) || after.is_empty() {
            out.push_str(to);
        } else {
            out.push_str(from);
        }
        rest = after;
    }
    out.push_str(rest);
    out
}

fn drop_space_before_closing_punct(s: &str) -> String {
    let chars: Vec<char> = s.chars().collect();
    let mut out = String::with_capacity(s.len());
    let mut i = 0;
    while i < chars.len() {
        let c = chars[i];
        if c == ' ' {
            if let Some(&p) = chars.get(i + 1) {
                if matches!(p, ',' | '.' | '!' | '?' | ':' | ';' | '…') {
                    let mut j = i + 1;
                    while j < chars.len() && matches!(chars[j], '.' | '…') {
                        j += 1;
                    }
                    let after_punct = j > i + 1 && out.chars().last().map(|b| !b.is_alphanumeric() && !matches!(b, '"' | '»' | ')' | '*')).unwrap_or(true);
                    let opens_fragment = after_punct || (j > i + 1 && chars.get(j).map(|n| n.is_alphabetic()).unwrap_or(false));
                    let emoticon = p == ':' && chars.get(i + 2).map(|n| matches!(n, 'D' | 'P' | 'S' | 'O' | '(' | ')' | '3' | '*' | '|')).unwrap_or(false);
                    if !opens_fragment && !emoticon {
                        i += 1;
                        continue;
                    }
                }
            }
        }
        out.push(c);
        i += 1;
    }
    out
}

fn naturalize_colloquial_ru(orig: &str, text: &str) -> String {
    let mut out = text.to_string();
    let en_low = en_lower(orig);
    let formal = has_plural_or_formal_en(orig);
    let mut hash: usize = 5381;
    for b in orig.as_bytes() {
        hash = hash.wrapping_mul(33).wrapping_add(*b as usize);
    }

    let itak_ell = if hash % 2 == 0 { "Ну..." } else { "Так..." };
    let itak_com = ["Ну,", "Так,", "Короче,"][hash % 3];
    let itak_dot = if hash % 2 == 0 { "Ну." } else { "Так." };
    let itak_exc = if hash % 2 == 0 { "Ну!" } else { "Так!" };
    if out.starts_with("Итак...") {
        out = format!("{itak_ell}{}", &out["Итак...".len()..]);
    } else if out.starts_with("Итак,") {
        out = format!("{itak_com}{}", &out["Итак,".len()..]);
    } else if out.starts_with("Итак.") {
        out = format!("{itak_dot}{}", &out["Итак.".len()..]);
    } else if out.starts_with("Итак!") {
        out = format!("{itak_exc}{}", &out["Итак!".len()..]);
    }
    for sep in [". ", "! ", "? ", "... ", "… ", "}"] {
        let pat_ell = format!("{sep}Итак...");
        if out.contains(&pat_ell) {
            out = out.replace(&pat_ell, &format!("{sep}{itak_ell}"));
        }
        let pat_com = format!("{sep}Итак,");
        if out.contains(&pat_com) {
            out = out.replace(&pat_com, &format!("{sep}{itak_com}"));
        }
        let pat_dot = format!("{sep}Итак.");
        if out.contains(&pat_dot) {
            out = out.replace(&pat_dot, &format!("{sep}{itak_dot}"));
        }
        let pat_exc = format!("{sep}Итак!");
        if out.contains(&pat_exc) {
            out = out.replace(&pat_exc, &format!("{sep}{itak_exc}"));
        }
    }

    let any_cap = ["Короче", "Ладно", "В общем"][hash % 3];
    let any_low = ["короче", "ладно", "в общем"][hash % 3];
    if out.contains("В любом случае, ") || out.contains("в любом случае, ") {
        out = out
            .replace("В любом случае, ", &format!("{any_cap}, "))
            .replace("в любом случае, ", &format!("{any_low}, "));
    }
    if out.contains("В любом случае!") || out.contains("в любом случае!") {
        let exc_cap = if hash % 2 == 0 { "Короче!" } else { "Ладно!" };
        let exc_low = if hash % 2 == 0 { "короче!" } else { "ладно!" };
        out = out
            .replace("В любом случае!", exc_cap)
            .replace("в любом случае!", exc_low);
    }
    if out.contains("В любом случае...") || out.contains("в любом случае...") {
        out = out
            .replace("В любом случае...", &format!("{any_cap}..."))
            .replace("в любом случае...", &format!("{any_low}..."));
    }
    if out.contains("В любом случае…") || out.contains("в любом случае…") {
        out = out
            .replace("В любом случае…", &format!("{any_cap}…"))
            .replace("в любом случае…", &format!("{any_low}…"));
    }
    if (en_low.contains("anyway") || en_low.contains("anyways")) && !en_low.contains("in any case") {
        for &(bad, good) in &[
            (", в любом случае.", " всё равно."),
            (", в любом случае?", " всё равно?"),
            (", в любом случае!", " всё равно!"),
            (", в любом случае...", " всё равно..."),
            (" в любом случае.", " всё равно."),
            (" в любом случае?", " всё равно?"),
            (" в любом случае!", " всё равно!"),
            (" в любом случае...", " всё равно..."),
            ("В любом случае ", "Всё равно "),
            ("в любом случае ", "всё равно "),
        ] {
            if out.contains(bad) {
                out = out.replace(bad, good);
            }
        }
    }

    let en_trim = en_low.trim_start();
    let stretched_right = en_trim.starts_with("ri")
        && en_trim
            .chars()
            .skip(1)
            .take_while(|&c| c == 'i')
            .count()
            >= 2
        && en_trim.contains("ght");
    if stretched_right && out.starts_with("Верно.") {
        let repl = if hash % 2 == 0 { "Ну да, конечно." } else { "Ага, как же." };
        out = format!("{repl}{}", &out["Верно.".len()..]);
    } else if en_trim.starts_with("right...") && out.starts_with("Верно...") {
        let repl = ["Точно...", "Ясно...", "Ладно..."][hash % 3];
        out = format!("{repl}{}", &out["Верно...".len()..]);
    }

    if out.contains("На данный момент") || out.contains("на данный момент") {
        if en_low.contains("for now") {
            out = out
                .replace("На данный момент.", "Пока что.")
                .replace("на данный момент.", "пока что.")
                .replace("На данный момент", "Пока что")
                .replace("на данный момент", "пока что");
        } else if en_low.contains("at this point") {
            out = out
                .replace("На данный момент ", "Сейчас ")
                .replace("на данный момент ", "сейчас ");
        }
    }

    if en_low.contains("definitely") {
        out = out
            .replace("О да, определённо", "О да, сто процентов")
            .replace("О да, определенно", "О да, сто процентов");
        out = replace_ru_word(&out, "определённо", "точно");
        out = replace_ru_word(&out, "определенно", "точно");
    }

    if en_low.contains("r-really?") {
        out = out
            .replace("Д-действительно?", "П-правда?")
            .replace("д-действительно?", "п-правда?");
    }
    if en_low.contains("really?") && !out.contains("-действительно") && !out.contains("-Действительно") {
        if out == "Действительно?" {
            out = "Правда?".to_string();
        } else {
            out = out
                .replace(" Действительно?", " Правда?")
                .replace("? Действительно?", "? Правда?")
                .replace(". Действительно?", ". Правда?")
                .replace("! Действительно?", "! Правда?");
            if out.starts_with("Действительно?") {
                out = format!("Правда?{}", &out["Действительно?".len()..]);
            }
        }
    }

    if (out.contains("действительно") || out.contains("Действительно"))
        && !out.contains("-действительно")
        && !out.contains("действительно?")
        && !out.contains("Действительно?")
        && !out.contains("действительно ли")
        && !out.contains("Действительно ли")
        && (en_low.contains("really") || en_low.contains("actually"))
        && hash % 3 != 0
    {
        let repl = if hash % 3 == 1 { "правда" } else { "реально" };
        out = replace_ru_word(&out, "действительно", repl);
    }

    if contains_en_word(&en_low, "good shit") {
        let cap = if hash % 2 == 0 { "Отлично" } else { "Красава" };
        let low = if hash % 2 == 0 { "отлично" } else { "красава" };
        out = out
            .replace("Чёрт возьми", cap)
            .replace("Черт возьми", cap)
            .replace("чёрт возьми", low)
            .replace("черт возьми", low)
            .replace("Хорошее дерьмо", cap)
            .replace("хорошее дерьмо", low);
    }

    if let Some(head) = en_low.trim_end().strip_suffix(['-', '—', '–']).and_then(|t| t.trim_end_matches(['-', '—', '–']).strip_suffix("fuck")) {
        let head = head.trim_end();
        if ["seriously", "really", "totally", "so", "is", "that's", "it's"].iter().any(|w| head.split_whitespace().next_back() == Some(w)) {
            out = out
                .replace(", чёрт возьми", " пизд")
                .replace(" чёрт возьми", " пизд");
        }
    }

    let emphatic_boy = ["do", "does", "did", "am", "is", "are", "was", "were", "have", "has", "can", "will", "would"].iter().any(|aux| {
        ["i", "you", "he", "she", "we", "they", "it", "that", "this"].iter().any(|who| contains_en_word(&en_low, &format!("boy, {aux} {who}")))
    });
    if emphatic_boy {
        out = out
            .replace("Чёрт возьми, ", "Ещё как ")
            .replace(", чёрт возьми, ", " ещё как ");
    }

    if out.contains("чёрт возьми") || out.contains("Чёрт возьми") {
        if en_low.contains("fuck you very much") {
            out = out
                .replace("Чёрт возьми, очень сильно", "Иди на хуй, спасибо большое")
                .replace("чёрт возьми, очень сильно", "иди на хуй, спасибо большое");
        }
        if contains_en_word(&en_low, "fuck you") {
            for &(bad, good) in &[
                ("Чёрт возьми!", "Иди на хуй!"),
                ("Чёрт возьми.", "Иди на хуй."),
                ("Чёрт возьми,", "Иди на хуй,"),
                ("Чёрт возьми...", "Иди на хуй..."),
                ("чёрт возьми!", "иди на хуй!"),
                ("чёрт возьми.", "иди на хуй."),
                ("чёрт возьми,", "иди на хуй,"),
                ("чёрт возьми...", "иди на хуй..."),
            ] {
                if out.contains(bad) {
                    out = out.replace(bad, good);
                }
            }
        }
        if en_low.contains("fuck it") {
            let cap = if hash % 2 == 0 { "К чёрту" } else { "Да пофиг" };
            let low = if hash % 2 == 0 { "к чёрту" } else { "да пофиг" };
            out = out.replace("Чёрт возьми", cap).replace("чёрт возьми", low);
        }
        if en_low.contains("hell no") {
            let cap = if hash % 2 == 0 { "Ни за что" } else { "Хрен там" };
            let low = if hash % 2 == 0 { "ни за что" } else { "хрен там" };
            out = out
                .replace("Чёрт возьми, нет", cap)
                .replace("чёрт возьми, нет", low);
        }
        if en_low.contains("why the hell not") || en_low.contains("why the fuck not") {
            out = out
                .replace("Почему, чёрт возьми, нет", "А почему бы и нет")
                .replace("почему, чёрт возьми, нет", "а почему бы и нет");
        }
        if en_low.contains("holy shit") || en_low.contains("holy fuck") {
            let cap = if en_low.contains("holy fuck") {
                "Охуеть"
            } else if hash % 2 == 0 {
                "Охренеть"
            } else {
                "Ни хрена себе"
            };
            let low = if en_low.contains("holy fuck") {
                "охуеть"
            } else if hash % 2 == 0 {
                "охренеть"
            } else {
                "ни хрена себе"
            };
            out = out.replace("Чёрт возьми", cap).replace("чёрт возьми", low);
        }
        if en_low.contains("for fuck's sake") || en_low.contains("for fucks sake") {
            out = out
                .replace("Чёрт возьми", "Твою ж мать")
                .replace("чёрт возьми", "твою ж мать");
        }
        if en_low.contains("fucking hell") {
            let cap = if hash % 2 == 0 { "Блядь" } else { "Твою мать" };
            let low = if hash % 2 == 0 { "блядь" } else { "твою мать" };
            out = out.replace("Чёрт возьми", cap).replace("чёрт возьми", low);
        }
        if out.contains(", чёрт возьми,") && en_low.contains("fuck") && hash % 2 == 0 {
            out = out.replace(", чёрт возьми,", ", блядь,");
        }
        if out.contains(", чёрт возьми") && en_low.contains("fuck") && hash % 2 == 0 {
            out = out.replace(", чёрт возьми", ", блядь");
        }
        if en_low.contains("dammit")
            || en_low.contains("goddammit")
            || en_low.contains("damn it")
            || en_low.contains("god damn it")
        {
            for pfx in ["Ах, ", "Ох, ", "Эх, "] {
                let pat = format!("{pfx}чёрт возьми");
                if out.contains(&pat) {
                    out = out.replace(&pat, &format!("{pfx}чёрт"));
                }
            }
        }
    }

    if en_low.contains("ugh") && out.contains("Ух...") {
        let disgust = ["stink", "smell", "gross", "disgust", "ew", "booze", "puke", "vomit", "blergh", "blegh"]
            .iter()
            .any(|w| en_low.contains(w));
        let repl = if disgust {
            "Фу..."
        } else {
            ["Ох...", "Тьфу...", "Блин..."][hash % 3]
        };
        if out.starts_with("Ух...") {
            out = format!("{repl}{}", &out["Ух...".len()..]);
        }
        for sep in [". ", "! ", "? ", "... ", "… ", " ", "}"] {
            let pat = format!("{sep}Ух...");
            if out.contains(&pat) {
                out = out.replace(&pat, &format!("{sep}{repl}"));
            }
        }
    }

    while let Some(pos) = out.find("когда-либо") {
        let after = &out[pos + "когда-либо".len()..];
        let mut is_q = false;
        let a_chars: Vec<char> = after.chars().collect();
        for (idx, &c) in a_chars.iter().enumerate() {
            if c == '?' {
                is_q = true;
                break;
            }
            if c == '!' || c == '\n' {
                break;
            }
            if c == '.' {
                let prev = idx > 0 && a_chars[idx - 1] == '.';
                let next = idx + 1 < a_chars.len() && a_chars[idx + 1] == '.';
                if !prev && !next {
                    break;
                }
            }
        }
        let repl = if is_q { "когда-нибудь" } else { "вообще" };
        out.replace_range(pos..pos + "когда-либо".len(), repl);
    }
    if out.contains("что-либо") {
        if out.contains("перестал что-либо ") {
            out = out.replace("перестал что-либо ", "перестал вообще что-то ");
        } else if out.contains("перестала что-либо ") {
            out = out.replace("перестала что-либо ", "перестала вообще что-то ");
        } else if let Some(pos) = out.find("что-либо") {
            let before = out[..pos].to_lowercase();
            let clause = before.rsplit(['.', '!', '?', ',', ';', '—']).next().unwrap_or("");
            let negated = clause.contains(" не ") || clause.trim_start().starts_with("не ");
            let repl = if negated { "ничего" } else { "что-нибудь" };
            out = out.replace("что-либо", repl);
        }
    }
    if out.contains("Я полагаю, да.") || out.contains("я полагаю, да.") {
        out = out
            .replace("Я полагаю, да.", "Пожалуй, да.")
            .replace("я полагаю, да.", "пожалуй, да.");
    }
    if out.contains("я полагаю,") || out.contains("Я полагаю,") {
        out = out
            .replace("Я полагаю,", "Пожалуй,")
            .replace("я полагаю,", "пожалуй,");
    }

    if out.contains("наплевать") {
        let damn_forms = ["give a damn", "gave a damn", "gives a damn", "giving a damn"];
        let positive_damn = damn_forms.iter().any(|form| {
            let mut search = 0;
            while let Some(rel) = en_low[search..].find(form) {
                let pos = search + rel;
                let win_start = pos.saturating_sub(36);
                let mut start_b = win_start;
                while start_b < pos && !en_low.is_char_boundary(start_b) {
                    start_b += 1;
                }
                let before = &en_low[start_b..pos];
                let negated = [
                    "n't ", "don't", "doesn't", "didn't", "won't", "wouldn't", "couldn't",
                    "can't", "cannot", "never", " not ", "nobody", "no one", "none ", "hardly", "barely",
                ]
                .iter()
                .any(|neg| before.contains(neg));
                let after = &en_low[pos + form.len()..];
                let rhetorical_who = before.contains("who ") && {
                    let who_idx = before.rfind("who ").unwrap_or(0);
                    let pre_who = before[..who_idx].trim_end();
                    let starts_clause = pre_who.is_empty()
                        || pre_who.ends_with(['.', '!', '?', ',', ';', '—', '-', '"']);
                    starts_clause || after.contains('?')
                };
                if !negated && !rhetorical_who {
                    return true;
                }
                search = pos + form.len();
            }
            false
        });
        if positive_damn {
            if out.contains("на меня наплевать") {
                out = out.replace("на меня наплевать", "на меня не наплевать");
            } else if out.contains("на тебя наплевать") {
                out = out.replace("на тебя наплевать", "на тебя не наплевать");
            } else if out.contains("на него наплевать") {
                out = out.replace("на него наплевать", "на него не наплевать");
            } else if out.contains("на неё наплевать") || out.contains("на нее наплевать") {
                out = out
                    .replace("на неё наплевать", "на неё не наплевать")
                    .replace("на нее наплевать", "на неё не наплевать");
            } else if out.contains("на них наплевать") {
                out = out.replace("на них наплевать", "на них не наплевать");
            } else if out.contains("на это наплевать") {
                out = out.replace("на это наплевать", "на это не наплевать");
            } else {
                out = out.replace("наплевать", "не всё равно");
            }
        }
    }

    let drink_ctx = [
        "drinking", "drunk", "booze", "alcohol", "beer", "wine", "whiskey", "vodka", "hangover",
    ]
    .iter()
    .any(|w| en_low.contains(w))
        || out.contains("выпивк")
        || out.contains("напил")
        || out.contains("пьян");
    if drink_ctx && (en_low.contains("how much did you have") || en_low.contains("how much have you had")) {
        if formal {
            out = out
                .replace("Сколько у вас было", "Сколько вы выпили")
                .replace("сколько у вас было", "сколько вы выпили")
                .replace("Сколько у тебя было", "Сколько вы выпили")
                .replace("сколько у тебя было", "сколько вы выпили");
        } else {
            out = out
                .replace("Сколько у тебя было", "Сколько ты выпил")
                .replace("сколько у тебя было", "сколько ты выпил");
        }
    }

    if en_low.contains("cutting it pretty close") || en_low.contains("cutting it close") {
        let cap = if formal { "Вы прямо впритык успели" } else { "Ты прямо впритык успел" };
        let low = if formal { "прямо впритык успели" } else { "прямо впритык успел" };
        out = out
            .replace("Вы подрезали это довольно близко", cap)
            .replace("Ты подрезал это довольно близко", cap)
            .replace("подрезали это довольно близко", low)
            .replace("подрезал это довольно близко", low);
    }

    if en_low.contains("burst your bubble") {
        let repl_full = if formal {
            "Извините, придётся вас разочаровать"
        } else {
            "Извини, что обламываю"
        };
        out = out
            .replace("Извините, что лопнул ваш пузырь", repl_full)
            .replace("Извини, что лопнул твой пузырь", repl_full)
            .replace("Прости, что лопнул твой пузырь", repl_full)
            .replace("Простите, что лопнул ваш пузырь", repl_full);
    }

    if en_low.contains("for today, i mean") {
        out = out
            .replace("Я имею в виду на сегодняшний день.", "В смысле, за сегодня.")
            .replace("я имею в виду на сегодняшний день.", "в смысле, за сегодня.");
    }

    if en_low.contains("piece of work") {
        out = out
            .replace("Я проделал настоящую работу", "Я был тем ещё подарком")
            .replace("проделал настоящую работу", "был тем ещё подарком");
    }
    if en_low.contains("sleep on it") {
        out = out
            .replace("я буду спать на этом", "утро вечера мудренее")
            .replace("Я буду спать на этом", "Утро вечера мудренее")
            .replace("посплю на этом", "пересплю с этой мыслью");
    }
    if en_low.contains("walking on eggshells") {
        out = out
            .replace("по яичной скорлупе", "на цыпочках")
            .replace("по скорлупе", "на цыпочках");
    }
    if en_low.contains("amateur hour") {
        out = out
            .replace("Что за чёрт, это любительский час?", "Это что ещё за детский сад?")
            .replace("любительский час", "детский сад");
    }
    if en_low.contains("hit the spot") {
        out = out
            .replace("это попало в точку", "вот это то, что надо")
            .replace("попало в точку", "то, что надо");
    }
    if en_low.contains("your call") {
        let repl = if formal { "решать вам" } else { "решать тебе" };
        out = out
            .replace("ваш звонок", repl)
            .replace("твой звонок", repl);
    }
    if en_low.contains("what goes around comes around") {
        out = out
            .replace("что происходит, то и происходит", "что посеешь, то и пожнёшь")
            .replace("Что происходит, то и происходит", "Что посеешь, то и пожнёшь");
    }
    if en_low.contains("stay low") {
        out = out
            .replace("оставайся на низком уровне", "не высовывайся")
            .replace("Оставайся на низком уровне", "Не высовывайся");
    }
    if en_low.contains("hell of a lot of nerve") || en_low.contains("lot of nerve") {
        out = out
            .replace("у тебя чертовски много нервов", "ну и наглости у тебя")
            .replace("У тебя чертовски много нервов", "Ну и наглости у тебя");
    }
    if en_low.contains("more your speed") {
        out = out
            .replace("больше для тебя скорости", "как раз твой уровень")
            .replace("больше твоя скорость", "как раз твой уровень");
    }
    if en_low.contains("snuck a little taste") {
        out = out.replace("украл немного вкуса", "втихаря попробовал");
    }
    if en_low.contains("pretends to give a fuck about me") {
        out = out.replace("притворяется, что мне плевать на меня", "делает вид, что ему на меня не плевать");
    }
    if en_low.contains("give. it. back.") {
        out = out.replace("Давать. Это. Назад.", "От-дай. Сю-да.");
    }
    if en_trim.starts_with("used to?") && out.starts_with("Привыкший?") {
        out = format!("Был?{}", &out["Привыкший?".len()..]);
    }
    if en_low.contains("which one?!") || en_low.contains("which one?") {
        out = out
            .replace("Который из?!", "Кто именно?!")
            .replace("Который из?", "Кто именно?");
    }
    if en_low.contains("you little shit") {
        out = out
            .replace("маленькое дерьмо", "засранец")
            .replace("Маленькое дерьмо", "Засранец");
    }
    if en_low.contains("eyes up") {
        out = out
            .replace("глаза вверх", "внимание сюда")
            .replace("Глаза вверх", "Внимание сюда");
    }
    if en_low.contains("that's on you") {
        out = out
            .replace("Это на тебе.", "Это на твоей совести.")
            .replace("это на тебе.", "это на твоей совести.");
    }
    if contains_en_word(&en_low, "dumbdumb") {
        out = replace_ru_word(&out, "тупой", "балда");
    }
    if contains_en_word(&en_low, "wasted") && (drink_ctx || en_low.contains("who said i'm wasted") || en_low.contains("i'm wasted")) {
        out = out
            .replace("я впустую", "я пьяный")
            .replace("Я впустую", "Я пьяный");
    }
    if contains_en_word(&en_low, "hmph") {
        let repl = if hash % 2 == 0 { "Хмф" } else { "Пф" };
        out = out
            .replace("Хм!", &format!("{repl}!"))
            .replace("Хм.", &format!("{repl}."))
            .replace("Хм...", &format!("{repl}..."));
    }
    if en_low.contains("hah... hah") || en_low.contains("hah.. hah") {
        out = out
            .replace("Ха... ха...", "Хах... хах...")
            .replace("Ха... Ха...", "Хах... Хах...")
            .replace("Ха.. ха..", "Хах.. хах..");
    }
    if en_low.contains("f-fuck") {
        out = out
            .replace("Е-ебать!", "Б-блядь!")
            .replace("Е-ебать...", "Б-блядь...")
            .replace("Ебать...!", "Б-блядь...!")
            .replace("Ебать!", "Б-блядь!");
    }
    if en_low.contains("fuck!") {
        if out == "Ебать!" {
            out = "Блядь!".to_string();
        } else if out.starts_with("Ебать!") {
            out = format!("Блядь!{}", &out["Ебать!".len()..]);
        }
        out = out
            .replace(" Ебать!", " Блядь!")
            .replace(". Ебать!", ". Блядь!")
            .replace("... Ебать!", "... Блядь!");
    }
    if en_low.contains("stop acting like you are") {
        out = out
            .replace("так, как ты есть", "будто ты один")
            .replace("так, как вы есть", "будто ты один");
    }
    if en_low.contains("go ahead. pull the trigger") {
        out = out.replace("Вперёд, продолжать.", "Вперёд, давай.");
    }
    if en_low.contains("sigh") {
        out = out
            .replace("Вздох...", "Эх...")
            .replace("Вздох.", "Эх.");
    }
    if en_low.ends_with(" it is!") || en_low.ends_with(" it is.") {
        let punct = if en_low.ends_with('!') { "!" } else { "." };
        for tail in [" это да!", " это да.", ", это да!", ", это да.", " — это да!", " — это да."] {
            if let Some(stem) = out.strip_suffix(tail) {
                let stem = stem.trim();
                if !stem.is_empty() {
                    out = format!("Значит, {stem}{punct}");
                    break;
                }
            }
        }
    }

    out
}

fn naturalize_tag_question_ru(orig: &str, text: &str) -> String {
    if !text.contains("не так ли") && !text.contains("Не так ли")
        && !text.contains("не правда ли") && !text.contains("Не правда ли")
    {
        return text.to_string();
    }
    let low_all = text.to_lowercase();
    let en_low = orig.to_ascii_lowercase();
    let is_teasing = [
        "снова", "опять", "серьёзно", "серьезно", "шутишь", "прикалываешься",
        "издеваешься", "напился", "напилась", "забыл", "забыла", "спятил", "спятила",
        "врёшь", "врешь", "боишься", "ревнуешь", "подглядывал", "подглядывала",
        "подслушивал", "подслушивала", "прогулял", "прогуляла", "опоздал", "опоздала",
    ]
    .iter()
    .any(|w| low_all.contains(w))
        || ["again", "kidding", "joking", "drunk", "forgot", "crazy", "jealous", "lying"]
            .iter()
            .any(|w| en_low.contains(w));

    let mut pool: Vec<&str> = Vec::new();
    if is_teasing {
        if !low_all.contains("что ли") {
            pool.push("что ли");
            pool.push("что ли");
            pool.push("что ли");
        }
        if !low_all.starts_with("да,") && !low_all.contains(" да,") {
            pool.push("да");
        }
    } else {
        if !low_all.starts_with("да,") && !low_all.contains(" да,") {
            pool.push("да");
        }
        if !low_all.contains("ведь") {
            pool.push("так ведь");
        }
        if !low_all.contains("правда") {
            pool.push("правда");
        }
        if !low_all.contains("верно") {
            pool.push("верно");
        }
        if !low_all.contains("что ли") {
            pool.push("что ли");
        }
    }
    if pool.is_empty() {
        pool.push("да");
    }

    let mut hash: usize = 5381;
    for b in orig.as_bytes().iter().chain(text.as_bytes().iter()) {
        hash = hash.wrapping_mul(33).wrapping_add(*b as usize);
    }

    let mut out = text.to_string();
    let mut pick_idx = hash;
    for pat in [", не так ли?", ", не правда ли?", " — не так ли?", " — не правда ли?"] {
        while let Some(pos) = out.find(pat) {
            let choice = pool[pick_idx % pool.len()];
            pick_idx = pick_idx.wrapping_add(1);
            let prefix = if pat.starts_with(" —") { " — " } else { ", " };
            let repl = format!("{prefix}{choice}?");
            out.replace_range(pos..pos + pat.len(), &repl);
        }
    }
    for pat in ["Не так ли?", "Не правда ли?"] {
        while let Some(pos) = out.find(pat) {
            let standalone = ["Так ведь?", "Правда ведь?", "Разве нет?"];
            let repl = standalone[pick_idx % standalone.len()];
            pick_idx = pick_idx.wrapping_add(1);
            out.replace_range(pos..pos + pat.len(), repl);
        }
    }
    out
}

fn fix_dialogue_imperatives(orig: &str, text: &str) -> String {
    let mut s = text.to_string();
    let orig_trim = orig.trim();
    let plural = has_plural_or_formal_en(orig);
    let pairs: &[(&str, &str, &str, &str)] = &[
        ("Move.", " Двигаться.", " Шевелись.", " Шевелитесь."),
        ("Move!", " Двигаться!", " Шевелись!", " Шевелитесь!"),
        ("Move it.", " Двигаться.", " Шевелись.", " Шевелитесь."),
        ("Move it!", " Двигаться!", " Шевелись!", " Шевелитесь!"),
        ("Stop.", " Остановиться.", " Стой.", " Стойте."),
        ("Stop!", " Остановиться!", " Стой!", " Стойте!"),
        ("Stop.", " Останавливаться.", " Стой.", " Стойте."),
        ("Stop!", " Останавливаться!", " Стой!", " Стойте!"),
        ("Come.", " Приходить.", " Иди сюда.", " Идите сюда."),
        ("Come!", " Приходить!", " Иди сюда!", " Идите сюда!"),
        ("Come.", " Прийти.", " Иди сюда.", " Идите сюда."),
        ("Come!", " Прийти!", " Иди сюда!", " Идите сюда!"),
        ("Promise.", " Обещать.", " Обещаю.", " Обещаю."),
        ("Promise!", " Обещать!", " Обещаю!", " Обещаю!"),
        ("Remember.", " Помнить.", " Помни.", " Помните."),
        ("Remember!", " Помнить!", " Помни!", " Помните!"),
        ("Remember.", " Запомнить.", " Запомни.", " Запомните."),
        ("Remember!", " Запомнить!", " Запомни!", " Запомните!"),
        ("See.", " Видеть.", " Видишь.", " Видите."),
        ("See!", " Видеть!", " Видишь!", " Видите!"),
        ("Wait.", " Ждать.", " Подожди.", " Подождите."),
        ("Wait!", " Ждать!", " Подожди!", " Подождите!"),
        ("Look.", " Смотреть.", " Смотри.", " Смотрите."),
        ("Look!", " Смотреть!", " Смотри!", " Смотрите!"),
        ("Look.", " Посмотреть.", " Смотри.", " Смотрите."),
        ("Look!", " Посмотреть!", " Смотри!", " Смотрите!"),
        ("Listen.", " Слушать.", " Слушай.", " Слушайте."),
        ("Listen!", " Слушать!", " Слушай!", " Слушайте!"),
        ("Run.", " Бежать.", " Беги.", " Бегите."),
        ("Run!", " Бежать!", " Беги!", " Бегите!"),
        ("Run.", " Бегать.", " Беги.", " Бегите."),
        ("Run!", " Бегать!", " Беги!", " Бегите!"),
        ("Go!", " Идти!", " Вперёд!", " Вперёд!"),
        ("Die!", " Умереть!", " Сдохни!", " Сдохните!"),
        ("Stay.", " Остаться.", " Останься.", " Оставайтесь."),
        ("Stay!", " Остаться!", " Останься!", " Оставайтесь!"),
        ("Jump.", " Прыгать.", " Прыгай.", " Прыгайте."),
        ("Jump!", " Прыгать!", " Прыгай!", " Прыгайте!"),
        ("Shoot.", " Стрелять.", " Стреляй.", " Стреляйте."),
        ("Shoot!", " Стрелять!", " Стреляй!", " Стреляйте!"),
        ("Smile.", " Улыбаться.", " Улыбнись.", " Улыбнитесь."),
        ("Smile!", " Улыбаться!", " Улыбнись!", " Улыбнитесь!"),
        ("Smile.", " Улыбка.", " Улыбнись.", " Улыбнитесь."),
        ("Smile!", " Улыбка!", " Улыбнись!", " Улыбнитесь!"),
        ("Relax.", " Расслабляться.", " Расслабься.", " Расслабьтесь."),
        ("Relax!", " Расслабляться!", " Расслабься!", " Расслабьтесь!"),
        ("See?", " Видеть?", " Видишь?", " Видите?"),
        ("See?!", " Видеть?!", " Видишь?!", " Видите?!"),
        ("Wait?", " Ждать?", " Погоди?", " Погодите?"),
        ("Sit.", " Сидеть.", " Садись.", " Садитесь."),
        ("Sit!", " Сидеть!", " Садись!", " Садитесь!"),
        ("Read.", " Читать.", " Читай.", " Читайте."),
        ("Read!", " Читать!", " Читай!", " Читайте!"),
        ("Go.", " Идти.", " Иди.", " Идите."),
        ("Leave.", " Уйти.", " Уходи.", " Уходите."),
        ("Leave!", " Уйти!", " Уходи!", " Уходите!"),
        ("Go on.", " Продолжать.", " Продолжай.", " Продолжайте."),
        ("Go on!", " Продолжать!", " Давай!", " Давайте!"),
        ("Hurry up.", " Торопиться.", " Живее.", " Живее."),
        ("Hurry up!", " Торопиться!", " Живее!", " Живее!"),
        ("Hurry up.", " Поторопиться.", " Живее.", " Живее."),
        ("Hurry up!", " Поторопиться!", " Живее!", " Живее!"),
        ("Catch.", " Ловить.", " Лови.", " Ловите."),
        ("Catch!", " Ловить!", " Лови!", " Ловите!"),
        ("Catch.", " Поймать.", " Лови.", " Ловите."),
        ("Catch!", " Поймать!", " Лови!", " Ловите!"),
        ("Illuminate!", " Осветить!", " Свет!", " Свет!"),
        ("Illuminate.", " Осветить.", " Свет!", " Свет!"),
        ("Illuminate.", " Освещать.", " Свет!", " Свет!"),
        ("Fuck!", " Ебать!", " Блядь!", " Блядь!"),
    ];
    for &(en_end, ru_bad, ru_sg, ru_pl) in pairs {
        let ru_good = if plural { ru_pl } else { ru_sg };
        if orig_trim.ends_with(en_end) {
            let bare_bad = ru_bad.trim_start();
            if s.ends_with(ru_bad) {
                let cut = s.len() - ru_bad.len();
                s = format!("{}{}", &s[..cut], ru_good);
            } else if s == bare_bad {
                s = ru_good.trim_start().to_string();
            }
        }
        if has_sentence(orig_trim, en_end) {
            s = replace_sentence(&s, ru_bad.trim_start(), ru_good.trim_start());
        }
    }
    if plural {
        for &(en_end, _, ru_sg, ru_pl) in pairs {
            if ru_sg != ru_pl && has_sentence(orig_trim, en_end) {
                s = replace_sentence(&s, ru_sg.trim_start(), ru_pl.trim_start());
            }
        }
    }
    s
}

fn postprocess_ru(orig: &str, tr: &str, colloquial: bool) -> String {
    let mut s = tr.trim().to_string();
    // Google вставляет в слова невидимые пробелы: «ядро\u{200b} света».
    if s.contains('\u{200b}') && !orig.contains('\u{200b}') {
        s = s.replace('\u{200b}', "");
    }
    if s.is_empty() {
        return s;
    }
    while s.contains("  ") {
        s = s.replace("  ", " ");
    }
    s = drop_space_before_closing_punct(&s);
    for (bad, good) in [
        (" . . .", "..."),
        (" -- ", " — "),
        (" - ", " — "),
    ] {
        if s.contains(bad) {
            s = s.replace(bad, good);
        }
    }
    if orig.contains("- ") && s.contains('-') {
        s = space_cut_dashes(&s);
        if s.contains('-') {
            const HYPHEN_PARTICLES: &[&str] = &[
                "то", "либо", "нибудь", "ка", "таки", "де", "с", "же", "ли", "бы", "за", "под",
            ];
            const HYPHEN_PREFIXES: &[&str] = &[
                "по", "из", "кое", "пол", "полу", "вице", "экс", "мини", "макси", "супер",
                "ультра", "мега", "анти", "контр", "псевдо", "квази", "кибер", "авто", "аудио",
                "видео", "фото", "веб", "онлайн", "офлайн", "тёмно", "темно", "светло", "ярко",
                "бледно", "чёрно", "черно", "бело", "красно", "сине", "зелёно", "зелено",
                "жёлто", "желто", "серо", "розово", "голубо", "северо", "юго", "мало", "много",
                "высоко", "низко", "обще", "военно", "научно", "премьер", "генерал", "штаб",
                "шеф", "мастер", "блиц", "экспресс", "тест", "бета", "альфа", "шоу", "бизнес",
                "пресс", "арт", "поп", "рок", "топ", "стрит", "хард", "софт", "дарк", "лайт",
                "микро", "макро", "нано", "гипер", "экстра", "архи", "интер", "транс", "само",
                "взаимо",
            ];
            let chars: Vec<char> = s.chars().collect();
            let mut out = String::with_capacity(s.len() + 8);
            let mut idx = 0;
            while idx < chars.len() {
                if chars[idx] == '-'
                    && idx > 0
                    && is_cyrillic_char(chars[idx - 1])
                    && chars.get(idx + 1).is_some_and(|&c| is_cyrillic_char(c))
                {
                    let mut lstart = idx;
                    while lstart > 0 && is_cyrillic_char(chars[lstart - 1]) {
                        lstart -= 1;
                    }
                    let mut rend = idx + 1;
                    while rend < chars.len() && is_cyrillic_char(chars[rend]) {
                        rend += 1;
                    }
                    let lword: String = chars[lstart..idx].iter().collect::<String>().to_lowercase();
                    let rword: String = chars[idx + 1..rend].iter().collect::<String>().to_lowercase();
                    let is_adj_pair = lword.ends_with('о')
                        && [
                            "ый", "ий", "ой", "ая", "яя", "ое", "ее", "ые", "ие",
                            "ого", "его", "ому", "ему", "ым", "им", "ом", "ем", "ую", "юю",
                        ]
                        .iter()
                        .any(|suf| rword.ends_with(suf));
                    let keep_hyphen = lword.chars().count() < 3
                        || rword.chars().count() < 2
                        || lword == rword
                        || HYPHEN_PARTICLES.contains(&rword.as_str())
                        || HYPHEN_PREFIXES.contains(&lword.as_str())
                        || is_adj_pair;
                    if !keep_hyphen {
                        out.push_str(" — ");
                        idx += 1;
                        continue;
                    }
                }
                out.push(chars[idx]);
                idx += 1;
            }
            s = out;
        }
    }

    if orig.trim_start().to_ascii_lowercase().starts_with("locked") && s.starts_with("Заблокировано") {
        s = format!("Заперто{}", &s["Заблокировано".len()..]);
    }
    for (bad, good) in [
        ("Ждать—", "Погоди—"),
        ("Ждать-", "Погоди-"),
        ("Ж-ждать", "П-погоди"),
        ("ж-ждать", "п-погоди"),
        ("Наслаждаешься собой", "Получаешь удовольствие"),
        ("наслаждаешься собой", "получаешь удовольствие"),
    ] {
        if s.contains(bad) {
            s = s.replace(bad, good);
        }
    }
    if orig.trim_end().ends_with("Enjoy.") && s.ends_with("Наслаждаться.") {
        s = format!("{}Наслаждайся.", &s[..s.len() - "Наслаждаться.".len()]);
    } else if orig.trim_end().ends_with("Enjoy!") && s.ends_with("Наслаждаться!") {
        s = format!("{}Наслаждайся!", &s[..s.len() - "Наслаждаться!".len()]);
    }
    if orig.to_ascii_lowercase().contains("cum") {
        for (bad, good) in [
            ("Кончи для меня", "Кончай для меня"),
            ("Кончи для нас", "Кончай для нас"),
            ("Кончи внутрь", "Кончай внутрь"),
            ("Кончи в меня", "Кончай в меня"),
        ] {
            if s.contains(bad) {
                s = s.replace(bad, good);
            }
        }
    }
    if orig.to_ascii_lowercase().contains("darkness") && (s.contains("Тьм") || s.contains("тьм")) {
        for (bad, good) in [
            ("Чего оно хочет", "Чего она хочет"),
            ("чего оно хочет", "чего она хочет"),
            ("оно хочет", "она хочет"),
            ("его разнообразия", "её разнообразия"),
            ("его мощь", "её мощь"),
        ] {
            if s.contains(bad) {
                s = s.replace(bad, good);
            }
        }
    }

    const YO_RULES: &[(&str, &str)] = &[
        ("еще", "ещё"),
        ("черт", "чёрт"),
        ("чертов", "чёртов"),
        ("чертова", "чёртова"),
        ("чертово", "чёртово"),
        ("чертовы", "чёртовы"),
        ("пошел", "пошёл"),
        ("пришел", "пришёл"),
        ("ушел", "ушёл"),
        ("нашел", "нашёл"),
        ("прошел", "прошёл"),
        ("дошел", "дошёл"),
        ("зашел", "зашёл"),
        ("отошел", "отошёл"),
        ("идет", "идёт"),
        ("идешь", "идёшь"),
        ("берет", "берёт"),
        ("берешь", "берёшь"),
        ("живет", "живёт"),
        ("живешь", "живёшь"),
        ("зовет", "зовёт"),
        ("зовешь", "зовёшь"),
        ("ждет", "ждёт"),
        ("ждешь", "ждёшь"),
        ("врет", "врёт"),
        ("врешь", "врёшь"),
        ("пойдет", "пойдёт"),
        ("придет", "придёт"),
        ("уйдет", "уйдёт"),
        ("найдет", "найдёт"),
        ("возьмет", "возьмёт"),
        ("возьмешь", "возьмёшь"),
        ("поймет", "поймёт"),
        ("поймешь", "поймёшь"),
        ("вернется", "вернётся"),
        ("вернешься", "вернёшься"),
        ("начнется", "начнётся"),
        ("произойдет", "произойдёт"),
        ("теплый", "тёплый"),
        ("темный", "тёмный"),
        ("зеленый", "зелёный"),
        ("желтый", "жёлтый"),
        ("черный", "чёрный"),
        ("серьезно", "серьёзно"),
        ("серьезный", "серьёзный"),
        ("надежный", "надёжный"),
        ("легкий", "лёгкий"),
        ("тяжелый", "тяжёлый"),
        ("веселый", "весёлый"),
        ("дешевый", "дешёвый"),
        ("причем", "причём"),
        ("ебаный", "ёбаный"),
        ("ебаная", "ёбаная"),
        ("ебаное", "ёбаное"),
        ("ебаные", "ёбаные"),
        ("долбоеб", "долбоёб"),
        ("уебок", "уёбок"),
        ("вперед", "вперёд"),
        ("принес", "принёс"),
        ("унес", "унёс"),
        ("понес", "понёс"),
        ("привез", "привёз"),
        ("увез", "увёз"),
        ("повез", "повёз"),
        ("повезет", "повезёт"),
        ("проведет", "проведёт"),
        ("приведет", "приведёт"),
        ("уведет", "уведёт"),
        ("заведет", "заведёт"),
        ("перейдет", "перейдёт"),
        ("подойдет", "подойдёт"),
        ("отойдет", "отойдёт"),
        ("обойдется", "обойдётся"),
        ("придется", "придётся"),
        ("найдется", "найдётся"),
        ("разберемся", "разберёмся"),
        ("разберешься", "разберёшься"),
        ("разберется", "разберётся"),
        ("соберемся", "соберёмся"),
        ("живем", "живём"),
        ("идем", "идём"),
        ("пойдем", "пойдём"),
        ("возьмем", "возьмём"),
        ("начнем", "начнём"),
        ("вернемся", "вернёмся"),
        ("ждем", "ждём"),
        ("пьем", "пьём"),
        ("даем", "даём"),
        ("встаем", "встаём"),
        ("ребенок", "ребёнок"),
        ("щеку", "щёку"),
        ("свое", "своё"),
        ("мое", "моё"),
        ("твое", "твоё"),
        ("нее", "неё"),
        ("ее", "её"),
        ("вдвоем", "вдвоём"),
        ("втроем", "втроём"),
        ("удивлен", "удивлён"),
        ("влюблен", "влюблён"),
        ("смущен", "смущён"),
        ("возбужден", "возбуждён"),
        ("разозлен", "разозлён"),
        ("оскорблен", "оскорблён"),
        ("поражен", "поражён"),
        ("потрясен", "потрясён"),
        ("напряжен", "напряжён"),
        ("привлечен", "привлечён"),
        ("пощечина", "пощёчина"),
        ("намек", "намёк"),
        ("прием", "приём"),
        ("подъем", "подъём"),
        ("объем", "объём"),
        ("отчет", "отчёт"),
        ("счет", "счёт"),
        ("учет", "учёт"),
        ("зачет", "зачёт"),
        ("полет", "полёт"),
        ("учеба", "учёба"),
        ("ученый", "учёный"),
        ("шепот", "шёпот"),
        ("шепотом", "шёпотом"),
        ("жесткий", "жёсткий"),
        ("жестко", "жёстко"),
        ("четкий", "чёткий"),
        ("четко", "чётко"),
        ("несет", "несёт"),
        ("ведет", "ведёт"),
        ("везет", "везёт"),
        ("дает", "даёт"),
        ("даешь", "даёшь"),
        ("встает", "встаёт"),
        ("поет", "поёт"),
        ("пьет", "пьёт"),
        ("бьет", "бьёт"),
        ("льет", "льёт"),
        ("шьет", "шьёт"),
        ("жмет", "жмёт"),
        ("рвет", "рвёт"),
        ("трет", "трёт"),
        ("мнет", "мнёт"),
        ("течет", "течёт"),
        ("печет", "печёт"),
        ("бережет", "бережёт"),
        ("стережет", "стережёт"),
        ("зайдет", "зайдёт"),
        ("пройдет", "пройдёт"),
        ("сойдет", "сойдёт"),
        ("дождется", "дождётся"),
        ("улыбнется", "улыбнётся"),
        ("проснется", "проснётся"),
        ("очнется", "очнётся"),
        ("прикоснется", "прикоснётся"),
        ("обернется", "обернётся"),
        ("повернется", "повернётся"),
        ("отвернется", "отвернётся"),
        ("засмеется", "засмеётся"),
        ("рассмеется", "рассмеётся"),
        ("нипочем", "нипочём"),
        ("звезды", "звёзды"),
        ("слезы", "слёзы"),
    ];
    const ONE_OF: &[&str] = &["для", "без", "от", "из", "у", "до", "с", "со", "после", "возле", "вокруг", "ни", "нет", "две", "три", "четыре", "обе", "этой", "той", "моей", "твоей", "одной"];
    let genitive = |s: &str, from: &str| {
        let low = s.to_lowercase();
        low.match_indices(from).any(|(at, _)| low[..at].split_whitespace().last().is_some_and(|w| ONE_OF.contains(&w)))
    };
    for &(from, to) in YO_RULES {
        if matches!(from, "звезды" | "слезы") && genitive(&s, from) {
            continue;
        }
        if s.to_lowercase().contains(from) {
            s = replace_ru_word(&s, from, to);
        }
    }

    if colloquial {
        const CALQUES: &[(&str, &str)] = &[
            ("Что вверх", "Как дела"),
            ("что вверх", "как дела"),
            ("О боже мой", "Боже мой"),
            ("о боже мой", "боже мой"),
            ("Держи своих лошадей", "Притормози"),
            ("держи своих лошадей", "притормози"),
            ("Ты шутишь надо мной", "Ты прикалываешься"),
            ("ты шутишь надо мной", "ты прикалываешься"),
            ("Вы шутите надо мной", "Вы прикалываетесь"),
            ("Расслабься, чувак", "Не парься, чувак"),
            ("Позволь мне", "Дай мне"),
            ("позволь мне", "дай мне"),
            ("Не могу поверить в это", "Не могу в это поверить"),
            ("Увидимся позже", "Ещё увидимся"),
            ("увидимся позже", "ещё увидимся"),
            ("сетчатые чулки", "чулки в сеточку"),
            ("Сетчатые чулки", "Чулки в сеточку"),
            ("утренняя эрекция", "утренний стояк"),
            ("утреннюю эрекцию", "утренний стояк"),
            ("утренней эрекции", "утреннего стояка"),
            ("Святое дерьмо", "Охуеть"),
            ("святое дерьмо", "охуеть"),
            ("Хороший. Пойдём.", "Отлично. Пойдём."),
            ("Хороший. Давай", "Отлично. Давай"),
            ("Что бы ни.", "Плевать."),
            ("что бы ни.", "плевать."),
        ];
        for &(bad, good) in CALQUES {
            if s.contains(bad) {
                s = s.replace(bad, good);
            }
        }
        let orig_low_calq = en_lower(orig);
        let phrase_at_punct = |hay: &str, needle: &str| -> bool {
            let mut rest = hay;
            let mut offset = 0usize;
            while let Some(pos) = rest.find(needle) {
                let abs = offset + pos;
                let left_ok = abs == 0 || !hay[..abs].chars().last().map(|c| c.is_ascii_alphanumeric()).unwrap_or(false);
                let after = &hay[abs + needle.len()..];
                let right_ok = after.is_empty() || after.starts_with(['.', '!', '?', ',', ';', ':', '…', '"', '\'', ')', '}']);
                if left_ok && right_ok {
                    return true;
                }
                offset = abs + needle.len();
                rest = after;
            }
            false
        };
        if phrase_at_punct(&orig_low_calq, "my bad") {
            s = replace_ru_phrase(&s, "Мой плохой", "Мой косяк");
            s = replace_ru_phrase(&s, "мой плохой", "мой косяк");
        }
        if phrase_at_punct(&orig_low_calq, "no problem") && orig_low_calq.trim().len() <= 24 {
            s = replace_ru_phrase(&s, "Нет проблем", "Без проблем");
            s = replace_ru_phrase(&s, "нет проблем", "без проблем");
        }
        if orig_low_calq.contains("lost it") {
            s = s.replace("не совсем его потерял", "не совсем спятил");
            s = s.replace("ещё не потерял его", "ещё не сошёл с ума");
            s = s.replace("не потерял его", "не сошёл с ума");
        }
        if orig_low_calq.contains("you're welcome") || orig_low_calq.contains("you are welcome") {
            s = s.replace("Добро пожаловать", "Пожалуйста").replace("добро пожаловать", "пожалуйста");
        }
        if orig_low_calq.contains("never mind") || orig_low_calq.contains("nevermind") {
            s = s.replace("Никогда не возражай", "Неважно").replace("никогда не возражай", "неважно");
        }
        if orig_low_calq.contains("no way") {
            s = s.replace("Никаким образом", "Не может быть").replace("никаким образом", "не может быть");
            s = s.replace("Нет пути", "Не может быть").replace("нет пути", "не может быть");
        }
        if orig_low_calq.contains("make sense") || orig_low_calq.contains("makes sense") {
            s = s.replace("делает смысл", "логично").replace("Делает смысл", "Логично");
        }
        if orig_low_calq.contains("my pleasure") {
            s = s.replace("Моё удовольствие", "Всегда пожалуйста").replace("моё удовольствие", "всегда пожалуйста");
        }
        if s.contains("Сделайте мне одолжение") {
            let rest = s.replacen("Сделайте мне одолжение", "", 1);
            let plural_elsewhere = rest
                .split(|c: char| !is_cyrillic_char(c))
                .any(|w| matches!(w.to_lowercase().as_str(), "вы" | "вас" | "вам" | "вами" | "ваш" | "ваша" | "ваше" | "ваши") || (w.chars().count() > 4 && w.ends_with("ите")));
            if !plural_elsewhere {
                s = s.replacen("Сделайте мне одолжение", "Сделай мне одолжение", 1);
            }
        }
        let en_start = orig.trim_start();
        if en_start.get(..3).map(|h| h.eq_ignore_ascii_case("hey")).unwrap_or(false)
            && en_start.get(3..).map(|t| t.starts_with(['!', '-', '—'])).unwrap_or(false)
            && s.starts_with("Привет")
        {
            s = format!("Эй{}", &s["Привет".len()..]);
        }
        if ["i mean,", "i mean.", "i mean-", "i mean…", "i mean—"].iter().any(|p| orig_low_calq.contains(p)) {
            s = s.replace("Я имею в виду, что ", "То есть ").replace("я имею в виду, что ", "то есть ");
            s = replace_before_punct(&s, "Я имею в виду", "В смысле");
            s = replace_before_punct(&s, "я имею в виду", "в смысле");
        }
        for &(en_ph, ru_cap, ru_low) in &[
            ("good fuck", "Хороший трах", "хороший трах"),
            ("great fuck", "Отличный трах", "отличный трах"),
            ("nice fuck", "Классный трах", "классный трах"),
            ("best fuck", "Лучший трах", "лучший трах"),
            ("hard fuck", "Жёсткий трах", "жёсткий трах"),
            ("rough fuck", "Грубый трах", "грубый трах"),
            ("quick fuck", "Быстрый трах", "быстрый трах"),
        ] {
            if contains_en_word(&orig_low_calq, en_ph) {
                s = s
                    .replace("Чёрт возьми", ru_cap)
                    .replace("Черт возьми", ru_cap)
                    .replace("чёрт возьми", ru_low)
                    .replace("черт возьми", ru_low);
            }
        }
        let orig_trim = orig.trim();
        for &(en_exact, ru_bad, ru_good) in &[
            ("Fine.", "Штраф.", "Ладно."),
            ("Fine", "Штраф", "Ладно"),
            ("Right.", "Право.", "Верно."),
            ("Right?", "Право?", "Правда?"),
            ("Back.", "Спина.", "Назад."),
            ("Back!", "Спина!", "Назад!"),
            ("Leave.", "Лист.", "Уходи."),
            ("Leave!", "Лист!", "Уходи!"),
            ("Easy!", "Лёгкий!", "Легко!"),
            ("Easy!", "Легкий!", "Легко!"),
            ("Easy.", "Лёгкий.", "Легко."),
            ("Easy.", "Легкий.", "Легко."),
        ] {
            if orig_trim.eq_ignore_ascii_case(en_exact) && s == ru_bad {
                s = ru_good.to_string();
            }
        }
        if orig_trim.eq_ignore_ascii_case("fuck!") && s == "Ебать!" {
            s = "Блядь!".to_string();
        }

        let en_low = en_lower(orig);
        if contains_en_word(&en_low, "fucking") || contains_en_word(&en_low, "motherfucking") {
            for &(from, to) in &[
                ("чёртов", "ёбаный"),
                ("чёртова", "ёбаная"),
                ("чёртово", "ёбаное"),
                ("чёртовы", "ёбаные"),
                ("грёбаный", "ёбаный"),
                ("грёбаная", "ёбаная"),
                ("грёбаное", "ёбаное"),
                ("грёбаные", "ёбаные"),
                ("проклятый", "ёбаный"),
                ("проклятая", "ёбаная"),
            ] {
                s = replace_ru_word(&s, from, to);
            }
        }
        if contains_en_word(&en_low, "bullshit") || contains_en_word(&en_low, "horseshit") {
            for &(from, to) in &[
                ("нести чушь", "нести хуйню"),
                ("несёт чушь", "несёт хуйню"),
                ("несёшь чушь", "несёшь хуйню"),
                ("пороть чушь", "пороть хуйню"),
                ("говорить чушь", "говорить хуйню"),
                ("нести бред", "нести хуйню"),
                ("пороть бред", "пороть хуйню"),
                ("чушью", "хуйнёй"),
                ("ерунду", "хуйню"),
                ("ерундой", "хуйнёй"),
                ("чепуху", "хуйню"),
                ("фигню", "хуйню"),
                ("чушь", "хуйня"),
                ("ерунда", "хуйня"),
                ("чепуха", "хуйня"),
                ("фигня", "хуйня"),
                ("бред", "хуйня"),
            ] {
                if from.contains(' ') {
                    s = s.replace(from, to);
                } else if from == "бред" && crate::translate::renpy::gender::after_masculine(&s, from) {
                    continue;
                } else {
                    s = crate::translate::renpy::gender::accusative_after(&replace_ru_word(&s, from, to), "хуйня", "хуйню");
                }
            }
        }
        if contains_en_word(&en_low, "shit") && !contains_en_word(&en_low, "good shit") {
            for &from in &["блин", "фигня"] {
                s = replace_ru_word(&s, from, "дерьмо");
            }
        }
        if contains_en_word(&en_low, "fuck") {
            s = s.replace("Чёрт побери", "Блядь").replace("чёрт побери", "блядь");
            s = replace_ru_word(&s, "блин", "блядь");
        }
        if contains_en_word(&en_low, "asshole") || contains_en_word(&en_low, "dickhead") {
            for &from in &["придурок", "козёл", "козел", "задница"] {
                s = replace_ru_word(&s, from, "мудак");
            }
        }
        if contains_en_word(&en_low, "dumbass") || contains_en_word(&en_low, "dipshit") {
            for &from in &["придурок", "тупица", "идиот"] {
                s = replace_ru_word(&s, from, "долбоёб");
            }
        }
        if contains_en_word(&en_low, "motherfucker") {
            s = s.replace("Сукин сын", "Уёбок").replace("сукин сын", "уёбок");
            for &from in &["ублюдок", "мерзавец", "подонок"] {
                s = replace_ru_word(&s, from, "уёбок");
            }
        }
        if contains_en_word(&en_low, "cock") || contains_en_word(&en_low, "cocks") {
            for &(from, to) in &[
                ("петух", "член"),
                ("петуха", "члена"),
                ("петуху", "члену"),
                ("петухом", "членом"),
                ("петухе", "члене"),
                ("петухи", "члены"),
                ("петухов", "членов"),
            ] {
                s = replace_ru_word(&s, from, to);
            }
        }
        if contains_en_word(&en_low, "pussy") || contains_en_word(&en_low, "pussies") {
            for &(from, to) in &[
                ("кошка", "киска"),
                ("кошку", "киску"),
                ("кошки", "киски"),
                ("кошке", "киске"),
                ("кошкой", "киской"),
                ("кошечка", "киска"),
                ("кошечку", "киску"),
                ("кошечки", "киски"),
            ] {
                s = replace_ru_word(&s, from, to);
            }
        }
        if contains_en_word(&en_low, "tits")
            || contains_en_word(&en_low, "titties")
            || contains_en_word(&en_low, "boobs")
            || contains_en_word(&en_low, "boobies")
        {
            for &(from, to) in &[
                ("синицы", "сиськи"),
                ("синички", "сиськи"),
                ("синиц", "сисек"),
                ("синичек", "сисек"),
            ] {
                s = replace_ru_word(&s, from, to);
            }
        }
        if contains_en_word(&en_low, "slut") || contains_en_word(&en_low, "whore") {
            for &(from, to) in &[
                ("распутница", "шлюха"),
                ("распутницу", "шлюху"),
                ("распутницы", "шлюхи"),
                ("неряха", "шлюха"),
                ("неряху", "шлюху"),
            ] {
                s = replace_ru_word(&s, from, to);
            }
        }
        if contains_en_word(&en_low, "cowgirl") {
            for &(from, to) in &[
                ("пастушка", "наездница"),
                ("пастушкой", "наездницей"),
                ("пастушку", "наездницу"),
            ] {
                s = replace_ru_word(&s, from, to);
            }
        }
        if en_low.contains("doggystyle") || en_low.contains("doggy style") {
            s = s.replace("по-собачьи", "раком").replace("По-собачьи", "Раком");
        }
        if contains_en_word(&en_low, "creampie") {
            s = s
                .replace("кремовый пирог", "кончить внутрь")
                .replace("Кремовый пирог", "Кончить внутрь");
        }
        if contains_en_word(&en_low, "deepthroat") {
            s = s
                .replace("глубокое горло", "глубокая глотка")
                .replace("Глубокое горло", "Глубокая глотка");
        }
        if orig.contains("dick") && !orig.contains("Dick") {
            for &(from, to) in &[("дик", "член"), ("дика", "члена"), ("дику", "члену"), ("диком", "членом")] {
                s = replace_ru_word(&s, from, to);
            }
        }
        let anatomy_ctx = [
            "cock", "dick", "suck", "sucking", "lick", "licking", "cum", "fuck",
            "fucking", "sack", "scrotum", "groin", "crotch", "stroke", "stroking",
        ]
        .iter()
        .any(|w| contains_en_word(&en_low, w));
        if contains_en_word(&en_low, "balls")
            && (anatomy_ctx || en_low.contains("in the balls") || en_low.contains("by the balls"))
        {
            for &(from, to) in &[
                ("мячи", "яйца"),
                ("шары", "яйца"),
                ("мячей", "яиц"),
                ("шаров", "яиц"),
                ("мячам", "яйцам"),
                ("шарам", "яйцам"),
                ("мячами", "яйцами"),
                ("шарами", "яйцами"),
                ("мячах", "яйцах"),
                ("шарах", "яйцах"),
            ] {
                s = replace_ru_word(&s, from, to);
            }
        }
        if contains_en_word(&en_low, "nuts") && (anatomy_ctx || en_low.contains("in the nuts")) {
            for &(from, to) in &[
                ("орехи", "яйца"),
                ("орехов", "яиц"),
                ("орехам", "яйцам"),
                ("орехами", "яйцами"),
                ("орехах", "яйцах"),
            ] {
                s = replace_ru_word(&s, from, to);
            }
        }
        s = naturalize_colloquial_ru(orig, &s);
        s = naturalize_tag_question_ru(orig, &s);
    }

    for &(bad, good) in &[
        ("покачал его головой", "покачал головой"),
        ("покачал своей головой", "покачал головой"),
        ("покачала её головой", "покачала головой"),
        ("покачала своей головой", "покачала головой"),
        ("кивнул его головой", "кивнул головой"),
        ("кивнул своей головой", "кивнул головой"),
        ("кивнула её головой", "кивнула головой"),
        ("кивнула своей головой", "кивнула головой"),
        ("пожал моими плечами", "пожал плечами"),
        ("пожал его плечами", "пожал плечами"),
        ("пожал своими плечами", "пожал плечами"),
        ("пожала моими плечами", "пожала плечами"),
        ("пожала её плечами", "пожала плечами"),
        ("пожала своими плечами", "пожала плечами"),
        ("закатил его глаза", "закатил глаза"),
        ("закатил свои глаза", "закатил глаза"),
        ("закатил мои глаза", "закатил глаза"),
        ("закатила её глаза", "закатила глаза"),
        ("закатила свои глаза", "закатила глаза"),
        ("закатила мои глаза", "закатила глаза"),
        ("закрыл мои глаза", "закрыл глаза"),
        ("закрыл свои глаза", "закрыл глаза"),
        ("закрыла мои глаза", "закрыла глаза"),
        ("закрыла свои глаза", "закрыла глаза"),
        ("открыл мои глаза", "открыл глаза"),
        ("открыл свои глаза", "открыл глаза"),
        ("открыла мои глаза", "открыла глаза"),
        ("открыла свои глаза", "открыла глаза"),
        ("прикусила её губу", "прикусила губу"),
        ("прикусила свою губу", "прикусила губу"),
        ("прикусил его губу", "прикусил губу"),
        ("прикусил свою губу", "прикусил губу"),
        ("не могу помочь этому", "ничего не могу с этим поделать"),
        ("не мог помочь этому", "ничего не мог с этим поделать"),
        ("не могла помочь этому", "ничего не могла с этим поделать"),
        ("Долгое время не виделись", "Давно не виделись"),
        ("долгое время не виделись", "давно не виделись"),
    ] {
        if s.contains(bad) {
            s = s.replace(bad, good);
        }
    }

    s = fix_ru_punctuation(&s);

    let orig_trim_end = orig.trim_end();
    if orig_trim_end.ends_with('?') && !orig_trim_end.ends_with("?\"") && s.ends_with('.') && !s.ends_with("..") {
        s.pop();
        s.push('?');
    }

    if orig.to_ascii_lowercase().contains("street kombat") {
        if orig.trim().eq_ignore_ascii_case("street kombat") {
            s = "Стрит Комбат".to_string();
        } else {
            s = s
                .replace("уличный бой", "Стрит Комбат")
                .replace("Уличный бой", "Стрит Комбат")
                .replace("уличного боя", "Стрит Комбат")
                .replace("уличном бое", "Стрит Комбат")
                .replace("уличные бои", "Стрит Комбат")
                .replace("Уличные бои", "Стрит Комбат");
        }
    }

    s = fix_terms_ru(orig, &s);

    let first_visible_en = {
        let mut in_b = false;
        let mut found = None;
        for ch in orig.chars() {
            if ch == '{' {
                in_b = true;
                continue;
            }
            if in_b {
                if ch == '}' {
                    in_b = false;
                }
                continue;
            }
            if matches!(ch, '"' | '\'' | '(' | '«' | '*' | ' ' | '\t') {
                continue;
            }
            found = Some(ch);
            break;
        }
        found
    };
    if first_visible_en.map(|c| c.is_ascii_uppercase()).unwrap_or(false) {
        let mut cap = String::with_capacity(s.len() + 2);
        let mut in_b = false;
        let mut done = false;
        for ch in s.chars() {
            if !done {
                if ch == '{' {
                    in_b = true;
                    cap.push(ch);
                    continue;
                }
                if in_b {
                    if ch == '}' {
                        in_b = false;
                    }
                    cap.push(ch);
                    continue;
                }
                if matches!(ch, '"' | '\'' | '(' | '«' | '*' | ' ' | '\t') {
                    cap.push(ch);
                    continue;
                }
                done = true;
                if is_cyrillic_char(ch) && ch.is_lowercase() {
                    for up in ch.to_uppercase() {
                        cap.push(up);
                    }
                    continue;
                }
            }
            cap.push(ch);
        }
        s = cap;
    }
    if colloquial {
        s = restore_en_stretch_ru(orig, &s);
        s = restore_en_stutter_ru(orig, &s);
        s = fix_intonation_ru(orig, &s);
    }
    s
}

fn uppercase_cyrillic_outside_tags(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 8);
    let mut in_curly = false;
    let mut in_sq = false;
    for ch in s.chars() {
        if ch == '{' {
            in_curly = true;
            out.push(ch);
            continue;
        }
        if in_curly {
            if ch == '}' {
                in_curly = false;
            }
            out.push(ch);
            continue;
        }
        if ch == '[' {
            in_sq = true;
            out.push(ch);
            continue;
        }
        if in_sq {
            if ch == ']' {
                in_sq = false;
            }
            out.push(ch);
            continue;
        }
        if is_cyrillic_char(ch) {
            for up in ch.to_uppercase() {
                out.push(up);
            }
        } else {
            out.push(ch);
        }
    }
    out
}

fn fix_intonation_ru(orig: &str, text: &str) -> String {
    let mut s = text.to_string();

    for &(bad, good) in &[
        ("*Приглушить*", "*Приглушённо*"),
        ("*Вздох*", "*Вздыхает*"),
        ("*Хихиканье*", "*Хихикает*"),
        ("*Румянец*", "*Краснеет*"),
        ("*Кашель*", "*Кашляет*"),
    ] {
        let mut from = 0;
        while let Some(at) = s[from..].find(bad).map(|i| i + from) {
            if s[..at].ends_with(char::is_alphabetic) {
                from = at + bad.len();
            } else {
                s.replace_range(at..at + bad.len(), good);
                from = at + good.len();
            }
        }
    }

    let has_ru_stut = s.split(|c: char| !is_cyrillic_char(c) && c != '-').any(|tok| {
        let chs: Vec<char> = tok.chars().collect();
        chs.len() >= 4 && is_cyrillic_char(chs[0]) && chs[1] == '-' && chs[2].to_lowercase().next() == chs[0].to_lowercase().next()
    });
    if !has_ru_stut && orig.contains('-') {
        for &(en_stut, ru_word, ru_stut) in &[
            ("Y-yes", "Да", "Д-да"),
            ("y-yes", "да", "д-да"),
            ("N-no", "Нет", "Н-нет"),
            ("n-no", "нет", "н-нет"),
            ("O-oh", "Ох", "О-ох"),
            ("o-oh", "ох", "о-ох"),
            ("D-damn", "Блин", "Б-блин"),
            ("d-damn", "блин", "б-блин"),
            ("D-damn", "Чёрт", "Ч-чёрт"),
            ("d-damn", "чёрт", "ч-чёрт"),
            ("F-fuck", "Блядь", "Б-блядь"),
            ("f-fuck", "блядь", "б-блядь"),
            ("J-just", "Просто", "П-просто"),
            ("j-just", "просто", "п-просто"),
            ("W-wait", "Подожди", "П-подожди"),
            ("w-wait", "подожди", "п-подожди"),
            ("S-stop", "Стой", "С-стой"),
            ("s-stop", "стой", "с-стой"),
            ("P-please", "Пожалуйста", "П-пожалуйста"),
            ("p-please", "пожалуйста", "п-пожалуйста"),
            ("A-are", "Ты", "Т-ты"),
            ("a-are", "ты", "т-ты"),
        ] {
            if orig.contains(en_stut) {
                let mut replaced = false;
                let mut out = String::with_capacity(s.len() + 4);
                let mut rest = s.as_str();
                while let Some(idx) = rest.find(ru_word) {
                    let left_ok = !prev_is_letter(&out, &rest[..idx]) && !rest[..idx].ends_with('-');
                    let after = &rest[idx + ru_word.len()..];
                    let right_ok = !after.chars().next().map(is_cyrillic_char).unwrap_or(false);
                    if left_ok && right_ok {
                        out.push_str(&rest[..idx]);
                        out.push_str(ru_stut);
                        out.push_str(after);
                        replaced = true;
                        break;
                    }
                    out.push_str(&rest[..idx + ru_word.len()]);
                    rest = after;
                }
                if replaced {
                    s = out;
                    break;
                }
            }
        }
    }

    let orig_no_tags = {
        let mut out = String::new();
        let mut in_c = false;
        let mut in_s = false;
        for ch in orig.chars() {
            if ch == '{' { in_c = true; continue; }
            if in_c { if ch == '}' { in_c = false; } continue; }
            if ch == '[' { in_s = true; continue; }
            if in_s { if ch == ']' { in_s = false; } continue; }
            out.push(ch);
        }
        out
    };
    let extra = s.trim_end();
    if orig.trim_end().ends_with('}') && extra.strip_suffix('~').is_some_and(|head| head.ends_with('}')) {
        s.truncate(extra.len() - 1);
    }
    if orig_no_tags.trim_end().ends_with('~') && !crate::translate::renpy::gender::strip_tags(&s).trim_end().ends_with('~') {
        let mut at = s.trim_end().len();
        while s[..at].ends_with('}') {
            let Some(open) = s[..at].rfind('{') else { break };
            at = s[..open].trim_end().len();
        }
        s.insert(at, '~');
    }
    let o_alpha: Vec<char> = orig_no_tags.chars().filter(|c| c.is_ascii_alphabetic()).collect();
    if o_alpha.len() >= 6 && o_alpha.iter().all(|c| c.is_uppercase()) {
        s = uppercase_cyrillic_outside_tags(&s);
    }
    s
}

fn replace_ascii_word(text: &str, from: &str, to: &str) -> String {
    let bytes = text.as_bytes();
    let fbytes = from.as_bytes();
    let flen = fbytes.len();
    if flen == 0 || bytes.len() < flen {
        return text.to_string();
    }
    let mut out = String::with_capacity(text.len() + 8);
    let mut i = 0usize;
    while i < bytes.len() {
        if i + flen <= bytes.len() && &bytes[i..i + flen] == fbytes {
            let left_ok = i == 0 || !bytes[i - 1].is_ascii_alphanumeric();
            let right_ok = i + flen == bytes.len() || !bytes[i + flen].is_ascii_alphanumeric();
            if left_ok && right_ok {
                out.push_str(to);
                i += flen;
                continue;
            }
        }
        let ch = text[i..].chars().next().unwrap();
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

fn fix_terms_ru(orig: &str, text: &str) -> String {
    let mut s = text.to_string();
    let en_low = en_lower(orig);
    if contains_en_word(&en_low, "rookie") {
        for &(from, to) in &[
            ("новичок", "салага"),
            ("новичка", "салаги"),
            ("новичку", "салаге"),
            ("новичком", "салагой"),
            ("новичке", "салаге"),
        ] {
            s = replace_ru_word(&s, from, to);
        }
    }
    if contains_en_word(&en_low, "valda") {
        for &(from, to) in &[
            ("валда", "вальда"),
            ("валды", "вальды"),
            ("валде", "вальде"),
            ("валду", "вальду"),
            ("валдой", "вальдой"),
        ] {
            s = replace_ru_word(&s, from, to);
        }
    }
    if orig.contains("C.P.I.") {
        s = replace_ru_word(&s, "ипц", "C.P.I.");
    }
    if orig.contains("C.X.") {
        for bad in ["С.Х.", "С.X.", "C.Х.", "Си-Си", "си-си"] {
            if s.contains(bad) {
                s = s.replace(bad, "C.X.");
            }
        }
        s = replace_ru_word(&s, "сиси", "C.X.");
    }
    let has_condict = contains_en_word(&en_low, "condict");
    let has_condicts = contains_en_word(&en_low, "condicts");
    if has_condict || has_condicts {
        s = replace_ascii_word(&s, "Condict", "Кондикт");
        s = replace_ascii_word(&s, "condict", "кондикт");
        s = replace_ascii_word(&s, "Condicts", "Кондикты");
        s = replace_ascii_word(&s, "condicts", "кондикты");
        if !contains_en_word(&en_low, "criminal") && !contains_en_word(&en_low, "criminals") {
            for &(from, to) in &[
                ("преступник", "Кондикт"),
                ("преступника", "Кондикта"),
                ("преступнику", "Кондикту"),
                ("преступником", "Кондиктом"),
                ("преступнике", "Кондикте"),
                ("преступники", "Кондикты"),
                ("преступников", "Кондиктов"),
                ("преступникам", "Кондиктам"),
                ("преступниками", "Кондиктами"),
                ("преступниках", "Кондиктах"),
            ] {
                s = replace_ru_word(&s, from, to);
            }
        }
        if !contains_en_word(&en_low, "convict")
            && !contains_en_word(&en_low, "convicts")
            && !contains_en_word(&en_low, "condemn")
            && !contains_en_word(&en_low, "condemns")
        {
            for &(from, to) in &[
                ("осуждённый", "Кондикт"),
                ("осужденный", "Кондикт"),
                ("осуждённого", "Кондикта"),
                ("осужденного", "Кондикта"),
                ("осуждённому", "Кондикту"),
                ("осужденному", "Кондикту"),
                ("осуждённым", "Кондиктом"),
                ("осужденным", "Кондиктом"),
                ("осуждённом", "Кондикте"),
                ("осужденном", "Кондикте"),
                ("осуждённые", "Кондикты"),
                ("осужденные", "Кондикты"),
                ("осуждённых", "Кондиктов"),
                ("осужденных", "Кондиктов"),
                ("осуждёнными", "Кондиктами"),
                ("осужденными", "Кондиктами"),
            ] {
                s = replace_ru_word(&s, from, to);
            }
            let verb_rep = if has_condicts { "Кондикты" } else { "Кондикт" };
            s = replace_ru_word(&s, "осуждает", verb_rep);
        }
    }
    if en_low.contains("core breaker") {
        for &(from, to) in &[
            ("кернер", "Разрушитель Ядра"),
            ("кернера", "Разрушителя Ядра"),
            ("кернеру", "Разрушителю Ядра"),
            ("кернером", "Разрушителем Ядра"),
            ("кернере", "Разрушителе Ядра"),
        ] {
            s = replace_ru_word(&s, from, to);
        }
    }
    if en_low.contains("red-hair boy") || en_low.contains("red-haired boy") {
        for &(from, to) in &[
            ("рыжеволосый мальчик", "рыжик"),
            ("Рыжеволосый мальчик", "Рыжик"),
            ("рыжий мальчик", "рыжик"),
            ("Рыжий мальчик", "Рыжик"),
        ] {
            if s.contains(from) {
                s = s.replace(from, to);
            }
        }
    }
    if s.contains("нести хуйня") {
        s = s.replace("нести хуйня", "нести хуйню");
    }
    if s.contains("этого твоего робо-игрушку") {
        s = s.replace("этого твоего робо-игрушку", "эту твою робо-игрушку");
    }
    if en_low.contains("stay low") {
        s = s
            .replace("оставайся на низком уровне", "не высовывайся")
            .replace("оставайтесь на низком уровне", "не высовывайся");
    }
    if en_low.starts_with("liar,") || en_low.starts_with("liar.") || en_low.starts_with("liar!") {
        if let Some(rest) = s.strip_prefix("Лжец") {
            s = format!("Врёшь{rest}");
        }
    }
    if en_low.contains("name's ") && s.contains("Имя ") {
        s = s.replace("Имя ", "Я ");
    }
    if en_low.contains("go get 'em") || en_low.contains("go get them") {
        s = s.replace("Иди возьми их", "Покажи им");
        if contains_en_word(&en_low, "senior") {
            s = replace_ru_word(&s, "старший", "старшой");
        }
    }
    if en_low.contains("sis valda") {
        s = s
            .replace("Сис Вальда", "Сестрёнка Вальда")
            .replace("сис Вальда", "сестрёнка Вальда")
            .replace("Сис Валда", "Сестрёнка Вальда")
            .replace("сис Валда", "сестрёнка Вальда");
    }
    for &(from, to) in &[
        ("сестренка", "сестрёнка"),
        ("сестренки", "сестрёнки"),
        ("сестренке", "сестрёнке"),
        ("сестренку", "сестрёнку"),
        ("сестренкой", "сестрёнкой"),
    ] {
        s = replace_ru_word(&s, from, to);
    }
    if s.contains("все ещё") {
        s = s.replace("все ещё", "всё ещё");
    }
    if orig.contains("Mc") || orig.contains("Mac") {
        let mut fixed_mc = String::with_capacity(s.len());
        let mut rest = s.as_str();
        while let Some(idx) = rest.find("Мак") {
            fixed_mc.push_str(&rest[..idx + "Мак".len()]);
            rest = &rest[idx + "Мак".len()..];
            if let Some(ch) = rest.chars().next() {
                if is_cyrillic_char(ch) && ch.is_uppercase() {
                    for lc in ch.to_lowercase() {
                        fixed_mc.push(lc);
                    }
                    rest = &rest[ch.len_utf8()..];
                }
            }
        }
        fixed_mc.push_str(rest);
        s = fixed_mc;
    }
    let orig_trim = orig.trim();
    if orig_trim.starts_with("Good.") {
        if en_low.contains("good. glad to know") && s.starts_with("Хороший. Рад знать") {
            s = format!("Вот и славно. Приятно знать{}", &s["Хороший. Рад знать".len()..]);
        } else if let Some(rest) = s.strip_prefix("Хороший.") {
            s = format!("Хорошо.{rest}");
        }
    }
    if orig_trim.ends_with(" Why?") {
        if let Some(head) = s.strip_suffix(" Почему?") {
            s = format!("{head} А что?");
        }
    }
    if orig.contains("Used to?") && s.contains("Привыкший?") {
        s = s.replace("Привыкший?", "Был?");
    }
    s = fix_coverage_ru(orig, &s);
    s = fix_idioms_ru(&en_low, &s);
    s
}

fn collapse_intraword_wait_tags(s: &str) -> String {
    if !s.contains("{w") {
        return s.to_string();
    }
    let mut out = String::with_capacity(s.len());
    let chars: Vec<char> = s.chars().collect();
    let n = chars.len();
    let mut i = 0usize;
    while i < n {
        if chars[i] == '{' && i + 1 < n && chars[i + 1] == 'w' {
            let mut j = i + 2;
            while j < n && chars[j] != '}' {
                j += 1;
            }
            if j < n && chars[j] == '}' {
                let prev_alpha = out.chars().last().map(|c| c.is_ascii_alphabetic()).unwrap_or(false);
                let next_alpha = j + 1 < n && chars[j + 1].is_ascii_alphabetic();
                if prev_alpha && next_alpha {
                    i = j + 1;
                    continue;
                }
            }
        }
        out.push(chars[i]);
        i += 1;
    }
    out
}

fn extract_intraword_wait_tags(s: &str) -> Vec<String> {
    let mut tags = Vec::new();
    let chars: Vec<char> = s.chars().collect();
    let n = chars.len();
    let mut i = 0usize;
    while i < n {
        if chars[i] == '{' && i + 1 < n && chars[i + 1] == 'w' {
            let mut j = i + 2;
            while j < n && chars[j] != '}' {
                j += 1;
            }
            if j < n && chars[j] == '}' {
                let prev_alpha = i > 0 && chars[i - 1].is_ascii_alphabetic();
                let next_alpha = j + 1 < n && chars[j + 1].is_ascii_alphabetic();
                if prev_alpha && next_alpha {
                    tags.push(chars[i..=j].iter().collect());
                    i = j + 1;
                    continue;
                }
            }
        }
        i += 1;
    }
    tags
}

fn distribute_wait_tags_ru(base: &str, tags: &[String]) -> String {
    if tags.is_empty() {
        return base.to_string();
    }
    let letters: Vec<char> = base.chars().take_while(|c| is_cyrillic_char(*c)).collect();
    let suffix: String = base.chars().skip(letters.len()).collect();
    if letters.is_empty() {
        return format!("{}{}", base, tags.concat());
    }
    let mut expanded = letters.clone();
    let target_letters = tags.len() + 1;
    if expanded.len() < target_letters {
        let extra = target_letters - expanded.len();
        let insert_pos = if expanded.len() >= 2 { expanded.len() - 1 } else { 1 };
        let repeat_ch = expanded[insert_pos - 1].to_lowercase().next().unwrap_or(expanded[0]);
        for _ in 0..extra {
            expanded.insert(insert_pos, repeat_ch);
        }
    }
    let mut out = String::with_capacity(base.len() + tags.len() * 10);
    for (idx, ch) in expanded.iter().enumerate() {
        out.push(*ch);
        if idx < tags.len() {
            out.push_str(&tags[idx]);
        }
    }
    out.push_str(&suffix);
    out
}

fn fix_coverage_ru(orig: &str, text: &str) -> String {
    let mut s = text.to_string();
    let collapsed = collapse_intraword_wait_tags(orig);
    let clow = collapsed.trim().to_ascii_lowercase();
    let wait_tags = extract_intraword_wait_tags(orig);
    if !s.chars().any(is_cyrillic_char) {
        if clow == "que pasa, prima." {
            return "Как дела, кузина.".to_string();
        }
        if clow == "¡dios mío!" || clow == "dios mio!" {
            return "Боже мой!".to_string();
        }
        if (clow.contains("snoo") && clow.contains("re")) || clow == "*snore*" || clow == "{i}*snore*{/i}" {
            let word = distribute_wait_tags_ru("Хрр", &wait_tags);
            if orig.contains("{i}") && orig.contains("{/i}") {
                return format!("{{i}}*{word}*{{/i}}");
            }
            return format!("*{word}*");
        }
        if clow.starts_with("heee") && clow.ends_with("y!") {
            return distribute_wait_tags_ru("Ээй!", &wait_tags);
        }
        for &(en_snd, ru_snd) in &[
            ("bzzzt", "Бззт"),
            ("thud", "Бух"),
            ("slurp", "Хлюп"),
            ("mmmph", "Мм-мф"),
            ("kawaii", "Каваи"),
            ("senpai", "Сэмпай"),
        ] {
            if clow.trim_matches(|c: char| !c.is_ascii_alphabetic()) == en_snd {
                return distribute_wait_tags_ru(ru_snd, &wait_tags);
            }
        }
    }
    if s.contains("{w=") && s.contains("R{w=") && s.contains("G{w=") {
        s = s.replace("{w=0.1}R{w=0.1}R{w=0.1}R{w=0.1}G{w=0.1}H", "{w=0.1}Р{w=0.1}Р{w=0.1}Р{w=0.1}Г{w=0.1}Х");
    }
    s
}

fn fix_title_case_ui_ru(text: &str) -> String {
    const COMMON_LOWER: &[&str] = &[
        "Страница", "Конец", "Вечеринка", "Меню", "Настройки", "Галерея",
        "День", "Ночь", "Утро", "Вечер", "Глава", "Сцена", "Комната", "Дом",
    ];
    let mut out = text.to_string();
    for &w in COMMON_LOWER {
        let needle = format!(" {w}");
        if out.contains(&needle) {
            let low = format!(" {}", w.to_lowercase());
            out = out.replace(&needle, &low);
        }
    }
    out
}

fn idioms_ru_table() -> &'static Vec<(String, String, String)> {
    static TABLE: OnceLock<Vec<(String, String, String)>> = OnceLock::new();
    TABLE.get_or_init(|| {
        const RAW: &str = include_str!("data/idioms_ru.tsv");
        let mut out = Vec::new();
        for line in RAW.lines() {
            let l = line.trim_end_matches('\r');
            if l.is_empty() || l.starts_with('#') {
                continue;
            }
            let mut cols = l.split('\t');
            if let (Some(en), Some(bad), Some(good)) = (cols.next(), cols.next(), cols.next()) {
                if !en.is_empty() && !bad.is_empty() && !good.is_empty() {
                    out.push((en.to_ascii_lowercase(), bad.to_string(), good.to_string()));
                }
            }
        }
        out
    })
}

fn fix_idioms_ru(en_low: &str, text: &str) -> String {
    let mut s = text.to_string();
    for (en_needle, bad_ru, good_ru) in idioms_ru_table() {
        if en_low.contains(en_needle.as_str()) && s.contains(bad_ru.as_str()) {
            s = s.replace(bad_ru.as_str(), good_ru.as_str());
        }
    }
    if en_low.contains("are there more of you") {
        for &(from, to) in &[
            ("Вас ещё есть?", "Есть ещё такие, как ты?"),
            ("Вас еще есть?", "Есть ещё такие, как ты?"),
            ("Тебя ещё есть?", "Есть ещё такие, как ты?"),
            ("Тебя еще есть?", "Есть ещё такие, как ты?"),
        ] {
            if s.contains(from) {
                s = s.replace(from, to);
            }
        }
    }
    if en_low.starts_with("anyway") {
        let sl = s.to_lowercase();
        if sl.ends_with("ладно?") || sl.ends_with("ладно?!") {
            s = replace_leading_ru_word(&s, &["Ладно"], "В общем");
        }
    }
    if en_low.contains("good call") {
        for &(from, to) in &[
            ("Хороший звонок", "Дельно"),
            ("хороший звонок", "дельно"),
            ("Отличный звонок", "Дельно"),
            ("отличный звонок", "дельно"),
        ] {
            if s.contains(from) {
                s = s.replace(from, to);
            }
        }
    }
    if en_low.contains("page out of") || en_low.contains("page from") {
        for &(from, to) in &[
            ("Вырви страницу из моей книги", "Бери с меня пример"),
            ("вырви страницу из моей книги", "бери с меня пример"),
            ("Возьми страницу из моей книги", "Бери с меня пример"),
            ("возьми страницу из моей книги", "бери с меня пример"),
            ("Вырвите страницу из моей книги", "Берите с меня пример"),
            ("вырвите страницу из моей книги", "берите с меня пример"),
            ("Возьмите страницу из моей книги", "Берите с меня пример"),
            ("возьмите страницу из моей книги", "берите с меня пример"),
            ("вырвать страницу из моей книги", "брать с меня пример"),
            ("взять страницу из моей книги", "брать с меня пример"),
            ("Вырви страницу из его книги", "Бери с него пример"),
            ("вырви страницу из его книги", "бери с него пример"),
            ("Возьми страницу из его книги", "Бери с него пример"),
            ("возьми страницу из его книги", "бери с него пример"),
            ("Вырви страницу из её книги", "Бери с неё пример"),
            ("вырви страницу из её книги", "бери с неё пример"),
            ("Возьми страницу из её книги", "Бери с неё пример"),
            ("возьми страницу из её книги", "бери с неё пример"),
            ("вырви страницу из твоей книги", "бери с тебя пример"),
            ("возьми страницу из твоей книги", "бери с тебя пример"),
        ] {
            if s.contains(from) {
                s = s.replace(from, to);
            }
        }
    }
    if en_low.contains("bury it deeper") || en_low.contains("bury that deeper") {
        for &(from, to) in &[
            ("похоронить это ещё глубже", "загнать это ещё поглубже"),
            ("похоронить это еще глубже", "загнать это ещё поглубже"),
            ("похоронить это глубже", "загнать это поглубже"),
            ("закопать это глубже", "загнать это поглубже"),
            ("хоронить это глубже", "загонять это поглубже"),
            ("похорони это глубже", "загони это поглубже"),
        ] {
            if s.contains(from) {
                s = s.replace(from, to);
            }
        }
    }
    let real_cake = ["cut", "eat", "ate", "eating", "want", "wants", "wanted", "bring", "brought", "give", "gave", "grab", "take", "took", "another", "last", "try", "order", "ordered", "share", "bake", "plate"]
        .iter()
        .any(|w| contains_en_word(en_low, w));
    if en_low.contains("piece of cake") && !real_cake {
        for &(from, to) in &[
            ("Кусок торта", "Раз плюнуть"),
            ("кусок торта", "раз плюнуть"),
            ("Кусочек торта", "Раз плюнуть"),
            ("кусочек торта", "раз плюнуть"),
        ] {
            if s.contains(from) {
                s = s.replace(from, to);
            }
        }
    }
    if en_low.contains("ring a bell") || en_low.contains("rings a bell") {
        for &(from, to) in &[
            ("звенит в колокольчик", "знакомо звучит"),
            ("звонит в колокольчик", "знакомо звучит"),
            ("звонит в колокол", "знакомо звучит"),
            ("звенит колокольчик", "знакомо звучит"),
        ] {
            if s.contains(from) {
                s = s.replace(from, to);
            }
        }
    }
    if en_low.contains("pulling my leg") || en_low.contains("pull my leg") {
        for &(from, to) in &[
            ("тянешь меня за ногу", "разыгрываешь меня"),
            ("тянет меня за ногу", "разыгрывает меня"),
            ("дёргаешь меня за ногу", "разыгрываешь меня"),
            ("дергаешь меня за ногу", "разыгрываешь меня"),
        ] {
            if s.contains(from) {
                s = s.replace(from, to);
            }
        }
    }
    if en_low.contains("spill the beans") {
        for &(from, to) in &[
            ("Пролей бобы", "Выкладывай"),
            ("пролей бобы", "выкладывай"),
            ("Пролейте бобы", "Выкладывайте"),
            ("пролейте бобы", "выкладывайте"),
            ("пролить бобы", "выложить всё"),
            ("высыпать бобы", "выложить всё"),
        ] {
            if s.contains(from) {
                s = s.replace(from, to);
            }
        }
    }
    if en_low.contains("cut me some slack") {
        for &(from, to) in &[
            ("Дай мне немного слабины", "Не дави на меня"),
            ("дай мне немного слабины", "не дави на меня"),
            ("Дайте мне немного слабины", "Не давите на меня"),
            ("дайте мне немного слабины", "не давите на меня"),
        ] {
            if s.contains(from) {
                s = s.replace(from, to);
            }
        }
    }
    if en_low.contains("on the same page") {
        s = s.replace("на одной странице", "на одной волне");
    }
    if en_low.contains("call it a day") {
        for &(from, to) in &[
            ("назвать это днём", "закругляться"),
            ("назвать это днем", "закругляться"),
        ] {
            if s.contains(from) {
                s = s.replace(from, to);
            }
        }
    }
    if en_low.contains("hit the road") {
        for &(from, to) in &[
            ("ударить по дороге", "отправиться в путь"),
            ("бить по дороге", "отправляться в путь"),
        ] {
            if s.contains(from) {
                s = s.replace(from, to);
            }
        }
    }
    if en_low.contains("break a leg") {
        for &(from, to) in &[
            ("Сломай ногу", "Ни пуха ни пера"),
            ("сломай ногу", "ни пуха ни пера"),
            ("Сломайте ногу", "Ни пуха ни пера"),
            ("сломайте ногу", "ни пуха ни пера"),
        ] {
            if s.contains(from) {
                s = s.replace(from, to);
            }
        }
    }
    if en_low.contains("get off my back") {
        for &(from, to) in &[
            ("Слезь с моей спины", "Отстань от меня"),
            ("слезь с моей спины", "отстань от меня"),
            ("Слезьте с моей спины", "Отстаньте от меня"),
            ("слезьте с моей спины", "отстаньте от меня"),
        ] {
            if s.contains(from) {
                s = s.replace(from, to);
            }
        }
    }
    s
}

fn stretch_ru_word_once(text: &str, targets: &[(&str, char)], extra: usize, occ_idx: usize) -> Option<String> {
    let chars: Vec<char> = text.chars().collect();
    let n = chars.len();
    let mut i = 0usize;
    let mut b_depth = 0usize;
    let mut k_depth = 0usize;
    let mut matches: Vec<(usize, usize, String, char, bool)> = Vec::new();
    while i < n {
        let ch = chars[i];
        if ch == '{' {
            b_depth += 1;
            i += 1;
            continue;
        }
        if ch == '}' {
            b_depth = b_depth.saturating_sub(1);
            i += 1;
            continue;
        }
        if ch == '[' {
            k_depth += 1;
            i += 1;
            continue;
        }
        if ch == ']' {
            k_depth = k_depth.saturating_sub(1);
            i += 1;
            continue;
        }
        if b_depth == 0 && k_depth == 0 && is_cyrillic_char(ch) {
            let start = i;
            while i < n && is_cyrillic_char(chars[i]) {
                i += 1;
            }
            let word: String = chars[start..i].iter().collect();
            let low = word.to_lowercase();
            let mut collapsed = String::with_capacity(low.len());
            let mut run = 1usize;
            let mut prev = '\0';
            let mut already_stretched = false;
            for c in low.chars() {
                if c == prev {
                    run += 1;
                    if run >= 3 {
                        already_stretched = true;
                    }
                } else {
                    collapsed.push(c);
                    prev = c;
                    run = 1;
                }
            }
            for &(target, vowel) in targets {
                if already_stretched {
                    let mut t_col = String::with_capacity(target.len());
                    let mut tp = '\0';
                    for tc in target.chars() {
                        if tc != tp {
                            t_col.push(tc);
                            tp = tc;
                        }
                    }
                    if collapsed == t_col {
                        matches.push((start, i, match_case(&word, target), vowel, true));
                        break;
                    }
                }
                if low == target {
                    matches.push((start, i, word.clone(), vowel, false));
                    break;
                }
            }
            continue;
        }
        i += 1;
    }
    if matches.is_empty() {
        return None;
    }
    let pick = occ_idx.min(matches.len() - 1);
    if matches[pick].4 && matches.iter().enumerate().all(|(idx, m)| idx == pick || !m.4) {
        return None;
    }
    let mut out = String::with_capacity(text.len() + extra * 2);
    let mut cursor = 0usize;
    for (idx, &(start, end, ref base_word, vowel, was_stretched)) in matches.iter().enumerate() {
        if idx != pick && !was_stretched {
            continue;
        }
        for &c in &chars[cursor..start] {
            out.push(c);
        }
        if idx == pick {
            let wchars: Vec<char> = base_word.chars().collect();
            if let Some(vp) = wchars.iter().rposition(|c| c.to_lowercase().next() == Some(vowel)) {
                let is_all_upper = wchars.len() > 1 && wchars.iter().all(|c| !c.is_lowercase());
                let rep_ch = if is_all_upper {
                    vowel.to_uppercase().next().unwrap_or(vowel)
                } else {
                    vowel
                };
                for (widx, &c) in wchars.iter().enumerate() {
                    out.push(c);
                    if widx == vp {
                        for _ in 0..extra {
                            out.push(rep_ch);
                        }
                    }
                }
            } else {
                out.push_str(base_word);
            }
        } else {
            out.push_str(base_word);
        }
        cursor = end;
    }
    for &c in &chars[cursor..] {
        out.push(c);
    }
    Some(out)
}

pub(crate) fn find_en_stretched_trigger(orig: &str) -> Option<(String, usize, usize)> {
    let mut in_tag = false;
    let mut in_var = false;
    let mut cur = String::new();
    let classify_key = |w: &str| -> Option<(&'static str, usize)> {
        if w.len() < 2 || !w.is_ascii() {
            return None;
        }
        let low = w.to_ascii_lowercase();
        let bytes = low.as_bytes();
        let mut max_run = 1usize;
        let mut run = 1usize;
        for idx in 1..bytes.len() {
            if bytes[idx] == bytes[idx - 1] {
                run += 1;
                if run > max_run {
                    max_run = run;
                }
            } else {
                run = 1;
            }
        }
        let mut collapsed = String::with_capacity(low.len());
        let mut prev = 0u8;
        for &b in bytes {
            if b != prev {
                collapsed.push(b as char);
                prev = b;
            }
        }
        let key = match collapsed.as_str() {
            "what" | "wht" => "what",
            "no" => "no",
            "yes" | "yeah" | "yah" | "yep" => "yes",
            "so" => "so",
            "wait" => "wait",
            "stop" => "stop",
            "please" | "plz" => "please",
            "hey" => "hey",
            "why" => "why",
            "realy" | "really" => "really",
            "help" => "help",
            "bro" | "dude" => "bro",
            "fine" | "okay" => "fine",
            "man" => "man",
            "bye" => "bye",
            "wrong" => "wrong",
            "fun" => "fun",
            _ => return None,
        };
        Some((key, max_run))
    };

    let mut counts: HashMap<&'static str, usize> = HashMap::new();
    let mut process = |w: &str| -> Option<(String, usize, usize)> {
        if let Some((key, max_run)) = classify_key(w) {
            let idx = *counts.get(key).unwrap_or(&0);
            counts.insert(key, idx + 1);
            if w.len() >= 4 && max_run >= 3 {
                return Some((key.to_string(), (max_run - 1).clamp(2, 6), idx));
            }
        }
        None
    };

    for ch in orig.chars() {
        if ch == '{' {
            in_tag = true;
            cur.clear();
            continue;
        }
        if ch == '}' {
            in_tag = false;
            continue;
        }
        if ch == '[' {
            in_var = true;
            cur.clear();
            continue;
        }
        if ch == ']' {
            in_var = false;
            continue;
        }
        if in_tag || in_var {
            continue;
        }
        if ch.is_ascii_alphabetic() {
            cur.push(ch);
        } else if !cur.is_empty() {
            if let Some(hit) = process(&cur) {
                return Some(hit);
            }
            cur.clear();
        }
    }
    if !cur.is_empty() {
        if let Some(hit) = process(&cur) {
            return Some(hit);
        }
    }
    None
}

fn restore_en_stretch_ru(orig: &str, text: &str) -> String {
    let Some((key, extra, occ_idx)) = find_en_stretched_trigger(orig) else {
        return text.to_string();
    };
    let targets: &[(&str, char)] = match key.as_str() {
        "what" => &[("что", 'о'), ("чё", 'ё'), ("че", 'е')],
        "no" => &[("нет", 'е'), ("не", 'е')],
        "yes" => &[("да", 'а')],
        "so" => &[("так", 'а')],
        "wait" => &[("подожди", 'и'), ("стой", 'о'), ("погоди", 'и')],
        "stop" => &[("стой", 'о'), ("хватит", 'и'), ("прекрати", 'и')],
        "please" => &[("пожалуйста", 'а')],
        "hey" => &[("эй", 'э'), ("привет", 'е')],
        "why" => &[("почему", 'у'), ("зачем", 'е')],
        "really" => &[("правда", 'а'), ("реально", 'а'), ("серьёзно", 'о')],
        "help" => &[("помоги", 'и'), ("помогите", 'и')],
        "bro" => &[("бро", 'о'), ("чувак", 'а'), ("братан", 'а')],
        "fine" => &[("ладно", 'а'), ("хорошо", 'о')],
        "man" => &[("блин", 'и'), ("мужик", 'и'), ("чувак", 'а')],
        "bye" => &[("пока", 'а')],
        "wrong" => &[("неправ", 'а'), ("неправильно", 'а'), ("неверно", 'е')],
        "fun" => &[("весело", 'е'), ("кайф", 'а')],
        _ => return text.to_string(),
    };
    stretch_ru_word_once(text, targets, extra, occ_idx).unwrap_or_else(|| text.to_string())
}

pub(crate) fn detect_en_leading_stutter(orig: &str) -> usize {
    let chars: Vec<char> = orig.chars().collect();
    let n = chars.len();
    let mut i = 0usize;
    while i < n {
        if chars[i] == '{' {
            while i < n && chars[i] != '}' {
                i += 1;
            }
            if i < n {
                i += 1;
            }
            continue;
        }
        if matches!(chars[i], ' ' | '\t' | '"' | '\'' | '(' | '«' | '*') {
            i += 1;
            continue;
        }
        break;
    }
    if i >= n || !chars[i].is_ascii_alphabetic() {
        return 0;
    }
    let s1 = i;
    while i < n && chars[i].is_ascii_alphabetic() {
        i += 1;
    }
    let p1: String = chars[s1..i].iter().map(|c| c.to_ascii_lowercase()).collect();
    if p1.len() > 2 || i + 1 >= n || chars[i] != '-' || !chars[i + 1].is_ascii_alphabetic() {
        return 0;
    }
    let mut count = 0usize;
    let mut k = i + 1;
    while k < n {
        let seg_s = k;
        while k < n && (chars[k].is_ascii_alphabetic() || chars[k] == '\'') {
            k += 1;
        }
        let seg: String = chars[seg_s..k].iter().map(|c| c.to_ascii_lowercase()).collect();
        if k + 1 < n && chars[k] == '-' && chars[k + 1].is_ascii_alphabetic() && seg.len() <= 2 && seg.starts_with(p1.as_str()) {
            count += 1;
            k += 1;
            continue;
        }
        if seg.len() >= 2 && seg.len() > p1.len() && seg.starts_with(p1.as_str()) {
            return (count + 1).min(2);
        }
        break;
    }
    0
}

fn restore_en_stutter_ru(orig: &str, text: &str) -> String {
    let repeats = detect_en_leading_stutter(orig);
    if repeats == 0 {
        return text.to_string();
    }
    let chars: Vec<char> = text.chars().collect();
    let n = chars.len();
    let mut i = 0usize;
    while i < n {
        if chars[i] == '{' {
            while i < n && chars[i] != '}' {
                i += 1;
            }
            if i < n {
                i += 1;
            }
            continue;
        }
        if matches!(chars[i], ' ' | '\t' | '"' | '\'' | '(' | '«' | '*') {
            i += 1;
            continue;
        }
        break;
    }
    if i >= n || !is_cyrillic_char(chars[i]) {
        return text.to_string();
    }
    if i + 1 < n && chars[i + 1] == '-' {
        // «T-that's» → Google «Т-это»: буква заикания должна совпасть с началом слова («Э-это»).
        let w = i + 2;
        if w < n && is_cyrillic_char(chars[w]) && chars[i].to_lowercase().ne(chars[w].to_lowercase()) {
            let mut out: String = chars[..i].iter().collect();
            if chars[i].is_uppercase() {
                out.extend(chars[w].to_uppercase());
            } else {
                out.extend(chars[w].to_lowercase());
            }
            out.push('-');
            out.extend(chars[w].to_lowercase());
            out.extend(&chars[w + 1..]);
            return out;
        }
        return text.to_string();
    }
    let mut end = i;
    while end < n && is_cyrillic_char(chars[end]) {
        end += 1;
    }
    if end - i < 2 {
        return text.to_string();
    }
    let first = chars[i];
    let first_low = first.to_lowercase().next().unwrap_or(first);
    let mut out = String::with_capacity(text.len() + 6);
    for &c in &chars[..i] {
        out.push(c);
    }
    out.push(first);
    out.push('-');
    if repeats >= 2 {
        out.push(first_low);
        out.push('-');
    }
    out.push(first_low);
    for &c in &chars[i + 1..] {
        out.push(c);
    }
    out
}

fn job_key(game: &Path) -> String {
    game.to_string_lossy().to_lowercase()
}

fn renpy_tl_mod_body() -> String {
    RENPY_TL_MOD.replace("\r\n", "\n")
}

fn tm_path(app: &AppHandle) -> Option<PathBuf> {
    app.path().app_data_dir().ok().map(|d| d.join("renpy_tl_memory.json"))
}

fn tm_io_lock() -> &'static Mutex<()> {
    static LOCK: OnceLock<Mutex<()>> = OnceLock::new();
    LOCK.get_or_init(|| Mutex::new(()))
}

fn merge_and_save_tm(path: &Path, updates: &HashMap<String, String>) {
    if updates.is_empty() {
        return;
    }
    let Ok(_guard) = tm_io_lock().lock() else { return };
    let mut disk = match read_json_map_for_update(path) {
        Ok(m) => m,
        Err(e) => {
            log::warn!("translation memory not saved: {e}");
            return;
        }
    };
    for (k, v) in updates {
        disk.insert(k.clone(), v.clone());
    }
    if let Err(e) = write_json_atomic(path, &disk) {
        log::warn!("translation memory not saved: {e}");
    }
}

fn overrides_path(app: &AppHandle) -> Option<PathBuf> {
    app.path().app_data_dir().ok().map(|d| d.join("renpy_tl_overrides.json"))
}

fn load_overrides(app: &AppHandle) -> HashMap<String, String> {
    overrides_path(app).as_deref().map(read_json_map).unwrap_or_default()
}

fn config_path(app: &AppHandle) -> Option<PathBuf> {
    app.path().app_data_dir().ok().map(|d| d.join("renpy_tl_config.json"))
}

pub(crate) fn is_word_char(c: char) -> bool {
    c.is_alphanumeric() || c == '_'
}

pub(crate) fn en_lower(s: &str) -> String {
    s.to_ascii_lowercase().replace(['’', '‘'], "'")
}

pub(crate) fn tm_lookup<'a>(tm: &'a HashMap<String, String>, s: &str) -> Option<&'a String> {
    tm.get(s).or_else(|| {
        if s.contains(['’', '‘']) {
            tm.get(&s.replace(['’', '‘'], "'"))
        } else {
            None
        }
    })
}

fn is_en_word_char(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '_' || c == '\''
}

pub(crate) fn capitalize_first(s: &str) -> String {
    let mut chs = s.chars();
    let Some(first) = chs.next() else {
        return String::new();
    };
    let mut out = String::with_capacity(s.len() + 2);
    for up in first.to_uppercase() {
        out.push(up);
    }
    out.push_str(chs.as_str());
    out
}

fn replace_en_phrase(text: &str, from: &str, to: &str) -> String {
    let needle: Vec<char> = from.chars().map(|c| c.to_ascii_lowercase()).collect();
    let nlen = needle.len();
    if nlen == 0 {
        return text.to_string();
    }
    let chars: Vec<char> = text.chars().collect();
    let len = chars.len();
    if len < nlen {
        return text.to_string();
    }
    let check_prev = is_en_word_char(needle[0]);
    let check_next = is_en_word_char(needle[nlen - 1]);
    let mut out = String::with_capacity(text.len() + 16);
    let mut i = 0;
    let mut in_token = false;
    let mut changed = false;
    while i < len {
        if chars[i] == '⟦' {
            in_token = true;
            out.push(chars[i]);
            i += 1;
            continue;
        }
        if in_token {
            if chars[i] == '⟧' {
                in_token = false;
            }
            out.push(chars[i]);
            i += 1;
            continue;
        }
        if i + nlen <= len {
            let prev_ok = !check_prev || i == 0 || !is_en_word_char(chars[i - 1]);
            let next_ok = !check_next || i + nlen == len || !is_en_word_char(chars[i + nlen]);
            if prev_ok && next_ok {
                let mut eq = true;
                for k in 0..nlen {
                    if chars[i + k].to_ascii_lowercase() != needle[k] {
                        eq = false;
                        break;
                    }
                }
                if eq {
                    if chars[i].is_ascii_uppercase() {
                        out.push_str(&capitalize_first(to));
                    } else {
                        out.push_str(to);
                    }
                    i += nlen;
                    changed = true;
                    continue;
                }
            }
        }
        out.push(chars[i]);
        i += 1;
    }
    if changed { out } else { text.to_string() }
}

fn shield_en_phrase(text: &str, tokens: &mut Vec<String>, from: &str, ru_lower: &str) -> String {
    let needle: Vec<char> = from.chars().map(|c| c.to_ascii_lowercase()).collect();
    let nlen = needle.len();
    if nlen == 0 {
        return text.to_string();
    }
    let chars: Vec<char> = text.chars().collect();
    let len = chars.len();
    if len < nlen {
        return text.to_string();
    }
    let check_prev = is_en_word_char(needle[0]);
    let check_next = is_en_word_char(needle[nlen - 1]);
    let mut out = String::with_capacity(text.len());
    let mut i = 0;
    let mut in_token = false;
    let mut changed = false;
    while i < len {
        if chars[i] == '⟦' {
            in_token = true;
            out.push(chars[i]);
            i += 1;
            continue;
        }
        if in_token {
            if chars[i] == '⟧' {
                in_token = false;
            }
            out.push(chars[i]);
            i += 1;
            continue;
        }
        if i + nlen <= len {
            let prev_ok = !check_prev || i == 0 || !is_en_word_char(chars[i - 1]);
            let next_ok = !check_next || i + nlen == len || !is_en_word_char(chars[i + nlen]);
            if prev_ok && next_ok {
                let mut eq = true;
                for k in 0..nlen {
                    if chars[i + k].to_ascii_lowercase() != needle[k] {
                        eq = false;
                        break;
                    }
                }
                if eq {
                    let ru = if chars[i].is_ascii_uppercase() {
                        capitalize_first(ru_lower)
                    } else {
                        ru_lower.to_string()
                    };
                    let idx = tokens.len();
                    tokens.push(ru);
                    out.push_str(&format!("⟦{idx}⟧"));
                    i += nlen;
                    changed = true;
                    continue;
                }
            }
        }
        out.push(chars[i]);
        i += 1;
    }
    if changed { out } else { text.to_string() }
}

fn collapse_runs(low: &str, keep: usize) -> Option<String> {
    let chars: Vec<char> = low.chars().collect();
    let n = chars.len();
    let mut out = String::with_capacity(n);
    let mut changed = false;
    let mut i = 0;
    while i < n {
        let c = chars[i];
        let mut j = i + 1;
        while j < n && chars[j] == c {
            j += 1;
        }
        let run = j - i;
        if run >= 3 {
            changed = true;
            for _ in 0..keep {
                out.push(c);
            }
        } else {
            for _ in 0..run {
                out.push(c);
            }
        }
        i = j;
    }
    if changed { Some(out) } else { None }
}

fn collapse_stretched_en(low: &str) -> Option<String> {
    let dict = base_dict();
    if let Some(c1) = collapse_runs(low, 1) {
        if dict.contains_key(c1.as_str()) {
            return Some(c1);
        }
    }
    if let Some(c2) = collapse_runs(low, 2) {
        if dict.contains_key(c2.as_str()) {
            return Some(c2);
        }
    }
    None
}

fn match_moan_en(low: &str) -> Option<&'static str> {
    if low == "schlurp" {
        return Some("хлюп");
    }
    if low == "muah" || low == "mwah" {
        return Some("чмок");
    }
    if low == "mhmm" || low == "mhm" {
        return Some("угу");
    }
    if low.len() >= 4 && low.starts_with('m') && low.contains('p') && low.chars().all(|c| matches!(c, 'm' | 'p' | 'f' | 'h')) {
        return Some("мммф");
    }
    if low.len() >= 3 && (low.starts_with("hn") || low.starts_with("nn")) && low.chars().all(|c| matches!(c, 'h' | 'n' | 'g' | 'r')) {
        return Some("хнгх");
    }
    if low.len() >= 3 && low.chars().all(|c| c == 'm') {
        return Some("мммм");
    }
    if low.len() >= 3 && low.starts_with('a') && low[1..].chars().all(|c| c == 'h') {
        return Some("аххх");
    }
    if low.len() >= 3 && low.starts_with("oo") && low.chars().all(|c| c == 'o' || c == 'h') {
        return Some("ооох");
    }
    if low.len() >= 3 && low.starts_with('o') && low[1..].chars().all(|c| c == 'h') {
        return Some("оххх");
    }
    if low.len() >= 3 && low.starts_with('u') && low[1..].chars().all(|c| c == 'm') {
        return Some("эммм");
    }
    if low.len() >= 4 && low.starts_with('s') && low[1..].chars().all(|c| c == 'h') {
        return Some("тшшш");
    }
    if low.len() >= 4 && low.starts_with("pf") && low.chars().all(|c| matches!(c, 'p' | 'f' | 't')) {
        return Some("пффф");
    }
    if low.len() >= 3 && low.starts_with('h') && low[1..].chars().all(|c| c == 'n') {
        return Some("мммх");
    }
    if (low.starts_with("hng")
        || low.starts_with("nng")
        || low.starts_with("nnng")
        || low.starts_with("mmph")
        || low.starts_with("mmmph"))
        && low.chars().all(|c| matches!(c, 'h' | 'n' | 'g' | 'm' | 'p'))
    {
        return Some("мнгх");
    }
    None
}

fn map_colloquial_en_word(low: &str) -> Option<&'static str> {
    match low {
        "alot" => Some("a lot"),
        "afterall" => Some("after all"),
        "definately" => Some("definitely"),
        "embarassing" => Some("embarrassing"),
        "embarassed" => Some("embarrassed"),
        "harrassment" => Some("harassment"),
        "seriosly" => Some("seriously"),
        "roomates" => Some("roommates"),
        "collegues" => Some("colleagues"),
        "cemetary" => Some("cemetery"),
        "seperate" => Some("separate"),
        "occured" => Some("occurred"),
        "untill" => Some("until"),
        "wierd" => Some("weird"),
        "recieve" => Some("receive"),
        "c'mon" | "c'mooon" | "c'moooon" => Some("come on"),
        "whaddaya" => Some("what do you"),
        "don'tcha" | "dontcha" => Some("don't you"),
        "ain'tcha" => Some("aren't you"),
        "got'chu" | "gotcha" => Some("got you"),
        "y'all" | "ya'll" => Some("you all"),
        "i'ma" | "imma" => Some("I'm going to"),
        "prolly" => Some("probably"),
        "aight" => Some("alright"),
        "whatevs" => Some("whatever"),
        "deets" => Some("details"),
        "welp" => Some("well"),
        "anywho" => Some("anyway"),
        "buncha" => Some("bunch of"),
        "dunno" => Some("don't know"),
        "lemme" => Some("let me"),
        "gimme" => Some("give me"),
        "outta" => Some("out of"),
        "kinda" => Some("kind of"),
        "sorta" => Some("sort of"),
        "sowwy" => Some("sorry"),
        "fwend" => Some("friend"),
        "stepbro" => Some("stepbrother"),
        "stepsis" => Some("stepsister"),
        "cringey" => Some("cringy"),
        "yeet" => Some("hurl"),
        "yeeted" => Some("hurled"),
        "yeeting" => Some("hurling"),
        "lowkey" => Some("secretly kind of"),
        "highkey" => Some("openly really"),
        "ngl" => Some("not gonna lie"),
        "tbh" => Some("to be honest"),
        "imo" | "imho" => Some("in my opinion"),
        "afaik" => Some("as far as I know"),
        "irl" => Some("in real life"),
        "smh" => Some("shaking my head"),
        "idk" => Some("I don't know"),
        "idc" => Some("I don't care"),
        "ikr" => Some("I know, right"),
        "nvm" => Some("never mind"),
        "honry" | "horni" => Some("horny"),
        "teh" => Some("the"),
        "waht" => Some("what"),
        "becuase" | "beacuse" => Some("because"),
        "thier" => Some("their"),
        "freind" => Some("friend"),
        "beleive" => Some("believe"),
        "tommorow" | "tomorow" => Some("tomorrow"),
        "realy" => Some("really"),
        "actualy" => Some("actually"),
        "probaly" => Some("probably"),
        "shoulda" => Some("should have"),
        "coulda" => Some("could have"),
        "woulda" => Some("would have"),
        "betcha" => Some("bet you"),
        "lotta" => Some("lot of"),
        "tryna" => Some("trying to"),
        "finna" => Some("going to"),
        "smol" => Some("tiny"),
        "thicc" => Some("curvy and thick"),
        "chonky" => Some("chubby"),
        "seggs" => Some("sex"),
        "booba" => Some("boobs"),
        "bestie" => Some("best friend"),
        "delulu" => Some("delusional"),
        "copium" => Some("coping delusion"),
        "hopium" => Some("blind hope"),
        "ragebait" => Some("rage bait"),
        "headcanon" => Some("personal canon"),
        "lmao" | "lmfao" | "rofl" => Some("haha"),
        "wtf" | "wth" => Some("what the hell"),
        "bruh" => Some("bro"),
        "fr" => Some("for real"),
        "af" => Some("as hell"),
        "shizz" => Some("shit"),
        "pendeja" | "pendejo" => Some("dumbass"),
        _ => None,
    }
}

fn normalize_en_tokens(text: &str, tokens: &mut Vec<String>) -> String {
    let mut s = text.to_string();
    for &(from, ru) in &[
        ("wakie-wakie", "просыпайся"),
        ("nuh-uh", "не-а"),
        ("uh-huh", "угу"),
        ("mmm-hmm", "угу"),
        ("uh-oh", "ой-ой"),
    ] {
        s = shield_en_phrase(&s, tokens, from, ru);
    }

    let chars: Vec<char> = s.chars().collect();
    let n = chars.len();
    let mut out = String::with_capacity(s.len() + 16);
    let mut i = 0;
    while i < n {
        if chars[i] == '⟦' {
            out.push(chars[i]);
            i += 1;
            while i < n {
                out.push(chars[i]);
                if chars[i] == '⟧' {
                    i += 1;
                    break;
                }
                i += 1;
            }
            continue;
        }
        if chars[i].is_ascii_alphabetic() {
            let start = i;
            i += 1;
            while i < n && (chars[i].is_ascii_alphabetic() || chars[i] == '\'') {
                i += 1;
            }
            let word: String = chars[start..i].iter().collect();
            let low = word.to_ascii_lowercase();
            let is_cap = chars[start].is_ascii_uppercase();

            if low.len() <= 2 && i + 1 < n && chars[i] == '-' && chars[i + 1].is_ascii_alphabetic() {
                let mut k = i + 1;
                let mut valid_stutter = true;
                while k < n {
                    let seg_s = k;
                    while k < n && (chars[k].is_ascii_alphabetic() || chars[k] == '\'') {
                        k += 1;
                    }
                    let seg: String = chars[seg_s..k].iter().collect();
                    let seg_low = seg.to_ascii_lowercase();
                    if k + 1 < n && chars[k] == '-' && chars[k + 1].is_ascii_alphabetic() && seg_low.len() <= 2 && seg_low.starts_with(low.as_str()) {
                        k += 1;
                        continue;
                    }
                    if seg_low.len() >= 2 && seg_low.starts_with(low.as_str()) {
                        let resolved = if let Some(rep) = map_colloquial_en_word(&seg_low) {
                            Some(rep.to_string())
                        } else if let Some(col) = collapse_stretched_en(&seg_low) {
                            Some(col)
                        } else if is_in_base_dict_or_inflected(&seg_low)
                            || matches!(
                                seg_low.as_str(),
                                "baka" | "senpai" | "what" | "wait" | "don't" | "stop" | "sorry"
                                    | "please" | "really" | "no" | "yes" | "hey" | "hi" | "oh"
                                    | "my" | "me" | "you" | "it" | "that" | "this" | "there"
                                    | "here" | "fine" | "okay" | "ok" | "who" | "why" | "how"
                                    | "where" | "when" | "just" | "but" | "and" | "not"
                            )
                        {
                            Some(seg_low)
                        } else {
                            None
                        };
                        if let Some(res) = resolved {
                            if is_cap {
                                out.push_str(&capitalize_first(&res));
                            } else {
                                out.push_str(&res);
                            }
                            i = k;
                            valid_stutter = true;
                        } else {
                            valid_stutter = false;
                        }
                    } else {
                        valid_stutter = false;
                    }
                    break;
                }
                if valid_stutter && i == k {
                    continue;
                }
            }

            let noise = match_moan_en(&low).map(str::to_string).or_else(|| mumble(&low));
            if let Some(moan) = noise {
                let ru = if is_cap { capitalize_first(&moan) } else { moan };
                let idx = tokens.len();
                tokens.push(ru);
                out.push_str(&format!("⟦{idx}⟧"));
                continue;
            }
            if let Some(rep) = map_colloquial_en_word(&low) {
                if is_cap {
                    out.push_str(&capitalize_first(rep));
                } else {
                    out.push_str(rep);
                }
                continue;
            }
            if low.ends_with("in'") && low.len() >= 5 {
                let mut cand = low[..low.len() - 1].to_string();
                cand.push('g');
                if base_dict().contains_key(cand.as_str()) {
                    if is_cap {
                        out.push_str(&capitalize_first(&cand));
                    } else {
                        out.push_str(&cand);
                    }
                    continue;
                }
            }
            if let Some(collapsed) = collapse_stretched_en(&low) {
                if is_cap {
                    out.push_str(&capitalize_first(&collapsed));
                } else {
                    out.push_str(&collapsed);
                }
                continue;
            }
            out.push_str(&word);
            continue;
        }
        out.push(chars[i]);
        i += 1;
    }
    out
}

pub(crate) fn is_in_base_dict_or_inflected(low: &str) -> bool {
    if !low.is_ascii() {
        return false;
    }
    let dict = base_dict();
    if dict.contains_key(low) {
        return true;
    }
    if let Some(stem) = low.strip_suffix("ies") {
        if stem.len() >= 2 && dict.contains_key(format!("{stem}y").as_str()) {
            return true;
        }
    }
    if let Some(stem) = low.strip_suffix("es") {
        if stem.len() >= 3 && (dict.contains_key(stem) || dict.contains_key(format!("{stem}e").as_str())) {
            return true;
        }
    }
    if let Some(stem) = low.strip_suffix('s') {
        if !stem.ends_with('s') && stem.len() >= 3 && dict.contains_key(stem) {
            return true;
        }
    }
    for suf in &["ing", "ed", "er", "est"] {
        if let Some(stem) = low.strip_suffix(suf) {
            if stem.len() >= 3 {
                if dict.contains_key(stem) || dict.contains_key(format!("{stem}e").as_str()) {
                    return true;
                }
                let bytes = stem.as_bytes();
                let blen = bytes.len();
                if blen >= 4 && bytes[blen - 1] == bytes[blen - 2] && dict.contains_key(&stem[..blen - 1]) {
                    return true;
                }
            }
        }
    }
    if let Some(stem) = low.strip_suffix("ly") {
        if stem.len() >= 3 && dict.contains_key(stem) {
            return true;
        }
    }
    false
}

fn known_en_root(low: &str) -> Option<String> {
    if !low.is_ascii() || low.len() < 3 {
        return None;
    }
    let dict = base_dict();
    if dict.contains_key(low) {
        return Some(low.to_string());
    }
    if let Some(base) = low.strip_suffix('y') {
        if base.len() >= 3 && (dict.contains_key(base) || dict.contains_key(format!("{base}e").as_str())) {
            return Some(low.to_string());
        }
    }
    if low.len() >= 4 {
        let bytes = low.as_bytes();
        let blen = bytes.len();
        if bytes[blen - 1] == bytes[blen - 2] && dict.contains_key(&low[..blen - 1]) {
            return Some(low[..blen - 1].to_string());
        }
        let plus_e = format!("{low}e");
        if dict.contains_key(plus_e.as_str()) {
            return Some(plus_e);
        }
    }
    None
}

fn is_time_or_num_en(low: &str) -> bool {
    (!low.is_empty() && low.chars().all(|c| c.is_ascii_digit()))
        || matches!(
            low,
            "one" | "two" | "three" | "four" | "five" | "six" | "seven" | "eight"
                | "nine" | "ten" | "eleven" | "twelve" | "twenty" | "thirty"
                | "forty" | "fifty" | "noon" | "midnight"
        )
}

fn is_scottish_surname_root(low: &str) -> bool {
    matches!(
        low,
        "donald" | "gregor" | "queen" | "fly" | "coy" | "gee" | "guire" | "millan"
            | "carthy" | "cartney" | "intyre" | "intosh" | "leod" | "laughlin"
            | "pherson" | "bride" | "clair" | "cloud" | "knight" | "lane" | "lean"
            | "mann" | "neil" | "rae" | "roy" | "allister" | "callister" | "farlane"
    )
}

fn is_productive_coinage_left(low: &str) -> bool {
    matches!(
        low,
        "cum" | "cock" | "dick" | "pussy" | "slut" | "whore" | "fuck" | "tit" | "titty"
            | "boob" | "ass" | "butt" | "anal" | "sex" | "lust" | "lewd" | "horny"
            | "milf" | "kink" | "simp" | "cringe" | "shit" | "bitch" | "brat" | "mana"
            | "soul" | "rune" | "void" | "doom" | "chaos" | "demon" | "dragon" | "beast"
            | "monster" | "slime" | "elf" | "dwarf" | "orc" | "goblin" | "succubus"
            | "vampire" | "cyber" | "mecha" | "arcane" | "shadow" | "frost" | "flame" | "ember"
            | "giga" | "mega" | "ultra" | "turbo" | "bimbo" | "waifu" | "harem" | "brain"
            | "rage" | "meme" | "troll"
    )
}

fn is_productive_coinage_right(low: &str) -> bool {
    matches!(
        low,
        "slut" | "whore" | "drunk" | "hungry" | "starved" | "addict" | "toy" | "rag"
            | "dump" | "sleeve" | "milker" | "fuel" | "pilled" | "posting" | "post"
            | "boss" | "girl" | "girls" | "boy" | "boys" | "maid" | "mage" | "blade"
            | "shard" | "orb" | "rune" | "forge" | "kin" | "slayer" | "mancer"
            | "stone" | "scrolling" | "lord" | "king" | "queen" | "chad" | "virgin"
            | "bait" | "brain" | "rot" | "pill" | "core" | "fest"
    )
}

fn ends_with_en_title(out: &str) -> bool {
    let mut idx = out.len().saturating_sub(16);
    while idx < out.len() && !out.is_char_boundary(idx) {
        idx += 1;
    }
    let low = out[idx..].to_ascii_lowercase();
    for t in &[
        "mr. ", "mr ", "mister ", "mrs. ", "mrs ", "miss ", "ms. ", "ms ",
        "dr. ", "dr ", "captain ", "sir ", "lord ", "lady ", "ol' ", "old ",
    ] {
        if low.ends_with(t) {
            return true;
        }
    }
    false
}

fn expand_hyphenated_coinage(seg1: &str, seg1_low: &str, seg2_low: &str, colloquial: bool) -> Option<String> {
    if seg2_low == "ish" {
        if is_time_or_num_en(seg1_low) {
            return Some(format!("around {seg1}"));
        }
        if seg1.len() >= 3 && seg1.chars().all(|c| c.is_ascii_alphabetic()) {
            return Some(format!("sort of {seg1_low}"));
        }
        return None;
    }
    if !seg1.chars().all(|c| c.is_ascii_alphabetic()) {
        return None;
    }
    if seg2_low == "ass" || seg2_low == "assed" {
        let rep = match seg1_low {
            "half" if seg2_low == "assed" => Some("sloppy".to_string()),
            "kick" if seg2_low == "ass" => Some("really awesome".to_string()),
            "bad" if seg2_low == "ass" => Some("badass".to_string()),
            "smart" if seg2_low == "ass" => Some("wiseguy".to_string()),
            "dumb" if seg2_low == "ass" => Some("dumbass".to_string()),
            "grown" if seg2_low == "ass" => Some("fully grown".to_string()),
            "broke" if seg2_low == "ass" => Some("dead-broke".to_string()),
            "lazy" if seg2_low == "ass" => Some(if colloquial { "damn lazy" } else { "very lazy" }.to_string()),
            _ if seg2_low == "ass" && seg1_low.len() >= 3 && base_dict().contains_key(seg1_low) => {
                Some(if colloquial { format!("damn {seg1_low}") } else { format!("really {seg1_low}") })
            }
            _ => None,
        };
        return rep;
    }
    if seg1_low.len() < 3 {
        return None;
    }
    match seg2_low {
        "tastic" => Some(if seg1_low == "crap" || seg1_low == "shit" {
            "utterly crappy".to_string()
        } else {
            format!("super {seg1_low}")
        }),
        "licious" => Some(format!("deliciously {seg1_low}")),
        "zilla" => Some(format!("monster {seg1_low}")),
        "aholic" | "oholic" => Some(format!("{seg1_low} addict")),
        "pocalypse" | "mageddon" | "geddon" => Some(format!("total {seg1_low} apocalypse")),
        "maxxing" => Some(format!("maximizing {seg1_low}")),
        "pilled" => Some(match seg1_low {
            "red" => "awakened to harsh truth".to_string(),
            "black" => "completely cynical".to_string(),
            _ => format!("obsessed with {seg1_low}"),
        }),
        "worthy" => Some(match seg1_low {
            "cringe" => "embarrassingly cringy".to_string(),
            "drool" => "mouthwatering".to_string(),
            "binge" => "addictive to watch".to_string(),
            _ => format!("worthy of {seg1_low}"),
        }),
        "fied" => Some(format!("turned into a {seg1_low}")),
        "ification" => Some(format!("turning into {seg1_low}")),
        "fest" => Some(format!("{seg1_low} festival")),
        "core" => Some(format!("{seg1_low} aesthetic")),
        "ception" => Some(format!("{seg1_low} inside a {seg1_low}")),
        "gate" => Some(format!("{seg1_low} scandal")),
        "verse" => Some(format!("{seg1_low} universe")),
        "mobile" => Some(format!("{seg1_low} car")),
        "esque" => Some(format!("{seg1_low}-like")),
        "fu" => Some(format!("{seg1_low} skills")),
        "meister" => Some(format!("master of {seg1_low}")),
        _ => None,
    }
}

fn decompose_single_coinage(low: &str, is_cap: bool) -> Option<String> {
    if !low.is_ascii() || low.len() < 6 {
        return None;
    }
    if let Some(stem) = low.strip_suffix("inator") {
        if let Some(r) = known_en_root(stem) {
            return Some(format!("{r}-inator"));
        }
    }
    if let Some(stem) = low.strip_suffix("tastic") {
        if stem == "crap" || stem == "shit" {
            return Some("utterly crappy".to_string());
        }
        if let Some(r) = known_en_root(stem) {
            return Some(format!("super {r}"));
        }
    }
    if let Some(stem) = low.strip_suffix("licious") {
        if let Some(r) = known_en_root(stem) {
            return Some(format!("deliciously {r}"));
        }
    }
    if let Some(stem) = low.strip_suffix("zilla") {
        if stem != "god" && stem != "mo" {
            if let Some(r) = known_en_root(stem) {
                return Some(format!("monster {r}"));
            }
        }
    }
    if let Some(stem) = low.strip_suffix("aholic").or_else(|| low.strip_suffix("oholic")) {
        if let Some(r) = known_en_root(stem) {
            return Some(format!("{r} addict"));
        }
    }
    if let Some(stem) = low.strip_suffix("pocalypse").or_else(|| low.strip_suffix("mageddon")) {
        if let Some(r) = known_en_root(stem) {
            return Some(format!("total {r} apocalypse"));
        }
    }
    if let Some(stem) = low.strip_suffix("maxxing") {
        if let Some(r) = known_en_root(stem) {
            return Some(format!("maximizing {r}"));
        }
    }
    if let Some(stem) = low.strip_suffix("pilled") {
        if stem == "red" {
            return Some("awakened to harsh truth".to_string());
        }
        if stem == "black" {
            return Some("completely cynical".to_string());
        }
        if let Some(r) = known_en_root(stem) {
            return Some(format!("obsessed with {r}"));
        }
    }
    if let Some(stem) = low.strip_suffix("ish") {
        if stem.len() >= 3 {
            if is_time_or_num_en(stem) {
                return Some(format!("around {stem}"));
            }
            if base_dict().contains_key(stem) {
                return Some(format!("sort of {stem}"));
            }
        }
    }
    if let Some(stem) = low.strip_suffix("ified").or_else(|| low.strip_suffix("fied")) {
        if let Some(r) = known_en_root(stem) {
            return Some(format!("turned into a {r}"));
        }
    }
    if let Some(stem) = low.strip_suffix("ification") {
        if let Some(r) = known_en_root(stem) {
            return Some(format!("turning into {r}"));
        }
    }
    if let Some(stem) = low.strip_suffix("fest") {
        if let Some(r) = known_en_root(stem) {
            return Some(format!("{r} festival"));
        }
    }
    if let Some(stem) = low.strip_suffix("core") {
        if let Some(r) = known_en_root(stem) {
            return Some(format!("{r} aesthetic"));
        }
    }
    if let Some(stem) = low.strip_suffix("ception") {
        if let Some(r) = known_en_root(stem) {
            return Some(format!("{r} inside a {r}"));
        }
    }
    if let Some(stem) = low.strip_suffix("gate") {
        if let Some(r) = known_en_root(stem) {
            return Some(format!("{r} scandal"));
        }
    }
    if let Some(stem) = low.strip_suffix("verse") {
        if let Some(r) = known_en_root(stem) {
            return Some(format!("{r} universe"));
        }
    }
    if let Some(stem) = low.strip_suffix("mobile") {
        if let Some(r) = known_en_root(stem) {
            return Some(format!("{r} car"));
        }
    }
    if let Some(stem) = low.strip_suffix("esque") {
        if let Some(r) = known_en_root(stem) {
            return Some(format!("{r}-like"));
        }
    }
    if let Some(stem) = low.strip_suffix("meister") {
        if let Some(r) = known_en_root(stem) {
            return Some(format!("master of {r}"));
        }
    }
    for &(pref, label) in &[
        ("mega", "mega"),
        ("ultra", "ultra"),
        ("giga", "giant"),
        ("turbo", "turbo"),
        ("hyper", "hyper"),
        ("uber", "super"),
    ] {
        if let Some(rest) = low.strip_prefix(pref) {
            if let Some(r) = known_en_root(rest) {
                return Some(format!("{label} {r}"));
            }
        }
    }
    if let Some(rest) = low.strip_prefix("un") {
        if let Some(stem) = rest.strip_suffix("able") {
            if let Some(r) = known_en_root(stem) {
                return Some(format!("impossible to {r}"));
            }
        }
    }
    let _ = is_cap;
    if low.len() <= 18 {
        let dict = base_dict();
        for k in 3..=low.len() - 3 {
            let left = &low[..k];
            let right = &low[k..];
            if !dict.contains_key(left) || !dict.contains_key(right) {
                continue;
            }
            if is_stop_word(left) || is_stop_word(right) {
                continue;
            }
            if is_productive_coinage_left(left) || is_productive_coinage_right(right) {
                return Some(format!("{left} {right}"));
            }
        }
    }
    None
}

fn rewrite_en_coinages(text: &str, colloquial: bool) -> String {
    let chars: Vec<char> = text.chars().collect();
    let n = chars.len();
    let mut out = String::with_capacity(text.len() + 16);
    let mut i = 0;
    while i < n {
        if chars[i] == '⟦' {
            out.push(chars[i]);
            i += 1;
            while i < n {
                out.push(chars[i]);
                if chars[i] == '⟧' {
                    i += 1;
                    break;
                }
                i += 1;
            }
            continue;
        }
        if chars[i].is_ascii_alphanumeric() {
            if i > 0 && chars[i - 1] == '_' {
                out.push(chars[i]);
                i += 1;
                continue;
            }
            let start = i;
            i += 1;
            while i < n && (chars[i].is_ascii_alphanumeric() || chars[i] == '\'') {
                i += 1;
            }
            let seg1: String = chars[start..i].iter().collect();
            let seg1_low = seg1.to_ascii_lowercase();
            let is_cap = chars[start].is_ascii_uppercase();

            if i + 1 < n && chars[i] == '-' && chars[i + 1].is_ascii_alphabetic() {
                let mut k = i + 1;
                while k < n && chars[k].is_ascii_alphabetic() {
                    k += 1;
                }
                let no_trailing = k >= n || (chars[k] != '-' && !chars[k].is_ascii_alphanumeric() && chars[k] != '_');
                if no_trailing {
                    let seg2: String = chars[i + 1..k].iter().collect();
                    let seg2_low = seg2.to_ascii_lowercase();
                    if let Some(rep) = expand_hyphenated_coinage(&seg1, &seg1_low, &seg2_low, colloquial) {
                        if is_cap {
                            out.push_str(&capitalize_first(&rep));
                        } else {
                            out.push_str(&rep);
                        }
                        i = k;
                        continue;
                    }
                }
            }

            let (core_word, poss_suffix) = if let Some(stem) = seg1.strip_suffix("'s").or_else(|| seg1.strip_suffix("'S")) {
                (stem, &seg1[stem.len()..])
            } else {
                (seg1.as_str(), "")
            };

            if core_word.len() >= 6 && core_word.chars().all(|c| c.is_ascii_alphabetic()) {
                if core_word.starts_with("Mc") && core_word.as_bytes()[2].is_ascii_uppercase() {
                    let root_cap = &core_word[2..];
                    let root_low = root_cap.to_ascii_lowercase();
                    let valid_mc = !names_dict().contains_key(core_word)
                        && !names_dict().contains_key(root_cap)
                        && !is_scottish_surname_root(&root_low)
                        && (known_en_root(&root_low).is_some()
                            || (root_low.ends_with("pants")
                                && root_low.len() >= 8
                                && known_en_root(&root_low[..root_low.len() - 5]).is_some()));
                    if valid_mc {
                        if !ends_with_en_title(&out) {
                            out.push_str("Mister ");
                        }
                        out.push_str(root_cap);
                        out.push_str(poss_suffix);
                        continue;
                    }
                }

                let core_low = core_word.to_ascii_lowercase();
                if !is_in_base_dict_or_inflected(&core_low) && !names_dict().contains_key(core_word) {
                    if let Some(rep) = decompose_single_coinage(&core_low, is_cap) {
                        if is_cap {
                            out.push_str(&capitalize_first(&rep));
                        } else {
                            out.push_str(&rep);
                        }
                        out.push_str(poss_suffix);
                        continue;
                    }
                }
            }

            out.push_str(&seg1);
            continue;
        }
        out.push(chars[i]);
        i += 1;
    }
    out
}

fn is_verbed_same_noun(noun_low: &str, verbed_low: &str) -> bool {
    if !noun_low.is_ascii() || !verbed_low.is_ascii() {
        return false;
    }
    let Some(stem) = verbed_low.strip_suffix("ing") else {
        return false;
    };
    if noun_low.len() < 3 || stem.len() < 2 {
        return false;
    }
    if stem == noun_low {
        return true;
    }
    if let Some(no_e) = noun_low.strip_suffix('e') {
        if no_e.len() >= 2 && stem == no_e {
            return true;
        }
    }
    if stem.len() == noun_low.len() + 1 && stem.starts_with(noun_low) {
        let last_n = noun_low.as_bytes()[noun_low.len() - 1];
        let last_s = stem.as_bytes()[stem.len() - 1];
        if last_n == last_s {
            return true;
        }
    }
    if noun_low.ends_with('c')
        && stem.len() == noun_low.len() + 1
        && stem.starts_with(noun_low)
        && stem.ends_with('k')
    {
        return true;
    }
    false
}

fn rewrite_tmesis_en(text: &str, colloquial: bool) -> String {
    if !text.contains('-') {
        return text.to_string();
    }
    let chars: Vec<char> = text.chars().collect();
    let n = chars.len();
    let mut out = String::with_capacity(text.len() + 8);
    let mut i = 0;
    while i < n {
        if chars[i] == '⟦' {
            out.push(chars[i]);
            i += 1;
            while i < n {
                out.push(chars[i]);
                if chars[i] == '⟧' {
                    i += 1;
                    break;
                }
                i += 1;
            }
            continue;
        }
        if chars[i].is_ascii_alphabetic() {
            let s1 = i;
            while i < n && chars[i].is_ascii_alphabetic() {
                i += 1;
            }
            if i + 1 < n && chars[i] == '-' && chars[i + 1].is_ascii_alphabetic() {
                let s2 = i + 1;
                let mut j = s2;
                while j < n && chars[j].is_ascii_alphabetic() {
                    j += 1;
                }
                if j + 1 < n && chars[j] == '-' && chars[j + 1].is_ascii_alphabetic() {
                    let s3 = j + 1;
                    let mut k = s3;
                    while k < n && chars[k].is_ascii_alphabetic() {
                        k += 1;
                    }
                    let mid: String = chars[s2..j].iter().map(|c| c.to_ascii_lowercase()).collect();
                    if matches!(
                        mid.as_str(),
                        "fucking" | "fuckin" | "freaking" | "freakin" | "goddamn" | "damned" | "motherfucking"
                    ) {
                        let p1: String = chars[s1..i].iter().collect();
                        let p3: String = chars[s3..k].iter().collect();
                        let joined = format!("{}{}", p1.to_ascii_lowercase(), p3.to_ascii_lowercase());
                        if is_in_base_dict_or_inflected(&joined) {
                            let is_cap = chars[s1].is_ascii_uppercase();
                            let intens = if colloquial { "fucking" } else { "really" };
                            let rep = format!("{intens} {joined}");
                            if is_cap {
                                out.push_str(&capitalize_first(&rep));
                            } else {
                                out.push_str(&rep);
                            }
                            i = k;
                            continue;
                        }
                    }
                }
            }
            for &ch in &chars[s1..i] {
                out.push(ch);
            }
            continue;
        }
        out.push(chars[i]);
        i += 1;
    }
    out
}

fn rewrite_meme_templates(text: &str) -> String {
    let mut s = text.to_string();
    let trimmed = s.trim_start();
    let lead_len = s.len() - trimmed.len();
    let low = trimmed.to_ascii_lowercase();
    if low.starts_with("not me ") {
        let rest = &trimmed[7..];
        let first_word: String = rest
            .chars()
            .take_while(|c| c.is_ascii_alphabetic())
            .map(|c| c.to_ascii_lowercase())
            .collect();
        if first_word.len() >= 5 && first_word.ends_with("ing") {
            let prefix = &s[..lead_len];
            s = format!("{prefix}I can't believe I'm {rest}");
        }
    }
    s = replace_en_phrase(&s, "bro really thought", "he seriously thought");
    s = replace_en_phrase(&s, "bold of you to assume", "you're pretty bold to assume");
    s = replace_en_phrase(&s, "it's giving ", "it has total vibes of ");
    s = replace_en_phrase(&s, "its giving ", "it has total vibes of ");
    s
}

fn rewrite_verbed_noun_jokes(text: &str) -> String {
    let chars: Vec<char> = text.chars().collect();
    let n = chars.len();
    let mut words: Vec<(usize, usize)> = Vec::new();
    let mut i = 0;
    while i < n {
        if chars[i] == '⟦' {
            i += 1;
            while i < n {
                if chars[i] == '⟧' {
                    i += 1;
                    break;
                }
                i += 1;
            }
            continue;
        }
        if chars[i].is_ascii_alphabetic() {
            let s = i;
            i += 1;
            while i < n && (chars[i].is_ascii_alphabetic() || chars[i] == '\'') {
                i += 1;
            }
            words.push((s, i));
            continue;
        }
        i += 1;
    }
    if words.len() < 3 {
        return text.to_string();
    }
    let word_low = |idx: usize| -> String {
        chars[words[idx].0..words[idx].1]
            .iter()
            .map(|c| c.to_ascii_lowercase())
            .collect()
    };
    let spaces_only = |a: usize, b: usize| -> bool {
        let end_a = words[a].1;
        let start_b = words[b].0;
        end_a < start_b && chars[end_a..start_b].iter().all(|&c| c == ' ')
    };
    let mut reps: Vec<(usize, usize)> = Vec::new();
    let mut w = 0;
    while w + 2 < words.len() {
        let noun = word_low(w);
        if noun.len() >= 3 && noun.chars().all(|c| c.is_ascii_alphabetic()) && spaces_only(w, w + 1) {
            let w1 = word_low(w + 1);
            let mut target_idx = None;
            if matches!(w1.as_str(), "isn't" | "ain't" | "aren't" | "wasn't" | "weren't") && spaces_only(w + 1, w + 2) {
                let w2 = word_low(w + 2);
                if matches!(w2.as_str(), "even" | "really") && w + 3 < words.len() && spaces_only(w + 2, w + 3) {
                    target_idx = Some(w + 3);
                } else {
                    target_idx = Some(w + 2);
                }
            } else if matches!(w1.as_str(), "is" | "are" | "was" | "were")
                && w + 3 < words.len()
                && spaces_only(w + 1, w + 2)
                && word_low(w + 2) == "not"
                && spaces_only(w + 2, w + 3)
            {
                let w3 = word_low(w + 3);
                if matches!(w3.as_str(), "even" | "really") && w + 4 < words.len() && spaces_only(w + 3, w + 4) {
                    target_idx = Some(w + 4);
                } else {
                    target_idx = Some(w + 3);
                }
            }
            if let Some(tidx) = target_idx {
                let verbed = word_low(tidx);
                if verbed.chars().all(|c| c.is_ascii_alphabetic()) && is_verbed_same_noun(&noun, &verbed) {
                    reps.push(words[tidx]);
                    w = tidx + 1;
                    continue;
                }
            }
        }
        w += 1;
    }
    if reps.is_empty() {
        return text.to_string();
    }
    let mut out = String::with_capacity(text.len() + 16);
    let mut pos = 0;
    for (rs, re) in reps {
        for &ch in &chars[pos..rs] {
            out.push(ch);
        }
        out.push_str("working properly");
        pos = re;
    }
    for &ch in &chars[pos..] {
        out.push(ch);
    }
    out
}

fn norm_en_punct(low: &str) -> std::borrow::Cow<'_, str> {
    if low.contains('…') || low.contains('’') || low.contains('‘') {
        std::borrow::Cow::Owned(low.replace('…', "...").replace(['’', '‘'], "'"))
    } else {
        std::borrow::Cow::Borrowed(low)
    }
}

pub(crate) fn has_hard_nsfw_en(low: &str) -> bool {
    let norm = norm_en_punct(low);
    let cleaned = norm
        .replace("such a dick", "")
        .replace("be a dick", "")
        .replace("being a dick", "")
        .replace("what a dick", "")
        .replace("dick move", "")
        .replace("dickhead", "")
        .replace("embryo or sperm", "")
        .replace("keep your panties on", "")
        .replace("keep your knickers on", "");
    const HARD_WORDS: &[&str] = &[
        "cock", "cocks", "dick", "dicks", "dicking", "pussy", "pussies", "clit", "clitoris", "tits", "titties", "boobs", "nipple", "nipples",
        "orgasm", "cum", "cumming", "cums", "precum", "sperm", "semen", "condom", "blowjob", "handjob",
        "footjob", "titjob", "boobjob", "rimjob", "deepthroat", "dildo", "vibrator", "anal",
        "vagina", "penis", "erection", "boner", "horny", "honry", "horni", "masturbate",
        "masturbating", "fingering", "cunnilingus", "creampie", "bukkake", "gangbang", "threesome",
        "hentai", "lewd", "slut", "whore", "naked", "nude", "undress", "panties", "crotch",
        "groin", "shaft", "glans", "vulva", "labia", "pegging", "ahegao", "thrusting", "thrust",
    ];
    if HARD_WORDS.iter().any(|w| contains_en_word(&cleaned, w)) {
        return true;
    }
    const HARD_PHRASES: &[&str] = &[
        "balls deep", "pull out", "breed me", "rail me", "pound me", "eat me out", "eat her out",
        "go down on", "give me head", "give him head", "giving head", "facesitting", "face-sitting",
        "mating press", "reverse cowgirl", "came inside", "come inside me", "coming inside me",
        "you came so much", "came so much", "tight little hole", "little hole", "wet hole",
        "tight hole", "leak out", "come on my face", "come on my tits", "cum inside", "suck my",
        "suck his", "suck your", "lick my pussy", "ride my", "ride me", "fucking me", "fuck me",
        "don't stop fucking", "dont stop fucking", "fucking us", "fucking her", "fucking him",
        "moan escaped", "moan tore", "into my crack", "pre-cum", "spit or swallow",
        "squeeze my ass", "grab my ass", "slap my ass", "fill my ass", "in my ass",
        "into my ass", "intimate touch", "slick folds", "wet folds",
    ];
    HARD_PHRASES.iter().any(|p| cleaned.contains(p))
}

pub(crate) fn has_sfw_anchor_en(low: &str) -> bool {
    const SFW_WORDS: &[&str] = &[
        "rain", "raining", "umbrella", "puddle", "swim", "swimming", "jacket", "coat", "shoes",
        "boots", "mud", "snow", "weather", "kitchen", "door", "doorbell", "stairs", "hallway",
        "street", "sidewalk", "school", "classroom", "homework", "teacher", "office", "meeting",
        "email", "report", "bus", "train", "subway", "car", "traffic", "airport", "store", "shop",
        "grocery", "market", "pill", "medicine", "tablet", "vitamin", "cough", "soup", "coffee",
        "tea", "popsicle", "lollipop", "cake", "pizza", "burger", "sandwich", "dinner", "breakfast",
        "lunch", "suitcase", "backpack", "luggage", "box", "drawer", "closet", "shelf",
        "basketball", "football", "soccer", "tennis", "golf", "bowling", "baseball", "volleyball",
        "sword", "shield", "armor", "monster", "goblin", "dragon", "punch", "enemy", "battle",
        "workout", "gym", "sprint", "race", "marathon", "bicycle", "bike", "motorcycle", "horse",
        "rollercoaster", "wrench", "hammer", "screwdriver", "nail", "bolt", "engine",
        "target", "run", "running", "jog", "jogging", "training", "practice", "knocked",
    ];
    if SFW_WORDS.iter().any(|w| contains_en_word(low, w)) {
        return true;
    }
    const SFW_PHRASES: &[&str] = &[
        "ice cream", "next morning", "the next day", "got dressed", "put on my clothes",
        "pass me the", "at the door", "on my way", "be right there", "just a second",
    ];
    SFW_PHRASES.iter().any(|p| low.contains(p))
}

pub(crate) fn is_strong_sfw_reset_en(low: &str) -> bool {
    const RESET_PHRASES: &[&str] = &[
        "next morning", "the next day", "got dressed", "put on my clothes", "ice cream",
        "at the door", "just a second", "on my way",
    ];
    if RESET_PHRASES.iter().any(|p| low.contains(p)) {
        return true;
    }
    const RESET_WORDS: &[&str] = &[
        "school", "classroom", "office", "meeting", "store", "street", "bus", "train",
        "weather", "rain", "raining", "basketball", "football", "medicine", "pill",
        "suitcase", "sword", "enemy", "battle", "breakfast", "homework", "door", "doorbell",
        "knocked",
    ];
    RESET_WORDS.iter().any(|w| contains_en_word(low, w))
}

pub(crate) fn count_soft_nsfw_en(low: &str) -> usize {
    let norm = norm_en_punct(low);
    let mut owned = norm.into_owned();
    for p in [
        "swallowed hard", "swallow hard", "swallowed nervously", "swallowed thickly",
        "squeeze past", "squeeze in there", "squeeze through", "squeeze me in",
        "squeeze you in", "a squeeze",
        "reassuring squeeze", "gentle squeeze",
    ] {
        if owned.contains(p) {
            owned = owned.replace(p, " ");
        }
    }
    if owned.contains("you like that") && !you_like_that_is_tease(&owned) {
        owned = owned.replace("you like that", " ");
    }
    let s = owned.as_str();
    let mut cnt = 0usize;
    const SOFT_WORDS: &[&str] = &[
        "wet", "moan", "moans", "moaned", "moaning", "pant", "panted", "panting", "harder",
        "faster", "deeper", "tight", "throbbing", "aching", "suck", "sucked", "sucking", "lick",
        "licked", "licking", "stroke", "stroked", "stroking", "swallow", "swallowed", "kneel",
        "quivering", "breathless", "needy", "squeeze",
    ];
    for &w in SOFT_WORDS {
        if contains_en_word(s, w) {
            cnt += 1;
        }
    }
    const SOFT_PHRASES: &[&str] = &[
        "on your knees", "spread your legs", "fill me up", "fill me", "put it in", "take it all",
        "so big", "won't fit", "don't stop", "i'm close", "almost there", "feels so good",
        "feel so good", "right there", "touch me", "touched here", "inside me", "between my legs",
        "rubbing it", "rubbing against", "grinding on", "grinding against", "soft moan",
        "hah...", "hah..", "ahh...", "ahh!", "aah...", "aah!", "ah...", "ohh...",
        "mm...", "mmm...", "mmph", "ngh", "hngh", "so huge", "mhm...",
        "my breasts", "her breasts", "your breasts", "her tongue", "his tongue", "my tongue",
        "sliding in", "slide it in", "grab it harder", "you like that", "what's left",
    ];
    for &p in SOFT_PHRASES {
        if s.contains(p) {
            cnt += 1;
        }
    }
    cnt
}

fn you_like_that_is_tease(s: &str) -> bool {
    let mut start = 0;
    while let Some(p) = s[start..].find("you like that") {
        let pos = start + p;
        let before = s[..pos].trim_end();
        let prev_word: String = before.chars().rev().take_while(|c| c.is_ascii_alphabetic()).collect::<String>().chars().rev().collect();
        let after = s[pos + "you like that".len()..].trim_start();
        let ends_clause = !after.starts_with(|c: char| c.is_ascii_alphanumeric());
        let prev_ok = prev_word.is_empty()
            || matches!(prev_word.as_str(), "oh" | "do" | "did" | "so" | "mm" | "mmm" | "would" | "t");
        if ends_clause && prev_ok {
            return true;
        }
        start = pos + 1;
    }
    false
}

pub(crate) fn has_ambiguous_come_en(low: &str) -> bool {
    let norm = norm_en_punct(low);
    let s = norm.as_ref();
    const COME_PHRASES: &[&str] = &[
        "i'm gonna come", "im gonna come", "i'm going to come", "i am going to come",
        "i'm about to come", "i'm coming", "im coming", "make me come", "makes me come",
        "made me come", "making me come", "make you come", "made you come", "making you come",
        "make her come", "made her come", "making her come", "don't come inside",
        "dont come inside", "don't come yet", "dont come yet", "did you just come",
        "did you come", "i came", "i'm close", "im close",
    ];
    COME_PHRASES.iter().any(|p| find_come_phrase(s, p, 0).is_some())
}

fn find_come_phrase(low: &str, phrase: &str, from: usize) -> Option<usize> {
    const STOP_NEXT: &[&str] = &[
        "from", "in", "into", "out", "over", "back", "here", "there", "looking", "along", "with",
        "to", "for", "home", "down", "up", "off", "aboard", "straight", "across", "around",
        "by", "through", "after", "of",
    ];
    let bytes = low.as_bytes();
    let mut start = from;
    while start <= low.len() {
        let pos = start + low.get(start..)?.find(phrase)?;
        let end = pos + phrase.len();
        let prev_ok = pos == 0 || !bytes[pos - 1].is_ascii_alphanumeric();
        let next_ok = end == bytes.len() || !bytes[end].is_ascii_alphanumeric();
        if prev_ok && next_ok {
            let rest = low[end..].trim_start_matches(|c: char| c == ' ' || c == ',');
            let next_word: String = if low[end..].starts_with(' ') {
                rest.chars().take_while(|c| c.is_ascii_alphabetic()).collect()
            } else {
                String::new()
            };
            let sexual_obj = matches!(next_word.as_str(), "in" | "into") && {
                let after = rest[next_word.len()..].trim_start();
                let w2: String = after.chars().take_while(|c| c.is_ascii_alphabetic()).collect();
                let tail = after[w2.len()..].trim_start();
                match w2.as_str() {
                    "you" | "him" | "me" | "them" => true,
                    "her" => !tail.starts_with(|c: char| c.is_ascii_alphabetic()),
                    _ => false,
                }
            };
            if sexual_obj || !STOP_NEXT.contains(&next_word.as_str()) {
                return Some(pos);
            }
        }
        start = pos + 1;
    }
    None
}

fn replace_come_phrase(text: &str, from: &str, to: &str) -> String {
    let mut out = text.to_string();
    let mut cursor = 0;
    loop {
        let low = out.to_ascii_lowercase();
        let Some(pos) = find_come_phrase(&low, from, cursor) else { break };
        let end = pos + from.len();
        let repl = if out[pos..].starts_with(|c: char| c.is_ascii_uppercase()) { capitalize_first(to) } else { to.to_string() };
        out.replace_range(pos..end, &repl);
        cursor = pos + repl.len();
    }
    out
}

fn classify_single_line_nsfw(low: &str, tokens: &[String]) -> bool {
    if has_hard_nsfw_en(low) {
        return true;
    }
    if has_sfw_anchor_en(low) {
        return false;
    }
    let has_moan = tokens.iter().any(|t| {
        matches!(
            t.as_str(),
            "аххх" | "Аххх" | "оххх" | "Оххх" | "ооох" | "Ооох"
                | "мммф" | "Мммф" | "хнгх" | "Хнгх" | "мнгх" | "Мнгх"
        )
    });
    let soft = count_soft_nsfw_en(low) + usize::from(has_moan);
    soft >= 2
}

pub(crate) fn ctx_has_hard_nsfw(emo: &str, ctx: &str) -> bool {
    let combined = format!("{} {}", emo.to_ascii_lowercase(), ctx.to_ascii_lowercase());
    const CTX_NSFW: &[&str] = &[
        "sex", "hentai", "lewd", "nsfw", "blowjob", "handjob", "titjob", "anal",
        "creampie", "ahegao", "orgasm", "cum", "nude", "naked", "hscene", "h_scene",
        "cg_sex", "fuck", "horny", "dildo", "doggy", "pussy", "cock", "dick", "xxx", "lwd",
        "_bj", "pgbj", "zoebj", "quickie",
    ];
    CTX_NSFW.iter().any(|t| combined.contains(t))
}

pub(crate) fn ctx_has_sfw_reset(ctx: &str) -> bool {
    let low = ctx.to_ascii_lowercase();
    const CTX_SFW: &[&str] = &[
        "school", "classroom", "office", "street", "shop", "store", "park",
        "bus", "train", "morning", "breakfast", "hallway", "campus", "gym",
    ];
    CTX_SFW.iter().any(|t| low.contains(t))
}

pub(crate) fn is_vocative_name(text: &str, name: &str) -> bool {
    const LEAD_INS: &[&str] = &[
        "hey", "hi", "yo", "oh", "ah", "uh", "um", "wait", "well", "listen",
        "look", "sorry", "thanks", "please", "ok", "okay", "bye", "hello",
        "and", "but", "so", "now", "then",
    ];
    let text_low = text.to_lowercase();
    let name_low = name.to_lowercase();
    if name_low.is_empty() {
        return false;
    }
    let mut start = 0;
    while let Some(p) = text_low[start..].find(&name_low) {
        let pos = start + p;
        let end = pos + name_low.len();
        let before = text_low[..pos].trim_end_matches(' ');
        let prev_word = before.rsplit(|c: char| !c.is_ascii_alphabetic()).next().unwrap_or("");
        let before_lead = !prev_word.is_empty()
            && LEAD_INS.iter().any(|w| prev_word.eq_ignore_ascii_case(w))
            && {
                let prefix = before[..before.len() - prev_word.len()].trim_end_matches(' ');
                prefix.is_empty() || prefix.ends_with([',', '.', '!', '?', '…', '—', '-', '"'])
            };
        let prev_ok = before.is_empty()
            || before.ends_with([',', '.', '!', '?', '…', '—', '-', '"'])
            || before_lead;
        let after = text_low[end..].trim_start_matches(' ');
        let next_punct = after.starts_with([',', '.', '!', '?', '…', '—', '-']);
        let comma_tail = before.ends_with(',') && after.is_empty();
        if (prev_ok && next_punct) || comma_tail {
            return true;
        }
        start = pos + 1;
        while !text_low.is_char_boundary(start) {
            start += 1;
        }
    }
    false
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum AddressRegister {
    Ty,
    Vy,
    VyPlural,
}

fn infer_listeners(items: &[ExtractedItem]) -> Vec<String> {
    const WINDOW: usize = 3;
    let label = |it: &ExtractedItem| it.c.split_whitespace().last().unwrap_or("").to_string();
    let mut speaker_set: HashSet<String> = HashSet::new();
    for it in items {
        let w = it.w.trim();
        if !w.is_empty() {
            speaker_set.insert(w.to_string());
        }
    }
    let names: Vec<&String> = speaker_set.iter().filter(|n| n.chars().count() >= 3).collect();
    let labels: Vec<String> = items.iter().map(label).collect();
    let mut out = Vec::with_capacity(items.len());
    for (i, it) in items.iter().enumerate() {
        let who = it.w.trim();
        if it.k != "say" || who.is_empty() {
            out.push(String::new());
            continue;
        }
        let voc: Vec<&&String> = names.iter().filter(|n| n.as_str() != who && is_vocative_name(&it.t, n)).collect();
        if voc.len() == 1 {
            out.push(voc[0].to_string());
            continue;
        }
        let mut others: HashSet<&str> = HashSet::new();
        let mut seen = 0;
        let mut j = i;
        while j > 0 && seen < WINDOW {
            j -= 1;
            if labels[j] != labels[i] {
                break;
            }
            let w = items[j].w.trim();
            if !w.is_empty() {
                seen += 1;
                if w != who {
                    others.insert(w);
                }
            }
        }
        seen = 0;
        let mut j = i + 1;
        while j < items.len() && seen < WINDOW && labels[j] == labels[i] {
            let w = items[j].w.trim();
            if !w.is_empty() {
                seen += 1;
                if w != who {
                    others.insert(w);
                }
            }
            j += 1;
        }
        if others.len() == 1 {
            out.push(others.iter().next().unwrap().to_string());
        } else {
            out.push(String::new());
        }
    }
    out
}

fn split_sentences_keep_delim(s: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    let chars: Vec<char> = s.chars().collect();
    let n = chars.len();
    let mut i = 0usize;
    while i < n {
        cur.push(chars[i]);
        if matches!(chars[i], '.' | '!' | '?')
            && i + 1 < n
            && chars[i + 1] == ' '
            && (chars[i] != '.' || (i == 0 || chars[i - 1] != '.'))
        {
            cur.push(' ');
            out.push(std::mem::take(&mut cur));
            i += 2;
            continue;
        }
        i += 1;
    }
    if !cur.is_empty() {
        out.push(cur);
    }
    out
}

fn apply_address_register_ru(orig: &str, text: &str, reg: AddressRegister) -> String {
    match reg {
        AddressRegister::Ty => fix_dialogue_ty(orig, text, true, 'U'),
        AddressRegister::Vy => to_vy(text, false),
        AddressRegister::VyPlural => {
            let en_sents = split_sentences_keep_delim(orig);
            let ru_sents = split_sentences_keep_delim(text);
            if en_sents.len() > 1 && en_sents.len() == ru_sents.len() {
                let mut out = String::with_capacity(text.len() + 8);
                // «Thank you, girls. You're amazing»: обращение действует, пока не позвали кого-то одного.
                let mut group = false;
                for (es, rs) in en_sents.iter().zip(ru_sents.iter()) {
                    if has_direct_plural_address_en(es) {
                        group = true;
                    } else if calls_one(es) {
                        group = false;
                    }
                    if group {
                        out.push_str(&to_vy(rs, true));
                    } else {
                        out.push_str(rs);
                    }
                }
                return out;
            }
            to_vy(text, true)
        }
    }
}

/// В предложении зовут одного героя: «Lucia, how are you?»
fn calls_one(orig: &str) -> bool {
    orig.split(|c: char| !c.is_ascii_alphabetic()).any(|w| w.len() >= 3 && w.starts_with(|c: char| c.is_ascii_uppercase()) && (is_hero(w) || names_dict().contains_key(w)) && is_vocative_name(orig, w))
}

/// «Miss Faulkner, ...»: к незнакомой по фамилии — на «вы». «Miss Zelda» — шутливо, по имени.
fn calls_miss(orig: &str) -> bool {
    orig.match_indices("Miss ").any(|(at, _)| {
        let before = orig[..at].trim_end();
        let rest = &orig[at + 5..];
        let name: String = rest.chars().take_while(|c| c.is_ascii_alphabetic()).collect();
        (before.is_empty() || before.ends_with([',', '.', '!', '?', '}', '(']))
            && name.len() >= 3
            && name.starts_with(|c: char| c.is_ascii_uppercase())
            && !names_dict().contains_key(name.as_str())
            && rest[name.len()..].starts_with([',', '.', '!', '?'])
    })
}

pub(crate) fn has_direct_plural_address_en(orig: &str) -> bool {
    let low = en_lower(orig);
    if ["girls", "boys", "guys", "ladies", "everyone", "everybody", "sisters", "brothers", "kids", "team"].iter().any(|w| crate::translate::renpy::address::is_called(&low, w)) {
        return true;
    }
    for ph in [
        "you two", "you both", "you three", "you guys", "all of you",
        "both of you", "either of you", "neither of you", "any of you",
        "some of you", "most of you", "none of you", "one of you", "each of you", "y'all", "ya'll",
        "you people", "you magic users", "you bastards", "you idiots",
        "you fools", "you freaks", "you cowards", "you monsters",
        "you assholes", "you motherfuckers", "you bitches", "you sluts",
        "two of you", "three of you", "you losers", "you kids", "you girls", "you boys", "you humans", "you mortals", "you ladies", "yourselves",
    ] {
        if crate::translate::renpy::address::has_phrase(&low, ph) {
            return true;
        }
    }
    if crate::translate::renpy::address::you_all(&low) || crate::translate::renpy::address::you_are_many(&low) {
        return true;
    }
    for voc in [
        "guys,", "guys!", ", guys!", ", guys.", ", guys?", ", guys,",
        "ladies,", "ladies!", ", ladies!", ", ladies.", ", ladies?", ", ladies,",
        "gentlemen,", "gentlemen!", ", gentlemen!", ", gentlemen.", ", gentlemen?",
        "folks,", "folks!", ", folks!", ", folks.", ", folks?",
        "everyone,", "everyone!", ", everyone!", ", everyone.", ", everyone?",
    ] {
        if low.contains(voc) {
            return true;
        }
    }
    false
}

fn has_vocative_title_prefix(low: &str, title: &str) -> bool {
    let trimmed = low.trim_start();
    if let Some(rest) = trimmed.strip_prefix(title) {
        let first_word: String = rest.chars().take_while(|c| c.is_ascii_alphabetic() || matches!(c, '[' | ']' | '_')).collect();
        if !first_word.is_empty() {
            let after = &rest[first_word.len()..];
            if after.starts_with(',') || after.starts_with('!') || after.starts_with('?') || after.starts_with("...") {
                return true;
            }
        }
    }
    low.contains(&format!(", {title}"))
}

pub(crate) fn has_direct_formal_address_en(orig: &str, speaker: &str) -> bool {
    let low = en_lower(orig);
    if calls_miss(orig) || crate::translate::renpy::address::is_called(&low, "mistress") && !contains_en_word(&low, "say") {
        return true;
    }
    for w in ["sir", "ma'am", "madam"] {
        if contains_en_word(&low, w) {
            return true;
        }
    }
    let spk = speaker.trim().to_ascii_lowercase();
    let is_family = matches!(spk.as_str(), "mom" | "mother" | "dad" | "father" | "sis" | "sister" | "bro" | "brother");
    if !is_family && (low.trim_start().starts_with("mister...") || low.trim_start().starts_with("mister,")) {
        return true;
    }
    for title in ["mr. ", "mrs. ", "ms. ", "dr. "] {
        if has_vocative_title_prefix(&low, title) {
            return true;
        }
    }
    for ph in [
        "your honor", "your majesty", "my lord", "my lady",
        "officer,", "officer!", ", officer!", ", officer.", ", officer?",
        "doctor,", "doctor!", ", doctor!", ", doctor.", ", doctor?",
        "detective,", "detective!", ", detective!", ", detective.", ", detective?",
        "professor,", "professor!", ", professor!", ", professor.", ", professor?",
    ] {
        if low.contains(ph) {
            return true;
        }
    }
    false
}

fn infer_address_registers(
    items: &[ExtractedItem],
    listeners: &[String],
    overrides: &HashMap<String, String>,
) -> Vec<AddressRegister> {
    let mut out = Vec::with_capacity(items.len());
    for (i, it) in items.iter().enumerate() {
        if it.k == "menu" && crate::translate::renpy::address::scene_is_formal(overrides, it.c.split_whitespace().last().unwrap_or("")) {
            out.push(AddressRegister::Vy);
            continue;
        }
        if has_direct_plural_address_en(&it.t) {
            out.push(AddressRegister::VyPlural);
            continue;
        }
        let lst = listeners.get(i).map(|s| s.as_str()).unwrap_or("");
        let scene = it.c.split_whitespace().last().unwrap_or("");
        if let Some(r) = crate::translate::renpy::address::from_passport(overrides, &it.w, lst, scene) {
            out.push(r);
            continue;
        }
        if has_direct_formal_address_en(&it.t, &it.w) {
            out.push(AddressRegister::Vy);
        } else {
            out.push(AddressRegister::Ty);
        }
    }
    out
}

fn infer_listener_genders(items: &[ExtractedItem], listeners: &[String], game_genders: &HashMap<String, char>) -> Vec<char> {
    let mut genders: HashMap<String, char> = HashMap::new();
    for it in items {
        let w = it.w.trim();
        if !w.is_empty() && !genders.contains_key(w) {
            genders.insert(w.to_string(), resolve_speaker_gender(w, game_genders));
        }
    }
    let mut out: Vec<char> = listeners
        .iter()
        .map(|l| {
            if l.is_empty() {
                'U'
            } else {
                genders
                    .get(l.as_str())
                    .copied()
                    .unwrap_or_else(|| resolve_speaker_gender(l, game_genders))
            }
        })
        .collect();
    let usual = usual_listeners(items.iter().map(|it| it.w.as_str()).zip(out.iter().copied()));
    for (i, it) in items.iter().enumerate() {
        if i < out.len() && it.k == "say" {
            out[i] = refine_listener(&it.t, &it.w, out[i], &usual, game_genders);
        }
    }
    out
}

/// С кем каждый герой говорит обычно: (мужчины, женщины).
pub(crate) fn usual_listeners<'a>(pairs: impl Iterator<Item = (&'a str, char)>) -> HashMap<&'a str, (u32, u32)> {
    let mut usual: HashMap<&str, (u32, u32)> = HashMap::new();
    for (w, g) in pairs {
        let e = usual.entry(w.trim()).or_default();
        match g {
            'M' => e.0 += 1,
            'F' => e.1 += 1,
            _ => {}
        }
    }
    usual
}

/// Уточняет род слушателя по самой реплике. «Zima, darling!» — имя в обращении точнее сценария.
/// Люсия почти всегда говорит с героем, значит её «darling» без слушателя — «дорогой».
pub(crate) fn refine_listener(en: &str, speaker: &str, base: char, usual: &HashMap<&str, (u32, u32)>, game_genders: &HashMap<String, char>) -> char {
    if let Some(g) = vocative_gender(en, speaker.trim(), game_genders) {
        return g;
    }
    let low = en_lower(en);
    let sweet = ["darling", "dear", "sweetie", "honey", "babe", "sweetheart"].iter().any(|w| contains_en_word(&low, w));
    if base == 'U' && sweet {
        if let Some(&(m, f)) = usual.get(speaker.trim()) {
            if m + f >= 6 && m * 4 >= (m + f) * 3 {
                return 'M';
            }
            if m + f >= 6 && f * 4 >= (m + f) * 3 {
                return 'F';
            }
        }
    }
    base
}

/// Род того, к кому обращаются по имени: «Zima, darling!», «Thanks, Rumi.»
fn vocative_gender(en: &str, speaker: &str, game_genders: &HashMap<String, char>) -> Option<char> {
    const LEAD: &[&str] = &[
        "hey", "hi", "yo", "hello", "thanks", "thank", "sorry", "please", "wait", "listen",
        "look", "bye", "goodbye", "oh", "ah", "well", "ok", "okay", "yes", "no", "dear", "my",
        "good", "morning", "night", "come", "on", "c'mon", "alright",
    ];
    let me = crate::translate::renpy::gender::strip_tags(speaker).trim().to_ascii_lowercase();
    let clean = crate::translate::renpy::gender::strip_tags(en);
    for seg in clean.split([',', '!', '?', '.', '…', ';', ':', '—']) {
        let mut words: Vec<&str> = seg
            .split_whitespace()
            .map(|w| w.trim_matches(|c: char| !c.is_ascii_alphanumeric() && c != '\''))
            .filter(|w| !w.is_empty())
            .collect();
        let mut stripped = 0usize;
        let called_master = words.last().is_some_and(|w| w.rsplit('-').next() == Some("Master"))
            && !words.iter().rev().nth(1).is_some_and(|w| matches!(w.to_ascii_lowercase().as_str(), "the" | "a" | "my" | "your" | "his" | "her" | "our" | "their"));
        if called_master && me != "master" {
            return Some('M');
        }
        while words.len() > 1 && stripped < 2 && LEAD.contains(&words[0].to_ascii_lowercase().as_str()) {
            words.remove(0);
            stripped += 1;
        }
        if let Some(g) = trailing_vocative_gender(&words, &me, game_genders) {
            return Some(g);
        }
        let end: Vec<String> = words.iter().rev().take(2).map(|w| w.to_ascii_lowercase()).collect();
        if end.len() == 1 || end.get(1).is_some_and(|w| !matches!(w.as_str(), "a" | "an" | "the" | "my" | "your" | "his" | "her" | "our" | "their" | "this" | "that" | "young" | "little" | "own" | "no" | "s")) {
            match end.first().map(String::as_str) {
                Some("lad" | "laddie" | "son") => return Some('M'),
                Some("lass" | "lassie") => return Some('F'),
                _ => {}
            }
        }
        if words.is_empty() || words.len() > 2 {
            continue;
        }
        if words.len() == 2 {
            let title = words[0].to_ascii_lowercase();
            match title.as_str() {
                "mr" | "mister" => return Some('M'),
                "ms" | "mrs" | "miss" | "mistress" | "lady" => return Some('F'),
                _ => continue,
            }
        }
        let cand = words[0].to_ascii_lowercase();
        if cand == me {
            continue;
        }
        match cand.as_str() {
            "sister" | "sis" | "lady" | "ma'am" | "madam" | "mistress" | "princess" | "queen" | "mom" | "mama" | "auntie" => return Some('F'),
            "brother" | "bro" | "buddy" | "dude" | "sir" | "king" | "prince" | "master" | "dad" | "papa" | "uncle" | "cowboy" => return Some('M'),
            _ => {}
        }
        if cand.len() >= 3 && cand.chars().all(|c| c.is_ascii_alphabetic()) {
            if let Some(&g) = game_genders.get(&cand).filter(|g| matches!(g, 'M' | 'F')) {
                return Some(g);
            }
            // Только проверенный словарь: в большой базе есть «Hell» и «Fine», а «Hell.» — не обращение.
            if words[0].chars().next().is_some_and(|c| c.is_ascii_uppercase()) {
                let mut chs = words[0].chars();
                let key: String = chs.next().into_iter().chain(chs.flat_map(|c| c.to_lowercase())).collect();
                if let Some(&(_, g)) = names_dict().get(key.as_str()).filter(|(_, g)| matches!(g, 'M' | 'F')) {
                    return Some(g);
                }
            }
        }
    }
    None
}

fn trailing_vocative_gender(words: &[&str], me: &str, game_genders: &HashMap<String, char>) -> Option<char> {
    const BEFORE: &[&str] = &[
        "whatever you say", "if you say so", "thank you", "see you", "love you", "miss you", "you too",
        "you're right", "you are right", "you're welcome", "of course", "as you wish", "how are you",
        "are you okay", "good job", "good morning", "good night",
    ];
    let (name, head) = words.split_last()?;
    let head = format!(" {}", head.join(" ").to_ascii_lowercase());
    let low = name.to_ascii_lowercase();
    if low == me || !name.starts_with(|c: char| c.is_ascii_uppercase()) || !BEFORE.iter().any(|p| head.ends_with(&format!(" {p}"))) {
        return None;
    }
    let mut chs = name.chars();
    let key: String = chs.next().into_iter().chain(chs.flat_map(|c| c.to_lowercase())).collect();
    game_genders
        .get(&low)
        .copied()
        .or_else(|| names_dict().get(key.as_str()).map(|&(_, g)| g))
        .filter(|g| matches!(g, 'M' | 'F'))
}

fn replace_called_word(text: &str, from: &str, to: &str) -> String {
    let swapped = replace_ru_word(text, from, to);
    if swapped == text {
        return swapped;
    }
    let mut toks = crate::translate::renpy::gender::split(text);
    for i in 0..toks.len() {
        if toks[i].0.to_lowercase() != from {
            continue;
        }
        let after = toks[i + 1..].iter().find(|t| !t.0.trim().is_empty());
        let modifies = after.is_some_and(|t| t.0.starts_with(is_cyrillic_char) && t.0.to_lowercase() == t.0 && next_cyr_word_is_noun(&t.0));
        if !modifies {
            toks[i].0 = match_case(&toks[i].0, to);
        }
    }
    toks.into_iter().map(|t| t.0).collect()
}

fn fix_listener_gender(orig: &str, text: &str, listener: char) -> String {
    if has_plural_or_formal_en(orig) {
        return text.to_string();
    }
    let en_low = en_lower(orig);
    let sweet = ["darling", "dear", "sweetie", "honey", "babe", "baby", "love"].iter().any(|w| contains_en_word(&en_low, w));
    let silly = contains_en_word(&en_low, "silly");
    if listener == 'F' {
        let mut out = text.to_string();
        if sweet {
            out = replace_called_word(&out, "дорогой", "дорогая");
            out = replace_called_word(&out, "милый", "милая");
            out = replace_called_word(&out, "любимый", "любимая");
            out = replace_called_word(&out, "родной", "родная");
        }
        if silly {
            out = replace_ru_word(&out, "глупенький", "глупенькая");
        }
        let out = apply_second_person_gender(&out, true);
        return crate::translate::renpy::gender::fix_far_second_person(orig, &out, true);
    }
    if listener == 'M' {
        let mut out = text.to_string();
        if sweet {
            out = replace_called_word(&out, "дорогая", "дорогой");
            out = replace_called_word(&out, "милая", "милый");
            out = replace_called_word(&out, "любимая", "любимый");
            out = replace_called_word(&out, "родная", "родной");
        }
        if silly {
            out = replace_ru_word(&out, "глупенькая", "глупенький");
        }
        let out = apply_second_person_gender(&out, false);
        return crate::translate::renpy::gender::fix_far_second_person(orig, &out, false);
    }
    text.to_string()
}

fn infer_scene_nsfw(items: &[ExtractedItem]) -> Vec<bool> {
    let mut out = Vec::with_capacity(items.len());
    let mut heat: u8 = 0;
    let mut prev_label = "";
    for it in items {
        let cur_label = it.c.split_whitespace().last().unwrap_or("");
        if !cur_label.is_empty() && !prev_label.is_empty() && cur_label != prev_label {
            heat = 0;
        }
        if !cur_label.is_empty() {
            prev_label = cur_label;
        }
        let low = it.t.to_ascii_lowercase();
        if has_hard_nsfw_en(&low) {
            heat = 6;
            out.push(true);
            continue;
        }
        if has_sfw_anchor_en(&low) || (ctx_has_sfw_reset(&it.c) && count_soft_nsfw_en(&low) == 0 && !ctx_has_hard_nsfw(&it.e, &it.c)) {
            if is_strong_sfw_reset_en(&low) || ctx_has_sfw_reset(&it.c) {
                heat = 0;
            } else {
                heat = heat.saturating_sub(2);
            }
            out.push(false);
            continue;
        }
        if ctx_has_hard_nsfw(&it.e, &it.c) {
            heat = 6;
            out.push(true);
            continue;
        }
        let soft = count_soft_nsfw_en(&low);
        if soft >= 2 {
            heat = (heat + 3).min(6);
            out.push(true);
        } else if soft == 1 && heat >= 2 {
            heat = (heat + 1).min(6);
            out.push(true);
        } else if heat >= 3 && has_ambiguous_come_en(&low) {
            heat = heat.saturating_sub(1);
            out.push(true);
        } else {
            heat = heat.saturating_sub(1);
            out.push(false);
        }
    }
    out
}

/// Имена героев игры, которых нет в словаре имён: «Help Zima» — это просьба, а не название.
static HERO_NAMES: std::sync::RwLock<BTreeSet<String>> = std::sync::RwLock::new(BTreeSet::new());

fn remember_heroes(script: &[crate::translate::renpy::script::ScriptEntry]) {
    let Ok(mut known) = HERO_NAMES.write() else { return };
    for e in script {
        let who = crate::translate::renpy::gender::strip_tags(&e.w);
        let who = who.trim();
        if who.len() >= 3 && who.chars().all(|c| c.is_ascii_alphabetic()) && !known.contains(who) && !is_in_base_dict_or_inflected(&who.to_ascii_lowercase()) {
            known.insert(who.to_string());
        }
    }
}

/// «Forgive Zima, я почти уверен»: старый перевод из памяти принял просьбу за имя.
fn keeps_order_to_hero(source: &str, hit: &str) -> bool {
    let words: Vec<&str> = source.split(|c: char| !c.is_ascii_alphabetic()).collect();
    words.windows(2).any(|w| w[0].starts_with(|c: char| c.is_ascii_uppercase()) && w[0].len() >= 3 && is_hero(w[1]) && hit.contains(&format!("{} {}", w[0], w[1])))
}

fn is_hero(word: &str) -> bool {
    HERO_NAMES.read().is_ok_and(|k| k.contains(word))
}

fn brand_before_phrase(w1: &str, w2: &str, w3: &str) -> bool {
    let title = |w: &str| w.len() >= 3 && w.starts_with(|c: char| c.is_ascii_uppercase()) && w.chars().skip(1).all(|c| c.is_ascii_lowercase());
    let dict = |w: &str| is_in_base_dict_or_inflected(&w.to_ascii_lowercase());
    title(w1) && title(w2) && title(w3) && !dict(w1) && dict(w2) && dict(w3)
}

fn keeps_split_brand(source: &str, hit: &str) -> bool {
    let words: Vec<&str> = source.split(' ').collect();
    words.windows(3).any(|w| {
        let first = w[0].trim_start_matches(|c: char| !c.is_ascii_alphabetic());
        let third = w[2].trim_end_matches(|c: char| !c.is_ascii_alphabetic());
        brand_before_phrase(first, w[1], third) && hit.contains(&format!("{first} {}", w[1]))
    })
}

fn shield_title_case_brands(text: &str, tokens: &mut Vec<String>) -> String {
    const STOP: &[&str] = &[
        "the", "this", "that", "these", "those", "you", "your", "our", "his", "her", "its", "their",
        "what", "why", "how", "when", "where", "who", "wait", "stop", "hey", "well", "yes", "nah",
        "yeah", "okay", "sure", "fine", "just", "now", "here", "there", "come", "look", "listen",
        "please", "sorry", "thanks", "hello", "good", "very", "really", "actually", "maybe", "never",
        "miss", "mister", "mrs", "madam", "lady", "lord", "sir", "doctor", "professor", "captain",
        "officer", "detective", "sergeant", "lieutenant", "major", "colonel", "general", "mayor",
        "president", "principal", "dean", "coach", "agent", "inspector", "instructor", "master",
        "mistress", "prince", "princess", "king", "queen", "duke", "duchess", "aunt", "auntie",
        "uncle", "sister", "brother", "father", "mother",
        "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten",
        "all", "some", "any", "many", "most", "more", "other", "another", "every", "each",
        "both", "few", "several", "only", "even", "still", "also", "then", "and", "but", "for",
        "not", "normal", "regular", "ordinary", "simple", "basic", "common", "usual", "standard",
        "real", "true", "fake", "new", "old", "young", "big", "small", "little", "large", "huge",
        "tiny", "great", "bad", "evil", "stupid", "dumb", "crazy", "weird", "strange", "poor",
        "rich", "dead", "alive", "free", "fucking", "fuckin", "freaking", "friggin", "goddamn",
        "damn", "damned", "bloody", "cursed", "rotten", "dirty", "filthy", "nasty", "first",
        "second", "third", "last", "next", "same", "such",
    ];
    let is_title_word = |w: &str| -> bool {
        let mut chs = w.chars();
        let Some(first) = chs.next() else { return false };
        first.is_ascii_uppercase()
            && w.len() >= 3
            && chs.all(|c| c.is_ascii_lowercase())
            && !STOP.contains(&w.to_ascii_lowercase().as_str())
    };
    let bytes = text.as_bytes();
    let n = bytes.len();
    let mut out = String::with_capacity(n);
    let mut i = 0usize;
    while i < n {
        if bytes[i].is_ascii_uppercase() && (i == 0 || !bytes[i - 1].is_ascii_alphabetic()) {
            let mut j = i;
            while j < n && bytes[j].is_ascii_alphabetic() {
                j += 1;
            }
            let w1 = &text[i..j];
            let sentence_start = text[..i].trim_end_matches(|c: char| c == ' ' || c == '"' || c == '\'' || c == '(' || c == '*').chars().last().is_none_or(|c| matches!(c, '.' | '!' | '?' | '…' | ':' | '\n' | '-' | '—' | '⟧'));
            let ordinary_first = sentence_start && is_in_base_dict_or_inflected(&w1.to_ascii_lowercase());
            if !ordinary_first && is_title_word(w1) && j + 1 < n && bytes[j] == b' ' && bytes[j + 1].is_ascii_uppercase() {
                let mut k = j + 1;
                while k < n && bytes[k].is_ascii_alphabetic() {
                    k += 1;
                }
                let w2 = &text[j + 1..k];
                if is_title_word(w2) {
                    let l1 = w1.to_ascii_lowercase();
                    let l2 = w2.to_ascii_lowercase();
                    let non_dict = !is_in_base_dict_or_inflected(&l1) || !is_in_base_dict_or_inflected(&l2);
                    let not_person = !names_dict().contains_key(w1) && !names_dict().contains_key(w2) && !is_hero(w1) && !is_hero(w2);
                    let third: String = text[k..]
                        .strip_prefix(' ')
                        .map(|rest| rest.chars().take_while(char::is_ascii_alphabetic).collect())
                        .unwrap_or_default();
                    if non_dict && not_person && !brand_before_phrase(w1, w2, &third) {
                        let idx = tokens.len();
                        tokens.push(text[i..k].to_string());
                        out.push_str(&format!("⟦{idx}⟧"));
                        i = k;
                        continue;
                    }
                }
            }
        }
        let ch = text[i..].chars().next().unwrap();
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

fn rewrite_hit_on_flirt(text: &str) -> String {
    const NOUN_BEFORE_HIT: &[&str] = &[
        "a", "an", "the", "one", "any", "no", "that", "this", "his", "her", "my", "your",
        "their", "single", "direct", "clean", "good", "solid", "lucky", "cheap", "critical",
        "heavy", "hard", "first", "last", "next", "another", "extra", "free", "fatal", "mortal",
    ];
    const NOUN_BEFORE_HITS: &[&str] = &[
        "two", "three", "four", "five", "few", "some", "any", "no", "more", "many", "several",
        "multiple", "direct", "clean", "good", "solid", "heavy", "hard", "extra", "free",
        "the", "those", "these", "my", "your", "his", "her", "their",
    ];
    const RULES: &[(&str, &str, bool)] = &[
        ("hit on me", "flirt with me", false),
        ("hits on me", "flirts with me", true),
        ("hit on her", "flirt with her", false),
        ("hits on her", "flirts with her", true),
        ("hit on you", "flirt with you", false),
    ];
    let mut cur = text.to_string();
    for &(from, to, is_pl) in RULES {
        let needle: Vec<char> = from.chars().collect();
        let nlen = needle.len();
        let chars: Vec<char> = cur.chars().collect();
        let len = chars.len();
        if len < nlen {
            continue;
        }
        let mut out = String::with_capacity(cur.len() + 16);
        let mut i = 0;
        let mut in_token = false;
        let mut changed = false;
        while i < len {
            if chars[i] == '⟦' {
                in_token = true;
                out.push(chars[i]);
                i += 1;
                continue;
            }
            if in_token {
                if chars[i] == '⟧' {
                    in_token = false;
                }
                out.push(chars[i]);
                i += 1;
                continue;
            }
            if i + nlen <= len {
                let prev_ok = i == 0 || !is_en_word_char(chars[i - 1]);
                let next_ok = i + nlen == len || !is_en_word_char(chars[i + nlen]);
                if prev_ok && next_ok && (0..nlen).all(|k| chars[i + k].to_ascii_lowercase() == needle[k]) {
                    let prev_word: String = {
                        let mut p = i;
                        while p > 0 && chars[p - 1].is_whitespace() {
                            p -= 1;
                        }
                        let end_w = p;
                        while p > 0 && is_en_word_char(chars[p - 1]) {
                            p -= 1;
                        }
                        chars[p..end_w].iter().map(|c| c.to_ascii_lowercase()).collect()
                    };
                    let blocked = if is_pl {
                        NOUN_BEFORE_HITS.contains(&prev_word.as_str())
                    } else {
                        NOUN_BEFORE_HIT.contains(&prev_word.as_str())
                    };
                    if !blocked {
                        if chars[i].is_ascii_uppercase() {
                            out.push_str(&capitalize_first(to));
                        } else {
                            out.push_str(to);
                        }
                        i += nlen;
                        changed = true;
                        continue;
                    }
                }
            }
            out.push(chars[i]);
            i += 1;
        }
        if changed {
            cur = out;
        }
    }
    cur
}

fn shield_en_sentence_start(text: &str, tokens: &mut Vec<String>, from: &str, ru: &str) -> String {
    let needle: Vec<char> = from.chars().map(|c| c.to_ascii_lowercase()).collect();
    let nlen = needle.len();
    let chars: Vec<char> = text.chars().collect();
    let len = chars.len();
    if nlen == 0 || len < nlen {
        return text.to_string();
    }
    let mut out = String::with_capacity(text.len() + 16);
    let mut i = 0;
    let mut in_token = false;
    let mut changed = false;
    while i < len {
        if chars[i] == '⟦' {
            in_token = true;
            out.push(chars[i]);
            i += 1;
            continue;
        }
        if in_token {
            if chars[i] == '⟧' {
                in_token = false;
            }
            out.push(chars[i]);
            i += 1;
            continue;
        }
        if i + nlen <= len {
            let next_ok = i + nlen == len || !is_en_word_char(chars[i + nlen]);
            let at_start = {
                let mut p = i;
                let mut ok = true;
                while p > 0 {
                    let prev = chars[p - 1];
                    if prev.is_whitespace() {
                        p -= 1;
                        continue;
                    }
                    if prev == '⟧' {
                        while p > 0 && chars[p - 1] != '⟦' {
                            p -= 1;
                        }
                        if p > 0 {
                            p -= 1;
                        }
                        continue;
                    }
                    ok = matches!(prev, '.' | '!' | '?' | '…' | '\n' | '"' | '—' | '–' | '*');
                    break;
                }
                ok
            };
            if at_start && next_ok && (0..nlen).all(|k| chars[i + k].to_ascii_lowercase() == needle[k]) {
                let val = if chars[i].is_ascii_uppercase() {
                    capitalize_first(ru)
                } else {
                    ru.to_string()
                };
                let idx = tokens.len();
                tokens.push(val);
                out.push_str(&format!("⟦{idx}⟧"));
                i += nlen;
                changed = true;
                continue;
            }
        }
        out.push(chars[i]);
        i += 1;
    }
    if changed {
        out
    } else {
        text.to_string()
    }
}

struct Clarify {
    from: Vec<char>,
    key: &'static str,
    to: &'static str,
    starts: bool,
    ends: bool,
}

fn clarify_table() -> &'static Vec<Clarify> {
    static TABLE: OnceLock<Vec<Clarify>> = OnceLock::new();
    TABLE.get_or_init(|| {
        include_str!("data/idioms_en.tsv")
            .lines()
            .filter_map(|l| l.trim_end_matches('\r').split_once('\t'))
            .map(|(from, to)| {
                let (starts, ends) = (from.starts_with('^'), from.ends_with('$'));
                let key = from.trim_start_matches('^').trim_end_matches('$');
                Clarify { from: key.chars().collect(), key, to, starts, ends }
            })
            .collect()
    })
}

fn at_sentence_start(before: &[char]) -> bool {
    let mut i = before.len();
    while i > 0 {
        match before[i - 1] {
            '}' => match before[..i].iter().rposition(|&c| c == '{') {
                Some(open) => i = open,
                None => return false,
            },
            c if c.is_whitespace() || matches!(c, '"' | '“' | '(' | '*' | '-') => i -= 1,
            c => return matches!(c, '.' | '!' | '?' | '…' | '~' | '—' | ':'),
        }
    }
    true
}

fn at_phrase_end(after: &[char]) -> bool {
    after.first().is_none_or(|c| matches!(c, '.' | ',' | '!' | '?' | '…' | '~' | ';' | ':' | '—' | '"' | '”' | '{' | ')'))
}

fn clarify_phrase(text: &str, c: &Clarify) -> String {
    let chars: Vec<char> = text.chars().collect();
    let n = c.from.len();
    let mut out = String::with_capacity(text.len() + 16);
    let mut i = 0;
    while i < chars.len() {
        let hit = i + n <= chars.len()
            && (0..n).all(|k| chars[i + k].eq_ignore_ascii_case(&c.from[k]))
            && (i == 0 || !is_en_word_char(c.from[0]) || !is_en_word_char(chars[i - 1]))
            && (i + n == chars.len() || !is_en_word_char(c.from[n - 1]) || !is_en_word_char(chars[i + n]))
            && (!c.starts || at_sentence_start(&chars[..i]))
            && (!c.ends || at_phrase_end(&chars[i + n..]))
            && !(c.starts && c.to.starts_with("I'") && chars[i + n..].iter().find(|ch| matches!(ch, '.' | '!' | '?' | '…')) == Some(&'?'));
        if !hit {
            out.push(chars[i]);
            i += 1;
            continue;
        }
        let first = c.from.iter().position(|ch| ch.is_ascii_alphabetic()).unwrap_or(0);
        if chars[i + first].is_ascii_uppercase() {
            out.push_str(&capitalize_first(c.to));
        } else {
            out.push_str(c.to);
        }
        i += n;
    }
    out
}

const LIKE_KIN: &[&str] = &[
    "bear", "bird", "bunny", "cat", "cow", "deer", "dog", "dragon", "ferret", "fox", "goat", "hippo", "horse", "hyena",
    "lion", "lizard", "mouse", "otter", "panda", "rabbit", "raccoon", "shark", "sheep", "snake", "squirrel", "tiger", "wolf",
];

fn clarify_words(text: &str) -> String {
    let mut words: Vec<String> = text.split(' ').map(str::to_string).collect();
    let low: Vec<String> = words.iter().map(|w| w.to_ascii_lowercase()).collect();
    let bare = |w: &str| w.trim_matches(|c: char| !c.is_ascii_alphanumeric()).to_string();
    let cores: Vec<String> = low.iter().map(|w| bare(w)).collect();
    let has = |list: &[&str]| cores.iter().any(|w| list.contains(&w.as_str()));
    let swap = |word: &str, core: &str, put: &str| {
        let at = word.to_ascii_lowercase().find(core).unwrap_or(0);
        let put = if word[at..].starts_with(|c: char| c.is_ascii_uppercase()) { capitalize_first(put) } else { put.to_string() };
        format!("{}{}{}", &word[..at], put, &word[at + core.len()..])
    };
    let ball = has(&["throw", "throws", "ball", "baseball", "team", "mound", "inning", "bat", "game", "catcher", "league"]);
    for i in 0..words.len() {
        let core = cores[i].as_str();
        let prev = if i > 0 { cores[i - 1].as_str() } else { "" };
        let next = cores.get(i + 1).map_or("", String::as_str);
        let ends = !words[i].ends_with(|c: char| c.is_ascii_alphanumeric()) || i + 1 == words.len();
        if matches!(core, "pitcher" | "pitchers") && !ball {
            words[i] = swap(&words[i], core, if core == "pitcher" { "jug" } else { "jugs" });
        } else if core == "bar" && prev == "the" && i >= 2 && cores[i - 2] == "on" && ends && has(&["placing", "place", "places", "put", "puts", "putting", "set", "sets", "slams", "leaning", "lean", "leans", "drops", "elbows", "glass", "glasses"]) {
            words[i] = swap(&words[i], "bar", "bar counter");
        } else if core == "odd" && prev == "the" && matches!(next, "tourist" | "drink" | "customer" | "visitor" | "job" | "beer" | "pint" | "night" | "day" | "occasion" | "weekend" | "joke" | "glance" | "message" | "text") {
            words[i - 1] = swap(&words[i - 1], "the", "an");
            words[i] = swap(&words[i], "odd", "occasional");
        } else if core == "half" && i > 0 && !matches!(next, "" | "a" | "an" | "as" | "bad" | "of" | "the" | "way" | "done" | "full" | "empty" | "finished" | "ready" | "my" | "your" | "his" | "her" | "that" | "what") && !next.starts_with(|c: char| c.is_ascii_digit()) {
            let put = match prev {
                "aren't" => Some("are so"),
                "isn't" => Some("is so"),
                "wasn't" => Some("was so"),
                "ain't" => Some(if matches!(i.checked_sub(2).map(|k| cores[k].as_str()), Some("you" | "we" | "they")) { "are so" } else { "is so" }),
                "can't" => Some("can really"),
                "don't" | "doesn't" | "didn't" => Some("really"),
                _ => None,
            };
            if let Some(put) = put {
                words[i - 1] = swap(&words[i - 1], prev, put);
                words[i].clear();
            }
        } else if core == "table" && prev == "the" && !(i >= 2 && matches!(cores[i - 2].as_str(), "at" | "on" | "around" | "under" | "from" | "across" | "to")) && matches!(next, "cracks" | "laughs" | "laugh" | "lets" | "erupts" | "chuckles" | "cheers" | "bursts" | "giggles" | "nods") {
            words[i - 1] = swap(&words[i - 1], "the", "everyone at the");
        } else if core == "cheers" && !next.is_empty() && next != "to" && next != "for" && next != "and" && !words[i].ends_with(['!', '.', '~']) && at_sentence_start(&words[..i].join(" ").chars().collect::<Vec<_>>()) {
            words[i] = swap(&words[i], "cheers", if words[i].ends_with(',') { "thanks" } else { "thanks," });
        } else if core == "hard" && !matches!(next, "on" | "to" | "at" | "of" | "with" | "about" | "work" | "working" | "enough") && (ends || matches!(next, "again" | "already" | "for" | "from" | "just" | "now" | "and" | "right" | "as")) {
            let mut k = i;
            while k > 0 && matches!(cores[k - 1].as_str(), "already" | "still" | "so" | "getting" | "rock" | "that" | "this" | "really" | "all" | "completely" | "again") {
                k -= 1;
            }
            let whose = match k.checked_sub(1).map(|k| cores[k].as_str()) {
                Some("i'm") => "my",
                Some("you're") => "your",
                Some("he's") => "his",
                _ => continue,
            };
            let who = cores[k - 1].clone();
            let lead = at_sentence_start(&words[..k - 1].join(" ").chars().collect::<Vec<_>>());
            let whose = if lead { capitalize_first(whose) } else { whose.to_string() };
            words[k - 1] = words[k - 1].to_ascii_lowercase().replacen(&who, &format!("{whose} dick is"), 1);
        } else if let Some(kin) = core.strip_suffix("-likes").or_else(|| core.strip_suffix("-like")).filter(|k| LIKE_KIN.contains(k)) {
            let many = core.ends_with('s');
            let named = cores[i.saturating_sub(3)..i].iter().any(|w| matches!(w.as_str(), "a" | "an" | "the" | "of" | "another" | "some"));
            if many || named && ends {
                let kin = match (kin, many) {
                    ("sheep" | "deer", _) | (_, false) => kin.to_string(),
                    ("wolf", _) => "wolves".into(),
                    ("mouse", _) => "mice".into(),
                    ("fox", _) => "foxes".into(),
                    ("bunny", _) => "bunnies".into(),
                    _ => format!("{kin}s"),
                };
                words[i] = swap(&words[i], core, &format!("half-{kin}"));
                if prev == "canine" || prev == "feline" {
                    words[i - 1].clear();
                }
            }
        }
    }
    words.retain(|w| !w.is_empty());
    words.join(" ")
}

fn clarify_visits(text: &str) -> String {
    let parts: Vec<&str> = text.split_inclusive(['.', '!', '?', '…']).collect();
    let mut out = String::with_capacity(text.len() + 8);
    for (i, part) in parts.iter().enumerate() {
        let body = part.trim_start();
        let low = body.to_ascii_lowercase();
        let verb = low.split(' ').next().unwrap_or("");
        let often = [" often", " all the time", " a lot", " every day", " every night", " every week", " regularly", " every now and then"].iter().any(|w| low.contains(w));
        let about = i.checked_sub(1).map(|k| parts[k].trim_start().to_ascii_lowercase()).unwrap_or_default();
        let many = ["these are ", "those are ", "they're ", "they are ", "they "].iter().any(|w| about.starts_with(w));
        if often && many && matches!(verb, "come" | "live" | "work" | "drink" | "hang" | "stop" | "drop" | "visit" | "love" | "spend" | "play") {
            out.push_str(&part[..part.len() - body.len()]);
            out.push_str("They ");
            out.push_str(verb);
            out.push_str(&body[verb.len()..]);
        } else {
            out.push_str(part);
        }
    }
    out
}

pub(crate) fn clarify_en<'a>(text: std::borrow::Cow<'a, str>) -> std::borrow::Cow<'a, str> {
    let plain = text.replace(['\u{2019}', '\u{2018}'], "'");
    let mut low = plain.to_ascii_lowercase();
    let mut out = plain.clone();
    for c in clarify_table() {
        if low.contains(c.key) {
            out = clarify_phrase(&out, c);
            low = out.to_ascii_lowercase();
        }
    }
    let odd = ["pitcher", " bar", " odd ", " half ", " table ", "cheers ", "cheers,", " hard", "-like"];
    if odd.iter().any(|w| low.contains(w)) {
        out = clarify_words(&out);
    }
    if low.contains("the") {
        out = clarify_visits(&out);
    }
    if out == plain { text } else { std::borrow::Cow::Owned(out) }
}

fn preprocess_en_for_nmt(shielded: &str, tokens: &mut Vec<String>, colloquial: bool, scene_nsfw: bool) -> String {
    let straight = clarify_en(shielded.into()).replace(['’', '‘'], "'");
    let mut s = shield_title_case_brands(&straight, tokens);
    s = normalize_en_tokens(&s, tokens);
    if s.contains("- ") {
        let chars: Vec<char> = s.chars().collect();
        let mut out = String::with_capacity(s.len() + 8);
        let mut idx = 0;
        let mut in_tok = false;
        while idx < chars.len() {
            let c = chars[idx];
            if c == '⟦' {
                in_tok = true;
            } else if c == '⟧' {
                in_tok = false;
            } else if !in_tok
                && c == '-'
                && idx > 0
                && chars[idx - 1].is_ascii_alphabetic()
                && chars.get(idx + 1) == Some(&' ')
                && chars.get(idx + 2).is_some_and(|n| n.is_ascii_alphabetic())
            {
                out.push_str(" — ");
                idx += 2;
                continue;
            }
            out.push(c);
            idx += 1;
        }
        s = out;
    }
    let low = s.to_ascii_lowercase();

    if colloquial {
        if ["cock", "dick", "deepthroat", "throat", "suck", "sucking", "mouth", "balls"]
            .iter()
            .any(|w| contains_en_word(&low, w))
            && !has_sfw_anchor_en(&low)
        {
            s = replace_en_phrase(&s, "gagged", "choked");
            s = replace_en_phrase(&s, "gagging", "choking");
        }

        let is_nsfw_ctx = if has_hard_nsfw_en(&low) {
            true
        } else if has_sfw_anchor_en(&low) {
            false
        } else {
            scene_nsfw || classify_single_line_nsfw(&low, tokens)
        };
        if is_nsfw_ctx {
            for &(from, to) in &[
                ("i'm gonna come", "I'm about to cum"),
                ("im gonna come", "I'm about to cum"),
                ("i'm going to come", "I'm about to cum"),
                ("i am going to come", "I'm about to cum"),
                ("i'm about to come", "I'm about to cum"),
                ("i'm coming", "I'm cumming"),
                ("im coming", "I'm cumming"),
                ("make me come", "make me cum"),
                ("makes me come", "makes me cum"),
                ("made me come", "made me cum"),
                ("making me come", "making me cum"),
                ("make you come", "make you cum"),
                ("made you come", "made you cum"),
                ("making you come", "making you cum"),
                ("make her come", "make her cum"),
                ("made her come", "made her cum"),
                ("making her come", "making her cum"),
                ("don't come inside", "don't cum inside"),
                ("dont come inside", "don't cum inside"),
                ("don't come yet", "don't cum yet"),
                ("dont come yet", "don't cum yet"),
                ("did you just come", "did you just cum"),
                ("did you come", "did you cum"),
            ] {
                s = replace_come_phrase(&s, from, to);
            }
        }

        const NSFW_REWRITES: &[(&str, &str)] = &[
            ("h-harder!", "s-stronger!"),
            ("harder!", "stronger!"),
            ("put it inside", "slide your cock inside"),
            ("put them in already", "stick your fingers in already"),
            ("you're close", "you're about to cum"),
            ("you are close", "you are about to cum"),
            ("eat me out", "lick my pussy"),
            ("eat you out", "lick your pussy"),
            ("eat her out", "lick her pussy"),
            ("ate me out", "licked my pussy"),
            ("ate her out", "licked her pussy"),
            ("eating me out", "licking my pussy"),
            ("eating her out", "licking her pussy"),
            ("go down on her", "lick her pussy"),
            ("went down on her", "licked her pussy"),
            ("going down on her", "licking her pussy"),
            ("goes down on her", "licks her pussy"),
            ("go down on him", "suck his cock"),
            ("went down on him", "sucked his cock"),
            ("going down on him", "sucking his cock"),
            ("go down on me", "lick me between my legs"),
            ("went down on me", "licked me between my legs"),
            ("go down on you", "lick you between your legs"),
            ("give me some head", "give me a blowjob"),
            ("give me head", "give me a blowjob"),
            ("give him some head", "give him a blowjob"),
            ("give him head", "give him a blowjob"),
            ("give you some head", "give you a blowjob"),
            ("give you head", "give you a blowjob"),
            ("gave me head", "gave me a blowjob"),
            ("gave him head", "gave him a blowjob"),
            ("giving me head", "giving me a blowjob"),
            ("giving him head", "giving him a blowjob"),
            ("giving head", "giving a blowjob"),
            ("getting head", "getting a blowjob"),
            ("get some head", "get a blowjob"),
            ("got some head", "got a blowjob"),
            ("bust a nut", "cum"),
            ("busted a nut", "came"),
            ("busting a nut", "cumming"),
            ("nut inside", "cum inside"),
            ("nutted inside", "came inside"),
            ("swallow my load", "swallow my sperm"),
            ("swallow his load", "swallow his sperm"),
            ("swallow your load", "swallow your sperm"),
            ("swallowed my load", "swallowed my sperm"),
            ("swallowed his load", "swallowed his sperm"),
            ("blow my load", "ejaculate all my sperm"),
            ("blew his load", "ejaculated all his sperm"),
            ("shoot my load", "shoot my sperm"),
            ("shot his load", "shot his sperm"),
            ("drop my load", "ejaculate my sperm"),
            ("dump my load", "pump my sperm"),
            ("take my load", "take my sperm"),
            ("take his load", "take his sperm"),
            ("hot load", "hot sperm"),
            ("warm load", "warm sperm"),
            ("thick load", "thick sperm"),
            ("sticky load", "sticky sperm"),
            ("huge load", "huge stream of sperm"),
            ("fat load", "huge stream of sperm"),
            ("stop edging me", "stop keeping me on the edge of orgasm"),
            ("edging me", "keeping me on the edge of orgasm"),
            ("edging him", "keeping him on the edge of orgasm"),
            ("edging her", "keeping her on the edge of orgasm"),
            ("rub one out", "masturbate"),
            ("rubbed one out", "masturbated"),
            ("rubbing one out", "masturbating"),
            ("one-night stand", "casual one-night sex"),
            ("one night stand", "casual one-night sex"),
            ("booty call", "late-night call for sex"),
            ("pop her cherry", "take her virginity"),
            ("popped her cherry", "took her virginity"),
            ("pop my cherry", "take my virginity"),
            ("popped my cherry", "took my virginity"),
            ("popping her cherry", "taking her virginity"),
            ("breed me", "impregnate me"),
            ("breed her", "impregnate her"),
            ("breed you", "impregnate you"),
            ("breeding me", "impregnating me"),
            ("breeding her", "impregnating her"),
            ("morning wood", "morning boner"),
            ("blue balls", "aching balls from unfulfilled arousal"),
            ("raw and bareback", "without a condom"),
            ("fuck me raw", "fuck me without a condom"),
            ("fuck her raw", "fuck her without a condom"),
            ("fuck you raw", "fuck you without a condom"),
            ("fucked her raw", "fucked her without a condom"),
            ("do it raw", "do it without a condom"),
            ("hit it raw", "fuck without a condom"),
            ("going raw", "going without a condom"),
            ("quickie, raw", "quickie, without a condom"),
            ("bareback", "without a condom"),
            ("fun-bags", "tits"),
            ("funbags", "tits"),
            ("sweater puppies", "tits"),
            ("tighty-whities", "white briefs"),
            ("tighty whities", "white briefs"),
            ("pitching a tent", "getting a boner in his pants"),
            ("pitched a tent", "got a boner in his pants"),
            ("getting cockblocked", "getting interrupted before sex"),
            ("got cockblocked", "got my sex ruined"),
            ("cockblocked", "interrupted before sex"),
            ("fishnet stockings", "mesh stockings"),
            ("fishnets", "mesh stockings"),
            ("secret kink", "secret fetish"),
            ("praise kink", "fetish for praise"),
            ("breeding kink", "fetish for impregnation"),
            ("free use fantasy", "fantasy of free sexual access"),
            ("free use fetish", "fetish for free sexual access"),
            ("free use", "free sexual access"),
            ("a spitroast", "fucking from both ends at once"),
            ("spitroasted", "fucked from both ends at once"),
            ("spitroast", "sex from both ends at once"),
            ("spit-roast", "sex from both ends at once"),
            ("aftercare", "tender cuddles after sex"),
            ("breathplay", "erotic choking"),
            ("chastity cage", "belt of chastity"),
            ("ruined orgasm", "interrupted orgasm right at the peak"),
            ("foot worship", "kissing and worshipping feet"),
            ("ass worship", "kissing and worshipping ass"),
            ("cock worship", "kissing and worshipping cock"),
            ("body worship", "kissing and worshipping the body"),
            ("titjob", "titfuck"),
            ("boobjob", "titfuck"),
            ("assjob", "rubbing cock between buttcheeks"),
            ("come inside me", "cum inside me"),
            ("came inside me", "ejaculated inside me"),
            ("coming inside me", "cumming inside me"),
            ("come inside her", "cum inside her"),
            ("came inside her", "ejaculated inside her"),
            ("come in my mouth", "cum in my mouth"),
            ("came in my mouth", "ejaculated in my mouth"),
            ("come on my face", "cum on my face"),
            ("come on my tits", "cum on my tits"),
            ("come on my breasts", "cum on my breasts"),
            ("come all over me", "cum all over me"),
            ("came all over me", "ejaculated all over me"),
        ];
        for &(from, to) in NSFW_REWRITES {
            s = replace_en_phrase(&s, from, to);
        }

        const NSFW_SHIELDS: &[(&str, &str)] = &[
            ("balls deep", "по самые яйца"),
            ("friends with benefits", "друзья по сексу"),
            ("pegging", "пеггинг"),
            ("facesitting", "сидение на лице"),
            ("face-sitting", "сидение на лице"),
            ("rimjob", "римминг"),
            ("rimjobs", "римминг"),
            ("mating press", "поза спаривания"),
            ("reverse cowgirl", "обратная наездница"),
            ("golden shower", "золотой дождь"),
            ("oh, you're horny", "оу, ты хорни"),
            ("oh you're horny", "оу, ты хорни"),
            ("you're horny", "ты хорни"),
            ("are you horny", "ты хорни"),
        ];
        for &(from, ru) in NSFW_SHIELDS {
            s = shield_en_phrase(&s, tokens, from, ru);
        }
    }

    const IDIOM_REWRITES: &[(&str, &str)] = &[
        ("don't be such a brat", "don't be so bratty and spoiled"),
        ("spit it out", "say it already"),
        ("take the edge off", "relieve the tension"),
        ("no hard feelings", "no offense"),
        ("such a brat", "such a spoiled bratty girl"),
        ("spoiled brat", "spoiled capricious kid"),
        ("little brat", "naughty little rascal"),
        (", looking gorgeous", ", you're looking gorgeous"),
        (", looking sexy", ", you're looking sexy"),
        (", looking hot", ", you're looking hot"),
        ("my eyes are up here", "my eyes are higher up"),
        ("sleep tight", "sleep soundly"),
        ("pulling your leg", "joking with you"),
        ("pulling my leg", "joking with me"),
        ("pulling his leg", "joking with him"),
        ("pulling her leg", "joking with her"),
        ("down in the dumps", "sad and gloomy"),
        ("spill the tea", "tell all the gossip"),
        ("don't get cold feet", "don't lose courage at the last moment"),
        ("get cold feet", "lose courage at the last moment"),
        ("got cold feet", "lost courage at the last moment"),
        ("getting cold feet", "losing courage at the last moment"),
        ("shoot your shot", "take your chance"),
        ("shoot my shot", "take my chance"),
        ("shot his shot", "took his chance"),
        ("take a rain check", "postpone it until next time"),
        ("rain check", "postponing until next time"),
        ("raincheck", "postponing until next time"),
        ("address the elephant in the room", "talk about the obvious problem everyone ignores"),
        ("the elephant in the room", "the obvious problem everyone ignores"),
        ("knock yourself out", "go right ahead, do whatever you want"),
        ("drinks are on the house", "drinks are free, paid by the bar"),
        ("it's on the house", "it's free, paid by the house"),
        ("on the house", "free, at the venue expense"),
        ("cat got your tongue", "did you swallow your tongue"),
        ("a penny for your thoughts", "what are you thinking about"),
        ("penny for your thoughts", "what are you thinking about"),
        ("let's bounce", "let's get out of here"),
        ("gotta bounce", "gotta leave now"),
        ("out of my league", "way too good for me"),
        ("out of your league", "way too good for you"),
        ("out of his league", "way too good for him"),
        ("playing hard to get", "acting unattainable on purpose"),
        ("play hard to get", "act unattainable on purpose"),
        ("when push comes to shove", "when things get serious"),
        ("wishy-washy", "spineless and indecisive"),
        ("weirded out", "uncomfortable"),
        ("hit the sack", "go to bed"),
        ("hit the hay", "go to bed"),
        ("call it a night", "finish for tonight"),
        ("call it a day", "finish for today"),
        ("under the weather", "a bit unwell"),
        ("cut me some slack", "give me a break and stop pressuring me"),
        ("giving me the cold shoulder", "ignoring me coldly"),
        ("give me the cold shoulder", "ignore me coldly"),
        ("gave me the cold shoulder", "ignored me coldly"),
        ("bite the bullet", "clench teeth and do it"),
        ("pain in the ass", "huge annoyance"),
        ("pain in my ass", "huge annoyance"),
        ("how come?", "how did that happen?"),
        ("how come ", "why is it that "),
        ("long time no see", "haven't seen you in a long time"),
        ("i couldn't help it", "i couldn't resist"),
        ("make up your mind", "decide already"),
        ("made up my mind", "decided"),
        ("take your time", "don't rush"),
        ("have the balls to", "have the nerve and courage to"),
        ("had the balls to", "had the nerve and courage to"),
        ("has the balls to", "has the nerve and courage to"),
        ("got the balls to", "got the nerve and courage to"),
        ("takes balls", "takes real guts"),
        ("took balls", "took real guts"),
        ("are you nuts", "are you crazy"),
        ("you're nuts", "you're crazy"),
        ("he's nuts", "he's crazy"),
        ("she's nuts", "she's crazy"),
        ("going nuts", "going crazy"),
        ("went nuts", "went crazy"),
        ("go nuts", "go wild"),
        ("drives me nuts", "drives me crazy"),
        ("driving me nuts", "driving me crazy"),
        ("drove me nuts", "drove me crazy"),
        ("that's nuts", "that's insane"),
        ("this is nuts", "this is insane"),
        ("good shit", "great stuff"),
        ("a real piece of work", "a real handful and troublemaker"),
        ("sleep on it", "think about it overnight"),
        ("walking on eggshells", "walking on tiptoes carefully"),
        ("amateur hour", "total amateur nonsense"),
        ("hit the spot", "hit just right"),
        ("what goes around comes around", "karma comes back around"),
        ("stay low", "lay low and don't draw attention"),
        ("hell of a lot of nerve", "a lot of audacity"),
        ("more your speed", "more your style"),
        ("snuck a little taste", "secretly took a little taste"),
        ("sorry to burst your bubble", "sorry to ruin your illusions"),
        ("burst your bubble", "ruin your illusions"),
        ("actually gave a damn", "actually cared"),
        ("really gave a damn", "really cared"),
        ("cutting it pretty close", "barely making it in time"),
        ("cutting it close", "barely making it in time"),
        ("actually give a damn", "actually care"),
        ("really give a damn", "really care"),
        ("for today, i mean", "i mean for today"),
        ("why the hell not", "why not"),
        ("let's head out", "let's leave now"),
        ("i'll head out", "I'll leave now"),
        ("i'm gonna head out", "I'm going to leave"),
        ("gonna head out", "going to leave"),
        ("heading out", "leaving now"),
        ("let's head back", "let's go back"),
        ("head back", "go back"),
        ("head home", "go home"),
        ("heading home", "going home"),
        ("head upstairs", "go upstairs"),
        ("heading upstairs", "going upstairs"),
        ("head downstairs", "go downstairs"),
        ("heading downstairs", "going downstairs"),
        ("head over to", "go over to"),
        ("heading over to", "going over to"),
        ("hitting on me", "flirting with me"),
        ("hitting on her", "flirting with her"),
        ("hitting on you", "flirting with you"),
        ("checking me out", "ogling me with interest"),
        ("checking her out", "ogling her with interest"),
        ("checking you out", "ogling you with interest"),
        ("making out with", "passionately kissing"),
        ("made out with", "passionately kissed"),
        ("make out with", "passionately kiss"),
        ("locking tongues", "passionately kissing"),
        ("locked tongues", "passionately kissed"),
        ("the issue you wanted", "the magazine issue you wanted"),
        ("we were making out", "we were passionately kissing"),
        ("they were making out", "they were passionately kissing"),
        ("start making out", "start passionately kissing"),
        ("started making out", "started passionately kissing"),
        ("hooked up with", "slept with"),
        ("hooking up with", "sleeping with"),
        ("hook up with", "sleep with"),
        ("turns me on", "arouses me"),
        ("turned me on", "aroused me"),
        ("turning me on", "arousing me"),
        ("turn me on", "arouse me"),
        ("turns her on", "arouses her"),
        ("turns you on", "arouses you"),
        ("huge turn-on", "huge arousal trigger"),
        ("such a turn-on", "so arousing"),
        ("huge turn-off", "total mood killer"),
        ("such a turn-off", "such a mood killer"),
        ("gets off on", "gets aroused by"),
        ("getting off on", "getting aroused by"),
        ("got knocked up", "got pregnant"),
        ("knocked her up", "got her pregnant"),
        ("knock her up", "get her pregnant"),
        ("knocked up", "pregnant"),
        ("stood me up", "ditched me on our date"),
        ("stand me up", "ditch me on our date"),
        ("stood her up", "ditched her on their date"),
        ("leading me on", "giving me false hope"),
        ("led me on", "gave me false hope"),
        ("lead me on", "give me false hope"),
        ("cheating on me", "being unfaithful to me"),
        ("cheated on me", "was unfaithful to me"),
        ("cheat on me", "be unfaithful to me"),
        ("cheating on her", "being unfaithful to her"),
        ("cheated on her", "was unfaithful to her"),
        ("cheating on him", "being unfaithful to him"),
        ("cheated on him", "was unfaithful to him"),
        ("she dumped me", "she broke up with me"),
        ("he dumped me", "he broke up with me"),
        ("dumped her", "broke up with her"),
        ("dumped him", "broke up with him"),
        ("have a crush on", "be secretly in love with"),
        ("has a crush on", "is secretly in love with"),
        ("had a crush on", "was secretly in love with"),
        ("a crush on me", "secret feelings for me"),
        ("a crush on you", "secret feelings for you"),
        ("has the hots for", "is hot with desire for"),
        ("have the hots for", "be hot with desire for"),
        ("screwed up", "messed up"),
        ("screw it up", "mess it up"),
        ("screw up", "mess up"),
        ("we're screwed", "we're doomed"),
        ("i'm screwed", "I'm in deep trouble"),
        ("you're screwed", "you're in deep trouble"),
        ("you nailed it", "you did it brilliantly"),
        ("i nailed it", "I did it brilliantly"),
        ("totally nailed it", "did it brilliantly"),
        ("don't half-ass", "don't do a sloppy job on"),
        ("half-ass it", "do it carelessly"),
        ("half-assing", "doing carelessly"),
        ("half-assed it", "did it carelessly"),
        ("like hell i will", "I definitely will not"),
        ("like hell i'm", "I am definitely not"),
        ("like hell he's", "he is definitely not"),
        ("like hell she's", "she is definitely not"),
        ("like hell he will", "he will never"),
        ("like hell she will", "she will never"),
        ("the hell i am", "I am definitely not"),
        ("the hell it is", "it is definitely not"),
        ("there's no way in hell i'll", "I will never"),
        ("there is no way in hell i'll", "I will never"),
        ("there's no way in hell i will", "I will never"),
        ("there is no way in hell i will", "I will never"),
        ("there's no way in hell i'm", "I am definitely not"),
        ("there is no way in hell i'm", "I am definitely not"),
        ("there's no way in hell i'd", "I would never"),
        ("there is no way in hell i'd", "I would never"),
        ("no way in hell i'll", "I will never"),
        ("no way in hell i will", "I will never"),
        ("no way in hell i'm", "I am definitely not"),
        ("no way in hell i am", "I am definitely not"),
        ("no way in hell i'd", "I would never"),
        ("no way in hell i would", "I would never"),
        ("no way in hell we'll", "we will never"),
        ("no way in hell we're", "we are definitely not"),
        ("no way in hell you'll", "you will never"),
        ("no way in hell you're", "you are definitely not"),
        ("no way in hell he'll", "he will never"),
        ("no way in hell he's", "he is definitely not"),
        ("no way in hell she'll", "she will never"),
        ("no way in hell she's", "she is definitely not"),
        ("no way in hell they'll", "they will never"),
        ("no way in hell they're", "they are definitely not"),
        ("no way in hell it's", "it is definitely not"),
        ("there's no way i'll", "I will never"),
        ("there is no way i'll", "I will never"),
        ("there's no way i'm", "I am definitely not"),
        ("there is no way i'm", "I am definitely not"),
        ("there's no way i'd", "I would never"),
        ("no way i'll", "I will never"),
        ("no way i will", "I will never"),
        ("no way i'm", "I am definitely not"),
        ("no way i'd", "I would never"),
        ("living rent-free in", "stuck nonstop in"),
        ("living rent free in", "stuck nonstop in"),
        ("lives rent-free in", "is stuck nonstop in"),
        ("lives rent free in", "is stuck nonstop in"),
        ("why are you so salty", "why are you so bitter and offended"),
        ("why so salty", "why so bitter and offended"),
        ("don't be salty", "don't be bitter and offended"),
        ("so salty about", "so bitter about"),
        ("down bad for", "desperately infatuated with"),
        ("down bad", "desperately horny and infatuated"),
        ("ghosted me", "ignored and cut off contact with me"),
        ("ghosting me", "ignoring my messages"),
        ("gaslighting me", "manipulating my sanity"),
        ("gaslight me", "manipulate my sanity"),
        ("kinda sus", "kind of suspicious"),
        ("pretty sus", "pretty suspicious"),
        ("that's sus", "that's suspicious"),
        ("acting sus", "acting suspicious"),
        ("low-key", "secretly kind of"),
        ("high-key", "openly really"),
        ("facepalmed", "slapped forehead in frustration"),
        ("read the room", "sense the mood around you"),
        ("get over yourself", "stop acting so arrogant"),
        ("don't push your luck", "don't press your luck too far"),
        ("play stupid games, win stupid prizes", "do foolish things and get what you asked for"),
        ("not my circus, not my monkeys", "not my mess and not my problem"),
        ("holier-than-thou", "self-righteous and arrogant"),
        ("goody-two-shoes", "annoyingly perfect good-girl"),
        ("know-it-all", "arrogant smartass"),
        ("devil-may-care", "reckless and carefree"),
        ("not-so-subtle", "barely disguised"),
        ("larger-than-life", "bigger than life"),
        ("thanks for nothing", "thanks for being completely useless"),
        ("pot calling the kettle black", "hypocrite blaming someone for their own fault"),
        ("fucked around and found out", "messed around and paid the price"),
        ("fuck around and find out", "mess around and pay the price"),
        ("gave me the ick", "instantly turned me off"),
        ("gives me the ick", "instantly turns me off"),
        ("out of pocket", "way out of line"),
        ("completely unhinged", "totally crazy and off the rails"),
        ("so unhinged", "so crazy and off the rails"),
        ("zero rizz", "zero charm"),
        ("no rizz", "no charm at all"),
        ("got rizz", "has real charm"),
        ("passed the vibe check", "proved to be cool"),
        ("failed the vibe check", "ruined the whole mood"),
        ("real smooth", "really clumsy, nice job"),
        ("smooth move", "really clumsy move"),
        ("nice going", "way to mess that up"),
        ("look who's talking", "look who is lecturing me"),
        ("tell me about it", "I know that all too well"),
        ("cry about it", "go cry about it"),
        ("don't waste my time", "stop wasting my time"),
        ("none of your business", "not your business at all"),
        ("stay out of this", "keep out of this"),
        ("watch your tone", "mind your tone"),
        ("know your place", "remember your place"),
        ("don't test me", "don't test my patience"),
        ("don't beat yourself up", "don't blame yourself so hard"),
        ("means a lot to me", "matters deeply to me"),
        ("i owe you one", "I'm in your debt"),
        ("you've got this", "you can handle this"),
        ("you got this", "you can handle this"),
        ("hang in there", "stay strong"),
        ("what the hell is wrong with you", "what on earth is wrong with you"),
        ("are you out of your mind", "have you completely lost your mind"),
        ("that's the last straw", "that's the final limit"),
        ("i've had enough", "I've had more than enough"),
        ("don't mess with me", "don't pick a fight with me"),
        ("you'll pay for this", "you will regret this dearly"),
        ("cut the bullshit", "stop talking nonsense"),
        ("cut the crap", "stop talking nonsense"),
        ("batshit crazy", "completely unhinged and insane"),
        ("went apeshit", "went completely berserk"),
        ("go apeshit", "go completely berserk"),
        ("fucked in the head", "completely messed up in the head"),
        ("have a screw loose", "be crazy in the head"),
        ("got a screw loose", "is crazy in the head"),
        ("i'm gonna snap", "I'm about to snap"),
        ("about to snap", "on the verge of snapping"),
        ("don't get the wrong idea", "don't misunderstand me"),
        ("it's not like i like you", "don't think that I like you"),
        ("who gave you permission", "who allowed you to do that"),
        ("speak when spoken to", "only speak when I talk to you"),
        ("can't get enough of", "am endlessly craving"),
        ("make me beg", "force me to beg"),
        ("be rough with me", "handle me roughly"),
    ];
    for &(from, to) in IDIOM_REWRITES {
        s = replace_en_phrase(&s, from, to);
    }
    s = rewrite_hit_on_flirt(&s);

    const GENERAL_SHIELDS: &[(&str, &str)] = &[
        ("you're fucking kidding me", "да ты издеваешься"),
        ("youre fucking kidding me", "да ты издеваешься"),
        ("you are fucking kidding me", "да ты издеваешься"),
        ("go get 'em, tiger", "порви их, тигр"),
        ("get 'em, tiger", "порви их, тигр"),
        ("easy there, stud", "полегче, красавчик"),
        ("easy there,", "полегче,"),
        ("tsk, tsk", "ай-ай-ай"),
        ("tsk tsk", "ай-ай-ай"),
        ("spill the beans", "выкладывай всё"),
        ("speak of the devil", "лёгок на помине"),
        ("buzzkill", "кайфолом"),
        ("party pooper", "зануда"),
        ("frat house", "дом братства"),
        ("sorority house", "дом женского клуба"),
        ("mommy knows best", "мамочка знает лучше"),
        (", buttercup", ", солнышко"),
        ("hey buttercup", "эй, солнышко"),
        ("hey sweetcheeks", "привет, красотка"),
        (", sweetcheeks", ", красотка"),
        ("hey, stud", "эй, красавчик"),
        ("there, stud", "там, красавчик"),
        (", stud", ", красавчик"),
        (", boo?", ", малыш?"),
        (", boo.", ", малыш."),
        (", boo!", ", малыш!"),
        ("hey boo", "привет, малыш"),
        (", bae.", ", зайка."),
        (", bae?", ", зайка?"),
        (", bae!", ", зайка!"),
        (", pumpkin,", ", тыковка,"),
        (", pumpkin.", ", тыковка."),
        (", pumpkin?", ", тыковка?"),
        ("*pant*", "*тяжело дышит*"),
        ("*pants*", "*тяжело дышит*"),
        ("*panting*", "*тяжело дышит*"),
        ("*sigh*", "*вздыхает*"),
        ("*sighs*", "*вздыхает*"),
        ("*gasp*", "*ахает*"),
        ("*gasps*", "*ахает*"),
        ("*crack*", "*хруст*"),
        ("*cracks*", "*хруст*"),
        ("*gulp*", "*сглатывает*"),
        ("*gulps*", "*сглатывает*"),
        ("*chuckle*", "*усмехается*"),
        ("*chuckles*", "*усмехается*"),
        ("*giggle*", "*хихикает*"),
        ("*giggles*", "*хихикает*"),
        ("*blush*", "*краснеет*"),
        ("*blushes*", "*краснеет*"),
        ("*sob*", "*всхлипывает*"),
        ("*sobs*", "*всхлипывает*"),
        ("*groan*", "*стонет*"),
        ("*groans*", "*стонет*"),
        ("*moan*", "*стонет*"),
        ("*moans*", "*стонет*"),
        ("*wink*", "*подмигивает*"),
        ("*winks*", "*подмигивает*"),
        ("*nod*", "*кивает*"),
        ("*nods*", "*кивает*"),
        ("*shrug*", "*пожимает плечами*"),
        ("*shrugs*", "*пожимает плечами*"),
        ("*cough*", "*кашляет*"),
        ("*coughs*", "*кашляет*"),
        ("*yawn*", "*зевает*"),
        ("*yawns*", "*зевает*"),
        ("*slurp*", "*хлюпает*"),
        ("*slurps*", "*хлюпает*"),
        (", my ass!", ", щас прям!"),
        (", my ass.", ", ага, щас."),
        (", my foot!", ", как же!"),
        (", my foot.", ", ну-ну."),
        ("yeah, right.", "ага, щас."),
        ("yeah, right!", "ага, щас!"),
        ("fat chance", "держи карман шире"),
        ("you don't say", "да что ты говоришь"),
        ("color me shocked", "надо же, какой сюрприз"),
        ("colour me shocked", "надо же, какой сюрприз"),
        ("color me surprised", "надо же, какой сюрприз"),
        ("colour me surprised", "надо же, какой сюрприз"),
        ("when pigs fly", "когда рак на горе свистнет"),
        ("brain isn't braining", "мозг совсем не варит"),
        ("brain ain't braining", "мозг совсем не варит"),
        ("math isn't mathing", "цифры вообще не сходятся"),
        ("math ain't mathing", "цифры вообще не сходятся"),
        ("no cap", "без шуток"),
        ("skill issue", "дело в кривых руках"),
        ("asking for a friend", "друг спрашивает"),
        ("plot twist:", "вот это поворот:"),
        ("spoiler alert:", "осторожно, спойлер:"),
        ("weird flex, but okay", "странный повод для гордости, ну да ладно"),
        ("facepalm", "фейспалм"),
        ("bonk, go to horny jail", "бонк, в хорни-тюрьму"),
        ("go to horny jail", "в хорни-тюрьму"),
        ("horny jail", "хорни-тюрьма"),
        ("red flag", "ред-флаг"),
        ("green flag", "грин-флаг"),
        ("plot armor", "сюжетная броня"),
        ("vibe check", "проверка на вайб"),
        ("canon event", "каноничное событие"),
        ("why do i hear boss music", "почему заиграла музыка босса"),
        ("npc energy", "вайб NPC"),
        ("main character syndrome", "синдром главного героя"),
        ("touch grass", "выйди траву потрогай"),
        ("cope and seethe", "терпи и гори"),
        ("so cringe", "такой кринж"),
        ("that's cringe", "это кринж"),
        ("pure cringe", "чистый кринж"),
        ("peak cringe", "пик кринжа"),
        ("cringefest", "кринжатина"),
        ("i cringed", "я кринжанул"),
        ("big yikes", "лютая жесть"),
        ("let him cook", "дай ему раздать"),
        ("let her cook", "дай ей раздать"),
        ("let me cook", "дай мне раздать"),
        ("i'm cooked", "мне хана"),
        ("we're cooked", "нам хана"),
        ("you're cooked", "тебе хана"),
        ("living rent free", "живёт в голове бесплатно"),
        ("rent free", "бесплатно в голове"),
        ("ate and left no crumbs", "разнесла в пух и прах"),
        ("gives me the ick", "вызывает кринж"),
        ("gave me the ick", "вызвал кринж"),
        ("peak fiction", "пик сюжета"),
        ("absolute cinema", "абсолютное кино"),
        ("gg ez", "изи катка"),
        ("broski", "бро"),
        ("hehehe", "хе-хе-хе"),
        ("ehehe", "э-хе-хе"),
        ("mwahaha", "муа-ха-ха"),
        ("bahaha", "бугага"),
        ("teehee", "хи-хи"),
        ("spare me", "избавь меня от этого"),
        ("go to hell", "катись к чёрту"),
        ("burn in hell", "гори в аду"),
        ("rot in hell", "сгниёшь в аду"),
        ("how dare you", "да как ты смеешь"),
    ];
    for &(from, ru) in GENERAL_SHIELDS {
        s = shield_en_phrase(&s, tokens, from, ru);
    }
    for &(from, ru) in &[
        ("now, now", "ну-ну"),
        ("now now", "ну-ну"),
        ("my, my", "ой-ой"),
        ("my my", "ой-ой"),
    ] {
        s = shield_en_sentence_start(&s, tokens, from, ru);
    }
    if colloquial {
        const COLLOQ_SHIELDS: &[(&str, &str)] = &[
            ("fucking bitch", "блядина"),
            ("you bitch", "ты блядина"),
            ("bitchass", "блядский"),
            ("fuckboy", "блядун"),
            ("shitshow", "полный пиздец"),
            ("clusterfuck", "полный пиздец"),
        ];
        for &(from, ru) in COLLOQ_SHIELDS {
            s = shield_en_phrase(&s, tokens, from, ru);
        }
    }

    s = rewrite_tmesis_en(&s, colloquial);
    s = rewrite_meme_templates(&s);
    s = rewrite_verbed_noun_jokes(&s);
    s = rewrite_en_coinages(&s, colloquial);

    s
}

pub(crate) fn is_stop_word(w: &str) -> bool {
    matches!(
        w,
        "the" | "and" | "that" | "this" | "with" | "from" | "have" | "your" | "what"
            | "just" | "like" | "know" | "will" | "would" | "could" | "should" | "about"
            | "there" | "their" | "they" | "them" | "then" | "than" | "when" | "where"
            | "were" | "been" | "into" | "only" | "also" | "some" | "more" | "very"
            | "here" | "back" | "down" | "over" | "much" | "even" | "well" | "good"
            | "make" | "take" | "come" | "want" | "think" | "look" | "time" | "going"
            | "you" | "for" | "are" | "not" | "but" | "can" | "all" | "out" | "one"
            | "had" | "her" | "his" | "she" | "him" | "was" | "did" | "get" | "got"
            | "has" | "how" | "now" | "see" | "way" | "who" | "why" | "too" | "any"
            | "our" | "let" | "put" | "say" | "said" | "still" | "right" | "really"
            | "something" | "anything" | "nothing" | "don" | "didn" | "won"
            | "isn" | "aren" | "wasn" | "cant" | "dont" | "thats" | "youre" | "theyre"
            | "okay" | "yeah" | "sure" | "maybe" | "never" | "always" | "again"
            | "after" | "before" | "because" | "while" | "though" | "through" | "other"
            | "first" | "little" | "doing" | "being" | "having" | "thing"
            | "things" | "around" | "might" | "must" | "need" | "feel" | "tell" | "told"
            | "mean" | "give" | "keep" | "find" | "found" | "every" | "wait"
    )
}

fn analyze_top_words(strings: &[String], glossary: &[GlossaryEntry], limit: usize) -> Vec<WordStat> {
    let mut counts: HashMap<String, (usize, String)> = HashMap::new();
    for s in strings {
        let (shielded, _) = shield_text(s);
        let mut word = String::new();
        let mut in_tok = false;
        for c in shielded.chars() {
            if c == '⟦' {
                in_tok = true;
                if !word.is_empty() {
                    let lw = word.to_ascii_lowercase();
                    if lw.len() >= 3 && !is_stop_word(&lw) && lw.chars().all(|ch| ch.is_ascii_alphabetic()) {
                        let e = counts.entry(lw).or_insert_with(|| (0, word.clone()));
                        e.0 += 1;
                        if word.chars().next().map(|ch| ch.is_ascii_uppercase()).unwrap_or(false) {
                            e.1 = word.clone();
                        }
                    }
                    word.clear();
                }
                continue;
            }
            if in_tok {
                if c == '⟧' {
                    in_tok = false;
                }
                continue;
            }
            if c.is_ascii_alphabetic() {
                word.push(c);
            } else if !word.is_empty() {
                let lw = word.to_ascii_lowercase();
                if lw.len() >= 3 && !is_stop_word(&lw) {
                    let e = counts.entry(lw).or_insert_with(|| (0, word.clone()));
                    e.0 += 1;
                    if word.chars().next().map(|ch| ch.is_ascii_uppercase()).unwrap_or(false) {
                        e.1 = word.clone();
                    }
                }
                word.clear();
            }
        }
        if !word.is_empty() {
            let lw = word.to_ascii_lowercase();
            if lw.len() >= 3 && !is_stop_word(&lw) {
                let e = counts.entry(lw).or_insert_with(|| (0, word.clone()));
                e.0 += 1;
                if word.chars().next().map(|ch| ch.is_ascii_uppercase()).unwrap_or(false) {
                    e.1 = word.clone();
                }
            }
        }
    }
    let gl_map: HashMap<String, String> = glossary
        .iter()
        .map(|g| (g.src.to_lowercase(), g.dst.clone()))
        .collect();
    let base = base_dict();
    let mut list: Vec<WordStat> = counts
        .into_iter()
        .filter(|(_, (cnt, _))| *cnt >= 2)
        .map(|(lw, (count, display))| {
            let translation = gl_map
                .get(&lw)
                .cloned()
                .or_else(|| name_dict_lookup(&display))
                .or_else(|| base.get(lw.as_str()).map(|v| (*v).to_string()));
            WordStat {
                translation,
                word: display,
                count,
            }
        })
        .collect();
    list.sort_by(|a, b| b.count.cmp(&a.count).then_with(|| a.word.cmp(&b.word)));
    list.truncate(limit);
    list
}

fn load_config(app: &AppHandle) -> RenpyTlConfig {
    let mut cfg = config_path(app)
        .and_then(|p| std::fs::read_to_string(p).ok())
        .and_then(|s| serde_json::from_str::<RenpyTlConfig>(&s).ok())
        .unwrap_or_default();
    if cfg.workers == 0 {
        cfg.workers = DEFAULT_WORKERS;
    }
    cfg.workers = cfg.workers.clamp(1, 16);
    cfg
}

fn save_config(app: &AppHandle, cfg: &RenpyTlConfig) -> Result<(), String> {
    let p = config_path(app).ok_or("Нет папки данных приложения")?;
    if let Some(dir) = p.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    let body = serde_json::to_string_pretty(cfg).map_err(|e| e.to_string())?;
    std::fs::write(p, body).map_err(|e| e.to_string())
}

fn read_json_map(path: &Path) -> HashMap<String, String> {
    std::fs::read_to_string(path)
        .ok()
        .and_then(|s| serde_json::from_str::<HashMap<String, String>>(&s).ok())
        .unwrap_or_default()
}

/// Чтение перед записью. Нечитаемый файл нельзя считать пустым: запись стёрла бы его целиком.
/// Повреждённый файл сначала сохраняется рядом как `*.broken-<время>.json`.
fn read_json_map_for_update(path: &Path) -> Result<HashMap<String, String>, String> {
    let raw = match std::fs::read(path) {
        Ok(b) => b,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(HashMap::new()),
        Err(e) => return Err(format!("Не удалось прочитать {}: {e}", path.display())),
    };
    if raw.iter().all(|b| b.is_ascii_whitespace()) {
        return Ok(HashMap::new());
    }
    match serde_json::from_slice(&raw) {
        Ok(m) => Ok(m),
        Err(e) => {
            let backup = path.with_extension(format!("broken-{}.json", now_epoch_ms()));
            std::fs::write(&backup, &raw).map_err(|w| format!("Файл {} повреждён, копию сохранить не удалось: {w}", path.display()))?;
            log::warn!("{} is damaged ({e}), copy saved to {}", path.display(), backup.display());
            Ok(HashMap::new())
        }
    }
}

/// Замена файла одним переименованием. Несколько попыток — если файл в этот момент читает игра или антивирус.
pub(crate) fn replace_file(tmp: &Path, dst: &Path) -> std::io::Result<()> {
    let mut attempt = 0;
    loop {
        match std::fs::rename(tmp, dst) {
            Ok(()) => return Ok(()),
            Err(_) if attempt < 5 => {
                attempt += 1;
                std::thread::sleep(Duration::from_millis(40));
            }
            Err(e) => {
                let _ = std::fs::remove_file(tmp);
                return Err(e);
            }
        }
    }
}

pub(crate) fn write_json_atomic<T: Serialize>(path: &Path, val: &T) -> Result<(), String> {
    static WRITE_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
    static TMP_SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let _guard = WRITE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(dir) = path.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    let seq = TMP_SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let tmp = path.with_extension(format!("json.{}.{seq}.tmp", std::process::id()));
    let body = serde_json::to_string(val).map_err(|e| e.to_string())?;
    if let Err(e) = std::fs::write(&tmp, body) {
        let _ = std::fs::remove_file(&tmp);
        return Err(e.to_string());
    }
    replace_file(&tmp, path).map_err(|e| format!("Не удалось сохранить {}: {e}", path.display()))
}

fn resolve_engine(
    app: &AppHandle,
    app_id: Option<u64>,
    path: Option<String>,
) -> Result<(PathBuf, crate::translate::GameEngine), String> {
    let root = if let Some(id) = app_id {
        let info = crate::luatools::lt_game_install_path(id);
        PathBuf::from(info.path.ok_or("Игра не установлена")?)
    } else if let Some(p) = path {
        crate::luatools::renpy_manual_known(app, &p)?
    } else {
        return Err("Не указана игра".into());
    };
    let eng = crate::translate::detect_engine(&root)
        .ok_or("Движок не поддерживается (нужен Ren'Py, Unity, Unreal Engine или Godot)")?;
    Ok((root, eng))
}

fn resolve_game_dirs(app: &AppHandle, app_id: Option<u64>, path: Option<String>) -> Result<Vec<PathBuf>, String> {
    if let Ok((_, crate::translate::GameEngine::Godot { root, .. })) = resolve_engine(app, app_id, path.clone()) {
        return Ok(vec![crate::translate::godot::work_dir(&root)]);
    }
    if let Some(id) = app_id {
        let dirs = crate::luatools::renpy_game_dirs(id);
        if dirs.is_empty() {
            return Err("Это не Ren'Py-игра или она не установлена".to_string());
        }
        return Ok(dirs);
    }
    if let Some(p) = path {
        let root = crate::luatools::renpy_manual_known(app, &p)?;
        let dirs = crate::luatools::renpy_game_dirs_in(&root);
        if dirs.is_empty() {
            return Err("Папка игры не найдена".to_string());
        }
        return Ok(dirs);
    }
    Err("Не указана игра".into())
}

fn ensure_mod_installed(game: &Path) -> Result<(), String> {
    let mod_path = game.join(RENPY_TL_FILE);
    let body = renpy_tl_mod_body();
    let needs_write = match std::fs::read_to_string(&mod_path) {
        Ok(cur) => cur != body,
        Err(_) => true,
    };
    if needs_write {
        let _ = std::fs::remove_file(mod_path.with_extension("rpyc"));
        std::fs::write(&mod_path, body).map_err(|e| e.to_string())?;
    }
    let win_dir = std::env::var("WINDIR").unwrap_or_else(|_| "C:\\Windows".to_string());
    let fonts_dir = PathBuf::from(win_dir).join("Fonts");
    for (dst_name, candidates) in [
        (RENPY_TL_FONT, &["segoeui.ttf", "calibri.ttf", "tahoma.ttf", "arial.ttf"][..]),
        ("zz_pd_translate.font.bold.ttf", &["segoeuib.ttf", "calibrib.ttf", "arialbd.ttf"][..]),
        ("zz_pd_translate.font.bolditalic.ttf", &["candaraz.ttf", "segoeuiz.ttf", "calibriz.ttf"][..]),
        ("zz_pd_translate.font.italic.ttf", &["segoeuii.ttf", "candarai.ttf", "calibrii.ttf"][..]),
        ("zz_pd_translate.font.soft.ttf", &["candara.ttf", "corbel.ttf"][..]),
        ("zz_pd_translate.font.comic.ttf", &["comic.ttf", "candara.ttf"][..]),
        ("zz_pd_translate.font.serif.ttf", &["georgia.ttf", "times.ttf"][..]),
        ("zz_pd_translate.font.mono.ttf", &["consola.ttf", "cour.ttf"][..]),
    ] {
        let font_dst = game.join(dst_name);
        if !font_dst.is_file() {
            for name in candidates {
                let src = fonts_dir.join(name);
                if src.is_file() && std::fs::copy(&src, &font_dst).is_ok() {
                    break;
                }
            }
        }
    }
    Ok(())
}

fn find_game_exe(root: &Path) -> Option<PathBuf> {
    let mut exes: Vec<PathBuf> = std::fs::read_dir(root)
        .ok()?
        .flatten()
        .map(|e| e.path())
        .filter(|p| {
            p.is_file()
                && p.extension()
                    .and_then(|e| e.to_str())
                    .map(|e| e.eq_ignore_ascii_case("exe"))
                    .unwrap_or(false)
        })
        .collect();
    exes.sort_by_key(|p| {
        let name = p
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("")
            .to_lowercase();
        let bad = name.contains("unins")
            || name.contains("crash")
            || name.contains("setup")
            || name.contains("python")
            || name.contains("zsync")
            || name.ends_with("-32.exe");
        (bad, name.len())
    });
    exes.into_iter().next()
}

fn run_game_init_extract(game: &Path) -> Result<(), String> {
    let root = game.parent().ok_or("Не найдена корневая папка игры")?;
    let Some(exe) = find_game_exe(root) else {
        return Ok(());
    };
    let _ = std::fs::write(game.join(RENPY_TL_EXTRACT), "1");
    let mut cmd = std::process::Command::new(&exe);
    cmd.args([".", "quit"]).current_dir(root);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(_) => return Ok(()),
    };
    let deadline = Instant::now() + Duration::from_secs(45);
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) => {
                if Instant::now() >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    break;
                }
                std::thread::sleep(Duration::from_millis(150));
            }
            Err(_) => break,
        }
    }
    let _ = std::fs::remove_file(game.join(RENPY_TL_EXTRACT));
    Ok(())
}

fn is_translatable_line(s: &str) -> bool {
    let st = s.trim();
    if st.is_empty() || st.len() > 4000 || crate::translate::unity::is_service_name(st) {
        return false;
    }
    let clean = crate::translate::renpy::terms::latin_lookalikes(st);
    let st: &str = &clean;
    if st.chars().any(|c| ('А'..='я').contains(&c) || c == 'Ё' || c == 'ё') {
        return false;
    }
    let lower = st.to_lowercase();
    if lower.starts_with("http://")
        || lower.starts_with("https://")
        || lower.starts_with('#')
        || lower.starts_with("images/")
        || lower.starts_with("audio/")
        || lower.starts_with("gui/")
        || lower.ends_with(".png")
        || lower.ends_with(".jpg")
        || lower.ends_with(".webp")
        || lower.ends_with(".ogg")
        || lower.ends_with(".mp3")
        || lower.ends_with(".wav")
        || lower.ends_with(".ttf")
        || lower.ends_with(".otf")
        || lower.ends_with(".rpy")
    {
        return false;
    }
    let (shielded, _) = shield_text(st);
    let mut has_latin = false;
    let mut plain_chars = 0usize;
    let mut chars = shielded.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '⟦' {
            while let Some(n) = chars.next() {
                if n == '⟧' {
                    break;
                }
            }
            continue;
        }
        if c.is_ascii_alphabetic() {
            has_latin = true;
        }
        if !c.is_whitespace() {
            plain_chars += 1;
        }
    }
    if !has_latin || plain_chars < 2 {
        return false;
    }
    if !st.contains(' ') && st.contains('_') && st.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') {
        return false;
    }
    true
}

fn collect_rpy_files(dir: &Path, out: &mut Vec<PathBuf>) {
    let Ok(rd) = std::fs::read_dir(dir) else { return };
    for entry in rd.flatten() {
        let p = entry.path();
        let name = entry.file_name().to_string_lossy().to_lowercase();
        if p.is_dir() {
            if name == "tl" || name == "cache" || name == "saves" {
                continue;
            }
            collect_rpy_files(&p, out);
        } else if name.ends_with(".rpy") && !name.starts_with("zz_pd_") {
            out.push(p);
        }
    }
}

fn fallback_extract_from_rpy(game: &Path) -> Vec<String> {
    let mut files = Vec::new();
    collect_rpy_files(game, &mut files);
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for file in files {
        let Ok(content) = std::fs::read_to_string(&file) else { continue };
        for raw_line in content.lines() {
            let line = raw_line.trim();
            if line.is_empty() || line.starts_with('#') || line.starts_with("image ") || line.starts_with("play ") || line.starts_with("scene ") || line.starts_with("show ") {
                continue;
            }
            let bytes = line.as_bytes();
            let mut i = 0;
            while i < bytes.len() {
                if bytes[i] == b'"' {
                    let mut s = String::new();
                    i += 1;
                    while i < bytes.len() {
                        if bytes[i] == b'\\' && i + 1 < bytes.len() {
                            match bytes[i + 1] {
                                b'n' => { s.push('\n'); i += 2; }
                                b't' => { s.push('\t'); i += 2; }
                                b'"' => { s.push('"'); i += 2; }
                                b'\\' => { s.push('\\'); i += 2; }
                                _ => {
                                    let ch = line[i + 1..].chars().next().unwrap();
                                    s.push('\\');
                                    s.push(ch);
                                    i += 1 + ch.len_utf8();
                                }
                            }
                        } else if bytes[i] == b'"' {
                            i += 1;
                            break;
                        } else {
                            let ch = line[i..].chars().next().unwrap();
                            s.push(ch);
                            i += ch.len_utf8();
                        }
                    }
                    if is_translatable_line(&s) && seen.insert(s.clone()) {
                        out.push(s);
                    }
                } else {
                    i += 1;
                }
            }
        }
    }
    out
}

#[derive(Clone, Deserialize, Serialize)]
pub(crate) struct ExtractedItem {
    pub(crate) t: String,
    #[serde(default)]
    pub(crate) w: String,
    #[serde(default)]
    pub(crate) k: String,
    #[serde(default)]
    pub(crate) e: String,
    #[serde(default)]
    pub(crate) c: String,
}

#[derive(Deserialize, Serialize)]
struct ExtractedStringsFile {
    version: u32,
    total: usize,
    strings: Vec<String>,
    #[serde(default)]
    items: Vec<ExtractedItem>,
    #[serde(default)]
    script: Vec<crate::translate::renpy::script::ScriptEntry>,
}

fn load_extracted_strings(game: &Path) -> Vec<String> {
    let p = game.join(RENPY_TL_STRINGS);
    if let Ok(text) = std::fs::read_to_string(&p) {
        if let Ok(parsed) = serde_json::from_str::<ExtractedStringsFile>(&text) {
            return parsed.strings;
        }
    }
    Vec::new()
}

fn load_extracted_data(game: &Path) -> (Vec<ExtractedItem>, Vec<crate::translate::renpy::script::ScriptEntry>) {
    let p = game.join(RENPY_TL_STRINGS);
    if let Ok(text) = std::fs::read_to_string(&p) {
        if let Ok(parsed) = serde_json::from_str::<ExtractedStringsFile>(&text) {
            if parsed.version < 9 {
                return (Vec::new(), Vec::new());
            }
            let items = if !parsed.items.is_empty() {
                parsed.items
            } else {
                parsed
                    .strings
                    .into_iter()
                    .map(|t| ExtractedItem { t, w: String::new(), k: "say".into(), e: String::new(), c: String::new() })
                    .collect()
            };
            return (items, parsed.script);
        }
    }
    (Vec::new(), Vec::new())
}

fn shield_text(src: &str) -> (String, Vec<String>) {
    let mut out = String::with_capacity(src.len());
    let mut tokens: Vec<String> = Vec::new();
    let chars: Vec<char> = src.chars().collect();
    let n = chars.len();
    let mut i = 0;

    while i < n {
        let c = chars[i];
        if c == '{' {
            if i + 1 < n && chars[i + 1] == '{' {
                let idx = tokens.len();
                tokens.push("{{".into());
                out.push_str(&format!("⟦{idx}⟧"));
                i += 2;
                continue;
            }
            let start = i;
            let mut depth = 1usize;
            i += 1;
            while i < n && depth > 0 {
                if chars[i] == '{' {
                    depth += 1;
                } else if chars[i] == '}' {
                    depth -= 1;
                }
                i += 1;
            }
            if depth == 0 {
                let tok: String = chars[start..i].iter().collect();
                let idx = tokens.len();
                tokens.push(tok);
                out.push_str(&format!("⟦{idx}⟧"));
                continue;
            }
            i = start + 1;
            out.push(c);
        } else if c == '$' && chars.get(i + 1) == Some(&'[') && chars.get(i + 2) != Some(&'[') && chars[i..].contains(&']') {
            let end = i + chars[i..].iter().position(|&ch| ch == ']').unwrap_or(0) + 1;
            let inner = &chars[i + 2..end - 1];
            if inner.contains(&'[') {
                out.push(c);
                i += 1;
                continue;
            }
            let idx = tokens.len();
            tokens.push(chars[i..end].iter().collect());
            out.push_str(&format!("⟦{idx}⟧"));
            i = end;
        } else if c == '[' {
            if i + 1 < n && chars[i + 1] == '[' {
                let mut j = i + 2;
                while j < n && (chars[j].is_ascii_alphanumeric() || chars[j] == '_') {
                    j += 1;
                }
                if j > i + 2 && j + 1 < n && chars[j] == ']' && chars[j + 1] == ']' {
                    let idx = tokens.len();
                    tokens.push(chars[i..j + 2].iter().collect());
                    out.push_str(&format!("⟦{idx}⟧"));
                    i = j + 2;
                    continue;
                }
                let idx = tokens.len();
                tokens.push("[[".into());
                out.push_str(&format!("⟦{idx}⟧"));
                i += 2;
                continue;
            }
            let start = i;
            let mut depth = 1usize;
            i += 1;
            while i < n && depth > 0 {
                if chars[i] == '[' {
                    depth += 1;
                } else if chars[i] == ']' {
                    depth -= 1;
                }
                i += 1;
            }
            if depth == 0 {
                let tok: String = chars[start..i].iter().collect();
                let idx = tokens.len();
                tokens.push(tok);
                out.push_str(&format!("⟦{idx}⟧"));
                continue;
            }
            i = start + 1;
            out.push(c);
        } else if c == '%' && i + 1 < n {
            if chars[i + 1] == '%' {
                let idx = tokens.len();
                tokens.push("%%".into());
                out.push_str(&format!("⟦{idx}⟧"));
                i += 2;
                continue;
            }
            if chars[i + 1] == '(' {
                let start = i;
                let mut j = i + 2;
                while j < n && chars[j] != ')' {
                    j += 1;
                }
                if j + 1 < n && chars[j] == ')' {
                    j += 1;
                    while j < n && (chars[j].is_ascii_digit() || matches!(chars[j], '.' | '+' | '-' | '#')) {
                        j += 1;
                    }
                    if j < n && chars[j].is_ascii_alphabetic() {
                        j += 1;
                        let tok: String = chars[start..j].iter().collect();
                        let idx = tokens.len();
                        tokens.push(tok);
                        out.push_str(&format!("⟦{idx}⟧"));
                        i = j;
                        continue;
                    }
                }
            }
            let start = i;
            let mut j = i + 1;
            while j < n && (chars[j].is_ascii_digit() || matches!(chars[j], '.' | '+' | '-')) {
                j += 1;
            }
            if j < n && matches!(chars[j], 's' | 'd' | 'i' | 'u' | 'f') {
                let next_alpha = j + 1 < n && chars[j + 1].is_ascii_alphabetic();
                if !next_alpha {
                    j += 1;
                    let tok: String = chars[start..j].iter().collect();
                    let idx = tokens.len();
                    tokens.push(tok);
                    out.push_str(&format!("⟦{idx}⟧"));
                    i = j;
                    continue;
                }
            }
            out.push(c);
            i += 1;
        } else if c == '\n' {
            let idx = tokens.len();
            tokens.push("\n".into());
            out.push_str(&format!(" ⟦{idx}⟧ "));
            i += 1;
        } else {
            out.push(c);
            i += 1;
        }
    }
    (out, tokens)
}

fn unshield_text(translated: &str, tokens: &[String], original: &str) -> String {
    if tokens.is_empty() {
        return translated.to_string();
    }
    let mut out = String::with_capacity(translated.len() + 32);
    let mut restored = vec![false; tokens.len()];
    let chars: Vec<char> = translated.chars().collect();
    let n = chars.len();
    let mut i = 0;

    while i < n {
        if chars[i] == '⟦' {
            let mut j = i + 1;
            let mut num = String::new();
            while j < n && chars[j] != '⟧' && j < i + 12 {
                if chars[j].is_ascii_digit() {
                    num.push(chars[j]);
                } else if !chars[j].is_whitespace() {
                    break;
                }
                j += 1;
            }
            if j < n && chars[j] == '⟧' {
                if let Ok(idx) = num.parse::<usize>() {
                    if idx < tokens.len() {
                        let tok = &tokens[idx];
                        if tok == "\n" {
                            if out.ends_with(' ') {
                                out.pop();
                            }
                            out.push('\n');
                            j += 1;
                            if j < n && chars[j] == ' ' {
                                j += 1;
                            }
                        } else {
                            let is_word_or_var = (tok.starts_with('[') && !tok.starts_with("[["))
                                || tok.chars().next().map(is_cyrillic_char).unwrap_or(false);
                            if is_word_or_var && out.chars().last().map(is_cyrillic_char).unwrap_or(false) {
                                out.push(' ');
                            }
                            out.push_str(tok);
                            j += 1;
                            if is_word_or_var && chars.get(j).copied().map(is_cyrillic_char).unwrap_or(false) {
                                out.push(' ');
                            }
                        }
                        restored[idx] = true;
                        i = j;
                        continue;
                    }
                }
            }
        }
        out.push(chars[i]);
        i += 1;
    }

    for (idx, ok) in restored.iter().enumerate() {
        if !ok && (tokens[idx].starts_with('{') || tokens[idx].starts_with('[')) {
            return original.to_string();
        }
    }
    out
}

fn url_encode(s: &str) -> String {
    let mut out = String::with_capacity(s.len() * 3 / 2);
    for b in s.as_bytes() {
        match *b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(*b as char);
            }
            b' ' => out.push('+'),
            other => {
                out.push('%');
                const HEX: &[u8; 16] = b"0123456789ABCDEF";
                out.push(HEX[(other >> 4) as usize] as char);
                out.push(HEX[(other & 0x0F) as usize] as char);
            }
        }
    }
    out
}

fn parse_google_t_response(val: &serde_json::Value) -> Option<Vec<String>> {
    let arr = val.as_array()?;
    let mut out = Vec::with_capacity(arr.len());
    for item in arr {
        if let Some(s) = item.as_str() {
            out.push(s.to_string());
        } else if let Some(pair) = item.as_array() {
            if let Some(s) = pair.first().and_then(|v| v.as_str()) {
                out.push(s.to_string());
            } else {
                return None;
            }
        } else {
            return None;
        }
    }
    Some(out)
}

async fn translate_batch_google(
    client: &reqwest::Client,
    lines: &[String],
    endpoint_idx: usize,
) -> Result<Vec<String>, String> {
    let url = if endpoint_idx % 2 == 0 {
        "https://translate.googleapis.com/translate_a/t?client=gtx&sl=en&tl=ru"
    } else {
        "https://clients5.google.com/translate_a/t?client=dict-chrome-ex&sl=en&tl=ru"
    };
    let mut body = String::new();
    for (i, line) in lines.iter().enumerate() {
        if i > 0 {
            body.push('&');
        }
        body.push_str("q=");
        body.push_str(&url_encode(line));
    }
    let resp = client
        .post(url)
        .header("Content-Type", "application/x-www-form-urlencoded")
        .header("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")
        .body(body)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    let status = resp.status();
    if !status.is_success() {
        return Err(format!("HTTP {}", status.as_u16()));
    }
    let val: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;
    let parsed = parse_google_t_response(&val).ok_or_else(|| "Неверный формат ответа".to_string())?;
    if parsed.len() != lines.len() {
        return Err(format!("count mismatch {} != {}", parsed.len(), lines.len()));
    }
    Ok(parsed)
}

struct TodoItem {
    orig: String,
    /// Ключ в памяти переводов: строка с подсказками терминов.
    source: String,
    shielded: String,
    tokens: Vec<String>,
    gender: char,
    listener: char,
    mood: LineMood,
    kind: String,
    speaker: String,
    address_reg: AddressRegister,
    scene_nsfw: bool,
    plain: Option<(String, Vec<String>)>,
}

struct Emphasis {
    en: String,
    tag: char,
    at: f32,
    text: String,
}

fn cut_emphasis(s: &str) -> Option<(String, Vec<Emphasis>)> {
    let mut plain = String::with_capacity(s.len());
    let mut found: Vec<(usize, usize, char)> = Vec::new();
    let mut rest = s;
    while let Some(at) = rest.find('<') {
        plain.push_str(&rest[..at]);
        let tail = &rest[at + 1..];
        let tag = tail.chars().next().filter(|c| matches!(c, 'i' | 'b' | 'u' | 's'))?;
        let inner = tail[1..].strip_prefix('>')?;
        let end = inner.find('<')?;
        rest = inner[end..].strip_prefix("</")?.strip_prefix(tag)?.strip_prefix('>')?;
        found.push((plain.len(), plain.len() + end, tag));
        plain.push_str(&inner[..end]);
    }
    if found.is_empty() {
        return None;
    }
    plain.push_str(rest);
    let len = plain.len().max(1) as f32;
    let marks = found
        .into_iter()
        .map(|(from, to, tag)| Emphasis { en: String::new(), tag, at: from as f32 / len, text: plain[from..to].to_string() })
        .collect();
    Some((plain, marks))
}

fn short_emphasis(orig: &str) -> Option<(String, Vec<Emphasis>)> {
    let (plain, marks) = cut_emphasis(orig)?;
    let letters = |s: &str| s.chars().filter(|c| c.is_alphabetic()).count();
    let inside: usize = marks.iter().map(|m| letters(&m.text)).sum();
    let short = marks.iter().all(|m| letters(&m.text) > 0 && m.text.split_whitespace().count() <= 3 && !m.text.trim_end().ends_with(['.', '!', '?', '…']));
    (short && letters(&plain) > inside).then_some((plain, marks))
}

fn emphasis_forms(en: &str) -> &'static [&'static str] {
    match en {
        "i" | "me" | "i'm" | "i'll" | "i've" | "i'd" => &["я", "меня", "мне", "мной"],
        "you" | "you're" | "you'll" | "you've" | "you'd" => &["ты", "тебя", "тебе", "тобой", "вы", "вас", "вам", "вами"],
        "he" | "him" | "he's" | "he'll" | "he'd" => &["он", "его", "него", "ему", "нему", "им", "ним", "нём", "нем"],
        "she" | "her" | "she's" | "she'll" | "she'd" => &["она", "её", "ее", "неё", "нее", "ей", "ней"],
        "we" | "us" | "we're" | "we'll" | "we've" => &["мы", "нас", "нам", "нами"],
        "they" | "them" | "they're" | "they'll" | "they've" => &["они", "их", "них", "им", "ним", "ими", "ними"],
        "this" | "that" | "it" | "that's" | "it's" => &["это", "этого", "этому", "этим", "этом", "то", "того", "тому", "тем", "том"],
        _ => &[],
    }
}

fn put_emphasis(ru: &str, marks: &[Emphasis]) -> String {
    let mut words: Vec<(usize, usize)> = Vec::new();
    let mut start: Option<usize> = None;
    for (at, c) in ru.char_indices().chain([(ru.len(), ' ')]) {
        match (c.is_alphanumeric() || c == '-' && start.is_some(), start) {
            (true, None) => start = Some(at),
            (false, Some(from)) => {
                words.push((from, at));
                start = None;
            }
            _ => {}
        }
    }
    let low: Vec<String> = words.iter().map(|&(a, b)| ru[a..b].trim_end_matches('-').to_lowercase()).collect();
    let akin = |a: &str, b: &str| {
        let same = a.chars().zip(b.chars()).take_while(|(x, y)| x == y).count();
        let (la, lb) = (a.chars().count(), b.chars().count());
        a == b || same >= 3 && la - same.min(la) <= 3 && lb - same.min(lb) <= 3 && same * 2 >= la.max(lb)
    };
    let mut spans: Vec<(usize, usize, char)> = Vec::new();
    for m in marks {
        let want: Vec<String> = m
            .text
            .split(|c: char| !c.is_alphanumeric() && c != '-')
            .filter(|w| w.chars().any(char::is_alphanumeric))
            .map(str::to_lowercase)
            .collect();
        let forms = emphasis_forms(m.en.trim_matches(|c: char| !c.is_alphanumeric()).to_lowercase().replace('’', "'").as_str());
        let mut best: Option<(f32, usize, usize)> = None;
        for exact in [true, false] {
            for i in 0..low.len() {
                let n = if exact { want.len() } else { 1 };
                if n == 0 || i + n > low.len() {
                    continue;
                }
                let hit = if exact {
                    low[i..i + n].iter().zip(&want).all(|(a, b)| a == b)
                } else {
                    forms.contains(&low[i].as_str()) || want.iter().any(|w| w.chars().count() >= 3 && akin(w, &low[i]))
                };
                let (from, to) = (words[i].0, words[i + n - 1].1);
                if !hit || spans.iter().any(|s| from < s.1 && s.0 < to) {
                    continue;
                }
                let far = (from as f32 / ru.len() as f32 - m.at).abs();
                if best.is_none_or(|b| far < b.0) {
                    best = Some((far, from, to));
                }
            }
            if best.is_some() {
                break;
            }
        }
        if let Some((_, from, to)) = best {
            spans.push((from, to, m.tag));
        }
    }
    spans.sort_unstable();
    let mut out = String::with_capacity(ru.len() + spans.len() * 7);
    let mut pos = 0;
    for (from, to, tag) in spans {
        out.push_str(&format!("{}<{tag}>{}</{tag}>", &ru[pos..from], &ru[from..to]));
        pos = to;
    }
    out.push_str(&ru[pos..]);
    out
}

fn keep_emphasis(orig: &str, tagged: &str, plain_ru: &str) -> String {
    let Some((_, en)) = short_emphasis(orig) else { return plain_ru.to_string() };
    let ru = cut_emphasis(tagged).map(|(_, m)| m).filter(|m| m.len() == en.len()).unwrap_or_default();
    let mut ru = ru.into_iter();
    let marks: Vec<Emphasis> = en
        .into_iter()
        .map(|e| match ru.next() {
            Some(r) => Emphasis { en: e.text, ..r },
            None => Emphasis { en: e.text, text: String::new(), ..e },
        })
        .collect();
    put_emphasis(plain_ru, &marks)
}

fn emphasis_in_english(ru: &str) -> bool {
    ru.chars().any(is_cyrillic_char)
        && cut_emphasis(ru).is_some_and(|(_, marks)| {
            marks.iter().any(|m| {
                let t = m.text.trim();
                t == "I" || t.len() >= 2 && t.starts_with(|c: char| c.is_ascii_lowercase()) && t.chars().all(|c| c.is_ascii_alphabetic() || matches!(c, ' ' | '\''))
            })
        })
}

fn shield_for_nmt(text: &str, glossary: &[GlossaryEntry], colloquial: bool, nsfw: bool) -> (String, Vec<String>) {
    let (mut shielded, mut tokens) = shield_text(text);
    shielded = shield_angle_tags(&shielded, &mut tokens);
    shielded = shield_glossary(&shielded, &mut tokens, glossary);
    shielded = preprocess_en_for_nmt(&shielded, &mut tokens, colloquial, nsfw);
    (shielded, tokens)
}

async fn translate_plain_emphasis(client: &reqwest::Client, batch: &[TodoItem], cfg: &RenpyTlConfig, seed: usize, cancel: &AtomicBool) -> Vec<Option<String>> {
    let mut out: Vec<Option<String>> = batch.iter().map(|_| None).collect();
    let at: Vec<usize> = (0..batch.len()).filter(|&i| batch[i].plain.is_some()).collect();
    let lines: Vec<String> = batch.iter().filter_map(|it| it.plain.as_ref().map(|p| p.0.clone())).collect();
    if lines.is_empty() {
        return out;
    }
    let Ok(done) = translate_batch_with_retry(client, &lines, cfg, seed, cancel).await else { return out };
    for (&i, raw) in at.iter().zip(&done) {
        let (Some((_, tokens)), Some((orig, _))) = (&batch[i].plain, short_emphasis(&batch[i].orig)) else { continue };
        let ru = unshield_text(raw, tokens, &orig);
        let whole = (0..tokens.len()).all(|idx| raw.contains(&format!("⟦{idx}⟧")));
        if whole && !translation_is_suspect(&orig, &ru) {
            out[i] = Some(ru);
        }
    }
    out
}

fn english_left(tr: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let mut start = 0usize;
    let mut chars = tr.char_indices().peekable();
    while let Some((at, c)) = chars.next() {
        let next = chars.peek().map(|&(_, n)| n);
        let ends = c == '\n' || (matches!(c, '.' | '!' | '?' | '…') && next.is_none_or(char::is_whitespace));
        if !ends && next.is_some() {
            continue;
        }
        let end = at + c.len_utf8();
        let part = tr[start..end].trim();
        start = end;
        if part.chars().any(is_cyrillic_char) {
            continue;
        }
        let words: Vec<&str> = part
            .split_whitespace()
            .map(|w| w.trim_matches(|c: char| !c.is_alphanumeric() && !matches!(c, '⟦' | '⟧' | '[' | ']' | '{' | '}')))
            .filter(|w| !w.is_empty() && w.chars().all(|c| c.is_ascii_alphabetic() || matches!(c, '\'' | '’' | '-')))
            .collect();
        let english = words.iter().any(|w| {
            let w = w.to_ascii_lowercase().replace('’', "'");
            w.contains('\'')
                || matches!(
                    w.as_str(),
                    "the" | "a" | "an" | "i" | "you" | "he" | "she" | "it" | "we" | "they" | "my" | "your" | "his" | "her" | "our" | "their" | "him" | "them" | "this" | "that"
                        | "is" | "are" | "was" | "were" | "be" | "do" | "did" | "does" | "have" | "has" | "had" | "will" | "would" | "can" | "could" | "not" | "to" | "of" | "for"
                        | "and" | "with" | "from" | "what" | "who" | "why" | "how" | "where" | "when" | "if" | "but" | "then" | "just" | "let" | "get" | "go"
                )
        });
        if english && words.len() >= 3 && words.iter().filter(|w| w.starts_with(|c: char| c.is_ascii_lowercase())).count() >= 2 {
            out.push(part.to_string());
        }
    }
    out
}

async fn mend_english_left(client: &reqwest::Client, it: &TodoItem, raw: &str, seed: usize) -> Option<String> {
    let left = english_left(raw);
    if left.is_empty() {
        return None;
    }
    let good = |r: &str| {
        english_left(r).is_empty()
            && (0..it.tokens.len()).all(|idx| r.contains(&format!("⟦{idx}⟧")))
            && !translation_is_suspect(&it.orig, &unshield_text(r, &it.tokens, &it.orig))
    };
    if let Ok(again) = translate_batch_google(client, &[it.shielded.clone()], seed).await {
        if let Some(whole) = again.into_iter().next().filter(|r| good(r)) {
            return Some(whole);
        }
    }
    let parts = translate_batch_google(client, &left, seed + 1).await.ok()?;
    let mut fixed = raw.to_string();
    for (en, ru) in left.iter().zip(&parts) {
        fixed = fixed.replacen(en.as_str(), ru.trim(), 1);
    }
    good(&fixed).then_some(fixed)
}

static RATE_LIMIT_UNTIL_MS: AtomicU64 = AtomicU64::new(0);

fn now_epoch_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn bump_rate_limit_ms(wait_ms: u64) {
    let target = now_epoch_ms().saturating_add(wait_ms);
    RATE_LIMIT_UNTIL_MS.fetch_max(target, Ordering::Relaxed);
}

async fn wait_for_rate_limit(cancel: &AtomicBool, seed: usize) {
    let mut waited = false;
    loop {
        if cancel.load(Ordering::Relaxed) {
            return;
        }
        let until = RATE_LIMIT_UNTIL_MS.load(Ordering::Relaxed);
        let now = now_epoch_ms();
        if until <= now {
            if waited {
                let jitter = ((seed as u64).wrapping_mul(197).wrapping_add(now) % 650) + 120;
                tokio::time::sleep(Duration::from_millis(jitter)).await;
            }
            return;
        }
        waited = true;
        let step = (until - now).min(500);
        tokio::time::sleep(Duration::from_millis(step)).await;
    }
}

fn is_rate_limit_error(e: &str) -> bool {
    e == "HTTP 429"
        || e == "HTTP 503"
        || e == "HTTP 403"
        || e.contains("captcha")
        || e.contains("Неожиданный ответ")
}

async fn sleep_cancellable(ms: u64, cancel: &AtomicBool) {
    let mut rem = ms;
    while rem > 0 {
        if cancel.load(Ordering::Relaxed) {
            return;
        }
        let step = rem.min(200);
        tokio::time::sleep(Duration::from_millis(step)).await;
        rem -= step;
    }
}

async fn translate_batch_with_retry(
    client: &reqwest::Client,
    lines: &[String],
    _cfg: &RenpyTlConfig,
    seed: usize,
    cancel: &AtomicBool,
) -> Result<Vec<String>, String> {
    let mut last_err = String::new();
    for attempt in 0..4usize {
        if cancel.load(Ordering::Relaxed) {
            return Err("cancelled".into());
        }
        wait_for_rate_limit(cancel, seed + attempt).await;
        if cancel.load(Ordering::Relaxed) {
            return Err("cancelled".into());
        }
        match translate_batch_google(client, lines, seed + attempt).await {
            Ok(v) => return Ok(v),
            Err(e) => {
                let rate_limited = is_rate_limit_error(&e);
                last_err = e;
                if rate_limited {
                    let jitter = ((seed as u64).wrapping_mul(313) % 900) + 150;
                    let pause = 4_000 * (1u64 << attempt.min(2)) + jitter;
                    bump_rate_limit_ms(pause);
                    wait_for_rate_limit(cancel, seed + attempt + 1).await;
                } else {
                    let wait_ms = 800 * (1u64 << attempt.min(3));
                    sleep_cancellable(wait_ms, cancel).await;
                }
            }
        }
    }
    let rate_limited = is_rate_limit_error(&last_err);
    if lines.len() > 1 && !cancel.load(Ordering::Relaxed) && !rate_limited {
        let mid = lines.len() / 2;
        let left = Box::pin(translate_batch_with_retry(client, &lines[..mid], _cfg, seed, cancel)).await?;
        let right = Box::pin(translate_batch_with_retry(client, &lines[mid..], _cfg, seed + 1, cancel)).await?;
        let mut combined = left;
        combined.extend(right);
        return Ok(combined);
    }
    Err(last_err)
}

fn build_batches(items: Vec<TodoItem>, max_items: usize) -> Vec<Vec<TodoItem>> {
    let mut batches = Vec::new();
    let mut cur = Vec::new();
    let mut bytes = 0usize;
    for item in items {
        let len = item.shielded.len();
        if !cur.is_empty() && (cur.len() >= max_items || bytes + len > MAX_BATCH_BYTES) {
            batches.push(std::mem::take(&mut cur));
            bytes = 0;
        }
        bytes += len;
        cur.push(item);
    }
    if !cur.is_empty() {
        batches.push(cur);
    }
    batches
}

fn emit_progress(app: &AppHandle, key: &str, state: &RenpyTlState) {
    let _ = app.emit(
        "renpy-tl-progress",
        serde_json::json!({
            "key": key,
            "state": state,
        }),
    );
}

fn state_from_disk(game: &Path) -> RenpyTlState {
    let enabled = game.join(RENPY_TL_FILE).exists();
    let strings = load_extracted_strings(game);
    let ru = read_json_map(&game.join(RENPY_TL_RU));
    let total = strings.len();
    let translated = if total > 0 {
        strings.iter().filter(|s| ru.contains_key(*s)).count()
    } else {
        ru.len()
    };
    let phase = if total > 0 && translated >= total {
        "done"
    } else {
        "idle"
    };
    RenpyTlState {
        enabled,
        running: false,
        phase: phase.into(),
        total,
        translated,
        cached: translated,
        failed: 0,
        speed: 0.0,
        eta_sec: 0,
        error: None,
        base_dict_size: base_dict().len() + names_dict().len(),
        engine: "renpy".into(),
        engine_label: "Ren'Py".into(),
    }
}

fn unity_seed_pairs(app: &AppHandle) -> Vec<(String, String)> {
    let mut seed_pairs: Vec<(String, String)> = load_overrides(app).into_iter().collect();
    seed_pairs.extend(load_glossary(app).into_iter().filter(|g| !g.auto).map(|g| (g.src, g.dst)));
    for key_ui in [
        "Start", "New Game", "Continue", "Load", "Save", "Options", "Settings",
        "Preferences", "Back", "Return", "Quit", "Exit", "Yes", "No", "Cancel",
        "Confirm", "Close", "Apply", "Reset", "Default", "Defaults", "On", "Off",
        "Enabled", "Disabled", "Gallery", "Music", "Help", "About", "Credits",
        "Extras", "History", "Skip", "Auto", "Main Menu", "Fullscreen", "Window",
        "Display", "Audio", "Sound Volume", "Music Volume", "Voice Volume", "Mute All",
    ] {
        if let Some(ru_ui) = builtin_ui_lookup(key_ui) {
            seed_pairs.push((key_ui.to_string(), ru_ui.to_string()));
        }
    }
    seed_pairs
}

fn unity_live(app: &AppHandle, root: &Path) {
    static RUNNING: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
    let key = job_key(root);
    let running = RUNNING.get_or_init(|| Mutex::new(HashSet::new()));
    if !running.lock().unwrap_or_else(|e| e.into_inner()).insert(key.clone()) {
        return;
    }
    let app = app.clone();
    let root = root.to_path_buf();
    tauri::async_runtime::spawn(async move {
        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(25))
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());
        let work = crate::translate::unity::unity_work_dir(&root);
        let mut tried: HashSet<String> = HashSet::new();
        let mut stamp = None;
        while root.join("BepInEx").is_dir() {
            tokio::time::sleep(Duration::from_secs(3)).await;
            let busy = jobs_map()
                .lock()
                .ok()
                .and_then(|m| m.get(&key).map(|t| t.running.load(Ordering::Relaxed)))
                .unwrap_or(false);
            let now = std::fs::metadata(work.join("seen.log")).and_then(|m| m.modified()).ok();
            if busy || now == stamp {
                continue;
            }
            stamp = now;
            let ru_path = work.join(RENPY_TL_RU);
            let known = read_json_map(&ru_path);
            let seen_all = crate::translate::unity::unity_read_seen(&root);
            let fresh: Vec<String> = seen_all
                .iter()
                .cloned()
                .filter(|s| !s.contains('\u{200b}') && !known.contains_key(s) && is_translatable_line(s) && tried.insert(s.clone()))
                .collect();
            if fresh.is_empty() {
                continue;
            }
            let cfg = load_config(&app);
            let tracker = Arc::new(JobTracker::new("unity", "Unity"));
            let terms = Arc::new(load_game_terms(&work));
            let mut gg_map = load_game_genders(&work);
            let mut corpus: Vec<String> = known.keys().cloned().collect();
            corpus.extend(seen_all.iter().filter(|s| !known.contains_key(*s)).cloned());
            let items = plain_text_items(&corpus, &mut gg_map);
            let (ctx, profiles) = plain_contexts(&items, &gg_map, &crate::translate::renpy::voice::load_game_voices(&work));
            let genders = Arc::new(gg_map);
            let (done, tm_updates) = translate_plain_strings(
                &app,
                &client,
                &cfg,
                &fresh,
                &tracker,
                &format!("live:{key}"),
                terms,
                genders,
                Arc::new(ctx),
                Arc::new(profiles),
            )
            .await;
            if let Some(tp) = tm_path(&app) {
                merge_and_save_tm(&tp, &tm_updates);
            }
            if done.is_empty() {
                continue;
            }
            let mut ru = read_json_map(&ru_path);
            ru.extend(done);
            if let Err(e) = write_json_atomic(&ru_path, &ru)
                .and_then(|_| crate::translate::unity::unity_write_plugin_map(&root, &ru, &unity_seed_pairs(&app)).map(|_| ()))
            {
                log::warn!("unity live: {e}");
            }
        }
        RUNNING.get_or_init(|| Mutex::new(HashSet::new())).lock().unwrap_or_else(|e| e.into_inner()).remove(&key);
    });
}

#[tauri::command]
pub fn lt_renpy_tl_state(app: AppHandle, app_id: Option<u64>, path: Option<String>) -> Result<RenpyTlState, String> {
    let (_root, eng) = resolve_engine(&app, app_id, path)?;
    let engine_kind = eng.kind().to_string();
    let engine_label = eng.label();
    match eng {
        crate::translate::GameEngine::RenPy { game_dirs: dirs } => {
            let key = job_key(&dirs[0]);
            let enabled = dirs.iter().any(|g| g.join(RENPY_TL_FILE).exists());
            if enabled {
                for g in &dirs {
                    if g.join(RENPY_TL_FILE).exists() {
                        let _ = ensure_mod_installed(g);
                    }
                }
            }
            if let Ok(map) = jobs_map().lock() {
                if let Some(tracker) = map.get(&key) {
                    if tracker.running.load(Ordering::Relaxed) || tracker.error.lock().ok().and_then(|e| e.clone()).is_some() {
                        return Ok(tracker.snapshot(enabled));
                    }
                }
            }
            let mut total = 0usize;
            let mut translated = 0usize;
            let mut all_extracted = !dirs.is_empty();
            for g in &dirs {
                let st = state_from_disk(g);
                if st.total == 0 {
                    all_extracted = false;
                }
                total += st.total;
                translated += st.translated;
            }
            let phase = if all_extracted && total > 0 && translated >= total { "done" } else { "idle" };
            Ok(RenpyTlState {
                enabled,
                running: false,
                phase: phase.into(),
                total,
                translated,
                cached: translated,
                failed: 0,
                speed: 0.0,
                eta_sec: 0,
                error: None,
                base_dict_size: base_dict().len() + names_dict().len(),
                engine: engine_kind,
                engine_label,
            })
        }
        crate::translate::GameEngine::Unity { root, .. } => {
            let key = job_key(&root);
            let (enabled, translated, total) = crate::translate::unity::unity_state(&root);
            if enabled {
                unity_live(&app, &root);
            }
            if let Ok(map) = jobs_map().lock() {
                if let Some(tracker) = map.get(&key) {
                    if tracker.running.load(Ordering::Relaxed) || tracker.error.lock().ok().and_then(|e| e.clone()).is_some() {
                        return Ok(tracker.snapshot(enabled));
                    }
                }
            }
            Ok(RenpyTlState {
                enabled,
                running: false,
                phase: if enabled { "done" } else { "idle" }.into(),
                total,
                translated,
                cached: translated,
                failed: 0,
                speed: 0.0,
                eta_sec: 0,
                error: None,
                base_dict_size: base_dict().len() + names_dict().len(),
                engine: engine_kind,
                engine_label,
            })
        }
        crate::translate::GameEngine::Godot { root, pack, .. } => {
            let enabled = crate::translate::godot::config(&root).tl;
            if let Ok(map) = jobs_map().lock() {
                if let Some(tracker) = map.get(&job_key(&root)) {
                    if tracker.running.load(Ordering::Relaxed) || tracker.error.lock().ok().and_then(|e| e.clone()).is_some() {
                        return Ok(tracker.snapshot(enabled));
                    }
                }
            }
            if let Err(e) = crate::translate::godot::refresh(&root, &pack) {
                log::warn!("godot refresh: {e}");
            }
            let st = state_from_disk(&crate::translate::godot::work_dir(&root));
            Ok(RenpyTlState { enabled, engine: engine_kind, engine_label, ..st })
        }
        crate::translate::GameEngine::Unreal { root, paks_dir, .. } => {
            let key = job_key(&root);
            let (enabled, translated, total) = crate::translate::unreal::unreal_state(&paks_dir);
            if let Ok(map) = jobs_map().lock() {
                if let Some(tracker) = map.get(&key) {
                    if tracker.running.load(Ordering::Relaxed) || tracker.error.lock().ok().and_then(|e| e.clone()).is_some() {
                        return Ok(tracker.snapshot(enabled));
                    }
                }
            }
            let phase = if total > 0 && translated >= total { "done" } else { "idle" };
            Ok(RenpyTlState {
                enabled,
                running: false,
                phase: phase.into(),
                total,
                translated,
                cached: translated,
                failed: 0,
                speed: 0.0,
                eta_sec: 0,
                error: None,
                base_dict_size: base_dict().len() + names_dict().len(),
                engine: engine_kind,
                engine_label,
            })
        }
    }
}

#[tauri::command]
pub fn lt_renpy_tl_set(app: AppHandle, app_id: Option<u64>, path: Option<String>, enable: bool) -> Result<(), String> {
    let (_root, eng) = resolve_engine(&app, app_id, path)?;
    match eng {
        crate::translate::GameEngine::RenPy { game_dirs: dirs } => {
            for game in dirs {
                if enable {
                    ensure_mod_installed(&game)?;
                } else if let Ok(rd) = std::fs::read_dir(&game) {
                    for e in rd.flatten() {
                        let name = e.file_name().to_string_lossy().into_owned();
                        if name == RENPY_TL_FILE || name == "zz_pd_translate.rpyc" {
                            let _ = std::fs::remove_file(e.path());
                        }
                    }
                }
            }
            Ok(())
        }
        crate::translate::GameEngine::Unity { root, .. } => {
            crate::translate::unity::unity_set(&root, enable)
        }
        crate::translate::GameEngine::Unreal { paks_dir, .. } => {
            crate::translate::unreal::unreal_set(&paks_dir, enable)
        }
        crate::translate::GameEngine::Godot { root, pack, version } => {
            crate::translate::godot::set_translation(&root, &pack, version, enable)
        }
    }
}

#[tauri::command]
pub fn lt_renpy_tl_clear(app: AppHandle, app_id: Option<u64>, path: Option<String>) -> Result<(), String> {
    let (_root, eng) = resolve_engine(&app, app_id, path)?;
    match eng {
        crate::translate::GameEngine::RenPy { game_dirs: dirs } => {
            let key = job_key(&dirs[0]);
            if let Ok(mut map) = jobs_map().lock() {
                if let Some(tracker) = map.remove(&key) {
                    tracker.cancel.store(true, Ordering::Relaxed);
                }
            }
            for game in dirs {
                if let Ok(rd) = std::fs::read_dir(&game) {
                    for e in rd.flatten() {
                        if e.file_name().to_string_lossy().starts_with(RENPY_TL_PREFIX) {
                            let _ = std::fs::remove_file(e.path());
                        }
                    }
                }
            }
            Ok(())
        }
        crate::translate::GameEngine::Unity { root, .. } => {
            let key = job_key(&root);
            if let Ok(mut map) = jobs_map().lock() {
                if let Some(tracker) = map.remove(&key) {
                    tracker.cancel.store(true, Ordering::Relaxed);
                }
            }
            crate::translate::unity::unity_clear(&root)
        }
        crate::translate::GameEngine::Unreal { root, paks_dir, .. } => {
            let key = job_key(&root);
            if let Ok(mut map) = jobs_map().lock() {
                if let Some(tracker) = map.remove(&key) {
                    tracker.cancel.store(true, Ordering::Relaxed);
                }
            }
            crate::translate::unreal::unreal_clear(&paks_dir)
        }
        crate::translate::GameEngine::Godot { root, version, .. } => {
            let key = job_key(&root);
            if let Ok(mut map) = jobs_map().lock() {
                if let Some(tracker) = map.remove(&key) {
                    tracker.cancel.store(true, Ordering::Relaxed);
                }
            }
            crate::translate::godot::clear_translation(&root, version)
        }
    }
}

#[tauri::command]
pub fn lt_renpy_tl_clear_tm(app: AppHandle) -> Result<usize, String> {
    let Some(tp) = tm_path(&app) else {
        return Ok(0);
    };
    let Ok(_guard) = tm_io_lock().lock() else {
        return Err("lock poisoned".into());
    };
    if !tp.is_file() {
        return Ok(0);
    }
    let count = read_json_map(&tp).len();
    std::fs::remove_file(&tp).map_err(|e| e.to_string())?;
    Ok(count)
}

#[tauri::command]
pub fn lt_renpy_tl_cancel(app: AppHandle, app_id: Option<u64>, path: Option<String>) -> Result<(), String> {
    let (_root, eng) = resolve_engine(&app, app_id, path)?;
    let key = match eng {
        crate::translate::GameEngine::RenPy { game_dirs } => job_key(&game_dirs[0]),
        crate::translate::GameEngine::Unity { root, .. } => job_key(&root),
        crate::translate::GameEngine::Unreal { root, .. } => job_key(&root),
        crate::translate::GameEngine::Godot { root, .. } => job_key(&root),
    };
    if let Ok(map) = jobs_map().lock() {
        if let Some(tracker) = map.get(&key) {
            tracker.cancel.store(true, Ordering::Relaxed);
        }
    }
    Ok(())
}

#[tauri::command]
pub fn lt_renpy_tl_config_get(app: AppHandle) -> RenpyTlConfig {
    load_config(&app)
}

#[tauri::command]
pub fn lt_renpy_tl_config_set(app: AppHandle, config: RenpyTlConfig) -> Result<(), String> {
    save_config(&app, &config)
}

#[tauri::command]
pub fn lt_renpy_tl_glossary_get(app: AppHandle) -> Vec<GlossaryEntry> {
    load_glossary(&app)
}

#[tauri::command]
pub fn lt_renpy_tl_glossary_set(
    app: AppHandle,
    entries: Vec<GlossaryEntry>,
    keep_auto: Option<bool>,
) -> Result<usize, String> {
    let mut merged = entries;
    if keep_auto.unwrap_or(false) {
        let existing = load_glossary(&app);
        for e in existing {
            if e.auto {
                merged.push(e);
            }
        }
    }
    save_glossary(&app, &merged)
}

#[tauri::command]
pub fn lt_renpy_tl_glossary_apply(
    app: AppHandle,
    app_id: Option<u64>,
    path: Option<String>,
) -> Result<usize, String> {
    let dirs = resolve_game_dirs(&app, app_id, path)?;
    let glossary = load_glossary(&app);
    if glossary.is_empty() {
        return Ok(0);
    }
    let mut total_updated = 0usize;
    for game in dirs {
        let ru_path = game.join(RENPY_TL_RU);
        let mut ru_map = read_json_map_for_update(&ru_path)?;
        let strings = load_extracted_strings(&game);
        let mut updated = 0usize;
        for s in &strings {
            if let Some(dst) = glossary_exact_match(s, &glossary) {
                if ru_map.get(s).map(|v| v.as_str()) != Some(dst) {
                    ru_map.insert(s.clone(), dst.to_string());
                    updated += 1;
                }
            }
        }
        for e in &glossary {
            if !e.auto && ru_map.get(&e.src).map(|v| v.as_str()) != Some(e.dst.as_str()) {
                ru_map.insert(e.src.clone(), e.dst.clone());
                updated += 1;
            }
        }
        if updated > 0 {
            write_json_atomic(&ru_path, &ru_map)?;
            total_updated += updated;
        }
    }
    Ok(total_updated)
}

fn collect_new_words(strings: &[String], glossary: &[GlossaryEntry], max_words: usize) -> Vec<String> {
    let existing: HashSet<String> = glossary.iter().map(|g| g.src.to_lowercase()).collect();
    let base = base_dict();
    let names = names_dict();
    let stats = analyze_top_words(strings, glossary, max_words.saturating_add(existing.len()));
    let mut out = Vec::new();
    let mut seen = HashSet::new();

    let mut proper_counts: HashMap<String, usize> = HashMap::new();
    let mut bigram_counts: HashMap<String, usize> = HashMap::new();
    for s in strings {
        let mut prev_word: Option<String> = None;
        let mut after_punct = true;
        let mut in_tag = false;
        let mut cur = String::new();
        for c in s.chars().chain(std::iter::once(' ')) {
            if c == '{' || c == '[' {
                in_tag = true;
                cur.clear();
                prev_word = None;
                continue;
            }
            if in_tag {
                if c == '}' || c == ']' {
                    in_tag = false;
                }
                continue;
            }
            if c.is_ascii_alphabetic() || c == '\'' || c == '-' {
                cur.push(c);
            } else {
                if !cur.is_empty() {
                    let clean = cur.trim_matches(|ch: char| ch == '\'' || ch == '-');
                    if clean.len() >= 3 && clean.len() <= 24 && clean.chars().all(|ch| ch.is_ascii_alphabetic() || ch == '-') {
                        let first_up = clean.chars().next().map(|ch| ch.is_ascii_uppercase()).unwrap_or(false);
                        let rest_low = clean.chars().skip(1).any(|ch| ch.is_ascii_lowercase());
                        let lw = clean.to_ascii_lowercase();
                        if !after_punct && first_up && rest_low && !is_stop_word(&lw) && !base.contains_key(lw.as_str()) && !names.contains_key(clean) {
                            *proper_counts.entry(clean.to_string()).or_insert(0) += 1;
                        }
                        if !is_stop_word(&lw) && clean.len() >= 3 {
                            if let Some(ref pw) = prev_word {
                                let pair = format!("{pw} {lw}");
                                if pair.len() <= 32 {
                                    *bigram_counts.entry(pair).or_insert(0) += 1;
                                }
                            }
                            prev_word = Some(lw);
                        } else {
                            prev_word = None;
                        }
                    } else {
                        prev_word = None;
                    }
                    cur.clear();
                    after_punct = false;
                }
                if matches!(c, '.' | '!' | '?' | '\n' | '"' | '—' | ':') {
                    after_punct = true;
                    prev_word = None;
                } else if !c.is_whitespace() {
                    prev_word = None;
                }
            }
        }
    }

    let mut propers: Vec<(String, usize)> = proper_counts.into_iter().filter(|(_, c)| *c >= 3).collect();
    propers.sort_by(|a, b| b.1.cmp(&a.1));
    for (w, _) in propers {
        let lw = w.to_ascii_lowercase();
        if !existing.contains(&lw) && seen.insert(lw) {
            out.push(w);
        }
    }

    for s in strings {
        let trimmed = s.trim();
        if !trimmed.contains(' ')
            && trimmed.len() >= 3
            && trimmed.len() <= 24
            && trimmed.chars().all(|c| c.is_ascii_alphabetic())
        {
            let lw = trimmed.to_ascii_lowercase();
            if !is_stop_word(&lw) && !existing.contains(&lw) && !base.contains_key(lw.as_str()) && !names.contains_key(trimmed) && seen.insert(lw) {
                out.push(trimmed.to_string());
            }
        }
    }
    for st in stats {
        let lw = st.word.to_ascii_lowercase();
        if !existing.contains(&lw) && !base.contains_key(lw.as_str()) && !names.contains_key(st.word.as_str()) && seen.insert(lw) {
            out.push(st.word);
            if out.len() >= max_words {
                break;
            }
        }
    }
    let mut bigrams: Vec<(String, usize)> = bigram_counts.into_iter().filter(|(_, c)| *c >= 4).collect();
    bigrams.sort_by(|a, b| b.1.cmp(&a.1));
    for (bg, _) in bigrams.into_iter().take(200) {
        if out.len() >= max_words {
            break;
        }
        if !existing.contains(&bg) && seen.insert(bg.clone()) {
            out.push(bg);
        }
    }
    out.truncate(max_words);
    out
}

pub(crate) fn en_consonant_skeleton(w: &str) -> String {
    let chars: Vec<char> = w.to_ascii_lowercase().chars().collect();
    let mut out = String::new();
    for (i, &ch) in chars.iter().enumerate() {
        let mapped = match ch {
            'b' => 'b',
            'c' => if matches!(chars.get(i + 1), Some('e' | 'i' | 'y')) { 's' } else { 'k' },
            'k' | 'q' => 'k',
            'd' => 'd', 'f' | 'v' => 'f',
            'g' => 'g', 'h' => 'h', 'j' => 'j', 'l' => 'l', 'm' => 'm',
            'n' => 'n', 'p' => 'p', 'r' => 'r', 's' | 'z' => 's', 't' => 't',
            'w' => 'f', 'x' => 'k',
            _ => continue,
        };
        if out.chars().last() != Some(mapped) {
            out.push(mapped);
        }
    }
    out
}

pub(crate) fn ru_consonant_skeleton(w: &str) -> String {
    let mut out = String::new();
    for ch in w.to_lowercase().chars() {
        let mapped = match ch {
            'б' => 'b', 'к' | 'ц' => 'k', 'д' => 'd', 'ф' | 'в' => 'f',
            'г' => 'g', 'х' => 'h', 'ж' => 'j', 'л' => 'l', 'м' => 'm',
            'н' => 'n', 'п' => 'p', 'р' => 'r', 'с' | 'з' | 'ш' | 'щ' | 'ч' => 's', 'т' => 't',
            _ => continue,
        };
        if out.chars().last() != Some(mapped) {
            out.push(mapped);
        }
    }
    out
}

pub(crate) fn looks_like_translit_ru(en: &str, ru: &str) -> bool {
    let es = en_consonant_skeleton(en);
    let rs = ru_consonant_skeleton(ru);
    if es.is_empty() || rs.is_empty() {
        return false;
    }
    let ebytes = es.as_bytes();
    let rbytes = rs.as_bytes();
    let mut matches = 0usize;
    let mut ri = 0usize;
    for &eb in ebytes {
        if let Some(pos) = rbytes[ri..].iter().position(|&rb| rb == eb) {
            matches += 1;
            ri += pos + 1;
        }
    }
    let denom = ebytes.len().max(rbytes.len());
    matches * 2 >= denom
}

fn is_junk_auto_glossary_entry(src: &str, dst: &str) -> bool {
    if src.contains(' ') || dst.contains(' ') {
        return false;
    }
    let first_upper = src.chars().next().map(|c| c.is_ascii_uppercase()).unwrap_or(false);
    if !first_upper || base_dict().contains_key(src.to_ascii_lowercase().as_str()) {
        return false;
    }
    let dlw = dst.to_lowercase();
    const VERB_SUF: &[&str] = &[
        "ает", "яет", "ует", "юет", "ивает", "ывает", "овает", "евает",
        "ают", "яют", "уют", "ается", "яется", "уется",
    ];
    if dlw.chars().count() >= 5 && VERB_SUF.iter().any(|s| dlw.ends_with(s)) {
        return true;
    }
    !looks_like_translit_ru(src, dst)
}

async fn auto_learn_glossary(
    app: &AppHandle,
    client: &reqwest::Client,
    cfg: &RenpyTlConfig,
    strings: &[String],
    cancel: &Arc<AtomicBool>,
) -> Result<AutoGlossaryResult, String> {
    let mut glossary = load_glossary(app);
    let before_prune = glossary.len();
    glossary.retain(|e| !(e.auto && is_junk_auto_glossary_entry(&e.src, &e.dst)));
    let pruned = glossary.len() != before_prune;
    let new_words = collect_new_words(strings, &glossary, 4000);
    if new_words.is_empty() {
        if pruned {
            let total = save_glossary(app, &glossary)?;
            return Ok(AutoGlossaryResult { added: 0, total });
        }
        return Ok(AutoGlossaryResult { added: 0, total: glossary.len() });
    }
    let chunks: Vec<Vec<String>> = new_words.chunks(MAX_BATCH_ITEMS).map(|c| c.to_vec()).collect();
    let sem = Arc::new(tokio::sync::Semaphore::new(cfg.workers));
    let learned = Arc::new(Mutex::new(Vec::<GlossaryEntry>::new()));
    let mut handles = Vec::with_capacity(chunks.len());

    for (idx, chunk) in chunks.into_iter().enumerate() {
        if cancel.load(Ordering::Relaxed) {
            break;
        }
        let Ok(permit) = sem.clone().acquire_owned().await else { break };
        let client_c = client.clone();
        let cfg_c = cfg.clone();
        let learned_c = learned.clone();
        let cancel_c = cancel.clone();
        let h = tauri::async_runtime::spawn(async move {
            let _permit = permit;
            if let Ok(tr_list) = translate_batch_with_retry(&client_c, &chunk, &cfg_c, idx, &cancel_c).await {
                let mut dst = learned_c.lock().unwrap_or_else(|e| e.into_inner());
                for (w, tr) in chunk.into_iter().zip(tr_list.into_iter()) {
                    let clean_tr = tr.trim().trim_matches(|c: char| matches!(c, '.' | '"' | '\'')).to_string();
                    if !clean_tr.is_empty() && !clean_tr.eq_ignore_ascii_case(&w) {
                        let polished = postprocess_ru(&w, &clean_tr, cfg_c.colloquial);
                        if !is_junk_auto_glossary_entry(&w, &polished) {
                            dst.push(GlossaryEntry { src: w, dst: polished, auto: true });
                        }
                    }
                }
            }
        });
        handles.push(h);
    }
    for h in handles {
        let _ = h.await;
    }
    let added_entries = learned.lock().unwrap().clone();
    let added = added_entries.len();
    if added > 0 || pruned {
        glossary.extend(added_entries);
        let total = save_glossary(app, &glossary)?;
        return Ok(AutoGlossaryResult { added, total });
    }
    Ok(AutoGlossaryResult { added: 0, total: glossary.len() })
}

#[tauri::command]
pub async fn lt_renpy_tl_auto_glossary(
    app: AppHandle,
    app_id: Option<u64>,
    path: Option<String>,
) -> Result<AutoGlossaryResult, String> {
    if let Ok((_, crate::translate::GameEngine::Godot { root, .. })) = resolve_engine(&app, app_id, path.clone()) {
        let strings = load_extracted_strings(&crate::translate::godot::work_dir(&root));
        if strings.is_empty() {
            return Err("Сначала запустите перевод игры".into());
        }
        let client = reqwest::Client::builder().timeout(Duration::from_secs(25)).build().unwrap_or_else(|_| reqwest::Client::new());
        return auto_learn_glossary(&app, &client, &load_config(&app), &strings, &Arc::new(AtomicBool::new(false))).await;
    }
    let dirs = resolve_game_dirs(&app, app_id, path)?;
    for g in &dirs {
        ensure_mod_installed(g)?;
    }
    let dirs_c = dirs.clone();
    let all_strings = tauri::async_runtime::spawn_blocking(move || -> Vec<String> {
        let mut out = Vec::new();
        let mut seen = HashSet::new();
        for g in dirs_c {
            let mut list = load_extracted_strings(&g);
            if list.is_empty() {
                let _ = run_game_init_extract(&g);
                list = load_extracted_strings(&g);
            }
            if list.is_empty() {
                list = fallback_extract_from_rpy(&g);
                if !list.is_empty() {
                    let file_data = ExtractedStringsFile {
                        version: 1,
                        total: list.len(),
                        strings: list.clone(),
                        items: Vec::new(),
                        script: Vec::new(),
                    };
                    let _ = write_json_atomic(&g.join(RENPY_TL_STRINGS), &file_data);
                }
            }
            for s in list {
                if seen.insert(s.clone()) {
                    out.push(s);
                }
            }
        }
        out
    })
    .await
    .map_err(|e| e.to_string())?;

    if all_strings.is_empty() {
        return Err("Не удалось извлечь строки из игры".into());
    }
    let cfg = load_config(&app);
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(25))
        .build()
        .unwrap_or_else(|_| reqwest::Client::new());
    let cancel = Arc::new(AtomicBool::new(false));
    auto_learn_glossary(&app, &client, &cfg, &all_strings, &cancel).await
}

#[tauri::command]
pub fn lt_renpy_tl_words(
    app: AppHandle,
    app_id: Option<u64>,
    path: Option<String>,
    limit: Option<usize>,
) -> Result<Vec<WordStat>, String> {
    let dirs = resolve_game_dirs(&app, app_id, path)?;
    let mut strings = Vec::new();
    for g in dirs {
        strings.extend(load_extracted_strings(&g));
    }
    let glossary = load_glossary(&app);
    Ok(analyze_top_words(&strings, &glossary, limit.unwrap_or(60).clamp(10, 300)))
}

#[tauri::command]
pub fn lt_renpy_tl_search(
    app: AppHandle,
    app_id: Option<u64>,
    path: Option<String>,
    query: String,
    limit: Option<usize>,
) -> Result<Vec<TlSearchHit>, String> {
    let (_root, eng) = resolve_engine(&app, app_id, path)?;
    let q = query.trim().to_lowercase();
    let max_hits = limit.unwrap_or(30).clamp(1, 100);
    let mut hits = Vec::new();
    let mut seen = HashSet::new();
    let mut push_if = |k: String, v: String| -> bool {
        if hits.len() >= max_hits {
            return true;
        }
        if !q.is_empty() && !k.to_lowercase().contains(&q) && !v.to_lowercase().contains(&q) {
            return false;
        }
        if seen.insert(k.clone()) {
            hits.push(TlSearchHit { orig: k, tr: v });
        }
        hits.len() >= max_hits
    };
    match eng {
        crate::translate::GameEngine::RenPy { game_dirs } => {
            'outer_rp: for g in game_dirs {
                let map = read_json_map(&g.join(RENPY_TL_RU));
                for (k, v) in map {
                    if push_if(k, v) {
                        break 'outer_rp;
                    }
                }
            }
        }
        crate::translate::GameEngine::Godot { root, .. } => {
            for (k, v) in read_json_map(&crate::translate::godot::work_dir(&root).join(RENPY_TL_RU)) {
                if push_if(k, v) {
                    break;
                }
            }
        }
        crate::translate::GameEngine::Unity { root, .. } => {
            for (k, v) in crate::translate::unity::unity_read_translations(&root) {
                if push_if(k, v) {
                    break;
                }
            }
        }
        crate::translate::GameEngine::Unreal { paks_dir, .. } => {
            let game_ru = read_json_map(&crate::translate::unreal::unreal_ru_path(&paks_dir));
            if !game_ru.is_empty() {
                for (k, v) in game_ru {
                    if push_if(k, v) {
                        break;
                    }
                }
            } else {
                let mut full = false;
                for (k, v) in load_overrides(&app) {
                    if push_if(k, v) {
                        full = true;
                        break;
                    }
                }
                if !full {
                    if let Some(tp) = tm_path(&app) {
                        for (k, v) in read_json_map(&tp) {
                            if push_if(k, v) {
                                break;
                            }
                        }
                    }
                }
            }
        }
    }
    Ok(hits)
}

#[tauri::command]
pub fn lt_renpy_tl_edit(
    app: AppHandle,
    app_id: Option<u64>,
    path: Option<String>,
    orig: String,
    new_tr: String,
) -> Result<(), String> {
    let (_root, eng) = resolve_engine(&app, app_id, path)?;
    let trimmed_new = new_tr.trim().to_string();
    if orig.is_empty() || trimmed_new.is_empty() {
        return Err("Пустая строка перевода".into());
    }
    match eng {
        crate::translate::GameEngine::RenPy { game_dirs } => {
            for g in game_dirs {
                let rp = g.join(RENPY_TL_RU);
                let mut map = read_json_map_for_update(&rp)?;
                map.insert(orig.clone(), trimmed_new.clone());
                write_json_atomic(&rp, &map)?;
                let _ = crate::translate::renpy::edits::remove_at_entries_for_text(
                    &g.join(crate::translate::renpy::edits::RENPY_TL_AT),
                    &orig,
                );
            }
        }
        crate::translate::GameEngine::Godot { root, .. } => {
            for name in [RENPY_TL_RU, GODOT_TL_MINE] {
                let rp = crate::translate::godot::work_dir(&root).join(name);
                let mut map = read_json_map_for_update(&rp)?;
                map.insert(orig.clone(), trimmed_new.clone());
                write_json_atomic(&rp, &map)?;
            }
        }
        crate::translate::GameEngine::Unity { root, .. } => {
            crate::translate::unity::unity_edit_translation(&root, &orig, &trimmed_new)?;
        }
        crate::translate::GameEngine::Unreal { paks_dir, game_dir, .. } => {
            let ru_path = crate::translate::unreal::unreal_ru_path(&paks_dir);
            let mut merged = read_json_map_for_update(&ru_path)?;
            if merged.is_empty() {
                merged = tm_path(&app).as_deref().map(read_json_map).unwrap_or_default();
                for (k, v) in load_overrides(&app) {
                    merged.insert(k, v);
                }
            }
            merged.insert(orig, trimmed_new);
            write_json_atomic(&ru_path, &merged)?;
            let enable = !crate::translate::unreal::unreal_switched_off(&paks_dir);
            crate::translate::unreal::extract_unreal_texts(&paks_dir, &game_dir)
                .and_then(|texts| {
                    let genders = unreal_speaker_genders(&texts, &game_dir);
                    let (ctx, _) = plain_contexts(&unreal_items(&texts, &genders), &genders.names, &crate::translate::renpy::voice::load_game_voices(&game_dir));
                    let adjust = |o: &str, r: &str, w: &str| unreal_adjust_gender(&genders, &ctx, o, r, w);
                    crate::translate::unreal::write_unreal_patch(&paks_dir, &texts, &merged, &adjust, enable)
                })
                .map_err(|e| format!("Правка запомнена, но в игру не записана. {e}"))?;
        }
    }
    Ok(())
}

#[allow(clippy::too_many_arguments)]
const LONE_ACTIONS: &[(&str, &str, &str)] = &[
    ("yawn", "зевнул", "зевнула"), ("yawm", "зевнул", "зевнула"), ("yawnm", "зевнул", "зевнула"), ("yawmn", "зевнул", "зевнула"), ("stare", "уставился", "уставилась"),
    ("lick", "лизнул", "лизнула"), ("sniff", "принюхался", "принюхалась"), ("snif", "принюхался", "принюхалась"),
    ("sob", "всхлипнул", "всхлипнула"), ("gasp", "ахнул", "ахнула"),
];
const LONE_ODD: &[(&str, &str)] = &[("ghg", "гхг"), ("glup", "глоть"), ("zip", "вжик"), ("ahemn", "кхм")];
const LONE_SOUNDS: &[(&str, &str)] = &[("slurp", "хлюп"), ("sniff", "шмыг"), ("gasp", "ах"), ("bark", "гав"), ("lick", "лизь"), ("hump", "хмф")];
const LONE_ORDERS: &[(&str, &str)] = &[
    ("relax", "расслабься"), ("speak", "говори"), ("talk", "говори"), ("watch", "гляди"), ("look", "гляди"), ("listen", "слушай"), ("stop", "прекрати"),
    ("wake up", "проснись"), ("get up", "вставай"), ("stand up", "встань"), ("sit", "садись"), ("sit down", "садись"), ("calm down", "успокойся"),
    ("hurry", "поторопись"), ("hurry up", "поторопись"), ("run", "беги"), ("wait", "подожди"), ("rest", "отдохни"), ("eat", "ешь"), ("drink", "пей"),
    ("fight", "дерись"), ("train", "тренируйся"), ("dodge", "уворачивайся"), ("explain", "объясни"), ("leave", "уходи"), ("breathe", "дыши"),
    ("smile", "улыбнись"), ("focus", "сосредоточься"), ("continue", "продолжай"), ("cum", "кончай"), ("strip", "раздевайся"), ("kneel", "на колени"),
];

fn fix_lone_verb_ru(orig: &str, kind: &str, text: &str, gender: char) -> String {
    let en = crate::translate::renpy::gender::strip_tags(orig);
    let en = en.trim();
    let en_core = en.trim_matches(|c: char| !c.is_alphabetic());
    let mut word = String::new();
    let chars: Vec<char> = en_core.to_ascii_lowercase().chars().collect();
    let mut i = 0;
    while i < chars.len() {
        let run = chars[i..].iter().take_while(|&&c| c == chars[i]).count();
        word.extend(std::iter::repeat_n(chars[i], if run >= 3 { 1 } else { run }));
        i += run;
    }
    let ru = crate::translate::renpy::gender::strip_tags(text);
    let ru = ru.trim_matches(|c: char| !c.is_alphabetic()).to_string();
    if word.is_empty() || ru.is_empty() || ru.split_whitespace().count() > 2 {
        return text.to_string();
    }
    let low_ru = ru.to_lowercase();
    let infinitive = ["ть", "ться", "чь"].iter().any(|e| low_ru.ends_with(e));
    let starred = en.ends_with('*');
    let question = en.ends_with('?');
    let fragment = en.starts_with('-') || en.ends_with(['-', '—']);
    let find = |list: &[(&str, &'static str)]| list.iter().find(|p| p.0 == word).map(|p| p.1);
    let mut squeezed: Vec<char> = word.chars().collect();
    squeezed.dedup();
    let squeezed: String = squeezed.into_iter().collect();
    let action = LONE_ACTIONS.iter().find(|a| (a.0 == word || a.0.starts_with("yaw") && a.0 == squeezed) && (starred || a.0.starts_with("yaw") || a.0 == "stare")).map(|a| if gender == 'F' { a.2 } else { a.1 });
    let new = if kind == "menu" || kind == "ui" {
        (word == "peep" && infinitive).then_some("подглядеть")
    } else if action.is_some() && !question {
        action
    } else if starred && find(LONE_ODD).is_some() {
        find(LONE_ODD)
    } else if !infinitive {
        None
    } else if let Some(sound) = find(LONE_SOUNDS) {
        Some(sound)
    } else if kind == "narr" {
        find(&[("win", "победа"), ("lose", "поражение"), ("draw", "ничья")])
    } else if question {
        find(&[("miss", "мисс"), ("treat", "угощение")])
    } else if kind == "say" && !fragment && en.starts_with(char::is_uppercase) {
        find(LONE_ORDERS)
    } else {
        None
    };
    match new {
        Some(new) => text.replacen(&ru, &match_case(en_core, new), 1),
        None => text.to_string(),
    }
}

const MASTER_FORMS: &[(&str, &str)] = &[
    ("господин", "мастер"), ("господина", "мастера"), ("господину", "мастеру"), ("господином", "мастером"), ("господине", "мастере"),
    ("владелец", "мастер"), ("владельца", "мастера"), ("владельцу", "мастеру"), ("владельцем", "мастером"), ("владельце", "мастере"),
    ("хозяин", "мастер"), ("хозяина", "мастера"), ("хозяину", "мастеру"), ("хозяином", "мастером"), ("хозяине", "мастере"),
    ("учитель", "мастер"), ("учителя", "мастера"), ("учителю", "мастеру"), ("учителем", "мастером"), ("учителе", "мастере"),
    ("повелитель", "мастер"), ("повелителя", "мастера"), ("повелителю", "мастеру"), ("повелителем", "мастером"), ("повелителе", "мастере"),
];

fn keep_master_title_ru(orig: &str, text: &str) -> String {
    let words: Vec<String> = orig
        .split(|c: char| !(c.is_ascii_alphabetic() || c == '\''))
        .map(|w| {
            let mut c: Vec<char> = w.chars().collect();
            if c.windows(3).any(|r| r[0] == r[1] && r[1] == r[2]) {
                c.dedup();
            }
            c.into_iter().collect()
        })
        .collect();
    if !words.iter().any(|w| w == "Master" || w == "Master's")
        || words.iter().any(|w| matches!(w.to_ascii_lowercase().as_str(), "owner" | "teacher" | "lord" | "host" | "sir"))
    {
        return text.to_string();
    }
    crate::translate::renpy::gender::split(text)
        .into_iter()
        .map(|(tok, _)| {
            let low = tok.to_lowercase();
            let tail = low.rsplit('-').next().unwrap_or_default();
            match MASTER_FORMS.iter().find(|f| f.0 == tail) {
                Some(f) => {
                    let head = &tok[..tok.len() - tail.len()];
                    let word = match_case(&tok[head.len()..], f.1);
                    if head.chars().count() == 2 && head.ends_with('-') {
                        let letter: String = word.chars().take(1).collect();
                        let upper = head.starts_with(char::is_uppercase);
                        format!("{}-{}", if upper { letter.to_uppercase() } else { letter.to_lowercase() }, word.to_lowercase())
                    } else {
                        format!("{head}{word}")
                    }
                }
                None => tok,
            }
        })
        .collect()
}

fn space_cut_dashes(text: &str) -> String {
    let chars: Vec<char> = text.chars().collect();
    let mut out = String::with_capacity(text.len() + 8);
    let mut idx = 0;
    while idx < chars.len() {
        if chars[idx] == '-' && idx > 0 && is_cyrillic_char(chars[idx - 1]) && chars.get(idx + 1) == Some(&' ') && chars.get(idx + 2).is_some() {
            out.push_str(" — ");
            idx += 2;
            continue;
        }
        out.push(chars[idx]);
        idx += 1;
    }
    out
}

fn shrink_grown_ru(orig: &str, text: &str) -> String {
    let mut out = text.to_string();
    while out.contains("останавливайся, ещё, ещё") {
        out = out.replace("останавливайся, ещё, ещё", "останавливайся, ещё");
    }
    let same = |a: char, b: char| a.to_lowercase().eq(b.to_lowercase());
    let grown = |c: &[char]| {
        c.len() >= 7 && c[0].is_alphabetic() && !"аеёиоуыэюяaeiouy".contains(c[0].to_ascii_lowercase()) && [1, 3, 5].iter().all(|&k| c[k] == '-' && same(c[k + 1], c[0]))
    };
    if orig.chars().collect::<Vec<_>>().windows(5).any(|c| c[0].is_alphabetic() && c[1] == '-' && c[3] == '-' && same(c[2], c[0]) && same(c[4], c[0])) {
        return out;
    }
    let mut chars: Vec<char> = out.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        if grown(&chars[i..]) {
            while i + 4 < chars.len() && chars[i + 3] == '-' && same(chars[i + 2], chars[i]) && same(chars[i + 4], chars[i]) {
                chars.drain(i + 2..i + 4);
            }
        }
        i += 1;
    }
    chars.into_iter().collect()
}

const MUFFLE: &[&str] = &["nm", "mn", "gm", "mg", "ghn"];

fn clean_word(form: &str, garbled: &str) -> Option<String> {
    let mut single: Vec<char> = form.chars().collect();
    single.dedup();
    let squeezed = [Some(form.to_string()), collapse_runs(form, 2), collapse_runs(form, 1), Some(single.into_iter().collect())];
    if squeezed.iter().flatten().any(|w| names_dict().contains_key(w.as_str())) {
        return None;
    }
    squeezed
        .into_iter()
        .flatten()
        .find(|w| {
            w != garbled
                && !["aa", "uu", "ii", "yy", "hh"].iter().any(|d| w.contains(d))
                && (w == "up" || (w.len() >= 4 || matches!(w.as_str(), "you" | "now" | "all" | "cum")) && base_dict().contains_key(w.as_str()))
        })
}

struct Garbled {
    clean: String,
    lisped: bool,
    hum: String,
}

fn degarble(low: &str) -> Option<Garbled> {
    if low.len() < 4 || !low.is_ascii() || base_dict().contains_key(low) || names_dict().contains_key(low) || mumble(low.trim_start_matches(['w', 'y'])).is_some() {
        return None;
    }
    let plain = |clean: String| Garbled { clean, lisped: false, hum: String::new() };
    let lisped = |clean: String| Garbled { clean, lisped: true, hum: String::new() };
    if let Some(word) = clean_word(low, low) {
        return Some(plain(word));
    }
    let particle = (3..low.len() - 1)
        .filter(|&cut| low[cut..].chars().all(|c| HUM.contains(c)) && MUFFLE.iter().any(|m| low[cut..].contains(m)))
        .any(|cut| clean_word(&low[..cut], low).as_deref() == Some("up"));
    if particle {
        return Some(plain("up".to_string()));
    }
    let hummed = (3..low.len() - 1)
        .filter(|&cut| {
            let tail = &low[cut..];
            tail.chars().all(|c| HUM.contains(c)) && (tail.contains('m') || tail.starts_with("hn") || tail.starts_with("gn"))
        })
        .find_map(|cut| clean_word(&low[..cut], low).map(|clean| Garbled { clean, lisped: false, hum: low[cut..].to_string() }));
    if hummed.is_some() {
        return hummed;
    }
    let mut stems: Vec<String> = vec![low.to_string()];
    for extra in ["gg", "nm", "mn", "g"] {
        if let Some(at) = low.get(1..low.len() - 1).and_then(|inner| inner.find(extra)) {
            stems.push(format!("{}{}", &low[..at + 1], &low[at + 1 + extra.len()..]));
        }
    }
    if let Some(word) = stems.iter().skip(1).find_map(|stem| clean_word(stem, low)) {
        return Some(lisped(word));
    }
    stems.iter().filter(|stem| stem.contains('w')).find_map(|stem| {
        let mut single: Vec<char> = stem.chars().collect();
        single.dedup();
        let single: String = single.into_iter().collect();
        clean_word(&single.replace('w', "rr"), low).map(lisped)
    })
}

fn clean_word_ru(word: &str) -> Option<String> {
    let fixed = match word {
        "master" => "мастер",
        "mistress" => "госпожа",
        "sorry" => "прости",
        "come" => "давай",
        "mast" => "мастер",
        "wait" => "подожди",
        _ => return sound_word(word).or_else(|| base_dict().get(word).map(|ru| ru.to_string())),
    };
    Some(fixed.to_string())
}

fn spelled_in_cyrillic(en: &str, ru: &str) -> bool {
    let skeleton = |letters: Vec<char>| {
        let mut out: Vec<char> = letters.into_iter().filter(|c| "бвгдзклмнпрстф".contains(*c)).collect();
        out.dedup();
        out
    };
    let en_letters = en
        .chars()
        .filter_map(|c| "bcdfgklmnprstvwz".find(c).and_then(|i| "бкдфгклмнпрстввз".chars().nth(i)))
        .collect();
    let want = skeleton(en_letters);
    let first = en.chars().next().zip(ru.chars().next()).is_some_and(|(e, r)| sounds_alike(e, r));
    first && want.len() >= 2 && skeleton(ru.to_lowercase().chars().collect()) == want
}

fn half_said(word: &str, hum: &str) -> String {
    let vowels: Vec<usize> = word.char_indices().filter(|(_, c)| "аеёиоуыэюя".contains(*c)).map(|(i, c)| i + c.len_utf8()).collect();
    let head = vowels.get(1).map_or(word, |&end| &word[..end]);
    let end = if hum.contains(['g', 'h']) { "мх" } else { "мм" };
    format!("{head}{end}")
}

fn muffle_ru(word: &str) -> String {
    word.chars()
        .map(|c| match c {
            'р' => 'г',
            'Р' => 'Г',
            'с' => 'ф',
            'С' => 'Ф',
            other => other,
        })
        .collect()
}

fn single_letters(word: &str) -> String {
    let mut letters: Vec<char> = word.chars().collect();
    letters.dedup();
    letters.into_iter().collect()
}

fn fix_garbled_words_ru(orig: &str, text: &str, game_genders: &HashMap<String, char>) -> String {
    let plain = crate::translate::renpy::gender::strip_tags(orig).to_ascii_lowercase();
    let found: Vec<(String, Garbled)> = plain
        .split_inclusive(|c: char| !c.is_ascii_alphabetic())
        .filter(|piece| !piece.ends_with(['-', '—']))
        .map(|piece| piece.trim_end_matches(|c: char| !c.is_ascii_alphabetic()))
        .filter_map(|w| degarble(w).map(|garbled| (w.to_string(), garbled)))
        .filter(|(_, garbled)| !game_genders.contains_key(garbled.clean.as_str()))
        .collect();
    if found.is_empty() {
        return text.to_string();
    }
    let gag = found.iter().any(|f| f.1.lisped);
    let mut toks: Vec<String> = crate::translate::renpy::gender::split(text).into_iter().map(|t| t.0).collect();
    for i in 0..toks.len() {
        let tail = toks[i].rsplit('-').next().unwrap_or_default().to_string();
        let low = tail.to_lowercase();
        if low.is_empty() {
            continue;
        }
        let hit = found.iter().find(|(word, garbled)| {
            let (clean, gagged) = (&garbled.clean, &garbled.lisped);
            low == *word
                || (low.chars().all(is_cyrillic_char) && spelled_in_cyrillic(word, &low) && (gag || !garbled.hum.is_empty() || clean_word_ru(clean).is_none_or(|ru| single_letters(&ru) != single_letters(&low))))
                || (*gagged && (clean_word_ru(clean).as_deref() == Some(low.as_str()) || base_dict().get(clean.as_str()) == Some(&low.as_str())))
        });
        let Some((_, garbled)) = hit else { continue };
        let clean = &garbled.clean;
        if clean == "up" {
            toks[i].clear();
            if i > 0 && toks[i - 1].trim().is_empty() {
                toks[i - 1].clear();
            }
            continue;
        }
        let Some(ru) = clean_word_ru(clean) else { continue };
        let ru = if gag && garbled.hum.is_empty() { muffle_ru(&ru) } else { ru };
        let ru = if garbled.hum.is_empty() { ru } else { half_said(&ru, &garbled.hum) };
        let word = match_case(&tail, &ru);
        let head = &toks[i][..toks[i].len() - tail.len()];
        let same_start = word.to_lowercase().chars().next() == low.chars().next();
        toks[i] = if head.is_empty() || same_start {
            format!("{head}{word}")
        } else {
            let letter: String = word.chars().take(1).collect();
            let shouted = tail.len() > 1 && !tail.chars().any(char::is_lowercase);
            format!("{}-{}", letter.to_uppercase(), if shouted { word.to_uppercase() } else { word.to_lowercase() })
        };
    }
    toks.concat()
}

const LONE_WRONG: &[(&str, &str, &str)] = &[
    ("anyone", "любой", "кто-нибудь"), ("anything", "что-либо", "что угодно"), ("training", "обучение", "тренировка"),
    ("honest", "честный", "честно"), ("undestood", "непонятно", "понятно"), ("close", "закрыто", "близко"),
    ("sake", "ради", "саке"), ("released", "выпущенный", "освободить"), ("seeya", "сия", "увидимся"),
    ("ute", "тьфу", "уту"), ("scare", "пугать", "напугать"), ("scared", "испуганный", "страшно"),
    ("bites", "укусы", "кусает"), ("create", "создавать", "создать"), ("impossible", "невозможный", "невозможно"),
    ("annoying", "раздражающий", "бесит"), ("fault", "неисправность", "вина"), ("ask", "просить", "спрашивать"),
    ("same", "жиза", "я тоже"), ("tissues", "ткани", "салфетки"), ("mentalizing", "ментализация", "настраиваюсь"),
    ("practice", "упражняться", "тренировка"), ("finished", "законченный", "кончено"), ("stoop", "наклониться", "хватит"),
    ("good", "хороший", "хорошо"), ("holy", "святой", "ничего себе"), ("normal", "нормальный", "нормально"),
    ("pop", "поп", "хлоп"), ("huff", "раздражение", "пф"), ("fuc", "фук", "бля"), ("everyone", "каждый", "все"),
    ("harder", "сложнее", "сильнее"), ("harder", "тяжелее", "сильнее"), ("draw", "рисовать", "ничья"), ("lose", "терять", "поражение"),
];

fn fix_lone_word_ru(orig: &str, text: &str) -> String {
    let en = crate::translate::renpy::gender::strip_tags(orig);
    let word = en.trim_matches(|c: char| !c.is_alphabetic()).to_ascii_lowercase();
    if !LONE_WRONG.iter().any(|e| e.0 == word) {
        return text.to_string();
    }
    crate::translate::renpy::gender::split(text)
        .into_iter()
        .map(|(tok, _)| {
            let core = tok.trim_matches('-');
            match LONE_WRONG.iter().find(|e| e.0 == word && core.to_lowercase() == e.1) {
                Some(entry) => tok.replacen(core, &match_case(core, entry.2), 1),
                None => tok,
            }
        })
        .collect()
}

fn fix_sense_ru(orig: &str, text: &str) -> String {
    let en = crate::translate::renpy::gender::strip_tags(orig).to_ascii_lowercase().replace('\u{2019}', "'");
    let words: Vec<&str> = en.split(|c: char| !(c.is_ascii_alphabetic() || c == '\'')).filter(|w| !w.is_empty()).collect();
    let has = |list: &[&str]| words.iter().any(|w| list.contains(w));
    let phrase = |a: &[&str], b: &str| words.windows(2).any(|w| a.contains(&w[0]) && w[1] == b);
    let mut swaps: Vec<(&str, &str)> = Vec::new();
    if phrase(&["the", "your", "my", "his"], "tip")
        && !has(&["waiter", "waitress", "bill", "check", "dollar", "dollars", "bucks", "money", "cash", "table", "restaurant", "generous", "service", "tips", "iceberg"])
    {
        swaps.extend([
            ("подсказка", "кончик"), ("чаевые", "кончик"), ("наконечник", "кончик"), ("кончик вошла", "кончик вошёл"),
            ("кончик могут", "кончик может"), ("кончик не вошли", "кончик не вошёл"), ("просто совет", "только кончик"),
        ]);
    }
    if has(&["move", "moves", "moving", "moved"]) && !has(&["in", "to", "into", "house", "town", "city", "here", "since", "apartment", "abroad", "flat", "home", "country", "neighborhood"]) {
        swaps.extend([
            ("переехал", "пошевелился"), ("переехала", "пошевелилась"), ("переезжает", "двигается"), ("переезжаешь", "двигаешься"),
            ("переезжай", "двигайся"), ("переехать", "двигаться"), ("переезжаю", "двигаюсь"),
        ]);
    }
    if has(&["cum", "cumming", "fall"]) && has(&["going", "about", "gonna"]) {
        swaps.extend([
            ("когда собираешься кончить", "когда вот-вот кончишь"), ("когда ты собираешься кончить", "когда ты вот-вот кончишь"),
            ("уже собираешься кончить", "уже вот-вот кончишь"),
            ("собираюсь кончить", "сейчас кончу"), ("собираешься кончить", "сейчас кончишь"), ("собирается кончить", "сейчас кончит"),
            ("собираемся кончить", "сейчас кончим"), ("собираюсь упасть", "сейчас упаду"), ("собираешься упасть", "сейчас упадёшь"),
            ("собирается упасть", "сейчас упадёт"), ("собираемся упасть", "сейчас упадём"),
        ]);
    }
    if words.windows(3).any(|w| matches!(w[0], "that's" | "it's" | "is") && w[1] == "an" && w[2] == "order") {
        swaps.push(("заказ", "приказ"));
    }
    let lone_harder = en.split(['.', '!', '?', ',', '~', '…']).any(|part| {
        let said: Vec<&str> = part.split(|c: char| !c.is_ascii_alphabetic()).filter(|w| w.len() > 1 && mumble(w).is_none()).collect();
        said == ["harder"]
    });
    if lone_harder {
        swaps.extend([("сложнее", "сильнее"), ("тяжелее", "сильнее"), ("труднее", "сильнее")]);
    }
    if has(&["miss", "missed"]) {
        swaps.extend([("скучалась по", "скучала по"), ("скучался по", "скучал по")]);
    }
    if has(&["owe"]) {
        swaps.extend([("не нужно ничего мне должен", "не нужно мне ничего задолжать"), ("не нужно ничего мне должна", "не нужно мне ничего задолжать")]);
    }
    if phrase(&["your", "my", "his", "hard", "throbbing", "erect", "stiff", "swollen", "aching"], "member")
        && !has(&["team", "club", "band", "family", "crew", "gang", "party", "staff", "group", "guild", "council", "fraternity"])
    {
        swaps.extend([("участник", "член"), ("участника", "члена"), ("участнику", "члену"), ("участником", "членом"), ("участнике", "члене")]);
    }
    if phrase(&["date"], "score") {
        swaps.extend([("оценку даты", "оценку свидания"), ("оценка даты", "оценка свидания"), ("оценки даты", "оценки свидания")]);
    }
    if words == ["end", "date"] {
        swaps.extend([("дата окончания", "закончить свидание"), ("конечная дата", "закончить свидание")]);
    }
    if has(&["anthro", "anthros"]) {
        swaps.extend([("антросами", "антро"), ("антросов", "антро"), ("антросам", "антро"), ("антросах", "антро"), ("антросы", "антро"), ("антрос", "антро")]);
    }
    if phrase(&["cheers"], "to") {
        swaps.extend([("привет", "за"), ("ура", "за")]);
    } else if words == ["cheers"] {
        swaps.extend([("привет", "ваше здоровье"), ("аплодисменты", "ваше здоровье")]);
    }
    let mut out = text.to_string();
    for (bad, good) in swaps {
        let mut from = 0;
        loop {
            let low = out.to_lowercase();
            if low.len() != out.len() {
                break;
            }
            let Some(at) = low.get(from..).and_then(|rest| rest.find(bad)).map(|i| i + from) else { break };
            let end = at + bad.len();
            let glued = out[..at].ends_with(char::is_alphabetic) || out[end..].starts_with(char::is_alphabetic);
            if glued {
                from = end;
                continue;
            }
            let new = match_case(&out[at..end], good);
            out.replace_range(at..end, &new);
            from = at + new.len();
        }
    }
    let low = en_lower(orig);
    if low.contains(" by ") && !low.contains("times") && !low.contains("factor") {
        for n in low.split(" by ").skip(1).map(|p| p.chars().take_while(char::is_ascii_digit).collect::<String>()).filter(|n| !n.is_empty()) {
            for tail in [" раза", " раз"] {
                out = out.replace(&format!(" в {n}{tail}"), &format!(" на {n}"));
            }
        }
    }
    if crate::translate::renpy::address::is_called(&low, "kids") {
        for (from, to) in [(", дети", ", ребята"), ("Дети,", "Ребята,"), ("Дети!", "Ребята!")] {
            for end in [",", ".", "!", "?", "…"] {
                let (from, to) = if from.starts_with(',') { (format!("{from}{end}"), format!("{to}{end}")) } else { (from.to_string(), to.to_string()) };
                out = out.replace(&from, &to);
            }
        }
    }
    drop_twins_ru(&words, out)
}

fn fix_dollars_ru(orig: &str, text: &str, label: bool) -> String {
    if !orig.contains('$') || orig.contains("USD") {
        return text.to_string();
    }
    let mut out = text.to_string();
    for part in orig.split('$').skip(1) {
        let sum: &str = if part.starts_with('[') {
            part.find(']').map_or("", |end| &part[..=end])
        } else {
            part.split(|c: char| !c.is_ascii_digit()).next().unwrap_or("")
        };
        if sum.is_empty() {
            continue;
        }
        let names = [" долларов США", " доллара США", " доллар США", " долларах США", " долларами США"];
        for name in names {
            let long = format!("{sum}{name}");
            if out.contains(&long) {
                let put = if label || sum.starts_with('[') || orig.contains(&format!("(${sum})")) { format!("${sum}") } else { format!("{sum}{}", name.trim_end_matches(" США")) };
                out = out.replace(&long, &put);
            }
        }
        if label && !out.contains(&format!("${sum}")) {
            for tail in ["$", " $", " долларов", " доллара", " доллар"] {
                let long = format!("{sum}{tail}");
                if out.contains(&long) {
                    out = out.replacen(&long, &format!("${sum}"), 1);
                    break;
                }
            }
        }
    }
    out
}

fn game_label(s: &str) -> Option<String> {
    if let Some(hit) = builtin_ui_lookup(s).or_else(|| game_ui_lookup(s)) {
        return Some(hit.to_string());
    }
    let inner = s.strip_prefix("{b}").and_then(|r| r.strip_suffix("{/b}"))?;
    let hit = builtin_ui_lookup(inner).or_else(|| game_ui_lookup(inner))?;
    Some(format!("{{b}}{hit}{{/b}}"))
}

fn drop_twins_ru(en: &[&str], text: String) -> String {
    if en.windows(2).any(|w| w[0] == w[1]) {
        return text;
    }
    let words: Vec<&str> = text.split(' ').collect();
    let twin = |i: usize| i > 0 && words[i - 1].chars().count() > 4 && words[i - 1].chars().all(char::is_alphabetic) && words[i].trim_end_matches(['.', ',', '!', '?', '…', '~']).to_lowercase() == words[i - 1].to_lowercase();
    if !(1..words.len()).any(twin) {
        return text;
    }
    let mut out: Vec<String> = Vec::with_capacity(words.len());
    for i in 0..words.len() {
        if twin(i) {
            let tail: String = words[i].chars().skip(words[i - 1].chars().count()).collect();
            if let Some(last) = out.last_mut() {
                last.push_str(&tail);
            }
        } else {
            out.push(words[i].to_string());
        }
    }
    out.join(" ")
}

fn fix_titled_name_ru(text: &str) -> String {
    if !text.contains("Мисс ") && !text.contains("Леди ") {
        return text.to_string();
    }
    let mut toks = crate::translate::renpy::gender::split(text);
    let words: Vec<usize> = (0..toks.len()).filter(|&i| toks[i].1 == crate::translate::renpy::gender::Kind::Word).collect();
    for n in 1..words.len() {
        let title = toks[words[n]].0.clone();
        if !matches!(title.as_str(), "Мисс" | "Леди") || toks[words[n - 1] + 1..words[n]].iter().any(|t| !t.0.trim().is_empty()) {
            continue;
        }
        let prep = toks[words[n - 1]].0.to_lowercase();
        let case = match prep.as_str() {
            "у" | "без" | "для" | "из-за" | "от" | "до" => 0,
            "к" | "ко" | "о" | "об" => 1,
            "с" | "со" => 2,
            _ => continue,
        };
        let Some(&at) = words.get(n + 1) else { continue };
        let name = toks[at].0.clone();
        let Some(stem) = name.strip_suffix('а') else { continue };
        let soft = stem.ends_with(['г', 'к', 'х', 'ж', 'ч', 'ш', 'щ']);
        let end = match case {
            0 if soft => "и",
            0 => "ы",
            1 => "е",
            _ => "ой",
        };
        toks[at].0 = format!("{stem}{end}");
    }
    toks.into_iter().map(|t| t.0).collect()
}

fn unify_name_spelling_ru(orig: &str, text: &str, game_genders: &HashMap<String, char>) -> String {
    let fold = |s: &str| s.to_lowercase().replace('э', "е").replace('ё', "йо");
    let names: Vec<&str> = orig
        .split(|c: char| !c.is_ascii_alphabetic())
        .filter(|w| w.len() > 2 && w.starts_with(|c: char| c.is_ascii_uppercase()) && game_genders.contains_key(&w.to_ascii_lowercase()))
        .filter_map(|w| names_dict().get(w).map(|v| v.0))
        .collect();
    if names.is_empty() {
        return text.to_string();
    }
    crate::translate::renpy::gender::split(text)
        .into_iter()
        .map(|(tok, _)| {
            if !tok.starts_with(char::is_uppercase) {
                return tok;
            }
            let low = fold(&tok);
            match names.iter().find(|n| !tok.starts_with(**n) && low == fold(n)) {
                Some(name) => (*name).to_string(),
                None => tok,
            }
        })
        .collect()
}

fn fix_who_moo_ru(orig: &str, text: &str) -> String {
    let squash = |s: &str| crate::translate::renpy::gender::strip_tags(s).split_whitespace().collect::<Vec<_>>().join(" ");
    let en = squash(orig);
    let words: Vec<String> = en.split(|c: char| !c.is_ascii_alphabetic()).map(str::to_ascii_lowercase).collect();
    let who = words.iter().any(|w| w == "who");
    let mooh = words.iter().any(|w| w.starts_with("moo"));
    if !who && !mooh {
        return text.to_string();
    }
    crate::translate::renpy::gender::split(text)
        .into_iter()
        .map(|(tok, _)| match tok.trim_matches('-') {
            "ВОЗ" if who => tok.replacen("ВОЗ", "Кто", 1),
            "Мух" if mooh => tok.replacen("Мух", "Му-у", 1),
            _ => tok,
        })
        .collect()
}

fn tidy_commas_ru(orig: &str, text: &str) -> String {
    let en = crate::translate::renpy::gender::strip_tags(orig).split_whitespace().collect::<Vec<_>>().join(" ");
    if en.contains(" ,") || en.contains(",,") {
        return text.to_string();
    }
    let mut out: Vec<char> = Vec::with_capacity(text.len());
    let mut seen: Option<(usize, char)> = None;
    let (mut in_tag, mut gap, mut skip_space) = (false, false, false);
    for c in text.chars() {
        if in_tag || c == '{' {
            in_tag = c != '}';
            out.push(c);
            continue;
        }
        if c.is_whitespace() {
            if !std::mem::take(&mut skip_space) || c != ' ' {
                gap = true;
                out.push(c);
            }
            continue;
        }
        skip_space = false;
        if c == ',' {
            if let Some((end, last)) = seen {
                if gap || last == ',' {
                    skip_space = gap;
                    if !",.!?\u{2026}~\u{2014}:;".contains(last) {
                        out.insert(end, ',');
                        seen = Some((end + 1, ','));
                    }
                    continue;
                }
            }
        }
        out.push(c);
        seen = Some((out.len(), c));
        gap = false;
    }
    out.into_iter().collect()
}

fn fix_tag_gaps_ru(orig: &str, text: &str) -> String {
    let braces = |s| split_tags(s).into_iter().map(|(tag, piece): (bool, &str)| (tag && piece.starts_with('{'), piece)).collect::<Vec<_>>();
    let en = braces(orig);
    let ru = braces(text);
    let tags = |parts: &[(bool, &str)]| parts.iter().filter(|p| p.0).map(|p| p.1.to_string()).collect::<Vec<_>>();
    if !ru.iter().any(|p| p.0) || tags(&en) != tags(&ru) {
        return text.to_string();
    }
    let around = |parts: &[(bool, &str)]| {
        (0..parts.len())
            .filter(|&i| parts[i].0)
            .map(|i| {
                let before = i.checked_sub(1).is_some_and(|k| !parts[k].0 && parts[k].1.ends_with(' '));
                let after = parts.get(i + 1).is_some_and(|p| !p.0 && p.1.starts_with(' '));
                (before, after)
            })
            .collect::<Vec<_>>()
    };
    let (theirs, ours) = (around(&en), around(&ru));
    let mut out = String::with_capacity(text.len());
    let mut tag = 0;
    let mut cut_next = false;
    for (i, (is_tag, piece)) in ru.iter().enumerate() {
        if !is_tag {
            let piece = if std::mem::take(&mut cut_next) { piece.trim_start_matches(' ') } else { piece };
            let double_before = ru.get(i + 1).is_some_and(|p| p.0) && ours[tag] == (true, true) && theirs[tag] == (false, true);
            out.push_str(if double_before { piece.trim_end_matches(' ') } else { piece });
            continue;
        }
        cut_next = ours[tag] == (true, true) && theirs[tag] == (true, false);
        tag += 1;
        out.push_str(piece);
    }
    out
}

fn tidy_ru(orig: &str, text: &str) -> String {
    let low = orig.to_ascii_lowercase();
    let mut out = text.replace(", \u{42f} ", ", \u{44f} ").replace("; \u{42f} ", "; \u{44f} ");
    if low.contains("hiccup") {
        out = out.replace("Иккинг", "Ик").replace("иккинг", "ик");
    }
    if low.contains("snif") {
        out = out.replace("Сниф", "Шмыг").replace("сниф", "шмыг");
    }
    if low.contains("h-event") {
        out = out.replace("Ч-Событи", "H-событи").replace("Ч-событи", "H-событи");
    }
    if orig.contains("Iris") {
        out = out.replace("Айрис", "Ирис");
    }
    tidy_commas_ru(orig, &out)
}

fn drop_spelled_dont_ru(orig: &str, text: &str) -> String {
    if !orig.to_ascii_lowercase().replace('\u{2019}', "'").contains("oon't") {
        return text.to_string();
    }
    let mut toks: Vec<String> = crate::translate::renpy::gender::split(text).into_iter().map(|t| t.0).collect();
    for i in 0..toks.len() {
        let low = toks[i].to_lowercase();
        let mut last = low.rsplit('-').next().unwrap_or_default().chars();
        let spelled = last.next() == Some('д') && last.next_back() == Some('н') && {
            let middle = last.as_str();
            !middle.is_empty() && middle.chars().all(|c| c == 'о' || c == 'у')
        };
        let next = (i + 1..toks.len()).find(|&j| !toks[j].trim().is_empty());
        let Some(j) = next.filter(|&j| spelled && toks[j].to_lowercase() == "не") else { continue };
        let upper = toks[i].starts_with(char::is_uppercase);
        let stutter = low.contains('-');
        toks[j] = match (stutter, upper) {
            (true, true) => "Н-не".to_string(),
            (true, false) => "н-не".to_string(),
            (false, true) => "Не".to_string(),
            (false, false) => "не".to_string(),
        };
        for t in &mut toks[i..j] {
            t.clear();
        }
    }
    toks.concat()
}

const VOWELS: &str = "aou";
const HUM: &str = "hgnm";

fn translit(c: char) -> char {
    match c {
        'a' => 'а',
        'o' => 'о',
        'u' => 'у',
        'i' => 'и',
        'h' => 'х',
        'g' => 'г',
        'n' => 'н',
        'm' => 'м',
        other => other,
    }
}

fn translit_capped(letters: &[char]) -> String {
    let mut out: Vec<char> = Vec::with_capacity(letters.len());
    for &c in letters {
        let t = translit(c);
        if out.iter().rev().take_while(|&&p| p == t).count() < 3 {
            out.push(t);
        }
    }
    out.into_iter().collect()
}

fn mumble(low: &str) -> Option<String> {
    let b: Vec<char> = low.chars().collect();
    if b.len() < 3 || !b.iter().all(|&c| VOWELS.contains(c) || HUM.contains(c)) || b.iter().all(|&c| matches!(c, 'g' | 'h')) || base_dict().contains_key(low) {
        return None;
    }
    let hum = |c: char| HUM.contains(c);
    let lead = hum(b[0]) && hum(b[1]);
    let run = b.windows(3).any(|w| w.iter().all(|&c| hum(c)));
    let closed = ["hnm", "nm", "hmn", "mn", "gm", "hn", "nhm"]
        .iter()
        .any(|t| low.len() > t.len() && low.ends_with(t) && VOWELS.contains(b[b.len() - t.len() - 1]));
    if !(lead || run || closed) {
        return None;
    }
    let mut head = usize::from(matches!(b[0], 'h' | 'g') && VOWELS.contains(b[1]));
    while head < b.len() && VOWELS.contains(b[head]) {
        head += 1;
    }
    let rest = &b[head..];
    if head > 0 {
        let voiced = rest.iter().all(|&c| matches!(c, 'g' | 'h')) || rest.first() == Some(&'h') && rest.iter().all(|&c| matches!(c, 'h' | 'n'));
        let tail = if voiced { translit_capped(rest) } else if rest.is_empty() { String::new() } else { "мм".to_string() };
        return Some(format!("{}{tail}", translit_capped(&b[..head])));
    }
    if matches!(b[0], 'h' | 'n') && b.contains(&'n') && b.contains(&'g') && b.iter().all(|&c| matches!(c, 'h' | 'n' | 'g')) {
        return Some("хнгх".to_string());
    }
    let short = b.len() <= 3;
    Some(
        match b[0] {
            'h' if short => "хм",
            'h' => "хмм",
            'g' if short => "гм",
            'g' => "гмм",
            _ if b.contains(&'g') => "мнгх",
            _ if short => "мм",
            _ => "ммм",
        }
        .to_string(),
    )
}

fn scream(low: &str) -> Option<String> {
    let b: Vec<char> = low.chars().collect();
    if b.len() < 4 || base_dict().contains_key(low) {
        return None;
    }
    if b[0] == 'h' && low.contains("ii") && b.iter().all(|&c| "hiamng".contains(c)) {
        return Some(if b[1..].iter().all(|&c| c == 'i') { "иии".to_string() } else { translit_capped(&b) });
    }
    if matches!(b[0], 'a' | 'u') && low.contains("gh") && b.iter().all(|&c| "uagh".contains(c)) {
        return Some(translit_capped(&b));
    }
    None
}

fn sound_word(low: &str) -> Option<String> {
    let mut squeezed: Vec<char> = low.chars().collect();
    squeezed.dedup();
    let squeezed: String = squeezed.into_iter().collect();
    let fixed = match squeezed.as_str() {
        "yawn" if low != "yawn" => "уаах",
        "yawnm" => "уаахмм",
        "slurp" | "schlurp" | "lurp" => "хлюп",
        "gulp" | "glup" => "глоть",
        "cough" => "кхе",
        "cof" => "кх",
        "sob" => "всхлип",
        "snif" => "шмыг",
        "nom" => "ням",
        "hic" => "ик",
        "fufu" => "фуфу",
        s if s.replacen('w', "", 1).strip_prefix("yes").is_some_and(|tail| tail.contains(['m', 'n']) && tail.chars().all(|c| HUM.contains(c))) => "даамм",
        _ => {
            let hummed = low.len() >= 3 && low.chars().all(|c| c == 'l' || HUM.contains(c)) && (low.contains("nm") || low.contains("mn"));
            return mumble(low).or_else(|| scream(low)).or_else(|| hummed.then(|| "мм".to_string()));
        }
    };
    Some(fixed.to_string())
}

fn split_tags(s: &str) -> Vec<(bool, &str)> {
    let mut out = Vec::new();
    let mut from = 0;
    let mut open: Option<(usize, char)> = None;
    for (i, c) in s.char_indices() {
        match (open, c) {
            (None, '{' | '[') => {
                if i > from {
                    out.push((false, &s[from..i]));
                }
                open = Some((i, if c == '{' { '}' } else { ']' }));
            }
            (Some((at, close)), _) if c == close => {
                out.push((true, &s[at..i + 1]));
                from = i + 1;
                open = None;
            }
            _ => {}
        }
    }
    let rest = open.map_or(from, |(at, _)| at);
    if rest < s.len() {
        out.push((false, &s[rest..]));
    }
    out
}

fn words(s: &str) -> Vec<(usize, &str)> {
    let mut out = Vec::new();
    let mut start: Option<usize> = None;
    for (i, c) in s.char_indices() {
        match (start, c.is_alphabetic() || c == '\'') {
            (None, true) => start = Some(i),
            (Some(at), false) => {
                out.push((at, &s[at..i]));
                start = None;
            }
            _ => {}
        }
    }
    if let Some(at) = start {
        out.push((at, &s[at..]));
    }
    out
}

fn upper_first(word: &str) -> String {
    let mut it = word.chars();
    it.next().map(|c| c.to_uppercase().chain(it).collect()).unwrap_or_default()
}

fn cased(like: &str, word: &str) -> String {
    let letters: Vec<char> = like.chars().filter(|c| c.is_alphabetic()).collect();
    if letters.first().is_some_and(|c| c.is_uppercase()) {
        upper_first(word)
    } else {
        word.to_string()
    }
}

fn replace_words(piece: &str, picks: &[(usize, usize, String)]) -> String {
    let mut out = String::with_capacity(piece.len());
    let mut pos = 0;
    for (at, len, new) in picks {
        out.push_str(&piece[pos..*at]);
        out.push_str(new);
        pos = at + len;
    }
    out.push_str(&piece[pos..]);
    out
}

fn heard_in(en_low: &str, ru: &str) -> bool {
    let mut en: Vec<char> = en_low.chars().collect();
    en.dedup();
    let mut said: Vec<char> = ru.to_lowercase().chars().filter(|c| c.is_alphabetic() && !matches!(c, 'ь' | 'ъ')).collect();
    said.dedup();
    heard_from(&said, &en, false)
}

fn heard_from(said: &[char], en: &[char], missed: bool) -> bool {
    let Some((&c, rest)) = said.split_first() else {
        return true;
    };
    let from = match c {
        'а' => "a", 'б' => "b", 'в' => "vw", 'г' => "gh", 'д' => "d", 'е' => "eia", 'ё' => "oy", 'ж' => "jz", 'з' => "zs", 'и' => "iey", 'й' => "yi",
        'к' => "ckq", 'л' => "l", 'м' => "m", 'н' => "n", 'о' => "oa", 'п' => "p", 'р' => "r", 'с' => "sc", 'т' => "t", 'у' => "uow", 'ф' => "fp",
        'х' => "hk", 'ц' => "tsc", 'ч' => "c", 'ш' | 'щ' => "s", 'ы' => "yi", 'э' => "ea", 'ю' => "uyi", 'я' => "ayi", _ => "",
    };
    en.iter().enumerate().any(|(i, h)| from.contains(*h) && heard_from(rest, &en[i + 1..], missed)) || (!missed && "аеёиоуыэюя".contains(c) && heard_from(rest, en, true))
}

fn fix_noises(orig: &str, text: &str, game_genders: &HashMap<String, char>) -> String {
    let en: Vec<&str> = split_tags(orig).into_iter().filter(|p| !p.0 && p.1.chars().any(char::is_alphabetic)).map(|p| p.1).collect();
    let ru = split_tags(text);
    let spoken = ru.iter().filter(|p| !p.0 && p.1.chars().any(char::is_alphabetic)).count();
    let aligned = spoken == en.len();
    let mut leftovers: HashMap<String, String> = en
        .iter()
        .flat_map(|p| words(p))
        .filter_map(|(_, w)| {
            let low = w.to_ascii_lowercase();
            mumble(&low).map(|m| (low, m))
        })
        .flat_map(|(low, m)| [(low.chars().map(translit).collect::<String>(), m.clone()), (low, m)])
        .collect();
    if leftovers.values().any(|m| m == "ммм") && !leftovers.values().any(|m| m == "мм") {
        leftovers.insert("мм".to_string(), "ммм".to_string());
    }
    let mut at_piece = 0;
    let mut out = String::with_capacity(text.len());
    for (tag, piece) in ru {
        if tag || !piece.chars().any(char::is_alphabetic) {
            out.push_str(piece);
            continue;
        }
        let ours = words(piece);
        let theirs = if aligned && !en[at_piece].contains('*') { words(en[at_piece]) } else { Vec::new() };
        at_piece += 1;
        let moaned = aligned && en[at_piece - 1].contains('~');
        let noises: Vec<String> = theirs
            .iter()
            .enumerate()
            .filter_map(|(i, (_, w))| {
                let low = w.to_ascii_lowercase();
                sound_word(&low).or_else(|| {
                    let unknown = moaned && muffled_latin(w, game_genders) && degarble(&low).is_none() && !(5..=low.len()).any(|n| low.get(..n).is_some_and(is_in_base_dict_or_inflected));
                    let said = ours.get(i).filter(|_| unknown && ours.len() == theirs.len())?.1;
                    Some(if heard_in(&low, said) { leftovers.get(&said.to_lowercase()).cloned().unwrap_or_else(|| said.to_string()) } else { muffled_ru(&low) })
                })
            })
            .collect();
        let picks: Vec<(usize, usize, String)> = if !noises.is_empty() && noises.len() == theirs.len() && noises.len() == ours.len() {
            ours.iter().zip(&noises).map(|(&(at, w), n)| (at, w.len(), cased(w, n))).collect()
        } else {
            ours.iter().filter_map(|&(at, w)| leftovers.get(&w.to_lowercase()).map(|m| (at, w.len(), cased(w, m)))).collect()
        };
        out.push_str(&replace_words(piece, &picks));
    }
    out
}

fn stutter_heads(orig: &str) -> Vec<(String, String)> {
    let chars: Vec<char> = orig.chars().collect();
    let mut out = Vec::new();
    for i in 1..chars.len() {
        if chars[i] != '-' {
            continue;
        }
        for n in [1, 2] {
            if i < n || (i > n && chars[i - n - 1].is_ascii_alphabetic()) || !chars[i - n..i].iter().all(char::is_ascii_alphabetic) {
                continue;
            }
            let head: String = chars[i - n..i].iter().collect::<String>().to_ascii_lowercase();
            let word: String = chars[i + 1..].iter().skip_while(|&&c| c == '{' || c == '}' || c == 'w').take_while(|c| c.is_ascii_alphabetic()).collect();
            let chained = chars.get(i + 1 + word.len()) == Some(&'-') && chars.get(i + 2 + word.len()).is_some_and(|c| c.is_alphabetic());
            if !chained && word.len() >= n && word.to_ascii_lowercase().starts_with(&head) {
                out.push((head, word));
            }
        }
    }
    out
}

fn sounds_alike(en: char, ru: char) -> bool {
    let ru = ru.to_lowercase().next().unwrap_or(ru);
    let found = match en.to_ascii_lowercase() {
        'a' => "аэя",
        'b' => "б",
        'c' => "ксцч",
        'd' => "д",
        'e' => "эеи",
        'f' => "ф",
        'g' => "гд",
        'h' => "хгэа",
        'i' => "иа",
        'j' => "джяй",
        'k' => "к",
        'l' => "л",
        'm' => "м",
        'n' => "н",
        'o' => "о",
        'p' => "пф",
        'r' => "р",
        's' => "сш",
        't' => "тс",
        'u' => "ую",
        'v' => "в",
        'w' => "ув",
        'y' => "яюйе",
        'z' => "з",
        _ => "",
    };
    found.contains(ru)
}

fn is_name(en_word: &str, ru_word: &str, game_genders: &HashMap<String, char>) -> bool {
    let (Some(a), Some(b)) = (en_word.chars().next(), ru_word.chars().next()) else { return false };
    if !a.is_ascii_uppercase() || !sounds_alike(a, b) {
        return false;
    }
    if en_word.len() > 2 && game_genders.contains_key(&en_word.to_ascii_lowercase()) {
        return true;
    }
    let ru = upper_first(&ru_word.to_lowercase());
    names_dict().get(upper_first(&en_word.to_ascii_lowercase()).as_str()).is_some_and(|v| v.0 == ru)
}

fn same_letter(a: char, b: char) -> bool {
    let fold = |c: char| c.to_lowercase().next().map(|c| if c == 'ё' { 'е' } else { c });
    fold(a) == fold(b)
}

fn fix_stutter_letters(orig: &str, text: &str, game_genders: &HashMap<String, char>) -> String {
    let stutters = stutter_heads(orig);
    if stutters.is_empty() {
        return text.to_string();
    }
    let mut chars: Vec<char> = text.chars().collect();
    let mut at = 1;
    let mut seen = 0;
    while at < chars.len() {
        let i = at;
        at += 1;
        if chars[i] != '-' {
            continue;
        }
        let latin = chars[i - 1].is_ascii_alphabetic();
        let width = if latin && i >= 2 && chars[i - 2].is_ascii_alphabetic() { 2 } else { 1 };
        if i < width || !chars[i - 1].is_alphabetic() || (i > width && chars[i - width - 1].is_alphabetic()) {
            continue;
        }
        let head: String = chars[i - width..i].iter().collect::<String>().to_lowercase();
        if latin && !stutters.iter().any(|s| s.0 == head) {
            continue;
        }
        let mut j = i + 1;
        while j < chars.len() && chars[j] == '{' {
            while j < chars.len() && chars[j] != '}' {
                j += 1;
            }
            j += 1;
        }
        if j >= chars.len() || !is_cyrillic_char(chars[j]) {
            continue;
        }
        let word: String = chars[j..].iter().take_while(|c| c.is_alphabetic()).collect();
        let low = word.to_lowercase();
        if ["ранг", "событи", "сцен", "образ", "кей", "луч"].iter().any(|s| low.starts_with(s)) {
            continue;
        }
        let chained = chars.get(j + word.chars().count()) == Some(&'-');
        let name = match stutters.get(seen) {
            Some(s) => is_name(&s.1, &word, game_genders),
            None => stutters.iter().any(|s| is_name(&s.1, &word, game_genders)),
        };
        seen += usize::from(!chained);
        if name {
            chars[j] = chars[j].to_uppercase().next().unwrap_or(chars[j]);
        }
        if width == 1 && !latin && same_letter(chars[i - 1], chars[j]) {
            continue;
        }
        let new = chars[j].to_lowercase().next().unwrap_or(chars[j]);
        let big = chars[i - width].is_uppercase();
        let mut put = if big { new.to_uppercase().next().unwrap_or(new) } else { new };
        let mut first = i - width;
        while first >= width + 1 && chars[first - 1] == '-' && chars[first - width - 1..first - 1].iter().collect::<String>().to_lowercase() == head {
            first -= width + 1;
            put = if chars[first].is_uppercase() { new.to_uppercase().next().unwrap_or(new) } else { new };
        }
        if big && !name && !chars.get(j + 1).is_some_and(|c| c.is_uppercase()) {
            chars[j] = new;
        }
        let repeats = (i - width - first) / (width + 1) + 1;
        let mut fill = Vec::with_capacity(repeats * 2);
        for k in 0..repeats {
            fill.push(if k == 0 { put } else { new });
            if k + 1 < repeats {
                fill.push('-');
            }
        }
        at = first + fill.len() + 1;
        chars.splice(first..i, fill);
    }
    chars.into_iter().collect()
}

fn segments(s: &str) -> Vec<(usize, &str)> {
    let mut cuts = vec![0];
    let mut tag = String::new();
    let mut in_tag = false;
    let mut stop = false;
    for (i, c) in s.char_indices() {
        if in_tag {
            if c == '}' {
                in_tag = false;
                if tag == "w" || tag == "p" || tag == "nw" || tag.starts_with("w=") || tag.starts_with("p=") {
                    cuts.push(i + 1);
                }
            } else {
                tag.push(c);
            }
            continue;
        }
        if c == '{' {
            in_tag = true;
            tag.clear();
            continue;
        }
        if stop && c.is_whitespace() {
            cuts.push(i);
        }
        stop = matches!(c, '.' | '!' | '?' | '…' | '~');
    }
    cuts.push(s.len());
    let spoken = |part: &str| split_tags(part).iter().any(|p| !p.0 && p.1.chars().any(char::is_alphabetic));
    let mut out: Vec<(usize, usize)> = Vec::new();
    let mut from = 0;
    for cut in cuts.into_iter().skip(1) {
        if cut > from && spoken(&s[from..cut]) {
            out.push((from, cut));
            from = cut;
        }
    }
    if let Some(last) = out.last_mut() {
        last.1 = s.len();
    }
    out.into_iter().map(|(a, b)| (a, &s[a..b])).collect()
}

fn stutter_segment(en: &str, ru: &str, game_genders: &HashMap<String, char>) -> Option<(usize, usize, String)> {
    let repeats = detect_en_leading_stutter(en);
    if repeats == 0 {
        return None;
    }
    let mut skip = false;
    let (at, _) = ru.char_indices().find(|&(_, c)| {
        if skip {
            skip = c != '}';
            return false;
        }
        skip = c == '{';
        !skip && !c.is_whitespace() && !matches!(c, '"' | '\'' | '(' | '«' | '*')
    })?;
    let word: String = ru[at..].chars().take_while(|&c| is_cyrillic_char(c)).collect();
    if word.is_empty() {
        return None;
    }
    let after = &ru[at + word.len()..];
    if after.starts_with('-') && after[1..].starts_with(char::is_alphabetic) {
        return None;
    }
    let next: String = after.chars().skip_while(|c| !c.is_alphabetic()).take_while(|c| c.is_alphabetic()).collect();
    if next.to_lowercase() == word.to_lowercase() {
        return None;
    }
    let en_word = stutter_heads(en).into_iter().next().map(|s| s.1).unwrap_or_default();
    let mut it = word.chars();
    let first = it.next()?;
    let rest = it.as_str();
    let caps = !rest.is_empty() && first.is_uppercase() && rest.chars().all(|c| c.is_uppercase());
    let big = first.is_uppercase();
    let low = first.to_lowercase().to_string();
    let lead = if big { first.to_string() } else { low.clone() };
    let body = if caps || is_name(&en_word, &word, game_genders) { word.clone() } else { format!("{low}{rest}") };
    let mid = if caps { first.to_string() } else { low };
    let extra = if repeats >= 2 { format!("{mid}-") } else { String::new() };
    Some((at, word.len(), format!("{lead}-{extra}{body}")))
}

fn restore_stutters(orig: &str, text: &str, game_genders: &HashMap<String, char>) -> String {
    let en = segments(orig);
    let ru = segments(text);
    if en.len() != ru.len() || ru.is_empty() {
        return text.to_string();
    }
    let picks: Vec<(usize, usize, String)> = en
        .iter()
        .zip(&ru)
        .filter_map(|(a, b)| stutter_segment(a.1, b.1, game_genders).map(|(at, len, new)| (b.0 + at, len, new)))
        .collect();
    replace_words(text, &picks)
}

fn stretch_vowel(orig: &str, text: &str) -> String {
    let single = |s: &str| {
        let found: Vec<String> = split_tags(s).into_iter().filter(|p| !p.0).flat_map(|p| words(p.1)).map(|w| w.1.to_string()).collect();
        (found.len() == 1).then(|| found[0].clone())
    };
    let (Some(en), Some(ru)) = (single(orig), single(text)) else {
        return text.to_string();
    };
    let chars: Vec<char> = en.to_ascii_lowercase().chars().collect();
    let Some(long) = chars.windows(3).find(|w| w[0] == w[1] && w[1] == w[2] && "aeiou".contains(w[0])).map(|w| w[0]) else {
        return text.to_string();
    };
    let want = match long {
        'a' => 'а',
        'e' => 'е',
        'i' => 'и',
        'o' => 'о',
        _ => 'у',
    };
    let low: Vec<char> = ru.to_lowercase().chars().collect();
    if low.windows(3).any(|w| w[0] == w[1] && w[1] == w[2]) || low.iter().filter(|&&c| c == want).count() != 1 {
        return text.to_string();
    }
    let Some(found) = ru.chars().find(|c| c.to_lowercase().next() == Some(want)) else {
        return text.to_string();
    };
    let shout = ru.chars().all(|c| !c.is_lowercase()) && ru.chars().count() > 1;
    let add = if shout { found.to_string() } else { want.to_string() };
    text.replacen(&ru, &ru.replacen(found, &format!("{found}{add}{add}"), 1), 1)
}

fn polish_sounds(orig: &str, text: &str, kind: &str, game_genders: &HashMap<String, char>) -> String {
    let spoken = kind != "ui" && kind != "menu";
    let out = if spoken { fix_noises(orig, text, game_genders) } else { text.to_string() };
    let out = fix_stutter_letters(orig, &out, game_genders);
    if !spoken {
        return out;
    }
    let out = fix_muffled_latin(orig, &out, game_genders);
    let out = restore_stutters(orig, &out, game_genders);
    crate::translate::renpy::people::fix_animal_sounds(orig, &stretch_vowel(orig, &out), game_genders)
}

fn muffled_latin(word: &str, game_genders: &HashMap<String, char>) -> bool {
    const PAIRS: &[&str] = &["gm", "hm", "hn", "mh", "mn", "nm", "gn", "mg", "nh", "hg", "mf"];
    let low = word.to_ascii_lowercase();
    if word.len() < 3 || word.len() <= 4 && word.chars().all(|c| c.is_ascii_uppercase()) && !low.chars().all(|c| HUM.contains(c)) {
        return false;
    }
    if base_dict().contains_key(low.as_str()) || names_dict().contains_key(low.as_str()) || game_genders.contains_key(&low) {
        return false;
    }
    let voiceless = !low.chars().any(|c| "aeiouy".contains(c)) && low.chars().any(|c| "mnh".contains(c));
    voiceless || PAIRS.iter().any(|pair| low.contains(pair))
}

fn muffled_ru(word: &str) -> String {
    let mut out: Vec<char> = Vec::with_capacity(word.len() + 4);
    for c in word.to_ascii_lowercase().replace("ts", "ц").replace("ya", "я").replace("yu", "ю").chars() {
        let ru = match c {
            'a' => "а", 'b' => "б", 'c' | 'k' | 'q' => "к", 'd' => "д", 'e' => "е", 'f' => "ф", 'g' => "г", 'h' => "х",
            'i' => "и", 'j' => "дж", 'l' => "л", 'm' => "м", 'n' => "н", 'o' => "о", 'p' => "п", 'r' => "р", 's' => "с",
            't' => "т", 'u' => "у", 'v' | 'w' => "в", 'x' => "кс", 'y' => "й", 'z' => "з", 'ц' => "ц", 'я' => "я", 'ю' => "ю", _ => "",
        };
        for letter in ru.chars() {
            if out.iter().rev().take_while(|&&p| p == letter).count() < 3 {
                out.push(letter);
            }
        }
    }
    let out: String = out.into_iter().collect();
    if word.len() > 1 && word.chars().all(|c| c.is_ascii_uppercase()) {
        out.to_uppercase()
    } else if word.starts_with(|c: char| c.is_ascii_uppercase()) {
        upper_first(&out)
    } else {
        out
    }
}

fn fix_muffled_latin(orig: &str, text: &str, game_genders: &HashMap<String, char>) -> String {
    let plain = crate::translate::renpy::gender::strip_tags(orig);
    let said: Vec<&str> = plain.split(|c: char| !c.is_ascii_alphabetic()).filter(|w| muffled_latin(w, game_genders)).collect();
    if said.is_empty() || orig.contains('@') || orig.contains("://") || orig.contains(".com") {
        return text.to_string();
    }
    split_tags(text)
        .into_iter()
        .map(|(tag, piece)| {
            if tag {
                return piece.to_string();
            }
            let mut out = String::with_capacity(piece.len() * 2);
            let mut word = String::new();
            for c in piece.chars().map(Some).chain([None]) {
                match c {
                    Some(c) if c.is_ascii_alphabetic() => word.push(c),
                    _ => {
                        if said.iter().any(|w| w.eq_ignore_ascii_case(&word)) {
                            let head = out.strip_suffix('-').and_then(|rest| rest.chars().next_back()).filter(|h| word.chars().next().is_some_and(|f| f.eq_ignore_ascii_case(h)));
                            if let Some(head) = head {
                                out.truncate(out.len() - head.len_utf8() - 1);
                                out.push_str(&muffled_ru(&head.to_string()));
                                out.push('-');
                            }
                            out.push_str(&muffled_ru(&word));
                        } else {
                            out.push_str(&word);
                        }
                        word.clear();
                        out.extend(c);
                    }
                }
            }
            out
        })
        .collect()
}

pub(crate) fn polish_line_full(
    orig: &str,
    hit: &str,
    kind: &str,
    mood: LineMood,
    gender: char,
    listener: char,
    speaker: &str,
    address_reg: AddressRegister,
    profile: Option<&SpeakerProfile>,
    game_genders: &HashMap<String, char>,
    game_terms: &HashMap<String, GameTerm>,
    colloquial: bool,
) -> String {
    if let Some((plain, _)) = short_emphasis(orig) {
        let bare = cut_emphasis(hit).map_or_else(|| hit.to_string(), |(t, _)| t);
        let done = polish_line_full(&plain, &bare, kind, mood, gender, listener, speaker, address_reg, profile, game_genders, game_terms, colloquial);
        return keep_emphasis(orig, hit, &done);
    }
    let mut fixed = postprocess_ru(orig, &fix_dollars_ru(orig, hit, kind == "ui"), colloquial);
    if kind == "say" && colloquial {
        fixed = fix_dialogue_imperatives(orig, &fixed);
    }
    if kind != "menu" {
        let force_ty = kind == "say" && address_reg == AddressRegister::Ty && ((gender != 'U' && !speaker.trim().is_empty()) || listener != 'U');
        fixed = if address_reg == AddressRegister::Vy {
            apply_character_flavor_ru(orig, &fixed, mood, colloquial)
        } else {
            apply_mood_ru(orig, &fixed, mood, colloquial, force_ty, listener)
        };
        if force_ty && colloquial && !has_plural_or_formal_en(orig) {
            fixed = crate::translate::renpy::address::finish_one(orig, &crate::translate::renpy::address::finish_ty(&fixed, listener), listener);
        }
    }
    if kind == "menu" && address_reg == AddressRegister::Ty && colloquial && !has_plural_or_formal_en(orig) && en_lower(orig).split(|c: char| !c.is_ascii_alphabetic()).any(|w| matches!(w, "you" | "your")) {
        fixed = crate::translate::renpy::address::finish_ty(&apply_mood_ru(orig, &fixed, mood, colloquial, true, listener), listener);
    }
    fixed = fix_lone_verb_ru(orig, kind, &fixed, gender);
    if gender == 'F' {
        fixed = fix_female_first_person(&fixed);
        fixed = crate::translate::renpy::gender::fix_far_first_person(orig, &fixed, true);
    } else if gender == 'M' {
        fixed = fix_male_first_person(&fixed);
        fixed = crate::translate::renpy::gender::fix_far_first_person(orig, &fixed, false);
    }
    fixed = crate::translate::renpy::gender::singular_after_ty(&fixed, listener);
    fixed = crate::translate::renpy::gender::agree_by_forms(orig, &fixed, gender, listener, !has_plural_or_formal_en(orig));
    fixed = fix_listener_gender(orig, &fixed, listener);
    fixed = crate::translate::renpy::gender::fix_female_words(orig, &fixed, gender, listener);
    fixed = crate::translate::renpy::gender::fix_partner_ru(orig, &fixed, gender, listener);
    fixed = fix_named_third_person_gender(orig, &fixed, game_genders);
    if kind == "say" {
        fixed = crate::translate::renpy::gender::agree_more(orig, &fixed, gender, listener);
        fixed = crate::translate::renpy::gender::agree_chain(&fixed, gender, listener);
        fixed = crate::translate::renpy::gender::agree_clauses(&fixed, gender, listener);
        fixed = crate::translate::renpy::gender::agree_list(&fixed, gender, listener);
        fixed = crate::translate::renpy::gender::agree_rest(orig, &fixed, gender, listener);
    }
    if kind == "menu" {
        fixed = fix_menu_choice(orig, &fixed);
    }
    if kind == "ui" || kind == "menu" {
        fixed = fix_title_case_ui_ru(&fixed);
    }
    if kind == "say" && colloquial && matches!(address_reg, AddressRegister::Vy | AddressRegister::VyPlural) {
        fixed = apply_address_register_ru(orig, &fixed, address_reg);
    }
    if kind == "say" && colloquial {
        if let Some(prof) = profile {
            let is_vy = matches!(address_reg, AddressRegister::Vy | AddressRegister::VyPlural);
            fixed = apply_voice_profile_ru(orig, &fixed, prof, is_vy, prof.swear_level(orig, mood));
        }
    }
    if en_lower(orig).contains("call me [") {
        fixed = fixed
            .replace("позвонить мне [", "называть меня [")
            .replace("Позвонить мне [", "Называть меня [")
            .replace("позвони мне [", "называй меня [")
            .replace("Позвони мне [", "Называй меня [");
    }
    if kind == "say" && colloquial && address_reg == AddressRegister::Ty && mixes_ty_vy(orig, &fixed) {
        let one = crate::translate::renpy::address::finish_one(orig, &crate::translate::renpy::address::finish_ty(&fixed, listener), listener);
        if !mixes_ty_vy(orig, &one) {
            fixed = one;
        }
    }
    fixed = crate::translate::renpy::address::fix_pair(orig, &fixed);
    fixed = apply_game_terms_ru(orig, &fixed, speaker, game_terms);
    if colloquial {
        fixed = crate::translate::renpy::learned::apply_learned_ru(orig, &fixed, kind);
        // Выученная замена могла вернуть «прости» в речь на «вы».
        if kind == "say" && address_reg == AddressRegister::Vy {
            fixed = crate::translate::renpy::address::finish_vy(&fixed, false);
        }
        // «Y-you» → Google «Вы», заикание «В-вы», потом «вы» → «ты»: буква должна снова совпасть («Т-ты»).
        fixed = restore_en_stutter_ru(orig, &fixed);
    }
    if contains_en_word(&en_lower(orig), "cheers") {
        fixed = fixed.replace("Твоё здоровье", "Ваше здоровье").replace("твоё здоровье", "ваше здоровье");
    }
    let fixed = drop_spelled_dont_ru(orig, &keep_master_title_ru(orig, &fixed));
    let fixed = fix_garbled_words_ru(orig, &fixed, game_genders);
    let fixed = fix_lone_word_ru(orig, &fixed);
    let fixed = fix_who_moo_ru(orig, &fixed);
    let fixed = fix_sense_ru(orig, &fixed);
    let fixed = fix_titled_name_ru(&fixed);
    let fixed = unify_name_spelling_ru(orig, &fixed, game_genders);
    let fixed = crate::translate::renpy::people::fix_race_words(orig, &fixed);
    let fixed = if colloquial { crate::translate::renpy::gender::fit_swear(orig, hit, &fixed, profile.map_or(2, |p| p.swear_level(orig, mood))) } else { fixed };
    let fixed = tidy_ru(orig, &fixed);
    let fixed = copy_question_runs(orig, &shrink_grown_ru(orig, &fixed));
    let fixed = fix_tag_gaps_ru(orig, &fixed);
    let sounded = polish_sounds(orig, &fixed, kind, game_genders);
    if sounded == fixed {
        return sounded;
    }
    let sounded = shrink_grown_ru(orig, &sounded);
    if orig.contains("- ") {
        space_cut_dashes(&sounded)
    } else {
        sounded
    }
}

fn mixes_ty_vy(orig: &str, text: &str) -> bool {
    let en = en_lower(orig);
    if en.split(|c: char| !c.is_ascii_alphabetic()).any(|w| matches!(w, "all" | "both" | "guys" | "girls" | "everyone" | "everybody" | "ladies")) || en.contains("you two") {
        return false;
    }
    let low = text.to_lowercase();
    let words: Vec<&str> = low.split(|c: char| !is_cyrillic_char(c)).collect();
    let has = |list: &[&str]| words.iter().any(|w| list.contains(w));
    has(&["ты", "тебя", "тебе", "тобой", "твой", "твоя", "твоё", "твои"]) && has(&["вы", "вас", "вам", "вами", "ваш", "ваша", "ваше", "ваши"])
}

/// «?????» вместо скрытого имени Google иногда удлиняет до «??????»: длины копируем из английского.
fn copy_question_runs(orig: &str, text: &str) -> String {
    let runs = |s: &str| -> Vec<(usize, usize)> {
        let b = s.as_bytes();
        let mut out = Vec::new();
        let mut i = 0;
        while i < b.len() {
            if b[i] == b'?' {
                let st = i;
                while i < b.len() && b[i] == b'?' {
                    i += 1;
                }
                if i - st >= 3 {
                    out.push((st, i));
                }
            } else {
                i += 1;
            }
        }
        out
    };
    let en = runs(orig);
    let ru = runs(text);
    if en.is_empty() || en.len() != ru.len() || en.iter().zip(&ru).all(|(a, b)| a.1 - a.0 == b.1 - b.0) {
        return text.to_string();
    }
    let mut out = String::with_capacity(text.len());
    let mut pos = 0;
    for (&(ea, eb), &(ra, rb)) in en.iter().zip(&ru) {
        out.push_str(&text[pos..ra]);
        out.push_str(&"?".repeat(eb - ea));
        pos = rb;
    }
    out.push_str(&text[pos..]);
    out
}

fn shield_angle_tags(text: &str, tokens: &mut Vec<String>) -> String {
    let chars: Vec<char> = text.chars().collect();
    let mut out = String::with_capacity(text.len());
    let mut i = 0;
    while i < chars.len() {
        if chars[i] == '<' && chars.get(i + 1) == Some(&'<') {
            if let Some(len) = chars[i..].windows(2).take(120).position(|w| w == ['>', '>']) {
                out.push_str(&format!("⟦{}⟧", tokens.len()));
                tokens.push(chars[i..i + len + 2].iter().collect());
                i += len + 2;
                continue;
            }
        }
        if chars[i] == '<' {
            let start = i + usize::from(chars.get(i + 1) == Some(&'/'));
            if chars.get(start + 1).is_some_and(|c| c.is_ascii_alphabetic()) {
                if let Some(len) = chars[i + 1..].iter().take(80).position(|&c| c == '>' || c == '<') {
                    if chars[i + 1 + len] == '>' {
                        let tag: String = chars[i..=i + 1 + len].iter().collect();
                        out.push_str(&format!("⟦{}⟧", tokens.len()));
                        tokens.push(tag);
                        i += len + 2;
                        continue;
                    }
                }
            }
        }
        out.push(chars[i]);
        i += 1;
    }
    out
}

fn plain_line_kind(s: &str) -> &'static str {
    let t = s.trim();
    let sentence = t.ends_with(['.', '!', '?', '…', '"', ')', ':']);
    if t.split_whitespace().count() <= 4 && !sentence { "ui" } else { "say" }
}

#[allow(clippy::too_many_arguments)]
async fn translate_plain_strings(
    app: &AppHandle,
    client: &reqwest::Client,
    cfg: &RenpyTlConfig,
    strings: &[String],
    tracker: &Arc<JobTracker>,
    key: &str,
    game_terms: Arc<HashMap<String, GameTerm>>,
    game_genders: Arc<HashMap<String, char>>,
    ctx: Arc<HashMap<String, PlainCtx>>,
    profiles: Arc<HashMap<String, crate::translate::renpy::voice::SpeakerProfile>>,
) -> (HashMap<String, String>, HashMap<String, String>) {
    let tm_map = tauri::async_runtime::spawn_blocking({
        let tp = tm_path(app);
        move || tp.as_deref().map(read_json_map).unwrap_or_default()
    })
    .await
    .unwrap_or_default();
    let shared_tm = Arc::new(Mutex::new(tm_map));
    let new_tm = Arc::new(Mutex::new(HashMap::<String, String>::new()));
    let glossary = load_glossary(app);
    let overrides = load_overrides(app);
    let total_all = strings.len();
    tracker.total.store(total_all, Ordering::Relaxed);
    *tracker.started_at.lock().unwrap() = Instant::now();
    *tracker.phase.lock().unwrap() = "translating".into();
    emit_progress(app, key, &tracker.snapshot(true));

    let mut ru_map: HashMap<String, String> = HashMap::with_capacity(total_all);
    let mut todo: Vec<TodoItem> = Vec::new();
    let mut cached_count = 0usize;
    {
        let tm_guard = shared_tm.lock().unwrap();
        for s in strings {
            let c = ctx.get(s);
            let line_nsfw = c.is_some_and(|c| c.nsfw) || classify_single_line_nsfw(&s.to_ascii_lowercase(), &[]);
            let line_gender = c.map_or('U', |c| c.gender);
            let listener = c.map_or('U', |c| c.listener);
            let speaker = c.map_or("", |c| c.speaker.as_str());
            let mood = c.map_or_else(|| detect_line_mood(s), |c| c.mood);
            let address = c.map_or(AddressRegister::Ty, |c| c.address);
            let polish = |ru: &str| {
                polish_line_full(
                    s,
                    ru,
                    plain_line_kind(s),
                    mood,
                    line_gender,
                    listener,
                    speaker,
                    address,
                    profiles.get(&speaker.trim().to_ascii_lowercase()),
                    &game_genders,
                    &game_terms,
                    cfg.colloquial,
                )
            };
            let source = clarify_en(s.as_str().into());
            if let Some(ov_hit) = overrides.get(s) {
                ru_map.insert(s.clone(), ov_hit.clone());
                cached_count += 1;
            } else if let Some(gl_hit) = glossary_exact_match(s, &glossary) {
                ru_map.insert(s.clone(), gl_hit.to_string());
                cached_count += 1;
            } else if let Some(ui_hit) = builtin_ui_lookup(s) {
                ru_map.insert(s.clone(), ui_hit.to_string());
                cached_count += 1;
            } else if let Some(hit) = tm_lookup(&tm_guard, &source).filter(|hit| english_left(hit).is_empty() && !emphasis_in_english(hit) && !keeps_split_brand(s, hit)) {
                ru_map.insert(s.clone(), polish(hit));
                cached_count += 1;
            } else if let Some(name_hit) = name_dict_lookup(s) {
                ru_map.insert(s.clone(), name_hit);
                cached_count += 1;
            } else if let Some(phrase_hit) = phrasebook_lookup(s, cfg.colloquial, line_gender, line_nsfw) {
                ru_map.insert(s.clone(), phrase_hit);
                cached_count += 1;
            } else if let Some(base_hit) = base_dict_lookup(s) {
                ru_map.insert(s.clone(), polish(&postprocess_ru(s, &base_hit, cfg.colloquial)));
                cached_count += 1;
            } else {
                let (shielded, tokens) = shield_for_nmt(&source, &glossary, cfg.colloquial, line_nsfw);
                let plain = short_emphasis(&source).map(|(p, _)| shield_for_nmt(&p, &glossary, cfg.colloquial, line_nsfw));
                todo.push(TodoItem {
                    orig: s.clone(),
                    source: source.to_string(),
                    shielded,
                    tokens,
                    gender: line_gender,
                    listener,
                    mood,
                    kind: plain_line_kind(s).into(),
                    speaker: speaker.to_string(),
                    address_reg: address,
                    scene_nsfw: line_nsfw,
                    plain,
                });
            }
        }
    }
    tracker.cached.fetch_add(cached_count, Ordering::Relaxed);
    tracker.translated.fetch_add(cached_count, Ordering::Relaxed);
    emit_progress(app, key, &tracker.snapshot(true));

    let shared_ru = Arc::new(Mutex::new(ru_map));
    if !todo.is_empty() {
        let batches = build_batches(todo, MAX_BATCH_ITEMS);
        let sem = Arc::new(tokio::sync::Semaphore::new(cfg.workers));
        let mut handles = Vec::with_capacity(batches.len());
        for (bidx, batch) in batches.into_iter().enumerate() {
            if tracker.cancel.load(Ordering::Relaxed) {
                break;
            }
            let Ok(permit) = sem.clone().acquire_owned().await else { break };
            let client_c = client.clone();
            let cfg_c = cfg.clone();
            let tracker_c = tracker.clone();
            let ru_c = shared_ru.clone();
            let tm_c = shared_tm.clone();
            let new_tm_c = new_tm.clone();
            let app_c = app.clone();
            let key_c = key.to_string();
            let terms_c = game_terms.clone();
            let genders_c = game_genders.clone();
            let profiles_c = profiles.clone();
            let h = tauri::async_runtime::spawn(async move {
                let _permit = permit;
                if tracker_c.cancel.load(Ordering::Relaxed) {
                    return;
                }
                let shielded_lines: Vec<String> = batch.iter().map(|it| it.shielded.clone()).collect();
                match translate_batch_with_retry(&client_c, &shielded_lines, &cfg_c, bidx, &tracker_c.cancel).await {
                    Ok(translated_lines) => {
                        let count = batch.len();
                        let mut finals = Vec::with_capacity(count);
                        let mut skipped = 0usize;
                        let plains = translate_plain_emphasis(&client_c, &batch, &cfg_c, bidx, &tracker_c.cancel).await;
                        for ((it, tr), plain) in batch.into_iter().zip(translated_lines.into_iter()).zip(plains) {
                            let dropped_tok = |raw: &str| {
                                (0..it.tokens.len()).any(|idx| !raw.contains(&format!("⟦{idx}⟧")))
                            };
                            let mut raw_tr = tr;
                            let mut candidate = unshield_text(&raw_tr, &it.tokens, &it.orig);
                            if (translation_is_suspect(&it.orig, &candidate) || dropped_tok(&raw_tr))
                                && !tracker_c.cancel.load(Ordering::Relaxed)
                            {
                                let single = [it.shielded.clone()];
                                if let Ok(retried) = translate_batch_google(&client_c, &single, bidx + 1).await {
                                    if let Some(first) = retried.into_iter().next() {
                                        let alt = unshield_text(&first, &it.tokens, &it.orig);
                                        if !translation_is_suspect(&it.orig, &alt) && !dropped_tok(&first) {
                                            raw_tr = first;
                                            candidate = alt;
                                        }
                                    }
                                }
                            }
                            if !tracker_c.cancel.load(Ordering::Relaxed) {
                                if let Some(mended) = mend_english_left(&client_c, &it, &raw_tr, bidx + 1).await {
                                    candidate = unshield_text(&mended, &it.tokens, &it.orig);
                                    raw_tr = mended;
                                }
                            }
                            if let Some(plain) = &plain {
                                candidate = keep_emphasis(&it.orig, &candidate, plain);
                            }
                            if translation_is_suspect(&it.orig, &candidate) || plain.is_none() && dropped_tok(&raw_tr) {
                                skipped += 1;
                                continue;
                            }
                            let save_to_tm = candidate != it.orig && it.gender == 'U' && it.listener == 'U' && !it.scene_nsfw;
                            let tm_val = postprocess_ru(&it.orig, &candidate, false);
                            let polished = polish_line_full(
                                &it.orig,
                                &tm_val,
                                &it.kind,
                                it.mood,
                                it.gender,
                                it.listener,
                                &it.speaker,
                                it.address_reg,
                                profiles_c.get(&it.speaker.trim().to_ascii_lowercase()),
                                &genders_c,
                                &terms_c,
                                cfg_c.colloquial,
                            );
                            finals.push((it.orig, tm_val, polished, save_to_tm));
                        }
                        let ok_count = finals.len();
                        {
                            let mut rm = ru_c.lock().unwrap_or_else(|e| e.into_inner());
                            let mut tm = tm_c.lock().unwrap_or_else(|e| e.into_inner());
                            let mut ntm = new_tm_c.lock().unwrap_or_else(|e| e.into_inner());
                            for (orig, tm_val, polished, save_to_tm) in finals {
                                if save_to_tm {
                                    tm.insert(orig.clone(), tm_val.clone());
                                    ntm.insert(orig.clone(), tm_val);
                                }
                                rm.insert(orig, polished);
                            }
                        }
                        if ok_count > 0 {
                            tracker_c.translated.fetch_add(ok_count, Ordering::Relaxed);
                            tracker_c.newly_done.fetch_add(ok_count, Ordering::Relaxed);
                        }
                        if skipped > 0 {
                            tracker_c.failed.fetch_add(skipped, Ordering::Relaxed);
                        }
                    }
                    Err(e) => {
                        if e != "cancelled" {
                            tracker_c.failed.fetch_add(batch.len(), Ordering::Relaxed);
                        }
                    }
                }
                emit_progress(&app_c, &key_c, &tracker_c.snapshot(true));
            });
            handles.push(h);
        }
        for h in handles {
            let _ = h.await;
        }
    }

    let final_ru = shared_ru.lock().unwrap().clone();
    let tm_updates = new_tm.lock().unwrap().clone();
    (final_ru, tm_updates)
}

async fn translate_items_pipeline(
    app_bg: AppHandle,
    key_bg: String,
    tracker_bg: Arc<JobTracker>,
    cfg: RenpyTlConfig,
    per_dir: Vec<(PathBuf, Vec<ExtractedItem>, Vec<crate::translate::renpy::script::ScriptEntry>)>,
    force_extract: bool,
) -> Result<(), String> {
    let total_all: usize = per_dir.iter().map(|(_, v, _)| v.len()).sum();
    if total_all == 0 {
        return Err("Не удалось извлечь английские строки. Запустите игру один раз с включённым переводом и попробуйте снова.".into());
    }

    let tm_file = tm_path(&app_bg);
    let tm_map = tauri::async_runtime::spawn_blocking({
        let tp = tm_file.clone();
        move || tp.as_deref().map(read_json_map).unwrap_or_default()
    })
    .await
    .unwrap_or_default();
    let shared_tm = Arc::new(Mutex::new(tm_map));
    let new_tm = Arc::new(Mutex::new(HashMap::<String, String>::new()));
    let glossary = load_glossary(&app_bg);
    let overrides = load_overrides(&app_bg);
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(25))
        .build()
        .unwrap_or_else(|_| reqwest::Client::new());

    tracker_bg.total.store(total_all, Ordering::Relaxed);
    *tracker_bg.started_at.lock().unwrap() = Instant::now();
    *tracker_bg.phase.lock().unwrap() = "translating".into();
    emit_progress(&app_bg, &key_bg, &tracker_bg.snapshot(true));

    let mut all_strings_for_gl = Vec::new();
    for (game_bg, mut items, mut script) in per_dir {
        if tracker_bg.cancel.load(Ordering::Relaxed) {
            break;
        }
        let ru_path = game_bg.join(RENPY_TL_RU);
        let mut ru_map = if force_extract {
            HashMap::new()
        } else {
            tauri::async_runtime::spawn_blocking({
                let rp = ru_path.clone();
                move || read_json_map(&rp)
            })
            .await
            .unwrap_or_default()
        };

        let unmasked = crate::translate::renpy::gender::unmask_speakers(&mut script);
        for it in &mut items {
            if let Some(name) = unmasked.get(&it.t) {
                it.w = name.clone();
            }
        }
        remember_heroes(&script);
        let mut gg_map = load_game_genders(&game_bg);
        let game_terms = Arc::new(load_game_terms(&game_bg));
        for (k, t) in game_terms.iter() {
            if let Some(ch) = t.gender.trim().chars().next().map(|c| c.to_ascii_uppercase()) {
                if matches!(ch, 'F' | 'M') {
                    gg_map.entry(k.to_ascii_lowercase()).or_insert(ch);
                }
            }
        }
        crate::translate::renpy::gender::add_titled_speakers(&mut gg_map, &script, speaker_gender);
        crate::translate::renpy::passport::add_sure_genders(&mut gg_map, &script, speaker_gender);
        crate::translate::renpy::gender::add_heroine_names(&mut gg_map, items.iter().map(|it| it.w.as_str()), speaker_gender);
        crate::translate::renpy::gender::add_hero(&mut gg_map, &script);
        let line_genders = renpy_text_genders(&items, &mut gg_map);
        let game_genders = Arc::new(gg_map);
        let game_voices = load_game_voices(&game_bg);
        let game_edits = match crate::translate::renpy::edits::load_game_edits(&app_bg, &game_bg) {
            Ok(v) => v,
            Err(e) => return Err(e),
        };
        let edit_index = crate::translate::renpy::edits::EditIndex::build(&game_edits);
        let (s_moods, s_listeners, dynamic_moods, scene_nsfw_flags, listener_names) = if !script.is_empty() {
            let sm = crate::translate::renpy::script::infer_dynamic_moods_from_script(&script);
            let sn = crate::translate::renpy::script::infer_scene_nsfw_from_script(&script);
            let sl = crate::translate::renpy::script::infer_listeners_from_script(&script);
            let dm = crate::translate::renpy::script::project_moods_to_items(&items, &script, &sm);
            let ns = crate::translate::renpy::script::project_nsfw_to_items(&items, &script, &sn);
            let ln = crate::translate::renpy::script::project_listeners_to_items(&items, &script, &sl);
            (sm, sl, dm, ns, ln)
        } else {
            (
                Vec::new(),
                Vec::new(),
                infer_dynamic_moods(&items),
                infer_scene_nsfw(&items),
                infer_listeners(&items),
            )
        };
        let speaker_profiles = Arc::new(infer_speaker_profiles(&items, &scene_nsfw_flags, &game_voices.profiles));
        let listener_flags = infer_listener_genders(&items, &listener_names, &game_genders);
        let address_regs = infer_address_registers(&items, &listener_names, &game_voices.address);
        let game_glossary = build_titled_surname_glossary(&items, &glossary);
        let mut todo: Vec<TodoItem> = Vec::new();
        let mut cached_count = 0usize;
        let ready_ru = read_json_map(&game_bg.join(GODOT_TL_KEEP));
        let mut keep: Vec<(String, String)> = Vec::new();
        {
            let tm_guard = shared_tm.lock().unwrap();
            for (item_idx, item) in items.iter().enumerate() {
                let s = &item.t;
                if !is_translatable_line(s) {
                    cached_count += 1;
                    continue;
                }
                let gender = match resolve_speaker_gender(&item.w, &game_genders) {
                    'U' if !item.w.trim().is_empty() => line_genders.get(s).copied().unwrap_or('U'),
                    g => g,
                };
                let mood = dynamic_moods[item_idx];
                let scene_nsfw = scene_nsfw_flags[item_idx];
                let listener = listener_flags[item_idx];
                let source = crate::translate::renpy::terms::hint_source(s, &game_terms);
                let hinted = matches!(source, std::borrow::Cow::Owned(_));
                let source = clarify_en(source);
                let clarified = !hinted && matches!(source, std::borrow::Cow::Owned(_));
                let ready = (!clarified || ru_map.contains_key(source.as_ref())) && ru_map.get(s).is_some_and(|ru| english_left(ru).is_empty() && !keeps_split_brand(s, ru) && !emphasis_in_english(ru));
                if let Some(ov_hit) = overrides.get(s) {
                    ru_map.insert(s.clone(), ov_hit.clone());
                    cached_count += 1;
                } else if let Some(ed_hit) = edit_index.lookup_any(s) {
                    ru_map.insert(s.clone(), ed_hit.to_string());
                    cached_count += 1;
                } else if let Some(own) = ready_ru.get(s) {
                    keep.push((s.clone(), own.clone()));
                    ru_map.insert(s.clone(), own.clone());
                    cached_count += 1;
                } else if let Some(gl_hit) = glossary_exact_match(s, &game_glossary) {
                    ru_map.insert(s.clone(), gl_hit.to_string());
                    cached_count += 1;
                } else if let Some(ui_hit) = Some(item.k.as_str()).filter(|k| *k == "ui").and_then(|_| game_label(s)) {
                    ru_map.insert(s.clone(), ui_hit);
                    cached_count += 1;
                } else if let Some(phrase_hit) = phrasebook_lookup(s, cfg.colloquial, gender, scene_nsfw) {
                    ru_map.insert(s.clone(), phrase_hit);
                    cached_count += 1;
                } else if let Some(hit) = tm_lookup(&tm_guard, &source).filter(|hit| !keeps_order_to_hero(&source, hit) && !emphasis_in_english(hit) && english_left(hit).is_empty() && !keeps_split_brand(s, hit)) {
                    let spk_prof = speaker_profiles.get(&item.w.trim().to_ascii_lowercase());
                    let fixed = polish_line_full(
                        s,
                        hit,
                        &item.k,
                        mood,
                        gender,
                        listener,
                        &item.w,
                        address_regs[item_idx],
                        spk_prof,
                        &game_genders,
                        &game_terms,
                        cfg.colloquial,
                    );
                    ru_map.insert(s.clone(), fixed);
                    cached_count += 1;
                } else if let Some(auto_gl) = glossary_exact_match_filtered(s, &game_glossary, true).filter(|_| !hinted) {
                    let spk_prof = speaker_profiles.get(&item.w.trim().to_ascii_lowercase());
                    let fixed = polish_line_full(
                        s,
                        auto_gl,
                        &item.k,
                        mood,
                        gender,
                        listener,
                        &item.w,
                        address_regs[item_idx],
                        spk_prof,
                        &game_genders,
                        &game_terms,
                        cfg.colloquial,
                    );
                    ru_map.insert(s.clone(), fixed);
                    cached_count += 1;
                } else if let Some(name_hit) = name_dict_lookup(s) {
                    ru_map.insert(s.clone(), crate::translate::renpy::terms::fix_forms(s, &name_hit, &game_terms));
                    cached_count += 1;
                } else if let Some(base_hit) = base_dict_lookup(s).filter(|_| !hinted) {
                    let mut fixed = postprocess_ru(s, &base_hit, cfg.colloquial);
                    if item.k == "say" && cfg.colloquial {
                        fixed = fix_dialogue_imperatives(s, &fixed);
                    }
                    fixed = crate::translate::renpy::terms::fix_forms(s, &fixed, &game_terms);
                    fixed = fix_lone_verb_ru(s, &item.k, &fixed, gender);
                    fixed = keep_master_title_ru(s, &fixed);
                    ru_map.insert(s.clone(), fixed);
                    cached_count += 1;
                } else if ready {
                    if let Some(prev_ru) = ru_map.get(s).cloned() {
                        let spk_prof = speaker_profiles.get(&item.w.trim().to_ascii_lowercase());
                        let fixed = polish_line_full(
                            s,
                            &prev_ru,
                            &item.k,
                            mood,
                            gender,
                            listener,
                            &item.w,
                            address_regs[item_idx],
                            spk_prof,
                            &game_genders,
                            &game_terms,
                            cfg.colloquial,
                        );
                        ru_map.insert(s.clone(), fixed);
                    }
                    cached_count += 1;
                } else {
                    let (shielded, tokens) = shield_for_nmt(&source, &game_glossary, cfg.colloquial, scene_nsfw);
                    let plain = short_emphasis(&source).map(|(p, _)| shield_for_nmt(&p, &game_glossary, cfg.colloquial, scene_nsfw));
                    todo.push(TodoItem {
                        orig: s.clone(),
                        source: source.to_string(),
                        shielded,
                        tokens,
                        gender,
                        listener,
                        mood,
                        kind: item.k.clone(),
                        speaker: item.w.clone(),
                        address_reg: address_regs[item_idx],
                        scene_nsfw,
                        plain,
                    });
                }
            }
        }
        if cfg.auto_glossary {
            all_strings_for_gl.extend(items.into_iter().map(|it| it.t));
        }

        tracker_bg.cached.fetch_add(cached_count, Ordering::Relaxed);
        tracker_bg.translated.fetch_add(cached_count, Ordering::Relaxed);
        if cached_count > 0 {
            let _ = write_json_atomic(&ru_path, &ru_map);
        }
        emit_progress(&app_bg, &key_bg, &tracker_bg.snapshot(true));

        if todo.is_empty() {
            *tracker_bg.phase.lock().unwrap_or_else(|e| e.into_inner()) = "finalizing".into();
            emit_progress(&app_bg, &key_bg, &tracker_bg.snapshot(true));
            let at_path = game_bg.join(crate::translate::renpy::edits::RENPY_TL_AT);
            let tm_snap = shared_tm.lock().unwrap_or_else(|e| e.into_inner()).clone();
            let ov_c = overrides.clone();
            let gl_c = game_glossary.clone();
            let gg_c = game_genders.clone();
            let gt_c = game_terms.clone();
            let sp_c = speaker_profiles.clone();
            let addr_c = game_voices.address.clone();
            let col_c = cfg.colloquial;
            let _ = tauri::async_runtime::spawn_blocking(move || {
                let at_map = crate::translate::renpy::edits::build_ru_and_at_maps(
                    &script,
                    &s_moods,
                    &s_listeners,
                    &ov_c,
                    &edit_index,
                    &gl_c,
                    &tm_snap,
                    &mut ru_map,
                    &gg_c,
                    &gt_c,
                    &addr_c,
                    &sp_c,
                    col_c,
                );
                ru_map.extend(keep);
                let _ = write_json_atomic(&ru_path, &ru_map);
                let _ = write_json_atomic(&at_path, &at_map);
            })
            .await;
            continue;
        }

        let batches = build_batches(todo, MAX_BATCH_ITEMS);
        let shared_ru = Arc::new(Mutex::new(ru_map));
        let batches_done = Arc::new(AtomicUsize::new(0));
        let sem = Arc::new(tokio::sync::Semaphore::new(cfg.workers));
        let mut handles = Vec::with_capacity(batches.len());

        for (bidx, batch) in batches.into_iter().enumerate() {
            if tracker_bg.cancel.load(Ordering::Relaxed) {
                break;
            }
            let Ok(permit) = sem.clone().acquire_owned().await else { break };
            let client_c = client.clone();
            let cfg_c = cfg.clone();
            let tracker_c = tracker_bg.clone();
            let ru_c = shared_ru.clone();
            let tm_c = shared_tm.clone();
            let new_tm_c = new_tm.clone();
            let done_c = batches_done.clone();
            let rp_c = ru_path.clone();
            let gg_c = game_genders.clone();
            let gt_c = game_terms.clone();
            let sp_c = speaker_profiles.clone();
            let app_c = app_bg.clone();
            let key_c = key_bg.clone();

            let h = tauri::async_runtime::spawn(async move {
                let _permit = permit;
                if tracker_c.cancel.load(Ordering::Relaxed) {
                    return;
                }
                let shielded_lines: Vec<String> = batch.iter().map(|it| it.shielded.clone()).collect();
                match translate_batch_with_retry(&client_c, &shielded_lines, &cfg_c, bidx, &tracker_c.cancel).await {
                    Ok(translated_lines) => {
                        let count = batch.len();
                        let mut finals: Vec<(String, String, String, String, bool)> = Vec::with_capacity(count);
                        let mut skipped = 0usize;
                        let plains = translate_plain_emphasis(&client_c, &batch, &cfg_c, bidx, &tracker_c.cancel).await;
                        for ((it, tr), plain) in batch.into_iter().zip(translated_lines.into_iter()).zip(plains) {
                            let dropped_tok = |raw: &str| {
                                (0..it.tokens.len()).any(|idx| !raw.contains(&format!("⟦{idx}⟧")))
                            };
                            let mut raw_tr = tr;
                            let mut candidate = unshield_text(&raw_tr, &it.tokens, &it.orig);
                            if (translation_is_suspect(&it.orig, &candidate) || dropped_tok(&raw_tr))
                                && !tracker_c.cancel.load(Ordering::Relaxed)
                            {
                                let single = [it.shielded.clone()];
                                if let Ok(retried) = translate_batch_google(&client_c, &single, bidx + 1).await {
                                    if let Some(first) = retried.into_iter().next() {
                                        let alt = unshield_text(&first, &it.tokens, &it.orig);
                                        if !translation_is_suspect(&it.orig, &alt) && !dropped_tok(&first) {
                                            raw_tr = first;
                                            candidate = alt;
                                        }
                                    }
                                }
                            }
                            if !tracker_c.cancel.load(Ordering::Relaxed) {
                                if let Some(mended) = mend_english_left(&client_c, &it, &raw_tr, bidx + 1).await {
                                    candidate = unshield_text(&mended, &it.tokens, &it.orig);
                                    raw_tr = mended;
                                }
                            }
                            if let Some(plain) = &plain {
                                candidate = keep_emphasis(&it.orig, &candidate, plain);
                            }
                            if translation_is_suspect(&it.orig, &candidate) || plain.is_none() && dropped_tok(&raw_tr) {
                                skipped += 1;
                                continue;
                            }
                            if !tracker_c.cancel.load(Ordering::Relaxed) {
                                let leftover = find_untranslated_common_en(&it.orig, &candidate);
                                if !leftover.is_empty() {
                                    let retry_src = lowercase_en_words(&it.shielded, &leftover);
                                    if retry_src != it.shielded {
                                        let single = [retry_src];
                                        if let Ok(retried) = translate_batch_google(&client_c, &single, bidx + 2).await {
                                            if let Some(first) = retried.into_iter().next() {
                                                let alt = unshield_text(&first, &it.tokens, &it.orig);
                                                if !translation_is_suspect(&it.orig, &alt)
                                                    && !dropped_tok(&first)
                                                    && find_untranslated_common_en(&it.orig, &alt).len() < leftover.len()
                                                {
                                                    candidate = restore_lead_cap_ru(&it.orig, &alt);
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                            let save_to_tm = candidate != it.orig && it.kind != "menu" && it.gender == 'U' && !it.scene_nsfw;
                            let tm_val = postprocess_ru(&it.orig, &candidate, false);
                            let spk_prof = sp_c.get(&it.speaker.trim().to_ascii_lowercase());
                            let polished = polish_line_full(
                                &it.orig,
                                &tm_val,
                                &it.kind,
                                it.mood,
                                it.gender,
                                it.listener,
                                &it.speaker,
                                it.address_reg,
                                spk_prof,
                                &gg_c,
                                &gt_c,
                                cfg_c.colloquial,
                            );
                            finals.push((it.orig, it.source, tm_val, polished, save_to_tm));
                        }
                        let ok_count = finals.len();
                        {
                            let mut rm = ru_c.lock().unwrap_or_else(|e| e.into_inner());
                            let mut tm = tm_c.lock().unwrap_or_else(|e| e.into_inner());
                            let mut ntm = new_tm_c.lock().unwrap_or_else(|e| e.into_inner());
                            for (orig, source, tm_val, polished, save_to_tm) in finals {
                                if source != orig && matches!(clarify_en(orig.as_str().into()), std::borrow::Cow::Owned(_)) {
                                    rm.insert(source.clone(), polished.clone());
                                }
                                if save_to_tm {
                                    tm.insert(source.clone(), tm_val.clone());
                                    ntm.insert(source, tm_val);
                                }
                                rm.insert(orig, polished);
                            }
                        }
                        if ok_count > 0 {
                            tracker_c.translated.fetch_add(ok_count, Ordering::Relaxed);
                            tracker_c.newly_done.fetch_add(ok_count, Ordering::Relaxed);
                        }
                        if skipped > 0 {
                            tracker_c.failed.fetch_add(skipped, Ordering::Relaxed);
                        }
                    }
                    Err(e) => {
                        if e != "cancelled" {
                            tracker_c.failed.fetch_add(batch.len(), Ordering::Relaxed);
                        }
                    }
                }
                let finished = done_c.fetch_add(1, Ordering::Relaxed) + 1;
                if finished % 6 == 0 {
                    let snapshot_map = ru_c.lock().unwrap().clone();
                    let _ = tauri::async_runtime::spawn_blocking(move || {
                        let _ = write_json_atomic(&rp_c, &snapshot_map);
                    })
                    .await;
                }
                emit_progress(&app_c, &key_c, &tracker_c.snapshot(true));
            });
            handles.push(h);
        }

        for h in handles {
            let _ = h.await;
        }

        *tracker_bg.phase.lock().unwrap_or_else(|e| e.into_inner()) = "finalizing".into();
        emit_progress(&app_bg, &key_bg, &tracker_bg.snapshot(true));
        let mut final_ru = shared_ru.lock().unwrap_or_else(|e| e.into_inner()).clone();
        let at_path = game_bg.join(crate::translate::renpy::edits::RENPY_TL_AT);
        let tm_snap = shared_tm.lock().unwrap_or_else(|e| e.into_inner()).clone();
        let ov_c = overrides.clone();
        let gl_c = game_glossary.clone();
        let gg_c = game_genders.clone();
        let gt_c = game_terms.clone();
        let sp_c = speaker_profiles.clone();
        let addr_c = game_voices.address.clone();
        let col_c = cfg.colloquial;
        let _ = tauri::async_runtime::spawn_blocking(move || {
            let at_map = crate::translate::renpy::edits::build_ru_and_at_maps(
                &script,
                &s_moods,
                &s_listeners,
                &ov_c,
                &edit_index,
                &gl_c,
                &tm_snap,
                &mut final_ru,
                &gg_c,
                &gt_c,
                &addr_c,
                &sp_c,
                col_c,
            );
            for name in script.iter().filter(|e| e.k == "say").map(|e| e.w.as_str()).collect::<HashSet<_>>() {
                if resolve_speaker_gender(name, &gg_c) == 'F' {
                    if let Some(label) = final_ru.get_mut(name) {
                        if let Some(fem) = feminine_label(label) {
                            *label = fem;
                        }
                    }
                }
            }
            final_ru.extend(keep);
            let _ = write_json_atomic(&ru_path, &final_ru);
            let _ = write_json_atomic(&at_path, &at_map);
        })
        .await;
    }

    let tm_updates = new_tm.lock().unwrap_or_else(|e| e.into_inner()).clone();
    let _ = tauri::async_runtime::spawn_blocking(move || {
        if let Some(tp) = tm_file {
            merge_and_save_tm(&tp, &tm_updates);
        }
    })
    .await;

    let cancelled = tracker_bg.cancel.load(Ordering::Relaxed);
    if !cancelled && cfg.auto_glossary && !all_strings_for_gl.is_empty() {
        let _ = auto_learn_glossary(&app_bg, &client, &cfg, &all_strings_for_gl, &tracker_bg.cancel).await;
    }
    if !cancelled && tracker_bg.translated.load(Ordering::Relaxed) == 0 && tracker_bg.failed.load(Ordering::Relaxed) > 0 {
        return Err("Не удалось перевести строки (ошибка сети или лимит Google)".into());
    }
    Ok(())
}

type GodotItems = (Vec<ExtractedItem>, Vec<crate::translate::renpy::script::ScriptEntry>);

fn godot_prepare(root: &Path, pack: &Path, version: (u32, u32), force: bool) -> Result<GodotItems, String> {
    use crate::translate::godot;
    godot::set_translation(root, pack, version, true)?;
    if let Err(e) = godot::gather(root, pack) {
        log::warn!("godot gather: {e}");
    }
    let texts = godot::load(root, pack)?;
    godot::write_data(root, &texts)?;
    if texts.needs_dump {
        if let Err(e) = godot::dump_translations(root, pack) {
            log::warn!("godot dump: {e}");
        }
    }
    let mut items: Vec<ExtractedItem> = Vec::new();
    let mut have = HashSet::new();
    let mut script = Vec::new();
    for l in &texts.lines {
        if !is_translatable_line(&l.text) || !have.insert(l.text.clone()) {
            continue;
        }
        items.push(ExtractedItem { t: l.text.clone(), w: l.who.clone(), k: l.kind.into(), e: String::new(), c: l.file.clone() });
        if l.kind != "ui" {
            let k = if l.kind == "say" && l.who.is_empty() { "narr" } else { l.kind };
            script.extend(serde_json::from_value(serde_json::json!({ "t": l.text, "w": l.who, "v": l.who, "k": k, "f": l.file })).ok());
        }
    }
    for t in godot::seen_strings(root) {
        if is_translatable_line(&t) && have.insert(t.clone()) {
            items.push(ExtractedItem { k: plain_line_kind(&t).into(), t, w: String::new(), e: String::new(), c: String::new() });
        }
    }
    if items.is_empty() {
        return Err("В файлах игры не найдено английских строк".into());
    }
    let work = godot::work_dir(root);
    let ru_path = work.join(RENPY_TL_RU);
    let mut ru = if force { HashMap::new() } else { read_json_map_for_update(&ru_path)? };
    let mut keep: HashMap<String, String> = texts.native.iter().map(|(en, native)| (en.clone(), native.clone())).collect();
    keep.extend(read_json_map_for_update(&work.join(GODOT_TL_MINE))?);
    ru.retain(|en, tr| !texts.spoiled.get(en).is_some_and(|bad| bad.contains(tr)));
    ru.extend(keep.clone());
    write_json_atomic(&work.join(GODOT_TL_KEEP), &keep)?;
    write_json_atomic(&ru_path, &ru)?;
    let strings: Vec<String> = items.iter().map(|i| i.t.clone()).collect();
    let data = ExtractedStringsFile { version: 9, total: strings.len(), strings, items: items.clone(), script: script.clone() };
    write_json_atomic(&work.join(RENPY_TL_STRINGS), &data)?;
    Ok((items, script))
}

fn finish_job(app: &AppHandle, key: &str, tracker: &Arc<JobTracker>, res: Result<(), String>) {
    match res {
        Ok(()) => {
            let cancelled = tracker.cancel.load(Ordering::Relaxed);
            *tracker.phase.lock().unwrap_or_else(|e| e.into_inner()) = if cancelled { "cancelled".into() } else { "done".into() };
        }
        Err(e) => {
            *tracker.phase.lock().unwrap_or_else(|e| e.into_inner()) = "error".into();
            *tracker.error.lock().unwrap_or_else(|e| e.into_inner()) = Some(e);
        }
    }
    tracker.running.store(false, Ordering::Relaxed);
    emit_progress(app, key, &tracker.snapshot(true));
}

#[tauri::command]
pub async fn lt_renpy_tl_start(
    app: AppHandle,
    app_id: Option<u64>,
    path: Option<String>,
    reextract: Option<bool>,
) -> Result<RenpyTlState, String> {
    let (_root, eng) = resolve_engine(&app, app_id, path)?;
    let engine_kind = eng.kind().to_string();
    let engine_label = eng.label();

    match eng {
        crate::translate::GameEngine::Unity { root, il2cpp, x64 } => {
            let key = job_key(&root);
            let tracker = {
                let mut map = jobs_map().lock().map_err(|_| "lock poisoned")?;
                if let Some(existing) = map.get(&key) {
                    if existing.running.load(Ordering::Relaxed) {
                        return Ok(existing.snapshot(true));
                    }
                }
                let t = Arc::new(JobTracker::new(&engine_kind, &engine_label));
                t.running.store(true, Ordering::Relaxed);
                *t.phase.lock().unwrap() = "extracting".into();
                map.insert(key.clone(), t.clone());
                t
            };
            let initial = tracker.snapshot(true);
            emit_progress(&app, &key, &initial);
            let cfg = load_config(&app);
            let app_bg = app.clone();
            let key_bg = key.clone();
            let tracker_bg = tracker.clone();
            tauri::async_runtime::spawn(async move {
                let client = reqwest::Client::builder()
                    .timeout(Duration::from_secs(60))
                    .build()
                    .unwrap_or_else(|_| reqwest::Client::new());
                let res: Result<usize, String> = async {
                    crate::translate::unity::unity_install(&app_bg, &client, &root, il2cpp, x64).await?;
                    let mut seen = HashSet::new();
                    let strings: Vec<String> = crate::translate::unity::unity_read_translations(&root)
                        .into_iter()
                        .map(|(k, _)| crate::translate::unity::unity_tl_key(&k))
                        .filter(|k| is_translatable_line(k) && seen.insert(k.clone()))
                        .collect();
                    if !strings.is_empty() {
                        *tracker_bg.phase.lock().unwrap() = "glossary".into();
                        emit_progress(&app_bg, &key_bg, &tracker_bg.snapshot(true));
                        let _ = auto_learn_glossary(&app_bg, &client, &cfg, &strings, &tracker_bg.cancel).await;
                    }
                    let work = crate::translate::unity::unity_work_dir(&root);
                    std::fs::create_dir_all(&work).map_err(|e| e.to_string())?;
                    let dialogue = crate::translate::unity::unity_read_script(&root);
                    let story = tauri::async_runtime::spawn_blocking({
                        let r = root.clone();
                        move || crate::translate::unity::unity_read_story(&r)
                    })
                    .await
                    .unwrap_or_default();
                    let mut have = HashSet::new();
                    let mut items: Vec<ExtractedItem> = Vec::new();
                    for l in &story {
                        if is_translatable_line(&l.text) && have.insert(l.text.clone()) {
                            items.push(ExtractedItem { t: l.text.clone(), w: l.who.clone(), k: l.kind.into(), e: String::new(), c: String::new() });
                        }
                    }
                    for (t, w) in &dialogue {
                        if is_translatable_line(t) && have.insert(t.clone()) {
                            items.push(ExtractedItem { t: t.clone(), w: w.clone(), k: "say".into(), e: String::new(), c: String::new() });
                        }
                    }
                    let extracted = tauri::async_runtime::spawn_blocking({
                        let (r, w) = (root.clone(), work.clone());
                        move || crate::translate::unity::unity_extract_strings(&r, &w)
                    })
                    .await
                    .unwrap_or_default();
                    let seen_on_screen = crate::translate::unity::unity_read_seen(&root);
                    for t in strings.iter().chain(seen_on_screen.iter()).chain(extracted.iter()) {
                        if is_translatable_line(t) && have.insert(t.clone()) {
                            items.push(ExtractedItem { t: t.clone(), w: String::new(), k: plain_line_kind(t).into(), e: String::new(), c: String::new() });
                        }
                    }
                    let entry = |t: &str, w: &str, k: &str, f: &str| {
                        let k = if k == "say" && w.is_empty() { "narr" } else { k };
                        serde_json::from_value::<crate::translate::renpy::script::ScriptEntry>(serde_json::json!({ "t": t, "w": w, "v": w, "k": k, "f": f })).ok()
                    };
                    let script: Vec<crate::translate::renpy::script::ScriptEntry> = if story.is_empty() {
                        dialogue.iter().filter_map(|(t, w)| entry(t, w, "say", "")).collect()
                    } else {
                        story.iter().filter(|l| l.kind != "ui").filter_map(|l| entry(&l.text, &l.who, l.kind, &l.file)).collect()
                    };
                    translate_items_pipeline(app_bg.clone(), key_bg.clone(), tracker_bg.clone(), cfg.clone(), vec![(work.clone(), items, script)], false).await?;
                    let ru = read_json_map(&work.join(RENPY_TL_RU));
                    let seed_pairs = unity_seed_pairs(&app_bg);
                    let root_w = root.clone();
                    tauri::async_runtime::spawn_blocking(move || {
                        crate::translate::unity::unity_write_plugin_map(&root_w, &ru, &seed_pairs)?;
                        crate::translate::unity::unity_write_translations(&root_w, &ru, &seed_pairs)
                    })
                    .await
                    .map_err(|e| e.to_string())?
                }
                .await;
                if res.is_ok() {
                    unity_live(&app_bg, &root);
                }
                match res {
                    Ok(cnt) => {
                        tracker_bg.total.store(cnt, Ordering::Relaxed);
                        tracker_bg.translated.store(cnt, Ordering::Relaxed);
                        let cancelled = tracker_bg.cancel.load(Ordering::Relaxed);
                        *tracker_bg.phase.lock().unwrap() = if cancelled { "cancelled".into() } else { "done".into() };
                        tracker_bg.running.store(false, Ordering::Relaxed);
                        emit_progress(&app_bg, &key_bg, &tracker_bg.snapshot(true));
                    }
                    Err(e) => {
                        *tracker_bg.phase.lock().unwrap() = "error".into();
                        *tracker_bg.error.lock().unwrap() = Some(e);
                        tracker_bg.running.store(false, Ordering::Relaxed);
                        emit_progress(&app_bg, &key_bg, &tracker_bg.snapshot(false));
                    }
                }
            });
            return Ok(initial);
        }
        crate::translate::GameEngine::Godot { root, pack, version } => {
            if version.0 != 4 {
                return Err(format!("Игра на Godot {}.{}, а перевод работает только с Godot 4", version.0, version.1));
            }
            let key = job_key(&root);
            let tracker = {
                let mut map = jobs_map().lock().map_err(|_| "lock poisoned")?;
                if let Some(existing) = map.get(&key) {
                    if existing.running.load(Ordering::Relaxed) {
                        return Ok(existing.snapshot(true));
                    }
                }
                let t = Arc::new(JobTracker::new(&engine_kind, &engine_label));
                t.running.store(true, Ordering::Relaxed);
                *t.phase.lock().unwrap_or_else(|e| e.into_inner()) = "extracting".into();
                map.insert(key.clone(), t.clone());
                t
            };
            let initial = tracker.snapshot(true);
            emit_progress(&app, &key, &initial);
            let cfg = load_config(&app);
            let force = reextract.unwrap_or(false);
            tauri::async_runtime::spawn(async move {
                let extracted = tauri::async_runtime::spawn_blocking({
                    let root = root.clone();
                    move || godot_prepare(&root, &pack, version, force)
                })
                .await
                .unwrap_or_else(|e| Err(e.to_string()));
                let res = match extracted {
                    Ok((items, script)) => {
                        let work = crate::translate::godot::work_dir(&root);
                        translate_items_pipeline(app.clone(), key.clone(), tracker.clone(), cfg, vec![(work, items, script)], false).await
                    }
                    Err(e) => Err(e),
                };
                finish_job(&app, &key, &tracker, res);
            });
            Ok(initial)
        }
        crate::translate::GameEngine::Unreal { root, paks_dir, game_dir } => {
            let key = job_key(&root);
            let tracker = {
                let mut map = jobs_map().lock().map_err(|_| "lock poisoned")?;
                if let Some(existing) = map.get(&key) {
                    if existing.running.load(Ordering::Relaxed) {
                        return Ok(existing.snapshot(true));
                    }
                }
                let t = Arc::new(JobTracker::new(&engine_kind, &engine_label));
                t.running.store(true, Ordering::Relaxed);
                *t.phase.lock().unwrap() = "extracting".into();
                map.insert(key.clone(), t.clone());
                t
            };
            let initial = tracker.snapshot(true);
            emit_progress(&app, &key, &initial);
            let cfg = load_config(&app);
            let app_bg = app.clone();
            let key_bg = key.clone();
            let tracker_bg = tracker.clone();
            tauri::async_runtime::spawn(async move {
                let extracted = tauri::async_runtime::spawn_blocking({
                    let pd = paks_dir.clone();
                    let gd = game_dir.clone();
                    move || crate::translate::unreal::extract_unreal_texts(&pd, &gd)
                })
                .await
                .unwrap_or_else(|e| Err(e.to_string()));
                let texts = match extracted {
                    Ok(v) => v,
                    Err(e) => {
                        *tracker_bg.phase.lock().unwrap() = "error".into();
                        *tracker_bg.error.lock().unwrap() = Some(e);
                        tracker_bg.running.store(false, Ordering::Relaxed);
                        emit_progress(&app_bg, &key_bg, &tracker_bg.snapshot(false));
                        return;
                    }
                };
                let mut seen = HashSet::new();
                let mut unique_strings = Vec::new();
                for s in texts.strings() {
                    if is_translatable_line(s) && seen.insert(s.to_string()) {
                        unique_strings.push(s.to_string());
                    }
                }
                if unique_strings.is_empty() {
                    *tracker_bg.phase.lock().unwrap() = "error".into();
                    *tracker_bg.error.lock().unwrap() = Some("В файлах игры не найдено английских строк".into());
                    tracker_bg.running.store(false, Ordering::Relaxed);
                    emit_progress(&app_bg, &key_bg, &tracker_bg.snapshot(false));
                    return;
                }
                let tm_file = tm_path(&app_bg);
                let client = reqwest::Client::builder()
                    .timeout(Duration::from_secs(25))
                    .build()
                    .unwrap_or_else(|_| reqwest::Client::new());
                let total_all = unique_strings.len();
                let genders = unreal_speaker_genders(&texts, &game_dir);
                let (ctx, profiles) = plain_contexts(&unreal_items(&texts, &genders), &genders.names, &crate::translate::renpy::voice::load_game_voices(&game_dir));
                let ctx = Arc::new(ctx);
                let (final_ru, tm_updates) = translate_plain_strings(
                    &app_bg,
                    &client,
                    &cfg,
                    &unique_strings,
                    &tracker_bg,
                    &key_bg,
                    Arc::new(load_game_terms(&game_dir)),
                    Arc::new(genders.names.clone()),
                    ctx.clone(),
                    Arc::new(profiles),
                )
                .await;
                let cancelled = tracker_bg.cancel.load(Ordering::Relaxed);
                let write_res = tauri::async_runtime::spawn_blocking(move || {
                    if let Some(tp) = tm_file {
                        merge_and_save_tm(&tp, &tm_updates);
                    }
                    if !final_ru.is_empty() {
                        let _ = write_json_atomic(&crate::translate::unreal::unreal_ru_path(&paks_dir), &final_ru);
                        let adjust = |o: &str, r: &str, w: &str| unreal_adjust_gender(&genders, &ctx, o, r, w);
                        crate::translate::unreal::write_unreal_patch(&paks_dir, &texts, &final_ru, &adjust, true)?;
                        crate::translate::unreal::unreal_save_meta(&paks_dir, total_all, final_ru.len(), texts.files());
                    }
                    Ok::<(), String>(())
                })
                .await
                .unwrap_or_else(|e| Err(e.to_string()));

                if let Err(e) = write_res {
                    *tracker_bg.phase.lock().unwrap_or_else(|e| e.into_inner()) = "error".into();
                    *tracker_bg.error.lock().unwrap_or_else(|e| e.into_inner()) = Some(e);
                    tracker_bg.running.store(false, Ordering::Relaxed);
                    emit_progress(&app_bg, &key_bg, &tracker_bg.snapshot(false));
                } else if !cancelled && tracker_bg.translated.load(Ordering::Relaxed) == 0 && tracker_bg.failed.load(Ordering::Relaxed) > 0 {
                    *tracker_bg.phase.lock().unwrap_or_else(|e| e.into_inner()) = "error".into();
                    *tracker_bg.error.lock().unwrap_or_else(|e| e.into_inner()) = Some("Не удалось перевести строки (ошибка сети или лимит Google)".into());
                    tracker_bg.running.store(false, Ordering::Relaxed);
                    emit_progress(&app_bg, &key_bg, &tracker_bg.snapshot(false));
                } else {
                    *tracker_bg.phase.lock().unwrap_or_else(|e| e.into_inner()) = if cancelled { "cancelled".into() } else { "done".into() };
                    tracker_bg.running.store(false, Ordering::Relaxed);
                    emit_progress(&app_bg, &key_bg, &tracker_bg.snapshot(true));
                }
            });
            return Ok(initial);
        }
        crate::translate::GameEngine::RenPy { game_dirs: dirs } => {
            for g in &dirs {
                ensure_mod_installed(g)?;
            }
            let key = job_key(&dirs[0]);
            let tracker = {
                let mut map = jobs_map().lock().map_err(|_| "lock poisoned")?;
                if let Some(existing) = map.get(&key) {
                    if existing.running.load(Ordering::Relaxed) {
                        return Ok(existing.snapshot(true));
                    }
                }
                let t = Arc::new(JobTracker::new(&engine_kind, &engine_label));
                t.running.store(true, Ordering::Relaxed);
                *t.phase.lock().unwrap() = "extracting".into();
                map.insert(key.clone(), t.clone());
                t
            };

            let initial = tracker.snapshot(true);
            emit_progress(&app, &key, &initial);

            let cfg = load_config(&app);
            let force_extract = reextract.unwrap_or(false);
            let app_bg = app.clone();
            let dirs_bg = dirs.clone();
            let key_bg = key.clone();
            let tracker_bg = tracker.clone();

            tauri::async_runtime::spawn(async move {
                let per_dir: Vec<(PathBuf, Vec<ExtractedItem>, Vec<crate::translate::renpy::script::ScriptEntry>)> = tauri::async_runtime::spawn_blocking({
                    let ds = dirs_bg.clone();
                    move || {
                        let mut res = Vec::new();
                        for g in ds {
                            let (mut existing, mut script) = if force_extract {
                                (Vec::new(), Vec::new())
                            } else {
                                load_extracted_data(&g)
                            };
                            if existing.is_empty() {
                        let _ = run_game_init_extract(&g);
                        let loaded = load_extracted_data(&g);
                        existing = loaded.0;
                        script = loaded.1;
                    }
                    if existing.is_empty() {
                        let raw = fallback_extract_from_rpy(&g);
                        if !raw.is_empty() {
                            let file_data = ExtractedStringsFile {
                                version: 1,
                                total: raw.len(),
                                strings: raw.clone(),
                                items: Vec::new(),
                                script: Vec::new(),
                            };
                            let _ = write_json_atomic(&g.join(RENPY_TL_STRINGS), &file_data);
                            existing = raw
                                .into_iter()
                                .map(|t| ExtractedItem { t, w: String::new(), k: "say".into(), e: String::new(), c: String::new() })
                                .collect();
                        }
                    }
                    if !existing.is_empty() {
                        res.push((g, existing, script));
                    }
                }
                res
            }
        })
        .await
        .unwrap_or_default();

        let res = translate_items_pipeline(app_bg.clone(), key_bg.clone(), tracker_bg.clone(), cfg, per_dir, force_extract).await;
        finish_job(&app_bg, &key_bg, &tracker_bg, res);
    });

            Ok(initial)
        }
    }
}
