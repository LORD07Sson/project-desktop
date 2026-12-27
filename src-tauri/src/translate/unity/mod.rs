//! Unity: перевод через BepInEx и XUnity.AutoTranslator.

use std::collections::HashMap;
use std::fs;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};

use tauri::{AppHandle, Manager};

mod extract;
pub use extract::{unity_extract_strings, unity_read_story};

const UNITY_MARKER: &str = ".pd_unity_tl";
const BEP5_VERSION: &str = "5.4.23.6";
const PROXY_NAMES: [&str; 2] = ["winhttp.dll", "version.dll"];

fn proxy_dll(root: &Path) -> Option<PathBuf> {
    PROXY_NAMES.iter().map(|n| root.join(n)).find(|p| p.is_file() && is_doorstop(p))
}

fn is_doorstop(path: &Path) -> bool {
    if path.file_name().is_some_and(|n| n.eq_ignore_ascii_case("winhttp.dll")) {
        return true;
    }
    fs::read(path).is_ok_and(|b| b.windows(8).any(|w| w == b"doorstop"))
}

fn unity_major(root: &Path) -> Option<u32> {
    unity_version(root).map(|v| v.0)
}

fn unity_version(root: &Path) -> Option<(u32, u32)> {
    let data = fs::read_dir(root)
        .ok()?
        .flatten()
        .map(|e| e.path())
        .find(|p| p.is_dir() && p.file_name().and_then(|n| n.to_str()).is_some_and(|n| n.ends_with("_Data")))?;
    for name in ["globalgamemanagers", "data.unity3d", "mainData"] {
        let Ok(mut f) = fs::File::open(data.join(name)) else { continue };
        let mut buf = vec![0u8; 4096];
        let Ok(n) = f.read(&mut buf) else { continue };
        if let Some(v) = parse_unity_version(&buf[..n]) {
            return Some(v);
        }
    }
    None
}

fn parse_unity_version(b: &[u8]) -> Option<(u32, u32)> {
    let mut i = 0;
    while i < b.len() {
        if b[i].is_ascii_digit() && (i == 0 || !b[i - 1].is_ascii_digit()) {
            let start = i;
            while i < b.len() && b[i].is_ascii_digit() {
                i += 1;
            }
            let major = &b[start..i];
            let rest = &b[i..];
            let ok = rest.first() == Some(&b'.')
                && rest.get(1).is_some_and(u8::is_ascii_digit)
                && rest.iter().skip(1).take(6).any(|c| *c == b'.');
            if ok && major.len() <= 4 {
                let minor: String = rest[1..].iter().take_while(|c| c.is_ascii_digit()).map(|c| *c as char).collect();
                return Some((std::str::from_utf8(major).ok()?.parse().ok()?, minor.parse().ok()?));
            }
        } else {
            i += 1;
        }
    }
    None
}

fn wanted_proxy(root: &Path) -> &'static str {
    if unity_major(root).is_some_and(|m| m >= 6000) {
        "version.dll"
    } else {
        "winhttp.dll"
    }
}

const LATE_ENTRY_FROM: (u32, u32) = (6000, 7);

// С Unity 6000.7 движок падает, если компоненты плагинов создаются из Application..cctor.
fn set_late_entrypoint(root: &Path) -> Result<(), String> {
    const SECTION: &str = "[Preloader.Entrypoint]";
    if unity_version(root).is_none_or(|v| v < LATE_ENTRY_FROM) {
        return Ok(());
    }
    let path = root.join("BepInEx").join("config").join("BepInEx.cfg");
    let text = fs::read_to_string(&path).unwrap_or_default();
    let mut lines: Vec<String> = text.lines().map(str::to_string).collect();
    let start = lines.iter().position(|l| l.trim() == SECTION).unwrap_or_else(|| {
        lines.push(SECTION.into());
        lines.len() - 1
    });
    let end = lines[start + 1..].iter().position(|l| l.trim_start().starts_with('[')).map_or(lines.len(), |i| start + 1 + i);
    let line = "Type = SceneManager".to_string();
    match lines[start + 1..end].iter().position(|l| l.split_once('=').is_some_and(|(k, _)| k.trim() == "Type")) {
        Some(i) => lines[start + 1 + i] = line,
        None => lines.insert(start + 1, line),
    }
    fs::write(&path, lines.join("\r\n") + "\r\n").map_err(|e| e.to_string())
}

const SERVICE_NAMES: [&str; 25] = [
    "Discord", "Patreon", "X", "Twitter", "Steam", "YouTube", "Telegram", "Instagram", "Facebook", "TikTok", "Reddit", "Twitch",
    "Boosty", "SubscribeStar", "itch.io", "Ko-fi", "Fanbox", "Pixiv", "Fantia", "GitHub", "Bluesky", "DLsite", "Gumroad", "OnlyFans",
    "VK",
];

pub fn is_service_name(text: &str) -> bool {
    SERVICE_NAMES.iter().any(|n| n.eq_ignore_ascii_case(text.trim()))
}

const TMP_FONT_URL: &str = concat!(env!("SERVER_ORIGIN"), "/updates/tmp-fonts");
const TMP_FONT_PREFIX: &str = "arialuni_sdf";
const TMP_FONT_PLUGIN: &[u8] = include_bytes!("game/PdTmpFont.dll");
const TMP_FONT_PLUGIN_DIR: &str = "PdTmpFont";
const HELPER_PLUGIN: &[u8] = include_bytes!("game/PdHelper.dll");
const HELPER_PLUGIN_DIR: &str = "PdHelper";

fn tmp_font_bundle(root: &Path, il2cpp: bool) -> Option<&'static str> {
    Some(match unity_major(root)? {
        0..=2017 => "arialuni_sdf-u55to2017",
        2018 => "arialuni_sdf_u2018",
        2019 | 2020 => "arialuni_sdf_u2019",
        2021 => "arialuni_sdf_u2021",
        2022 | 2023 => "arialuni_sdf_u2022",
        6000..=6999 if il2cpp => "arialuni_sdf_u6000",
        _ => return None,
    })
}

fn remove_tmp_fonts(root: &Path) {
    let Ok(rd) = fs::read_dir(root) else { return };
    for e in rd.flatten() {
        let p = e.path();
        if p.is_file() && e.file_name().to_string_lossy().starts_with(TMP_FONT_PREFIX) {
            let _ = fs::remove_file(p);
        }
    }
}

fn set_ini_key(path: &Path, section: &str, key: &str, value: &str) -> Result<(), String> {
    let text = fs::read_to_string(path).map_err(|e| e.to_string())?;
    let mut lines: Vec<String> = text.lines().map(str::to_string).collect();
    let prefix = format!("{key}=");
    let line = format!("{key}={value}");
    if let Some(l) = lines.iter_mut().find(|l| l.trim_start().starts_with(&prefix)) {
        if *l == line {
            return Ok(());
        }
        *l = line;
    } else if let Some(i) = lines.iter().position(|l| l.trim().eq_ignore_ascii_case(&format!("[{section}]"))) {
        lines.insert(i + 1, line);
    } else {
        lines.push(format!("[{section}]"));
        lines.push(line);
    }
    fs::write(path, lines.join("\r\n") + "\r\n").map_err(|e| e.to_string())
}

fn ini_value(path: &Path, key: &str) -> Option<String> {
    let prefix = format!("{key}=");
    fs::read_to_string(path).ok()?.lines().find_map(|l| l.trim_start().strip_prefix(&prefix).map(|v| v.trim().to_string()))
}

fn install_tmp_font_plugin(root: &Path, bundle: &str) -> Result<(), String> {
    let dir = root.join("BepInEx").join("plugins").join(TMP_FONT_PLUGIN_DIR);
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let dll = dir.join("PdTmpFont.dll");
    if fs::read(&dll).ok().as_deref() != Some(TMP_FONT_PLUGIN) {
        fs::write(&dll, TMP_FONT_PLUGIN).map_err(|e| e.to_string())?;
    }
    fs::write(dir.join("PdTmpFont.txt"), bundle).map_err(|e| e.to_string())
}

fn install_helper_plugin(root: &Path) -> Result<(), String> {
    let dir = root.join("BepInEx").join("plugins").join(HELPER_PLUGIN_DIR);
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let dll = dir.join("PdHelper.dll");
    if fs::read(&dll).ok().as_deref() != Some(HELPER_PLUGIN) {
        fs::write(&dll, HELPER_PLUGIN).map_err(|e| e.to_string())?;
    }
    Ok(())
}

async fn install_tmp_font(client: &reqwest::Client, cache: &Path, root: &Path, il2cpp: bool) -> Result<(), String> {
    let ini = root.join("BepInEx").join("config").join("AutoTranslatorConfig.ini");
    if !il2cpp {
        if ini_value(&ini, "OverrideFontTextMeshPro").is_some_and(|v| v.starts_with(TMP_FONT_PREFIX)) {
            set_ini_key(&ini, "Behaviour", "OverrideFontTextMeshPro", "")?;
        }
    }
    let Some(bundle) = tmp_font_bundle(root, il2cpp) else {
        remove_tmp_fonts(root);
        return if il2cpp { Ok(()) } else { install_tmp_font_plugin(root, "") };
    };
    if !root.join(bundle).is_file() {
        let zip_name = format!("{bundle}.zip");
        let zip_path = download_cached(client, cache, &zip_name, &format!("{TMP_FONT_URL}/{zip_name}")).await?;
        remove_tmp_fonts(root);
        let r_clone = root.to_path_buf();
        tokio::task::spawn_blocking(move || extract_zip_into(&zip_path, &r_clone))
            .await
            .map_err(|e| e.to_string())??;
    }
    let have = root.join(bundle).is_file();
    if il2cpp {
        return if have { set_ini_key(&ini, "Behaviour", "OverrideFontTextMeshPro", bundle) } else { Ok(()) };
    }
    install_tmp_font_plugin(root, if have { bundle } else { "" })
}

fn place_proxy(root: &Path, fresh: bool) -> Result<(), String> {
    let want = root.join(wanted_proxy(root));
    let Some(have) = proxy_dll(root) else { return Ok(()) };
    if have == want {
        return Ok(());
    }
    if want.is_file() && is_doorstop(&want) {
        if !fresh {
            return fs::remove_file(&have).map_err(|e| e.to_string());
        }
        fs::remove_file(&want).map_err(|e| e.to_string())?;
    }
    if want.is_file() {
        return Err(format!("В папке игры уже есть чужой {}, загрузчик перевода некуда поставить", want.file_name().unwrap().to_string_lossy()));
    }
    fs::rename(&have, &want).map_err(|e| e.to_string())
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

/// Первый неэкранированный `=` отделяет оригинал от перевода: внутри текста XUnity пишет его как `\=`.
fn split_tl_line(line: &str) -> Option<(String, String)> {
    let mut escaped = false;
    for (i, c) in line.char_indices() {
        match c {
            _ if escaped => escaped = false,
            '\\' => escaped = true,
            '=' => return Some((unescape_eq(&line[..i]), unescape_eq(&line[i + 1..]))),
            _ => {}
        }
    }
    None
}

fn unescape_eq(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut chars = s.chars();
    while let Some(c) = chars.next() {
        if c != '\\' {
            out.push(c);
            continue;
        }
        match chars.next() {
            Some('=') => out.push('='),
            Some(n) => out.extend([c, n]),
            None => out.push(c),
        }
    }
    out
}

/// Обратно к `unescape_eq`; остальные `\n`, `\\` уже записаны как в файле.
fn escape_eq(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 4);
    let mut chars = s.chars();
    while let Some(c) = chars.next() {
        match c {
            '\\' => match chars.next() {
                Some(n) => out.extend([c, n]),
                None => out.push_str("\\\\"),
            },
            '=' => out.push_str("\\="),
            _ => out.push(c),
        }
    }
    out
}

fn tl_line(orig: &str, tr: &str) -> String {
    format!("{}={}", escape_eq(orig), escape_eq(tr))
}

pub(super) fn detect_unity_dir(dir: &Path) -> Option<(PathBuf, bool, bool)> {
    let has_player = dir.join("UnityPlayer.dll").is_file();
    let has_il2cpp_dll = dir.join("GameAssembly.dll").is_file();
    let mut has_data = false;
    let mut has_il2cpp_data = false;
    let mut game_exes: Vec<PathBuf> = Vec::new();
    if let Ok(rd) = fs::read_dir(dir) {
        for e in rd.flatten() {
            let p = e.path();
            if p.is_dir() {
                let name = e.file_name().to_string_lossy().into_owned();
                if name.ends_with("_Data") {
                    if p.join("Managed").is_dir() || p.join("globalgamemanagers").is_file() || p.join("il2cpp_data").is_dir() {
                        has_data = true;
                        game_exes.push(dir.join(format!("{}.exe", name.trim_end_matches("_Data"))));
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
        .or_else(|| game_exes.iter().find_map(|exe| pe_is_x64(exe)))
        .unwrap_or(true);
    Some((dir.to_path_buf(), il2cpp, x64))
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
    let enabled = has_xunity && proxy_dll(root).is_some() && doorstop_is_enabled(root);
    let mut translated = 0usize;
    if let Ok(text) = fs::read_to_string(unity_tl_file(root)) {
        for line in text.lines() {
            let t = line.trim();
            if t.is_empty() || t.starts_with("//") || t.starts_with("r:\"") || t.starts_with("sr:\"") {
                continue;
            }
            if let Some((k, v)) = split_tl_line(t) {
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

fn has_foreign_plugins(bep: &Path) -> bool {
    let ours = ["xunity.autotranslator", "xunity.resourceredirector", &TMP_FONT_PLUGIN_DIR.to_ascii_lowercase(), &HELPER_PLUGIN_DIR.to_ascii_lowercase()];
    let foreign_in = |dir: PathBuf, plugins: bool| {
        fs::read_dir(dir).ok().is_some_and(|rd| {
            rd.flatten().any(|e| {
                let name = e.file_name().to_string_lossy().to_ascii_lowercase();
                let is_dir = e.path().is_dir();
                let code = is_dir || name.ends_with(".dll");
                code && !(plugins && is_dir && ours.contains(&name.as_str()))
            })
        })
    };
    foreign_in(bep.join("plugins"), true) || foreign_in(bep.join("patchers"), false)
}

pub fn unity_clear(root: &Path) -> Result<(), String> {
    let bep = root.join("BepInEx");
    let has_other_plugins = has_foreign_plugins(&bep);
    if bep.join(UNITY_MARKER).is_file() && !has_other_plugins {
        let _ = fs::remove_dir_all(&bep);
        // .NET для IL2CPP ставит тоже BepInEx. Чужую папку dotnet не трогаем.
        let ours = fs::read_to_string(root.join("doorstop_config.ini")).is_ok_and(|t| t.contains("dotnet\\coreclr.dll"));
        if ours && root.join("dotnet").join("coreclr.dll").is_file() {
            let _ = fs::remove_dir_all(root.join("dotnet"));
        }
        if let Some(p) = proxy_dll(root) {
            let _ = fs::remove_file(p);
        }
        for f in ["doorstop_config.ini", ".doorstop_version"] {
            let _ = fs::remove_file(root.join(f));
        }
        if fs::read_to_string(root.join("changelog.txt")).is_ok_and(|t| t.contains("BepInEx") || t.contains("Doorstop")) {
            let _ = fs::remove_file(root.join("changelog.txt"));
        }
        let _ = fs::remove_dir_all(root.join("doorstop_libs"));
        remove_tmp_fonts(root);
    } else {
        remove_tmp_fonts(root);
        let _ = fs::remove_dir_all(bep.join("plugins").join(TMP_FONT_PLUGIN_DIR));
        let _ = fs::remove_dir_all(bep.join("plugins").join(HELPER_PLUGIN_DIR));
        let _ = fs::remove_file(bep.join("plugins").join("README (AutoTranslator).md"));
        let _ = fs::remove_dir_all(bep.join("plugins").join("XUnity.AutoTranslator"));
        let _ = fs::remove_file(bep.join("config").join("AutoTranslatorConfig.ini"));
        let _ = fs::remove_dir_all(bep.join("Translation").join("ru"));
        let _ = fs::remove_file(bep.join(UNITY_MARKER));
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
    let is_zip = filename.to_ascii_lowercase().ends_with(".zip");
    if target.is_file() && fs::metadata(&target).map(|m| m.len() > 10_000).unwrap_or(false) {
        let valid = !is_zip || fs::File::open(&target).ok().and_then(|mut f| {
            use std::io::Read;
            let mut sig = [0u8; 4];
            f.read_exact(&mut sig).ok().map(|_| &sig == b"PK\x03\x04")
        }).unwrap_or(false);
        if valid {
            return Ok(target);
        }
        let _ = fs::remove_file(&target);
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
    if is_zip && !bytes.starts_with(b"PK\x03\x04") {
        return Err(format!("Сервер вернул некорректный архив {filename}"));
    }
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
EnableUIResizing=False\r\n\
ForceUIResizing=False\r\n\
EnableBatching=True\r\n\
UseStaticTranslations=True\r\n\
HandleRichText=True\r\n\
HtmlEntityPreprocessing=True\r\n";
    let cfg_path = cfg_dir.join("AutoTranslatorConfig.ini");
    if !cfg_path.is_file() {
        fs::write(&cfg_path, ini).map_err(|e| e.to_string())?;
    }
    for (key, value) in [("OverrideFont", ""), ("EnableUIResizing", "False"), ("ForceUIResizing", "False"), ("ResizeUILineSpacingScale", "")] {
        set_ini_key(&cfg_path, "Behaviour", key, value)?;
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
        if let Some((k, v)) = split_tl_line(line) {
            if !k.trim().is_empty() {
                out.push((k, v));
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
            let trimmed = line.trim();
            if !trimmed.is_empty() && !trimmed.starts_with("//") && !trimmed.starts_with("r:\"") && !trimmed.starts_with("sr:\"") {
                if let Some((k, _)) = split_tl_line(line) {
                    if k == clean_orig || k == orig {
                        out.push(tl_line(&clean_orig, &clean_tr));
                        replaced = true;
                        continue;
                    }
                }
            }
            out.push(line.to_string());
        }
    }
    if !replaced {
        out.push(tl_line(&clean_orig, &clean_tr));
    }
    let tmp = tl_path.with_extension("txt.tmp");
    fs::write(&tmp, out.join("\r\n") + "\r\n").map_err(|e| e.to_string())?;
    let _ = fs::remove_file(&tl_path);
    fs::rename(&tmp, &tl_path).map_err(|e| e.to_string())
}

const IL2CPP_MAGIC: [u8; 4] = [0xAF, 0x1B, 0xB1, 0xFA];
const IL2CPP_MAX_METADATA: u32 = 31;

fn has_native_russian(root: &Path) -> bool {
    let entries = |p: PathBuf| fs::read_dir(p).into_iter().flatten().flatten().map(|e| e.path());
    entries(root.to_path_buf())
        .map(|data| data.join("StreamingAssets").join("aa"))
        .filter(|aa| aa.is_dir())
        .flat_map(entries)
        .filter(|platform| platform.is_dir())
        .flat_map(entries)
        .any(|f| {
            f.file_name().map(|n| n.to_string_lossy().to_ascii_lowercase()).is_some_and(|n| {
                n.starts_with("localization-string-tables-russian") && n.ends_with(".bundle")
            })
        })
}

fn il2cpp_unsupported(root: &Path) -> Option<&'static str> {
    let path = fs::read_dir(root)
        .ok()?
        .flatten()
        .map(|e| e.path().join("il2cpp_data").join("Metadata").join("global-metadata.dat"))
        .find(|p| p.is_file())?;
    let mut head = [0u8; 8];
    fs::File::open(path).ok()?.read_exact(&mut head).ok()?;
    if head[..4] != IL2CPP_MAGIC {
        return Some("Эту игру перевести нельзя: разработчик зашифровал или изменил данные IL2CPP (global-metadata.dat), загрузчик перевода их не прочитает");
    }
    if u32::from_le_bytes([head[4], head[5], head[6], head[7]]) > IL2CPP_MAX_METADATA {
        return Some("Эту игру пока перевести нельзя: она собрана на слишком новой версии Unity (IL2CPP), загрузчик перевода её не поддерживает");
    }
    None
}

pub async fn unity_install(app: &AppHandle, client: &reqwest::Client, root: &Path, il2cpp: bool, x64: bool) -> Result<(), String> {
    let cache = cache_dir(app)?;
    // Раньше 32-битным играм без UnityPlayer.dll ставился BepInEx x64 — такой свой же BepInEx меняем.
    let wrong_arch = root.join("BepInEx").join(UNITY_MARKER).is_file()
        && proxy_dll(root).and_then(|p| pe_is_x64(&p)).is_some_and(|have| have != x64);
    if wrong_arch {
        if let Some(p) = proxy_dll(root) {
            let _ = fs::remove_file(p);
        }
    }
    let outdated = !il2cpp
        && fs::read_to_string(root.join("BepInEx").join(UNITY_MARKER)).is_ok_and(|v| v.trim() != BEP5_VERSION);
    let needs_bep = wrong_arch || outdated || proxy_dll(root).is_none() || !root.join("BepInEx").join("core").is_dir();
    let needs_xunity = !root.join("BepInEx").join("plugins").join("XUnity.AutoTranslator").is_dir();
    let ours = root.join("BepInEx").join(UNITY_MARKER).is_file();
    let refusal = if has_native_russian(root) {
        Some("В игре уже есть официальный русский язык: включи его в настройках игры")
    } else if il2cpp && (needs_bep || ours) {
        il2cpp_unsupported(root)
    } else {
        None
    };
    if let Some(reason) = refusal {
        if ours {
            let _ = unity_clear(root);
        }
        return Err(reason.into());
    }

    if needs_bep {
        let (bep_name, bep_url) = match (il2cpp, x64) {
            (false, true) => (
                "BepInEx_win_x64_5.4.23.6.zip",
                "https://github.com/BepInEx/BepInEx/releases/download/v5.4.23.6/BepInEx_win_x64_5.4.23.6.zip",
            ),
            (false, false) => (
                "BepInEx_win_x86_5.4.23.6.zip",
                "https://github.com/BepInEx/BepInEx/releases/download/v5.4.23.6/BepInEx_win_x86_5.4.23.6.zip",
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
        let _ = fs::write(root.join("BepInEx").join(UNITY_MARKER), if il2cpp { "1" } else { BEP5_VERSION });
    }
    place_proxy(root, needs_bep)?;

    if needs_xunity {
        let (xu_name, xu_url) = resolve_xunity_url(client, il2cpp).await;
        let zip_path = download_cached(client, &cache, &xu_name, &xu_url).await?;
        let r_clone = root.to_path_buf();
        tokio::task::spawn_blocking(move || extract_zip_into(&zip_path, &r_clone))
            .await
            .map_err(|e| e.to_string())??;
    }

    if !root.join("BepInEx").join(UNITY_MARKER).is_file() && root.join("doorstop_config.ini").is_file() && !has_foreign_plugins(&root.join("BepInEx")) {
        let _ = fs::write(root.join("BepInEx").join(UNITY_MARKER), if il2cpp { "1" } else { BEP5_VERSION });
    }
    write_xunity_config(root)?;
    if !il2cpp {
        set_late_entrypoint(root)?;
        if let Err(e) = install_helper_plugin(root) {
            log::warn!("unity helper: {e}");
        }
    }
    if let Err(e) = install_tmp_font(client, &cache, root, il2cpp).await {
        if !il2cpp {
            install_tmp_font_plugin(root, "")?;
        }
        log::warn!("tmp font: {e}");
    }
    let _ = unity_set(root, true);
    Ok(())
}

pub fn unity_work_dir(root: &Path) -> PathBuf {
    root.join("BepInEx").join("Translation").join("ru").join("pd")
}

struct ScriptEvent {
    frame: i64,
    order: usize,
    path: String,
    text: String,
}

fn words(s: &str) -> usize {
    s.split_whitespace().count()
}

fn looks_like_name(s: &str) -> bool {
    let t = s.trim();
    let n = words(t);
    (1..=3).contains(&n)
        && t.chars().count() <= 30
        && t.chars().next().is_some_and(char::is_uppercase)
        && !t.ends_with(['.', '!', '?', ',', ':', '…'])
}

fn read_script_events(path: &Path) -> Vec<ScriptEvent> {
    let Ok(text) = fs::read_to_string(path) else { return Vec::new() };
    let mut out = Vec::new();
    let mut offset = 0i64;
    let mut max_seen = 0i64;
    for line in text.lines() {
        let mut parts = line.splitn(3, '\t');
        let (Some(f), Some(p), Some(t)) = (parts.next(), parts.next(), parts.next()) else { continue };
        let Ok(raw) = f.parse::<i64>() else { continue };
        if raw + 10_000 < max_seen {
            offset += max_seen + 100_000;
            max_seen = 0;
        }
        max_seen = max_seen.max(raw);
        let mut txt = String::with_capacity(t.len());
        let mut chars = t.chars();
        while let Some(c) = chars.next() {
            if c == '\\' {
                match chars.next() {
                    Some('n') => txt.push('\n'),
                    Some(o) => txt.push(o),
                    None => {}
                }
            } else {
                txt.push(c);
            }
        }
        out.push(ScriptEvent { frame: raw + offset, order: out.len(), path: p.to_string(), text: txt });
    }
    out
}

pub fn unity_read_script(root: &Path) -> Vec<(String, String)> {
    let events = read_script_events(&unity_work_dir(root).join("script.log"));
    let mut long_by_path: HashMap<&str, usize> = HashMap::new();
    for e in &events {
        if words(&e.text) >= 4 {
            *long_by_path.entry(e.path.as_str()).or_default() += 1;
        }
    }
    let Some((dialogue, _)) = long_by_path.iter().filter(|(_, n)| **n >= 3).max_by_key(|(p, n)| (**n, std::cmp::Reverse(**p))) else {
        return Vec::new();
    };
    let dialogue = dialogue.to_string();
    let dialogue_frames: Vec<i64> = events.iter().filter(|e| e.path == dialogue && !e.text.trim().is_empty()).map(|e| e.frame).collect();
    let near = |f: i64| {
        let i = dialogue_frames.partition_point(|&d| d < f - 3);
        dialogue_frames.get(i).is_some_and(|&d| d <= f + 3)
    };
    let mut stats: HashMap<&str, (usize, usize, usize)> = HashMap::new();
    for e in events.iter().filter(|e| e.path != dialogue) {
        let st = stats.entry(e.path.as_str()).or_default();
        st.0 += 1;
        if e.text.trim().is_empty() || looks_like_name(&e.text) {
            st.1 += 1;
        }
        if !e.text.trim().is_empty() && near(e.frame) {
            st.2 += 1;
        }
    }
    let name_path = stats
        .iter()
        .filter(|(_, (total, namey, hits))| *namey * 10 >= *total * 8 && *hits >= 2 && *hits * 3 >= *total)
        .max_by_key(|(p, (_, _, hits))| (*hits, std::cmp::Reverse(**p)))
        .map(|(p, _)| p.to_string());
    let mut seq: Vec<&ScriptEvent> = events
        .iter()
        .filter(|e| e.path == dialogue || name_path.as_deref() == Some(e.path.as_str()))
        .collect();
    seq.sort_by_key(|e| (e.frame, u8::from(e.path == dialogue), e.order));
    let mut speaker = String::new();
    let mut out = Vec::new();
    for e in seq {
        if e.path == dialogue {
            if !e.text.trim().is_empty() {
                out.push((e.text.clone(), speaker.clone()));
            }
        } else {
            speaker = e.text.trim().to_string();
        }
    }
    out
}

pub fn unity_read_seen(root: &Path) -> Vec<String> {
    let Ok(text) = fs::read_to_string(unity_work_dir(root).join("seen.log")) else { return Vec::new() };
    text.lines()
        .map(|l| {
            let mut out = String::with_capacity(l.len());
            let mut chars = l.chars();
            while let Some(c) = chars.next() {
                if c == '\\' {
                    match chars.next() {
                        Some('n') => out.push('\n'),
                        Some(o) => out.push(o),
                        None => {}
                    }
                } else {
                    out.push(c);
                }
            }
            out
        })
        .filter(|l| !l.trim().is_empty())
        .collect()
}

pub fn unity_write_plugin_map(root: &Path, ru: &HashMap<String, String>, seed_pairs: &[(String, String)]) -> Result<usize, String> {
    let esc = |s: &str| s.replace('\\', "\\\\").replace('\r', "").replace('\n', "\\n").replace('\t', "\\t");
    let mut all: HashMap<&str, &str> = HashMap::new();
    for (k, v) in ru {
        if !v.trim().is_empty() && v.trim() != k.trim() && !is_service_name(k) {
            all.insert(k, v);
        }
    }
    for (k, v) in seed_pairs {
        if !k.is_empty() && !v.is_empty() && !is_service_name(k) {
            all.insert(k, v);
        }
    }
    let mut lines: Vec<String> = all.iter().map(|(k, v)| format!("{}\t{}", esc(k), esc(v))).collect();
    lines.sort();
    let dir = unity_work_dir(root);
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let tmp = dir.join("ru.tsv.tmp");
    fs::write(&tmp, lines.join("\n") + "\n").map_err(|e| e.to_string())?;
    let target = dir.join("ru.tsv");
    let _ = fs::remove_file(&target);
    fs::rename(&tmp, &target).map_err(|e| e.to_string())?;
    Ok(lines.len())
}

pub fn unity_tl_key(raw: &str) -> String {
    raw.replace("\\n", "\n")
}

pub fn unity_write_translations(root: &Path, ru: &HashMap<String, String>, seed_pairs: &[(String, String)]) -> Result<usize, String> {
    let tl_path = unity_tl_file(root);
    if let Some(p) = tl_path.parent() {
        fs::create_dir_all(p).map_err(|e| e.to_string())?;
    }
    let escape = |v: &str| v.replace('\r', "").replace('\n', "\\n");
    let mut count = 0usize;
    let mut seen = std::collections::HashSet::new();
    let mut out = Vec::new();
    if let Ok(text) = fs::read_to_string(&tl_path) {
        for line in text.lines() {
            let trimmed = line.trim();
            if trimmed.is_empty() || trimmed.starts_with("//") || trimmed.starts_with("r:\"") || trimmed.starts_with("sr:\"") {
                out.push(line.to_string());
                continue;
            }
            let Some((k, v)) = split_tl_line(line) else {
                out.push(line.to_string());
                continue;
            };
            if is_service_name(&k) || !seen.insert(k.clone()) {
                continue;
            }
            let value = ru.get(&unity_tl_key(&k)).map(|r| escape(r)).filter(|r| !r.trim().is_empty()).unwrap_or(v);
            if value.trim() != k.trim() {
                count += 1;
            }
            out.push(tl_line(&k, &value));
        }
    }
    // Пара «имя=имя» не даёт XUnity отправить название в Google.
    for name in SERVICE_NAMES {
        for key in [name.to_string(), name.to_uppercase(), name.to_lowercase()] {
            if seen.insert(key.clone()) {
                out.push(tl_line(&key, &key));
            }
        }
    }
    let mut extra: Vec<(&String, &String)> = ru.iter().filter(|(k, v)| !v.trim().is_empty() && v.trim() != k.trim() && !is_service_name(k)).collect();
    extra.sort();
    for (k, v) in extra {
        let key = escape(k);
        if seen.insert(key.clone()) {
            out.push(tl_line(&key, &escape(v)));
            count += 1;
        }
    }
    for (k, v) in seed_pairs {
        let key = escape(k);
        if !k.is_empty() && !v.is_empty() && !is_service_name(k) && seen.insert(key.clone()) {
            out.push(tl_line(&key, &escape(v)));
            count += 1;
        }
    }
    if !out.is_empty() {
        let tmp = tl_path.with_extension("txt.tmp");
        fs::write(&tmp, out.join("\r\n") + "\r\n").map_err(|e| e.to_string())?;
        let _ = fs::remove_file(&tl_path);
        fs::rename(&tmp, &tl_path).map_err(|e| e.to_string())?;
    }
    Ok(count)
}
