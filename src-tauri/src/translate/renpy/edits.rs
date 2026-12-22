use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

use crate::translate::renpy::engine::{
    glossary_exact_match, has_direct_formal_address_en, has_direct_plural_address_en,
    polish_line_full, resolve_speaker_gender, tm_lookup, write_json_atomic, AddressRegister,
    GameTerm, GlossaryEntry, LineMood, SpeakerProfile,
};
use crate::translate::renpy::script::ScriptEntry;

pub(crate) const RENPY_TL_AT: &str = "zz_pd_translate.at.json";

#[derive(Clone, Debug, Deserialize, Serialize)]
pub(crate) struct EditEntry {
    pub(crate) t: String,
    #[serde(default)]
    pub(crate) w: String,
    #[serde(default)]
    pub(crate) s: String,
    #[serde(default)]
    pub(crate) prev: String,
    pub(crate) ru: String,
    #[serde(default)]
    pub(crate) why: String,
    #[serde(default)]
    pub(crate) by: String,
    #[serde(default)]
    pub(crate) at: String,
    #[serde(default)]
    pub(crate) any: u8,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub(crate) struct AtEntry {
    pub(crate) t: String,
    pub(crate) ru: String,
}

#[derive(Clone, Debug, Serialize)]
pub struct ImportEditsReport {
    pub game_key: String,
    pub file: String,
    pub accepted: usize,
    pub rejected: usize,
    pub conflicts: usize,
    pub total: usize,
    pub reasons: HashMap<String, usize>,
}

#[derive(Clone, Debug, Serialize)]
pub struct EditsStats {
    pub game_key: String,
    pub file: String,
    pub exists: bool,
    pub total: usize,
    pub any_count: usize,
    pub conflicts: usize,
    pub by_why: HashMap<String, usize>,
    pub by_speaker: HashMap<String, usize>,
}

#[derive(Deserialize)]
struct EditsWrapper {
    edits: Vec<EditEntry>,
}

pub(crate) fn normalize_game_key(path: &Path) -> String {
    let mut target = path;
    if let Some(name) = target.file_name().and_then(|n| n.to_str()) {
        if name.eq_ignore_ascii_case("game") {
            if let Some(parent) = target.parent() {
                target = parent;
            }
        }
    }
    let raw = target
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("game")
        .trim();
    let mut s = raw.to_string();
    loop {
        let low = s.to_ascii_lowercase();
        let mut stripped = false;
        for suf in [
            "-pc", "_pc", "-win", "_win", "-linux", "_linux", "-mac", "_mac",
            "-market", "_market", "-steam", "_steam", "-itch", "_itch",
            "-win_linux", "_win_linux", "-windows", "_windows",
        ] {
            if low.ends_with(suf) && s.len() > suf.len() {
                s.truncate(s.len() - suf.len());
                stripped = true;
                break;
            }
        }
        if stripped {
            continue;
        }
        if let Some(pos) = s.rfind(|c: char| c == '-' || c == '_' || c == ' ') {
            let tail = &s[pos + 1..];
            let tlow = tail.to_ascii_lowercase();
            let has_digit = tail.chars().any(|c| c.is_ascii_digit());
            let ver_chars_only = !tail.is_empty()
                && tail.chars().all(|c| {
                    c.is_ascii_digit() || c == '.' || c == 'v' || c == 'V' || c == 'a' || c == 'b' || c == 'r'
                });
            let starts_with_v_digit = tlow.starts_with('v')
                && tail.len() >= 2
                && tail.as_bytes()[1].is_ascii_digit();
            let looks_ver = ver_chars_only && has_digit && (tail.contains('.') || starts_with_v_digit);
            let looks_ch = tlow.starts_with("ch.")
                || (tlow.starts_with("ch")
                    && tail.len() > 2
                    && tail[2..].chars().all(|c| c.is_ascii_digit() || c == '.'))
                || tlow.starts_with("ep.")
                || (tlow.starts_with("ep")
                    && tail.len() > 2
                    && tail[2..].chars().all(|c| c.is_ascii_digit() || c == '.'))
                || (tlow.starts_with("ver") && tail[3..].chars().any(|c| c.is_ascii_digit()));
            if (looks_ver || looks_ch) && pos > 0 {
                s.truncate(pos);
                continue;
            }
        }
        break;
    }
    let mut out = String::with_capacity(s.len());
    let mut prev_us = false;
    for c in s.chars() {
        if c.is_ascii_alphanumeric() {
            out.push(c.to_ascii_lowercase());
            prev_us = false;
        } else if !prev_us && !out.is_empty() {
            out.push('_');
            prev_us = true;
        }
    }
    let trimmed = out.trim_matches('_').to_string();
    if trimmed.is_empty() {
        "game".to_string()
    } else {
        trimmed
    }
}

pub(crate) fn edits_file_path(app: &AppHandle, game_path: &Path) -> Option<(String, PathBuf)> {
    let key = normalize_game_key(game_path);
    let dir = app.path().app_data_dir().ok()?.join("tl_edits");
    Some((key.clone(), dir.join(format!("{key}.json"))))
}

fn parse_edits_text(raw: &str) -> Result<(Vec<EditEntry>, usize), String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok((Vec::new(), 0));
    }
    if trimmed.starts_with('[') {
        let list: Vec<EditEntry> = serde_json::from_str(trimmed).map_err(|e| e.to_string())?;
        return Ok((list, 0));
    }
    if trimmed.starts_with('{') {
        if let Ok(wrap) = serde_json::from_str::<EditsWrapper>(trimmed) {
            return Ok((wrap.edits, 0));
        }
        if let Ok(one) = serde_json::from_str::<EditEntry>(trimmed) {
            return Ok((vec![one], 0));
        }
    }
    let mut out = Vec::new();
    let mut bad = 0usize;
    for line in trimmed.lines() {
        let l = line.trim();
        if l.is_empty() {
            continue;
        }
        match serde_json::from_str::<EditEntry>(l) {
            Ok(e) => out.push(e),
            Err(_) => bad += 1,
        }
    }
    if out.is_empty() && bad > 0 {
        return Err("Не удалось разобрать файл правок".into());
    }
    Ok((out, bad))
}

pub(crate) fn load_game_edits(app: &AppHandle, game_path: &Path) -> Result<Vec<EditEntry>, String> {
    let Some((_, file)) = edits_file_path(app, game_path) else {
        return Ok(Vec::new());
    };
    if !file.exists() {
        return Ok(Vec::new());
    }
    let raw = std::fs::read_to_string(&file)
        .map_err(|e| format!("Не удалось прочитать файл правок {}: {e}", file.display()))?;
    let (entries, bad) = parse_edits_text(&raw)
        .map_err(|e| format!("Ошибка чтения файла правок {}: {e}", file.display()))?;
    if bad > 0 {
        return Err(format!(
            "Файл правок {} повреждён: {} некорректных строк",
            file.display(),
            bad
        ));
    }
    Ok(entries)
}

pub(crate) fn remove_at_entries_for_text(at_path: &Path, orig: &str) -> Result<(), String> {
    if !at_path.is_file() {
        return Ok(());
    }
    let raw = std::fs::read_to_string(at_path).map_err(|e| e.to_string())?;
    let mut map: HashMap<String, AtEntry> =
        serde_json::from_str(&raw).map_err(|e| e.to_string())?;
    let before = map.len();
    map.retain(|_, v| v.t != orig);
    if map.len() != before {
        write_json_atomic(at_path, &map)?;
    }
    Ok(())
}

fn extract_tag_multiset(s: &str) -> HashMap<String, usize> {
    let mut map: HashMap<String, usize> = HashMap::new();
    let chars: Vec<char> = s.chars().collect();
    let n = chars.len();
    let mut i = 0usize;
    while i < n {
        if chars[i] == '{' || chars[i] == '[' {
            let close = if chars[i] == '{' { '}' } else { ']' };
            let mut j = i + 1;
            while j < n && chars[j] != close {
                j += 1;
            }
            if j < n && chars[j] == close {
                let tok: String = chars[i..=j].iter().collect();
                *map.entry(tok).or_insert(0) += 1;
                i = j + 1;
                continue;
            }
        }
        i += 1;
    }
    map
}

fn edit_spec_key(e: &EditEntry) -> (String, String, String, String, u8) {
    (
        e.t.clone(),
        e.w.trim().to_ascii_lowercase(),
        e.s.trim().to_ascii_lowercase(),
        e.prev.clone(),
        if e.any != 0 { 1 } else { 0 },
    )
}

fn is_newer_edit(cand: &EditEntry, existing: &EditEntry) -> bool {
    if cand.at.is_empty() && existing.at.is_empty() {
        return true;
    }
    cand.at >= existing.at
}

pub(crate) struct EditIndex {
    l4: HashMap<(String, String, String, String), EditEntry>,
    l3: HashMap<(String, String, String), EditEntry>,
    l2: HashMap<(String, String), EditEntry>,
    l1_any: HashMap<String, EditEntry>,
    pub(crate) conflicts: usize,
}

impl EditIndex {
    pub(crate) fn build(entries: &[EditEntry]) -> Self {
        let mut l4: HashMap<(String, String, String, String), EditEntry> = HashMap::new();
        let mut l3: HashMap<(String, String, String), EditEntry> = HashMap::new();
        let mut l2: HashMap<(String, String), EditEntry> = HashMap::new();
        let mut l1_any: HashMap<String, EditEntry> = HashMap::new();
        let mut conflicts = 0usize;

        for e in entries {
            if e.t.is_empty() || e.ru.is_empty() {
                continue;
            }
            let w = e.w.trim().to_ascii_lowercase();
            let s = e.s.trim().to_ascii_lowercase();
            let prev = e.prev.clone();
            if !s.is_empty() && !prev.is_empty() {
                let k = (e.t.clone(), w, s, prev);
                if let Some(old) = l4.get(&k) {
                    if old.ru != e.ru {
                        conflicts += 1;
                        eprintln!("[tl_edits] conflict l4 t={:?} w={:?} s={:?}", e.t, e.w, e.s);
                        if is_newer_edit(e, old) {
                            l4.insert(k, e.clone());
                        }
                    }
                } else {
                    l4.insert(k, e.clone());
                }
            } else if !s.is_empty() {
                let k = (e.t.clone(), w, s);
                if let Some(old) = l3.get(&k) {
                    if old.ru != e.ru {
                        conflicts += 1;
                        eprintln!("[tl_edits] conflict l3 t={:?} w={:?} s={:?}", e.t, e.w, e.s);
                        if is_newer_edit(e, old) {
                            l3.insert(k, e.clone());
                        }
                    }
                } else {
                    l3.insert(k, e.clone());
                }
            } else if !w.is_empty() {
                let k = (e.t.clone(), w);
                if let Some(old) = l2.get(&k) {
                    if old.ru != e.ru {
                        conflicts += 1;
                        eprintln!("[tl_edits] conflict l2 t={:?} w={:?}", e.t, e.w);
                        if is_newer_edit(e, old) {
                            l2.insert(k, e.clone());
                        }
                    }
                } else {
                    l2.insert(k, e.clone());
                }
            } else if e.any != 0 {
                let k = e.t.clone();
                if let Some(old) = l1_any.get(&k) {
                    if old.ru != e.ru {
                        conflicts += 1;
                        eprintln!("[tl_edits] conflict l1_any t={:?}", e.t);
                        if is_newer_edit(e, old) {
                            l1_any.insert(k, e.clone());
                        }
                    }
                } else {
                    l1_any.insert(k, e.clone());
                }
            }
        }

        Self {
            l4,
            l3,
            l2,
            l1_any,
            conflicts,
        }
    }

    pub(crate) fn lookup(&self, t: &str, w: &str, v: &str, s: &str, prev: &str) -> Option<&str> {
        let wl = w.trim().to_ascii_lowercase();
        let vl = v.trim().to_ascii_lowercase();
        let sl = s.trim().to_ascii_lowercase();
        let mut who_keys: Vec<&str> = Vec::with_capacity(2);
        if !wl.is_empty() {
            who_keys.push(&wl);
        }
        if !vl.is_empty() && vl != wl {
            who_keys.push(&vl);
        }
        if who_keys.is_empty() {
            who_keys.push("");
        }
        if !sl.is_empty() && !prev.is_empty() {
            for &wk in &who_keys {
                if let Some(e) =
                    self.l4
                        .get(&(t.to_string(), wk.to_string(), sl.clone(), prev.to_string()))
                {
                    return Some(e.ru.as_str());
                }
            }
        }
        if !sl.is_empty() {
            for &wk in &who_keys {
                if let Some(e) = self.l3.get(&(t.to_string(), wk.to_string(), sl.clone())) {
                    return Some(e.ru.as_str());
                }
            }
        }
        for &wk in &who_keys {
            if !wk.is_empty() {
                if let Some(e) = self.l2.get(&(t.to_string(), wk.to_string())) {
                    return Some(e.ru.as_str());
                }
            }
        }
        if let Some(e) = self.l1_any.get(t) {
            return Some(e.ru.as_str());
        }
        None
    }

    pub(crate) fn lookup_any(&self, t: &str) -> Option<&str> {
        self.l1_any.get(t).map(|e| e.ru.as_str())
    }
}

fn prev_en_for_script(script: &[ScriptEntry]) -> Vec<String> {
    let mut out = vec![String::new(); script.len()];
    let mut parent_of: HashMap<(&str, &str, u32), u32> = HashMap::new();
    for e in script {
        if e.b != 0 {
            parent_of.insert((e.f.as_str(), e.s.as_str(), e.b), e.pb);
        }
    }
    for (i, e) in script.iter().enumerate() {
        let mut anc = Vec::with_capacity(4);
        anc.push(e.b);
        let mut cur = e.b;
        for _ in 0..32 {
            if cur == 0 {
                break;
            }
            let p = parent_of
                .get(&(e.f.as_str(), e.s.as_str(), cur))
                .copied()
                .unwrap_or(0);
            if anc.contains(&p) {
                break;
            }
            anc.push(p);
            cur = p;
        }
        let mut j = i;
        while j > 0 {
            j -= 1;
            let ej = &script[j];
            if ej.f != e.f || ej.s != e.s {
                break;
            }
            if ej.x == 0 && (ej.k == "say" || ej.k == "narr") && anc.contains(&ej.b) {
                out[i] = ej.t.clone();
                break;
            }
        }
    }
    out
}

fn infer_address_register_one(
    orig: &str,
    speaker: &str,
    listener: &str,
    scene: &str,
    overrides: &HashMap<String, String>,
) -> AddressRegister {
    if has_direct_plural_address_en(orig) {
        return AddressRegister::VyPlural;
    }
    if let Some(r) = crate::translate::renpy::address::from_passport(overrides, speaker, listener, scene) {
        return r;
    }
    if has_direct_formal_address_en(orig, speaker) {
        AddressRegister::Vy
    } else {
        AddressRegister::Ty
    }
}

#[derive(Clone, Hash, PartialEq, Eq)]
struct PolishCacheKey {
    t: String,
    w: String,
    listener: char,
    mood: u8,
    addr: u8,
    is_menu: bool,
    person: char,
}

fn addr_to_u8(a: AddressRegister) -> u8 {
    match a {
        AddressRegister::Ty => 0,
        AddressRegister::Vy => 1,
        AddressRegister::VyPlural => 2,
    }
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn build_ru_and_at_maps(
    script: &[ScriptEntry],
    s_moods: &[LineMood],
    s_listeners: &[String],
    overrides: &HashMap<String, String>,
    edit_index: &EditIndex,
    glossary: &[GlossaryEntry],
    tm_map: &HashMap<String, String>,
    ru_map: &mut HashMap<String, String>,
    game_genders: &HashMap<String, char>,
    game_terms: &HashMap<String, GameTerm>,
    address_overrides: &HashMap<String, String>,
    speaker_profiles: &HashMap<String, SpeakerProfile>,
    colloquial: bool,
) -> HashMap<String, AtEntry> {
    let mut at_map: HashMap<String, AtEntry> = HashMap::new();
    if script.is_empty() {
        for (k, v) in ru_map.iter_mut() {
            if let Some(ov) = overrides.get(k) {
                *v = ov.clone();
            } else if let Some(ed) = edit_index.lookup_any(k) {
                *v = ed.to_string();
            }
        }
        crate::translate::renpy::glossary::unify_game_names(
            script,
            overrides,
            edit_index,
            glossary,
            game_terms,
            ru_map,
            &mut at_map,
        );
        return at_map;
    }

    let prevs = prev_en_for_script(script);
    let base_listeners: Vec<char> = (0..script.len())
        .map(|i| match s_listeners.get(i).map(|s| s.as_str()).unwrap_or("") {
            "" => 'U',
            name => resolve_speaker_gender(name, game_genders),
        })
        .collect();
    let usual = crate::translate::renpy::engine::usual_listeners(script.iter().map(|e| e.w.as_str()).zip(base_listeners.iter().copied()));
    let mut per_show: Vec<Option<String>> = vec![None; script.len()];
    let mut pending_indices: Vec<(usize, usize)> = Vec::new();
    let mut key_to_job: HashMap<PolishCacheKey, usize> = HashMap::new();
    struct PolishJob<'a> {
        t: &'a str,
        raw_hit: &'a str,
        kind: &'static str,
        mood: LineMood,
        gender: char,
        listener: char,
        person: char,
        speaker: &'a str,
        addr_reg: AddressRegister,
    }
    let mut jobs: Vec<PolishJob<'_>> = Vec::new();

    for (i, entry) in script.iter().enumerate() {
        if entry.x != 0 {
            continue;
        }
        let t = entry.t.as_str();
        if let Some(ov) = overrides.get(t) {
            per_show[i] = Some(ov.clone());
        } else if let Some(ed) = edit_index.lookup(t, &entry.w, &entry.v, &entry.s, &prevs[i]) {
            per_show[i] = Some(ed.to_string());
        } else if let Some(gl) = glossary_exact_match(t, glossary) {
            per_show[i] = Some(gl.to_string());
        } else if let Some(raw_hit) = tm_lookup(tm_map, &crate::translate::renpy::engine::clarify_en(crate::translate::renpy::terms::hint_source(t, game_terms)))
            .map(|s| s.as_str())
            .or_else(|| ru_map.get(t).map(|s| s.as_str()))
        {
            let gender = resolve_speaker_gender(&entry.w, game_genders);
            let lst_name = s_listeners.get(i).map(|s| s.as_str()).unwrap_or("");
            let listener = if entry.k == "menu" {
                base_listeners[i]
            } else {
                crate::translate::renpy::engine::refine_listener(t, &entry.w, base_listeners[i], &usual, game_genders)
            };
            let mood = s_moods.get(i).copied().unwrap_or(LineMood::Neutral);
            let addr_reg = infer_address_register_one(t, &entry.w, lst_name, &entry.s, address_overrides);
            let is_menu = entry.k == "menu";
            let person = crate::translate::renpy::people::mentioned_gender(script, i, gender, listener);
            let key = PolishCacheKey {
                t: t.to_string(),
                w: entry.w.clone(),
                listener,
                mood: mood as u8,
                addr: addr_to_u8(addr_reg),
                is_menu,
                person,
            };
            let job_idx = if let Some(&existing) = key_to_job.get(&key) {
                existing
            } else {
                let idx = jobs.len();
                key_to_job.insert(key, idx);
                jobs.push(PolishJob {
                    t,
                    raw_hit,
                    kind: if is_menu { "menu" } else { "say" },
                    mood,
                    gender,
                    listener,
                    person,
                    speaker: entry.w.as_str(),
                    addr_reg,
                });
                idx
            };
            pending_indices.push((i, job_idx));
        }
    }

    if !jobs.is_empty() {
        let threads = std::thread::available_parallelism()
            .map(|n| n.get())
            .unwrap_or(4)
            .clamp(1, 12)
            .min(jobs.len());
        let chunk_size = (jobs.len() + threads - 1) / threads;
        let mut results: Vec<String> = vec![String::new(); jobs.len()];
        std::thread::scope(|s| {
            let mut rest_res = results.as_mut_slice();
            let mut offset = 0usize;
            while offset < jobs.len() {
                let end = (offset + chunk_size).min(jobs.len());
                let slice_jobs = &jobs[offset..end];
                let (slice_res, tail) = rest_res.split_at_mut(end - offset);
                rest_res = tail;
                offset = end;
                s.spawn(move || {
                    for (job, slot) in slice_jobs.iter().zip(slice_res.iter_mut()) {
                        let spk_prof =
                            speaker_profiles.get(&job.speaker.trim().to_ascii_lowercase());
                        let polished = polish_line_full(
                            job.t,
                            job.raw_hit,
                            job.kind,
                            job.mood,
                            job.gender,
                            job.listener,
                            job.speaker,
                            job.addr_reg,
                            spk_prof,
                            game_genders,
                            game_terms,
                            colloquial,
                        );
                        *slot = crate::translate::renpy::people::fix_role_gender(job.t, &polished, job.person, game_terms);
                    }
                });
            }
        });
        for (show_idx, job_idx) in pending_indices {
            per_show[show_idx] = Some(results[job_idx].clone());
        }
    }

    let mut freq: HashMap<&str, Vec<(String, usize)>> = HashMap::new();
    for (i, entry) in script.iter().enumerate() {
        if entry.x != 0 {
            continue;
        }
        if let Some(ref ru) = per_show[i] {
            let list = freq.entry(entry.t.as_str()).or_default();
            if let Some(pair) = list.iter_mut().find(|(r, _)| r == ru) {
                pair.1 += 1;
            } else {
                list.push((ru.clone(), 1));
            }
        }
    }

    let mut seen_t: HashSet<&str> = HashSet::new();
    for (t, list) in freq {
        if let Some((best_ru, _)) = list.into_iter().max_by_key(|(_, cnt)| *cnt) {
            ru_map.insert(t.to_string(), best_ru);
            seen_t.insert(t);
        }
    }

    for (k, v) in ru_map.iter_mut() {
        if seen_t.contains(k.as_str()) {
            continue;
        }
        if let Some(ov) = overrides.get(k) {
            *v = ov.clone();
        } else if let Some(ed) = edit_index.lookup_any(k) {
            *v = ed.to_string();
        }
    }

    for (i, entry) in script.iter().enumerate() {
        if entry.x != 0 || entry.id.is_empty() {
            continue;
        }
        let Some(ref show_ru) = per_show[i] else {
            continue;
        };
        let main_ru = ru_map.get(&entry.t).map(|s| s.as_str()).unwrap_or("");
        if show_ru.as_str() != main_ru {
            let at_key = if entry.k == "menu" {
                format!("{}\t{}", entry.id, entry.t)
            } else {
                entry.id.clone()
            };
            at_map.insert(
                at_key,
                AtEntry {
                    t: entry.t.clone(),
                    ru: show_ru.clone(),
                },
            );
        }
    }

    crate::translate::renpy::glossary::unify_game_names(
        script,
        overrides,
        edit_index,
        glossary,
        game_terms,
        ru_map,
        &mut at_map,
    );

    at_map
}

#[tauri::command]
pub fn lt_renpy_tl_import_edits(
    app: AppHandle,
    path: String,
    file: String,
) -> Result<ImportEditsReport, String> {
    let game_path = PathBuf::from(&path);
    let src_path = PathBuf::from(&file);
    let raw = std::fs::read_to_string(&src_path)
        .map_err(|e| format!("Не удалось прочитать {file}: {e}"))?;
    let (incoming, parse_bad) = parse_edits_text(&raw)?;

    let Some((game_key, dst_path)) = edits_file_path(&app, &game_path) else {
        return Err("Не удалось определить папку данных приложения".into());
    };

    let existing = load_game_edits(&app, &game_path)?;

    if let Some(parent) = dst_path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    if dst_path.is_file() {
        let ts = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);
        let bak_path = dst_path
            .parent()
            .unwrap()
            .join(format!("{game_key}.bak.{ts}.json"));
        let _ = std::fs::copy(&dst_path, &bak_path);
    }

    let mut reasons: HashMap<String, usize> = HashMap::new();
    if parse_bad > 0 {
        *reasons.entry("invalid_json".into()).or_insert(0) += parse_bad;
    }

    let mut merged: Vec<EditEntry> = existing;
    let mut key_pos: HashMap<(String, String, String, String, u8), usize> = HashMap::new();
    for (idx, e) in merged.iter().enumerate() {
        key_pos.insert(edit_spec_key(e), idx);
    }

    let mut accepted = 0usize;
    let mut rejected = parse_bad;
    let mut conflicts = 0usize;

    for e in incoming {
        if e.t.trim().is_empty() {
            rejected += 1;
            *reasons.entry("empty_t".into()).or_insert(0) += 1;
            continue;
        }
        if e.ru.trim().is_empty() {
            rejected += 1;
            *reasons.entry("empty_ru".into()).or_insert(0) += 1;
            continue;
        }
        if e.w.trim().is_empty() && e.s.trim().is_empty() && e.any == 0 {
            rejected += 1;
            *reasons.entry("no_scope".into()).or_insert(0) += 1;
            continue;
        }
        let src_tags = extract_tag_multiset(&e.t);
        if !src_tags.is_empty() && extract_tag_multiset(&e.ru) != src_tags {
            rejected += 1;
            *reasons.entry("tags_mismatch".into()).or_insert(0) += 1;
            continue;
        }
        let k = edit_spec_key(&e);
        if let Some(&pos) = key_pos.get(&k) {
            if merged[pos].ru != e.ru {
                conflicts += 1;
                eprintln!("[tl_edits] import conflict t={:?} w={:?} s={:?}", e.t, e.w, e.s);
            }
            if is_newer_edit(&e, &merged[pos]) {
                merged[pos] = e;
            }
        } else {
            key_pos.insert(k, merged.len());
            merged.push(e);
        }
        accepted += 1;
    }

    write_json_atomic(&dst_path, &merged)?;

    Ok(ImportEditsReport {
        game_key,
        file: dst_path.to_string_lossy().to_string(),
        accepted,
        rejected,
        conflicts,
        total: merged.len(),
        reasons,
    })
}

/// Пол героев из паспорта игры: `{"Dr. Karahadian": "F"}`. Новые записи важнее прежних.
#[tauri::command]
pub fn lt_renpy_tl_import_genders(path: String, file: String) -> Result<usize, String> {
    let game_dir = PathBuf::from(&path).join("game");
    if !game_dir.is_dir() {
        return Err(format!("Не найдена папка игры: {}", game_dir.display()));
    }
    let raw = std::fs::read_to_string(&file).map_err(|e| format!("Не удалось прочитать {file}: {e}"))?;
    let incoming: HashMap<String, String> = serde_json::from_str(&raw).map_err(|e| format!("Неверный файл пола героев: {e}"))?;
    let dst = game_dir.join(crate::translate::renpy::engine::RENPY_TL_GENDERS);
    let mut merged: HashMap<String, String> = match std::fs::read_to_string(&dst) {
        Ok(old) => serde_json::from_str(&old).map_err(|e| format!("Повреждён {}: {e}", dst.display()))?,
        Err(_) => HashMap::new(),
    };
    let mut accepted = 0usize;
    for (who, sex) in incoming {
        let sex = sex.trim().to_ascii_uppercase();
        if who.trim().is_empty() || !matches!(sex.as_str(), "F" | "M" | "U") {
            continue;
        }
        merged.insert(who.trim().to_string(), sex);
        accepted += 1;
    }
    if accepted == 0 {
        return Err("В файле нет ни одного героя с полом F, M или U".into());
    }
    write_json_atomic(&dst, &merged)?;
    Ok(accepted)
}

/// Термины из паспорта игры: `{"raid": {"en": "sortie", "fix": [["рейд", "вылазка"]]}}`.
/// Новые записи важнее прежних, остальные термины игры остаются.
#[tauri::command]
pub fn lt_renpy_tl_import_terms(path: String, file: String) -> Result<usize, String> {
    let game_dir = PathBuf::from(&path).join("game");
    if !game_dir.is_dir() {
        return Err(format!("Не найдена папка игры: {}", game_dir.display()));
    }
    let raw = std::fs::read_to_string(&file).map_err(|e| format!("Не удалось прочитать {file}: {e}"))?;
    let incoming: HashMap<String, serde_json::Value> = serde_json::from_str(&raw).map_err(|e| format!("Неверный файл терминов: {e}"))?;
    if incoming.is_empty() {
        return Err("В файле нет ни одного термина".into());
    }
    for (term, v) in &incoming {
        serde_json::from_value::<GameTerm>(v.clone()).map_err(|e| format!("Неверный термин «{term}»: {e}"))?;
    }
    let dst = game_dir.join(crate::translate::renpy::engine::RENPY_TL_TERMS);
    let mut merged: HashMap<String, serde_json::Value> = match std::fs::read_to_string(&dst) {
        Ok(old) => serde_json::from_str(&old).map_err(|e| format!("Повреждён {}: {e}", dst.display()))?,
        Err(_) => HashMap::new(),
    };
    let accepted = incoming.len();
    merged.extend(incoming);
    write_json_atomic(&dst, &merged)?;
    Ok(accepted)
}

/// «Ты» и «вы» из паспорта игры: `{"*->adele": "vy", "ggname->adele@scene_prologue*": "vy"}`.
/// Прежние правила обращения заменяются целиком, голоса героев остаются.
#[tauri::command]
pub fn lt_renpy_tl_import_address(path: String, file: String) -> Result<usize, String> {
    let game_dir = PathBuf::from(&path).join("game");
    if !game_dir.is_dir() {
        return Err(format!("Не найдена папка игры: {}", game_dir.display()));
    }
    let raw = std::fs::read_to_string(&file).map_err(|e| format!("Не удалось прочитать {file}: {e}"))?;
    let incoming: HashMap<String, String> = serde_json::from_str(&raw).map_err(|e| format!("Неверный файл обращений: {e}"))?;
    if incoming.is_empty() {
        return Err("В файле нет ни одного правила обращения".into());
    }
    for (pair, v) in &incoming {
        if !pair.contains("->") || crate::translate::renpy::address::register(v).is_none() {
            return Err(format!("Неверное правило «{pair}»: «{v}»"));
        }
    }
    let dst = game_dir.join(crate::translate::renpy::engine::RENPY_TL_VOICES);
    let mut voices: serde_json::Map<String, serde_json::Value> = match std::fs::read_to_string(&dst) {
        Ok(old) => serde_json::from_str(&old).map_err(|e| format!("Повреждён {}: {e}", dst.display()))?,
        Err(_) => serde_json::Map::new(),
    };
    let accepted = incoming.len();
    voices.insert("address".into(), serde_json::json!(incoming));
    write_json_atomic(&dst, &voices)?;
    Ok(accepted)
}

#[tauri::command]
pub fn lt_renpy_tl_edits_stats(app: AppHandle, path: String) -> Result<EditsStats, String> {
    let game_path = PathBuf::from(&path);
    let Some((game_key, dst_path)) = edits_file_path(&app, &game_path) else {
        return Err("Не удалось определить папку данных приложения".into());
    };
    let exists = dst_path.is_file();
    let entries = load_game_edits(&app, &game_path)?;
    let idx = EditIndex::build(&entries);
    let mut by_why: HashMap<String, usize> = HashMap::new();
    let mut by_speaker: HashMap<String, usize> = HashMap::new();
    let mut any_count = 0usize;
    for e in &entries {
        if e.any != 0 {
            any_count += 1;
        }
        let why_key = if e.why.trim().is_empty() {
            "unspecified".to_string()
        } else {
            e.why.trim().to_string()
        };
        *by_why.entry(why_key).or_insert(0) += 1;
        let spk_key = if e.w.trim().is_empty() {
            "(any)".to_string()
        } else {
            e.w.trim().to_string()
        };
        *by_speaker.entry(spk_key).or_insert(0) += 1;
    }
    Ok(EditsStats {
        game_key,
        file: dst_path.to_string_lossy().to_string(),
        exists,
        total: entries.len(),
        any_count,
        conflicts: idx.conflicts,
        by_why,
        by_speaker,
    })
}
