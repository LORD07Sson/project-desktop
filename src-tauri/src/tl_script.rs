use std::collections::{HashMap, HashSet, VecDeque};

use serde::{Deserialize, Serialize};

use crate::renpy_translate::{
    apply_sprite_emotion_scores, best_mood_from_scores, count_soft_nsfw_en, ctx_has_hard_nsfw,
    ctx_has_sfw_reset, has_ambiguous_come_en, has_hard_nsfw_en, has_sfw_anchor_en,
    is_strong_sfw_reset_en, is_vocative_name, score_line_moods, ExtractedItem, LineMood,
};

#[allow(dead_code)]
#[derive(Clone, Deserialize, Serialize)]
pub(crate) struct ScriptEntry {
    #[serde(default)]
    pub(crate) id: String,
    #[serde(default)]
    pub(crate) f: String,
    #[serde(default)]
    pub(crate) l: u32,
    #[serde(default)]
    pub(crate) s: String,
    #[serde(default)]
    pub(crate) k: String,
    #[serde(default)]
    pub(crate) w: String,
    #[serde(default)]
    pub(crate) v: String,
    #[serde(default)]
    pub(crate) t: String,
    #[serde(default)]
    pub(crate) e: String,
    #[serde(default)]
    pub(crate) m: u32,
    #[serde(default)]
    pub(crate) n: u32,
    #[serde(default)]
    pub(crate) b: u32,
    #[serde(default)]
    pub(crate) x: u8,
    #[serde(rename = "dyn", default)]
    pub(crate) dyn_name: u8,
    #[serde(default)]
    pub(crate) th: u8,
}

fn same_scope(a: &ScriptEntry, b: &ScriptEntry) -> bool {
    a.f == b.f && a.s == b.s && a.b == b.b
}

pub(crate) fn infer_listeners_from_script(script: &[ScriptEntry]) -> Vec<String> {
    const WINDOW: usize = 3;
    let mut speaker_set: HashSet<String> = HashSet::new();
    for entry in script {
        if entry.k != "say" || entry.x != 0 || entry.th != 0 {
            continue;
        }
        let w = entry.w.trim();
        if !w.is_empty() {
            speaker_set.insert(w.to_string());
        }
    }
    let names: Vec<&String> = speaker_set.iter().filter(|n| n.chars().count() >= 3).collect();
    let mut out = Vec::with_capacity(script.len());
    for (i, entry) in script.iter().enumerate() {
        let who = entry.w.trim();
        if entry.k != "say" || entry.x != 0 || entry.th != 0 || who.is_empty() {
            out.push(String::new());
            continue;
        }
        let voc: Vec<&&String> = names
            .iter()
            .filter(|n| n.as_str() != who && is_vocative_name(&entry.t, n))
            .collect();
        if voc.len() == 1 {
            out.push(voc[0].to_string());
            continue;
        }
        let mut others: HashSet<&str> = HashSet::new();
        let mut seen = 0usize;
        let mut j = i;
        while j > 0 && seen < WINDOW {
            j -= 1;
            if !same_scope(&script[j], entry) {
                break;
            }
            if script[j].k != "say" || script[j].x != 0 || script[j].th != 0 {
                continue;
            }
            let w = script[j].w.trim();
            if !w.is_empty() {
                seen += 1;
                if w != who {
                    others.insert(w);
                }
            }
        }
        seen = 0;
        let mut j = i + 1;
        while j < script.len() && seen < WINDOW && same_scope(&script[j], entry) {
            if script[j].k == "say" && script[j].x == 0 && script[j].th == 0 {
                let w = script[j].w.trim();
                if !w.is_empty() {
                    seen += 1;
                    if w != who {
                        others.insert(w);
                    }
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

pub(crate) fn infer_dynamic_moods_from_script(script: &[ScriptEntry]) -> Vec<LineMood> {
    const WINDOW_SIZE: usize = 16;
    let mut windows: HashMap<String, VecDeque<[u16; 16]>> = HashMap::new();
    let mut out = Vec::with_capacity(script.len());
    let mut prev_mood = LineMood::Neutral;
    let mut prev_scope: Option<(&str, &str, u32)> = None;
    for entry in script {
        let cur_scope = (entry.f.as_str(), entry.s.as_str(), entry.b);
        if prev_scope.is_some() && prev_scope != Some(cur_scope) {
            prev_mood = LineMood::Neutral;
            windows.clear();
        }
        prev_scope = Some(cur_scope);
        if entry.x != 0 {
            out.push(LineMood::Neutral);
            continue;
        }
        let mut sc = score_line_moods(&entry.t);
        apply_sprite_emotion_scores(&entry.e, &mut sc);
        let (line_mood, line_val) = best_mood_from_scores(&sc);
        if entry.k != "say" || entry.w.trim().is_empty() {
            let chosen = if line_val >= 2 { line_mood } else { LineMood::Neutral };
            prev_mood = chosen;
            out.push(chosen);
            continue;
        }
        let key = entry.w.trim().to_ascii_lowercase();
        let win = windows
            .entry(key)
            .or_insert_with(|| VecDeque::with_capacity(WINDOW_SIZE + 1));
        if win.len() >= WINDOW_SIZE {
            win.pop_front();
        }
        win.push_back(sc);

        let chosen = if line_val >= 3 {
            line_mood
        } else {
            let trimmed_low = entry.t.trim().to_ascii_lowercase();
            let is_short_ambiguous = trimmed_low.len() <= 24
                && matches!(
                    trimmed_low.trim_end_matches(&['.', '!', '?', '…'][..]),
                    "fine" | "sure" | "whatever" | "really" | "oh, really" | "if you say so"
                        | "how nice" | "okay" | "ok" | "yes" | "more" | "please"
                );
            if is_short_ambiguous && prev_mood != LineMood::Neutral {
                match prev_mood {
                    LineMood::Angry | LineMood::Cold | LineMood::Tsundere => LineMood::Cold,
                    LineMood::Aroused
                    | LineMood::Masochist
                    | LineMood::Nympho
                    | LineMood::Dominant
                    | LineMood::Flirty
                    | LineMood::Playful => prev_mood,
                    _ => LineMood::Neutral,
                }
            } else {
                let mut agg = [0u32; 16];
                let mut total_w = 0u32;
                for (pos, w_entry) in win.iter().enumerate() {
                    let recency = (pos as u32) + 1;
                    for idx in 1..16 {
                        let v = (w_entry[idx] as u32) * recency;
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

pub(crate) fn infer_scene_nsfw_from_script(script: &[ScriptEntry]) -> Vec<bool> {
    let mut out = Vec::with_capacity(script.len());
    let mut heat: u8 = 0;
    let mut prev_scope: Option<(&str, &str, u32)> = None;
    for entry in script {
        let cur_scope = (entry.f.as_str(), entry.s.as_str(), entry.b);
        if prev_scope.is_some() && prev_scope != Some(cur_scope) {
            heat = 0;
        }
        prev_scope = Some(cur_scope);
        if entry.x != 0 {
            out.push(false);
            continue;
        }
        let ctx_low = entry.s.to_ascii_lowercase();
        let low = entry.t.to_ascii_lowercase();
        if has_hard_nsfw_en(&low) {
            heat = 6;
            out.push(true);
            continue;
        }
        if has_sfw_anchor_en(&low)
            || (ctx_has_sfw_reset(&ctx_low)
                && count_soft_nsfw_en(&low) == 0
                && !ctx_has_hard_nsfw(&entry.e, &ctx_low))
        {
            if is_strong_sfw_reset_en(&low) || ctx_has_sfw_reset(&ctx_low) {
                heat = 0;
            } else {
                heat = heat.saturating_sub(2);
            }
            out.push(false);
            continue;
        }
        if ctx_has_hard_nsfw(&entry.e, &ctx_low) {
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

pub(crate) fn project_listeners_to_items(
    items: &[ExtractedItem],
    script: &[ScriptEntry],
    per_script: &[String],
) -> Vec<String> {
    let mut by_text_who: HashMap<(&str, &str), &str> = HashMap::new();
    let mut by_text: HashMap<&str, &str> = HashMap::new();
    for (entry, listener) in script.iter().zip(per_script.iter()) {
        if entry.x != 0 || listener.is_empty() {
            continue;
        }
        by_text_who
            .entry((entry.t.as_str(), entry.w.trim()))
            .or_insert(listener.as_str());
        by_text.entry(entry.t.as_str()).or_insert(listener.as_str());
    }
    items
        .iter()
        .map(|it| {
            by_text_who
                .get(&(it.t.as_str(), it.w.trim()))
                .or_else(|| by_text.get(it.t.as_str()))
                .map(|s| (*s).to_string())
                .unwrap_or_default()
        })
        .collect()
}

pub(crate) fn project_moods_to_items(
    items: &[ExtractedItem],
    script: &[ScriptEntry],
    per_script: &[LineMood],
) -> Vec<LineMood> {
    let mut by_text_who: HashMap<(&str, &str), LineMood> = HashMap::new();
    let mut by_text: HashMap<&str, LineMood> = HashMap::new();
    for (entry, &mood) in script.iter().zip(per_script.iter()) {
        if entry.x != 0 {
            continue;
        }
        let key = (entry.t.as_str(), entry.w.trim());
        match by_text_who.get(&key) {
            None => {
                by_text_who.insert(key, mood);
            }
            Some(&prev) if prev == LineMood::Neutral && mood != LineMood::Neutral => {
                by_text_who.insert(key, mood);
            }
            _ => {}
        }
        match by_text.get(entry.t.as_str()) {
            None => {
                by_text.insert(entry.t.as_str(), mood);
            }
            Some(&prev) if prev == LineMood::Neutral && mood != LineMood::Neutral => {
                by_text.insert(entry.t.as_str(), mood);
            }
            _ => {}
        }
    }
    items
        .iter()
        .map(|it| {
            by_text_who
                .get(&(it.t.as_str(), it.w.trim()))
                .or_else(|| by_text.get(it.t.as_str()))
                .copied()
                .unwrap_or(LineMood::Neutral)
        })
        .collect()
}

pub(crate) fn project_nsfw_to_items(
    items: &[ExtractedItem],
    script: &[ScriptEntry],
    per_script: &[bool],
) -> Vec<bool> {
    let mut by_text_who: HashMap<(&str, &str), bool> = HashMap::new();
    let mut by_text: HashMap<&str, bool> = HashMap::new();
    for (entry, &flag) in script.iter().zip(per_script.iter()) {
        if entry.x != 0 {
            continue;
        }
        let e1 = by_text_who
            .entry((entry.t.as_str(), entry.w.trim()))
            .or_insert(false);
        *e1 |= flag;
        let e2 = by_text.entry(entry.t.as_str()).or_insert(false);
        *e2 |= flag;
    }
    items
        .iter()
        .map(|it| {
            by_text_who
                .get(&(it.t.as_str(), it.w.trim()))
                .or_else(|| by_text.get(it.t.as_str()))
                .copied()
                .unwrap_or(false)
        })
        .collect()
}
