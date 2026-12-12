use std::collections::{BTreeSet, HashMap, HashSet, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};

const RENPY_TL_MOD: &str = include_str!("game/translate.rpy");
const RENPY_BASE_DICT: &str = include_str!("data/base_dict.tsv");
const RENPY_NAMES_DICT: &str = include_str!("data/names_dict.tsv");
/// Пол ещё ~80 тысяч имён без русского написания: имена США и Британии (статистика рождений),
/// имена разных стран из Wikidata и герои наших игр. `U` — имя бывает и мужским, и женским.
const RENPY_NAME_GENDER: &str = include_str!("data/name_gender.tsv");
const RENPY_TL_FILE: &str = "zz_pd_translate.rpy";
const RENPY_TL_PREFIX: &str = "zz_pd_translate.";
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

#[derive(Clone, Serialize, Deserialize)]
pub struct GlossaryEntry {
    pub src: String,
    pub dst: String,
    #[serde(default)]
    pub auto: bool,
}

#[derive(Clone, Serialize)]
pub struct AutoGlossaryResult {
    pub added: usize,
    pub total: usize,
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
    cancel: AtomicBool,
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
            cancel: AtomicBool::new(false),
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

fn base_dict() -> &'static HashMap<&'static str, &'static str> {
    static DICT: OnceLock<HashMap<&'static str, &'static str>> = OnceLock::new();
    DICT.get_or_init(|| {
        let mut m = HashMap::with_capacity(52000);
        for line in RENPY_BASE_DICT.lines() {
            if let Some((k, v)) = line.split_once('\t') {
                if !k.is_empty() && !v.is_empty() {
                    m.insert(k, v);
                }
            }
        }
        m
    })
}

fn names_dict() -> &'static HashMap<&'static str, (&'static str, char)> {
    static NAMES: OnceLock<HashMap<&'static str, (&'static str, char)>> = OnceLock::new();
    NAMES.get_or_init(|| {
        let mut m = HashMap::with_capacity(2700);
        for line in RENPY_NAMES_DICT.lines() {
            let mut parts = line.split('\t');
            if let (Some(k), Some(v)) = (parts.next(), parts.next()) {
                let g = parts.next().and_then(|s| s.chars().next()).unwrap_or('U');
                if !k.is_empty() && !v.is_empty() {
                    m.insert(k, (v, g));
                }
            }
        }
        m
    })
}

fn name_gender_big() -> &'static HashMap<&'static str, char> {
    static NAMES: OnceLock<HashMap<&'static str, char>> = OnceLock::new();
    NAMES.get_or_init(|| {
        RENPY_NAME_GENDER
            .lines()
            .filter_map(|line| line.split_once('\t'))
            .filter_map(|(k, g)| g.chars().next().map(|g| (k, g)))
            .collect()
    })
}

fn fold_latin(s: &str) -> String {
    s.chars()
        .map(|c| match c {
            'à' | 'á' | 'â' | 'ã' | 'ä' | 'å' => 'a',
            'À' | 'Á' | 'Â' | 'Ã' | 'Ä' | 'Å' => 'A',
            'è' | 'é' | 'ê' | 'ë' => 'e',
            'È' | 'É' | 'Ê' | 'Ë' => 'E',
            'ì' | 'í' | 'î' | 'ï' => 'i',
            'Ì' | 'Í' | 'Î' | 'Ï' => 'I',
            'ò' | 'ó' | 'ô' | 'õ' | 'ö' | 'ø' => 'o',
            'Ò' | 'Ó' | 'Ô' | 'Õ' | 'Ö' | 'Ø' => 'O',
            'ù' | 'ú' | 'û' | 'ü' => 'u',
            'Ù' | 'Ú' | 'Û' | 'Ü' => 'U',
            'ý' | 'ÿ' => 'y',
            'Ý' => 'Y',
            'ñ' => 'n',
            'Ñ' => 'N',
            'ç' => 'c',
            'Ç' => 'C',
            _ => c,
        })
        .collect()
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum VoiceRegister {
    Rude,
    Casual,
    Neutral,
    Polite,
    Formal,
}

impl VoiceRegister {
    fn from_str(s: &str) -> Option<Self> {
        match s.trim().to_ascii_lowercase().as_str() {
            "rude" => Some(Self::Rude),
            "casual" => Some(Self::Casual),
            "neutral" => Some(Self::Neutral),
            "polite" => Some(Self::Polite),
            "formal" => Some(Self::Formal),
            _ => None,
        }
    }
}

#[allow(dead_code)]
#[derive(Clone, Debug)]
pub(crate) struct SpeakerProfile {
    register: VoiceRegister,
    profanity: u8,
    slang: u8,
    politeness: f32,
    stutter: f32,
    playful: f32,
    hesitant: f32,
    loud: f32,
    avg_len: f32,
    tsundere: bool,
    warm: bool,
    tics: Vec<String>,
}

impl Default for SpeakerProfile {
    fn default() -> Self {
        Self {
            register: VoiceRegister::Neutral,
            profanity: 1,
            slang: 1,
            politeness: 0.0,
            stutter: 0.0,
            playful: 0.0,
            hesitant: 0.0,
            loud: 0.0,
            avg_len: 40.0,
            tsundere: false,
            warm: false,
            tics: Vec::new(),
        }
    }
}

#[derive(Clone, Debug, Default, Deserialize)]
struct VoiceOverride {
    #[serde(default)]
    register: Option<String>,
    #[serde(default)]
    profanity: Option<u8>,
    #[serde(default)]
    slang: Option<u8>,
}

#[derive(Clone, Debug, Default)]
struct GameVoicesConfig {
    profiles: HashMap<String, VoiceOverride>,
    address: HashMap<String, String>,
}

fn load_game_voices(game_dir: &Path) -> GameVoicesConfig {
    let mut cfg = GameVoicesConfig::default();
    let p = game_dir.join(RENPY_TL_VOICES);
    let Ok(raw) = std::fs::read_to_string(&p) else { return cfg };
    let Ok(val) = serde_json::from_str::<serde_json::Value>(&raw) else {
        log::warn!("failed to parse {}", p.display());
        return cfg;
    };
    let Some(obj) = val.as_object() else { return cfg };
    for (k, v) in obj {
        if k == "address" {
            if let Some(addr_obj) = v.as_object() {
                for (ak, av) in addr_obj {
                    if let Some(s) = av.as_str() {
                        cfg.address.insert(ak.trim().to_ascii_lowercase(), s.trim().to_ascii_lowercase());
                    }
                }
            }
        } else if let Ok(ov) = serde_json::from_value::<VoiceOverride>(v.clone()) {
            cfg.profiles.insert(k.trim().to_ascii_lowercase(), ov);
        }
    }
    cfg
}

fn stable_line_hash(s: &str) -> u64 {
    let mut h: u64 = 0xcbf29ce484222325;
    for b in s.as_bytes() {
        h ^= *b as u64;
        h = h.wrapping_mul(0x100000001b3);
    }
    h
}

fn infer_speaker_profiles(
    items: &[ExtractedItem],
    scene_nsfw: &[bool],
    overrides: &HashMap<String, VoiceOverride>,
) -> HashMap<String, SpeakerProfile> {
    const PROFANE: &[&str] = &["fuck", "fucking", "fucked", "shit", "damn", "bitch", "hell", "bastard", "ass", "asshole", "dumbass"];
    const SLANG: &[&str] = &["gonna", "wanna", "gotta", "ain't", "ya", "y'all", "kinda", "sorta", "dude", "bro", "lol", "whatcha"];
    const POLITE: &[&str] = &["please", "thank you", "sorry", "sir", "ma'am", "would you", "could you", "excuse me", "pardon"];

    let mut per_spk: HashMap<String, Vec<(usize, &str)>> = HashMap::new();
    let mut global_words: HashMap<String, usize> = HashMap::new();
    let mut total_say = 0usize;
    let mut global_sfw_lines = 0usize;
    let mut global_sfw_prof = 0usize;
    let mut global_warm_hits = 0usize;
    for (idx, it) in items.iter().enumerate() {
        if it.k != "say" && !it.k.is_empty() {
            continue;
        }
        let spk = it.w.trim().to_ascii_lowercase();
        if spk.len() <= 1 {
            continue;
        }
        total_say += 1;
        let low_all = en_lower(&it.t);
        if ["glad", "happy", "worry", "alright", "careful", "sweet", "thank", "please", "sorry", "hope"]
            .iter()
            .any(|p| low_all.contains(p))
        {
            global_warm_hits += 1;
        }
        let is_nsfw = scene_nsfw.get(idx).copied().unwrap_or(false);
        if !is_nsfw {
            global_sfw_lines += 1;
            if PROFANE.iter().any(|w| contains_en_word(&low_all, w)) {
                global_sfw_prof += 1;
            }
        }
        per_spk.entry(spk).or_default().push((idx, &it.t));
        for w in it.t.split(|c: char| !c.is_ascii_alphabetic()) {
            if w.len() >= 4 {
                let lw = w.to_ascii_lowercase();
                if !is_stop_word(&lw) {
                    *global_words.entry(lw).or_insert(0) += 1;
                }
            }
        }
    }
    let game_avg_prof = global_sfw_prof as f32 / global_sfw_lines.max(1) as f32;
    let game_avg_warm = global_warm_hits as f32 / total_say.max(1) as f32;
    let mut out = HashMap::new();
    for (spk, lines) in per_spk {
        let n = lines.len().max(1) as f32;
        let mut sfw_n = 0usize;
        let mut prof_c = 0usize;
        let mut slang_c = 0usize;
        let mut pol_c = 0usize;
        let mut stut_c = 0usize;
        let mut play_c = 0usize;
        let mut hes_c = 0usize;
        let mut loud_c = 0usize;
        let mut tsun_c = 0usize;
        let mut warm_c = 0usize;
        let mut len_sum = 0usize;
        let mut spk_words: HashMap<String, usize> = HashMap::new();
        for &(idx, line) in &lines {
            let low = en_lower(line);
            len_sum += line.chars().count();
            if contains_en_word(&low, "hmph") {
                tsun_c += 1;
            }
            if ["glad", "happy", "worry", "alright", "careful", "sweet", "thank", "please", "sorry", "hope"]
                .iter()
                .any(|p| low.contains(p))
            {
                warm_c += 1;
            }
            if !scene_nsfw.get(idx).copied().unwrap_or(false) {
                sfw_n += 1;
                if PROFANE.iter().any(|w| contains_en_word(&low, w)) {
                    prof_c += 1;
                }
            }
            if SLANG.iter().any(|w| contains_en_word(&low, w)) {
                slang_c += 1;
            }
            if POLITE.iter().any(|p| low.contains(p)) {
                pol_c += 1;
            }
            if line.contains('-') && line.split_whitespace().any(|t| {
                let b = t.as_bytes();
                b.len() >= 4 && b[0].is_ascii_alphabetic() && b[1] == b'-' && b[2].eq_ignore_ascii_case(&b[0])
            }) {
                stut_c += 1;
            }
            if line.contains('~') || low.contains("hehe") || low.contains("teehee") || line.contains(":)") || line.contains("<3") {
                play_c += 1;
            }
            if line.contains("...") || contains_en_word(&low, "um") || contains_en_word(&low, "uh") || low.contains("i mean") {
                hes_c += 1;
            }
            if line.contains("!!") || line.contains("?!") {
                loud_c += 1;
            }
            for w in line.split(|c: char| !c.is_ascii_alphabetic()) {
                if w.len() >= 4 {
                    let lw = w.to_ascii_lowercase();
                    if !is_stop_word(&lw) {
                        *spk_words.entry(lw).or_insert(0) += 1;
                    }
                }
            }
        }
        let prof_r = prof_c as f32 / sfw_n.max(1) as f32;
        let slang_r = slang_c as f32 / n;
        let pol_r = pol_c as f32 / n;
        let profanity = if prof_r >= (game_avg_prof * 2.0).max(0.25) {
            3
        } else if prof_r >= (game_avg_prof * 1.4).max(0.16) {
            2
        } else if prof_r >= (game_avg_prof * 0.7).max(0.06) {
            1
        } else {
            0
        };
        let slang = if slang_r >= 0.25 { 3 } else if slang_r >= 0.12 { 2 } else if slang_r >= 0.04 { 1 } else { 0 };
        let register = if profanity >= 2 || (profanity >= 1 && slang >= 3) {
            VoiceRegister::Rude
        } else if slang >= 1 || profanity >= 1 {
            VoiceRegister::Casual
        } else if pol_r >= 0.20 {
            VoiceRegister::Formal
        } else if pol_r >= 0.10 {
            VoiceRegister::Polite
        } else {
            VoiceRegister::Neutral
        };
        let mut tics: Vec<(String, f32)> = Vec::new();
        let total_f = total_say.max(1) as f32;
        for (w, cnt) in spk_words {
            if cnt >= 5 {
                let spk_freq = cnt as f32 / n;
                let glob_freq = (*global_words.get(&w).unwrap_or(&cnt) as f32) / total_f;
                if glob_freq > 0.0 && spk_freq / glob_freq >= 3.0 {
                    tics.push((w, spk_freq / glob_freq));
                }
            }
        }
        tics.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));
        let avg_len = len_sum as f32 / n;
        let warm_r = warm_c as f32 / n;
        let tsundere = tsun_c >= 3;
        let warm = !tsundere && profanity <= 1 && warm_r >= (game_avg_warm * 1.4).max(0.12);
        let mut prof = SpeakerProfile {
            register,
            profanity,
            slang,
            politeness: pol_r,
            stutter: stut_c as f32 / n,
            playful: play_c as f32 / n,
            hesitant: hes_c as f32 / n,
            loud: loud_c as f32 / n,
            avg_len,
            tsundere,
            warm,
            tics: tics.into_iter().take(5).map(|(w, _)| w).collect(),
        };
        if let Some(ov) = overrides.get(&spk) {
            if let Some(r) = ov.register.as_deref().and_then(VoiceRegister::from_str) {
                prof.register = r;
            }
            if let Some(p) = ov.profanity {
                prof.profanity = p.min(3);
            }
            if let Some(sl) = ov.slang {
                prof.slang = sl.min(3);
            }
        }
        out.insert(spk, prof);
    }
    out
}

fn replace_ru_phrase(text: &str, from: &str, to: &str) -> String {
    if from.is_empty() || !text.contains(from) {
        return text.to_string();
    }
    let from_starts_cyr = from.chars().next().map(is_cyrillic_char).unwrap_or(false);
    let from_ends_cyr = from.chars().last().map(is_cyrillic_char).unwrap_or(false);
    let mut out = String::with_capacity(text.len() + 8);
    let mut rest = text;
    while let Some(idx) = rest.find(from) {
        let left_ok = !from_starts_cyr || !prev_is_letter(&out, &rest[..idx]);
        let after = &rest[idx + from.len()..];
        let right_ok = !from_ends_cyr || !after.chars().next().map(is_cyrillic_char).unwrap_or(false);
        if left_ok && right_ok {
            out.push_str(&rest[..idx]);
            out.push_str(to);
        } else {
            out.push_str(&rest[..idx + from.len()]);
        }
        rest = after;
    }
    out.push_str(rest);
    out
}

fn replace_leading_ru_word(text: &str, candidates: &[&str], replacement: &str) -> String {
    let trimmed = text.trim_start();
    let lead_len = text.len() - trimmed.len();
    for &cand in candidates {
        if let Some(rest) = trimmed.strip_prefix(cand) {
            let boundary = rest.is_empty() || !rest.chars().next().map(is_cyrillic_char).unwrap_or(false);
            if boundary {
                return format!("{}{}{}", &text[..lead_len], replacement, rest);
            }
        }
    }
    text.to_string()
}

fn apply_voice_profile_ru(orig: &str, text: &str, profile: &SpeakerProfile, is_vy: bool) -> String {
    let mut s = text.to_string();
    let en_low = en_lower(orig);
    let hash = stable_line_hash(orig);
    let h = (hash & 1) as usize;
    let h3 = (hash % 3) as usize;

    let trim_orig = orig.trim();
    let punct_end: String = trim_orig
        .chars()
        .rev()
        .take_while(|c| matches!(c, '!' | '?' | '.' | '…'))
        .collect::<String>()
        .chars()
        .rev()
        .collect();
    let core_en = trim_orig[..trim_orig.len().saturating_sub(punct_end.len())]
        .trim()
        .replace('’', "'")
        .to_ascii_lowercase();

    let exact_override: Option<&str> = if is_vy {
        None
    } else {
        match core_en.as_str() {
        "fuck you" => Some(if profile.register == VoiceRegister::Rude || profile.profanity >= 2 {
            ["Иди нахуй", "Нахуй иди", "Да иди ты нахуй"][h3]
        } else if matches!(profile.register, VoiceRegister::Polite | VoiceRegister::Formal) {
            ["К чёрту", "Да ну вас", "Отстаньте"][h3]
        } else if profile.profanity >= 1 {
            ["Да иди ты", "Иди к чёрту", "К чёрту тебя"][h3]
        } else {
            ["Да иди ты", "Иди к чёрту", "Да ну тебя"][h3]
        }),
        "fuck off" | "piss off" => Some(if profile.register == VoiceRegister::Rude || profile.profanity >= 2 {
            ["Отъебись", "Вали нахуй", "Отвали нахуй"][h3]
        } else if matches!(profile.register, VoiceRegister::Polite | VoiceRegister::Formal) {
            ["Оставьте меня в покое", "Уйдите отсюда", "Отстаньте"][h3]
        } else {
            ["Отвали", "Отстань", "Вали отсюда"][h3]
        }),
        "go fuck yourself" => Some(if profile.register == VoiceRegister::Rude || profile.profanity >= 2 {
            ["Иди нахуй", "Нахуй иди", "Да иди ты нахуй"][h3]
        } else {
            ["Иди к чёрту", "Да иди ты", "К чёрту тебя"][h3]
        }),
        "shut the fuck up" | "stfu" => Some(if profile.register == VoiceRegister::Rude || profile.profanity >= 2 {
            ["Заткнись нахуй", "Ебало закрой", "Завали хлебало"][h3]
        } else {
            ["Заткнись уже", "Да заткнись ты", "Захлопнись"][h3]
        }),
        "shut up" => Some(if profile.tsundere {
            ["Заткнись уже", "Да замолчи ты", "Молчи"][h3]
        } else if profile.register == VoiceRegister::Rude {
            ["Заткнись", "Захлопнись", "Помолчи уже"][h3]
        } else if profile.warm || matches!(profile.register, VoiceRegister::Polite | VoiceRegister::Formal) {
            ["Тише", "Помолчи", "Да ладно тебе"][h3]
        } else {
            ["Заткнись", "Да заткнись ты", "Замолчи"][h3]
        }),
        "what the fuck" | "wtf" => Some(if profile.register == VoiceRegister::Rude || profile.profanity >= 2 {
            ["Какого хуя", "Чё за херня", "Что за пиздец"][h3]
        } else if matches!(profile.register, VoiceRegister::Polite | VoiceRegister::Formal) {
            ["Что здесь происходит", "Что творится", "Да что это такое"][h3]
        } else {
            ["Какого чёрта", "Что за фигня", "Чё за бред"][h3]
        }),
        "what the hell" => Some(if profile.register == VoiceRegister::Rude {
            ["Какого чёрта", "Чё за хрень", "Чё за фигня"][h3]
        } else if matches!(profile.register, VoiceRegister::Polite | VoiceRegister::Formal) {
            ["Что происходит", "Что здесь творится", "Что за безобразие"][h3]
        } else {
            ["Какого чёрта", "Что за чёрт", "Что вообще происходит"][h3]
        }),
        "whatever" => Some(if profile.register == VoiceRegister::Rude && profile.profanity >= 2 {
            ["Похуй", "Да похуй", "Плевать"][h3]
        } else if profile.tsundere {
            ["Да плевать", "Как хочешь", "Мне без разницы"][h3]
        } else if profile.register == VoiceRegister::Rude || profile.register == VoiceRegister::Casual {
            ["Да пофиг", "Как хочешь", "Ладно, проехали"][h3]
        } else if matches!(profile.register, VoiceRegister::Polite | VoiceRegister::Formal) {
            ["Как угодно", "Не важно", "Пусть будет так"][h3]
        } else {
            ["Как хочешь", "Всё равно", "Не важно"][h3]
        }),
        "i don't care" | "dont care" | "don't care" => Some(if profile.register == VoiceRegister::Rude && profile.profanity >= 2 {
            ["Мне похуй", "Да насрать", "Вообще похуй"][h3]
        } else if profile.tsundere {
            ["Мне вообще плевать", "Да мне всё равно", "Как будто мне есть дело"][h3]
        } else if profile.register == VoiceRegister::Rude || profile.register == VoiceRegister::Casual {
            ["Мне пофиг", "Да плевать", "Мне без разницы"][h3]
        } else {
            ["Мне всё равно", "Меня это не волнует", "Без разницы"][h3]
        }),
        "no way" => Some(if profile.register == VoiceRegister::Rude && profile.profanity >= 2 {
            ["Да ну нахуй", "Чё за бред", "Не может быть"][h3]
        } else if profile.slang >= 2 {
            ["Да ну нафиг", "Ты гонишь", "Да ладно"][h3]
        } else if matches!(profile.register, VoiceRegister::Polite | VoiceRegister::Formal) {
            ["Невероятно", "Не может быть", "Быть того не может"][h3]
        } else {
            ["Да ладно", "Не может быть", "Да ну"][h3]
        }),
        "bullshit" => Some(if profile.register == VoiceRegister::Rude && profile.profanity >= 2 {
            ["Пиздёж", "Хуйня какая-то", "Полный пиздёж"][h3]
        } else if profile.register == VoiceRegister::Rude || profile.register == VoiceRegister::Casual {
            ["Чушь собачья", "Бред какой-то", "Фигня"][h3]
        } else {
            ["Вздор", "Чепуха", "Ерунда"][h3]
        }),
        "damn it" | "dammit" | "goddammit" => Some(if profile.register == VoiceRegister::Rude && profile.profanity >= 2 {
            ["Блядь", "Твою ж мать", "Пиздец"][h3]
        } else if matches!(profile.register, VoiceRegister::Polite | VoiceRegister::Formal) {
            ["Чёрт возьми", "Вот досада", "Проклятье"][h3]
        } else if profile.profanity >= 1 {
            ["Чёрт", "Блин", "Чёрт побери"][h3]
        } else {
            ["Чёрт", "Блин", "Вот чёрт"][h3]
        }),
        "leave me alone" => Some(if profile.register == VoiceRegister::Rude && profile.profanity >= 2 {
            ["Отъебись от меня", "Вали нахуй", "Отвали нахуй"][h3]
        } else if profile.register == VoiceRegister::Rude || profile.tsundere {
            ["Отстань от меня", "Оставь меня в покое", "Отвали"][h3]
        } else if profile.warm || profile.hesitant >= 0.14 {
            ["Пожалуйста, оставь меня", "Оставь меня на минуту", "Не трогай меня сейчас"][h3]
        } else {
            ["Оставь меня в покое", "Отстань от меня", "Дай мне побыть в покое"][h3]
        }),
        "get out" => Some(if profile.register == VoiceRegister::Rude && profile.profanity >= 2 {
            ["Вали нахуй", "Проваливай нахуй", "Уёбывай"][h3]
        } else if profile.register == VoiceRegister::Rude || profile.tsundere {
            ["Вали отсюда", "Проваливай", "Убирайся"][h3]
        } else if matches!(profile.register, VoiceRegister::Polite | VoiceRegister::Formal) {
            ["Пожалуйста, выйдите", "Покиньте комнату", "Уходите"][h3]
        } else {
            ["Уходи", "Выйди отсюда", "Убирайся"][h3]
        }),
        "come on" | "c'mon" => Some(if profile.register == VoiceRegister::Rude || profile.register == VoiceRegister::Casual {
            ["Да ладно", "Ну давай же", "Брось"][h3]
        } else if profile.warm || profile.playful >= 0.15 {
            ["Ну же", "Давай же", "Ну пожалуйста"][h3]
        } else if matches!(profile.register, VoiceRegister::Polite | VoiceRegister::Formal) {
            ["Ну что вы", "Полноте", "Давайте же"][h3]
        } else {
            ["Да ладно", "Ну же", "Давай"][h3]
        }),
        "sorry" | "i'm sorry" => Some(if profile.register == VoiceRegister::Rude && profile.slang >= 2 {
            ["Ладно, сорян", "Ну извини", "Прости, ок"][h3]
        } else if profile.warm || profile.hesitant >= 0.14 {
            ["Прости меня", "Извини, пожалуйста", "Мне правда жаль"][h3]
        } else if matches!(profile.register, VoiceRegister::Polite | VoiceRegister::Formal) {
            ["Приношу извинения", "Прошу прощения", "Извините"][h3]
        } else {
            ["Прости", "Извини", "Мне жаль"][h3]
        }),
        _ => None,
        }
    };
    if let Some(rep) = exact_override {
        return format!("{rep}{punct_end}");
    }

    let is_okay_repeat = en_low.starts_with("okay, okay")
        || en_low.starts_with("okay okay")
        || en_low.starts_with("ok, ok")
        || en_low.starts_with("ok ok");
    let is_yeah_repeat = en_low.starts_with("yeah, yeah")
        || en_low.starts_with("yeah yeah")
        || en_low.starts_with("yeah... yeah")
        || en_low.starts_with("yeah.. yeah");

    if !is_okay_repeat && (en_low.starts_with("okay") || en_low.starts_with("ok,") || en_low.starts_with("ok.") || en_low == "ok") {
        let rep = match profile.register {
            VoiceRegister::Rude => ["Ладно", "Окей"][h],
            VoiceRegister::Casual => ["Окей", "Ладно"][h],
            VoiceRegister::Neutral => ["Хорошо", "Ладно"][h],
            VoiceRegister::Polite | VoiceRegister::Formal => "Хорошо",
        };
        s = replace_leading_ru_word(&s, &["Хорошо", "Ладно", "Окей", "Ну ладно"], rep);
    } else if en_low.starts_with("anyway") {
        let rep = match profile.register {
            VoiceRegister::Rude => "Короче",
            VoiceRegister::Casual => ["Короче", "В общем"][h],
            VoiceRegister::Neutral => "В общем",
            VoiceRegister::Polite | VoiceRegister::Formal => ["Впрочем", "В любом случае"][h],
        };
        s = replace_leading_ru_word(&s, &["Короче", "В общем", "В любом случае", "Так или иначе", "Впрочем", "Ладно"], rep);
    } else if !is_yeah_repeat && en_low.starts_with("yeah") {
        let rep = match profile.register {
            VoiceRegister::Rude | VoiceRegister::Casual => ["Ага", "Да"][h],
            VoiceRegister::Neutral | VoiceRegister::Polite | VoiceRegister::Formal => "Да",
        };
        s = replace_leading_ru_word(&s, &["Да", "Ага"], rep);
    }

    if en_low.starts_with("anyway") {
        let sl = s.to_lowercase();
        if sl.ends_with("ладно?") || sl.ends_with("ладно?!") {
            let rep = if matches!(profile.register, VoiceRegister::Rude | VoiceRegister::Casual) {
                "Короче"
            } else {
                "В общем"
            };
            s = replace_leading_ru_word(&s, &["Ладно"], rep);
        }
    }

    if orig.trim().eq_ignore_ascii_case("what?") {
        if profile.register == VoiceRegister::Rude && (profile.profanity >= 2 || profile.slang >= 2) {
            s = "Чё?".to_string();
        } else {
            s = "Что?".to_string();
        }
    }

    if profile.tsundere {
        for &(from, to) in &[
            ("Пф!", "Хмф!"),
            ("Хм!", "Хмф!"),
            ("Не пойми меня неправильно", "Только не подумай лишнего"),
            ("не пойми меня неправильно", "только не подумай лишнего"),
            ("Дело не в том, что", "Не то чтобы"),
            ("дело не в том, что", "не то чтобы"),
            ("Полагаю,", "Пожалуй,"),
            ("полагаю,", "пожалуй,"),
            ("Что угодно.", "Да плевать."),
            ("Я не забочусь о тебе", "Мне вообще плевать на тебя"),
            ("Я делаю это не ради тебя", "Я это делаю не ради тебя, ясно"),
            ("Не смотри на меня так", "Хватит так на меня пялиться"),
        ] {
            s = replace_ru_phrase(&s, from, to);
        }
        let talking_about_third = ["he's", "she's", "that idiot", "this idiot", "fucking idiot"]
            .iter()
            .any(|p| en_low.contains(p))
            || (contains_en_word(&en_low, "he") || contains_en_word(&en_low, "she") || contains_en_word(&en_low, "him"))
                && !contains_en_word(&en_low, "you");
        if !talking_about_third
            && (contains_en_word(&en_low, "idiot") || contains_en_word(&en_low, "dummy") || contains_en_word(&en_low, "dumbdumb"))
        {
            s = replace_ru_word(&s, "идиот", "балда");
            s = replace_ru_word(&s, "дурак", "балда");
        }
    } else if profile.register == VoiceRegister::Rude {
        for &(from, to) in &[
            ("Однако ", "Но "),
            ("В любом случае, ", "Короче, "),
            ("В любом случае ", "Короче, "),
            ("Тем не менее, ", "Всё равно "),
            ("На самом деле, ", "Реально, "),
            ("Что ты делаешь", "Чё творишь"),
            ("что ты делаешь", "чё творишь"),
            ("Послушай,", "Слышь,"),
            ("послушай,", "слышь,"),
            ("Не глупи", "Не тупи"),
            ("не глупи", "не тупи"),
            ("Прекрати это", "Хватит уже"),
            ("Успокойся", ["Остынь", "Угомонись"][h]),
            ("Ты шутишь", ["Ты гонишь", "Ты издеваешься"][h]),
            ("ты шутишь", ["ты гонишь", "ты издеваешься"][h]),
        ] {
            s = replace_ru_phrase(&s, from, to);
        }
        if en_low.contains("ridiculous") {
            s = replace_ru_phrase(&s, "Это смешно", "Это бред");
            s = replace_ru_phrase(&s, "это смешно", "это бред");
        }
        if profile.slang >= 2 {
            s = replace_ru_phrase(&s, "Я не понимаю", ["Я чё-то не догоняю", "Ничего не понимаю"][h]);
        }
        for &(from, to) in &[
            ("на самом деле не ", "реально не "),
            ("на самом деле нажал", "реально нажал"),
            ("на самом деле хочешь", "реально хочешь"),
            ("на самом деле думаешь", "реально думаешь"),
            ("на самом деле знаешь", "реально знаешь"),
            ("на самом деле сделал", "реально сделал"),
            ("на самом деле сделала", "реально сделала"),
            ("на самом деле это не ", "реально это не "),
        ] {
            s = replace_ru_phrase(&s, from, to);
        }
    } else if profile.warm {
        for &(from, to) in &[
            ("Однако ", "Но "),
            ("Полагаю,", "Думаю,"),
            ("полагаю,", "думаю,"),
            ("Вероятно,", "Наверное,"),
            ("вероятно,", "наверное,"),
            ("Безусловно,", "Конечно,"),
            ("безусловно,", "конечно,"),
            ("Не волнуйся,", "Не переживай,"),
            ("не волнуйся,", "не переживай,"),
            ("Осторожнее", "Будь осторожнее"),
            ("Я понимаю.", ["Я тебя понимаю.", "Понимаю."][h]),
        ] {
            s = replace_ru_phrase(&s, from, to);
        }
    }

    if profile.hesitant >= 0.14 && !matches!(profile.register, VoiceRegister::Rude | VoiceRegister::Formal) {
        s = replace_ru_phrase(&s, "Я не знаю.", ["Я... не знаю.", "Не знаю даже."][h]);
        s = replace_ru_phrase(&s, "Я думаю,", ["Мне кажется,", "Наверное,"][h]);
    } else if profile.playful >= 0.15 && !matches!(profile.register, VoiceRegister::Polite | VoiceRegister::Formal) {
        s = replace_ru_phrase(&s, "Ты серьёзно?", ["Серьёзно что ли?", "Да ладно?"][h]);
        s = replace_ru_phrase(&s, "Неужели?", ["Да ладно?", "Правда что ли?"][h]);
    }

    if matches!(profile.register, VoiceRegister::Polite | VoiceRegister::Formal) {
        for &(bad, good) in &[
            ("чё", "что"),
            ("щас", "сейчас"),
            ("короче", "в общем"),
            ("типа", "словно"),
            ("ваще", "вообще"),
            ("сорян", "извините"),
            ("звиняй", "извините"),
            ("фигня", "ерунда"),
            ("хрень", "ерунда"),
            ("блин", "чёрт"),
            ("чувак", "приятель"),
        ] {
            s = replace_ru_word(&s, bad, good);
        }
    }

    if profile.profanity <= 1 {
        s = s.replace("Б-блядь", "Ч-чёрт").replace("б-блядь", "ч-чёрт");
        for &(hard, soft) in &[
            ("блядь", "чёрт"),
            ("ёбаный", "чёртов"),
            ("ёбаная", "чёртова"),
            ("ёбаное", "чёртово"),
            ("ёбаные", "чёртовы"),
            ("нахуй", "к чёрту"),
            ("охуеть", "ого"),
            ("пиздец", "жесть"),
            ("хуйня", "ерунда"),
            ("ебать", "чёрт"),
        ] {
            s = replace_ru_word(&s, hard, soft);
        }
    }

    s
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
        if !klow.contains(' ') && !klow.contains('.') {
            s = replace_ascii_word(&s, key, target_ru);
            if let Some(first) = target_ru.chars().next() {
                let low_ru = format!("{}{}", first.to_lowercase(), &target_ru[first.len_utf8()..]);
                s = replace_ascii_word(&s, &klow, &low_ru);
            }
        } else if s.contains(key.as_str()) {
            s = s.replace(key.as_str(), target_ru);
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
    speaker_gender(trimmed)
}

fn fix_named_third_person_gender(text: &str, game_genders: &HashMap<String, char>) -> String {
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
            if out.contains(&rn) && !crate::translate::renpy::gender::name_is_not_subject(&out, &rn) {
                out = adjust_pronoun_clauses(&out, &[rn.as_str()], g == 'F');
            }
        }
    }
    out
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
            | "schoolgirl" | "catgirl" | "bunnygirl" | "elfgirl" | "heroine" => {
                return 'F';
            }
            "dad" | "father" | "papa" | "stepdad" | "uncle" | "brother" | "stepbro"
            | "stepbrother" | "bro" | "boy" | "man" | "guy" | "dude" | "mr" | "sir" | "lord"
            | "king" | "prince" | "master" | "husband" | "boyfriend" | "bf" | "son"
            | "grandpa" | "male" => {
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

fn name_dict_lookup(s: &str) -> Option<String> {
    let trimmed = s.trim();
    if trimmed.is_empty() || trimmed.len() > 28 || trimmed.contains(' ') {
        return None;
    }
    let clean = trimmed.trim_matches(|c: char| matches!(c, '.' | ',' | '!' | '?' | ':' | ';'));
    if clean.len() < 2 {
        return None;
    }
    let mut chs = clean.chars();
    let first = chs.next()?;
    if !first.is_ascii_uppercase() {
        return None;
    }
    let rest: String = chs.collect();
    let is_all_caps = rest.chars().all(|c| c.is_ascii_uppercase());
    let key = if is_all_caps {
        format!("{}{}", first, rest.to_ascii_lowercase())
    } else {
        clean.to_string()
    };
    let (hit, _) = names_dict().get(key.as_str()).copied()?;
    let cased = if is_all_caps { hit.to_uppercase() } else { hit.to_string() };
    if clean == trimmed {
        Some(cased)
    } else {
        Some(trimmed.replacen(clean, &cased, 1))
    }
}

fn phrasebook_lookup(s: &str, colloquial: bool, gender: char, scene_nsfw: bool) -> Option<String> {
    let trimmed = s.trim();
    if trimmed.len() > 64 {
        return None;
    }
    let punct_end: String = trimmed
        .chars()
        .rev()
        .take_while(|c| matches!(c, '.' | '!' | '?' | '…'))
        .collect::<String>()
        .chars()
        .rev()
        .collect();
    let core = trimmed.trim_end_matches(|c: char| matches!(c, '.' | '!' | '?' | '…')).trim();
    let low = core.to_ascii_lowercase().replace(['’', '‘'], "'");
    let fem = gender == 'F';
    let ru = match low.as_str() {
        "what the hell" => "Какого чёрта",
        "what the fuck" if colloquial => "Какого хуя",
        "who the fuck" if colloquial => "Кто, блядь",
        "where the fuck" if colloquial => "Где, блядь",
        "why the fuck" if colloquial => "Какого хуя",
        "how the fuck" if colloquial => "Каким хуем",
        "shut the fuck up" if colloquial => "Заткнись нахуй",
        "get the fuck out" if colloquial => "Проваливай нахуй",
        "get the fuck off me" if colloquial => "Отъебись от меня",
        "holy shit" | "holy fuck" if colloquial => "Охуеть",
        "no shit" if colloquial => "Да ладно",
        "oh shit" if colloquial => "Вот дерьмо",
        "bullshit" if colloquial => "Хуйня",
        "fuck yeah" if colloquial => "Да, блядь",
        "hell yeah" => "Ещё бы",
        "hell no" => "Черта с два",
        "fuck no" if colloquial => "Нихуя",
        "fuck off" if colloquial => "Отъебись",
        "fuck you" if colloquial => "Иди нахуй",
        "fuck it" if colloquial => "Да и хуй с ним",
        "oh fuck" if colloquial => "Ох, блядь",
        "fuck me" if colloquial => "Трахни меня",
        "fuck me harder" if colloquial => "Трахни меня жёстче",
        "rail me" | "pound me" if colloquial => "Трахни меня жёстко",
        "breed me" if colloquial => "Кончи в меня до упора",
        "choke me" if colloquial => "Придуши меня",
        "spank me" if colloquial => "Отшлёпай меня",
        "eat me out" if colloquial => "Вылижи меня",
        "ride me" if colloquial => "Оседлай меня",
        "suck it" if colloquial => "Соси",
        "lick it" if colloquial => "Лижи",
        "swallow it" if colloquial && scene_nsfw => "Глотай",
        "swallow it" => "Проглоти это",
        "good slut" | "good little slut" if colloquial => "Хорошая шлюшка",
        "naughty girl" => "Непослушная девочка",
        "bad girl" => "Плохая девочка",
        "dirty girl" if colloquial => "Развратная девочка",
        "dirty slut" | "filthy slut" if colloquial => "Грязная шлюшка",
        "yes, daddy" | "yes daddy" => "Да, папочка",
        "harder, daddy" | "harder daddy" if colloquial => "Сильнее, папочка",
        "please, daddy" | "please daddy" => "Пожалуйста, папочка",
        "yes, mommy" | "yes mommy" => "Да, мамочка",
        "yes, master" | "yes master" => "Да, хозяин",
        "yes, mistress" | "yes mistress" => "Да, госпожа",
        "yes, ma'am" | "yes ma'am" => "Да, мэм",
        "yes, sir" | "yes sir" => "Так точно, сэр",
        "suck my dick" | "suck my cock" | "blow me" if colloquial => "Отсоси мне",
        "cum inside me" | "cum in me" if colloquial => "Кончай в меня",
        "cum inside" if colloquial => "Кончай внутрь",
        "don't pull out" | "dont pull out" if colloquial => "Не вытаскивай",
        "pull out" if colloquial && scene_nsfw => "Вытаскивай",
        "cum for me" if colloquial => "Кончай для меня",
        "cum for us" if colloquial => "Кончай для нас",
        "cum with me" if colloquial => "Кончай со мной",
        "cum on my face" if colloquial => "Кончай мне на лицо",
        "cum on my tits" if colloquial => "Кончай мне на сиськи",
        "enjoy" => "Наслаждайся",
        "enjoying yourself" => "Получаешь удовольствие",
        "i'm in" | "im in" if !scene_nsfw => "Я в деле",
        "you're close" | "youre close" if scene_nsfw => "Ты уже на грани",
        "so close" if scene_nsfw => "Уже почти",
        "w-wait" => "П-погоди",
        "fill me up" if colloquial => "Наполни меня до краёв",
        "spread your legs" if colloquial => "Раздвинь ножки",
        "beg for it" if colloquial => "Умоляй об этом",
        "say my name" => "Назови моё имя",
        "look at me" => "Посмотри на меня",
        "eyes on me" => "Смотри на меня",
        "my eyes are up here" => "Мои глаза вообще-то выше",
        "screw you" if colloquial => "Иди нахуй",
        "piss off" if colloquial => "Отвали",
        "my bad" => "Мой косяк",
        "no way" => "Да ладно",
        "fair enough" => "Справедливо",
        "never mind" | "nevermind" => "Забей",
        "beats me" => "Понятия не имею",
        "you wish" => "Мечтай",
        "spill the beans" | "spill it" => "Выкладывай всё",
        "speak of the devil" => "Лёгок на помине",
        "knock yourself out" => "Валяй, сколько влезет",
        "break a leg" => "Ни пуха ни пера",
        "piece of cake" => "Проще простого",
        "sleep tight" | "sweet dreams" => "Сладких снов",
        "rain check" | "raincheck" => "Перенесём на другой раз",
        "cat got your tongue" => "Язык проглотил",
        "penny for your thoughts" => "О чём задумался",
        "it's on me" | "its on me" | "my treat" => "Я угощаю",
        "on the house" | "it's on the house" => "За счёт заведения",
        "long story short" => "Короче говоря",
        "let's bounce" | "lets bounce" => "Валим отсюда",
        "don't stop" | "dont stop" => "Не останавливайся",
        "keep going" => "Продолжай",
        "just like that" => "Вот так, да",
        "there you go" => "Вот так",
        "there you are" => "А вот и ты",
        "faster" => "Быстрее",
        "harder" => "Сильнее",
        "h-harder" => "С-сильнее",
        "deeper" => "Глубже",
        "locked" => "Заперто",
        "i'm soaking wet" | "im soaking wet" => if fem { "Я вся мокрая" } else { "Я весь мокрый" },
        "slower" => "Медленнее",
        "right there" => "Прямо там",
        "good girl" => "Хорошая девочка",
        "good boy" => "Хороший мальчик",
        "on your knees" => "На колени",
        "take it off" => "Снимай",
        "strip" if colloquial => "Раздевайся",
        "bend over" => "Нагнись",
        "turn around" => "Повернись",
        "lie down" => "Ложись",
        "sit down" => "Садись",
        "come here" => "Иди сюда",
        "follow me" => "За мной",
        "lead the way" => "Веди",
        "kiss me" => "Поцелуй меня",
        "touch me" => "Прикоснись ко мне",
        "hold me" => "Обними меня",
        "close your eyes" => "Закрой глаза",
        "open your mouth" => "Открой рот",
        "hold still" => "Не дёргайся",
        "that feels so good" => "Как же это приятно",
        "it feels so good" => "Так хорошо",
        "you feel so good" => "С тобой так хорошо",
        "i want you" => "Я хочу тебя",
        "i need you" => "Ты мне нужен",
        "i love you" => "Я люблю тебя",
        "i love it" => "Мне безумно нравится",
        "i missed you" => if fem { "Я скучала по тебе" } else { "Я скучал по тебе" },
        "are you kidding me" | "are you kidding" => "Ты издеваешься",
        "you're kidding" | "youre kidding" => "Ты шутишь",
        "are you okay" | "are you ok" => "Ты в порядке",
        "are you sure" => "Точно",
        "are you close" if colloquial => "Ты уже скоро",
        "what's wrong" | "whats wrong" => "Что случилось",
        "what happened" => "Что произошло",
        "leave me alone" => "Оставь меня в покое",
        "get out" => "Убирайся",
        "stop it" => "Прекрати",
        "trust me" => "Доверься мне",
        "i promise" => "Обещаю",
        "i swear" => "Клянусь",
        "i doubt it" => "Сомневаюсь",
        "i guess so" => "Наверное",
        "i think so" => "Думаю, да",
        "i hope so" => "Надеюсь",
        "i know" => "Я знаю",
        "yeah, i know" => "Да, я знаю",
        "you know" => "Ну, знаешь",
        "i see" => "Понятно",
        "i get it" | "got it" => if fem { "Поняла" } else if gender == 'M' { "Понял" } else { "Ясно" },
        "i understand" => "Я понимаю",
        "thank you" | "thanks" => "Спасибо",
        "thanks a lot" | "thank you so much" => "Огромное спасибо",
        "you're welcome" | "youre welcome" => "Пожалуйста",
        "excuse me" => "Извините",
        "you too" => "И тебе",
        "me too" => "Я тоже",
        "me neither" => "Я тоже нет",
        "like this" => "Вот так",
        "that's it" | "thats it" => "Вот и всё",
        "why not" => "Почему бы и нет",
        "not really" => "Не особо",
        "sure thing" => "Без вопросов",
        "have fun" => "Развлекайся",
        "good luck" => "Удачи",
        "you're right" | "youre right" => "Твоя правда",
        "you're the best" | "youre the best" => "Ты просто чудо",
        "wow, look at you" => "Ого, ты только посмотри на себя",
        "let's do it" | "lets do it" | "let's do this" | "lets do this" => "Давай сделаем это",
        "oh yeah" | "oh, yeah" => "О да",
        "yeah, yeah" => "Да-да",
        "oh god" | "oh, god" => "О боже",
        "i don't care" | "i dont care" => "Мне плевать",
        "i don't mind" | "i dont mind" => "Я не против",
        "i don't know" | "i dont know" => "Я не знаю",
        "who cares" => "Кому какое дело",
        "whatever" => "Плевать",
        "seriously" => "Серьёзно",
        "really" => "Правда",
        "cut it out" => "Прекрати",
        "knock it off" => "Хватит уже",
        "hang on" => "Погоди",
        "hold on" => "Подожди",
        "wait up" => "Подожди меня",
        "wait a sec" | "wait a second" => "Секунду",
        "wait a minute" => "Погоди минутку",
        "check this out" => "Зацени",
        "what's up" | "whats up" => "Как дела",
        "sounds good" => "Звучит круто",
        "makes sense" => "Логично",
        "you bet" => "Ещё бы",
        "go ahead" => "Валяй",
        "suit yourself" => "Как хочешь",
        "be my guest" => "Валяй, не стесняйся",
        "big deal" => "Подумаешь",
        "so what" => "И что с того",
        "watch out" => "Осторожно",
        "look out" => "Берегись",
        "come on" | "c'mon" => "Давай же",
        "give me a break" => "Да ну тебя",
        "i'm close" | "im close" if colloquial && scene_nsfw => "Я сейчас кончу",
        "i'm close" | "im close" => "Я уже близко",
        "i'm cumming" | "im cumming" if colloquial => "Я кончаю",
        "i came" if colloquial && scene_nsfw => if fem { "Я кончила" } else { "Я кончил" },
        "i came" => if fem { "Я пришла" } else { "Я пришёл" },
        "i'm wet" | "im wet" if colloquial && scene_nsfw => "Я вся мокрая",
        "i'm so wet" | "im so wet" if colloquial && scene_nsfw => "Я вся такая мокрая",
        "i'm horny" | "im horny" if colloquial => if fem { "Я вся горю" } else { "Я возбуждён" },
        "i'm hard" | "im hard" | "i'm so hard" if colloquial => "У меня так стоит",
        "i'm ready" | "im ready" => if fem { "Я готова" } else { "Я готов" },
        "i'm tired" | "im tired" => if fem { "Я устала" } else { "Я устал" },
        "i'm drunk" | "im drunk" => if fem { "Я пьяна" } else { "Я пьян" },
        "i'm naked" | "im naked" => if fem { "Я голая" } else { "Я голый" },
        "i'm back" | "im back" => if fem { "Я вернулась" } else { "Я вернулся" },
        "i'm done" | "im done" => if fem { "Я закончила" } else { "Я закончил" },
        "i'm sure" | "im sure" => if fem { "Я уверена" } else { "Я уверен" },
        "i'm glad" | "im glad" => if fem { "Я рада" } else { "Я рад" },
        "i'm busy" | "im busy" => if fem { "Я занята" } else { "Я занят" },
        "i'm free" | "im free" => if fem { "Я свободна" } else { "Я свободен" },
        "i'm alone" | "im alone" => if fem { "Я одна" } else { "Я один" },
        "i'm yours" | "im yours" => if fem { "Я твоя" } else { "Я твой" },
        "i'm home" | "im home" => "Я дома",
        "i'm fine" | "im fine" => "Я в порядке",
        "i'm sorry" | "im sorry" => "Прости",
        "i'm scared" | "im scared" => "Мне страшно",
        "i'm serious" | "im serious" => "Я серьёзно",
        "don't move" | "dont move" => "Не двигайся",
        "shut up" => "Заткнись",
        "calm down" => "Успокойся",
        "chill out" => "Расслабься",
        "thank god" => "Слава богу",
        "oh my god" => "Боже мой",
        "of course" => "Конечно",
        "no problem" => "Без проблем",
        "never again" => "Больше никогда",
        "not yet" => "Ещё нет",
        "not bad" => "Неплохо",
        "too bad" => "Очень жаль",
        "so close" => "Так близко",
        "right now" => "Прямо сейчас",
        "let's go" | "lets go" => "Погнали",
        "see you later" | "catch you later" => "Ещё увидимся",
        "see you soon" => "Скоро увидимся",
        "good night" => "Спокойной ночи",
        "good morning" => "Доброе утро",
        "good evening" => "Добрый вечер",
        "who" => "Кто",
        "well" if punct_end.contains('?') => "Ну",
        "well" if punct_end.contains('.') || punct_end.contains('…') => "Ну",
        "huh" if punct_end.contains('?') => "А",
        "huh" => "Хм",
        "deal" if punct_end.contains('?') => "По рукам",
        "deal" if !punct_end.is_empty() => "Договорились",
        "right" if punct_end.contains('?') => "Правда",
        "right" if !punct_end.is_empty() => "Верно",
        "fine" if !punct_end.is_empty() => "Ладно",
        "great" if punct_end == "..." || punct_end == "…" => "Ну отлично",
        "great" => "Отлично",
        "done" => "Готово",
        "true" => "Правда",
        "fair" => "Справедливо",
        "nice" => "Отлично",
        "sweet" if !punct_end.is_empty() => "Класс",
        "perfect" => "Идеально",
        "amazing" => "Потрясающе",
        "wonderful" => "Чудесно",
        "weird" | "strange" | "odd" => "Странно",
        "funny" if !punct_end.is_empty() => "Забавно",
        "crazy" | "insane" if !punct_end.is_empty() => "Безумие",
        "terrible" | "awful" | "horrible" if !punct_end.is_empty() => "Ужасно",
        "wait" => "Подожди",
        "move" if !punct_end.is_empty() => "Шевелись",
        "run" if !punct_end.is_empty() => "Беги",
        "stay" if !punct_end.is_empty() => "Останься",
        "listen" if !punct_end.is_empty() => "Слушай",
        "look" if !punct_end.is_empty() => "Смотри",
        "help" if punct_end.contains('!') => "Помогите",
        "die" if punct_end.contains('!') => "Сдохни",
        "whoa" | "woah" => "Ого",
        "pardon" if punct_end.contains('?') => "Простите",
        "besides" => "К тому же",
        "duh" => "Ещё бы",
        "meh" => "Ну такое",
        "yikes" => "Ой-ой",
        "err" => "Э-э",
        "yeah, right" | "yeah right" => "Ага, щас",
        "as if" => "Щас прям",
        "fat chance" => "Держи карман шире",
        "in your dreams" => "Губу закатай",
        "dream on" => "Мечтай дальше",
        "when pigs fly" => "Когда рак на горе свистнет",
        "like hell" | "like hell i will" => "Черта с два",
        "the hell i will" | "the hell i am" => "Ещё чего",
        "my ass" if colloquial => "Щас прям",
        "bite me" => "Выкуси",
        "kiss my ass" if colloquial => "Поцелуй меня в зад",
        "you don't say" | "you dont say" => "Да что ты говоришь",
        "no shit, sherlock" | "no shit sherlock" if colloquial => "Да ладно, Шерлок",
        "thank you, captain obvious" | "thanks, captain obvious" => "Спасибо, Кэп",
        "color me shocked" | "colour me shocked" | "color me surprised" | "colour me surprised" => "Надо же, какой сюрприз",
        "what a shocker" | "big surprise" => "Вот уж неожиданность",
        "oh, joy" | "oh joy" => "Ну надо же, какое счастье",
        "oh, great" | "oh great" | "just great" => "Ну просто прекрасно",
        "oh, wonderful" | "oh wonderful" => "Чудесно, просто блеск",
        "gee, thanks" | "gee thanks" => "Ну спасибочки",
        "real smooth" | "smooth move" => "Ловко, ничего не скажешь",
        "way to go, genius" | "nice job, genius" | "good job, genius" => "Ну ты гений, конечно",
        "tell me about it" => "И не говори",
        "good one" => "Засчитано",
        "nice try" => "Хорошая попытка",
        "very funny" | "ha-ha, very funny" | "haha, very funny" => "Ага, обхохочешься",
        "look who's talking" | "look whos talking" => "И кто бы говорил",
        "speak for yourself" => "За себя говори",
        "don't push it" | "dont push it" | "don't push your luck" | "dont push your luck" => "Не наглей",
        "get over yourself" => "Корону поправь",
        "read the room" => "Чувствуй момент",
        "weird flex, but okay" | "weird flex, but ok" => "Странный повод для гордости, ну да ладно",
        "weird flex" => "Странные понты",
        "famous last words" => "Ага, сглазь ещё",
        "hold my beer" => "Подержи моё пиво",
        "asking for a friend" => "Друг спрашивает",
        "that's what she said" | "thats what she said" => "Так она и сказала",
        "plot twist" => "Вот это поворот",
        "spoiler alert" => "Осторожно, спойлер",
        "skill issue" => "Дело в кривых руках",
        "no cap" => "Без шуток",
        "deadass" => "На полном серьёзе",
        "touch grass" | "go touch grass" => "Выйди траву потрогай",
        "too much information" | "tmi" => "Лишние подробности",
        "nailed it" => "В точку",
        "beat it" => "Проваливай",
        "busted" if !punct_end.is_empty() => "С поличным",
        "based" if !punct_end.is_empty() => "База",
        "phrasing" if !punct_end.is_empty() => "Звучит двусмысленно",
        "shocking" if punct_end == "." || punct_end == "..." || punct_end == "…" => "Вот уж неожиданность",
        "fascinating" if punct_end == "." || punct_end == "..." || punct_end == "…" => "Увлекательно до жути",
        "psych" | "sike" if punct_end.contains('!') => "Шутка, а вот и нет",
        "jinx" if punct_end.contains('!') => "Одновременно",
        "nuts" if !punct_end.is_empty() => "С ума сойти",
        "oof" => "Уф",
        "sheesh" => "Ничего себе",
        "bruh" => "Ну блин",
        "rip" if !punct_end.is_empty() => "Помянем",
        "oh, you're horny" | "oh, youre horny" | "oh you're horny" | "oh, you're honry" | "oh, youre honry" | "oh you're honry" | "oh, you horny" | "oh, you honry" if colloquial => "Оу, ты хорни",
        "you're horny" | "youre horny" | "you horny" | "you're honry" | "youre honry" | "you honry" | "are you horny" | "are you honry" if colloquial => "Ты хорни",
        "so horny" | "so honry" if colloquial => "Так хорни",
        "horny" | "honry" | "horni" if colloquial && !punct_end.is_empty() => "Хорни",
        "bonk, go to horny jail" | "bonk go to horny jail" => "Бонк, в хорни-тюрьму",
        "go to horny jail" => "В хорни-тюрьму",
        "horny jail" => "Хорни-тюрьма",
        "who asked" => "А кто спрашивал",
        "didn't ask" | "didnt ask" => "Никто не спрашивал",
        "cry about it" => "Поплачь об этом",
        "cope and seethe" => "Терпи и гори",
        "cope" if !punct_end.is_empty() => "Смирись",
        "thanks for nothing" => "Вот уж спасибо",
        "nice going" => "Отлично сработано, ничего не скажешь",
        "say less" => "Ни слова больше",
        "bet" if !punct_end.is_empty() => "Замётано",
        "for real" | "fr" | "fr fr" => "Серьёзно",
        "lmao" | "lmfao" | "rofl" => "Ору",
        "i can't even" | "i cant even" => "У меня просто слов нет",
        "big mood" => "Лютая жиза",
        "mood" if !punct_end.is_empty() => "Жиза",
        "same" if !punct_end.is_empty() => "Жиза",
        "valid" if !punct_end.is_empty() => "По делу",
        "classic" if !punct_end.is_empty() => "Классика",
        "delulu" => "Делюлу",
        "cringe" | "so cringe" | "that's cringe" | "thats cringe" => "Кринж",
        "big yikes" => "Лютая жесть",
        "let him cook" => "Дай ему раздать",
        "let her cook" => "Дай ей раздать",
        "let me cook" => "Дай мне раздать",
        "i'm cooked" | "im cooked" => "Мне хана",
        "we're cooked" | "were cooked" => "Нам хана",
        "you're cooked" | "youre cooked" => "Тебе хана",
        "sus" if !punct_end.is_empty() => "Подозрительно",
        "bussin" | "that's bussin" | "thats bussin" => "Имба",
        "goated" if !punct_end.is_empty() => "Имба",
        "slay" if !punct_end.is_empty() => "Красота",
        "mid" if !punct_end.is_empty() => "Проходняк",
        "real" if !punct_end.is_empty() => "Жиза",
        "cap" if colloquial && !punct_end.is_empty() => "Пиздёж",
        "cap" if !punct_end.is_empty() => "Враньё",
        "bitch" if colloquial && !punct_end.is_empty() => "Блядина",
        "fucking bitch" if colloquial => "Блядина",
        "out of pocket" => "Перебор",
        "unhinged" if !punct_end.is_empty() => "Отбито",
        "bold of you to assume" => "Смелое предположение",
        "don't waste my time" | "dont waste my time" => "Не трать моё время",
        "spare me" => "Избавь меня от этого",
        "save it" => "Оставь при себе",
        "how pathetic" => "Как жалко",
        "pathetic" if !punct_end.is_empty() => "Жалкое зрелище",
        "not my problem" => "Не моя проблема",
        "step aside" => "Отойди с дороги",
        "move along" => "Проходи мимо",
        "as you wish" => "Как пожелаешь",
        "if you insist" => "Если настаиваешь",
        "watch your tone" => "Следи за тоном",
        "know your place" => "Знай своё место",
        "don't test me" | "dont test me" => "Не испытывай моё терпение",
        "none of your business" => "Не твоё дело",
        "stay out of this" => "Не лезь в это",
        "drop it" => "Закрыли тему",
        "i'm here for you" | "im here for you" => "Я рядом",
        "count on me" => "Можешь на меня рассчитывать",
        "you got this" | "you've got this" => "Ты справишься",
        "hang in there" => "Держись",
        "cheer up" => "Не вешай нос",
        "it'll be okay" | "it will be okay" | "everything will be okay" => "Всё будет хорошо",
        "thank goodness" => "Слава богу",
        "don't beat yourself up" | "dont beat yourself up" => "Не кори себя",
        "i owe you one" => "Я перед тобой в долгу",
        "anytime" if !punct_end.is_empty() => "В любое время",
        "go to hell" => "Катись к чёрту",
        "burn in hell" => "Гори в аду",
        "rot in hell" => "Сгниёшь в аду",
        "drop dead" => "Сдохни",
        "how dare you" => "Да как ты смеешь",
        "get your hands off me" => "Убери от меня руки",
        "hands off" => "Руки прочь",
        "back off" => "Отвали",
        "get lost" => "Проваливай",
        "shut your mouth" | "shut your trap" => "Закрой рот",
        "don't mess with me" | "dont mess with me" => "Не связывайся со мной",
        "you'll pay for this" | "youll pay for this" => "Ты за это поплатишься",
        "i've had enough" | "ive had enough" => "С меня хватит",
        "that's the last straw" | "thats the last straw" => "Это последняя капля",
        "what is wrong with you" | "what's wrong with you" | "whats wrong with you" => "Да что с тобой не так",
        "what the hell is wrong with you" => "Какого чёрта с тобой не так",
        "are you out of your mind" => "Ты в своём уме",
        "you piece of shit" if colloquial => "Кусок дерьма",
        "you son of a bitch" if colloquial => "Сукин ты сын",
        "you bastard" if colloquial => "Вот же ублюдок",
        "i'm losing it" | "im losing it" => "У меня уже крыша едет",
        "hehehe" => "Хе-хе-хе",
        "ehehe" => "Э-хе-хе",
        "mwahaha" => "Муа-ха-ха",
        "bahaha" => "Бугага",
        "teehee" => "Хи-хи",
        "don't get the wrong idea" | "dont get the wrong idea" => "Только не подумай лишнего",
        "shut up, idiot" | "shut up idiot" => "Заткнись, придурок",
        "baka" if !punct_end.is_empty() => "Дурак",
        "hmph" => "Хмпф",
        "pervert" if !punct_end.is_empty() => "Извращенец",
        "hurt me" if colloquial => "Сделай мне больно",
        "punish me" if colloquial => "Накажи меня",
        "be rough" | "be rough with me" if colloquial => "Будь со мной пожёстче",
        "use me" if colloquial => "Используй меня",
        "break me" if colloquial => "Сломай меня",
        "ruin me" if colloquial => "Испорть меня",
        "make me beg" if colloquial => "Заставь меня умолять",
        "not enough" | "it's not enough" => "Мне мало",
        "never enough" => "Всегда мало",
        "i need more" | "give me more" => "Мне нужно ещё",
        "all night" => "Всю ночь",
        "round two" => "Второй раунд",
        "can't get enough" | "i can't get enough" => "Никак не могу насытиться",
        "kneel" if !punct_end.is_empty() => "На колени",
        "obey me" => "Подчинись мне",
        "crawl" if !punct_end.is_empty() => "Ползи",
        "who gave you permission" => "Кто тебе вообще разрешил",
        "you belong to me" => "Ты принадлежишь мне",
        "stay back" => "Не подходи",
        "don't hurt me" | "dont hurt me" => "Не делай мне больно",
        "please no" | "please, no" => "Прошу, не надо",
        "get away from me" => "Отойди от меня",
        "forgive me" => "Прости меня",
        "don't leave me" | "dont leave me" => "Не бросай меня",
        "like what you see" => "Нравится то, что видишь",
        "bad boy" => "Плохой мальчик",
        "don't look at me" | "dont look at me" => "Не смотри на меня",
        "gross" if !punct_end.is_empty() => "Фу",
        "figures" if !punct_end.is_empty() => "Ожидаемо",
        "noted" if !punct_end.is_empty() => "Принято",
        _ => return None,
    };
    let cased = match_case(core, ru);
    Some(format!("{cased}{punct_end}"))
}

fn adjust_short_pred_gender_ru(word: &str, female: bool) -> Option<String> {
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
    ];
    const NOUN_STOP_F: &[&str] = &[
        "школа", "сила", "пила", "скала", "стрела", "пчела", "игла", "метла", "смола",
        "акула", "формула", "молекула", "капсула", "гранула", "дела", "тела", "вилла",
        "горилла", "могила", "текила", "перила", "чернила", "правила", "крыла", "зола",
        "пола", "кола", "юла", "тула", "дула", "начала", "мала", "цела", "мила",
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
        if NOUN_STOP_F.contains(&low.as_str()) {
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
                            if let Some(padj) = adjust_short_pred_gender_ru(&tokens[k].0, female) {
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
    }
    out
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

fn prev_is_letter(done: &str, before: &str) -> bool {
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

fn fix_dialogue_ty(orig: &str, text: &str, force_ty: bool, listener: char) -> String {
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
        if s.contains(from) {
            s = s.replace(from, to);
        }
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

fn fix_menu_choice(orig: &str, text: &str) -> String {
    let ot = orig.trim();
    if ot.starts_with('"') || ot.starts_with('\'') {
        return text.to_string();
    }
    const LEADS: &[(&str, &str)] = &[
        ("Поговорите ", "Поговорить "),
        ("Поговори ", "Поговорить "),
        ("Поцелуйте ", "Поцеловать "),
        ("Поцелуй ", "Поцеловать "),
        ("Посмотрите ", "Посмотреть "),
        ("Посмотри ", "Посмотреть "),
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
        ("Будь ", "Быть "),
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
        if let Some(rest) = text.strip_prefix(from) {
            return format!("{to}{rest}");
        }
    }
    crate::translate::renpy::learned::order_to_action(text).unwrap_or_else(|| text.to_string())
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
                        let after = i + 2 + end + 1;
                        if after < b.len() && matches!(b[after], b's' | b'd' | b'f' | b'i' | b'r') {
                            out.push(s[i..=after].to_string());
                            i = after + 1;
                            continue;
                        }
                    }
                } else if i + 1 < b.len() && matches!(b[i + 1], b's' | b'd' | b'f' | b'i' | b'r') {
                    out.push(s[i..=i + 1].to_string());
                    i += 2;
                    continue;
                }
            }
            i += 1;
        }
        out.sort();
        out
    };
    extract(orig) == extract(tr)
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
    for c in t.chars() {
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

fn match_case(orig: &str, ru: &str) -> String {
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

fn builtin_ui_lookup(s: &str) -> Option<&'static str> {
    match s.trim() {
        "Back" => Some("Назад"),
        "History" => Some("История"),
        "Log" => Some("История"),
        "Text Log" => Some("История"),
        "Skip" => Some("Пропуск"),
        "Skipping" => Some("Пропуск"),
        "Auto" => Some("Авто"),
        "Save" => Some("Сохранить"),
        "Q.Save" => Some("Б.Сохр"),
        "Q.Load" => Some("Б.Загр"),
        "Prefs" => Some("Настройки"),
        "Preferences" => Some("Настройки"),
        "Options" => Some("Настройки"),
        "Settings" => Some("Настройки"),
        "Load" => Some("Загрузить"),
        "Start" => Some("Начать"),
        "New Game" => Some("Новая игра"),
        "Continue" => Some("Продолжить"),
        "Main Menu" => Some("Главное меню"),
        "Return" => Some("Назад"),
        "Gallery" => Some("Галерея"),
        "Music" => Some("Музыка"),
        "Music Room" => Some("Музыка"),
        "Replay" => Some("Повтор"),
        "End Replay" => Some("Завершить повтор"),
        "Extras" => Some("Дополнительно"),
        "Credits" => Some("Титры"),
        "Help" => Some("Помощь"),
        "About" => Some("Об игре"),
        "Quit" => Some("Выход"),
        "Exit" => Some("Выход"),
        "Yes" => Some("Да"),
        "No" => Some("Нет"),
        "Cancel" => Some("Отмена"),
        "Confirm" => Some("Подтвердить"),
        "Close" => Some("Закрыть"),
        "Apply" => Some("Применить"),
        "Reset" => Some("Сбросить"),
        "Default" => Some("По умолчанию"),
        "Defaults" => Some("По умолчанию"),
        "On" => Some("Вкл."),
        "Off" => Some("Выкл."),
        "Enabled" => Some("Включено"),
        "Disabled" => Some("Отключено"),
        "Disable" => Some("Отключить"),
        "Empty Slot" => Some("Пустой слот"),
        "empty slot" => Some("пустой слот"),
        "Download Sync" => Some("Скачать из облака"),
        "Upload Sync" => Some("Загрузить в облако"),
        "Automatic saves" => Some("Автосохранения"),
        "Auto saves" => Some("Автосохранения"),
        "Quick saves" => Some("Быстрые сохранения"),
        "Page {}" => Some("Страница {}"),
        "Display" => Some("Экран"),
        "Window" => Some("В окне"),
        "Fullscreen" => Some("Полный экран"),
        "Rollback Side" => Some("Сторона отката"),
        "Left" => Some("Слева"),
        "Right" => Some("Справа"),
        "Unseen Text" => Some("Непрочитанный текст"),
        "After Choices" => Some("После выборов"),
        "Transitions" => Some("Переходы"),
        "Text Speed" => Some("Скорость текста"),
        "Auto-Forward Time" => Some("Авточтение"),
        "Music Volume" => Some("Громкость музыки"),
        "Sound Volume" => Some("Громкость звуков"),
        "Voice Volume" => Some("Громкость голоса"),
        "Test" => Some("Тест"),
        "Mute All" => Some("Без звука"),
        "Mute" => Some("Без звука"),
        "Unmute" => Some("Вкл. звук"),
        "Language" => Some("Язык"),
        "Accessibility" => Some("Спецвозможности"),
        "Self-Voicing" => Some("Озвучка текста"),
        "Clipboard Voicing" => Some("Озвучка буфера"),
        "Debug Voicing" => Some("Отладка озвучки"),
        "Font Override" => Some("Замена шрифта"),
        "Text Size Scaling" => Some("Размер текста"),
        "Line Spacing Scaling" => Some("Межстрочный интервал"),
        "Audio when minimized" => Some("Звук в свёрнутом окне"),
        "Audio when unfocused" => Some("Звук в фоне"),
        "Keyboard" => Some("Клавиатура"),
        "Mouse" => Some("Мышь"),
        "Gamepad" => Some("Геймпад"),
        "Calibrate" => Some("Калибровка"),
        "Enter" => Some("Enter"),
        "Space" => Some("Пробел"),
        "Arrow Keys" => Some("Стрелки"),
        "Escape" => Some("Escape"),
        "Ctrl" => Some("Ctrl"),
        "Tab" => Some("Tab"),
        "Page Up" => Some("Page Up"),
        "Page Down" => Some("Page Down"),
        "Left Click" => Some("Левая кнопка мыши"),
        "Middle Click" => Some("Средняя кнопка мыши"),
        "Right Click" => Some("Правая кнопка мыши"),
        "Mouse Wheel Up" => Some("Колесо мыши вверх"),
        "Mouse Wheel Down" => Some("Колесо мыши вниз"),
        "Right Trigger\nA/Bottom Button" => Some("Правый триггер\nA / Нижняя кнопка"),
        "Left Trigger\nLeft Shoulder" => Some("Левый триггер\nЛевый бампер"),
        "Right Shoulder" => Some("Правый бампер"),
        "D-Pad, Sticks" => Some("Крестовина, стики"),
        "Start, Guide" => Some("Start, Guide"),
        "Y/Top Button" => Some("Y / Верхняя кнопка"),
        "Advances dialogue and activates the interface." => Some("Листает диалог и активирует интерфейс."),
        "Advances dialogue without selecting choices." => Some("Листает диалог без выбора вариантов."),
        "Navigate the interface." => Some("Навигация по интерфейсу."),
        "Accesses the game menu." => Some("Открывает игровое меню."),
        "Skips dialogue while held down." => Some("Пропускает диалог при удержании."),
        "Toggles dialogue skipping." => Some("Включает/выключает пропуск диалогов."),
        "Rolls back to earlier dialogue." => Some("Откат к предыдущему диалогу."),
        "Rolls forward to later dialogue." => Some("Переход вперёд к более позднему диалогу."),
        "Hides the user interface." => Some("Скрывает интерфейс."),
        "Takes a screenshot." => Some("Делает скриншот."),
        "Toggles assistive {a=https://www.renpy.org/l/voicing}self-voicing{/a}." => Some("Включает/выключает {a=https://www.renpy.org/l/voicing}озвучку текста{/a}."),
        "Opens the accessibility menu." => Some("Открывает меню спецвозможностей."),
        "The dialogue history is empty." => Some("История диалогов пуста."),
        "Are you sure?" => Some("Вы уверены?"),
        "Are you sure you want to quit?" => Some("Вы уверены, что хотите выйти?"),
        "Are you sure you want to overwrite your save?" => Some("Перезаписать сохранение?"),
        "Are you sure you want to delete this save?" => Some("Удалить это сохранение?"),
        "Loading will lose unsaved progress.\nAre you sure you want to do this?" => Some("Несохранённый прогресс будет потерян.\nПродолжить загрузку?"),
        "Are you sure you want to return to the main menu?\nThis will lose unsaved progress." => Some("Вернуться в главное меню?\nНесохранённый прогресс будет потерян."),
        "Are you sure you want to end the replay?" => Some("Завершить повтор?"),
        "Are you sure you want to begin skipping?" => Some("Начать пропуск?"),
        "Are you sure you want to skip to the next choice?" => Some("Пропустить до следующего выбора?"),
        "Are you sure you want to skip unseen dialogue to the next choice?" => Some("Пропустить непрочитанный диалог до следующего выбора?"),
        "Saved." => Some("Сохранено."),
        "Quick save complete." => Some("Быстрое сохранение выполнено."),
        "Cannot save." => Some("Невозможно сохранить."),
        "Cannot quick save." => Some("Невозможно сделать быстрое сохранение."),
        "Saving..." => Some("Сохранение..."),
        "Syncing..." => Some("Синхронизация..."),
        "Synchronization complete." => Some("Синхронизация завершена."),
        _ => None,
    }
}

fn base_dict_lookup(s: &str) -> Option<String> {
    let trimmed = s.trim();
    if trimmed.is_empty() || trimmed.len() > 28 || trimmed.contains(' ') {
        return None;
    }
    let clean = trimmed.trim_matches(|c: char| matches!(c, '.' | ',' | '!' | '?' | ':' | ';'));
    if clean.is_empty() {
        return None;
    }
    let dict = base_dict();
    let lower = clean.to_ascii_lowercase();
    let hit = dict.get(lower.as_str()).copied()?;
    let cased = match_case(clean, hit);
    if clean == trimmed {
        Some(cased)
    } else {
        Some(trimmed.replacen(clean, &cased, 1))
    }
}

fn is_cyrillic_char(c: char) -> bool {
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

fn contains_en_word(haystack_lower: &str, word: &str) -> bool {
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
        if en_low.contains("why the hell not") {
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
        if out.contains(", чёрт возьми,") {
            let repl = if en_low.contains("fuck") {
                if hash % 2 == 0 { ", блядь," } else { ", чёрт," }
            } else if hash % 2 == 0 {
                ", блин,"
            } else {
                ", чёрт,"
            };
            out = out.replace(", чёрт возьми,", repl);
        }
        if out.contains(", чёрт возьми") {
            let repl = if en_low.contains("fuck") {
                if hash % 2 == 0 { ", блядь" } else { ", чёрт" }
            } else if hash % 2 == 0 {
                ", блин"
            } else {
                ", чёрт"
            };
            out = out.replace(", чёрт возьми", repl);
        }
        if en_low.contains("dammit")
            || en_low.contains("goddammit")
            || en_low.contains("damn it")
            || en_low.contains("god damn it")
        {
            let cap = if hash % 2 == 0 { "Чёрт" } else { "Блин" };
            let low = if hash % 2 == 0 { "чёрт" } else { "блин" };
            out = out.replace("Чёрт возьми", cap).replace("чёрт возьми", low);
        }
        if contains_en_word(&en_low, "hell") && out.contains("чёрт возьми,") {
            out = out.replace("чёрт возьми,", "чёрт,");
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
    for &(from, to) in YO_RULES {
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
        if orig_low_calq.contains("my bad") {
            s = replace_ru_phrase(&s, "Мой плохой", "Мой косяк");
            s = replace_ru_phrase(&s, "мой плохой", "мой косяк");
        }
        if orig_low_calq.contains("no problem") && !s.to_lowercase().contains("у меня нет проблем") {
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
                } else {
                    s = replace_ru_word(&s, from, to);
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
        if s.contains(bad) {
            s = s.replace(bad, good);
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
                    let left_ok = !prev_is_letter(&out, &rest[..idx]);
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
    if orig_no_tags.trim_end().ends_with('~') && !s.trim_end().ends_with('~') {
        s.push('~');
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
    if en_low.contains("piece of cake") {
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

pub(crate) const LINE_MOOD_COUNT: usize = 30;

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum LineMood {
    Neutral = 0,
    Formal = 1,
    Cold = 2,
    Warm = 3,
    Playful = 4,
    Flirty = 5,
    Quiet = 6,
    Tsundere = 7,
    Angry = 8,
    Unhinged = 9,
    Scared = 10,
    Sad = 11,
    Aroused = 12,
    Masochist = 13,
    Nympho = 14,
    Dominant = 15,
    Yandere = 16,
    Smart = 17,
    FamilyIntimate = 18,
    Strict = 19,
    Sarcastic = 20,
    Kuudere = 21,
    Gyaru = 22,
    Goth = 23,
    Tech = 24,
    Catgirl = 25,
    Puppy = 26,
    Rich = 27,
    Tomboy = 28,
    Milf = 29,
}

impl LineMood {
    pub(crate) fn from_index(idx: usize) -> Self {
        match idx {
            1 => Self::Formal,
            2 => Self::Cold,
            3 => Self::Warm,
            4 => Self::Playful,
            5 => Self::Flirty,
            6 => Self::Quiet,
            7 => Self::Tsundere,
            8 => Self::Angry,
            9 => Self::Unhinged,
            10 => Self::Scared,
            11 => Self::Sad,
            12 => Self::Aroused,
            13 => Self::Masochist,
            14 => Self::Nympho,
            15 => Self::Dominant,
            16 => Self::Yandere,
            17 => Self::Smart,
            18 => Self::FamilyIntimate,
            19 => Self::Strict,
            20 => Self::Sarcastic,
            21 => Self::Kuudere,
            22 => Self::Gyaru,
            23 => Self::Goth,
            24 => Self::Tech,
            25 => Self::Catgirl,
            26 => Self::Puppy,
            27 => Self::Rich,
            28 => Self::Tomboy,
            29 => Self::Milf,
            _ => Self::Neutral,
        }
    }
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

fn find_en_stretched_trigger(orig: &str) -> Option<(String, usize, usize)> {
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

fn detect_en_leading_stutter(orig: &str) -> usize {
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

pub(crate) fn score_line_moods(orig: &str) -> [u16; LINE_MOOD_COUNT] {
    let mut sc = [0u16; LINE_MOOD_COUNT];
    let low = en_lower(orig);

    const FORMAL_PHRASES: &[&str] = &[
        "excuse me", "allow me", "if you please", "my apologies", "with respect",
    ];
    const FORMAL_WORDS: &[&str] = &[
        "sir", "ma'am", "madam", "pardon", "certainly", "indeed", "perhaps",
        "however", "furthermore", "shall", "apologies", "regards", "kindly", "unfortunately",
    ];
    for &p in FORMAL_PHRASES {
        if low.contains(p) { sc[LineMood::Formal as usize] += 2; }
    }
    for &w in FORMAL_WORDS {
        if contains_en_word(&low, w) { sc[LineMood::Formal as usize] += 2; }
    }

    const COLD_PHRASES: &[&str] = &[
        "don't waste my time", "doesn't concern", "not my problem", "as you wish",
        "if you insist", "move along", "step aside", "spare me", "how pathetic",
        "watch your tone", "know your place", "you bore me", "don't test me",
        "none of your business", "stay out of this", "save it",
    ];
    const COLD_WORDS: &[&str] = &[
        "irrelevant", "dismissed", "predictable", "meaningless", "pointless", "disappointing",
    ];
    for &p in COLD_PHRASES {
        if low.contains(p) { sc[LineMood::Cold as usize] += 3; }
    }
    for &w in COLD_WORDS {
        if contains_en_word(&low, w) { sc[LineMood::Cold as usize] += 2; }
    }

    const WARM_PHRASES: &[&str] = &[
        "i'm here for you", "count on me", "you got this", "you've got this",
        "hang in there", "cheer up", "it'll be okay", "everything will be okay",
        "thank goodness", "so proud of you", "don't beat yourself up", "means a lot to me",
        "glad you're okay", "take care of yourself", "i owe you one",
    ];
    const WARM_WORDS: &[&str] = &["sweetheart", "darling", "kind", "gentle", "grateful"];
    for &p in WARM_PHRASES {
        if low.contains(p) { sc[LineMood::Warm as usize] += 3; }
    }
    for &w in WARM_WORDS {
        if contains_en_word(&low, w) { sc[LineMood::Warm as usize] += 2; }
    }

    if orig.contains("???") || orig.contains("?!") || orig.contains("!?") {
        sc[LineMood::Playful as usize] += 2;
    }
    if find_en_stretched_trigger(orig).is_some() {
        sc[LineMood::Playful as usize] += 3;
    }
    const PLAYFUL_WORDS: &[&str] = &[
        "lmao", "lmfao", "rofl", "lol", "bruh", "wtf", "bro", "dude", "fr",
        "cringe", "simp", "delulu", "rizz", "sus", "kinda", "gonna", "wanna", "nope", "yep",
    ];
    for &w in PLAYFUL_WORDS {
        if contains_en_word(&low, w) { sc[LineMood::Playful as usize] += 2; }
    }
    if low.contains("no cap") || low.contains("deadass") || low.contains("some kind of joke") {
        sc[LineMood::Playful as usize] += 3;
    }

    const FLIRTY_PHRASES: &[&str] = &[
        "my eyes are up here", "like what you see", "bad boy", "checking me out",
        "hitting on me", "aren't you cute", "you're cute", "looking handsome",
    ];
    const FLIRTY_WORDS: &[&str] = &[
        "wink", "naughty", "tempting", "teasing", "stud", "sweetcheeks", "buttercup", "flirt", "handsome",
    ];
    for &p in FLIRTY_PHRASES {
        if low.contains(p) { sc[LineMood::Flirty as usize] += 3; }
    }
    for &w in FLIRTY_WORDS {
        if contains_en_word(&low, w) { sc[LineMood::Flirty as usize] += 2; }
    }

    if detect_en_leading_stutter(orig) > 0 {
        sc[LineMood::Quiet as usize] += 3;
    }
    const QUIET_PHRASES: &[&str] = &[
        "um...", "uh...", "don't look at me", "i shouldn't", "is it okay",
        "too loud", "so embarrassing", "sorry...", "excuse me...",
    ];
    const QUIET_WORDS: &[&str] = &[
        "shy", "timid", "blush", "blushes", "whisper", "whispers", "mumble", "quietly", "nervous",
    ];
    for &p in QUIET_PHRASES {
        if low.contains(p) { sc[LineMood::Quiet as usize] += 3; }
    }
    for &w in QUIET_WORDS {
        if contains_en_word(&low, w) { sc[LineMood::Quiet as usize] += 2; }
    }

    const TSUNDERE_PHRASES: &[&str] = &[
        "it's not like i", "not like i", "don't get the wrong idea", "didn't do it for you",
        "shut up, idiot", "shut up idiot", "whatever, idiot", "you idiot", "you pervert",
    ];
    const TSUNDERE_WORDS: &[&str] = &["baka", "hmph", "pervert", "shameless", "dummy", "moron"];
    for &p in TSUNDERE_PHRASES {
        if low.contains(p) { sc[LineMood::Tsundere as usize] += 4; }
    }
    for &w in TSUNDERE_WORDS {
        if contains_en_word(&low, w) { sc[LineMood::Tsundere as usize] += 3; }
    }

    const ANGRY_PHRASES: &[&str] = &[
        "go to hell", "burn in hell", "rot in hell", "drop dead", "i'll kill you", "how dare you",
        "get your hands off", "hands off", "shut your mouth", "shut your trap", "you'll pay for this",
        "don't mess with me", "i've had enough", "last straw", "out of your mind",
        "what the hell is wrong with you", "piece of shit", "son of a bitch",
        "fuck off", "fuck you", "shut the fuck up", "get the fuck out", "piss off",
    ];
    for &p in ANGRY_PHRASES {
        if low.contains(p) { sc[LineMood::Angry as usize] += 4; }
    }
    if contains_en_word(&low, "bastard") || contains_en_word(&low, "furious") {
        sc[LineMood::Angry as usize] += 3;
    }
    let alpha_cnt = orig.chars().filter(|c| c.is_ascii_alphabetic()).count();
    let upper_cnt = orig.chars().filter(|c| c.is_ascii_uppercase()).count();
    if alpha_cnt >= 8 && upper_cnt * 10 >= alpha_cnt * 8 && orig.contains('!') {
        sc[LineMood::Angry as usize] += 3;
    }

    const UNHINGED_PHRASES: &[&str] = &[
        "hehehe", "mwahaha", "bahaha", "ehehe", "batshit", "apeshit", "fucked in the head",
        "screw loose", "watch it burn", "watch the world burn", "i'm losing it", "lost my mind",
        "out of my mind", "i'm gonna snap", "about to snap",
    ];
    const UNHINGED_WORDS: &[&str] = &["psycho", "maniac", "lunatic", "unhinged", "feral", "deranged"];
    for &p in UNHINGED_PHRASES {
        if low.contains(p) { sc[LineMood::Unhinged as usize] += 4; }
    }
    for &w in UNHINGED_WORDS {
        if contains_en_word(&low, w) { sc[LineMood::Unhinged as usize] += 3; }
    }

    const SCARED_PHRASES: &[&str] = &[
        "stay back", "don't hurt me", "please no", "please, no", "get away from me",
        "what was that", "don't kill", "have mercy", "help me",
    ];
    const SCARED_WORDS: &[&str] = &["terrified", "scared", "trembling", "shaking", "panic", "frightened"];
    for &p in SCARED_PHRASES {
        if low.contains(p) { sc[LineMood::Scared as usize] += 4; }
    }
    for &w in SCARED_WORDS {
        if contains_en_word(&low, w) { sc[LineMood::Scared as usize] += 3; }
    }

    const SAD_PHRASES: &[&str] = &[
        "forgive me", "i failed", "it hurts", "don't leave me", "all alone",
        "nobody cares", "why did you", "i miss you", "breaks my heart",
    ];
    const SAD_WORDS: &[&str] = &["crying", "tears", "sobs", "sob", "hopeless", "lonely", "miserable"];
    for &p in SAD_PHRASES {
        if low.contains(p) { sc[LineMood::Sad as usize] += 3; }
    }
    for &w in SAD_WORDS {
        if contains_en_word(&low, w) { sc[LineMood::Sad as usize] += 2; }
    }

    const AROUSED_PHRASES: &[&str] = &[
        "so wet", "i'm wet", "turn me on", "turned on", "so hot", "want you so bad",
        "touch me", "kiss me", "can't hold back", "driving me crazy", "so horny", "you're horny",
        "feeling horny", "i'm horny",
    ];
    const AROUSED_WORDS: &[&str] = &[
        "horny", "honry", "horni", "throbbing", "aching", "panting", "moan", "moans", "aroused", "lust",
    ];
    for &p in AROUSED_PHRASES {
        if low.contains(p) { sc[LineMood::Aroused as usize] += 3; }
    }
    for &w in AROUSED_WORDS {
        if contains_en_word(&low, w) { sc[LineMood::Aroused as usize] += 3; }
    }

    const MASOCHIST_PHRASES: &[&str] = &[
        "hurt me", "punish me", "spank me", "choke me", "slap me", "be rough",
        "use me", "break me", "ruin me", "make me beg", "i deserve it",
        "good slut", "yes, master", "yes, daddy", "own me", "harder, daddy",
        "treat me like", "your toy", "your pet", "your bitch", "your slut",
        "hit me", "beat me", "step on me", "whip me", "tie me up", "collar me",
        "leash me", "use my body", "do whatever you want to me", "i'm your toy",
        "i'm your slut", "i'm your bitch", "i'm worthless", "i'm pathetic",
        "harder please", "make it hurt", "i love the pain", "mark me", "leave a mark",
    ];
    const MASOCHIST_WORDS: &[&str] = &["rougher", "degrade", "humiliate", "masochist", "submissive"];
    for &p in MASOCHIST_PHRASES {
        if low.contains(p) { sc[LineMood::Masochist as usize] += 4; }
    }
    for &w in MASOCHIST_WORDS {
        if contains_en_word(&low, w) { sc[LineMood::Masochist as usize] += 4; }
    }

    const NYMPHO_PHRASES: &[&str] = &[
        "not enough", "never enough", "need more", "want more", "give me more",
        "round two", "all night", "don't stop", "keep going", "can't get enough",
        "every hole", "breed me", "fill me up", "fill me", "cum inside",
        "so hungry for", "starved for", "again and again", "fuck me again",
        "one more round", "don't pull out", "put it back in", "need your cock",
        "need it inside", "can't stop cumming", "make me cum again", "so deep",
        "stretch me", "use all of me", "milk me", "drain me", "every drop",
        "never stop", "all day", "more please", "harder, faster",
    ];
    const NYMPHO_WORDS: &[&str] = &["insatiable", "craving", "nympho", "nonstop", "addicted"];
    for &p in NYMPHO_PHRASES {
        if low.contains(p) { sc[LineMood::Nympho as usize] += 4; }
    }
    for &w in NYMPHO_WORDS {
        if contains_en_word(&low, w) { sc[LineMood::Nympho as usize] += 4; }
    }

    const DOMINANT_PHRASES: &[&str] = &[
        "on your knees", "beg for it", "beg me", "who gave you permission",
        "speak when spoken to", "you belong to me", "my pet", "my toy",
        "good boy", "good girl", "be a good", "pathetic little", "serve me",
        "do as i say", "do as you're told", "kiss my feet", "lick it", "obey me",
    ];
    const DOMINANT_WORDS: &[&str] = &["kneel", "obey", "crawl", "pathetically", "submit", "mistress"];
    for &p in DOMINANT_PHRASES {
        if low.contains(p) { sc[LineMood::Dominant as usize] += 4; }
    }
    for &w in DOMINANT_WORDS {
        if contains_en_word(&low, w) { sc[LineMood::Dominant as usize] += 3; }
    }

    const YANDERE_PHRASES: &[&str] = &[
        "only mine", "you're only mine", "mine forever", "nobody else can have you",
        "no one else can have you", "if anyone touches you", "i'll kill anyone",
        "don't look at other", "only look at me", "never let you go",
        "you can't leave me", "never leave me", "we'll be together forever",
        "forever together", "they don't deserve you", "watched you sleep",
        "always watching you", "you belong only to me", "only have eyes for me",
        "i'll never forgive her", "stay with me forever",
    ];
    const YANDERE_WORDS: &[&str] = &["yandere", "obsessed", "obsession", "possessive"];
    for &p in YANDERE_PHRASES {
        if low.contains(p) { sc[LineMood::Yandere as usize] += 4; }
    }
    for &w in YANDERE_WORDS {
        if contains_en_word(&low, w) { sc[LineMood::Yandere as usize] += 4; }
    }

    const SMART_PHRASES: &[&str] = &[
        "technically speaking", "statistically speaking", "according to", "in theory",
        "as expected", "makes logical sense", "the probability", "if my calculations",
        "from a scientific", "empirical evidence", "statistically", "theoretically",
    ];
    const SMART_WORDS: &[&str] = &[
        "hypothesis", "logically", "equation", "formula", "algorithm", "specimen",
        "phenomenon", "intriguing", "predictable", "calculating", "analytical",
        "empirical", "deduction", "quantum", "theorem", "neurological",
    ];
    for &p in SMART_PHRASES {
        if low.contains(p) { sc[LineMood::Smart as usize] += 3; }
    }
    for &w in SMART_WORDS {
        if contains_en_word(&low, w) { sc[LineMood::Smart as usize] += 3; }
    }

    const FAMILY_INTIMATE_PHRASES: &[&str] = &[
        "big brother", "little brother", "big sis", "little sis", "big sister", "little sister",
        "stepbro", "stepsis", "stepbrother", "stepsister", "step-brother", "step-sister",
        "stepmom", "step-mom", "stepmother", "stepdad", "step-dad", "stepfather",
        "my aunt", "auntie", "my cousin", "step-cousin",
        "we're siblings", "we are siblings", "we're family", "we are family",
        "we're related", "we are related", "not blood related", "not really related",
        "you're my brother", "you're my sister", "i'm your sister", "i'm your brother",
        "i'm your mom", "i'm your aunt", "mom will hear", "dad will hear",
        "don't tell mom", "don't tell dad", "our little secret", "keep this between us",
        "what if mom finds out", "what if dad finds out", "if anyone finds out",
        "we shouldn't be doing this", "under the same roof", "in the next room",
        "door is unlocked", "lock the door", "they'll hear us", "they might hear",
        "onii-chan", "onee-chan", "oniichan", "oneechan",
    ];
    for &p in FAMILY_INTIMATE_PHRASES {
        if low.contains(p) { sc[LineMood::FamilyIntimate as usize] += 4; }
    }

    const STRICT_PHRASES: &[&str] = &[
        "against the rules", "follow the rules", "unacceptable", "behave yourself",
        "mind your manners", "pay attention", "no excuses", "that's an order",
        "disappointed in you", "do it properly", "stop slacking", "straighten up",
        "enough nonsense", "see me after class", "in my office", "zero tolerance",
        "this is your final warning", "not tolerated",
    ];
    const STRICT_WORDS: &[&str] = &["detention", "discipline", "inappropriate", "disgraceful", "reprimand", "punctual"];
    for &p in STRICT_PHRASES {
        if low.contains(p) { sc[LineMood::Strict as usize] += 4; }
    }
    for &w in STRICT_WORDS {
        if contains_en_word(&low, w) { sc[LineMood::Strict as usize] += 3; }
    }

    const SARCASTIC_PHRASES: &[&str] = &[
        "oh, brilliant", "how original", "genius idea", "no shit", "what a surprise",
        "color me surprised", "gee, thanks", "oh, really now", "good luck with that",
        "cry me a river", "boo hoo", "yeah, right", "sure, whatever you say",
        "shocking, truly", "my hero", "slow clap",
    ];
    const SARCASTIC_WORDS: &[&str] = &["sarcasm", "sarcastic", "shocking", "brilliant"];
    for &p in SARCASTIC_PHRASES {
        if low.contains(p) { sc[LineMood::Sarcastic as usize] += 4; }
    }
    for &w in SARCASTIC_WORDS {
        if contains_en_word(&low, w) { sc[LineMood::Sarcastic as usize] += 2; }
    }

    const KUUDERE_PHRASES: &[&str] = &[
        "waste of time", "doesn't matter", "as you wish", "if you insist",
        "suit yourself", "not interested", "how tedious", "how troublesome",
        "how bothersome", "meaningless", "irrelevant",
    ];
    const KUUDERE_WORDS: &[&str] = &["irrelevant", "pointless", "tedious", "troublesome", "bothersome", "indifferent"];
    for &p in KUUDERE_PHRASES {
        if low.contains(p) { sc[LineMood::Kuudere as usize] += 3; }
    }
    for &w in KUUDERE_WORDS {
        if contains_en_word(&low, w) { sc[LineMood::Kuudere as usize] += 3; }
    }

    const GYARU_PHRASES: &[&str] = &[
        "omg", "spill the tea", "like, totally", "for realsies", "so extra",
        "party hard", "total vibe", "omg no way", "you're so cute",
    ];
    const GYARU_WORDS: &[&str] = &["bestie", "totes", "vibes", "slay", "lowkey", "highkey", "adorbs", "hottie", "selfie"];
    for &p in GYARU_PHRASES {
        if low.contains(p) { sc[LineMood::Gyaru as usize] += 3; }
    }
    for &w in GYARU_WORDS {
        if contains_en_word(&low, w) { sc[LineMood::Gyaru as usize] += 3; }
    }

    const GOTH_PHRASES: &[&str] = &[
        "dead inside", "black soul", "eternal night", "the void", "meaningless existence",
        "so bleak", "pain is beauty", "into the abyss", "darkness consumes",
    ];
    const GOTH_WORDS: &[&str] = &[
        "abyss", "macabre", "gothic", "cemetery", "graveyard", "existential",
        "conformist", "normie", "bleak", "morbid", "nihilism", "mortal",
    ];
    for &p in GOTH_PHRASES {
        if low.contains(p) { sc[LineMood::Goth as usize] += 4; }
    }
    for &w in GOTH_WORDS {
        if contains_en_word(&low, w) { sc[LineMood::Goth as usize] += 3; }
    }

    const TECH_PHRASES: &[&str] = &[
        "stack overflow", "frame rate", "gg ez", "source code", "in the code",
        "fix the bug", "hack the", "boot up", "reboot the", "hardcoded",
    ];
    const TECH_WORDS: &[&str] = &[
        "debugging", "debug", "compiler", "compile", "codebase", "firewall",
        "exploit", "backdoor", "decrypt", "encryption", "syntax", "runtime",
        "segfault", "glitch", "buggy", "kernel", "localhost", "database",
        "deploy", "overclock", "lagging", "speedrun", "nerfed", "buffed",
        "noob", "afk", "respawn", "hacker", "coding", "programmer",
    ];
    for &p in TECH_PHRASES {
        if low.contains(p) { sc[LineMood::Tech as usize] += 4; }
    }
    for &w in TECH_WORDS {
        if contains_en_word(&low, w) { sc[LineMood::Tech as usize] += 3; }
    }

    const CATGIRL_PHRASES: &[&str] = &[
        "scratch behind", "behind my ears", "pet my head", "my tail", "my ears",
        "don't touch my tail", "head pats", "headpats", "purrs softly",
    ];
    const CATGIRL_WORDS: &[&str] = &[
        "nya", "nyaa", "nyaaa", "nyan", "meow", "purr", "purrs", "purring",
        "catnip", "headpat", "hisses", "neko", "kitty",
    ];
    for &p in CATGIRL_PHRASES {
        if low.contains(p) { sc[LineMood::Catgirl as usize] += 4; }
    }
    for &w in CATGIRL_WORDS {
        if contains_en_word(&low, w) { sc[LineMood::Catgirl as usize] += 4; }
    }

    const PUPPY_PHRASES: &[&str] = &[
        "good puppy", "little puppy", "your puppy", "wag my tail", "wagging my tail",
        "belly rub", "belly rubs", "good doggy", "be a good dog", "collar and leash",
        "welcome home", "pat my head",
    ];
    const PUPPY_WORDS: &[&str] = &["woof", "arf", "bark", "barks", "walkies", "doggy", "puppy"];
    for &p in PUPPY_PHRASES {
        if low.contains(p) { sc[LineMood::Puppy as usize] += 4; }
    }
    for &w in PUPPY_WORDS {
        if contains_en_word(&low, w) { sc[LineMood::Puppy as usize] += 4; }
    }

    const RICH_PHRASES: &[&str] = &[
        "beneath me", "my estate", "my butler", "my chauffeur", "filthy rich",
        "money can buy", "how tacky", "how pedestrian", "high society", "ohoho", "ohohoho",
    ];
    const RICH_WORDS: &[&str] = &["peasant", "commoner", "commoners", "uncultured", "vulgar", "plebeian", "champagne", "tacky"];
    for &p in RICH_PHRASES {
        if low.contains(p) { sc[LineMood::Rich as usize] += 4; }
    }
    for &w in RICH_WORDS {
        if contains_en_word(&low, w) { sc[LineMood::Rich as usize] += 3; }
    }

    const TOMBOY_PHRASES: &[&str] = &[
        "arm wrestle", "spar with me", "kick your ass", "beat your ass", "bring it on",
        "don't underestimate me", "hit the gym", "bench press", "race you", "chicken out",
        "bet you can't", "let's spar",
    ];
    const TOMBOY_WORDS: &[&str] = &["sparring", "pushups", "workout", "wimp", "wuss", "tomboy"];
    for &p in TOMBOY_PHRASES {
        if low.contains(p) { sc[LineMood::Tomboy as usize] += 4; }
    }
    for &w in TOMBOY_WORDS {
        if contains_en_word(&low, w) { sc[LineMood::Tomboy as usize] += 3; }
    }

    const MILF_PHRASES: &[&str] = &[
        "ara ara", "ara-ara", "my, my", "come to mommy", "let mommy", "mommy's",
        "be a dear", "young man", "youth these days", "let me take care of you",
        "poor thing", "oh, you're blushing", "such a naughty",
    ];
    for &p in MILF_PHRASES {
        if low.contains(p) { sc[LineMood::Milf as usize] += 4; }
    }

    sc
}

pub(crate) fn best_mood_from_scores(sc: &[u16; LINE_MOOD_COUNT]) -> (LineMood, u16) {
    let mut best_idx = 0usize;
    let mut best_val = 0u16;
    for (idx, &v) in sc.iter().enumerate().skip(1) {
        if v > best_val {
            best_val = v;
            best_idx = idx;
        }
    }
    (LineMood::from_index(best_idx), best_val)
}

fn detect_line_mood(orig: &str) -> LineMood {
    let sc = score_line_moods(orig);
    let (m, v) = best_mood_from_scores(&sc);
    if v >= 2 { m } else { LineMood::Neutral }
}

pub(crate) fn apply_sprite_emotion_scores(emo: &str, sc: &mut [u16; LINE_MOOD_COUNT]) {
    if emo.trim().is_empty() {
        return;
    }
    let low = emo.to_ascii_lowercase();
    let has = |toks: &[&str]| toks.iter().any(|t| low.contains(t));
    if has(&["angry", "mad", "furious", "rage", "pissed", "glare", "annoyed", "scowl"]) {
        sc[LineMood::Angry as usize] += 4;
    }
    if has(&["smirk", "grin", "tease", "wink", "flirt", "playful", "mischief"]) {
        sc[LineMood::Flirty as usize] += 3;
        sc[LineMood::Playful as usize] += 2;
    }
    if has(&["blush", "shy", "embarrass", "nervous", "timid", "sweat", "bashful"]) {
        sc[LineMood::Quiet as usize] += 3;
    }
    if has(&["sad", "cry", "crying", "tears", "depress", "hurt", "gloom", "frown"]) {
        sc[LineMood::Sad as usize] += 4;
    }
    if has(&["scared", "fear", "shock", "panic", "terrif", "afraid", "surprise"]) {
        sc[LineMood::Scared as usize] += 4;
    }
    if has(&["cold", "stoic", "stern", "bored", "aloof", "serious", "icy"]) {
        sc[LineMood::Cold as usize] += 3;
    }
    if has(&["strict", "stern", "glare", "cross", "disapprove"]) {
        sc[LineMood::Strict as usize] += 3;
    }
    if has(&["yandere", "obsess", "manic", "crazy", "psycho", "dark_smile"]) {
        sc[LineMood::Yandere as usize] += 4;
    }
    if has(&["think", "ponder", "glasses", "curious", "analyze"]) {
        sc[LineMood::Smart as usize] += 2;
    }
    if has(&["smug", "eyeroll", "skeptic", "unimpressed", "sarcas"]) {
        sc[LineMood::Sarcastic as usize] += 3;
    }
    if has(&["blank", "deadpan", "stoic", "expressionless", "kuudere"]) {
        sc[LineMood::Kuudere as usize] += 3;
    }
    if has(&["goth", "gloomy", "brood"]) {
        sc[LineMood::Goth as usize] += 3;
    }
    if has(&["neko", "cat", "meow"]) {
        sc[LineMood::Catgirl as usize] += 3;
    }
    if has(&["happy", "smile", "warm", "gentle", "kind", "laugh", "cheerful"]) {
        sc[LineMood::Warm as usize] += 3;
    }
    if has(&["crazy", "yandere", "insane", "maniac", "psycho", "evil", "creepy", "unhinged"]) {
        sc[LineMood::Unhinged as usize] += 4;
    }
    if has(&["horny", "aroused", "ahegao", "lust", "lewd", "pant", "orgasm", "cum", "naked", "nude"]) {
        sc[LineMood::Aroused as usize] += 4;
    }
    if has(&["pout", "tsun"]) {
        sc[LineMood::Tsundere as usize] += 3;
    }
    if has(&["dom", "smug", "command", "dominant"]) {
        sc[LineMood::Dominant as usize] += 3;
    }
}

fn infer_dynamic_moods(items: &[ExtractedItem]) -> Vec<LineMood> {
    const WINDOW_SIZE: usize = 16;
    let mut windows: HashMap<String, VecDeque<[u16; LINE_MOOD_COUNT]>> = HashMap::new();
    let mut out = Vec::with_capacity(items.len());
    let mut prev_mood = LineMood::Neutral;
    for it in items {
        let mut sc = score_line_moods(&it.t);
        apply_sprite_emotion_scores(&it.e, &mut sc);
        let (line_mood, line_val) = best_mood_from_scores(&sc);
        if it.k != "say" || it.w.trim().is_empty() {
            let chosen = if line_val >= 2 { line_mood } else { LineMood::Neutral };
            prev_mood = chosen;
            out.push(chosen);
            continue;
        }
        let key = it.w.trim().to_ascii_lowercase();
        let win = windows.entry(key).or_insert_with(|| VecDeque::with_capacity(WINDOW_SIZE + 1));
        if win.len() >= WINDOW_SIZE {
            win.pop_front();
        }
        win.push_back(sc);

        let chosen = if line_val >= 3 {
            line_mood
        } else {
            let trimmed_low = it.t.trim().to_ascii_lowercase();
            let is_short_ambiguous = trimmed_low.len() <= 24
                && matches!(
                    trimmed_low.trim_end_matches(&['.', '!', '?', '…'][..]),
                    "fine" | "sure" | "whatever" | "really" | "oh, really" | "if you say so"
                        | "how nice" | "okay" | "ok" | "yes" | "more" | "please"
                );
            if is_short_ambiguous && prev_mood != LineMood::Neutral {
                match prev_mood {
                    LineMood::Angry | LineMood::Cold | LineMood::Tsundere | LineMood::Strict | LineMood::Kuudere | LineMood::Goth => LineMood::Cold,
                    LineMood::Aroused
                    | LineMood::Masochist
                    | LineMood::Nympho
                    | LineMood::Dominant
                    | LineMood::Flirty
                    | LineMood::Playful
                    | LineMood::Yandere
                    | LineMood::FamilyIntimate
                    | LineMood::Sarcastic
                    | LineMood::Gyaru
                    | LineMood::Catgirl
                    | LineMood::Puppy
                    | LineMood::Tomboy
                    | LineMood::Milf => prev_mood,
                    _ => LineMood::Neutral,
                }
            } else {
                let mut agg = [0u32; LINE_MOOD_COUNT];
                let mut total_w = 0u32;
                for (pos, entry) in win.iter().enumerate() {
                    let recency = (pos as u32) + 1;
                    for idx in 1..LINE_MOOD_COUNT {
                        let v = (entry[idx] as u32) * recency;
                        agg[idx] += v;
                        total_w += v;
                    }
                }
                let mut best_idx = 0usize;
                let mut best_w = 0u32;
                for (idx, &v) in agg.iter().enumerate().skip(1) {
                    if v > best_w {
                        best_w = v;
                        best_idx = idx;
                    }
                }
                if best_w >= 8 && total_w > 0 && best_w * 100 >= total_w * 35 {
                    LineMood::from_index(best_idx)
                } else if line_val >= 2 {
                    line_mood
                } else {
                    LineMood::Neutral
                }
            }
        };
        prev_mood = chosen;
        out.push(chosen);
    }
    out
}

fn apply_playful_tone_ru(orig: &str, text: &str) -> String {
    let low = en_lower(orig);
    let emphatic_q = orig.contains("???") || orig.contains("?!") || orig.contains("!?") || find_en_stretched_trigger(orig).is_some();
    let mut s = text.to_string();

    if low.contains("joke") || low.contains("kidding") {
        if emphatic_q || contains_en_word(&low, "lmao") || contains_en_word(&low, "lol") || contains_en_word(&low, "bro") || contains_en_word(&low, "bruh") {
            s = s.replace("это какая-то шутка", "это чё, рофл такой");
            s = s.replace("Это какая-то шутка", "Это чё, рофл такой");
            s = s.replace("какая-то шутка", "рофл какой-то");
            s = s.replace("это шутка", "это рофл");
            s = s.replace("Это шутка", "Это рофл");
        }
    }
    if emphatic_q || contains_en_word(&low, "wtf") || contains_en_word(&low, "bro") || contains_en_word(&low, "bruh") || contains_en_word(&low, "dude") {
        for &(from, to) in &[
            ("Что за ", "Чё за "),
            ("что за ", "чё за "),
            ("Что происходит", "Чё происходит"),
            ("что происходит", "чё происходит"),
            ("Что ты делаешь", "Чё ты делаешь"),
            ("что ты делаешь", "чё ты делаешь"),
            ("Что случилось", "Чё случилось"),
            ("что случилось", "чё случилось"),
            ("Это что,", "Это чё,"),
            ("это что,", "это чё,"),
            ("Это что ", "Это чё "),
            ("это что ", "это чё "),
            ("Что это за ", "Чё это за "),
            ("что это за ", "чё это за "),
        ] {
            if s.contains(from) {
                s = s.replace(from, to);
            }
        }
    }
    if low.contains("for real") || contains_en_word(&low, "fr") || low.contains("seriously??") || low.contains("seriously?!") {
        s = s.replace("Ты серьёзно", "Ты реально").replace("ты серьёзно", "ты реально");
    }
    if low.contains("insane") || low.contains("crazy") || low.contains("nuts") {
        if emphatic_q || orig.contains("!!!") || contains_en_word(&low, "bro") || contains_en_word(&low, "dude") {
            s = s.replace("Это безумие", "Это жесть").replace("это безумие", "это жесть");
        }
    }
    if orig.contains("!!!") || emphatic_q || contains_en_word(&low, "wtf") || contains_en_word(&low, "lmao") {
        s = s.replace("Я не могу в это поверить", "Я вообще в шоке");
    }
    s
}

fn apply_angry_unhinged_ru(orig: &str, text: &str, colloquial: bool) -> String {
    let mut s = text.to_string();
    let low = en_lower(orig);
    for &(from, to) in &[
        ("Убирайся отсюда", "Вали отсюда"),
        ("убирайся отсюда", "вали отсюда"),
        ("Что с тобой не так", "Да что с тобой не так"),
        ("Не смей", "Даже не смей"),
        ("Вы сошли с ума", "Ты совсем с ума сошёл"),
        ("вы сошли с ума", "ты совсем с ума сошёл"),
        ("Ты сошёл с ума", "Ты вообще с катушек слетел"),
        ("Прекрати это", "Хватит уже"),
        ("Оставь меня в покое", "Отстань от меня"),
        ("Я ненавижу тебя", "Ненавижу тебя"),
    ] {
        if s.contains(from) {
            s = s.replace(from, to);
        }
    }
    if orig.contains('!') && low.contains("don't touch me") {
        s = s.replace("Не трогай меня", "Руки убери");
    }
    if colloquial && (low.contains("batshit") || low.contains("apeshit") || low.contains("fucked in the head")) {
        s = s.replace("совсем сумасшедший", "на всю голову ебанутый");
        s = s.replace("полностью сумасшедший", "на всю голову ебанутый");
    }
    s
}

fn apply_character_flavor_ru(orig: &str, text: &str, mood: LineMood, colloquial: bool) -> String {
    let mut s = text.to_string();
    match mood {
        LineMood::Tsundere => {
            for &(from, to) in &[
                ("Не то чтобы я ", "Не подумай, что я "),
                ("не то чтобы я ", "не подумай, что я "),
                ("Не пойми неправильно", "Только не подумай лишнего"),
                ("не пойми неправильно", "только не подумай лишнего"),
                ("Заткнись, идиот", "Заткнись, придурок"),
            ] {
                if s.contains(from) {
                    s = s.replace(from, to);
                }
            }
        }
        LineMood::Quiet => {
            for &(from, to) in &[
                ("Извините, но", "Прости, но"),
                ("Не смотрите на меня", "Не смотри на меня"),
            ] {
                if s.contains(from) {
                    s = s.replace(from, to);
                }
            }
        }
        LineMood::Warm => {
            for &(from, to) in &[
                ("Не волнуйся", "Не переживай"),
                ("не волнуйся", "не переживай"),
                ("Всё будет в порядке", "Всё будет хорошо"),
                ("всё будет в порядке", "всё будет хорошо"),
                ("Я всегда рядом с тобой", "Я всегда рядом"),
                ("Береги себя", "Пожалуйста, береги себя"),
            ] {
                if s.contains(from) {
                    s = s.replace(from, to);
                }
            }
        }
        LineMood::Masochist if colloquial => {
            let h = (stable_line_hash(orig) & 1) as usize;
            for &(from, to) in &[
                ("Сделай мне больно", ["Делай мне больно", "Сделай мне ещё больнее"][h]),
                ("Используй меня как хочешь", "Пользуйся мной как хочешь"),
                ("Накажи меня", ["Накажи меня как следует", "Накажи меня"][h]),
                ("Не сдерживайся", ["Не жалей меня", "Не сдерживайся"][h]),
                ("Я этого заслуживаю", "Я это заслуживаю"),
                ("Я твоя игрушка", "Делай со мной что хочешь, я твоя игрушка"),
            ] {
                if s.contains(from) {
                    s = s.replace(from, to);
                }
            }
        }
        LineMood::Nympho if colloquial => {
            let h = (stable_line_hash(orig) & 1) as usize;
            for &(from, to) in &[
                ("Этого недостаточно", ["Мне всё ещё мало", "Мне этого мало"][h]),
                ("этого недостаточно", ["мне всё ещё мало", "мне этого мало"][h]),
                ("Я не могу насытиться", "Мне всё мало и мало"),
                ("Не останавливайся", ["Только не останавливайся", "Не останавливайся, ещё"][h]),
                ("не останавливайся", ["только не останавливайся", "не останавливайся, ещё"][h]),
                ("Дай мне больше", ["Мне нужно ещё", "Дай мне ещё"][h]),
                ("Я хочу больше", ["Хочу ещё", "Мне нужно ещё"][h]),
                ("Наполни меня", ["Кончи в меня", "Залей меня"][h]),
            ] {
                s = replace_ru_phrase(&s, from, to);
            }
        }
        LineMood::Yandere => {
            let h = (stable_line_hash(orig) & 1) as usize;
            for &(from, to) in &[
                ("Ты принадлежишь только мне", ["Ты принадлежишь мне", "Ты никому больше не достанешься"][h]),
                ("Никогда не оставляй меня", ["Никогда меня не бросай", "Ты никуда от меня не уйдёшь"][h]),
                ("Не смотри на других", "Смотри только на меня"),
                ("Мы будем вместе навсегда", "Мы теперь всегда будем вместе"),
                ("Я люблю тебя больше всех", "Никто не полюбит тебя так, как я"),
            ] {
                s = replace_ru_phrase(&s, from, to);
            }
        }
        LineMood::Smart => {
            for &(from, to) in &[
                ("Как и ожидалось", "Вполне предсказуемо"),
                ("как и ожидалось", "вполне предсказуемо"),
                ("Это имеет смысл", "Это вполне логично"),
                ("это имеет смысл", "это вполне логично"),
                ("Это очень интересно", "Любопытно"),
                ("Я так и знал", "Это было очевидно"),
                ("Я так и знала", "Это было очевидно"),
            ] {
                if s.contains(from) {
                    s = s.replace(from, to);
                }
            }
        }
        LineMood::FamilyIntimate if colloquial => {
            let h = (stable_line_hash(orig) & 1) as usize;
            for &(from, to) in &[
                ("Старший брат", "Братик"),
                ("старший брат", "братик"),
                ("Младший брат", "Братик"),
                ("младший брат", "братик"),
                ("Младшая сестра", "Сестрёнка"),
                ("младшая сестра", "сестрёнка"),
                ("Сводный брат", "Братик"),
                ("сводный брат", "братик"),
                ("Сводная сестра", "Сестрёнка"),
                ("сводная сестра", "сестрёнка"),
                ("Наш маленький секрет", ["Пусть это останется между нами", "Это наш секрет"][h]),
                ("наш маленький секрет", ["пусть это останется между нами", "это наш секрет"][h]),
                ("Мы не должны этого делать", ["Нам вообще-то нельзя", "Нам нельзя этого делать"][h]),
                ("мы не должны этого делать", ["нам вообще-то нельзя", "нам нельзя этого делать"][h]),
                ("Что, если мама узнает", "А если мама узнает"),
                ("Что если мама узнает", "А если мама узнает"),
                ("Что, если папа узнает", "А если папа узнает"),
                ("Что если папа узнает", "А если папа узнает"),
                ("Мама может услышать", "Тише, мама услышит"),
                ("Папа может услышать", "Тише, папа услышит"),
                ("Они могут услышать", "Тише, нас услышат"),
                ("Не говори маме", "Только маме ни слова"),
                ("Не говори папе", "Только папе ни слова"),
                ("Никому не говори", "Только никому ни слова"),
                ("Мы родственники", ["Мы же родня", "Мы же одна семья"][h]),
                ("Мы не кровные родственники", "Мы же не родные по крови"),
                ("Мы брат и сестра", "Мы же брат и сестра"),
                ("Дверь не заперта", "Дверь ведь не заперта"),
                ("Запри дверь", "Закрой дверь на замок"),
                ("В соседней комнате", "За стенкой"),
                ("в соседней комнате", "за стенкой"),
                ("Что мы делаем", "Что мы вообще творим"),
            ] {
                if s.contains(from) {
                    s = s.replace(from, to);
                }
            }
        }
        LineMood::Strict => {
            for &(from, to) in &[
                ("Это неприемлемо", "Это никуда не годится"),
                ("это неприемлемо", "это никуда не годится"),
                ("Никаких оправданий", "Оправдания не принимаются"),
                ("Следи за своими манерами", "Веди себя прилично"),
                ("Хватит бездельничать", "Хватит отлынивать"),
                ("Делай это правильно", "Делай как положено"),
                ("Это приказ", "Это не обсуждается"),
            ] {
                s = replace_ru_phrase(&s, from, to);
            }
            if !s.contains("Обрати внимание на") {
                s = replace_ru_phrase(&s, "Обрати внимание", "Слушай внимательно");
            }
        }
        LineMood::Sarcastic => {
            let h = (stable_line_hash(orig) & 1) as usize;
            for &(from, to) in &[
                ("Какая неожиданность", ["Ну надо же, какой сюрприз", "Вот это неожиданность"][h]),
                ("Удачи с этим", "Ну-ну, удачи с этим"),
                ("Поплачь мне реку", "Ой, да ладно, не ной"),
                ("О, блестяще", ["Ну просто блеск", "Гениально"][h]),
                ("Как оригинально", ["Ну очень оригинально", "Вот это оригинальность"][h]),
                ("Да, конечно", ["Ага, конечно", "Ну да, конечно"][h]),
            ] {
                if s.contains(from) {
                    s = s.replace(from, to);
                }
            }
        }
        LineMood::Kuudere => {
            let h = (stable_line_hash(orig) & 1) as usize;
            for &(from, to) in &[
                ("Пустая трата времени", ["Зря время тратим", "Пустая трата времени"][h]),
                ("Как пожелаешь", ["Как хочешь", "Дело твоё"][h]),
                ("Меня это не интересует", "Мне это неинтересно"),
                ("Это не имеет значения", "Неважно"),
                ("Как утомительно", "Какая морока"),
                ("Я понимаю.", "Ясно."),
            ] {
                if s.contains(from) {
                    s = s.replace(from, to);
                }
            }
        }
        LineMood::Gyaru if colloquial => {
            let h = (stable_line_hash(orig) & 1) as usize;
            for &(from, to) in &[
                ("О боже мой", ["Офигеть", "Божечки"][h]),
                ("Это потрясающе", ["Это просто огонь", "Вообще топ"][h]),
                ("Ты такой милый", "Ты такой милашка"),
                ("Расскажи мне всё", "Выкладывай всё"),
                ("Серьёзно?", ["Да ладно?", "Реально?"][h]),
            ] {
                if s.contains(from) {
                    s = s.replace(from, to);
                }
            }
        }
        LineMood::Flirty if colloquial => {
            let h = (stable_line_hash(orig) & 1) as usize;
            for &(from, to) in &[
                ("Нравится то, что ты видишь", ["Нравится, что видишь", "Любуешься?"][h]),
                ("Ты милый", ["Ты такой милый", "Симпатичный ты"][h]),
                ("Мои глаза здесь наверху", "Глаза повыше"),
            ] {
                if s.contains(from) {
                    s = s.replace(from, to);
                }
            }
        }
        LineMood::Scared => {
            for &(from, to) in &[
                ("Не подходи ко мне", "Не подходи"),
                ("Держись подальше от меня", "Отойди от меня"),
                ("Пожалуйста, не делай мне больно", "Прошу, не трогай меня"),
            ] {
                if s.contains(from) {
                    s = s.replace(from, to);
                }
            }
        }
        LineMood::Sad => {
            for &(from, to) in &[
                ("Никого это не волнует", "Никому нет дела"),
                ("Мне так одиноко", "Так одиноко"),
                ("Не оставляй меня", "Не бросай меня"),
            ] {
                if s.contains(from) {
                    s = s.replace(from, to);
                }
            }
        }
        LineMood::Aroused if colloquial => {
            let h = (stable_line_hash(orig) & 1) as usize;
            for &(from, to) in &[
                ("Ты сводишь меня с ума", ["Я от тебя с ума схожу", "Ты меня с ума сводишь"][h]),
                ("Я так хочу тебя", ["Я безумно тебя хочу", "Как же я тебя хочу"][h]),
                ("Прикоснись ко мне", "Трогай меня"),
            ] {
                if s.contains(from) {
                    s = s.replace(from, to);
                }
            }
        }
        LineMood::Goth => {
            let h = (stable_line_hash(orig) & 1) as usize;
            for &(from, to) in &[
                ("Мне всё равно", ["Всё тлен", "Без разницы"][h]),
                ("Как скучно", "Смертная тоска"),
                ("Это бессмысленно", "Всё равно всё бессмысленно"),
                ("Пустота внутри", "Внутри одна пустота"),
            ] {
                if s.contains(from) {
                    s = s.replace(from, to);
                }
            }
        }
        LineMood::Tech if colloquial => {
            for &(from, to) in &[
                ("Программная ошибка", "Баг"),
                ("программная ошибка", "баг"),
                ("ошибка в коде", "баг в коде"),
                ("исправить ошибку", "пофиксить баг"),
                ("перезагрузить систему", "ребутнуть систему"),
                ("Он тормозит", "Он лагает"),
                ("Это глюк", "Это баг"),
                ("Слишком легко", "Изи"),
            ] {
                if s.contains(from) {
                    s = s.replace(from, to);
                }
            }
        }
        LineMood::Catgirl if colloquial => {
            let h = (stable_line_hash(orig) & 1) as usize;
            for &(from, to) in &[
                ("Погладь меня по голове", ["Погладь меня по головке", "Почеши за ушком"][h]),
                ("Не трогай мой хвост", "Эй, не трогай мой хвостик"),
                ("Мурлычет", "Мурчит"),
                ("мурлычет", "мурчит"),
            ] {
                if s.contains(from) {
                    s = s.replace(from, to);
                }
            }
        }
        LineMood::Puppy if colloquial => {
            for &(from, to) in &[
                ("Погладь мой живот", "Почеши мне животик"),
                ("Добро пожаловать домой", "С возвращением домой"),
                ("Я буду хорошей", "Я буду послушной"),
                ("Хорошая собака", "Хороший пёсик"),
            ] {
                if s.contains(from) {
                    s = s.replace(from, to);
                }
            }
        }
        LineMood::Rich => {
            let h = (stable_line_hash(orig) & 1) as usize;
            for &(from, to) in &[
                ("Как вульгарно", ["Какая вульгарность", "Фи, какая пошлость"][h]),
                ("Деньги не проблема", "Цена не имеет значения"),
                ("Простолюдин", ["Плебей", "Простолюдин"][h]),
            ] {
                if s.contains(from) {
                    s = s.replace(from, to);
                }
            }
        }
        LineMood::Tomboy if colloquial => {
            let h = (stable_line_hash(orig) & 1) as usize;
            for &(from, to) in &[
                ("Надеру тебе задницу", ["Я тебе щас наваляю", "Надеру тебе зад"][h]),
                ("Не недооценивай меня", "Не вздумай меня недооценивать"),
                ("Пойдём в спортзал", "Погнали в качалку"),
                ("Давай попробуй", "Ну давай, рискни"),
            ] {
                if s.contains(from) {
                    s = s.replace(from, to);
                }
            }
        }
        LineMood::Milf if colloquial => {
            let h = (stable_line_hash(orig) & 1) as usize;
            for &(from, to) in &[
                ("Иди к мамочке", "Иди сюда, к мамочке"),
                ("Позволь мне позаботиться о тебе", "Дай-ка я о тебе позабочусь"),
                ("Бедняжка", ["Ах ты бедняжка", "Ну и бедняжка"][h]),
                ("О, ты краснеешь", "Ой, да ты краснеешь"),
            ] {
                s = replace_ru_phrase(&s, from, to);
            }
        }
        LineMood::Dominant => {
            for &(from, to) in &[
                ("Встань на колени", "На колени"),
                ("встань на колени", "на колени"),
                ("Умоляй меня", "Умоляй"),
                ("Посмотри на меня", "Смотри на меня"),
                ("Слушай меня", "Слушай сюда"),
                ("Не двигайся", "Не шевелись"),
            ] {
                if s.contains(from) {
                    s = s.replace(from, to);
                }
            }
        }
        LineMood::Playful => {
            s = apply_playful_tone_ru(orig, &s);
        }
        LineMood::Angry | LineMood::Unhinged => {
            s = apply_angry_unhinged_ru(orig, &s, colloquial);
        }
        _ => {}
    }
    s
}

fn apply_mood_ru(orig: &str, text: &str, mood: LineMood, colloquial: bool, force_ty: bool, listener: char) -> String {
    if !colloquial {
        return text.to_string();
    }
    let mut s = text.to_string();
    if force_ty || mood != LineMood::Formal {
        s = fix_dialogue_ty(orig, &s, force_ty, listener);
    }
    apply_character_flavor_ru(orig, &s, mood, colloquial)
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
    let mut disk = read_json_map(path);
    for (k, v) in updates {
        disk.insert(k.clone(), v.clone());
    }
    let _ = write_json_atomic(path, &disk);
}

fn purge_tm_keys(path: &Path, keys: &HashSet<String>) {
    if keys.is_empty() || !path.is_file() {
        return;
    }
    let Ok(_guard) = tm_io_lock().lock() else { return };
    let mut disk = read_json_map(path);
    let before = disk.len();
    for k in keys {
        disk.remove(k);
    }
    if disk.len() != before {
        let _ = write_json_atomic(path, &disk);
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

fn glossary_path(app: &AppHandle) -> Option<PathBuf> {
    app.path().app_data_dir().ok().map(|d| d.join("renpy_tl_glossary.json"))
}

fn transliterate_surname_ru(surname: &str) -> Option<String> {
    if let Some(&(ru, _)) = names_dict().get(surname) {
        return Some(ru.to_string());
    }
    const SURNAMES: &[(&str, &str)] = &[
        ("Sparrow", "Спэрроу"), ("Graves", "Грейвс"), ("Black", "Блэк"), ("White", "Уайт"),
        ("Green", "Грин"), ("Brown", "Браун"), ("Gray", "Грей"), ("Grey", "Грей"),
        ("Stone", "Стоун"), ("Wolf", "Вульф"), ("Fox", "Фокс"), ("Frost", "Фрост"),
        ("Snow", "Сноу"), ("Storm", "Сторм"), ("Winter", "Уинтер"), ("Summer", "Саммер"),
        ("Spring", "Спринг"), ("King", "Кинг"), ("Knight", "Найт"), ("Bishop", "Бишоп"),
        ("Prince", "Принс"), ("Duke", "Дьюк"), ("Baker", "Бейкер"), ("Miller", "Миллер"),
        ("Cook", "Кук"), ("Fisher", "Фишер"), ("Hunter", "Хантер"), ("Taylor", "Тейлор"),
        ("Walker", "Уокер"), ("Parker", "Паркер"), ("Cooper", "Купер"), ("Carter", "Картер"),
        ("Mason", "Мейсон"), ("Turner", "Тёрнер"), ("Hill", "Хилл"), ("Wood", "Вуд"),
        ("Woods", "Вудс"), ("Cross", "Кросс"), ("Field", "Филд"), ("Fields", "Филдс"),
        ("Bell", "Белл"), ("Banks", "Бэнкс"), ("Brooks", "Брукс"), ("Burns", "Бёрнс"),
        ("Bush", "Буш"), ("Church", "Чёрч"), ("Cole", "Коул"), ("Crane", "Крейн"),
        ("Ford", "Форд"), ("Glass", "Гласс"), ("Gold", "Голд"), ("Hall", "Холл"),
        ("Hart", "Харт"), ("Head", "Хед"), ("Hood", "Худ"), ("Hunt", "Хант"),
        ("Lane", "Лейн"), ("Long", "Лонг"), ("Love", "Лав"), ("Marsh", "Марш"),
        ("Moon", "Мун"), ("Moss", "Мосс"), ("Page", "Пейдж"), ("Park", "Парк"),
        ("Price", "Прайс"), ("Reed", "Рид"), ("Rice", "Райс"), ("Rose", "Роуз"),
        ("Sharp", "Шарп"), ("Short", "Шорт"), ("Steel", "Стил"), ("Sweet", "Суит"),
        ("Ward", "Уорд"), ("West", "Вест"), ("Wild", "Уайлд"), ("Young", "Янг"),
    ];
    if let Some(&(_, ru)) = SURNAMES.iter().find(|&&(en, _)| en == surname) {
        return Some(ru.to_string());
    }
    if is_in_base_dict_or_inflected(&surname.to_ascii_lowercase()) {
        return crate::translate::renpy::gender::sounds_like(surname);
    }
    None
}

fn build_titled_surname_glossary(items: &[ExtractedItem], existing: &[GlossaryEntry]) -> Vec<GlossaryEntry> {
    const TITLES: &[(&str, &str)] = &[
        ("Professor", "Профессор"), ("Prof.", "Проф."), ("Doctor", "Доктор"), ("Dr.", "Доктор"),
        ("Mr.", "Мистер"), ("Mister", "Мистер"), ("Mrs.", "Миссис"), ("Ms.", "Мисс"), ("Miss", "Мисс"),
        ("Officer", "Офицер"), ("Captain", "Капитан"), ("Capt.", "Капитан"), ("Detective", "Детектив"),
        ("Sergeant", "Сержант"), ("Sgt.", "Сержант"), ("Lieutenant", "Лейтенант"), ("Lt.", "Лейтенант"),
        ("Major", "Майор"), ("Colonel", "Полковник"), ("General", "Генерал"), ("Mayor", "Мэр"),
        ("Coach", "Тренер"), ("Director", "Директор"), ("Principal", "Директор"), ("Dean", "Декан"),
        ("Inspector", "Инспектор"), ("Instructor", "Инструктор"), ("Agent", "Агент"),
        ("Lady", "Леди"), ("Lord", "Лорд"), ("Sir", "Сэр"),
    ];
    const STOP_NEXT: &[&str] = &[
        "You", "And", "The", "This", "That", "What", "Here", "There", "Right", "Sure",
        "Good", "Nice", "Well", "Please", "Sorry", "Thanks", "Yes", "No", "Wait", "Stop",
        "Come", "Look", "Listen", "Your", "Please",
    ];
    let mut out = existing.to_vec();
    let mut seen: HashSet<String> = existing.iter().map(|e| e.src.to_ascii_lowercase()).collect();
    let mut scan_text = |raw: &str| {
        let clean = crate::translate::renpy::gender::strip_tags(raw);
        let words: Vec<&str> = clean.split_whitespace().collect();
        for pair in words.windows(2) {
            let t_raw = pair[0].trim_start_matches(|c: char| !c.is_ascii_alphabetic());
            let Some(&(_, t_ru)) = TITLES.iter().find(|&&(en, _)| en.eq_ignore_ascii_case(t_raw)) else { continue };
            let s_raw = pair[1]
                .trim_matches(|c: char| !c.is_ascii_alphabetic() && c != '\'' && c != '’')
                .split(['\'', '’'])
                .next()
                .unwrap_or("");
            if s_raw.len() < 4 || STOP_NEXT.contains(&s_raw) {
                continue;
            }
            let mut chs = s_raw.chars();
            let Some(first) = chs.next() else { continue };
            if !first.is_ascii_uppercase() || !chs.all(|c| c.is_ascii_lowercase()) {
                continue;
            }
            let Some(s_ru) = transliterate_surname_ru(s_raw) else { continue };
            let src = format!("{t_raw} {s_raw}");
            let key = src.to_ascii_lowercase();
            if seen.insert(key) {
                out.push(GlossaryEntry {
                    src,
                    dst: format!("{t_ru} {s_ru}"),
                    auto: false,
                });
            }
        }
    };
    for it in items {
        scan_text(&it.w);
        scan_text(&it.t);
    }
    out
}

fn load_glossary(app: &AppHandle) -> Vec<GlossaryEntry> {
    glossary_path(app)
        .and_then(|p| std::fs::read_to_string(p).ok())
        .and_then(|s| serde_json::from_str::<Vec<GlossaryEntry>>(&s).ok())
        .unwrap_or_default()
}

fn save_glossary(app: &AppHandle, entries: &[GlossaryEntry]) -> Result<usize, String> {
    let mut seen = HashSet::new();
    let mut clean = Vec::new();
    for e in entries {
        let src = e.src.trim().to_string();
        let dst = e.dst.trim().to_string();
        if src.is_empty() || dst.is_empty() {
            continue;
        }
        let key = src.to_lowercase();
        if seen.insert(key) {
            clean.push(GlossaryEntry { src, dst, auto: e.auto });
        }
    }
    let p = glossary_path(app).ok_or("Нет папки данных приложения")?;
    if let Some(dir) = p.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    let body = serde_json::to_string_pretty(&clean).map_err(|e| e.to_string())?;
    std::fs::write(p, body).map_err(|e| e.to_string())?;
    Ok(clean.len())
}

fn is_word_char(c: char) -> bool {
    c.is_alphanumeric() || c == '_'
}

fn en_lower(s: &str) -> String {
    s.to_ascii_lowercase().replace(['’', '‘'], "'")
}

fn glossary_exact_match_filtered<'a>(s: &str, glossary: &'a [GlossaryEntry], want_auto: bool) -> Option<&'a str> {
    let trimmed = s.trim();
    for e in glossary {
        if e.auto == want_auto && e.src.eq_ignore_ascii_case(trimmed) {
            return Some(&e.dst);
        }
    }
    if trimmed.contains(['’', '‘']) {
        let key = en_lower(trimmed);
        return glossary
            .iter()
            .find(|e| e.auto == want_auto && en_lower(e.src.trim()) == key)
            .map(|e| e.dst.as_str());
    }
    None
}

pub(crate) fn glossary_exact_match<'a>(s: &str, glossary: &'a [GlossaryEntry]) -> Option<&'a str> {
    glossary_exact_match_filtered(s, glossary, false)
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

fn shield_glossary(shielded: &str, tokens: &mut Vec<String>, glossary: &[GlossaryEntry]) -> String {
    let mut sorted: Vec<&GlossaryEntry> = glossary.iter().filter(|e| !e.auto).collect();
    if sorted.is_empty() {
        return shielded.to_string();
    }
    sorted.sort_by(|a, b| b.src.chars().count().cmp(&a.src.chars().count()));
    let mut cur = shielded.to_string();
    for entry in sorted {
        let needle: Vec<char> = entry.src.chars().map(|c| c.to_ascii_lowercase()).collect();
        let nlen = needle.len();
        if nlen == 0 {
            continue;
        }
        let chars: Vec<char> = cur.chars().collect();
        let len = chars.len();
        if len < nlen {
            continue;
        }
        let mut out = String::with_capacity(cur.len());
        let mut i = 0;
        let mut in_token = false;
        let mut matched_any = false;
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
                let prev_ok = i == 0 || !is_word_char(chars[i - 1]);
                let next_ok = i + nlen == len || !is_word_char(chars[i + nlen]);
                if prev_ok && next_ok {
                    let mut eq = true;
                    for k in 0..nlen {
                        if chars[i + k].to_ascii_lowercase() != needle[k] {
                            eq = false;
                            break;
                        }
                    }
                    if eq {
                        let dst_val = if !chars[i].is_ascii_uppercase() {
                            let mut dchs = entry.dst.chars();
                            if let Some(df) = dchs.next() {
                                let second_upper = dchs.clone().next().map(|c| c.is_uppercase()).unwrap_or(false);
                                if df.is_uppercase() && !second_upper {
                                    let mut low_dst = String::with_capacity(entry.dst.len());
                                    for lc in df.to_lowercase() {
                                        low_dst.push(lc);
                                    }
                                    low_dst.push_str(dchs.as_str());
                                    low_dst
                                } else {
                                    entry.dst.clone()
                                }
                            } else {
                                entry.dst.clone()
                            }
                        } else {
                            capitalize_first(&entry.dst)
                        };
                        let idx = tokens.len();
                        tokens.push(dst_val);
                        out.push_str(&format!("⟦{idx}⟧"));
                        i += nlen;
                        matched_any = true;
                        continue;
                    }
                }
            }
            out.push(chars[i]);
            i += 1;
        }
        if matched_any {
            cur = out;
        }
    }
    cur
}

fn is_en_word_char(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '_' || c == '\''
}

fn capitalize_first(s: &str) -> String {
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

            if let Some(moan) = match_moan_en(&low) {
                let ru = if is_cap { capitalize_first(moan) } else { moan.to_string() };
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

fn is_in_base_dict_or_inflected(low: &str) -> bool {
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
        while words.len() > 1 && stripped < 2 && LEAD.contains(&words[0].to_ascii_lowercase().as_str()) {
            words.remove(0);
            stripped += 1;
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
            out = replace_ru_word(&out, "дорогой", "дорогая");
            out = replace_ru_word(&out, "милый", "милая");
            out = replace_ru_word(&out, "любимый", "любимая");
            out = replace_ru_word(&out, "родной", "родная");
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
            out = replace_ru_word(&out, "дорогая", "дорогой");
            out = replace_ru_word(&out, "милая", "милый");
            out = replace_ru_word(&out, "любимая", "любимый");
            out = replace_ru_word(&out, "родная", "родной");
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
            if is_title_word(w1) && j + 1 < n && bytes[j] == b' ' && bytes[j + 1].is_ascii_uppercase() {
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
                    if non_dict && not_person {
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

fn preprocess_en_for_nmt(shielded: &str, tokens: &mut Vec<String>, colloquial: bool, scene_nsfw: bool) -> String {
    let straight = shielded.replace(['’', '‘'], "'");
    let mut s = shield_title_case_brands(&straight, tokens);
    s = normalize_en_tokens(&s, tokens);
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
            ("so horny", "так хорни"),
            ("feeling horny", "накрыло хорни"),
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
        ("hit on me", "flirt with me"),
        ("hits on me", "flirts with me"),
        ("hitting on her", "flirting with her"),
        ("hit on her", "flirt with her"),
        ("hits on her", "flirts with her"),
        ("hitting on you", "flirting with you"),
        ("hit on you", "flirt with you"),
        ("checking me out", "ogling me with interest"),
        ("checking her out", "ogling her with interest"),
        ("checking you out", "ogling you with interest"),
        ("making out with", "passionately kissing"),
        ("made out with", "passionately kissed"),
        ("make out with", "passionately kiss"),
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
        ("like hell i will", "no way in hell I will"),
        ("like hell i'm", "no way in hell I'm"),
        ("like hell he", "no way in hell he"),
        ("like hell she", "no way in hell she"),
        ("the hell i am", "no way I am"),
        ("the hell it is", "no way it is"),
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
        ("who asked", "nobody asked"),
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

    const GENERAL_SHIELDS: &[(&str, &str)] = &[
        ("go get 'em, tiger", "порви их, тигр"),
        ("get 'em, tiger", "порви их, тигр"),
        ("easy there, stud", "полегче, красавчик"),
        ("easy there,", "полегче,"),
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

fn is_stop_word(w: &str) -> bool {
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
    std::fs::write(&tmp, body).map_err(|e| e.to_string())?;
    let _ = std::fs::remove_file(path);
    std::fs::rename(&tmp, path).map_err(|e| e.to_string())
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
        .ok_or("Движок не поддерживается (нужен Ren'Py, Unity или Unreal Engine)")?;
    Ok((root, eng))
}

fn resolve_game_dirs(app: &AppHandle, app_id: Option<u64>, path: Option<String>) -> Result<Vec<PathBuf>, String> {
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
    if st.is_empty() || st.len() > 4000 {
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
        } else if c == '[' {
            if i + 1 < n && chars[i + 1] == '[' {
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

async fn wait_for_rate_limit(cancel: &AtomicBool) {
    loop {
        if cancel.load(Ordering::Relaxed) {
            return;
        }
        let until = RATE_LIMIT_UNTIL_MS.load(Ordering::Relaxed);
        let now = now_epoch_ms();
        if until <= now {
            return;
        }
        let step = (until - now).min(500);
        tokio::time::sleep(Duration::from_millis(step)).await;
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
        wait_for_rate_limit(cancel).await;
        if cancel.load(Ordering::Relaxed) {
            return Err("cancelled".into());
        }
        match translate_batch_google(client, lines, seed + attempt).await {
            Ok(v) => return Ok(v),
            Err(e) => {
                let rate_limited = e == "HTTP 429" || e == "HTTP 503";
                last_err = e;
                if rate_limited {
                    let pause = 4_000 * (1u64 << attempt.min(2));
                    bump_rate_limit_ms(pause);
                    wait_for_rate_limit(cancel).await;
                } else {
                    let wait = Duration::from_millis(800 * (1u64 << attempt.min(3)));
                    tokio::time::sleep(wait).await;
                }
            }
        }
    }
    let rate_limited = last_err == "HTTP 429" || last_err == "HTTP 503";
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
    }
}

#[tauri::command]
pub fn lt_renpy_tl_clear(app: AppHandle, app_id: Option<u64>, path: Option<String>) -> Result<(), String> {
    let (_root, eng) = resolve_engine(&app, app_id, path)?;
    let mut purge_keys: HashSet<String> = HashSet::new();
    let res = match eng {
        crate::translate::GameEngine::RenPy { game_dirs: dirs } => {
            let key = job_key(&dirs[0]);
            if let Ok(mut map) = jobs_map().lock() {
                if let Some(tracker) = map.remove(&key) {
                    tracker.cancel.store(true, Ordering::Relaxed);
                }
            }
            for game in dirs {
                for s in load_extracted_strings(&game) {
                    purge_keys.insert(s);
                }
                for k in read_json_map(&game.join(RENPY_TL_RU)).into_keys() {
                    purge_keys.insert(k);
                }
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
            for (k, _) in crate::translate::unity::unity_read_translations(&root) {
                purge_keys.insert(k);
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
            for k in read_json_map(&crate::translate::unreal::unreal_ru_path(&paks_dir)).into_keys() {
                purge_keys.insert(k);
            }
            crate::translate::unreal::unreal_clear(&paks_dir)
        }
    };
    if let Some(tp) = tm_path(&app) {
        purge_tm_keys(&tp, &purge_keys);
    }
    res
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
        let mut ru_map = read_json_map(&ru_path);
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

fn en_consonant_skeleton(w: &str) -> String {
    let mut out = String::new();
    for ch in w.to_ascii_lowercase().chars() {
        let mapped = match ch {
            'b' => 'b', 'c' | 'k' | 'q' => 'k', 'd' => 'd', 'f' | 'v' => 'f',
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

fn ru_consonant_skeleton(w: &str) -> String {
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

fn looks_like_translit_ru(en: &str, ru: &str) -> bool {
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
    cancel: &AtomicBool,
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
        let h = tauri::async_runtime::spawn(async move {
            let _permit = permit;
            let no_cancel = AtomicBool::new(false);
            if let Ok(tr_list) = translate_batch_with_retry(&client_c, &chunk, &cfg_c, idx, &no_cancel).await {
                let mut dst = learned_c.lock().unwrap();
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
    let cancel = AtomicBool::new(false);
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
    if let Some(op) = overrides_path(&app) {
        let mut ov = read_json_map(&op);
        ov.insert(orig.clone(), trimmed_new.clone());
        let _ = write_json_atomic(&op, &ov);
    }
    if let Some(tp) = tm_path(&app) {
        let mut one = HashMap::with_capacity(1);
        one.insert(orig.clone(), trimmed_new.clone());
        merge_and_save_tm(&tp, &one);
    }
    match eng {
        crate::translate::GameEngine::RenPy { game_dirs } => {
            for g in game_dirs {
                let rp = g.join(RENPY_TL_RU);
                let mut map = read_json_map(&rp);
                map.insert(orig.clone(), trimmed_new.clone());
                write_json_atomic(&rp, &map)?;
                let _ = crate::translate::renpy::edits::remove_at_entries_for_text(
                    &g.join(crate::translate::renpy::edits::RENPY_TL_AT),
                    &orig,
                );
            }
        }
        crate::translate::GameEngine::Unity { root, .. } => {
            crate::translate::unity::unity_edit_translation(&root, &orig, &trimmed_new)?;
        }
        crate::translate::GameEngine::Unreal { paks_dir, game_dir, .. } => {
            let ru_path = crate::translate::unreal::unreal_ru_path(&paks_dir);
            let mut merged = read_json_map(&ru_path);
            if merged.is_empty() {
                merged = tm_path(&app).as_deref().map(read_json_map).unwrap_or_default();
                for (k, v) in load_overrides(&app) {
                    merged.insert(k, v);
                }
            }
            merged.insert(orig, trimmed_new);
            let _ = write_json_atomic(&ru_path, &merged);
            if let Ok(locres_files) = crate::translate::unreal::extract_unreal_locres(&paks_dir, &game_dir) {
                let _ = crate::translate::unreal::write_unreal_patch_pak(&paks_dir, &locres_files, &merged);
            }
        }
    }
    Ok(())
}

#[allow(clippy::too_many_arguments)]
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
    let mut fixed = postprocess_ru(orig, hit, colloquial);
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
    if gender == 'F' {
        fixed = fix_female_first_person(&fixed);
        fixed = crate::translate::renpy::gender::fix_far_first_person(orig, &fixed, true);
    } else if gender == 'M' {
        fixed = fix_male_first_person(&fixed);
        fixed = crate::translate::renpy::gender::fix_far_first_person(orig, &fixed, false);
    }
    fixed = crate::translate::renpy::gender::singular_after_ty(&fixed, listener);
    fixed = fix_listener_gender(orig, &fixed, listener);
    fixed = fix_named_third_person_gender(&fixed, game_genders);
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
            fixed = apply_voice_profile_ru(orig, &fixed, prof, is_vy);
        }
    }
    if en_lower(orig).contains("call me [") {
        fixed = fixed
            .replace("позвонить мне [", "называть меня [")
            .replace("Позвонить мне [", "Называть меня [")
            .replace("позвони мне [", "называй меня [")
            .replace("Позвони мне [", "Называй меня [");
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
    copy_question_runs(orig, &fixed)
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
            let glossary = load_glossary(&app);
            let overrides = load_overrides(&app);
            let app_bg = app.clone();
            let key_bg = key.clone();
            let tracker_bg = tracker.clone();
            tauri::async_runtime::spawn(async move {
                let client = reqwest::Client::builder()
                    .timeout(Duration::from_secs(60))
                    .build()
                    .unwrap_or_else(|_| reqwest::Client::new());
                let tm_file = tm_path(&app_bg);
                let mut new_tm: HashMap<String, String> = HashMap::new();
                let mut seed_pairs: Vec<(String, String)> = Vec::new();
                for (k, v) in &overrides {
                    seed_pairs.push((k.clone(), v.clone()));
                }
                for g in &glossary {
                    if !g.auto {
                        seed_pairs.push((g.src.clone(), g.dst.clone()));
                    }
                }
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
                let res = crate::translate::unity::unity_install_and_sync(
                    &app_bg,
                    &client,
                    &root,
                    il2cpp,
                    x64,
                    &mut new_tm,
                    &seed_pairs,
                    |src, dst| {
                        if let Some(ov) = overrides.get(src) {
                            return (ov.clone(), ov.clone());
                        }
                        if let Some(gl) = glossary_exact_match(src, &glossary) {
                            return (gl.to_string(), gl.to_string());
                        }
                        if let Some(ui) = builtin_ui_lookup(src) {
                            return (ui.to_string(), ui.to_string());
                        }
                        let tm_neutral = postprocess_ru(src, dst, cfg.colloquial);
                        let game_final = apply_mood_ru(src, &tm_neutral, detect_line_mood(src), cfg.colloquial, false, 'U');
                        (tm_neutral, game_final)
                    },
                )
                .await;
                let _ = tauri::async_runtime::spawn_blocking(move || {
                    if let Some(tp) = tm_file {
                        merge_and_save_tm(&tp, &new_tm);
                    }
                })
                .await;
                match res {
                    Ok(cnt) => {
                        tracker_bg.total.store(cnt, Ordering::Relaxed);
                        tracker_bg.translated.store(cnt, Ordering::Relaxed);
                        *tracker_bg.phase.lock().unwrap() = "done".into();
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
                    move || crate::translate::unreal::extract_unreal_locres(&pd, &gd)
                })
                .await
                .unwrap_or_else(|e| Err(e.to_string()));
                let locres_files = match extracted {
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
                for lf in &locres_files {
                    for (s, _) in &lf.strings {
                        if is_translatable_line(s) && seen.insert(s.clone()) {
                            unique_strings.push(s.clone());
                        }
                    }
                }
                if unique_strings.is_empty() {
                    *tracker_bg.phase.lock().unwrap() = "error".into();
                    *tracker_bg.error.lock().unwrap() = Some("В файлах .locres не найдено английских строк".into());
                    tracker_bg.running.store(false, Ordering::Relaxed);
                    emit_progress(&app_bg, &key_bg, &tracker_bg.snapshot(false));
                    return;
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
                let total_all = unique_strings.len();
                tracker_bg.total.store(total_all, Ordering::Relaxed);
                *tracker_bg.started_at.lock().unwrap() = Instant::now();
                *tracker_bg.phase.lock().unwrap() = "translating".into();
                emit_progress(&app_bg, &key_bg, &tracker_bg.snapshot(true));

                let mut ru_map: HashMap<String, String> = HashMap::with_capacity(total_all);
                let mut todo: Vec<TodoItem> = Vec::new();
                let mut cached_count = 0usize;
                {
                    let tm_guard = shared_tm.lock().unwrap();
                    for s in &unique_strings {
                        let line_nsfw = classify_single_line_nsfw(&s.to_ascii_lowercase(), &[]);
                        if let Some(ov_hit) = overrides.get(s) {
                            ru_map.insert(s.clone(), ov_hit.clone());
                            cached_count += 1;
                        } else if let Some(gl_hit) = glossary_exact_match(s, &glossary) {
                            ru_map.insert(s.clone(), gl_hit.to_string());
                            cached_count += 1;
                        } else if let Some(ui_hit) = builtin_ui_lookup(s) {
                            ru_map.insert(s.clone(), ui_hit.to_string());
                            cached_count += 1;
                        } else if let Some(hit) = tm_lookup(&tm_guard, s) {
                            let mut fixed = postprocess_ru(s, hit, cfg.colloquial);
                            fixed = apply_mood_ru(s, &fixed, detect_line_mood(s), cfg.colloquial, false, 'U');
                            ru_map.insert(s.clone(), fixed);
                            cached_count += 1;
                        } else if let Some(name_hit) = name_dict_lookup(s) {
                            ru_map.insert(s.clone(), name_hit);
                            cached_count += 1;
                        } else if let Some(phrase_hit) = phrasebook_lookup(s, cfg.colloquial, 'U', line_nsfw) {
                            ru_map.insert(s.clone(), phrase_hit);
                            cached_count += 1;
                        } else if let Some(base_hit) = base_dict_lookup(s) {
                            ru_map.insert(s.clone(), postprocess_ru(s, &base_hit, cfg.colloquial));
                            cached_count += 1;
                        } else {
                            let (mut shielded, mut tokens) = shield_text(s);
                            shielded = shield_glossary(&shielded, &mut tokens, &glossary);
                            shielded = preprocess_en_for_nmt(&shielded, &mut tokens, cfg.colloquial, line_nsfw);
                            todo.push(TodoItem {
                                orig: s.clone(),
                                source: s.clone(),
                                shielded,
                                tokens,
                                gender: 'U',
                                listener: 'U',
                                mood: detect_line_mood(s),
                                kind: "say".into(),
                                speaker: String::new(),
                                address_reg: AddressRegister::Ty,
                            });
                        }
                    }
                }
                tracker_bg.cached.fetch_add(cached_count, Ordering::Relaxed);
                tracker_bg.translated.fetch_add(cached_count, Ordering::Relaxed);
                emit_progress(&app_bg, &key_bg, &tracker_bg.snapshot(true));

                let shared_ru = Arc::new(Mutex::new(ru_map));
                if !todo.is_empty() {
                    let batches = build_batches(todo, MAX_BATCH_ITEMS);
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
                                    let mut finals = Vec::with_capacity(count);
                                    for (it, tr) in batch.into_iter().zip(translated_lines.into_iter()) {
                                        let mut candidate = unshield_text(&tr, &it.tokens, &it.orig);
                                        if translation_is_suspect(&it.orig, &candidate) && !tracker_c.cancel.load(Ordering::Relaxed) {
                                            let single = [it.shielded.clone()];
                                            if let Ok(retried) = translate_batch_google(&client_c, &single, bidx + 1).await {
                                                if let Some(first) = retried.into_iter().next() {
                                                    let alt = unshield_text(&first, &it.tokens, &it.orig);
                                                    if !translation_is_suspect(&it.orig, &alt) {
                                                        candidate = alt;
                                                    }
                                                }
                                            }
                                        }
                                        let save_to_tm = candidate != it.orig && !translation_is_suspect(&it.orig, &candidate);
                                        let tm_val = postprocess_ru(&it.orig, &candidate, cfg_c.colloquial);
                                        let polished = apply_mood_ru(&it.orig, &tm_val, it.mood, cfg_c.colloquial, false, 'U');
                                        finals.push((it.orig, tm_val, polished, save_to_tm));
                                    }
                                    {
                                        let mut rm = ru_c.lock().unwrap();
                                        let mut tm = tm_c.lock().unwrap();
                                        let mut ntm = new_tm_c.lock().unwrap();
                                        for (orig, tm_val, polished, save_to_tm) in finals {
                                            if save_to_tm {
                                                tm.insert(orig.clone(), tm_val.clone());
                                                ntm.insert(orig.clone(), tm_val);
                                            }
                                            rm.insert(orig, polished);
                                        }
                                    }
                                    tracker_c.translated.fetch_add(count, Ordering::Relaxed);
                                    tracker_c.newly_done.fetch_add(count, Ordering::Relaxed);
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
                let cancelled = tracker_bg.cancel.load(Ordering::Relaxed);
                let write_res = tauri::async_runtime::spawn_blocking(move || {
                    if let Some(tp) = tm_file {
                        merge_and_save_tm(&tp, &tm_updates);
                    }
                    if !final_ru.is_empty() {
                        let _ = write_json_atomic(&crate::translate::unreal::unreal_ru_path(&paks_dir), &final_ru);
                        crate::translate::unreal::write_unreal_patch_pak(&paks_dir, &locres_files, &final_ru)?;
                        crate::translate::unreal::unreal_save_meta(&paks_dir, total_all, final_ru.len(), locres_files.len());
                    }
                    Ok::<(), String>(())
                })
                .await
                .unwrap_or_else(|e| Err(e.to_string()));

                if let Err(e) = write_res {
                    *tracker_bg.phase.lock().unwrap() = "error".into();
                    *tracker_bg.error.lock().unwrap() = Some(e);
                    tracker_bg.running.store(false, Ordering::Relaxed);
                    emit_progress(&app_bg, &key_bg, &tracker_bg.snapshot(false));
                } else {
                    *tracker_bg.phase.lock().unwrap() = if cancelled { "cancelled".into() } else { "done".into() };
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

        let total_all: usize = per_dir.iter().map(|(_, v, _)| v.len()).sum();
        if total_all == 0 {
            *tracker_bg.phase.lock().unwrap() = "error".into();
            *tracker_bg.error.lock().unwrap() = Some("Не удалось извлечь английские строки. Запустите игру один раз с включённым переводом и попробуйте снова.".into());
            tracker_bg.running.store(false, Ordering::Relaxed);
            emit_progress(&app_bg, &key_bg, &tracker_bg.snapshot(true));
            return;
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
        for (game_bg, items, script) in per_dir {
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
            let game_genders = Arc::new(gg_map);
            let game_voices = load_game_voices(&game_bg);
            let game_edits = match crate::translate::renpy::edits::load_game_edits(&app_bg, &game_bg) {
                Ok(v) => v,
                Err(e) => {
                    *tracker_bg.phase.lock().unwrap() = "error".into();
                    *tracker_bg.error.lock().unwrap() = Some(e);
                    tracker_bg.running.store(false, Ordering::Relaxed);
                    emit_progress(&app_bg, &key_bg, &tracker_bg.snapshot(true));
                    return;
                }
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
            {
                let tm_guard = shared_tm.lock().unwrap();
                for (item_idx, item) in items.iter().enumerate() {
                    let s = &item.t;
                    if !is_translatable_line(s) {
                        cached_count += 1;
                        continue;
                    }
                    let gender = resolve_speaker_gender(&item.w, &game_genders);
                    let mood = dynamic_moods[item_idx];
                    let scene_nsfw = scene_nsfw_flags[item_idx];
                    let listener = listener_flags[item_idx];
                    let source = crate::translate::renpy::terms::hint_source(s, &game_terms);
                    let hinted = matches!(source, std::borrow::Cow::Owned(_));
                    if let Some(ov_hit) = overrides.get(s) {
                        ru_map.insert(s.clone(), ov_hit.clone());
                        cached_count += 1;
                    } else if let Some(ed_hit) = edit_index.lookup_any(s) {
                        ru_map.insert(s.clone(), ed_hit.to_string());
                        cached_count += 1;
                    } else if let Some(gl_hit) = glossary_exact_match(s, &game_glossary) {
                        ru_map.insert(s.clone(), gl_hit.to_string());
                        cached_count += 1;
                    } else if item.k == "ui" && builtin_ui_lookup(s).is_some() {
                        ru_map.insert(s.clone(), builtin_ui_lookup(s).unwrap().to_string());
                        cached_count += 1;
                    } else if ru_map.contains_key(s) {
                        cached_count += 1;
                    } else if let Some(hit) = tm_lookup(&tm_guard, &source).filter(|hit| !keeps_order_to_hero(&source, hit)) {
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
                    } else if let Some(phrase_hit) = phrasebook_lookup(s, cfg.colloquial, gender, scene_nsfw) {
                        ru_map.insert(s.clone(), phrase_hit);
                        cached_count += 1;
                    } else if let Some(base_hit) = base_dict_lookup(s).filter(|_| !hinted) {
                        let mut fixed = postprocess_ru(s, &base_hit, cfg.colloquial);
                        if item.k == "say" && cfg.colloquial {
                            fixed = fix_dialogue_imperatives(s, &fixed);
                        }
                        fixed = crate::translate::renpy::terms::fix_forms(s, &fixed, &game_terms);
                        ru_map.insert(s.clone(), fixed);
                        cached_count += 1;
                    } else {
                        let (mut shielded, mut tokens) = shield_text(&source);
                        shielded = shield_glossary(&shielded, &mut tokens, &game_glossary);
                        shielded = preprocess_en_for_nmt(&shielded, &mut tokens, cfg.colloquial, scene_nsfw);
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
                *tracker_bg.phase.lock().unwrap() = "finalizing".into();
                emit_progress(&app_bg, &key_bg, &tracker_bg.snapshot(true));
                let at_path = game_bg.join(crate::translate::renpy::edits::RENPY_TL_AT);
                let tm_snap = shared_tm.lock().unwrap().clone();
                let ov_c = overrides.clone();
                let gl_c = glossary.clone();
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
                            for (it, tr) in batch.into_iter().zip(translated_lines.into_iter()) {
                                let mut candidate = unshield_text(&tr, &it.tokens, &it.orig);
                                if translation_is_suspect(&it.orig, &candidate) && !tracker_c.cancel.load(Ordering::Relaxed) {
                                    let single = [it.shielded.clone()];
                                    if let Ok(retried) = translate_batch_google(&client_c, &single, bidx + 1).await {
                                        if let Some(first) = retried.into_iter().next() {
                                            let alt = unshield_text(&first, &it.tokens, &it.orig);
                                            if !translation_is_suspect(&it.orig, &alt) {
                                                candidate = alt;
                                            }
                                        }
                                    }
                                }
                                let save_to_tm = candidate != it.orig && !translation_is_suspect(&it.orig, &candidate);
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
                            {
                                let mut rm = ru_c.lock().unwrap();
                                let mut tm = tm_c.lock().unwrap();
                                let mut ntm = new_tm_c.lock().unwrap();
                                for (orig, source, tm_val, polished, save_to_tm) in finals {
                                    if save_to_tm {
                                        tm.insert(source.clone(), tm_val.clone());
                                        ntm.insert(source, tm_val);
                                    }
                                    rm.insert(orig, polished);
                                }
                            }
                            tracker_c.translated.fetch_add(count, Ordering::Relaxed);
                            tracker_c.newly_done.fetch_add(count, Ordering::Relaxed);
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

            *tracker_bg.phase.lock().unwrap() = "finalizing".into();
            emit_progress(&app_bg, &key_bg, &tracker_bg.snapshot(true));
            let mut final_ru = shared_ru.lock().unwrap().clone();
            let at_path = game_bg.join(crate::translate::renpy::edits::RENPY_TL_AT);
            let tm_snap = shared_tm.lock().unwrap().clone();
            let ov_c = overrides.clone();
            let gl_c = glossary.clone();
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
                let _ = write_json_atomic(&ru_path, &final_ru);
                let _ = write_json_atomic(&at_path, &at_map);
            })
            .await;
        }

        let tm_updates = new_tm.lock().unwrap().clone();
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
        *tracker_bg.phase.lock().unwrap() = if cancelled { "cancelled".into() } else { "done".into() };
        tracker_bg.running.store(false, Ordering::Relaxed);
        emit_progress(&app_bg, &key_bg, &tracker_bg.snapshot(true));
    });

            Ok(initial)
        }
    }
}
