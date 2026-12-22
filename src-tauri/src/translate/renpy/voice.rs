use std::collections::HashMap;
use std::path::Path;

use serde::Deserialize;

use crate::translate::renpy::engine::{
    contains_en_word, en_lower, is_cyrillic_char, is_stop_word,
    prev_is_letter, replace_ru_word, ExtractedItem, LineMood, RENPY_TL_VOICES,
};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum VoiceRegister {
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

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Kin {
    Cat,
    Beast,
    Noble,
    Rough,
    Machine,
    Tempter,
    School,
}

fn kin_word(word: &str) -> Option<(Kin, bool)> {
    Some(match word {
        "catgirl" | "catboy" | "neko" | "nekomimi" => (Kin::Cat, true),
        "foxgirl" | "wolfgirl" | "doggirl" | "dogboy" | "bunnygirl" | "bunnyboy" | "kitsune" | "beastkin" | "beastman" | "demihuman" | "werewolf" => (Kin::Beast, true),
        "elf" | "vampire" | "vampiress" | "valkyrie" => (Kin::Noble, true),
        "angel" | "dragon" | "goddess" => (Kin::Noble, false),
        "orc" | "dwarf" | "minotaur" => (Kin::Rough, true),
        "goblin" | "troll" | "ogre" => (Kin::Rough, false),
        "android" | "cyborg" => (Kin::Machine, true),
        "robot" | "golem" => (Kin::Machine, false),
        "succubus" | "incubus" => (Kin::Tempter, true),
        "schoolgirl" | "schoolboy" | "highschooler" => (Kin::School, true),
        _ => return None,
    })
}

fn kin_at(words: &[&str], at: usize) -> Option<(Kin, bool, usize)> {
    let word = words[at].trim_end_matches("'s");
    if let Some(&next) = words.get(at + 1).filter(|w| matches!(**w, "girl" | "boy" | "schooler")) {
        let found = kin_word(&format!("{word}{next}")).or_else(|| kin_word(word).filter(|_| next != "schooler"));
        if let Some((kin, _)) = found {
            return Some((kin, true, at + 2));
        }
    }
    kin_word(word).map(|(kin, sure)| (kin, sure, at + 1))
}

fn stated_kin(clause: &str, speaker: &str, known: &HashMap<String, Vec<(usize, &str)>>) -> Option<(String, Kin, bool)> {
    const AFTER: &[&str] = &["and", "but", "who", "with", "from", "of", "now", "too", "after", "so", "you", "here", "that", "in", "not"];
    let words: Vec<&str> = clause.split(|c: char| !(c.is_ascii_alphanumeric() || c == '\'')).filter(|w| !w.is_empty()).collect();
    if words.iter().any(|w| matches!(*w, "if" | "like" | "as" | "think" | "thought" | "wish" | "were" | "pretend")) {
        return None;
    }
    let (who, start) = (0..words.len()).find_map(|i| {
        let w = words[i];
        let next = words.get(i + 1).copied().unwrap_or("");
        if w == "i'm" {
            Some((speaker.to_string(), i + 1))
        } else if w == "i" && next == "am" {
            Some((speaker.to_string(), i + 2))
        } else if next == "is" && known.contains_key(w) {
            Some((w.to_string(), i + 2))
        } else {
            w.strip_suffix("'s").filter(|n| known.contains_key(*n) && matches!(next, "a" | "an")).map(|n| (n.to_string(), i + 1))
        }
    })?;
    let lead = words.iter().enumerate().skip(start).take(5).take_while(|(_, w)| !matches!(**w, "not" | "no" | "with" | "for" | "to" | "of" | "your" | "his" | "her"));
    for (i, _) in lead {
        if let Some((kin, sure, end)) = kin_at(&words, i) {
            let whole = words.get(end).is_none_or(|w| AFTER.contains(w));
            return whole.then_some((who, kin, sure));
        }
    }
    None
}

fn infer_kins(per_spk: &HashMap<String, Vec<(usize, &str)>>) -> HashMap<String, Vec<Kin>> {
    let mut votes: HashMap<String, Vec<(Kin, usize)>> = HashMap::new();
    let mut add = |who: &str, kin: Kin, n: usize| {
        let list = votes.entry(who.to_string()).or_default();
        match list.iter_mut().find(|(k, _)| *k == kin) {
            Some(v) => v.1 += n,
            None => list.push((kin, n)),
        }
    };
    for (spk, lines) in per_spk {
        let name: Vec<&str> = spk.split(|c: char| !c.is_ascii_alphabetic()).filter(|w| !w.is_empty()).collect();
        for i in 0..name.len() {
            if let Some((kin, _, _)) = kin_at(&name, i) {
                add(spk, kin, 2);
            }
        }
        for &(_, line) in lines {
            let low = en_lower(line);
            if low.split(|c: char| !c.is_ascii_alphabetic()).any(|w| w.starts_with("nya") && w[3..].chars().all(|c| matches!(c, 'a' | 'n' | 'h'))) {
                add(spk, Kin::Cat, 1);
            }
            if line.contains('?') || !low.contains("i'm") && !low.contains("i am") && !low.contains(" is ") && !low.contains("'s a") {
                continue;
            }
            for clause in low.split(['.', ',', '!', ';', ':', '(', ')', '\n']) {
                if let Some((who, kin, sure)) = stated_kin(clause, spk, per_spk) {
                    add(&who, kin, if sure { 2 } else { 1 });
                }
            }
        }
    }
    votes
        .into_iter()
        .map(|(who, list)| {
            let best = list.iter().filter(|(k, n)| *n >= 2 && *k != Kin::School).max_by_key(|(_, n)| *n).map(|(k, _)| *k);
            let school = list.iter().any(|(k, n)| *n >= 2 && *k == Kin::School).then_some(Kin::School);
            (who, best.into_iter().chain(school).collect())
        })
        .collect()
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
    shy: bool,
    lewd: bool,
    kin: Vec<Kin>,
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
            shy: false,
            lewd: false,
            kin: Vec::new(),
            tics: Vec::new(),
        }
    }
}

impl SpeakerProfile {
    fn is(&self, kin: Kin) -> bool {
        self.kin.contains(&kin)
    }

    pub(crate) fn swear_level(&self, orig: &str, mood: LineMood) -> u8 {
        let base: u8 = if self.register == VoiceRegister::Rude || self.profanity >= 2 {
            3
        } else if self.profanity == 1 && self.is(Kin::Rough) {
            3
        } else if self.shy || self.profanity == 0 && (self.is(Kin::School) || self.is(Kin::Noble) || self.is(Kin::Machine)) {
            1
        } else {
            2
        };
        let letters = orig.chars().filter(|c| c.is_ascii_alphabetic()).count();
        let caps = orig.chars().filter(|c| c.is_ascii_uppercase()).count();
        let shout = orig.contains("!!") || orig.contains("?!") || orig.contains("!?") || letters >= 6 && caps * 10 >= letters * 8;
        let heated = match mood {
            LineMood::Angry | LineMood::Unhinged | LineMood::Yandere | LineMood::Scared => orig.contains('!'),
            LineMood::Aroused | LineMood::Nympho | LineMood::Masochist | LineMood::Dominant => !self.is(Kin::School),
            LineMood::Flirty | LineMood::Playful => self.lewd,
            _ => false,
        };
        if heated || shout {
            (base + 1).min(3)
        } else {
            base
        }
    }
}

#[derive(Clone, Debug, Default, Deserialize)]
pub(crate) struct VoiceOverride {
    #[serde(default)]
    register: Option<String>,
    #[serde(default)]
    profanity: Option<u8>,
    #[serde(default)]
    slang: Option<u8>,
    #[serde(default, rename = "type")]
    kind: Option<String>,
}

#[derive(Clone, Debug, Default)]
pub(crate) struct GameVoicesConfig {
    pub(crate) profiles: HashMap<String, VoiceOverride>,
    pub(crate) address: HashMap<String, String>,
}

pub(crate) fn load_game_voices(game_dir: &Path) -> GameVoicesConfig {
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

pub(crate) fn stable_line_hash(s: &str) -> u64 {
    let mut h: u64 = 0xcbf29ce484222325;
    for b in s.as_bytes() {
        h ^= *b as u64;
        h = h.wrapping_mul(0x100000001b3);
    }
    h
}

fn hesitates(line: &str, low: &str) -> bool {
    line.contains("...") || contains_en_word(low, "um") || contains_en_word(low, "uh") || low.contains("i mean")
}

pub(crate) fn infer_speaker_profiles(
    items: &[ExtractedItem],
    scene_nsfw: &[bool],
    overrides: &HashMap<String, VoiceOverride>,
) -> HashMap<String, SpeakerProfile> {
    const PROFANE: &[&str] = &["fuck", "fucking", "fucked", "shit", "damn", "bitch", "hell", "bastard", "ass", "asshole", "dumbass"];
    const SLANG: &[&str] = &["gonna", "wanna", "gotta", "ain't", "ya", "y'all", "kinda", "sorta", "dude", "bro", "lol", "whatcha"];
    const POLITE: &[&str] = &["please", "thank you", "sorry", "sir", "ma'am", "would you", "could you", "excuse me", "pardon"];
    const LEWD: &[&str] = &["cock", "cocks", "dick", "pussy", "horny", "boobs", "tits", "slut", "cum", "cumming", "blowjob", "naughty", "kinky", "pervert", "perverted", "orgasm"];

    let mut per_spk: HashMap<String, Vec<(usize, &str)>> = HashMap::new();
    let mut global_words: HashMap<String, usize> = HashMap::new();
    let mut total_say = 0usize;
    let mut global_sfw_lines = 0usize;
    let mut global_sfw_prof = 0usize;
    let mut global_warm_hits = 0usize;
    let mut global_hes = 0usize;
    let mut global_lewd = 0usize;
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
        if LEWD.iter().any(|w| contains_en_word(&low_all, w)) {
            global_lewd += 1;
        }
        if hesitates(&it.t, &low_all) {
            global_hes += 1;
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
    let game_avg_hes = global_hes as f32 / total_say.max(1) as f32;
    let game_avg_lewd = global_lewd as f32 / total_say.max(1) as f32;
    let game_avg_warm = global_warm_hits as f32 / total_say.max(1) as f32;
    let mut kins = infer_kins(&per_spk);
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
        let mut lewd_c = 0usize;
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
            if LEWD.iter().any(|w| contains_en_word(&low, w)) {
                lewd_c += 1;
            }
            if hesitates(line, &low) {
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
        let stut_r = stut_c as f32 / n;
        let hes_r = hes_c as f32 / n;
        let lewd = lewd_c >= 3 && lewd_c as f32 / n >= (game_avg_lewd * 2.0).max(0.05);
        let shy = profanity == 0
            && !lewd
            && n >= 8.0
            && (stut_r >= 0.04
                || hes_r >= (game_avg_hes * 1.3).max(0.20)
                || matches!(register, VoiceRegister::Polite | VoiceRegister::Formal));
        let mut prof = SpeakerProfile {
            register,
            profanity,
            slang,
            politeness: pol_r,
            stutter: stut_r,
            playful: play_c as f32 / n,
            hesitant: hes_r,
            loud: loud_c as f32 / n,
            avg_len,
            tsundere,
            warm,
            shy,
            lewd,
            kin: Vec::new(),
            tics: tics.into_iter().take(5).map(|(w, _)| w).collect(),
        };
        prof.kin = match overrides.get(&spk).and_then(|ov| ov.kind.as_deref()) {
            Some(kind) => {
                let low = kind.to_lowercase();
                let words: Vec<&str> = low.split(|c: char| !c.is_ascii_alphabetic()).filter(|w| !w.is_empty()).collect();
                (0..words.len()).filter_map(|i| kin_at(&words, i).map(|(kin, _, _)| kin)).collect()
            }
            None => kins.remove(&spk).unwrap_or_default(),
        };
        if prof.is(Kin::School) {
            prof.lewd = false;
        } else if prof.is(Kin::Tempter) {
            prof.lewd = true;
            prof.shy = false;
        }
        if prof.register == VoiceRegister::Neutral {
            if prof.is(Kin::School) || prof.is(Kin::Rough) {
                prof.register = VoiceRegister::Casual;
            } else if prof.is(Kin::Machine) {
                prof.register = VoiceRegister::Formal;
            } else if prof.is(Kin::Noble) {
                prof.register = VoiceRegister::Polite;
            }
        }
        if let Some(ov) = overrides.get(&spk) {
            if let Some(r) = ov.register.as_deref().and_then(VoiceRegister::from_str) {
                prof.register = r;
            }
            if let Some(p) = ov.profanity {
                prof.profanity = p.min(3);
                prof.shy = p == 0;
            }
            if let Some(sl) = ov.slang {
                prof.slang = sl.min(3);
            }
        }
        out.insert(spk, prof);
    }
    out
}

pub(crate) fn replace_ru_phrase(text: &str, from: &str, to: &str) -> String {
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

pub(crate) fn replace_leading_ru_word(text: &str, candidates: &[&str], replacement: &str) -> String {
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

pub(crate) fn apply_voice_profile_ru(orig: &str, text: &str, profile: &SpeakerProfile, is_vy: bool, swear: u8) -> String {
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
        "fuck you" => Some(match swear {
            3 => ["Иди нахуй", "Нахуй иди", "Да иди ты нахуй"][h3],
            2 => ["Иди на хрен", "Да иди ты на хрен", "Да иди ты в жопу"][h3],
            _ => ["Да иди ты", "Иди к чёрту", "Да ну тебя"][h3],
        }),
        "fuck off" => Some(match swear {
            3 => ["Отъебись", "Вали нахуй", "Отвали нахуй"][h3],
            2 => ["Отвали", "Вали на хрен", "Да отвали ты"][h3],
            _ => ["Отстань", "Оставь меня в покое", "Да отстань ты"][h3],
        }),
        "piss off" => Some(if profile.register == VoiceRegister::Rude || profile.profanity >= 2 {
            ["Отъебись", "Вали нахуй", "Отвали нахуй"][h3]
        } else if matches!(profile.register, VoiceRegister::Polite | VoiceRegister::Formal) {
            ["Оставьте меня в покое", "Уйдите отсюда", "Отстаньте"][h3]
        } else {
            ["Отвали", "Отстань", "Вали отсюда"][h3]
        }),
        "go fuck yourself" => Some(match swear {
            3 => ["Иди нахуй", "Нахуй иди", "Да иди ты нахуй"][h3],
            2 => ["Иди на хрен", "Да иди ты на хрен", "Да иди ты в жопу"][h3],
            _ => ["Иди к чёрту", "Да иди ты", "К чёрту тебя"][h3],
        }),
        "shut the fuck up" | "stfu" => Some(match swear {
            3 => ["Заткнись нахуй", "Ебало закрой", "Завали хлебало"][h3],
            2 => ["Заткнись на хрен", "Да заткнись ты уже", "Захлопнись"][h3],
            _ => ["Замолчи", "Да замолчи ты", "Помолчи уже"][h3],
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
        "what the fuck" | "wtf" => Some(match swear {
            3 => ["Какого хуя", "Чё за херня", "Что за пиздец"][h3],
            2 => ["Какого хрена", "Что за херня", "Чё за хрень"][h3],
            _ => ["Какого чёрта", "Что происходит", "Что за чёрт"][h3],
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
        "bullshit" => Some(match swear {
            3 => ["Пиздёж", "Хуйня какая-то", "Полный пиздёж"][h3],
            2 => ["Херня", "Херня какая-то", "Полная херня"][h3],
            _ => ["Чушь", "Бред какой-то", "Ерунда"][h3],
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
        s = replace_ru_phrase(&s, "типа того", "что-то вроде того");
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

    if (profile.is(Kin::Cat) || profile.is(Kin::Beast)) && profile.register != VoiceRegister::Rude {
        if en_low.contains("my ears") {
            for (from, to) in [("мои уши", "мои ушки"), ("Мои уши", "Мои ушки"), ("моих ушей", "моих ушек"), ("моими ушами", "моими ушками"), ("моим ушам", "моим ушкам")] {
                s = replace_ru_phrase(&s, from, to);
            }
        }
        if en_low.contains("my tail") {
            for (from, to) in [("мой хвост", "мой хвостик"), ("Мой хвост", "Мой хвостик"), ("моего хвоста", "моего хвостика"), ("моим хвостом", "моим хвостиком"), ("моему хвосту", "моему хвостику")] {
                s = replace_ru_phrase(&s, from, to);
            }
        }
    }
    if profile.is(Kin::School) && profile.profanity <= 1 && ["damn", "dammit", "damn it", "crap", "dang", "shoot", "darn"].iter().any(|w| contains_en_word(&en_low, w)) && !en_low.contains("fuck") {
        s = replace_ru_phrase(&s, "Чёрт возьми", "Блин");
        s = replace_ru_phrase(&s, "чёрт возьми", "блин");
        s = replace_ru_word(&s, "чёрт", "блин");
    }

    s
}
