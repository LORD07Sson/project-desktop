use std::collections::{HashMap, HashSet, VecDeque};

use serde::{Deserialize, Serialize};

use crate::translate::renpy::engine::{
    apply_sprite_emotion_scores, best_mood_from_scores, count_soft_nsfw_en, ctx_has_hard_nsfw,
    ctx_has_sfw_reset, has_ambiguous_come_en, has_hard_nsfw_en, has_sfw_anchor_en,
    is_strong_sfw_reset_en, is_vocative_name, score_line_moods, ExtractedItem, LineMood, LINE_MOOD_COUNT,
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
    pub(crate) pb: u32,
    #[serde(default)]
    pub(crate) x: u8,
    #[serde(rename = "dyn", default)]
    pub(crate) dyn_name: u8,
    #[serde(default)]
    pub(crate) th: u8,
}

fn detect_kinship_vocative(text: &str, who: &str) -> Option<&'static str> {
    const KINSHIP: &[(&str, &str)] = &[
        ("mom", "Mom"),
        ("mommy", "Mom"),
        ("mama", "Mom"),
        ("mother", "Mom"),
        ("dad", "Dad"),
        ("daddy", "Dad"),
        ("papa", "Dad"),
        ("father", "Dad"),
        ("sis", "Sister"),
        ("sister", "Sister"),
        ("bro", "Brother"),
        ("brother", "Brother"),
    ];
    for &(kw, canonical) in KINSHIP {
        if !who.eq_ignore_ascii_case(canonical) && is_vocative_name(text, kw) {
            return Some(canonical);
        }
    }
    None
}

fn branch_ancestors(parent_of: &HashMap<(&str, &str, u32), u32>, f: &str, s: &str, b: u32) -> Vec<u32> {
    let mut res = Vec::with_capacity(4);
    res.push(b);
    let mut cur = b;
    for _ in 0..32 {
        if cur == 0 {
            break;
        }
        let p = parent_of.get(&(f, s, cur)).copied().unwrap_or(0);
        if res.contains(&p) {
            break;
        }
        res.push(p);
        cur = p;
    }
    res
}

fn is_thought_speaker(who: &str) -> bool {
    matches!(who.to_ascii_lowercase().as_str(), "thinking" | "thought" | "thoughts" | "your thoughts" | "mc thoughts")
}

fn thought_addresses_someone(text: &str) -> bool {
    !text.contains("[mc]")
        && !text.contains("[name]")
        && text
            .split(|c: char| !c.is_ascii_alphabetic())
            .any(|w| w.eq_ignore_ascii_case("you") || w.eq_ignore_ascii_case("your") || w.eq_ignore_ascii_case("yourself"))
}

pub(crate) fn infer_listeners_from_script(script: &[ScriptEntry]) -> Vec<String> {
    const WINDOW: usize = 3;
    const EXT_WINDOW: usize = 8;
    let mut speaker_set: HashSet<String> = HashSet::new();
    let mut dyn_counts: HashMap<&str, usize> = HashMap::new();
    let mut say_counts: HashMap<&str, usize> = HashMap::new();
    let mut total_say = 0usize;
    let mut parent_of: HashMap<(&str, &str, u32), u32> = HashMap::new();
    for entry in script {
        if entry.b != 0 {
            parent_of.insert((entry.f.as_str(), entry.s.as_str(), entry.b), entry.pb);
        }
        if entry.k != "say" || entry.th != 0 {
            continue;
        }
        let w = entry.w.trim();
        if !w.is_empty() && !is_thought_speaker(w) {
            speaker_set.insert(w.to_string());
            *say_counts.entry(w).or_insert(0) += 1;
            total_say += 1;
            if entry.dyn_name != 0 {
                *dyn_counts.entry(w).or_insert(0) += 1;
            }
        }
    }
    let protag: String = dyn_counts
        .into_iter()
        .max_by_key(|&(_, cnt)| cnt)
        .map(|(w, _)| w.to_string())
        .unwrap_or_default();
    let main_hero: String = if !protag.is_empty() {
        protag.clone()
    } else {
        let mut top: Vec<(&str, usize)> = say_counts.into_iter().collect();
        top.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(b.0)));
        if let Some(&(who, n)) = top.first() {
            let next = top.get(1).map_or(0, |t| t.1);
            if n * 5 >= total_say && n * 2 >= next * 3 {
                who.to_string()
            } else {
                String::new()
            }
        } else {
            String::new()
        }
    };
    let names: Vec<&String> = speaker_set.iter().filter(|n| n.chars().count() >= 3).collect();

    let mut out = vec![String::new(); script.len()];
    let mut multi: Vec<(usize, Option<String>, Option<String>, Vec<u32>, Option<u32>)> = Vec::new();

    for (i, entry) in script.iter().enumerate() {
        let who = entry.w.trim();
        if entry.k != "say" || entry.x != 0 || entry.th != 0 || who.is_empty() {
            continue;
        }
        let thought = is_thought_speaker(who);
        if thought && !thought_addresses_someone(&entry.t) {
            continue;
        }
        let who = if thought && !main_hero.is_empty() { main_hero.as_str() } else { who };
        let voc: Vec<&&String> = names
            .iter()
            .filter(|n| !n.eq_ignore_ascii_case(who) && is_vocative_name(&entry.t, n))
            .collect();
        if voc.len() == 1 {
            out[i] = voc[0].to_string();
            continue;
        }
        if !protag.is_empty()
            && !who.eq_ignore_ascii_case(&protag)
            && ["[name]", "[profn]", "[proln]"]
                .iter()
                .any(|tok| is_vocative_name(&entry.t, tok))
        {
            out[i] = protag.clone();
            continue;
        }
        if let Some(kin) = detect_kinship_vocative(&entry.t, who) {
            out[i] = kin.to_string();
            continue;
        }

        let f = entry.f.as_str();
        let s = entry.s.as_str();
        let b = entry.b;
        let anc = branch_ancestors(&parent_of, f, s, b);

        let mut allow_back_b: Option<u32> = None;
        let mut j = i;
        while j > 0 {
            j -= 1;
            let ej = &script[j];
            if ej.f != f || ej.s != s {
                break;
            }
            if ej.k == "say" && ej.th == 0 && !ej.w.trim().is_empty() {
                let pb_cand = ej.b;
                if pb_cand != b && !anc.contains(&pb_cand) {
                    let cand_anc = branch_ancestors(&parent_of, f, s, pb_cand);
                    if cand_anc.contains(&b) {
                        let mut branch_speakers: HashSet<&str> = HashSet::new();
                        let mut k = j;
                        let mut cnt = 0usize;
                        loop {
                            let ek = &script[k];
                            if ek.f != f || ek.s != s || ek.b != pb_cand {
                                break;
                            }
                            if ek.k == "say" && ek.th == 0 {
                                let w = ek.w.trim();
                                if !w.is_empty() {
                                    branch_speakers.insert(w);
                                    cnt += 1;
                                    if cnt >= 6 {
                                        break;
                                    }
                                }
                            }
                            if k == 0 {
                                break;
                            }
                            k -= 1;
                        }
                        if branch_speakers.contains(who) || branch_speakers.len() <= 1 {
                            allow_back_b = Some(pb_cand);
                        }
                    }
                }
                break;
            }
        }

        let mut allow_fwd_child = false;
        let mut j = i + 1;
        while j < script.len() {
            let ej = &script[j];
            if ej.f != f || ej.s != s {
                break;
            }
            if ej.k == "say" && ej.th == 0 && !ej.w.trim().is_empty() {
                if ej.b != b && !anc.contains(&ej.b) {
                    let cand_anc = branch_ancestors(&parent_of, f, s, ej.b);
                    if cand_anc.contains(&b) {
                        allow_fwd_child = true;
                    }
                }
                break;
            }
            j += 1;
        }

        let scan_window = |win: usize| -> (HashSet<&str>, Option<&str>, Option<&str>) {
            let mut others: HashSet<&str> = HashSet::new();
            let mut prev_other: Option<&str> = None;
            let mut next_other: Option<&str> = None;
            let mut seen = 0usize;
            let mut jj = i;
            while jj > 0 && seen < win {
                jj -= 1;
                let ej = &script[jj];
                if ej.f != f || ej.s != s {
                    break;
                }
                if ej.k == "say" && ej.th == 0 {
                    if anc.contains(&ej.b) || allow_back_b == Some(ej.b) {
                        let w = ej.w.trim();
                        if !w.is_empty() && !is_thought_speaker(w) {
                            seen += 1;
                            if w != who {
                                others.insert(w);
                                if prev_other.is_none() {
                                    prev_other = Some(w);
                                }
                            }
                        }
                    }
                }
            }
            seen = 0;
            let mut jj = i + 1;
            while jj < script.len() && seen < win {
                let ej = &script[jj];
                if ej.f != f || ej.s != s {
                    break;
                }
                if ej.k == "say" && ej.th == 0 {
                    let fwd_ok = anc.contains(&ej.b)
                        || (allow_fwd_child
                            && branch_ancestors(&parent_of, f, s, ej.b).contains(&b));
                    if fwd_ok {
                        let w = ej.w.trim();
                        if !w.is_empty() && !is_thought_speaker(w) {
                            seen += 1;
                            if w != who {
                                others.insert(w);
                                if next_other.is_none() {
                                    next_other = Some(w);
                                }
                            }
                        }
                    }
                }
                jj += 1;
            }
            (others, prev_other, next_other)
        };

        if !main_hero.is_empty() && !who.eq_ignore_ascii_case(&main_hero) {
            if let Some(reply) = scan_window(EXT_WINDOW).2 {
                let aside = script[i + 1..]
                    .iter()
                    .find(|e| e.f == entry.f && e.s == entry.s && e.k == "say" && e.th == 0 && e.w.trim() == reply)
                    .is_some_and(|e| e.t.split(|c: char| !c.is_alphanumeric()).any(|w| w == who) && !is_vocative_name(&e.t, who));
                if !aside || entry.t.contains('[') {
                    out[i] = reply.to_string();
                    continue;
                }
                if let Some(prev) = scan_window(WINDOW).1 {
                    out[i] = prev.to_string();
                    continue;
                }
            }
        }

        let (mut others, mut prev_other, mut next_other) = scan_window(WINDOW);
        if others.is_empty() {
            let ext = scan_window(EXT_WINDOW);
            others = ext.0;
            prev_other = ext.1;
            next_other = ext.2;
        }
        if others.len() == 1 {
            out[i] = others.iter().next().unwrap().to_string();
        } else if !main_hero.is_empty()
            && who.eq_ignore_ascii_case(&main_hero)
            && prev_other.is_some()
            && prev_other == next_other
        {
            out[i] = prev_other.unwrap().to_string();
        } else if others.len() > 1 {
            multi.push((
                i,
                prev_other.map(|s| s.to_string()),
                next_other.map(|s| s.to_string()),
                anc,
                allow_back_b,
            ));
        }
    }

    for _ in 0..3 {
        let mut changed = false;
        for &(i, ref prev_other, ref next_other, ref anc, allow_back_b) in &multi {
            if !out[i].is_empty() {
                continue;
            }
            let entry = &script[i];
            let f = entry.f.as_str();
            let s = entry.s.as_str();
            let who = entry.w.trim();
            let mut adj_listeners: HashSet<String> = HashSet::new();

            let mut j = i;
            let mut steps = 0usize;
            while j > 0 && steps < 8 {
                j -= 1;
                let ej = &script[j];
                if ej.f != f || ej.s != s {
                    break;
                }
                if ej.k == "say" && ej.th == 0 && (anc.contains(&ej.b) || allow_back_b == Some(ej.b)) {
                    steps += 1;
                    if ej.w.trim() == who && !out[j].is_empty() {
                        adj_listeners.insert(out[j].clone());
                        break;
                    }
                }
            }

            let mut j = i + 1;
            let mut steps = 0usize;
            while j < script.len() && steps < 8 {
                let ej = &script[j];
                if ej.f != f || ej.s != s {
                    break;
                }
                if ej.k == "say" && ej.th == 0 && anc.contains(&ej.b) {
                    steps += 1;
                    if ej.w.trim() == who && !out[j].is_empty() {
                        adj_listeners.insert(out[j].clone());
                        break;
                    }
                }
                j += 1;
            }

            if let Some(p) = prev_other {
                if adj_listeners.contains(p) {
                    out[i] = p.clone();
                    changed = true;
                    continue;
                }
            }
            if let Some(n) = next_other {
                if adj_listeners.contains(n) {
                    out[i] = n.clone();
                    changed = true;
                }
            }
        }
        if !changed {
            break;
        }
    }

    for (i, _, next_other, ..) in &multi {
        if out[*i].is_empty() {
            if let Some(n) = next_other {
                out[*i] = n.clone();
            }
        }
    }

    for (i, entry) in script.iter().enumerate() {
        if entry.k != "menu" || entry.x != 0 || !out[i].is_empty() {
            continue;
        }
        let voc: Vec<&&String> = names
            .iter()
            .filter(|n| is_vocative_name(&entry.t, n))
            .collect();
        if voc.len() == 1 {
            out[i] = voc[0].to_string();
            continue;
        }
        if let Some(kin) = detect_kinship_vocative(&entry.t, "") {
            out[i] = kin.to_string();
            continue;
        }
        let f = entry.f.as_str();
        let s = entry.s.as_str();
        let b = entry.b;
        let anc = branch_ancestors(&parent_of, f, s, b);

        let mut fwd_listener: Option<String> = None;
        let mut fwd_other: Option<String> = None;
        let mut child_b: Option<u32> = None;
        let mut seen_say = 0usize;
        for j in (i + 1)..script.len() {
            let ej = &script[j];
            if ej.f != f || ej.s != s || ej.k == "menu" {
                break;
            }
            if child_b.is_none() && ej.b != b && branch_ancestors(&parent_of, f, s, ej.b).contains(&b) {
                child_b = Some(ej.b);
            }
            if let Some(cb) = child_b {
                if ej.b != cb && !branch_ancestors(&parent_of, f, s, ej.b).contains(&cb) {
                    break;
                }
            }
            if ej.k == "say" && ej.th == 0 {
                let w = ej.w.trim();
                if !w.is_empty() {
                    seen_say += 1;
                    if !out[j].is_empty() && (w.eq_ignore_ascii_case(&protag) || ej.t == entry.t) {
                        fwd_listener = Some(out[j].clone());
                        break;
                    }
                    if fwd_other.is_none() && !w.eq_ignore_ascii_case(&protag) {
                        fwd_other = Some(w.to_string());
                    }
                    if seen_say >= 4 {
                        break;
                    }
                }
            }
        }
        if let Some(l) = fwd_listener {
            out[i] = l;
            continue;
        }

        let mut back_other: Option<String> = None;
        let mut j = i;
        while j > 0 {
            j -= 1;
            let ej = &script[j];
            if ej.f != f || ej.s != s {
                break;
            }
            if ej.k == "say" && ej.th == 0 && (ej.b == b || anc.contains(&ej.b)) {
                let w = ej.w.trim();
                if !w.is_empty() && !w.eq_ignore_ascii_case(&protag) {
                    back_other = Some(w.to_string());
                    break;
                }
            }
        }
        if let Some(l) = fwd_other.or(back_other) {
            out[i] = l;
        }
    }

    out
}

pub(crate) fn infer_dynamic_moods_from_script(script: &[ScriptEntry]) -> Vec<LineMood> {
    const WINDOW_SIZE: usize = 16;
    let mut windows: HashMap<String, VecDeque<[u16; LINE_MOOD_COUNT]>> = HashMap::new();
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
                for (pos, w_entry) in win.iter().enumerate() {
                    let recency = (pos as u32) + 1;
                    for idx in 1..LINE_MOOD_COUNT {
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
