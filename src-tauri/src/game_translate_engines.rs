use std::collections::HashMap;
use std::fs;
use std::io::{Cursor, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};

use flate2::read::ZlibDecoder;
use serde::{Deserialize, Serialize};
use sha1::{Digest, Sha1};
use tauri::{AppHandle, Manager};

const UNITY_MARKER: &str = ".pd_unity_tl";
const UNREAL_PAK_NAME: &str = "zzz_pd_translate_P.pak";
const UNREAL_PAK_OFF: &str = "zzz_pd_translate_P.pak.off";
const UNREAL_META_FILE: &str = "zz_pd_translate.unreal.json";
const UNREAL_RU_FILE: &str = "zz_pd_translate.unreal.ru.json";
const LOCRES_MAGIC: [u8; 16] = [
    0x0E, 0x14, 0x74, 0x75, 0x67, 0x4A, 0x03, 0xFC,
    0x4A, 0x15, 0x90, 0x9D, 0xC3, 0x37, 0x7F, 0x1B,
];
const PAK_MAGIC: u32 = 0x5A6F12E1;

#[derive(Clone, Debug)]
pub enum GameEngine {
    RenPy { game_dirs: Vec<PathBuf> },
    Unity { root: PathBuf, il2cpp: bool, x64: bool },
    Unreal { root: PathBuf, paks_dir: PathBuf, game_dir: PathBuf },
}

impl GameEngine {
    pub fn kind(&self) -> &'static str {
        match self {
            GameEngine::RenPy { .. } => "renpy",
            GameEngine::Unity { .. } => "unity",
            GameEngine::Unreal { .. } => "unreal",
        }
    }

    pub fn label(&self) -> String {
        match self {
            GameEngine::RenPy { .. } => "Ren'Py".into(),
            GameEngine::Unity { il2cpp, x64, .. } => format!(
                "Unity ({}, {})",
                if *il2cpp { "IL2CPP" } else { "Mono" },
                if *x64 { "x64" } else { "x86" }
            ),
            GameEngine::Unreal { .. } => "Unreal Engine".into(),
        }
    }
}

fn pe_is_x64(path: &Path) -> Option<bool> {
    let mut f = fs::File::open(path).ok()?;
    let mut dos = [0u8; 64];
    f.read_exact(&mut dos).ok()?;
    if &dos[0..2] != b"MZ" {
        return None;
    }
    let pe_off = u32::from_le_bytes([dos[60], dos[61], dos[62], dos[63]]) as u64;
    f.seek(SeekFrom::Start(pe_off)).ok()?;
    let mut hdr = [0u8; 6];
    f.read_exact(&mut hdr).ok()?;
    if &hdr[0..4] != b"PE\0\0" {
        return None;
    }
    let machine = u16::from_le_bytes([hdr[4], hdr[5]]);
    match machine {
        0x8664 => Some(true),
        0x014c => Some(false),
        _ => None,
    }
}

fn detect_unity_dir(dir: &Path) -> Option<(PathBuf, bool, bool)> {
    let has_player = dir.join("UnityPlayer.dll").is_file();
    let has_il2cpp_dll = dir.join("GameAssembly.dll").is_file();
    let mut has_data = false;
    let mut has_il2cpp_data = false;
    if let Ok(rd) = fs::read_dir(dir) {
        for e in rd.flatten() {
            let p = e.path();
            if p.is_dir() {
                let name = e.file_name().to_string_lossy().into_owned();
                if name.ends_with("_Data") {
                    if p.join("Managed").is_dir() || p.join("globalgamemanagers").is_file() || p.join("il2cpp_data").is_dir() {
                        has_data = true;
                    }
                    if p.join("il2cpp_data").is_dir() {
                        has_il2cpp_data = true;
                    }
                }
            }
        }
    }
    if !has_player && !has_il2cpp_dll && !has_data {
        return None;
    }
    let il2cpp = has_il2cpp_dll || has_il2cpp_data;
    let x64 = pe_is_x64(&dir.join("UnityPlayer.dll"))
        .or_else(|| pe_is_x64(&dir.join("GameAssembly.dll")))
        .unwrap_or(true);
    Some((dir.to_path_buf(), il2cpp, x64))
}

fn detect_unreal_dir(dir: &Path) -> Option<(PathBuf, PathBuf, PathBuf)> {
    let direct_paks = dir.join("Content").join("Paks");
    if direct_paks.is_dir() {
        return Some((dir.to_path_buf(), direct_paks, dir.to_path_buf()));
    }
    if let Ok(rd) = fs::read_dir(dir) {
        for e in rd.flatten() {
            let sub = e.path();
            if !sub.is_dir() {
                continue;
            }
            let name = e.file_name().to_string_lossy().to_lowercase();
            if name == "engine" || name == "redist" || name == "_commonredist" {
                continue;
            }
            let paks = sub.join("Content").join("Paks");
            if paks.is_dir() {
                return Some((dir.to_path_buf(), paks, sub));
            }
        }
    }
    None
}

pub fn detect_engine(root: &Path) -> Option<GameEngine> {
    let renpy_dirs = crate::luatools::renpy_game_dirs_in(root);
    if !renpy_dirs.is_empty() {
        return Some(GameEngine::RenPy { game_dirs: renpy_dirs });
    }
    if let Some((u_root, il2cpp, x64)) = detect_unity_dir(root) {
        return Some(GameEngine::Unity { root: u_root, il2cpp, x64 });
    }
    if let Some((ue_root, paks_dir, game_dir)) = detect_unreal_dir(root) {
        return Some(GameEngine::Unreal { root: ue_root, paks_dir, game_dir });
    }
    if let Ok(rd) = fs::read_dir(root) {
        for e in rd.flatten() {
            let sub = e.path();
            if !sub.is_dir() {
                continue;
            }
            if let Some((u_root, il2cpp, x64)) = detect_unity_dir(&sub) {
                return Some(GameEngine::Unity { root: u_root, il2cpp, x64 });
            }
            if let Some((ue_root, paks_dir, game_dir)) = detect_unreal_dir(&sub) {
                return Some(GameEngine::Unreal { root: ue_root, paks_dir, game_dir });
            }
            if let Ok(rd2) = fs::read_dir(&sub) {
                for e2 in rd2.flatten() {
                    let sub2 = e2.path();
                    if !sub2.is_dir() {
                        continue;
                    }
                    if let Some((u_root, il2cpp, x64)) = detect_unity_dir(&sub2) {
                        return Some(GameEngine::Unity { root: u_root, il2cpp, x64 });
                    }
                    if let Some((ue_root, paks_dir, game_dir)) = detect_unreal_dir(&sub2) {
                        return Some(GameEngine::Unreal { root: ue_root, paks_dir, game_dir });
                    }
                }
            }
        }
    }
    None
}

pub fn find_supported_game_root(picked: &Path) -> Option<(PathBuf, GameEngine)> {
    if let Some(eng) = detect_engine(picked) {
        return Some((picked.to_path_buf(), eng));
    }
    if picked.file_name().map(|n| n.eq_ignore_ascii_case("game")).unwrap_or(false) {
        if let Some(parent) = picked.parent() {
            if let Some(eng) = detect_engine(parent) {
                return Some((parent.to_path_buf(), eng));
            }
        }
    }
    if let Ok(rd) = fs::read_dir(picked) {
        for e in rd.flatten() {
            let sub = e.path();
            if sub.is_dir() {
                if let Some(eng) = detect_engine(&sub) {
                    return Some((sub, eng));
                }
            }
        }
    }
    None
}

fn unity_tl_file(root: &Path) -> PathBuf {
    root.join("BepInEx")
        .join("Translation")
        .join("ru")
        .join("Text")
        .join("_AutoGeneratedTranslations.txt")
}

fn doorstop_is_enabled(root: &Path) -> bool {
    let cfg = root.join("doorstop_config.ini");
    let Ok(text) = fs::read_to_string(cfg) else {
        return false;
    };
    for line in text.lines() {
        let t = line.trim();
        if let Some((k, v)) = t.split_once('=') {
            if k.trim().eq_ignore_ascii_case("enabled") {
                return v.trim().eq_ignore_ascii_case("true");
            }
        }
    }
    false
}

pub fn unity_state(root: &Path) -> (bool, usize, usize) {
    let has_xunity = root.join("BepInEx").join("plugins").join("XUnity.AutoTranslator").is_dir()
        || root.join("BepInEx").join("config").join("AutoTranslatorConfig.ini").is_file();
    let enabled = has_xunity && root.join("winhttp.dll").is_file() && doorstop_is_enabled(root);
    let mut translated = 0usize;
    if let Ok(text) = fs::read_to_string(unity_tl_file(root)) {
        for line in text.lines() {
            let t = line.trim();
            if t.is_empty() || t.starts_with("//") || t.starts_with("r:\"") || t.starts_with("sr:\"") {
                continue;
            }
            if let Some((k, v)) = t.split_once('=') {
                if !k.trim().is_empty() && !v.trim().is_empty() && k.trim() != v.trim() {
                    translated += 1;
                }
            }
        }
    }
    (enabled, translated, translated)
}

pub fn unity_set(root: &Path, enable: bool) -> Result<(), String> {
    let cfg_path = root.join("doorstop_config.ini");
    if !cfg_path.is_file() {
        return Err("Переводчик Unity ещё не установлен, нажмите «Перевести»".into());
    }
    let text = fs::read_to_string(&cfg_path).map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    let mut replaced = false;
    for line in text.lines() {
        let t = line.trim();
        if !replaced {
            if let Some((k, _)) = t.split_once('=') {
                if k.trim().eq_ignore_ascii_case("enabled") {
                    out.push(format!("enabled = {}", if enable { "true" } else { "false" }));
                    replaced = true;
                    continue;
                }
            }
        }
        out.push(line.to_string());
    }
    if !replaced {
        out.push(format!("enabled = {}", if enable { "true" } else { "false" }));
    }
    fs::write(&cfg_path, out.join("\r\n") + "\r\n").map_err(|e| e.to_string())
}

pub fn unity_clear(root: &Path) -> Result<(), String> {
    let bep = root.join("BepInEx");
    if bep.join(UNITY_MARKER).is_file() {
        let _ = fs::remove_dir_all(&bep);
        for f in ["winhttp.dll", "doorstop_config.ini", ".doorstop_version", "changelog.txt"] {
            let _ = fs::remove_file(root.join(f));
        }
        let _ = fs::remove_dir_all(root.join("doorstop_libs"));
    } else {
        let _ = fs::remove_dir_all(bep.join("plugins").join("XUnity.AutoTranslator"));
        let _ = fs::remove_file(bep.join("config").join("AutoTranslatorConfig.ini"));
        let _ = fs::remove_dir_all(bep.join("Translation").join("ru"));
    }
    Ok(())
}

fn cache_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("tl_engines_cache");
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir)
}

async fn download_cached(
    client: &reqwest::Client,
    cache: &Path,
    filename: &str,
    url: &str,
) -> Result<PathBuf, String> {
    let target = cache.join(filename);
    if target.is_file() && fs::metadata(&target).map(|m| m.len() > 10_000).unwrap_or(false) {
        return Ok(target);
    }
    let resp = client
        .get(url)
        .header("User-Agent", "project-desktop")
        .send()
        .await
        .map_err(|e| format!("Ошибка загрузки {filename}: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("HTTP {} при загрузке {filename}", resp.status()));
    }
    let bytes = resp.bytes().await.map_err(|e| e.to_string())?;
    let tmp = target.with_extension("tmp");
    fs::write(&tmp, &bytes).map_err(|e| e.to_string())?;
    let _ = fs::remove_file(&target);
    fs::rename(&tmp, &target).map_err(|e| e.to_string())?;
    Ok(target)
}

async fn resolve_xunity_url(client: &reqwest::Client, il2cpp: bool) -> (String, String) {
    let fallback = if il2cpp {
        (
            "XUnity.AutoTranslator-BepInEx-IL2CPP-5.4.5.zip".to_string(),
            "https://github.com/bbepis/XUnity.AutoTranslator/releases/download/v5.4.5/XUnity.AutoTranslator-BepInEx-IL2CPP-5.4.5.zip".to_string(),
        )
    } else {
        (
            "XUnity.AutoTranslator-BepInEx-5.4.5.zip".to_string(),
            "https://github.com/bbepis/XUnity.AutoTranslator/releases/download/v5.4.5/XUnity.AutoTranslator-BepInEx-5.4.5.zip".to_string(),
        )
    };
    let Ok(resp) = client
        .get("https://api.github.com/repos/bbepis/XUnity.AutoTranslator/releases/latest")
        .header("User-Agent", "project-desktop")
        .send()
        .await
    else {
        return fallback;
    };
    let Ok(val) = resp.json::<serde_json::Value>().await else {
        return fallback;
    };
    let Some(assets) = val.get("assets").and_then(|a| a.as_array()) else {
        return fallback;
    };
    for a in assets {
        let name = a.get("name").and_then(|v| v.as_str()).unwrap_or("");
        let url = a.get("browser_download_url").and_then(|v| v.as_str()).unwrap_or("");
        if !name.ends_with(".zip") || url.is_empty() {
            continue;
        }
        let matches_kind = if il2cpp {
            name.starts_with("XUnity.AutoTranslator-BepInEx-IL2CPP-")
        } else {
            name.starts_with("XUnity.AutoTranslator-BepInEx-") && !name.contains("IL2CPP")
        };
        if matches_kind {
            return (name.to_string(), url.to_string());
        }
    }
    fallback
}

fn extract_zip_into(zip_path: &Path, dest: &Path) -> Result<(), String> {
    let f = fs::File::open(zip_path).map_err(|e| e.to_string())?;
    let mut archive = zip::ZipArchive::new(f).map_err(|e| e.to_string())?;
    for i in 0..archive.len() {
        let mut entry = archive.by_index(i).map_err(|e| e.to_string())?;
        let Some(rel) = entry.enclosed_name().map(|p| p.to_path_buf()) else {
            continue;
        };
        let out_path = dest.join(rel);
        if entry.is_dir() {
            fs::create_dir_all(&out_path).map_err(|e| e.to_string())?;
        } else {
            if let Some(p) = out_path.parent() {
                fs::create_dir_all(p).map_err(|e| e.to_string())?;
            }
            let mut out_f = fs::File::create(&out_path).map_err(|e| e.to_string())?;
            std::io::copy(&mut entry, &mut out_f).map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

fn write_xunity_config(root: &Path) -> Result<(), String> {
    let cfg_dir = root.join("BepInEx").join("config");
    fs::create_dir_all(&cfg_dir).map_err(|e| e.to_string())?;
    let tl_dir = root.join("BepInEx").join("Translation").join("ru").join("Text");
    fs::create_dir_all(&tl_dir).map_err(|e| e.to_string())?;
    let ini = "\
[Service]\r\n\
Endpoint=GoogleTranslateV2\r\n\
FallbackEndpoint=GoogleTranslate\r\n\
\r\n\
[General]\r\n\
Language=ru\r\n\
FromLanguage=en\r\n\
\r\n\
[Files]\r\n\
Directory=Translation\\{Lang}\\Text\r\n\
OutputFile=Translation\\{Lang}\\Text\\_AutoGeneratedTranslations.txt\r\n\
\r\n\
[TextFrameworks]\r\n\
EnableUGUI=True\r\n\
EnableNGUI=True\r\n\
EnableTextMeshPro=True\r\n\
EnableTextMesh=True\r\n\
EnableIMGUI=False\r\n\
\r\n\
[Behaviour]\r\n\
MaxCharactersPerTranslation=350\r\n\
IgnoreWhitespaceInDialogue=True\r\n\
IgnoreWhitespaceInNGUI=True\r\n\
MinDialogueChars=20\r\n\
ForceSplitTextAfterCharacters=0\r\n\
EnableUIResizing=True\r\n\
ForceUIResizing=True\r\n\
ResizeUILineSpacingScale=0.88\r\n\
EnableBatching=True\r\n\
UseStaticTranslations=True\r\n\
OverrideFont=Arial\r\n\
HandleRichText=True\r\n\
HtmlEntityPreprocessing=True\r\n";
    let cfg_path = cfg_dir.join("AutoTranslatorConfig.ini");
    if !cfg_path.is_file() {
        fs::write(&cfg_path, ini).map_err(|e| e.to_string())?;
    }
    let regex_txt = "\
r:\"^Page (\\d+|[AQ])$\"=Страница $1\r\n\
r:\"^Slot (\\d+)$\"=Слот $1\r\n\
r:\"^Day (\\d+)$\"=День $1\r\n\
r:\"^Week (\\d+)$\"=Неделя $1\r\n\
r:\"^Chapter (\\d+)$\"=Глава $1\r\n\
r:\"^Episode (\\d+)$\"=Эпизод $1\r\n\
r:\"^Part (\\d+)$\"=Часть $1\r\n\
r:\"^Act (\\d+)$\"=Акт $1\r\n\
r:\"^Scene (\\d+)$\"=Сцена $1\r\n\
r:\"^Level (\\d+)$\"=Уровень $1\r\n\
r:\"^Lv\\.?\\s*(\\d+)$\"=Ур. $1\r\n\
r:\"^Stage (\\d+)$\"=Этап $1\r\n\
r:\"^Round (\\d+)$\"=Раунд $1\r\n\
r:\"^Turn (\\d+)$\"=Ход $1\r\n\
r:\"^Floor (\\d+)$\"=Этаж $1\r\n\
r:\"^Rank (\\d+)$\"=Ранг $1\r\n\
r:\"^Save (\\d+)$\"=Сохранение $1\r\n\
r:\"^Quest (\\d+)$\"=Задание $1\r\n\
r:\"^You gained (\\+?\\d+) (.+)$\"=Вы получили $1 $2\r\n\
r:\"^You received (\\+?\\d+) (.+)$\"=Вы получили $1 $2\r\n\
r:\"^You lost (\\d+) (.+)$\"=Вы потеряли $1 $2\r\n";
    let regex_path = tl_dir.join("_Regex.txt");
    if !regex_path.is_file() {
        let _ = fs::write(&regex_path, regex_txt);
    }
    Ok(())
}

pub fn unity_read_translations(root: &Path) -> Vec<(String, String)> {
    let mut out = Vec::new();
    let Ok(text) = fs::read_to_string(unity_tl_file(root)) else {
        return out;
    };
    for line in text.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with("//") || trimmed.starts_with("r:\"") || trimmed.starts_with("sr:\"") {
            continue;
        }
        if let Some((k, v)) = line.split_once('=') {
            if !k.trim().is_empty() {
                out.push((k.to_string(), v.to_string()));
            }
        }
    }
    out
}

pub fn unity_edit_translation(root: &Path, orig: &str, new_tr: &str) -> Result<(), String> {
    let tl_path = unity_tl_file(root);
    if let Some(p) = tl_path.parent() {
        fs::create_dir_all(p).map_err(|e| e.to_string())?;
    }
    let clean_orig = orig.replace('\r', "").replace('\n', "\\n");
    let clean_tr = new_tr.replace('\r', "").replace('\n', "\\n");
    let mut out = Vec::new();
    let mut replaced = false;
    if let Ok(text) = fs::read_to_string(&tl_path) {
        for line in text.lines() {
            if let Some((k, _)) = line.split_once('=') {
                if k == clean_orig || k == orig {
                    out.push(format!("{clean_orig}={clean_tr}"));
                    replaced = true;
                    continue;
                }
            }
            out.push(line.to_string());
        }
    }
    if !replaced {
        out.push(format!("{clean_orig}={clean_tr}"));
    }
    fs::write(&tl_path, out.join("\r\n") + "\r\n").map_err(|e| e.to_string())
}

pub async fn unity_install_and_sync(
    app: &AppHandle,
    client: &reqwest::Client,
    root: &Path,
    il2cpp: bool,
    x64: bool,
    new_tm: &mut HashMap<String, String>,
    seed_pairs: &[(String, String)],
    polish: impl Fn(&str, &str) -> (String, String),
) -> Result<usize, String> {
    let cache = cache_dir(app)?;
    let needs_bep = !root.join("winhttp.dll").is_file() || !root.join("BepInEx").join("core").is_dir();
    let needs_xunity = !root.join("BepInEx").join("plugins").join("XUnity.AutoTranslator").is_dir();

    if needs_bep {
        let (bep_name, bep_url) = match (il2cpp, x64) {
            (false, true) => (
                "BepInEx_win_x64_5.4.23.2.zip",
                "https://github.com/BepInEx/BepInEx/releases/download/v5.4.23.2/BepInEx_win_x64_5.4.23.2.zip",
            ),
            (false, false) => (
                "BepInEx_win_x86_5.4.23.2.zip",
                "https://github.com/BepInEx/BepInEx/releases/download/v5.4.23.2/BepInEx_win_x86_5.4.23.2.zip",
            ),
            (true, true) => (
                "BepInEx-Unity.IL2CPP-win-x64-6.0.0-pre.2.zip",
                "https://github.com/BepInEx/BepInEx/releases/download/v6.0.0-pre.2/BepInEx-Unity.IL2CPP-win-x64-6.0.0-pre.2.zip",
            ),
            (true, false) => (
                "BepInEx-Unity.IL2CPP-win-x86-6.0.0-pre.2.zip",
                "https://github.com/BepInEx/BepInEx/releases/download/v6.0.0-pre.2/BepInEx-Unity.IL2CPP-win-x86-6.0.0-pre.2.zip",
            ),
        };
        let zip_path = download_cached(client, &cache, bep_name, bep_url).await?;
        let r_clone = root.to_path_buf();
        tokio::task::spawn_blocking(move || extract_zip_into(&zip_path, &r_clone))
            .await
            .map_err(|e| e.to_string())??;
        let _ = fs::write(root.join("BepInEx").join(UNITY_MARKER), "1");
    }

    if needs_xunity {
        let (xu_name, xu_url) = resolve_xunity_url(client, il2cpp).await;
        let zip_path = download_cached(client, &cache, &xu_name, &xu_url).await?;
        let r_clone = root.to_path_buf();
        tokio::task::spawn_blocking(move || extract_zip_into(&zip_path, &r_clone))
            .await
            .map_err(|e| e.to_string())??;
    }

    write_xunity_config(root)?;
    let _ = unity_set(root, true);

    let tl_path = unity_tl_file(root);
    let mut count = 0usize;
    let mut seen_keys = std::collections::HashSet::new();
    let mut out = Vec::new();
    if let Ok(text) = fs::read_to_string(&tl_path) {
        for line in text.lines() {
            let trimmed = line.trim();
            if trimmed.is_empty() || trimmed.starts_with("//") || trimmed.starts_with("r:\"") || trimmed.starts_with("sr:\"") {
                out.push(line.to_string());
                continue;
            }
            if let Some((k, v)) = line.split_once('=') {
                seen_keys.insert(k.to_string());
                let (tm_raw, game_raw) = polish(k, v);
                let tm_clean = tm_raw.replace('\r', "").replace('\n', "\\n");
                let polished = game_raw.replace('\r', "").replace('\n', "\\n");
                if !polished.trim().is_empty() && polished.trim() != k.trim() {
                    count += 1;
                    if !k.contains("\\n") && k.len() <= 300 && !tm_clean.trim().is_empty() && tm_clean.trim() != k.trim() {
                        new_tm.insert(k.to_string(), tm_clean);
                    }
                }
                out.push(format!("{k}={polished}"));
            } else {
                out.push(line.to_string());
            }
        }
    }
    for (k, v) in seed_pairs {
        if !k.is_empty() && !v.is_empty() && !k.contains('\n') && !k.contains('=') && !seen_keys.contains(k) {
            seen_keys.insert(k.clone());
            let clean_v = v.replace('\r', "").replace('\n', "\\n");
            out.push(format!("{k}={clean_v}"));
            count += 1;
        }
    }
    if !out.is_empty() {
        let _ = fs::write(&tl_path, out.join("\r\n") + "\r\n");
    }
    Ok(count)
}

#[derive(Clone, Serialize, Deserialize, Default)]
pub struct UnrealTlMeta {
    pub total: usize,
    pub translated: usize,
    pub files: usize,
}

pub fn unreal_state(paks_dir: &Path) -> (bool, usize, usize) {
    let enabled = paks_dir.join(UNREAL_PAK_NAME).is_file();
    let meta: UnrealTlMeta = fs::read_to_string(paks_dir.join(UNREAL_META_FILE))
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default();
    (enabled, meta.translated, meta.total)
}

pub fn unreal_set(paks_dir: &Path, enable: bool) -> Result<(), String> {
    let active = paks_dir.join(UNREAL_PAK_NAME);
    let off = paks_dir.join(UNREAL_PAK_OFF);
    if enable {
        if active.is_file() {
            return Ok(());
        }
        if off.is_file() {
            return fs::rename(&off, &active).map_err(|e| e.to_string());
        }
        return Err("Патч перевода Unreal ещё не создан, нажмите «Перевести»".into());
    } else {
        if active.is_file() {
            let _ = fs::remove_file(&off);
            return fs::rename(&active, &off).map_err(|e| e.to_string());
        }
        Ok(())
    }
}

pub fn unreal_ru_path(paks_dir: &Path) -> PathBuf {
    paks_dir.join(UNREAL_RU_FILE)
}

pub fn unreal_clear(paks_dir: &Path) -> Result<(), String> {
    let _ = fs::remove_file(paks_dir.join(UNREAL_PAK_NAME));
    let _ = fs::remove_file(paks_dir.join(UNREAL_PAK_OFF));
    let _ = fs::remove_file(paks_dir.join(UNREAL_META_FILE));
    let _ = fs::remove_file(paks_dir.join(UNREAL_RU_FILE));
    Ok(())
}

pub fn unreal_save_meta(paks_dir: &Path, total: usize, translated: usize, files: usize) {
    let meta = UnrealTlMeta { total, translated, files };
    if let Ok(s) = serde_json::to_string(&meta) {
        let _ = fs::write(paks_dir.join(UNREAL_META_FILE), s);
    }
}

fn read_u8<R: Read>(r: &mut R) -> Result<u8, String> {
    let mut b = [0u8; 1];
    r.read_exact(&mut b).map_err(|e| e.to_string())?;
    Ok(b[0])
}

fn read_i32<R: Read>(r: &mut R) -> Result<i32, String> {
    let mut b = [0u8; 4];
    r.read_exact(&mut b).map_err(|e| e.to_string())?;
    Ok(i32::from_le_bytes(b))
}

fn read_u32<R: Read>(r: &mut R) -> Result<u32, String> {
    let mut b = [0u8; 4];
    r.read_exact(&mut b).map_err(|e| e.to_string())?;
    Ok(u32::from_le_bytes(b))
}

fn read_i64<R: Read>(r: &mut R) -> Result<i64, String> {
    let mut b = [0u8; 8];
    r.read_exact(&mut b).map_err(|e| e.to_string())?;
    Ok(i64::from_le_bytes(b))
}

fn read_u64<R: Read>(r: &mut R) -> Result<u64, String> {
    let mut b = [0u8; 8];
    r.read_exact(&mut b).map_err(|e| e.to_string())?;
    Ok(u64::from_le_bytes(b))
}

fn read_fstring<R: Read>(r: &mut R) -> Result<String, String> {
    let len = read_i32(r)?;
    if len == 0 {
        return Ok(String::new());
    }
    if len > 0 {
        let n = len as usize;
        if n > 16 * 1024 * 1024 {
            return Err("invalid fstring length".into());
        }
        let mut buf = vec![0u8; n];
        r.read_exact(&mut buf).map_err(|e| e.to_string())?;
        if buf.last() == Some(&0) {
            buf.pop();
        }
        Ok(String::from_utf8_lossy(&buf).into_owned())
    } else {
        let n = (-len) as usize;
        if n > 8 * 1024 * 1024 {
            return Err("invalid utf16 fstring length".into());
        }
        let mut buf = vec![0u8; n * 2];
        r.read_exact(&mut buf).map_err(|e| e.to_string())?;
        let mut u16s = Vec::with_capacity(n);
        for chunk in buf.chunks_exact(2) {
            u16s.push(u16::from_le_bytes([chunk[0], chunk[1]]));
        }
        if u16s.last() == Some(&0) {
            u16s.pop();
        }
        Ok(String::from_utf16_lossy(&u16s))
    }
}

fn write_fstring<W: Write>(w: &mut W, s: &str) -> Result<(), String> {
    if s.is_empty() {
        w.write_all(&0i32.to_le_bytes()).map_err(|e| e.to_string())?;
        return Ok(());
    }
    if s.is_ascii() {
        let len = (s.len() + 1) as i32;
        w.write_all(&len.to_le_bytes()).map_err(|e| e.to_string())?;
        w.write_all(s.as_bytes()).map_err(|e| e.to_string())?;
        w.write_all(&[0u8]).map_err(|e| e.to_string())?;
    } else {
        let u16s: Vec<u16> = s.encode_utf16().collect();
        let len = -((u16s.len() + 1) as i32);
        w.write_all(&len.to_le_bytes()).map_err(|e| e.to_string())?;
        for u in u16s {
            w.write_all(&u.to_le_bytes()).map_err(|e| e.to_string())?;
        }
        w.write_all(&0u16.to_le_bytes()).map_err(|e| e.to_string())?;
    }
    Ok(())
}

pub struct LocresFile {
    pub rel_path: String,
    pub mount_point: String,
    pub version: u8,
    pub prefix: Vec<u8>,
    pub strings: Vec<(String, i32)>,
}

impl LocresFile {
    pub fn parse(rel_path: String, mount_point: String, raw: &[u8]) -> Result<Self, String> {
        if raw.len() < 25 || raw[0..16] != LOCRES_MAGIC {
            return Err("Неподдерживаемый формат .locres".into());
        }
        let mut cur = Cursor::new(raw);
        cur.set_position(16);
        let version = read_u8(&mut cur)?;
        if !(1..=3).contains(&version) {
            return Err(format!("Неподдерживаемая версия .locres: {version}"));
        }
        let str_offset = read_i64(&mut cur)? as usize;
        if str_offset >= raw.len() {
            return Err("Повреждённый смещённый индекс .locres".into());
        }
        let prefix = raw[..str_offset].to_vec();
        cur.set_position(str_offset as u64);
        let count = read_u32(&mut cur)? as usize;
        let mut strings = Vec::with_capacity(count.min(200_000));
        for _ in 0..count {
            let s = read_fstring(&mut cur)?;
            let ref_count = if version >= 2 { read_i32(&mut cur)? } else { 1 };
            strings.push((s, ref_count));
        }
        Ok(Self {
            rel_path,
            mount_point,
            version,
            prefix,
            strings,
        })
    }

    pub fn serialize(&self, translated: &HashMap<String, String>) -> Result<Vec<u8>, String> {
        let mut out = Vec::with_capacity(self.prefix.len() + self.strings.len() * 32);
        out.extend_from_slice(&self.prefix);
        out.extend_from_slice(&(self.strings.len() as u32).to_le_bytes());
        for (orig, ref_count) in &self.strings {
            let val = translated.get(orig).map(|s| s.as_str()).unwrap_or(orig.as_str());
            write_fstring(&mut out, val)?;
            if self.version >= 2 {
                out.extend_from_slice(&ref_count.to_le_bytes());
            }
        }
        Ok(out)
    }
}

fn collect_loose_locres(dir: &Path, base: &Path, game_name: &str, out: &mut Vec<LocresFile>) {
    let Ok(rd) = fs::read_dir(dir) else { return };
    for e in rd.flatten() {
        let p = e.path();
        if p.is_dir() {
            collect_loose_locres(&p, base, game_name, out);
        } else if p.extension().and_then(|s| s.to_str()).map(|s| s.eq_ignore_ascii_case("locres")).unwrap_or(false) {
            let low = p.to_string_lossy().to_lowercase().replace('\\', "/");
            if !(low.contains("/en/") || low.contains("/en-us/") || low.contains("/en_us/") || low.contains("/en-gb/")) {
                continue;
            }
            if let Ok(raw) = fs::read(&p) {
                if let Ok(rel) = p.strip_prefix(base) {
                    let rel_s = format!("{}/{}", game_name, rel.to_string_lossy().replace('\\', "/"));
                    if let Ok(lf) = LocresFile::parse(rel_s, "../../../".into(), &raw) {
                        out.push(lf);
                    }
                }
            }
        }
    }
}

fn read_pak_locres(pak_path: &Path, out: &mut Vec<LocresFile>) -> Result<(), String> {
    let mut f = fs::File::open(pak_path).map_err(|e| e.to_string())?;
    let file_len = f.metadata().map_err(|e| e.to_string())?.len();
    if file_len < 64 {
        return Ok(());
    }
    let tail_len = file_len.min(256) as usize;
    f.seek(SeekFrom::End(-(tail_len as i64))).map_err(|e| e.to_string())?;
    let mut tail = vec![0u8; tail_len];
    f.read_exact(&mut tail).map_err(|e| e.to_string())?;

    let magic_bytes = PAK_MAGIC.to_le_bytes();
    let Some(magic_pos) = tail.windows(4).rposition(|w| w == magic_bytes) else {
        return Ok(());
    };
    if magic_pos + 24 > tail.len() {
        return Ok(());
    }
    let version = u32::from_le_bytes(tail[magic_pos + 4..magic_pos + 8].try_into().unwrap());
    let index_offset = u64::from_le_bytes(tail[magic_pos + 8..magic_pos + 16].try_into().unwrap());
    let index_size = u64::from_le_bytes(tail[magic_pos + 16..magic_pos + 24].try_into().unwrap());
    if version >= 4 && magic_pos >= 1 && tail[magic_pos - 1] != 0 {
        return Err("Архив .pak зашифрован (требуется AES-ключ)".into());
    }
    if !(3..=9).contains(&version) || index_offset >= file_len || index_size == 0 || index_size > 128 * 1024 * 1024 {
        return Ok(());
    }

    f.seek(SeekFrom::Start(index_offset)).map_err(|e| e.to_string())?;
    let mut idx_buf = vec![0u8; index_size as usize];
    f.read_exact(&mut idx_buf).map_err(|e| e.to_string())?;
    let mut cur = Cursor::new(&idx_buf);
    let mount_point = read_fstring(&mut cur)?;
    let entry_count = read_u32(&mut cur)?;
    if entry_count > 500_000 {
        return Ok(());
    }

    for _ in 0..entry_count {
        let filename = read_fstring(&mut cur)?;
        let offset = read_u64(&mut cur)?;
        let size = read_u64(&mut cur)?;
        let uncomp_size = read_u64(&mut cur)?;
        let comp_method = read_u32(&mut cur)?;
        let mut sha = [0u8; 20];
        cur.read_exact(&mut sha).map_err(|e| e.to_string())?;
        let mut blocks: Vec<(u64, u64)> = Vec::new();
        if comp_method != 0 {
            let bcnt = read_u32(&mut cur)?;
            for _ in 0..bcnt {
                let s = read_u64(&mut cur)?;
                let e = read_u64(&mut cur)?;
                blocks.push((s, e));
            }
        }
        let flags = read_u8(&mut cur)?;
        let _block_size = read_u32(&mut cur)?;

        let low = filename.to_lowercase().replace('\\', "/");
        if !low.ends_with(".locres") {
            continue;
        }
        if !(low.contains("/en/") || low.contains("/en-us/") || low.contains("/en_us/") || low.contains("/en-gb/")) {
            continue;
        }
        if flags & 1 != 0 {
            return Err("Файл .locres внутри .pak зашифрован".into());
        }

        let hdr_size: u64 = 8 + 8 + 8 + 4 + 20
            + if comp_method != 0 { 4 + (blocks.len() as u64) * 16 } else { 0 }
            + 1
            + 4;
        let data = if comp_method == 0 {
            f.seek(SeekFrom::Start(offset + hdr_size)).map_err(|e| e.to_string())?;
            let mut buf = vec![0u8; size as usize];
            f.read_exact(&mut buf).map_err(|e| e.to_string())?;
            buf
        } else if comp_method == 1 {
            let mut out_bytes = Vec::with_capacity(uncomp_size as usize);
            for (bs, be) in &blocks {
                let start = if version >= 7 { offset + bs } else { *bs };
                let Some(raw_len) = be.checked_sub(*bs) else {
                    return Err("Повреждённый сжатый блок в .pak".into());
                };
                if raw_len > 64 * 1024 * 1024 {
                    return Err("Слишком большой сжатый блок в .pak".into());
                }
                let clen = raw_len as usize;
                f.seek(SeekFrom::Start(start)).map_err(|e| e.to_string())?;
                let mut cbuf = vec![0u8; clen];
                f.read_exact(&mut cbuf).map_err(|e| e.to_string())?;
                let mut dec = ZlibDecoder::new(&cbuf[..]);
                dec.read_to_end(&mut out_bytes).map_err(|e| e.to_string())?;
            }
            out_bytes
        } else {
            continue;
        };

        if let Ok(lf) = LocresFile::parse(filename.replace('\\', "/"), mount_point.clone(), &data) {
            out.push(lf);
        }
    }
    Ok(())
}

pub fn extract_unreal_locres(paks_dir: &Path, game_dir: &Path) -> Result<Vec<LocresFile>, String> {
    let mut out = Vec::new();
    let game_name = game_dir
        .file_name()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| "Game".into());
    let loc_dir = game_dir.join("Content").join("Localization");
    if loc_dir.is_dir() {
        collect_loose_locres(&loc_dir, game_dir, &game_name, &mut out);
    }
    let mut encrypted_err: Option<String> = None;
    if let Ok(rd) = fs::read_dir(paks_dir) {
        let mut paks: Vec<PathBuf> = rd
            .flatten()
            .map(|e| e.path())
            .filter(|p| {
                let n = p.file_name().map(|s| s.to_string_lossy().to_lowercase()).unwrap_or_default();
                n.ends_with(".pak") && n != UNREAL_PAK_NAME.to_lowercase()
            })
            .collect();
        paks.sort();
        for pak in paks {
            if let Err(e) = read_pak_locres(&pak, &mut out) {
                encrypted_err = Some(e);
            }
        }
    }
    if out.is_empty() {
        if let Some(err) = encrypted_err {
            return Err(err);
        }
        return Err("Не найдены незашифрованные файлы локализации (.locres) в Content/Paks".into());
    }
    Ok(out)
}

pub fn write_unreal_patch_pak(
    paks_dir: &Path,
    locres_files: &[LocresFile],
    translated: &HashMap<String, String>,
) -> Result<(), String> {
    let pak_path = paks_dir.join(UNREAL_PAK_NAME);
    let tmp_path = paks_dir.join("zzz_pd_translate_P.pak.tmp");
    let mut f = fs::File::create(&tmp_path).map_err(|e| e.to_string())?;

    let mount_point = locres_files
        .first()
        .map(|l| l.mount_point.as_str())
        .unwrap_or("../../../");

    let mut records: Vec<(String, u64, u64, [u8; 20])> = Vec::with_capacity(locres_files.len());
    for lf in locres_files {
        let payload = lf.serialize(translated)?;
        let offset = f.stream_position().map_err(|e| e.to_string())?;
        let size = payload.len() as u64;
        let hash: [u8; 20] = Sha1::digest(&payload).into();

        f.write_all(&0u64.to_le_bytes()).map_err(|e| e.to_string())?;
        f.write_all(&size.to_le_bytes()).map_err(|e| e.to_string())?;
        f.write_all(&size.to_le_bytes()).map_err(|e| e.to_string())?;
        f.write_all(&0u32.to_le_bytes()).map_err(|e| e.to_string())?;
        f.write_all(&hash).map_err(|e| e.to_string())?;
        f.write_all(&[0u8]).map_err(|e| e.to_string())?;
        f.write_all(&0u32.to_le_bytes()).map_err(|e| e.to_string())?;
        f.write_all(&payload).map_err(|e| e.to_string())?;

        records.push((lf.rel_path.clone(), offset, size, hash));
    }

    let index_offset = f.stream_position().map_err(|e| e.to_string())?;
    let mut index_buf = Vec::new();
    write_fstring(&mut index_buf, mount_point)?;
    index_buf.extend_from_slice(&(records.len() as u32).to_le_bytes());
    for (rel, offset, size, hash) in &records {
        write_fstring(&mut index_buf, rel)?;
        index_buf.extend_from_slice(&offset.to_le_bytes());
        index_buf.extend_from_slice(&size.to_le_bytes());
        index_buf.extend_from_slice(&size.to_le_bytes());
        index_buf.extend_from_slice(&0u32.to_le_bytes());
        index_buf.extend_from_slice(hash);
        index_buf.push(0u8);
        index_buf.extend_from_slice(&0u32.to_le_bytes());
    }
    let index_size = index_buf.len() as u64;
    let index_hash: [u8; 20] = Sha1::digest(&index_buf).into();
    f.write_all(&index_buf).map_err(|e| e.to_string())?;

    f.write_all(&PAK_MAGIC.to_le_bytes()).map_err(|e| e.to_string())?;
    f.write_all(&3u32.to_le_bytes()).map_err(|e| e.to_string())?;
    f.write_all(&index_offset.to_le_bytes()).map_err(|e| e.to_string())?;
    f.write_all(&index_size.to_le_bytes()).map_err(|e| e.to_string())?;
    f.write_all(&index_hash).map_err(|e| e.to_string())?;
    f.flush().map_err(|e| e.to_string())?;
    drop(f);

    let _ = fs::remove_file(&pak_path);
    let _ = fs::remove_file(paks_dir.join(UNREAL_PAK_OFF));
    fs::rename(&tmp_path, &pak_path).map_err(|e| e.to_string())
}
