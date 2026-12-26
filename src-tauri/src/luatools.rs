
use std::io::{Read, Write};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use tauri::Emitter;

static STEAM_PATH_CACHE: std::sync::Mutex<Option<(std::time::Instant, Option<String>)>> = std::sync::Mutex::new(None);
static CONFIG_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

fn steam_path_from_registry() -> Option<String> {
    if let Ok(g) = STEAM_PATH_CACHE.lock() {
        if let Some((at, v)) = g.as_ref() {
            if at.elapsed() < std::time::Duration::from_secs(30) { return v.clone(); }
        }
    }
    let v = steam_path_from_registry_uncached();
    if let Ok(mut g) = STEAM_PATH_CACHE.lock() { *g = Some((std::time::Instant::now(), v.clone())); }
    v
}

fn steam_path_from_registry_uncached() -> Option<String> {
    if let Some(ov) = lt_config_get()["steam_path_override"].as_str() {
        let normalized = ov.trim().replace('/', "\\");
        if !normalized.is_empty() && PathBuf::from(&normalized).join("steam.exe").exists() {
            return Some(normalized);
        }
    }
    #[cfg(windows)]
    {
        use windows::Win32::System::Registry::*;

        let locations: &[(HKEY, &str, &str)] = &[
            (HKEY_CURRENT_USER, r"SOFTWARE\Valve\Steam", "SteamPath"),
            (HKEY_LOCAL_MACHINE, r"SOFTWARE\WOW6432Node\Valve\Steam", "InstallPath"),
            (HKEY_LOCAL_MACHINE, r"SOFTWARE\Valve\Steam", "InstallPath"),
        ];

        for &(root, sub, val_name) in locations {
            let sub_w: Vec<u16> = sub.encode_utf16().chain(std::iter::once(0)).collect();
            let val_w: Vec<u16> = val_name.encode_utf16().chain(std::iter::once(0)).collect();
            let mut key = HKEY::default();
            let status = unsafe {
                RegOpenKeyExW(root, windows::core::PCWSTR(sub_w.as_ptr()), Some(0), KEY_READ, &mut key)
            };
            if status.is_err() {
                continue;
            }
            let mut buf = [0u16; 1024];
            let mut size = (buf.len() * 2) as u32;
            let mut kind = REG_VALUE_TYPE(0);
            let read = unsafe {
                RegQueryValueExW(
                    key,
                    windows::core::PCWSTR(val_w.as_ptr()),
                    None,
                    Some(&mut kind),
                    Some(buf.as_mut_ptr() as *mut u8),
                    Some(&mut size),
                )
            };
            unsafe { let _ = RegCloseKey(key); }
            if read.is_ok() && (kind == REG_SZ || kind == REG_EXPAND_SZ) {
                let mut len = (size as usize / 2).min(buf.len());
                while len > 0 && buf[len - 1] == 0 {
                    len -= 1;
                }
                let raw = String::from_utf16_lossy(&buf[..len]);
                let normalized = raw.trim().replace('/', "\\");
                let exe = PathBuf::from(&normalized).join("steam.exe");
                if exe.exists() {
                    return Some(normalized);
                }
            }
        }
    }
    None
}

#[derive(Serialize)]
pub struct SteamInfo {
    pub path: Option<String>,
    pub stplugin_dir: Option<String>,
    pub depotcache_dir: Option<String>,
    pub running: bool,
}

fn stplugin_dir(steam: &str) -> PathBuf {
    PathBuf::from(steam).join("config").join("stplug-in")
}

fn is_small_hijack_dll(p: &Path) -> bool {
    std::fs::metadata(p).map(|m| m.len() < 2_000_000).unwrap_or(false)
}

fn depotcache_dir(steam: &str) -> PathBuf {
    PathBuf::from(steam).join("depotcache")
}

#[tauri::command]
pub fn lt_steam_path_set(path: Option<String>) -> Result<SteamInfo, String> {
    let val = match path.map(|s| s.trim().replace('/', "\\")).filter(|s| !s.is_empty()) {
        Some(p) => {
            if !PathBuf::from(&p).join("steam.exe").exists() {
                return Err("В выбранной папке не найден steam.exe".into());
            }
            serde_json::Value::String(p)
        }
        None => serde_json::Value::Null,
    };
    lt_config_set("steam_path_override".into(), val)?;
    if let Ok(mut g) = STEAM_PATH_CACHE.lock() { *g = None; }
    Ok(lt_steam_info())
}

#[tauri::command]
pub fn lt_steam_info() -> SteamInfo {
    let path = steam_path_from_registry();
    let running = is_steam_running();
    SteamInfo {
        stplugin_dir: path.as_ref().map(|p| stplugin_dir(p).to_string_lossy().into_owned()),
        depotcache_dir: path.as_ref().map(|p| depotcache_dir(p).to_string_lossy().into_owned()),
        path,
        running,
    }
}

fn is_steam_running() -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        use std::process::Command;
        Command::new("tasklist")
            .args(["/FI", "IMAGENAME eq steam.exe", "/NH"])
            .creation_flags(0x0800_0000)
            .output()
            .map(|o| String::from_utf8_lossy(&o.stdout).contains("steam.exe"))
            .unwrap_or(false)
    }
    #[cfg(not(windows))]
    {
        false
    }
}

#[derive(Serialize)]
pub struct InstalledLua {
    pub app_id: u64,
    pub path: String,
    pub modified: u64,
}

#[tauri::command]
pub fn lt_list_installed() -> Result<Vec<InstalledLua>, String> {
    let steam = steam_path_from_registry().ok_or("Steam не найден")?;
    let dir = stplugin_dir(&steam);
    if !dir.exists() {
        return Ok(vec![]);
    }
    let mut result = vec![];
    for entry in std::fs::read_dir(&dir).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        let name = entry.file_name();
        let name_str = name.to_string_lossy();
        if !name_str.ends_with(".lua") {
            continue;
        }
        let stem = name_str.trim_end_matches(".lua");
        if let Ok(app_id) = stem.parse::<u64>() {
            let modified = entry
                .metadata()
                .and_then(|m| m.modified())
                .ok()
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_secs())
                .unwrap_or(0);
            result.push(InstalledLua {
                app_id,
                path: entry.path().to_string_lossy().into_owned(),
                modified,
            });
        }
    }
    result.sort_by(|a, b| b.modified.cmp(&a.modified));
    Ok(result)
}

#[tauri::command]
pub fn lt_read_lua(app_id: u64) -> Result<String, String> {
    let steam = steam_path_from_registry().ok_or("Steam не найден")?;
    let path = stplugin_dir(&steam).join(format!("{app_id}.lua"));
    std::fs::read_to_string(&path).map_err(|e| format!("{path:?}: {e}"))
}

#[derive(Serialize)]
pub struct InstallResult {
    pub lua_installed: bool,
    pub manifest_count: u32,
    pub failed: Vec<String>,
}

#[tauri::command]
pub fn lt_install_file(path: String, app_id: u64, auto_update: bool, keep_pins: Option<bool>) -> Result<InstallResult, String> {
    let steam = steam_path_from_registry().ok_or("Steam не найден")?;
    let keep = keep_pins.unwrap_or(false);
    let ext = Path::new(&path)
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_lowercase();
    match ext.as_str() {
        "lua" => {
            let id = if app_id != 0 { app_id } else { app_id_from_name(&path).ok_or("Не удалось определить AppID: назовите файл <AppID>.lua")? };
            install_lua(&steam, &path, id, auto_update, keep)
        }
        "manifest" => install_manifest(&steam, &path),
        "zip" => install_zip(&steam, &path, app_id, auto_update, keep),
        "st" => install_st(&steam, &path, app_id, auto_update, keep),
        "vdf" => install_vdf(&steam, &path, app_id, auto_update, keep),
        "ini" => install_cream_ini(&steam, &path, app_id, auto_update, keep),
        _ => Err(format!("Неизвестный тип файла: .{ext}")),
    }
}

fn write_generated_lua(steam: &str, app_id: u64, content: String, auto_update: bool, keep_pins: bool) -> Result<InstallResult, String> {
    if app_id == 0 { return Err("Не удалось определить AppID: укажите его в имени файла или выбранной игре".into()); }
    let tmp = std::env::temp_dir().join(format!("lt_cvt_{app_id}.lua"));
    std::fs::write(&tmp, content).map_err(|e| e.to_string())?;
    let res = install_lua(steam, &tmp.to_string_lossy(), app_id, auto_update, keep_pins);
    let _ = std::fs::remove_file(&tmp);
    res
}

fn install_st(steam: &str, src: &str, app_id: u64, auto_update: bool, keep_pins: bool) -> Result<InstallResult, String> {
    let bytes = std::fs::read(src).map_err(|e| e.to_string())?;
    let text = String::from_utf8(bytes.clone())
        .map_err(|_| "Бинарный .st не поддерживается — нужен текстовый вариант или .lua".to_string())?;
    let lower = text.to_ascii_lowercase();
    if !(lower.contains("addappid(") || lower.contains("setmanifestid(")) {
        return Err("В .st не найдено addappid/setManifestid — похоже на бинарный формат SteamTools".into());
    }
    let id = if app_id != 0 { app_id } else { app_id_from_name(src).unwrap_or(0) };
    write_generated_lua(steam, id, text, auto_update, keep_pins)
}

fn install_vdf(steam: &str, src: &str, app_id: u64, auto_update: bool, keep_pins: bool) -> Result<InstallResult, String> {
    let text = std::fs::read_to_string(src).map_err(|e| e.to_string())?;
    let depots = parse_vdf_depot_keys(&text);
    if depots.is_empty() { return Err("В .vdf нет depot/DecryptionKey".into()); }
    let id = if app_id != 0 { app_id } else { app_id_from_name(src).unwrap_or(depots[0].0) };
    let mut out = String::new();
    if !depots.iter().any(|(d, _)| *d == id) {
        out.push_str(&format!("addappid({id})\n"));
    }
    for (depot, key) in &depots {
        out.push_str(&format!("addappid({depot}, 1, \"{key}\")\n"));
    }
    write_generated_lua(steam, id, out, auto_update, keep_pins)
}

fn install_cream_ini(steam: &str, src: &str, app_id: u64, auto_update: bool, keep_pins: bool) -> Result<InstallResult, String> {
    let text = std::fs::read_to_string(src).map_err(|e| e.to_string())?;
    let name = Path::new(src).file_name().map(|s| s.to_string_lossy().to_ascii_lowercase()).unwrap_or_default();
    if !name.contains("cream") && !text.to_ascii_lowercase().contains("[dlc]") && !text.to_ascii_lowercase().contains("[steam]") {
        return Err(".ini не похож на cream_api.ini (нет [Steam] или [DLC])".into());
    }
    let parsed = parse_cream_ini(&text);
    let id = if app_id != 0 { app_id } else if parsed.app_id != 0 { parsed.app_id } else { app_id_from_name(src).unwrap_or(0) };
    if id == 0 { return Err("В cream_api.ini не нашёлся AppId".into()); }
    let mut out = String::from(&format!("addappid({id})\n"));
    for (dlc_id, dlc_name) in &parsed.dlcs {
        let comment = if dlc_name.is_empty() { String::new() } else { format!(" -- {}", dlc_name.replace("--", "—")) };
        out.push_str(&format!("addappid({dlc_id}){comment}\n"));
    }
    write_generated_lua(steam, id, out, auto_update, keep_pins)
}

#[derive(Default)]
struct CreamConfig {
    app_id: u64,
    dlcs: Vec<(u64, String)>,
}

fn parse_cream_ini(text: &str) -> CreamConfig {
    let mut out = CreamConfig::default();
    let mut section = String::new();
    for raw in text.lines() {
        let line = raw.trim();
        if line.is_empty() || line.starts_with(';') || line.starts_with('#') || line.starts_with("//") { continue; }
        if line.starts_with('[') && line.ends_with(']') {
            section = line[1..line.len() - 1].trim().to_ascii_lowercase();
            continue;
        }
        let Some(eq) = line.find('=') else { continue };
        let key = line[..eq].trim();
        let val = line[eq + 1..].split(|c: char| c == ';' || c == '#').next().unwrap_or("").trim();
        if section == "steam" && key.eq_ignore_ascii_case("AppId") {
            if let Ok(v) = val.parse::<u64>() { out.app_id = v; }
        } else if section == "dlc" || section == "extra_dlcs" {
            if let Ok(id) = key.parse::<u64>() {
                let unquoted = val.trim_matches('"').to_string();
                out.dlcs.push((id, unquoted));
            }
        }
    }
    out
}

fn parse_vdf_depot_keys(text: &str) -> Vec<(u64, String)> {
    let bytes = text.as_bytes();
    let mut out = Vec::new();
    let mut seen = std::collections::HashSet::new();
    let mut i = 0usize;
    while i < bytes.len() {
        if bytes[i] != b'"' { i += 1; continue; }
        let (key, after) = match read_quoted(bytes, i) { Some(v) => v, None => { i += 1; continue } };
        i = after;
        let id = key.parse::<u64>().ok();
        let mut j = i;
        while j < bytes.len() && (bytes[j] == b' ' || bytes[j] == b'\t' || bytes[j] == b'\r' || bytes[j] == b'\n') { j += 1; }
        if j >= bytes.len() || bytes[j] != b'{' { continue; }
        let block_start = j + 1;
        let mut depth = 1;
        let mut k = block_start;
        while k < bytes.len() && depth > 0 {
            match bytes[k] {
                b'{' => depth += 1,
                b'}' => depth -= 1,
                b'"' => {
                    if let Some((_s, aft)) = read_quoted(bytes, k) { k = aft; continue; }
                }
                _ => {}
            }
            k += 1;
        }
        let block_end = if depth == 0 { k.saturating_sub(1) } else { bytes.len() };
        let block = &text[block_start..block_end];
        if let Some(depot_id) = id {
            if let Some(key_hex) = extract_vdf_decryption_key(block) {
                if seen.insert(depot_id) {
                    out.push((depot_id, key_hex));
                }
            }
        } else {
            for inner in parse_vdf_depot_keys(block) {
                if seen.insert(inner.0) { out.push(inner); }
            }
        }
        i = k;
    }
    out
}

fn read_quoted(bytes: &[u8], start: usize) -> Option<(String, usize)> {
    if start >= bytes.len() || bytes[start] != b'"' { return None; }
    let mut out = String::new();
    let mut i = start + 1;
    while i < bytes.len() {
        let c = bytes[i];
        if c == b'\\' && i + 1 < bytes.len() {
            out.push(bytes[i + 1] as char);
            i += 2;
            continue;
        }
        if c == b'"' { return Some((out, i + 1)); }
        out.push(c as char);
        i += 1;
    }
    None
}

fn extract_vdf_decryption_key(block: &str) -> Option<String> {
    let low = block.to_ascii_lowercase();
    let needle = "\"decryptionkey\"";
    let p = low.find(needle)?;
    let after = p + needle.len();
    let rest = &block.as_bytes()[after..];
    let mut i = 0;
    while i < rest.len() && (rest[i] == b' ' || rest[i] == b'\t') { i += 1; }
    if i >= rest.len() || rest[i] != b'"' { return None; }
    let (val, _) = read_quoted(rest, i)?;
    let v = val.trim().to_ascii_lowercase();
    if v.is_empty() || !v.chars().all(|c| c.is_ascii_hexdigit()) { return None; }
    Some(v)
}

fn app_id_from_name(path: &str) -> Option<u64> {
    let fname = path.rsplit(['/', '\\']).next()?;
    let stem = fname.split('.').next()?;
    stem.parse::<u64>().ok().filter(|&id| id != 0)
}

fn has_active_pin(lua: &str) -> bool {
    lua.lines().any(|l| {
        let t = l.trim_start();
        !t.starts_with("--") && t.to_lowercase().contains("setmanifestid")
    })
}

fn comment_out_manifest_pins(lua: &str) -> String {
    lua.lines()
        .map(|line| {
            let trimmed = line.trim_start();
            if trimmed.starts_with("--") {
                return line.to_string();
            }
            if trimmed.to_lowercase().contains("setmanifestid") {
                let indent_len = line.len() - trimmed.len();
                format!("{}-- {}", &line[..indent_len], trimmed)
            } else {
                line.to_string()
            }
        })
        .collect::<Vec<_>>()
        .join("\n")
}

fn apply_kept_pins(new_lua: &str, old_lua: &str) -> String {
    let mut old_pins: std::collections::HashMap<u64, String> = std::collections::HashMap::new();
    for line in old_lua.lines() {
        let t = line.trim_start();
        if t.starts_with("--") { continue; }
        let low = t.to_ascii_lowercase();
        let Some(pos) = low.find("setmanifestid(") else { continue };
        let args = &t[pos + "setmanifestid(".len()..];
        if let Some(depot) = args.split(',').next().and_then(|d| d.trim().parse::<u64>().ok()) {
            old_pins.insert(depot, t.to_string());
        }
    }
    if old_pins.is_empty() { return new_lua.to_string(); }
    let mut seen = std::collections::HashSet::new();
    let mut lines: Vec<String> = new_lua.lines().map(|line| {
        let t = line.trim_start().trim_start_matches('-').trim_start();
        let low = t.to_ascii_lowercase();
        if let Some(pos) = low.find("setmanifestid(") {
            let args = &t[pos + "setmanifestid(".len()..];
            if let Some(depot) = args.split(',').next().and_then(|d| d.trim().parse::<u64>().ok()) {
                if let Some(kept) = old_pins.get(&depot) {
                    seen.insert(depot);
                    return kept.clone();
                }
            }
        }
        line.to_string()
    }).collect();
    for (depot, kept) in old_pins {
        if !seen.contains(&depot) {
            lines.push(kept);
        }
    }
    lines.join("\n")
}

fn install_lua(steam: &str, src: &str, app_id: u64, auto_update: bool, keep_pins: bool) -> Result<InstallResult, String> {
    let dir = stplugin_dir(steam);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let dest = dir.join(format!("{app_id}.lua"));
    let old_content = if keep_pins { std::fs::read_to_string(&dest).ok() } else { None };
    vault_capture(steam, app_id, "auto");
    let content = std::fs::read_to_string(src).map_err(|e| e.to_string())?;
    let mut final_content = if auto_update { comment_out_manifest_pins(&content) } else { content };
    if let Some(old) = old_content {
        final_content = apply_kept_pins(&final_content, &old);
    }
    std::fs::write(&dest, &final_content).map_err(|e| e.to_string())?;
    stamp_now(&dest);
    Ok(InstallResult { lua_installed: true, manifest_count: 0, failed: vec![] })
}

fn install_manifest(steam: &str, src: &str) -> Result<InstallResult, String> {
    let dir = depotcache_dir(steam);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let name = Path::new(src).file_name().ok_or("Нет имени файла")?.to_string_lossy().into_owned();
    let dest = dir.join(&name);
    if !dest.exists() {
        std::fs::copy(src, &dest).map_err(|e| e.to_string())?;
        stamp_now(&dest);
    }
    Ok(InstallResult { lua_installed: false, manifest_count: 1, failed: vec![] })
}

fn install_zip(steam: &str, zip_path: &str, app_id: u64, auto_update: bool, keep_pins: bool) -> Result<InstallResult, String> {
    let file = std::fs::File::open(zip_path).map_err(|e| e.to_string())?;
    let mut archive = zip::ZipArchive::new(file).map_err(|e| e.to_string())?;

    let plug_dir = stplugin_dir(steam);
    let depot_dir = depotcache_dir(steam);
    std::fs::create_dir_all(&plug_dir).map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&depot_dir).map_err(|e| e.to_string())?;

    let mut lua_installed = false;
    let mut manifest_count = 0u32;
    let mut failed = vec![];

    for i in 0..archive.len() {
        let mut entry = match archive.by_index(i) {
            Ok(e) => e,
            Err(_) => continue,
        };
        let name = entry.name().to_string();
        let lower = name.to_lowercase();

        if lower.ends_with(".lua") {
            let lua_id = if app_id != 0 { app_id } else { app_id_from_name(&name).unwrap_or(0) };
            if lua_id == 0 { failed.push(format!("{name}: не удалось определить AppID")); continue; }
            let tmp = std::env::temp_dir().join(format!("lt_{}.lua", lua_id));
            match extract_entry(&mut entry, &tmp) {
                Ok(()) => {
                    match install_lua(steam, &tmp.to_string_lossy(), lua_id, auto_update, keep_pins) {
                        Ok(_) => lua_installed = true,
                        Err(_) => failed.push(name),
                    }
                    let _ = std::fs::remove_file(&tmp);
                }
                Err(_) => failed.push(name),
            }
        } else if lower.ends_with(".manifest") {
            let fname = match zip_entry_dest(Path::new(""), &entry).and_then(|(p, _)| p.file_name().map(|f| f.to_owned())) {
                Some(f) => f,
                None => { failed.push(name); continue; }
            };
            let dest = depot_dir.join(&fname);
            if dest.exists() {
                manifest_count += 1;
                continue;
            }
            match extract_entry(&mut entry, &dest) {
                Ok(()) => {
                    stamp_now(&dest);
                    manifest_count += 1;
                }
                Err(_) => failed.push(name),
            }
        }
    }

    Ok(InstallResult { lua_installed, manifest_count, failed })
}

fn extract_entry(entry: &mut zip::read::ZipFile<'_, impl std::io::Read>, dest: &Path) -> Result<(), String> {
    let mut buf = Vec::new();
    entry.read_to_end(&mut buf).map_err(|e| e.to_string())?;
    if let Some(parent) = dest.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let mut f = std::fs::File::create(dest).map_err(|e| e.to_string())?;
    f.write_all(&buf).map_err(|e| e.to_string())?;
    Ok(())
}

fn zip_entry_dest<R: std::io::Read>(base: &Path, entry: &zip::read::ZipFile<'_, R>) -> Option<(PathBuf, String)> {
    let rel = entry.enclosed_name()?;
    if rel.as_os_str().is_empty() { return None; }
    let rel_str = rel.to_string_lossy().replace('\\', "/");
    Some((base.join(&rel), rel_str))
}

fn stamp_now(path: &Path) {
    let _ = filetime::set_file_mtime(path, filetime::FileTime::now());
}

#[tauri::command]
pub fn lt_remove_lua(app_id: u64) -> Result<(), String> {
    let steam = steam_path_from_registry().ok_or("Steam не найден")?;
    let path = stplugin_dir(&steam).join(format!("{app_id}.lua"));
    if path.exists() {
        vault_capture(&steam, app_id, "before-remove");
        std::fs::remove_file(&path).map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub fn lt_write_lua(app_id: u64, content: String) -> Result<(), String> {
    let steam = steam_path_from_registry().ok_or("Steam не найден")?;
    let dir = stplugin_dir(&steam);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let dest = dir.join(format!("{app_id}.lua"));
    vault_capture(&steam, app_id, "before-edit");
    std::fs::write(&dest, &content).map_err(|e| e.to_string())?;
    stamp_now(&dest);
    Ok(())
}

#[derive(Serialize)]
pub struct PluginStatus {
    pub installed: bool,
    pub version: Option<String>,
    pub dll_path: Option<String>,
    pub mode: Option<String>,
}

#[tauri::command]
pub fn lt_plugin_status() -> PluginStatus {
    let steam = match steam_path_from_registry() {
        Some(p) => p,
        None => return PluginStatus { installed: false, version: None, dll_path: None, mode: None },
    };
    if let Some(mf) = read_mode_manifest(&steam) {
        let files = mf["files"].as_array().cloned().unwrap_or_default();
        let any_exists = files.iter().any(|v| v.as_str().map(|p| Path::new(p).exists()).unwrap_or(false));
        if any_exists {
            let dll_path = files.iter().find_map(|v| v.as_str().filter(|p| Path::new(p).exists()).map(String::from));
            let all_exist = files.iter().all(|v| v.as_str().map(|p| Path::new(p).exists()).unwrap_or(false));
            let is_ost = matches!(mf["mode"].as_str(), Some("BetterSteamTools") | Some("stplug-in"));
            let has_payload = !is_ost || ["OpenSteamTool.dll", "BetterSteamTools.dll"].iter()
                .any(|n| PathBuf::from(&steam).join(n).exists())
                || stplugin_dir(&steam).join("stplug-in.dll").exists();
            let complete = all_exist && has_payload;
            let mode = mf["mode"].as_str().map(|m| if complete { m.to_string() } else { format!("{m} (неполная установка — переустановите)") });
            return PluginStatus {
                installed: complete,
                version: mf["version"].as_str().map(String::from),
                dll_path,
                mode,
            };
        }
    }
    let sp = stplugin_dir(&steam);
    let stplug_dll = sp.join("stplug-in.dll");
    let stplug_dll64 = sp.join("stplug-in64.dll");
    let bst_dll = ["BetterSteamTools.dll", "OpenSteamTool.dll"].iter()
        .map(|n| PathBuf::from(&steam).join(n)).find(|p| p.exists())
        .unwrap_or_else(|| PathBuf::from(&steam).join("BetterSteamTools.dll"));
    let hijack_candidates = ["user32.dll", "dwmapi.dll", "xinput1_4.dll", "version.dll", "winmm.dll"];
    let hijack_dll = hijack_candidates.iter()
        .map(|n| PathBuf::from(&steam).join(n))
        .find(|p| p.exists() && is_small_hijack_dll(p));
    let mode = if bst_dll.exists() { Some("BetterSteamTools".into()) }
        else if stplug_dll.exists() || stplug_dll64.exists() { Some("stplug-in".into()) }
        else if hijack_dll.is_some() { Some("unlocker (внешний)".into()) }
        else { None };
    let installed = mode.is_some();
    let dll_path = if bst_dll.exists() { Some(bst_dll.to_string_lossy().into_owned()) }
        else if stplug_dll.exists() { Some(stplug_dll.to_string_lossy().into_owned()) }
        else if stplug_dll64.exists() { Some(stplug_dll64.to_string_lossy().into_owned()) }
        else { hijack_dll.as_ref().map(|p| p.to_string_lossy().into_owned()) };
    let version = dll_path.as_ref().and_then(|p| {
        let modified = std::fs::metadata(p).ok()?.modified().ok()?;
        let secs = modified.duration_since(std::time::UNIX_EPOCH).ok()?.as_secs() as i64;
        let (y, m, d) = civil_from_days(secs.div_euclid(86400));
        Some(format!("от {d:02}.{m:02}.{y}"))
    });
    PluginStatus { installed, version, dll_path, mode }
}

fn civil_from_days(z: i64) -> (i64, u32, u32) {
    let z = z + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = (if mp < 10 { mp + 3 } else { mp - 9 }) as u32;
    let y = yoe + era * 400 + if m <= 2 { 1 } else { 0 };
    (y, m, d)
}

#[tauri::command]
pub async fn lt_restart_steam() -> Result<(), String> {
    #[cfg(windows)]
    {
        let steam = steam_path_from_registry().ok_or("Steam не найден")?;
        let exe = PathBuf::from(&steam).join("steam.exe");
        if !exe.exists() {
            return Err("steam.exe не найден".into());
        }
        stop_steam().await;
        start_steam(&steam);
        Ok(())
    }
    #[cfg(not(windows))]
    Err("Поддерживается только Windows".into())
}

#[derive(Serialize)]
pub struct ManifestFile {
    pub name: String,
    pub depot_id: u64,
    pub size: u64,
    pub modified: u64,
}

#[tauri::command]
pub fn lt_list_manifests() -> Result<Vec<ManifestFile>, String> {
    let steam = steam_path_from_registry().ok_or("Steam не найден")?;
    let dir = depotcache_dir(&steam);
    if !dir.exists() { return Ok(vec![]); }
    let mut result = vec![];
    for entry in std::fs::read_dir(&dir).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        let name = entry.file_name().to_string_lossy().into_owned();
        if !name.ends_with(".manifest") { continue; }
        let parts: Vec<&str> = name.trim_end_matches(".manifest").split('_').collect();
        let depot_id = parts.first().and_then(|s| s.parse().ok()).unwrap_or(0);
        let meta = entry.metadata().ok();
        let size = meta.as_ref().map(|m| m.len()).unwrap_or(0);
        let modified = meta.and_then(|m| m.modified().ok())
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_secs())
            .unwrap_or(0);
        result.push(ManifestFile { name, depot_id, size, modified });
    }
    result.sort_by(|a, b| b.modified.cmp(&a.modified));
    Ok(result)
}

#[derive(serde::Serialize)]
pub struct BackupResult {
    pub path: String,
    pub lua_count: u32,
    pub manifest_count: u32,
}

fn lua_depot_ids(lua: &str) -> std::collections::HashSet<u64> {
    let mut ids = std::collections::HashSet::new();
    for line in lua.lines() {
        let lower = line.to_lowercase();
        let Some(pos) = lower.find("addappid") else { continue };
        let rest = lower[pos + 8..].trim_start().trim_start_matches('(').trim_start();
        let num: String = rest.chars().take_while(|c| c.is_ascii_digit()).collect();
        if let Ok(id) = num.parse::<u64>() { ids.insert(id); }
    }
    ids
}

#[tauri::command]
pub fn lt_backup_export(dest: String) -> Result<BackupResult, String> {
    use std::io::Write;
    let steam = steam_path_from_registry().ok_or("Steam не найден")?;
    let plug = stplugin_dir(&steam);
    let depot = depotcache_dir(&steam);
    let file = std::fs::File::create(&dest).map_err(|e| format!("Не удалось создать {dest}: {e}"))?;
    let mut zw = zip::ZipWriter::new(file);
    let opts = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
    let mut depots = std::collections::HashSet::new();
    let mut lua_count = 0u32;
    if plug.exists() {
        for entry in std::fs::read_dir(&plug).map_err(|e| e.to_string())?.flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            if !name.to_lowercase().ends_with(".lua") || app_id_from_name(&name).is_none() { continue; }
            let Ok(text) = std::fs::read_to_string(entry.path()) else { continue };
            depots.extend(lua_depot_ids(&text));
            zw.start_file(name, opts).map_err(|e| e.to_string())?;
            zw.write_all(text.as_bytes()).map_err(|e| e.to_string())?;
            lua_count += 1;
        }
    }
    let mut manifest_count = 0u32;
    if depot.exists() {
        for entry in std::fs::read_dir(&depot).map_err(|e| e.to_string())?.flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            if !name.ends_with(".manifest") { continue; }
            let id = name.split('_').next().and_then(|s| s.parse::<u64>().ok()).unwrap_or(0);
            if !depots.contains(&id) { continue; }
            let Ok(bytes) = std::fs::read(entry.path()) else { continue };
            zw.start_file(format!("depotcache/{name}"), opts).map_err(|e| e.to_string())?;
            zw.write_all(&bytes).map_err(|e| e.to_string())?;
            manifest_count += 1;
        }
    }
    zw.finish().map_err(|e| e.to_string())?;
    if lua_count == 0 {
        let _ = std::fs::remove_file(&dest);
        return Err("Нет установленных lua — нечего сохранять".into());
    }
    Ok(BackupResult { path: dest, lua_count, manifest_count })
}

fn steam_library_folders(steam: &str) -> Vec<String> {
    let vdf = PathBuf::from(steam).join("steamapps").join("libraryfolders.vdf");
    let content = match std::fs::read_to_string(&vdf) {
        Ok(c) => c,
        Err(_) => return vec![steam.to_string()],
    };
    let mut folders = vec![steam.to_string()];
    for line in content.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with("\"path\"") {
            if let Some(val) = trimmed.split('"').nth(3) {
                let p = val.replace("\\\\", "\\");
                if !folders.iter().any(|f| f.eq_ignore_ascii_case(&p)) {
                    folders.push(p);
                }
            }
        }
    }
    folders
}

#[derive(Serialize)]
pub struct GameInstallInfo {
    pub installed: bool,
    pub path: Option<String>,
    pub size_on_disk: u64,
}

#[tauri::command]
pub fn lt_game_install_path(app_id: u64) -> GameInstallInfo {
    let steam = match steam_path_from_registry() {
        Some(p) => p,
        None => return GameInstallInfo { installed: false, path: None, size_on_disk: 0 },
    };
    for lib in steam_library_folders(&steam) {
        let acf = PathBuf::from(&lib).join("steamapps").join(format!("appmanifest_{app_id}.acf"));
        if !acf.exists() { continue; }
        let content = match std::fs::read_to_string(&acf) { Ok(c) => c, Err(_) => continue };
        let mut install_dir = None;
        let mut size = 0u64;
        for line in content.lines() {
            let t = line.trim();
            if t.starts_with("\"installdir\"") {
                install_dir = t.split('"').nth(3).map(|s| s.to_string());
            }
            if t.starts_with("\"SizeOnDisk\"") {
                size = t.split('"').nth(3).and_then(|s| s.parse().ok()).unwrap_or(0);
            }
        }
        if let Some(dir) = install_dir {
            let full = PathBuf::from(&lib).join("steamapps").join("common").join(&dir);
            if full.exists() {
                return GameInstallInfo { installed: true, path: Some(full.to_string_lossy().into_owned()), size_on_disk: size };
            }
        }
    }
    GameInstallInfo { installed: false, path: None, size_on_disk: 0 }
}

const RENPY_HINTS_MOD: &str = include_str!("translate/renpy/game/choice_hints.rpy");
const RENPY_HINTS_FILE: &str = "zz_pd_choice_hints.rpy";

pub(crate) fn renpy_game_dirs_in(root: &Path) -> Vec<PathBuf> {
    let direct = root.join("game");
    if root.join("renpy").is_dir() && direct.is_dir() {
        return vec![direct];
    }
    let mut found = Vec::new();
    if let Ok(rd) = std::fs::read_dir(root) {
        for e in rd.flatten() {
            let sub = e.path();
            if sub.is_dir() {
                let g = sub.join("game");
                if sub.join("renpy").is_dir() && g.is_dir() {
                    found.push(g);
                }
            }
        }
    }
    found.sort();
    found
}

pub(crate) fn renpy_game_dirs(app_id: u64) -> Vec<PathBuf> {
    let Some(path) = lt_game_install_path(app_id).path else {
        return Vec::new();
    };
    renpy_game_dirs_in(Path::new(&path))
}

pub(crate) fn renpy_game_dir(app_id: u64) -> Option<PathBuf> {
    renpy_game_dirs(app_id).into_iter().next()
}

const RENPY_HINTS_STATUS: &str = "zz_pd_choice_hints.status";

// Ren'Py's lexer chokes on CRLF in some spots, so always ship LF.
fn renpy_hints_mod() -> String {
    RENPY_HINTS_MOD.replace("\r\n", "\n")
}

// Engine version from the game's bundled renpy package, e.g. (7, 6, 3).
fn renpy_engine_version(root: &std::path::Path) -> Option<(u32, u32, u32)> {
    let nums = |s: &str| -> Option<(u32, u32, u32)> {
        let v: Vec<u32> = s
            .split(|c: char| !c.is_ascii_digit())
            .filter(|p| !p.is_empty())
            .take(3)
            .filter_map(|p| p.parse().ok())
            .collect();
        (v.len() >= 2).then(|| (v[0], v[1], v.get(2).copied().unwrap_or(0)))
    };
    let dir = root.join("renpy");
    for (file, key) in [("vc_version.py", "version ="), ("__init__.py", "version_tuple =")] {
        if let Ok(src) = std::fs::read_to_string(dir.join(file)) {
            if let Some(line) = src.lines().find(|l| l.trim_start().starts_with(key)) {
                if let Some(v) = nums(line.split_once('=').map(|x| x.1).unwrap_or("")) {
                    return Some(v);
                }
            }
        }
    }
    None
}

fn mtime(p: &std::path::Path) -> Option<std::time::SystemTime> {
    std::fs::metadata(p).and_then(|m| m.modified()).ok()
}

#[derive(Serialize)]
pub struct RenpyHintsState {
    pub renpy: bool,
    pub engine: String,
    pub locked: bool,
    pub enabled: bool,
    /// Engine version like "7.6.3", if detected.
    pub version: Option<String>,
    /// false when the engine is too old for the mod.
    pub supported: bool,
    /// "off" | "pending" (not launched since install) | "working" | "error"
    pub status: String,
    pub menus: Option<u32>,
    pub choices: Option<u32>,
    pub places: Option<u32>,
}

const RENPY_HINTS_PREFIX: &str = "zz_pd_choice_hints.";
const RENPY_LEARNED: &str = "zz_pd_choice_hints.learned.json";
const RENPY_SHARED: &str = "zz_pd_choice_hints.shared.json";

type LearnedBase = std::collections::BTreeMap<String, std::collections::BTreeMap<String, String>>;

fn renpy_shared_path(app: &tauri::AppHandle) -> Option<PathBuf> {
    use tauri::Manager;
    app.path().app_data_dir().ok().map(|d| d.join("renpy_hints_shared.json"))
}

fn read_base(p: &Path) -> LearnedBase {
    std::fs::read_to_string(p).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default()
}

/// Fold what the mod learned in this game (names, words) into the client's
/// shared base, then hand the merged base back to the game, so knowledge
/// from one game helps the next.
fn renpy_share_learned(app: &tauri::AppHandle, game: &Path) {
    let Some(shared_path) = renpy_shared_path(app) else { return };
    let mut base = read_base(&shared_path);
    let mut changed = false;
    for (lang, items) in read_base(&game.join(RENPY_LEARNED)) {
        let bucket = base.entry(lang).or_default();
        for (k, v) in items {
            if !bucket.contains_key(&k) {
                bucket.insert(k, v);
                changed = true;
            }
        }
    }
    if changed {
        if let Some(dir) = shared_path.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        if let Ok(json) = serde_json::to_string_pretty(&base) {
            let _ = std::fs::write(&shared_path, json);
        }
    }
    if base.is_empty() {
        return;
    }
    if let Ok(json) = serde_json::to_string(&base) {
        let target = game.join(RENPY_SHARED);
        if std::fs::read_to_string(&target).map(|c| c != json).unwrap_or(true) {
            let _ = std::fs::write(target, json);
        }
    }
}

/// Root of a Ren'Py game: has both renpy/ and game/.
pub(crate) fn renpy_root_game(root: &Path) -> Option<PathBuf> {
    renpy_game_dirs_in(root).into_iter().next()
}

/// Bring an enabled game's mod up to date with this build and swap learned data.
fn renpy_sync(app: &tauri::AppHandle, game: &Path) {
    let mod_path = game.join(RENPY_HINTS_FILE);
    if !mod_path.exists() {
        return;
    }
    let body = renpy_hints_mod();
    if std::fs::read_to_string(&mod_path).map(|c| c != body).unwrap_or(true) {
        let _ = std::fs::remove_file(mod_path.with_extension("rpyc"));
        let _ = std::fs::write(&mod_path, &body);
        let _ = std::fs::remove_file(game.join(RENPY_HINTS_STATUS));
    }
    renpy_share_learned(app, game);
}

fn renpy_enable(app: &tauri::AppHandle, game: &Path, enable: bool) -> Result<(), String> {
    let mod_path = game.join(RENPY_HINTS_FILE);
    let _ = std::fs::remove_file(game.join(RENPY_HINTS_STATUS));
    if enable {
        // Drop a stale compiled copy so the fresh source is the one loaded.
        let _ = std::fs::remove_file(mod_path.with_extension("rpyc"));
        std::fs::write(&mod_path, renpy_hints_mod()).map_err(|e| e.to_string())?;
        renpy_share_learned(app, game);
        return Ok(());
    }
    // Keep what it learned, then remove every file of the mod. Ren'Py still
    // loads a leftover .rpyc without its .rpy, so that goes too.
    renpy_share_learned(app, game);
    if let Ok(rd) = std::fs::read_dir(game) {
        for e in rd.flatten() {
            if e.file_name().to_string_lossy().starts_with(RENPY_HINTS_PREFIX) {
                std::fs::remove_file(e.path()).map_err(|e| e.to_string())?;
            }
        }
    }
    Ok(())
}

#[tauri::command(async)]
pub fn lt_renpy_hints_state(app: tauri::AppHandle, app_id: u64) -> RenpyHintsState {
    let Some(game) = renpy_game_dir(app_id) else {
        if let Some((root, pack, version)) = lt_game_install_path(app_id).path.and_then(|p| godot_game(Path::new(&p))) {
            return godot_hints_state(&root, &pack, version);
        }
        return RenpyHintsState { renpy: false, engine: String::new(), locked: false, enabled: false, version: None, supported: false, status: "off".into(), menus: None, choices: None, places: None };
    };
    let root = game.parent().map(|p| p.to_path_buf()).unwrap_or_default();
    let ver = renpy_engine_version(&root);
    // The mod relies on store.menu + context().current: Ren'Py 6.99 and newer.
    let supported = ver.map(|(a, b, _)| a > 6 || (a == 6 && b >= 99)).unwrap_or(true);
    let mod_path = game.join(RENPY_HINTS_FILE);
    let enabled = mod_path.exists();
    renpy_sync(&app, &game);
    let status = if !enabled {
        "off"
    } else {
        let installed = mtime(&mod_path);
        let newer = |p: std::path::PathBuf| match (mtime(&p), installed) {
            (Some(a), Some(b)) => a >= b,
            _ => false,
        };
        let crashed = ["traceback.txt", "errors.txt"].iter().any(|f| {
            let p = root.join(f);
            newer(p.clone()) && std::fs::read_to_string(&p).map(|t| t.contains(RENPY_HINTS_FILE)).unwrap_or(false)
        });
        if crashed {
            "error"
        } else if newer(game.join(RENPY_HINTS_STATUS)) {
            "working"
        } else {
            "pending"
        }
    };
    let (mut menus, mut choices, mut places) = (None, None, None);
    if let Ok(text) = std::fs::read_to_string(game.join(RENPY_HINTS_STATUS)) {
        for tok in text.split_whitespace() {
            if let Some(v) = tok.strip_prefix("menus=") {
                menus = v.parse().ok();
            } else if let Some(v) = tok.strip_prefix("choices=") {
                choices = v.parse().ok();
            } else if let Some(v) = tok.strip_prefix("places=") {
                places = v.parse().ok();
            }
        }
    }
    RenpyHintsState {
        renpy: true,
        engine: "renpy".into(),
        locked: false,
        enabled,
        version: ver.map(|(a, b, c)| format!("{a}.{b}.{c}")),
        supported,
        status: status.into(),
        menus,
        choices,
        places,
    }
}

fn godot_game(root: &Path) -> Option<(PathBuf, PathBuf, (u32, u32))> {
    match crate::translate::detect_engine(root)? {
        crate::translate::GameEngine::Godot { root, pack, version } => Some((root, pack, version)),
        _ => None,
    }
}

fn godot_hints_state(root: &Path, pack: &Path, version: (u32, u32)) -> RenpyHintsState {
    use crate::translate::godot;
    if let Err(e) = godot::refresh(root, pack) {
        log::warn!("godot refresh: {e}");
    }
    let enabled = godot::config(root).hints;
    let st = godot::status(root).filter(|s| s.ok);
    let status = match (enabled, &st) {
        (false, _) => "off",
        (true, Some(_)) => "working",
        (true, None) => "pending",
    };
    RenpyHintsState {
        renpy: true,
        engine: "godot".into(),
        locked: godot::waits_for_game(root, pack),
        enabled,
        version: Some(format!("{}.{}", version.0, version.1)),
        supported: version.0 == 4,
        status: status.into(),
        menus: st.as_ref().map(|s| s.trees),
        choices: st.as_ref().map(|s| s.choices),
        places: None,
    }
}

#[tauri::command(async)]
pub fn lt_renpy_hints_set(app: tauri::AppHandle, app_id: u64, enable: bool) -> Result<(), String> {
    if let Some((root, pack, version)) = lt_game_install_path(app_id).path.and_then(|p| godot_game(Path::new(&p))) {
        return crate::translate::godot::set_hints(&root, &pack, version, enable);
    }
    let dirs = renpy_game_dirs(app_id);
    if dirs.is_empty() {
        return Err("Это не Ren'Py-игра или она не установлена".into());
    }
    for game in dirs {
        renpy_enable(&app, &game, enable)?;
    }
    Ok(())
}

#[derive(Serialize)]
pub struct RenpyHintsAll {
    pub games: u32,
    pub changed: u32,
}

// ── Manually added Ren'Py folders (non-Steam games) ─────────────────
// The folder is picked in a native dialog on the Rust side and kept in a
// list; later toggles only accept paths from that list.

fn renpy_manual_store(app: &tauri::AppHandle) -> Option<PathBuf> {
    use tauri::Manager;
    app.path().app_data_dir().ok().map(|d| d.join("renpy_manual_folders.json"))
}

fn renpy_manual_load(app: &tauri::AppHandle) -> Vec<String> {
    renpy_manual_store(app)
        .and_then(|p| std::fs::read_to_string(p).ok())
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

fn renpy_manual_save(app: &tauri::AppHandle, list: &[String]) -> Result<(), String> {
    let p = renpy_manual_store(app).ok_or("Нет папки данных приложения")?;
    if let Some(dir) = p.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    std::fs::write(p, serde_json::to_string_pretty(list).map_err(|e| e.to_string())?).map_err(|e| e.to_string())
}

#[derive(Serialize)]
pub struct RenpyManualGame {
    pub path: String,
    pub name: String,
    pub exists: bool,
    pub enabled: bool,
    pub version: Option<String>,
    pub engine: String,
    pub engine_label: String,
}

fn renpy_manual_entry(app: &tauri::AppHandle, path: &str) -> RenpyManualGame {
    let root = PathBuf::from(path);
    let eng = crate::translate::detect_engine(&root);
    let game = renpy_root_game(&root);
    let godot = match &eng {
        Some(crate::translate::GameEngine::Godot { root, .. }) => crate::translate::godot::config(root).hints,
        _ => false,
    };
    let enabled = godot || game.as_ref().map(|g| g.join(RENPY_HINTS_FILE).exists()).unwrap_or(false);
    if let (Some(g), true) = (&game, enabled) {
        renpy_sync(app, g);
    }
    let (engine, engine_label) = match &eng {
        Some(e) => (e.kind().to_string(), e.label()),
        None => ("unknown".into(), String::new()),
    };
    RenpyManualGame {
        path: path.to_string(),
        name: root.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| path.to_string()),
        exists: eng.is_some(),
        enabled,
        version: if game.is_some() { renpy_engine_version(&root).map(|(a, b, c)| format!("{a}.{b}.{c}")) } else { None },
        engine,
        engine_label,
    }
}

#[tauri::command]
pub fn lt_renpy_manual_list(app: tauri::AppHandle) -> Vec<RenpyManualGame> {
    renpy_manual_load(&app).iter().map(|p| renpy_manual_entry(&app, p)).collect()
}

#[tauri::command(async)]
pub fn lt_renpy_manual_add(app: tauri::AppHandle) -> Result<Option<RenpyManualGame>, String> {
    use tauri_plugin_dialog::DialogExt;
    let Some(picked) = app.dialog().file().blocking_pick_folder().and_then(|p| p.into_path().ok()) else {
        return Ok(None);
    };
    let (root, eng) = crate::translate::find_supported_game_root(&picked)
        .ok_or("В этой папке не найдена игра на Ren'Py, Unity, Unreal Engine или Godot")?;
    if matches!(eng, crate::translate::GameEngine::RenPy { .. }) {
        if let Some(game) = renpy_root_game(&root) {
            renpy_enable(&app, &game, true)?;
        }
    }
    if let crate::translate::GameEngine::Godot { root, pack, version: version @ (4, _) } = &eng {
        crate::translate::godot::set_hints(root, pack, *version, true)?;
    }
    let path = root.to_string_lossy().into_owned();
    let mut list = renpy_manual_load(&app);
    if !list.iter().any(|p| p.eq_ignore_ascii_case(&path)) {
        list.push(path.clone());
        renpy_manual_save(&app, &list)?;
    }
    Ok(Some(renpy_manual_entry(&app, &path)))
}

pub(crate) fn renpy_manual_known(app: &tauri::AppHandle, path: &str) -> Result<PathBuf, String> {
    renpy_manual_load(app)
        .into_iter()
        .find(|p| p.eq_ignore_ascii_case(path))
        .map(PathBuf::from)
        .ok_or_else(|| "Этой папки нет в списке".to_string())
}

#[tauri::command(async)]
pub fn lt_renpy_manual_set(app: tauri::AppHandle, path: String, enable: bool) -> Result<(), String> {
    let root = renpy_manual_known(&app, &path)?;
    if let Some((root, pack, version)) = godot_game(&root) {
        return crate::translate::godot::set_hints(&root, &pack, version, enable);
    }
    let game = renpy_root_game(&root).ok_or("Папка игры не найдена — возможно, её переместили или удалили")?;
    renpy_enable(&app, &game, enable)
}

/// Forget a folder; the mod is removed from it first when the game is still there.
#[tauri::command]
pub fn lt_renpy_manual_remove(app: tauri::AppHandle, path: String) -> Result<(), String> {
    let root = renpy_manual_known(&app, &path)?;
    let _ = crate::translate::renpy::engine::lt_renpy_tl_clear(app.clone(), None, Some(path.clone()));
    if let Some(game) = renpy_root_game(&root) {
        renpy_enable(&app, &game, false)?;
    }
    if let Some((root, pack, version)) = godot_game(&root) {
        crate::translate::godot::set_hints(&root, &pack, version, false)?;
    }
    let list: Vec<String> = renpy_manual_load(&app).into_iter().filter(|p| !p.eq_ignore_ascii_case(&path)).collect();
    renpy_manual_save(&app, &list)
}

/// Turn the hints on or off in every installed Ren'Py game at once.
#[tauri::command]
pub fn lt_renpy_hints_all(app: tauri::AppHandle, enable: bool) -> Result<RenpyHintsAll, String> {
    let mut res = RenpyHintsAll { games: 0, changed: 0 };
    for g in lt_scan_library(app.clone())? {
        let Some(game) = renpy_root_game(Path::new(&g.install_dir)) else { continue };
        res.games += 1;
        if game.join(RENPY_HINTS_FILE).exists() != enable && renpy_enable(&app, &game, enable).is_ok() {
            res.changed += 1;
        }
    }
    Ok(res)
}

fn fix_backup_dir(steam: &str, app_id: u64) -> PathBuf {
    PathBuf::from(steam).join("config").join("stplug-in").join("fix_backups").join(app_id.to_string())
}

#[derive(Serialize)]
pub struct FixApplyResult {
    pub files_extracted: u32,
    pub backup_created: bool,
}

#[tauri::command]
pub fn lt_apply_fix(app_id: u64, zip_path: String) -> Result<FixApplyResult, String> {
    let steam = steam_path_from_registry().ok_or("Steam не найден")?;
    let game = lt_game_install_path(app_id);
    let game_path = game.path.ok_or("Игра не установлена")?;

    let backup_dir = fix_backup_dir(&steam, app_id);
    std::fs::create_dir_all(&backup_dir).map_err(|e| e.to_string())?;
    let manifest_path = backup_dir.join("_manifest.txt");

    let mut manifest: Vec<String> = std::fs::read_to_string(&manifest_path)
        .map(|s| s.lines().map(|l| l.trim().to_string()).filter(|l| !l.is_empty()).collect())
        .unwrap_or_default();

    let file = std::fs::File::open(&zip_path).map_err(|e| e.to_string())?;
    let mut archive = zip::ZipArchive::new(file).map_err(|e| e.to_string())?;
    let game_root = PathBuf::from(&game_path);

    let mut extracted = 0u32;
    let mut backed_up = false;
    let mut errors: Vec<String> = Vec::new();

    for i in 0..archive.len() {
        let mut entry = match archive.by_index(i) { Ok(e) => e, Err(e) => { errors.push(e.to_string()); continue } };
        if entry.is_dir() { continue; }
        let Some((dest, name)) = zip_entry_dest(&game_root, &entry) else {
            errors.push(format!("{}: недопустимый путь", entry.name()));
            continue;
        };
        let already_tracked = manifest.iter().any(|m| m == &name);
        let bak = backup_dir.join(&name);
        if dest.exists() && !already_tracked && !bak.exists() {
            if let Some(p) = bak.parent() { std::fs::create_dir_all(p).map_err(|e| e.to_string())?; }
            if let Err(e) = std::fs::copy(&dest, &bak) {
                errors.push(format!("{name}: бэкап не создан ({e})"));
                continue;
            }
            backed_up = true;
        }
        if !already_tracked { manifest.push(name.clone()); }
        match extract_entry(&mut entry, &dest) {
            Ok(()) => extracted += 1,
            Err(e) => errors.push(format!("{name}: {e}")),
        }
    }

    std::fs::write(&manifest_path, manifest.join("\n")).map_err(|e| e.to_string())?;

    if !errors.is_empty() {
        return Err(format!("Распаковано {extracted}, ошибки:\n{}", errors.join("\n")));
    }
    Ok(FixApplyResult { files_extracted: extracted, backup_created: backed_up })
}

#[tauri::command]
pub fn lt_revert_fix(app_id: u64) -> Result<u32, String> {
    let steam = steam_path_from_registry().ok_or("Steam не найден")?;
    let game = lt_game_install_path(app_id);
    let game_path = game.path.ok_or("Игра не установлена")?;
    let backup_dir = fix_backup_dir(&steam, app_id);

    let manifest_path = backup_dir.join("_manifest.txt");
    if !manifest_path.exists() { return Err("Нет бэкапа для отката".into()); }

    let manifest = std::fs::read_to_string(&manifest_path).map_err(|e| e.to_string())?;
    let mut reverted = 0u32;
    let mut errors: Vec<String> = Vec::new();

    for line in manifest.lines() {
        let line = line.trim();
        if line.is_empty() { continue; }
        let rel = Path::new(line);
        if rel.is_absolute() || rel.components().any(|c| !matches!(c, std::path::Component::Normal(_))) {
            errors.push(format!("{line}: недопустимый путь"));
            continue;
        }
        let game_file = PathBuf::from(&game_path).join(rel);
        let backup_file = backup_dir.join(rel);
        let res = if backup_file.exists() {
            std::fs::copy(&backup_file, &game_file).map(|_| ())
        } else if game_file.exists() {
            std::fs::remove_file(&game_file)
        } else { continue };
        match res {
            Ok(()) => reverted += 1,
            Err(e) => errors.push(format!("{line}: {e}")),
        }
    }

    if !errors.is_empty() {
        return Err(format!("Откачено {reverted}, ошибки:\n{}", errors.join("\n")));
    }
    let _ = std::fs::remove_dir_all(&backup_dir);
    Ok(reverted)
}

#[tauri::command]
pub fn lt_has_fix_backup(app_id: u64) -> bool {
    let steam = match steam_path_from_registry() { Some(p) => p, None => return false };
    fix_backup_dir(&steam, app_id).join("_manifest.txt").exists()
}

fn variants_dir(steam: &str, app_id: u64) -> PathBuf {
    PathBuf::from(steam).join("config").join("stplug-in").join("variants").join(app_id.to_string())
}

#[derive(Serialize)]
pub struct LuaVariant {
    pub name: String,
    pub hash: String,
    pub modified: u64,
    pub depot_count: u32,
    pub dlc_count: u32,
    pub is_pinned: bool,
}

fn short_hash(content: &str) -> String {
    use std::collections::hash_map::DefaultHasher;
    use std::hash::{Hash, Hasher};
    let mut h = DefaultHasher::new();
    content.hash(&mut h);
    format!("{:08x}", h.finish() & 0xFFFFFFFF)
}

fn count_lua_stats(content: &str) -> (u32, u32, bool) {
    let mut depots = 0u32;
    let mut dlcs = 0u32;
    let mut pinned = false;
    let mut first = true;
    for line in content.lines() {
        let t = line.trim();
        if t.starts_with("--") { continue; }
        let lower = t.to_lowercase();
        if lower.contains("addappid") {
            if first { first = false; continue; }
            if t.contains('"') { depots += 1; } else { dlcs += 1; }
        }
        if lower.contains("setmanifestid") && !t.starts_with("--") {
            pinned = true;
        }
    }
    (depots, dlcs, pinned)
}

#[tauri::command]
pub fn lt_list_variants(app_id: u64) -> Result<Vec<LuaVariant>, String> {
    let steam = steam_path_from_registry().ok_or("Steam не найден")?;
    let dir = variants_dir(&steam, app_id);
    if !dir.exists() { return Ok(vec![]); }
    let mut result = vec![];
    for entry in std::fs::read_dir(&dir).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        let fname = entry.file_name().to_string_lossy().into_owned();
        if !fname.ends_with(".lua") { continue; }
        let name = fname.trim_end_matches(".lua").to_string();
        let content = std::fs::read_to_string(entry.path()).unwrap_or_default();
        let hash = short_hash(&content);
        let (dc, dlc, pinned) = count_lua_stats(&content);
        let modified = entry.metadata().ok()
            .and_then(|m| m.modified().ok())
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_secs()).unwrap_or(0);
        result.push(LuaVariant { name, hash, modified, depot_count: dc, dlc_count: dlc, is_pinned: pinned });
    }
    result.sort_by(|a, b| b.modified.cmp(&a.modified));
    Ok(result)
}

#[tauri::command]
pub fn lt_save_variant(app_id: u64, name: String) -> Result<(), String> {
    let steam = steam_path_from_registry().ok_or("Steam не найден")?;
    let lua_path = stplugin_dir(&steam).join(format!("{app_id}.lua"));
    if !lua_path.exists() { return Err("Lua-файл не найден".into()); }
    let dir = variants_dir(&steam, app_id);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let safe_name: String = name.chars().map(|c| if c.is_alphanumeric() || c == '-' || c == '_' { c } else { '_' }).collect();
    let dest = dir.join(format!("{safe_name}.lua"));
    std::fs::copy(&lua_path, &dest).map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub fn lt_load_variant(app_id: u64, name: String) -> Result<(), String> {
    let steam = steam_path_from_registry().ok_or("Steam не найден")?;
    let safe_name: String = name.chars().map(|c| if c.is_alphanumeric() || c == '-' || c == '_' { c } else { '_' }).collect();
    let variant_path = variants_dir(&steam, app_id).join(format!("{safe_name}.lua"));
    if !variant_path.exists() { return Err("Вариант не найден".into()); }
    let dest = stplugin_dir(&steam).join(format!("{app_id}.lua"));
    vault_capture(&steam, app_id, "before-variant");
    std::fs::copy(&variant_path, &dest).map_err(|e| e.to_string())?;
    stamp_now(&dest);
    Ok(())
}

#[tauri::command]
pub fn lt_delete_variant(app_id: u64, name: String) -> Result<(), String> {
    let steam = steam_path_from_registry().ok_or("Steam не найден")?;
    let safe_name: String = name.chars().map(|c| if c.is_alphanumeric() || c == '-' || c == '_' { c } else { '_' }).collect();
    let path = variants_dir(&steam, app_id).join(format!("{safe_name}.lua"));
    if path.exists() { std::fs::remove_file(&path).map_err(|e| e.to_string())?; }
    Ok(())
}

fn vault_dir(steam: &str, app_id: u64) -> PathBuf {
    PathBuf::from(steam).join("config").join("stplug-in").join("vault").join(app_id.to_string())
}

fn sha256_hex(data: &[u8]) -> String {
    use sha2::{Sha256, Digest};
    let hash = Sha256::digest(data);
    hash.iter().map(|b| format!("{b:02x}")).collect()
}

#[derive(Serialize, Deserialize, Clone)]
pub struct VaultEntry {
    pub hash: String,
    pub timestamp: u64,
    pub source: String,
    pub depot_count: u32,
    pub dlc_count: u32,
    pub is_pinned: bool,
}

fn vault_index_path(steam: &str, app_id: u64) -> PathBuf {
    vault_dir(steam, app_id).join("vault_index.json")
}

fn read_vault_index(steam: &str, app_id: u64) -> Vec<VaultEntry> {
    let p = vault_index_path(steam, app_id);
    std::fs::read_to_string(&p).ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

fn write_vault_index(steam: &str, app_id: u64, entries: &[VaultEntry]) -> Result<(), String> {
    let dir = vault_dir(steam, app_id);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let json = serde_json::to_string_pretty(entries).map_err(|e| e.to_string())?;
    std::fs::write(vault_index_path(steam, app_id), json).map_err(|e| e.to_string())
}

fn vault_capture(steam: &str, app_id: u64, source: &str) {
    let lua_path = stplugin_dir(steam).join(format!("{app_id}.lua"));
    let content = match std::fs::read(&lua_path) {
        Ok(c) => c,
        Err(_) => return,
    };
    let hash = sha256_hex(&content);
    let mut index = read_vault_index(steam, app_id);
    if index.iter().any(|e| e.hash == hash) { return; }
    let dir = vault_dir(steam, app_id);
    let _ = std::fs::create_dir_all(&dir);
    let dest = dir.join(format!("{hash}.lua"));
    let _ = std::fs::write(&dest, &content);
    let text = String::from_utf8_lossy(&content);
    let (dc, dlc, pinned) = count_lua_stats(&text);
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
    index.insert(0, VaultEntry { hash, timestamp: now, source: source.to_string(), depot_count: dc, dlc_count: dlc, is_pinned: pinned });
    if index.len() > 50 {
        let removed: Vec<_> = index.drain(50..).collect();
        for r in &removed {
            let _ = std::fs::remove_file(dir.join(format!("{}.lua", r.hash)));
        }
    }
    let _ = write_vault_index(steam, app_id, &index);
}

#[tauri::command]
pub fn lt_vault_history(app_id: u64) -> Result<Vec<VaultEntry>, String> {
    let steam = steam_path_from_registry().ok_or("Steam не найден")?;
    Ok(read_vault_index(&steam, app_id))
}

#[tauri::command]
pub fn lt_vault_restore(app_id: u64, hash: String) -> Result<(), String> {
    if hash.is_empty() || hash.len() > 64 || !hash.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err("Некорректный хэш версии".into());
    }
    let steam = steam_path_from_registry().ok_or("Steam не найден")?;
    let src = vault_dir(&steam, app_id).join(format!("{hash}.lua"));
    if !src.exists() { return Err("Файл версии не найден в хранилище".into()); }
    vault_capture(&steam, app_id, "before-restore");
    let dest = stplugin_dir(&steam).join(format!("{app_id}.lua"));
    std::fs::copy(&src, &dest).map_err(|e| e.to_string())?;
    stamp_now(&dest);
    Ok(())
}

#[tauri::command]
pub async fn lt_install_mode(mode: String) -> Result<String, String> {
    let steam = steam_path_from_registry().ok_or("Steam не найден")?;

    if !matches!(mode.as_str(), "bst" | "ost" | "ltsp" | "lumacore" | "custom") {
        return Err(format!("Неизвестный режим: {mode}"));
    }
    let was_running = stop_steam().await;

    let client = lt_client_builder()
        .timeout(std::time::Duration::from_secs(120))
        .build().map_err(|e| e.to_string())?;

    let res = match mode.as_str() {
        "bst" => install_bst(&client, &steam).await,
        "ost" => install_ost(&client, &steam).await,
        "ltsp" => install_ltsp(&client, &steam).await,
        "lumacore" => install_lumacore(&client, &steam).await,
        _ => {
            remove_unlocker_dlls(&steam);
            Ok("Custom режим установлен".into())
        }
    };
    if was_running { start_steam(&steam); }
    res
}

async fn stop_steam() -> bool {
    let running = tauri::async_runtime::spawn_blocking(is_steam_running).await.unwrap_or(false);
    if !running { return false; }
    let _ = tauri::async_runtime::spawn_blocking(|| {
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            std::process::Command::new("taskkill").args(["/F", "/IM", "steam.exe"]).creation_flags(0x0800_0000).output()
        }
        #[cfg(not(windows))]
        std::process::Command::new("taskkill").args(["/F", "/IM", "steam.exe"]).output()
    }).await;
    for _ in 0..20 {
        tokio::time::sleep(std::time::Duration::from_millis(250)).await;
        if !tauri::async_runtime::spawn_blocking(is_steam_running).await.unwrap_or(false) { break; }
    }
    true
}

fn start_steam(steam: &str) {
    let exe = PathBuf::from(steam).join("steam.exe");
    if !exe.exists() { return; }
    let mut cmd = std::process::Command::new(exe);
    if lt_config_get()["store_button"].as_bool().unwrap_or(false) { cmd.arg("-cef-enable-debugging"); }
    let _ = cmd.spawn();
}

async fn install_ltsp(client: &reqwest::Client, steam: &str) -> Result<String, String> {
    remove_unlocker_dlls(steam);
    let json: serde_json::Value = client.get("https://api.github.com/repos/madoiscool/LTSP/releases/latest")
        .header("User-Agent", "project-desktop").send().await.map_err(|e| e.to_string())?
        .json().await.map_err(|e| e.to_string())?;
    let assets = json["assets"].as_array().ok_or("Нет assets")?;
    let zip_asset = assets.iter()
        .find(|a| a["name"].as_str().map(|n| n.contains("Release") && n.ends_with(".zip")).unwrap_or(false))
        .or_else(|| assets.iter().find(|a| a["name"].as_str().map(|n| n.ends_with(".zip") && !n.contains("Debug")).unwrap_or(false)))
        .ok_or("Zip не найден")?;
    let dl_url = zip_asset["browser_download_url"].as_str().ok_or("Нет URL")?;
    let tag = json["tag_name"].as_str().unwrap_or("unknown");
    let bytes = gh_download(&client, dl_url).await?;
    let tmp = std::env::temp_dir().join("ltsp_release.zip");
    std::fs::write(&tmp, &bytes).map_err(|e| e.to_string())?;
    extract_unlocker_zip(&tmp, steam, "LTSP", tag)?;
    let _ = std::fs::remove_file(&tmp);
    Ok(format!("LTSP {tag} установлен"))
}

fn remove_unlocker_dlls(steam: &str) {
    if let Some(mf) = read_mode_manifest(steam) {
        if let Some(files) = mf["files"].as_array() {
            for v in files {
                if let Some(p) = v.as_str() { let _ = std::fs::remove_file(p); }
            }
        }
        let mp = PathBuf::from(steam).join("config").join("project-desktop").join("mode.json");
        let _ = std::fs::remove_file(&mp);
    }
    let steam_pb = PathBuf::from(steam);
    let sp = stplugin_dir(steam);
    let payloads = [steam_pb.join("BetterSteamTools.dll"), steam_pb.join("OpenSteamTool.dll")];
    let unlocker_evidence = payloads.iter().any(|p| p.exists())
        || sp.join("stplug-in.dll").exists()
        || sp.join("stplug-in64.dll").exists();
    for p in &payloads { if p.exists() { let _ = std::fs::remove_file(p); } }
    if unlocker_evidence {
        for name in ["dwmapi.dll", "xinput1_4.dll", "version.dll", "winmm.dll", "user32.dll"] {
            let p = steam_pb.join(name);
            if p.exists() && is_small_hijack_dll(&p) { let _ = std::fs::remove_file(&p); }
        }
    }
    for name in ["stplug-in.dll", "stplug-in64.dll"] {
        let p = sp.join(name);
        if p.exists() { let _ = std::fs::remove_file(&p); }
    }
    // LumaCore leftovers. These are created at runtime (by our LumaCore mode or by an
    // external LumaCore-based tool) and are not all tracked in mode.json, so purge them
    // by name on every switch — CloudRedirect refuses to deploy while any remain.
    for name in ["LumaCore.dll", "LumaCorePayload.dll", ".steamidra_gl_cleaned"] {
        let p = steam_pb.join(name);
        if p.exists() { let _ = std::fs::remove_file(&p); }
    }
    let lumacore_dir = steam_pb.join("lumacore");
    if lumacore_dir.is_dir() { let _ = std::fs::remove_dir_all(&lumacore_dir); }
    let override_lua = sp.join("00_LetUpdate_override.lua");
    if override_lua.exists() { let _ = std::fs::remove_file(&override_lua); }
}

#[tauri::command]
pub async fn lt_uninstall_mode() -> Result<(), String> {
    let steam = steam_path_from_registry().ok_or("Steam не найден")?;
    let was_running = stop_steam().await;
    remove_unlocker_dlls(&steam);
    if was_running { start_steam(&steam); }
    Ok(())
}

async fn install_bst(client: &reqwest::Client, steam: &str) -> Result<String, String> {
    remove_unlocker_dlls(steam);
    let release_url = "https://api.github.com/repos/madoiscool/BetterSteamTools/releases/latest";
    let resp = client.get(release_url)
        .header("User-Agent", "project-desktop")
        .send().await.map_err(|e| e.to_string())?;
    if !resp.status().is_success() { return Err(format!("GitHub API: {}", resp.status())); }
    let json: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;
    let assets = json["assets"].as_array().ok_or("Нет assets в релизе")?;
    let zip_asset = assets.iter()
        .find(|a| a["name"].as_str().map(|n| n.contains("Release") && n.ends_with(".zip")).unwrap_or(false))
        .or_else(|| assets.iter().find(|a| a["name"].as_str().map(|n| n.ends_with(".zip") && !n.contains("Debug")).unwrap_or(false)))
        .ok_or("Zip не найден в релизе")?;
    let dl_url = zip_asset["browser_download_url"].as_str().ok_or("Нет URL")?;
    let tag = json["tag_name"].as_str().unwrap_or("unknown");

    let bytes = gh_download(&client, dl_url).await?;

    let tmp = std::env::temp_dir().join("bst_release.zip");
    std::fs::write(&tmp, &bytes).map_err(|e| e.to_string())?;

    extract_unlocker_zip(&tmp, steam, "BetterSteamTools", tag)?;
    let _ = std::fs::remove_file(&tmp);
    Ok(format!("BetterSteamTools {tag} установлен"))
}

fn extract_unlocker_zip(zip_path: &Path, steam: &str, mode_name: &str, version: &str) -> Result<(), String> {
    let file = std::fs::File::open(zip_path).map_err(|e| e.to_string())?;
    let mut archive = zip::ZipArchive::new(file).map_err(|e| e.to_string())?;
    let steam_pb = PathBuf::from(steam);

    let mut dlls: Vec<(String, Vec<u8>)> = Vec::new();
    for i in 0..archive.len() {
        let mut entry = match archive.by_index(i) { Ok(e) => e, Err(_) => continue };
        if entry.is_dir() { continue; }
        let name = entry.name().replace('\\', "/");
        let fname = match Path::new(&name).file_name() { Some(f) => f.to_string_lossy().into_owned(), None => continue };
        if !fname.to_lowercase().ends_with(".dll") { continue; }
        let mut buf = Vec::new();
        if std::io::Read::read_to_end(&mut entry, &mut buf).is_err() { continue; }
        dlls.push((fname, buf));
    }
    if dlls.is_empty() { return Err("В архиве нет .dll".into()); }

    let mut installed_files: Vec<String> = Vec::new();

    let sp_dir = stplugin_dir(steam);
    let _ = std::fs::create_dir_all(&sp_dir);
    for (name, data) in &dlls {
        if name.to_lowercase().starts_with("stplug-in") {
            let dest = sp_dir.join(name);
            std::fs::write(&dest, data).map_err(|e| e.to_string())?;
            installed_files.push(dest.to_string_lossy().into_owned());
        }
    }

    for (name, data) in &dlls {
        if name.to_lowercase().starts_with("stplug-in") { continue; }
        let dest = steam_pb.join(name);
        std::fs::write(&dest, data).map_err(|e| format!("{name}: {e}"))?;
        installed_files.push(dest.to_string_lossy().into_owned());
    }

    let manifest_dir = steam_pb.join("config").join("project-desktop");
    let _ = std::fs::create_dir_all(&manifest_dir);
    let manifest = serde_json::json!({
        "mode": mode_name,
        "version": version,
        "installed_at": std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0),
        "files": installed_files,
    });
    std::fs::write(manifest_dir.join("mode.json"), serde_json::to_string_pretty(&manifest).unwrap_or_default())
        .map_err(|e| e.to_string())?;
    Ok(())
}

fn read_mode_manifest(steam: &str) -> Option<serde_json::Value> {
    let p = PathBuf::from(steam).join("config").join("project-desktop").join("mode.json");
    let text = std::fs::read_to_string(&p).ok()?;
    serde_json::from_str(&text).ok()
}

async fn install_ost(client: &reqwest::Client, steam: &str) -> Result<String, String> {
    remove_unlocker_dlls(steam);
    let release_url = "https://api.github.com/repos/madoiscool/OST-Nightly/releases/latest";
    let resp = client.get(release_url)
        .header("User-Agent", "project-desktop")
        .send().await.map_err(|e| e.to_string())?;
    if !resp.status().is_success() { return Err(format!("GitHub API: {}", resp.status())); }
    let json: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;
    let assets = json["assets"].as_array().ok_or("Нет assets")?;
    let zip_asset = assets.iter()
        .find(|a| a["name"].as_str().map(|n| n.contains("Release") && n.ends_with(".zip")).unwrap_or(false))
        .or_else(|| assets.iter().find(|a| a["name"].as_str().map(|n| n.ends_with(".zip")).unwrap_or(false)))
        .ok_or("Zip не найден")?;
    let dl_url = zip_asset["browser_download_url"].as_str().ok_or("Нет URL")?;
    let tag = json["tag_name"].as_str().unwrap_or("unknown");

    let bytes = gh_download(&client, dl_url).await?;

    let tmp = std::env::temp_dir().join("ost_release.zip");
    std::fs::write(&tmp, &bytes).map_err(|e| e.to_string())?;
    extract_unlocker_zip(&tmp, steam, "stplug-in", tag)?;
    let _ = std::fs::remove_file(&tmp);
    Ok(format!("OpenSteamTool (Nightly) {tag} установлен"))
}

async fn install_lumacore(client: &reqwest::Client, steam: &str) -> Result<String, String> {
    remove_unlocker_dlls(steam);
    let steam_pb = PathBuf::from(steam);
    for name in ["GreenLuma_2024_x86.dll", "GreenLuma_2024_x64.dll", "AchievementUnlocker_x86.dll", "AchievementUnlocker_x64.dll", "User32.dll"] {
        let p = steam_pb.join(name);
        if p.exists() { let _ = std::fs::remove_file(&p); }
    }
    let applist = steam_pb.join("AppList");
    if applist.is_dir() { let _ = std::fs::remove_dir_all(&applist); }

    let resp = client.get("https://api.github.com/repos/KoriaPolis/LumaCore/releases/latest")
        .header("User-Agent", "project-desktop").send().await.map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        return Err(format!("GitHub HTTP {}", resp.status().as_u16()));
    }
    let json: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;
    let assets = json["assets"].as_array().ok_or("Нет assets")?;
    let tag = json["tag_name"].as_str().unwrap_or("unknown");

    let mut installed_files: Vec<String> = Vec::new();
    for asset in assets {
        let raw_name = asset["name"].as_str().unwrap_or("");
        let Some(fname) = Path::new(raw_name).file_name().and_then(|n| n.to_str()) else { continue };
        if fname != raw_name || fname.contains("..") || !fname.to_ascii_lowercase().ends_with(".dll") { continue; }
        let dl_url = asset["browser_download_url"].as_str().ok_or("Нет URL")?;
        let bytes = gh_download(client, dl_url).await?;
        let dest = steam_pb.join(fname);
        std::fs::write(&dest, &bytes).map_err(|e| format!("{fname}: {e}"))?;
        installed_files.push(dest.to_string_lossy().into_owned());
    }
    if installed_files.is_empty() { return Err("В релизе не найдено DLL-файлов".into()); }

    let manifest_dir = steam_pb.join("config").join("project-desktop");
    let _ = std::fs::create_dir_all(&manifest_dir);
    let manifest = serde_json::json!({
        "mode": "LumaCore",
        "version": tag,
        "installed_at": std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0),
        "files": installed_files,
    });
    std::fs::write(manifest_dir.join("mode.json"), serde_json::to_string_pretty(&manifest).unwrap_or_default())
        .map_err(|e| e.to_string())?;
    Ok(format!("LumaCore {tag} установлен"))
}

#[derive(Serialize)]
pub struct CloudRedirectState {
    pub supported: bool,
    pub enabled: bool,
    pub installed: bool,
    // CloudRedirect.dll is actually present (not just the BST/OST payload).
    pub dll_deployed: bool,
    // A blocker that prevents CloudRedirect from working: "lumacore" (leftover
    // LumaCore/SteaMidra files Steam refuses to deploy alongside) or "no_bst"
    // (no BetterSteamTools/OpenSteamTool loader). None when all is in order.
    pub conflict: Option<String>,
}

#[tauri::command]
pub fn lt_cloud_redirect_state() -> CloudRedirectState {
    let steam = match steam_path_from_registry() {
        Some(p) => p,
        None => return CloudRedirectState { supported: false, enabled: false, installed: false, dll_deployed: false, conflict: None },
    };
    let root = PathBuf::from(&steam);
    let toml_path = root.join("opensteamtool.toml");
    // CloudRedirect.exe deploys the payload as "cloud_redirect.dll" (lowercase) into
    // the Steam root; accept the CamelCase name too in case a build changes it.
    let dll_deployed = root.join("cloud_redirect.dll").exists() || root.join("CloudRedirect.dll").exists();
    let installed = dll_deployed;
    let mut enabled = false;
    if toml_path.exists() {
        if let Ok(content) = std::fs::read_to_string(&toml_path) {
            enabled = content.lines()
                .take_while(|l| !l.trim_start().starts_with('['))
                .any(|l| is_toml_key(l, "cloud_redirect")
                    && l.split('=').nth(1).map(|v| v.split('#').next().unwrap_or("").trim() == "true").unwrap_or(false));
        }
    }
    let supported = ["BetterSteamTools.dll", "OpenSteamTool.dll", "dwmapi.dll"].iter().any(|n| root.join(n).exists());
    let lumacore_present = root.join("LumaCore.dll").exists()
        || root.join("lumacore").is_dir()
        || root.join(".steamidra_gl_cleaned").exists();
    let conflict = if lumacore_present { Some("lumacore".into()) }
        else if !supported { Some("no_bst".into()) }
        else { None };
    CloudRedirectState { supported, enabled, installed, dll_deployed, conflict }
}

#[tauri::command]
pub fn lt_cloud_redirect_toggle(enable: bool) -> Result<(), String> {
    let steam = steam_path_from_registry().ok_or("Steam не найден")?;
    let toml_path = PathBuf::from(&steam).join("opensteamtool.toml");
    let content = std::fs::read_to_string(&toml_path).unwrap_or_default();
    std::fs::write(&toml_path, set_top_level_bool(&content, "cloud_redirect", enable))
        .map_err(|e| e.to_string())
}

fn is_toml_key(line: &str, key: &str) -> bool {
    line.trim_start().strip_prefix(key)
        .map(|rest| match rest.chars().next() {
            None | Some('=') | Some(' ') | Some('\t') => rest.contains('='),
            _ => false,
        })
        .unwrap_or(false)
}

fn set_top_level_bool(content: &str, key: &str, value: bool) -> String {
    let eol = if content.contains("\r\n") { "\r\n" } else { "\n" };
    let mut lines: Vec<String> = content.lines().map(String::from).collect();
    let top_end = lines.iter().position(|l| l.trim_start().starts_with('[')).unwrap_or(lines.len());
    let assign = format!("{key} = {value}");
    if let Some(i) = lines[..top_end].iter().position(|l| is_toml_key(l, key)) {
        lines[i] = assign;
    } else {
        lines.insert(top_end, assign);
    }
    let mut out = lines.join(eol);
    out.push_str(eol);
    out
}

#[tauri::command]
pub fn lt_ost_config_read() -> Result<String, String> {
    let steam = steam_path_from_registry().ok_or("Steam не найден")?;
    let toml_path = PathBuf::from(&steam).join("opensteamtool.toml");
    if !toml_path.exists() {
        return Ok(String::new());
    }
    std::fs::read_to_string(&toml_path).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn lt_ost_config_write(content: String) -> Result<(), String> {
    let steam = steam_path_from_registry().ok_or("Steam не найден")?;
    let toml_path = PathBuf::from(&steam).join("opensteamtool.toml");
    std::fs::write(&toml_path, content.as_bytes()).map_err(|e| e.to_string())
}

#[derive(Serialize)]
pub struct ModeVersionInfo {
    pub mode: String,
    pub latest_tag: Option<String>,
    pub download_url: Option<String>,
}

#[tauri::command]
pub async fn lt_check_mode_update(mode: String) -> Result<ModeVersionInfo, String> {
    let client = lt_client_builder()
        .timeout(std::time::Duration::from_secs(15))
        .build().map_err(|e| e.to_string())?;
    if mode == "bst" {
        let toml_url = "https://raw.githubusercontent.com/madoiscool/BetterSteamTools/refs/heads/updates/opensteamtool/latest.toml";
        let text = client.get(toml_url).header("User-Agent", "project-desktop")
            .send().await.map_err(|e| e.to_string())?
            .text().await.map_err(|e| e.to_string())?;
        let mut tag = None;
        let mut dl = None;
        for line in text.lines() {
            let t = line.trim();
            if let Some(v) = t.strip_prefix("version") {
                if let Some(val) = v.split('=').nth(1) { tag = Some(val.trim().trim_matches('"').to_string()); }
            } else if let Some(v) = t.strip_prefix("url") {
                if let Some(val) = v.split('=').nth(1) { dl = Some(val.trim().trim_matches('"').to_string()); }
            }
        }
        return Ok(ModeVersionInfo { mode, latest_tag: tag, download_url: dl });
    }
    let repo = match mode.as_str() {
        "ost" => "madoiscool/OST-Nightly",
        "ltsp" => "madoiscool/LTSP",
        "lumacore" => "KoriaPolis/LumaCore",
        _ => return Err("Неизвестный режим".into()),
    };
    let url = format!("https://api.github.com/repos/{repo}/releases/latest");
    let resp = client.get(&url)
        .header("User-Agent", "project-desktop")
        .send().await.map_err(|e| e.to_string())?;
    if !resp.status().is_success() { return Ok(ModeVersionInfo { mode, latest_tag: None, download_url: None }); }
    let json: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;
    let tag = json["tag_name"].as_str().map(|s| s.to_string());
    let dl = json["assets"].as_array().and_then(|a| a.iter()
        .find(|x| x["name"].as_str().map(|n| n.ends_with(".zip")).unwrap_or(false))
        .and_then(|x| x["browser_download_url"].as_str().map(|s| s.to_string())));
    Ok(ModeVersionInfo { mode, latest_tag: tag, download_url: dl })
}

const LUA_CACHE_API: &str = concat!(env!("SERVER_ORIGIN"), "/api/lua-cache");
const LUA_CACHE_MAX_BYTES: u64 = 300 * 1024 * 1024;

fn lua_cache_headers(headers: &std::collections::HashMap<String, String>) -> reqwest::header::HeaderMap {
    let mut map = reqwest::header::HeaderMap::new();
    for (k, v) in headers {
        if !k.to_ascii_lowercase().starts_with("x-") { continue; }
        if let (Ok(name), Ok(value)) = (reqwest::header::HeaderName::from_bytes(k.as_bytes()), reqwest::header::HeaderValue::from_str(v)) {
            map.insert(name, value);
        }
    }
    map
}

#[tauri::command]
pub async fn lt_cache_get(key: String, headers: std::collections::HashMap<String, String>, dest_dir: String) -> Result<Option<String>, String> {
    let client = reqwest::Client::builder().timeout(std::time::Duration::from_secs(600)).build().map_err(|e| e.to_string())?;
    let resp = match client.get(format!("{LUA_CACHE_API}/file")).query(&[("key", &key)]).headers(lua_cache_headers(&headers)).send().await {
        Ok(r) if r.status().is_success() => r,
        _ => return Ok(None),
    };
    let want = resp.headers().get("x-lua-cache-sha256").and_then(|v| v.to_str().ok()).unwrap_or("").to_string();
    let Some(filename) = resp.headers().get("content-disposition").and_then(|v| v.to_str().ok()).and_then(content_disposition_filename) else { return Ok(None) };
    let Ok(bytes) = resp.bytes().await else { return Ok(None) };
    if want.is_empty() || sha256_hex(&bytes) != want { return Ok(None); }
    std::fs::create_dir_all(&dest_dir).map_err(|e| e.to_string())?;
    let dest = PathBuf::from(&dest_dir).join(&filename);
    std::fs::write(&dest, &bytes).map_err(|e| e.to_string())?;
    Ok(Some(dest.to_string_lossy().into_owned()))
}

#[tauri::command]
pub async fn lt_cache_put(key: String, label: String, path: String, headers: std::collections::HashMap<String, String>) -> Result<bool, String> {
    let meta = std::fs::metadata(&path).map_err(|e| e.to_string())?;
    if meta.len() == 0 || meta.len() > LUA_CACHE_MAX_BYTES { return Ok(false); }
    let read_path = path.clone();
    let bytes = tauri::async_runtime::spawn_blocking(move || std::fs::read(read_path)).await
        .map_err(|e| e.to_string())?.map_err(|e| e.to_string())?;
    let sha = sha256_hex(&bytes);
    let hdrs = lua_cache_headers(&headers);
    let client = reqwest::Client::builder().timeout(std::time::Duration::from_secs(1800)).build().map_err(|e| e.to_string())?;
    let touch: serde_json::Value = client.post(format!("{LUA_CACHE_API}/touch")).headers(hdrs.clone())
        .json(&serde_json::json!({ "key": key, "sha256": sha }))
        .send().await.map_err(|e| e.to_string())?
        .error_for_status().map_err(|e| e.to_string())?
        .json().await.map_err(|e| e.to_string())?;
    if !touch["need_file"].as_bool().unwrap_or(false) { return Ok(touch["stored"].as_bool().unwrap_or(false)); }
    let name = Path::new(&path).file_name().and_then(|n| n.to_str()).unwrap_or("file.zip").to_string();
    let form = reqwest::multipart::Form::new()
        .text("key", key)
        .text("label", label)
        .part("file", reqwest::multipart::Part::bytes(bytes).file_name(name));
    let resp = client.post(format!("{LUA_CACHE_API}/file")).headers(hdrs).multipart(form).send().await.map_err(|e| e.to_string())?;
    if !resp.status().is_success() { return Err(format!("HTTP {}", resp.status().as_u16())); }
    let j: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;
    Ok(j["stored"].as_bool().unwrap_or(false))
}

#[derive(Deserialize)]
struct ApiError {
    error: Option<String>,
}

static DL_CANCELS: std::sync::Mutex<Option<std::collections::HashMap<String, std::sync::Arc<std::sync::atomic::AtomicBool>>>> = std::sync::Mutex::new(None);

#[tauri::command]
pub fn lt_download_cancel(url: String) -> bool {
    let guard = DL_CANCELS.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(flag) = guard.as_ref().and_then(|m| m.get(&url)) {
        flag.store(true, std::sync::atomic::Ordering::Relaxed);
        return true;
    }
    false
}

#[tauri::command]
pub async fn lt_download(
    app: tauri::AppHandle,
    url: String,
    token: String,
    dest_dir: String,
) -> Result<String, String> {
    let cancel_flag = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
    {
        let mut guard = DL_CANCELS.lock().unwrap_or_else(|e| e.into_inner());
        guard.get_or_insert_with(std::collections::HashMap::new).insert(url.clone(), cancel_flag.clone());
    }
    let res = lt_download_inner(&app, &url, &token, &dest_dir, &cancel_flag).await;
    if let Ok(mut guard) = DL_CANCELS.lock() {
        if let Some(m) = guard.as_mut() { m.remove(&url); }
    }
    res
}

async fn lt_download_inner(
    app: &tauri::AppHandle,
    url: &str,
    token: &str,
    dest_dir: &str,
    cancel_flag: &std::sync::atomic::AtomicBool,
) -> Result<String, String> {
    let client = lt_client_builder()
        .timeout(std::time::Duration::from_secs(300))
        .build()
        .map_err(|e| e.to_string())?;

    let resp = client
        .get(url)
        .header("Authorization", format!("Bearer {token}"))
        .send()
        .await
        .map_err(|e| e.to_string())?;

    if !resp.status().is_success() {
        let status = resp.status().as_u16();
        let body = resp.text().await.unwrap_or_default();
        let msg = serde_json::from_str::<ApiError>(&body)
            .ok()
            .and_then(|e| e.error)
            .unwrap_or_else(|| format!("HTTP {status}"));
        return Err(msg);
    }

    let filename = resp
        .headers()
        .get("content-disposition")
        .and_then(|v| v.to_str().ok())
        .and_then(content_disposition_filename)
        .unwrap_or_else(|| {
            let ts = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0);
            format!("download_{ts}.zip")
        });

    let total = resp.content_length().unwrap_or(0);
    let dest = PathBuf::from(dest_dir).join(&filename);
    std::fs::create_dir_all(dest_dir).map_err(|e| e.to_string())?;

    let mut file = std::fs::File::create(&dest).map_err(|e| e.to_string())?;
    let mut downloaded: u64 = 0;
    let started = std::time::Instant::now();
    let mut stream = resp.bytes_stream();
    use futures_util::StreamExt;
    while let Some(chunk) = stream.next().await {
        if cancel_flag.load(std::sync::atomic::Ordering::Relaxed) {
            drop(file);
            let _ = std::fs::remove_file(&dest);
            return Err("Отменено".into());
        }
        let chunk = chunk.map_err(|e| e.to_string())?;
        std::io::Write::write_all(&mut file, &chunk).map_err(|e| e.to_string())?;
        downloaded += chunk.len() as u64;
        let pct = if total > 0 { (downloaded * 100 / total).min(100) } else { 0 };
        let secs = started.elapsed().as_secs_f64().max(0.05);
        let speed = (downloaded as f64 / secs) as u64;
        let _ = app.emit("lt-download-progress", serde_json::json!({
            "url": url, "downloaded": downloaded, "total": total, "percent": pct, "speed": speed
        }));
    }

    Ok(dest.to_string_lossy().into_owned())
}

fn content_disposition_filename(header: &str) -> Option<String> {
    let mut plain = None;
    let mut ext = None;
    for part in header.split(';') {
        let part = part.trim();
        if let Some(v) = part.strip_prefix("filename*=") {
            let v = v.trim_matches('"');
            let enc = v.splitn(3, '\'').nth(2).unwrap_or(v);
            ext = Some(percent_decode(enc));
        } else if let Some(v) = part.strip_prefix("filename=") {
            plain = Some(v.trim_matches('"').to_string());
        }
    }
    let raw = ext.or(plain)?;
    let base = raw.rsplit(['/', '\\']).next().unwrap_or("").trim();
    let clean: String = base.chars()
        .filter(|c| !matches!(c, ':' | '*' | '?' | '"' | '<' | '>' | '|') && !c.is_control())
        .collect();
    let clean = clean.trim_matches('.').trim().to_string();
    (!clean.is_empty()).then_some(clean)
}

fn percent_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' && i + 2 < b.len() + 1 && i + 3 <= b.len() {
            if let Some(v) = s.get(i + 1..i + 3).and_then(|h| u8::from_str_radix(h, 16).ok()) {
                out.push(v);
                i += 3;
                continue;
            }
        }
        out.push(b[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn dirs_cache_dir() -> PathBuf {
    let base = std::env::var("LOCALAPPDATA").unwrap_or_else(|_| std::env::temp_dir().to_string_lossy().into_owned());
    PathBuf::from(base).join("project-desktop").join("lt_cache")
}

#[tauri::command]
pub async fn lt_hardware_appids() -> Result<Vec<u64>, String> {
    let cache_dir = dirs_cache_dir();
    let cache_file = cache_dir.join("hardware_appid.json");
    let max_age = std::time::Duration::from_secs(86400);
    if let Ok(meta) = std::fs::metadata(&cache_file) {
        if let Ok(mtime) = meta.modified() {
            if mtime.elapsed().map(|e| e < max_age).unwrap_or(false) {
                if let Ok(text) = std::fs::read_to_string(&cache_file) {
                    if let Ok(v) = serde_json::from_str::<Vec<u64>>(&text) { return Ok(v); }
                }
            }
        }
    }
    let client = lt_client_builder().timeout(std::time::Duration::from_secs(20))
        .build().map_err(|e| e.to_string())?;
    let text = client.get("https://raw.githubusercontent.com/jsnli/steamappidlist/master/data/hardware_appid.json")
        .header("User-Agent", "project-desktop").send().await.map_err(|e| e.to_string())?
        .text().await.map_err(|e| e.to_string())?;
    let v: Vec<serde_json::Value> = serde_json::from_str(&text).map_err(|e| e.to_string())?;
    let ids: Vec<u64> = v.iter().filter_map(|x| x.get("appid").and_then(|a| a.as_u64()).or_else(|| x.as_u64())).collect();
    let _ = std::fs::create_dir_all(&cache_dir);
    let _ = std::fs::write(&cache_file, serde_json::to_string(&ids).unwrap_or_default());
    Ok(ids)
}

fn applist_file() -> PathBuf { dirs_cache_dir().join("steam-applist.json") }

async fn refresh_applist() -> Result<bool, String> {
    let cache_dir = dirs_cache_dir();
    let cache_file = applist_file();
    let max_age = std::time::Duration::from_secs(86400 * 3);
    let fresh = std::fs::metadata(&cache_file).ok()
        .and_then(|m| m.modified().ok())
        .and_then(|t| t.elapsed().ok())
        .is_some_and(|e| e < max_age);
    if fresh { return Ok(false); }
    let client = lt_client_builder().timeout(std::time::Duration::from_secs(60))
        .build().map_err(|e| e.to_string())?;
    let mut text: Option<String> = None;
    if let Ok(r) = client.get("https://applist.morrenus.xyz/")
        .header("User-Agent", "project-desktop").send().await {
        if r.status().is_success() { text = r.text().await.ok(); }
    }
    if text.is_none() {
        let r = client.get("https://api.steampowered.com/ISteamApps/GetAppList/v2/")
            .header("User-Agent", "project-desktop").send().await
            .map_err(|e| e.to_string())?;
        if r.status().is_success() {
            text = r.text().await.ok();
        }
    }
    let out = text.ok_or("Не удалось загрузить applist")?;
    if serde_json::from_str::<serde_json::Value>(&out).is_err() {
        return Err("Сервер вернул некорректный JSON для applist".into());
    }
    let _ = std::fs::create_dir_all(&cache_dir);
    let tmp = cache_file.with_extension("json.tmp");
    if std::fs::write(&tmp, &out).is_ok() {
        let _ = std::fs::remove_file(&cache_file);
        let _ = std::fs::rename(&tmp, &cache_file);
    }
    Ok(true)
}

struct DohResolver;

async fn doh_lookup(host: &str) -> Result<Vec<std::net::IpAddr>, String> {
    let client = reqwest::Client::builder().timeout(std::time::Duration::from_secs(8)).build().map_err(|e| e.to_string())?;
    let json: serde_json::Value = client.get("https://1.1.1.1/dns-query")
        .query(&[("name", host), ("type", "A")])
        .header("accept", "application/dns-json")
        .send().await.map_err(|e| e.to_string())?
        .json().await.map_err(|e| e.to_string())?;
    let ips: Vec<std::net::IpAddr> = json["Answer"].as_array().map(|a| a.iter()
        .filter_map(|x| x["data"].as_str().and_then(|s| s.parse().ok())).collect()).unwrap_or_default();
    if ips.is_empty() { Err("DoH: пустой ответ".into()) } else { Ok(ips) }
}

impl reqwest::dns::Resolve for DohResolver {
    fn resolve(&self, name: reqwest::dns::Name) -> reqwest::dns::Resolving {
        let host = name.as_str().to_string();
        Box::pin(async move {
            let addrs: Vec<std::net::SocketAddr> = match doh_lookup(&host).await {
                Ok(ips) => ips.into_iter().map(|ip| std::net::SocketAddr::new(ip, 0)).collect(),
                Err(_) => tokio::net::lookup_host((host.as_str(), 0)).await?.collect(),
            };
            let it: reqwest::dns::Addrs = Box::new(addrs.into_iter());
            Ok(it)
        })
    }
}

fn lt_client_builder() -> reqwest::ClientBuilder {
    let b = reqwest::Client::builder()
        .user_agent("project-desktop")
        .pool_idle_timeout(std::time::Duration::from_secs(90))
        .pool_max_idle_per_host(8)
        .tcp_keepalive(std::time::Duration::from_secs(30));
    if lt_config_get()["use_doh"].as_bool().unwrap_or(false) {
        b.dns_resolver(std::sync::Arc::new(DohResolver))
    } else { b }
}

#[tauri::command]
pub async fn lt_doh_resolve(host: String) -> Result<Vec<String>, String> {
    let client = reqwest::Client::builder().timeout(std::time::Duration::from_secs(10))
        .build().map_err(|e| e.to_string())?;
    let host = host.trim().trim_end_matches('.');
    if host.is_empty() || host.len() > 253
        || !host.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '.') {
        return Err("Некорректное имя хоста".into());
    }
    let json: serde_json::Value = client.get("https://1.1.1.1/dns-query")
        .query(&[("name", host), ("type", "A")])
        .header("accept", "application/dns-json")
        .send().await.map_err(|e| e.to_string())?
        .json().await.map_err(|e| e.to_string())?;
    let ips: Vec<String> = json["Answer"].as_array().map(|a| a.iter()
        .filter_map(|x| x["data"].as_str().map(|s| s.to_string())).collect()).unwrap_or_default();
    Ok(ips)
}

#[derive(Serialize)]
pub struct DdmInfo {
    pub installed: bool,
    pub exe_path: Option<String>,
    pub latest_tag: Option<String>,
    pub download_url: Option<String>,
}

fn ddm_dir() -> PathBuf {
    let base = std::env::var("LOCALAPPDATA").unwrap_or_else(|_| std::env::temp_dir().to_string_lossy().into_owned());
    PathBuf::from(base).join("project-desktop").join("DepotDownloaderMod")
}

#[tauri::command]
pub async fn lt_depot_downloader_info() -> Result<DdmInfo, String> {
    let dir = ddm_dir();
    let exe = dir.join("DepotDownloaderMod.exe");
    let installed = exe.exists();
    let client = lt_client_builder().timeout(std::time::Duration::from_secs(15))
        .build().map_err(|e| e.to_string())?;
    let json: serde_json::Value = client.get("https://api.github.com/repos/mendy-tools/DepotDownloaderMod/releases/latest")
        .header("User-Agent", "project-desktop").send().await.map_err(|e| e.to_string())?
        .json().await.map_err(|e| e.to_string())?;
    let tag = json["tag_name"].as_str().map(String::from);
    let dl = json["assets"].as_array().and_then(|a| a.iter()
        .find(|x| x["name"].as_str().map(|n| n.ends_with(".zip") && n.to_lowercase().contains("win")).unwrap_or(false))
        .or_else(|| a.iter().find(|x| x["name"].as_str().map(|n| n.ends_with(".zip")).unwrap_or(false)))
        .and_then(|x| x["browser_download_url"].as_str().map(String::from)));
    Ok(DdmInfo { installed, exe_path: installed.then(|| exe.to_string_lossy().into_owned()), latest_tag: tag, download_url: dl })
}

#[tauri::command]
pub async fn lt_depot_downloader_install() -> Result<String, String> {
    let info = lt_depot_downloader_info().await?;
    let url = info.download_url.ok_or("Нет URL для скачивания")?;
    let dir = ddm_dir();
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let client = lt_client_builder().timeout(std::time::Duration::from_secs(300))
        .build().map_err(|e| e.to_string())?;
    let bytes = gh_download(&client, &url).await?;
    let tmp = std::env::temp_dir().join("ddm.zip");
    std::fs::write(&tmp, &bytes).map_err(|e| e.to_string())?;
    let file = std::fs::File::open(&tmp).map_err(|e| e.to_string())?;
    let mut archive = zip::ZipArchive::new(file).map_err(|e| e.to_string())?;
    for i in 0..archive.len() {
        let mut entry = match archive.by_index(i) { Ok(e) => e, Err(_) => continue };
        if entry.is_dir() { continue; }
        let Some((rel, _)) = zip_entry_dest(Path::new(""), &entry) else { continue };
        let Some(fname) = rel.file_name() else { continue };
        let dest = dir.join(fname);
        extract_entry(&mut entry, &dest)?;
    }
    let _ = std::fs::remove_file(&tmp);
    Ok(dir.to_string_lossy().into_owned())
}

#[tauri::command]
pub async fn lt_depot_downloader_run(app_id: u64, depot_id: u64) -> Result<String, String> {
    let exe = ddm_dir().join("DepotDownloaderMod.exe");
    if !exe.exists() { return Err("DepotDownloaderMod не установлен".into()); }
    let mut args = vec!["-app".to_string(), app_id.to_string(), "-depot".to_string(), depot_id.to_string()];
    if let Some(steam) = steam_path_from_registry() {
        if let Ok(lua) = std::fs::read_to_string(stplugin_dir(&steam).join(format!("{app_id}.lua"))) {
            if let Some(key) = depot_key_from_lua(&lua, depot_id) {
                let keys = ddm_dir().join(format!("keys_{depot_id}.txt"));
                if std::fs::write(&keys, format!("{depot_id};{key}\n")).is_ok() {
                    args.push("-depotkeys".into());
                    args.push(keys.to_string_lossy().into_owned());
                }
            }
        }
        if let Ok(rd) = std::fs::read_dir(depotcache_dir(&steam)) {
            let prefix = format!("{depot_id}_");
            let newest = rd.flatten()
                .filter(|e| {
                    let n = e.file_name().to_string_lossy().into_owned();
                    n.starts_with(&prefix) && n.ends_with(".manifest")
                })
                .max_by_key(|e| e.metadata().and_then(|m| m.modified()).ok());
            if let Some(m) = newest {
                let name = m.file_name().to_string_lossy().into_owned();
                if let Some(mid) = name.trim_end_matches(".manifest").split('_').nth(1) {
                    args.push("-manifest".into());
                    args.push(mid.to_string());
                    args.push("-manifestfile".into());
                    args.push(m.path().to_string_lossy().into_owned());
                }
            }
        }
    }
    let out = tauri::async_runtime::spawn_blocking(move || {
        let mut cmd = std::process::Command::new(&exe);
        cmd.args(&args);
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x0800_0000);
        }
        cmd.output()
    })
        .await.map_err(|e| e.to_string())?.map_err(|e| e.to_string())?;
    let stdout = String::from_utf8_lossy(&out.stdout).into_owned();
    let stderr = String::from_utf8_lossy(&out.stderr).into_owned();
    if !out.status.success() { return Err(format!("{stdout}\n{stderr}")); }
    Ok(stdout)
}

const GH_MIRRORS: &[&str] = &["https://lua.tools/api/gh/", "https://ghfast.top/", "https://ghproxy.net/", "https://gh.ddlc.top/"];

async fn gh_release_sha256(client: &reqwest::Client, url: &str) -> Option<String> {
    let parsed = reqwest::Url::parse(url).ok()?;
    if parsed.host_str() != Some("github.com") { return None; }
    let segs: Vec<&str> = parsed.path_segments()?.collect();
    let (owner, repo, release, name) = match segs.as_slice() {
        [o, r, "releases", "latest", "download", n] => (*o, *r, "latest".to_string(), *n),
        [o, r, "releases", "download", tag, n] => (*o, *r, format!("tags/{tag}"), *n),
        _ => return None,
    };
    let json: serde_json::Value = client.get(format!("https://api.github.com/repos/{owner}/{repo}/releases/{release}"))
        .header("User-Agent", "project-desktop").send().await.ok()?
        .json().await.ok()?;
    json["assets"].as_array()?.iter()
        .find(|a| {
            a["name"].as_str() == Some(name)
                || a["browser_download_url"].as_str().and_then(|u| u.rsplit('/').next()) == Some(name)
        })?["digest"].as_str()?
        .strip_prefix("sha256:")
        .map(str::to_ascii_lowercase)
}

async fn gh_download(client: &reqwest::Client, url: &str) -> Result<Vec<u8>, String> {
    let is_gh = reqwest::Url::parse(url).ok()
        .and_then(|u| u.host_str().map(|h| h == "github.com" || h.ends_with(".githubusercontent.com")))
        .unwrap_or(false);
    let mut candidates = vec![url.to_string()];
    if is_gh { candidates.extend(GH_MIRRORS.iter().map(|m| format!("{m}{url}"))); }
    let mut last_err = String::new();
    let mut want: Option<String> = None;
    for (i, c) in candidates.into_iter().enumerate() {
        if i == 1 {
            want = gh_release_sha256(client, url).await;
            if want.is_none() {
                return Err(format!("GitHub недоступен ({last_err}), а контрольной суммы для проверки файла с зеркала нет — скачивание отменено"));
            }
        }
        match client.get(&c).header("User-Agent", "project-desktop").send().await {
            Ok(r) if r.status().is_success() => match r.bytes().await {
                Ok(b) if !b.is_empty() && !b.starts_with(b"<!") && !b.starts_with(b"<html") => {
                    if want.as_ref().is_some_and(|w| *w != sha256_hex(&b)) {
                        last_err = format!("{c}: контрольная сумма не совпала с GitHub");
                        continue;
                    }
                    return Ok(b.to_vec());
                }
                Ok(_) => last_err = format!("{c}: пустой или HTML-ответ"),
                Err(e) => last_err = e.to_string(),
            },
            Ok(r) => last_err = format!("HTTP {}", r.status().as_u16()),
            Err(e) => last_err = e.to_string(),
        }
    }
    Err(format!("Не удалось скачать с GitHub и зеркал: {last_err}"))
}

fn is_plausible_manifest(b: &[u8]) -> bool {
    if b.len() < 128 { return false; }
    let head = &b[..b.len().min(256)];
    if head.starts_with(b"<") || head.starts_with(b"{") || head.starts_with(b"[") { return false; }
    if head.starts_with(b"\xEF\xBB\xBF") { return false; }
    let ascii_only = head.iter().all(|c| *c == b'\n' || *c == b'\r' || *c == b'\t' || (*c >= 0x20 && *c <= 0x7E));
    if ascii_only { return false; }
    let errorish = [b"not found".as_ref(), b"error".as_ref(), b"<html".as_ref(), b"<!DOCTYPE".as_ref()];
    let lower: Vec<u8> = head.iter().map(|c| c.to_ascii_lowercase()).collect();
    for needle in &errorish {
        if lower.windows(needle.len()).any(|w| w == *needle) { return false; }
    }
    true
}

fn default_manifest_mirrors() -> Vec<String> {
    vec![
        "https://raw.githubusercontent.com/SteamAutoCracks/ManifestHub/{appid}/{depot}_{gid}.manifest".to_string(),
        "https://raw.githubusercontent.com/Auiowu/ManifestAutoUpdate/{appid}/{depot}_{gid}.manifest".to_string(),
    ]
}

fn manifest_mirrors_list() -> Vec<String> {
    let v = lt_config_get()["manifest_mirrors"].clone();
    if let Some(arr) = v.as_array() {
        let out: Vec<String> = arr.iter().filter_map(|x| x.as_str().map(String::from)).collect();
        if !out.is_empty() { return out; }
    }
    default_manifest_mirrors()
}

async fn try_mirrors(
    client: &reqwest::Client,
    app_id: u64,
    depot: u64,
    gid: &str,
) -> Result<Vec<u8>, String> {
    let mut last_err = String::new();
    for tmpl in manifest_mirrors_list() {
        let url = tmpl
            .replace("{appid}", &app_id.to_string())
            .replace("{depot}", &depot.to_string())
            .replace("{gid}", gid);
        let r = match client.get(&url).header("User-Agent", "project-desktop").send().await {
            Ok(r) => r,
            Err(e) => { last_err = e.to_string(); continue; }
        };
        if !r.status().is_success() { last_err = format!("HTTP {} @ {url}", r.status().as_u16()); continue; }
        match r.bytes().await {
            Ok(b) => {
                let v = b.to_vec();
                if is_plausible_manifest(&v) { return Ok(v); }
                last_err = format!("нечитаемый ответ @ {url}");
            }
            Err(e) => last_err = e.to_string(),
        }
    }
    Err(if last_err.is_empty() { "все зеркала молчат".into() } else { last_err })
}

#[tauri::command]
pub async fn lt_manifest_mirrors_fetch(
    app_id: u64,
    depot_id: u64,
    manifest_gid: String,
    cache_headers: Option<std::collections::HashMap<String, String>>,
) -> Result<String, String> {
    if depot_id == 0 { return Err("Нужен depot_id".into()); }
    if manifest_gid.is_empty() || !manifest_gid.chars().all(|c| c.is_ascii_digit()) {
        return Err("manifest_gid: только цифры".into());
    }
    let steam = steam_path_from_registry().ok_or("Steam не найден")?;
    let dir = depotcache_dir(&steam);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let dest = dir.join(format!("{depot_id}_{manifest_gid}.manifest"));
    if dest.exists() { return Ok(dest.to_string_lossy().into_owned()); }
    let client = lt_client_builder().timeout(std::time::Duration::from_secs(45)).build().map_err(|e| e.to_string())?;
    let bytes = try_mirrors(&client, app_id, depot_id, &manifest_gid).await?;
    let tmp = dest.with_extension("part");
    std::fs::write(&tmp, &bytes).and_then(|_| std::fs::rename(&tmp, &dest)).map_err(|e| e.to_string())?;
    stamp_now(&dest);
    if let Some(hdrs) = cache_headers {
        let dp = dest.to_string_lossy().into_owned();
        let lbl = format!("App {app_id} · Depot {depot_id} · mirror");
        let ck = format!("depot:{depot_id}:{manifest_gid}");
        tauri::async_runtime::spawn(async move {
            let _ = lt_cache_put(ck, lbl, dp, hdrs).await;
        });
    }
    Ok(dest.to_string_lossy().into_owned())
}

async fn fetch_one_manifest(
    client: &reqwest::Client,
    base: &str,
    token: &str,
    depot: u64,
    gid: &str,
) -> Result<Vec<u8>, String> {
    let mut req = client
        .get(format!("{base}/api/givemethemanifestpunk/{depot}/{gid}"))
        .header("User-Agent", "project-desktop");
    if !token.is_empty() { req = req.bearer_auth(token); }
    let r = req.send().await.map_err(|e| e.to_string())?;
    if !r.status().is_success() { return Err(format!("HTTP {}", r.status().as_u16())); }
    let b = r.bytes().await.map_err(|e| e.to_string())?.to_vec();
    if !is_plausible_manifest(&b) { return Err("пустой или некорректный ответ".into()); }
    Ok(b)
}

fn manifest_pins(lua: &str) -> Vec<(u64, String)> {
    let mut out = vec![];
    for line in lua.lines() {
        let t = line.trim_start().trim_start_matches('-').trim_start();
        let low = t.to_ascii_lowercase();
        let Some(pos) = low.find("setmanifestid(") else { continue };
        let args = &t[pos + "setmanifestid(".len()..];
        let mut parts = args.split(',');
        let depot = parts.next().and_then(|d| d.trim().parse::<u64>().ok());
        let gid = parts.next().map(|g| g.trim().trim_end_matches(')').trim().trim_matches('"').to_string());
        if let (Some(d), Some(g)) = (depot, gid) {
            if !g.is_empty() && g.chars().all(|c| c.is_ascii_digit()) { out.push((d, g)); }
        }
    }
    out
}

#[derive(Serialize)]
pub struct ManifestFetchResult { pub fetched: u32, pub present: u32, pub failed: Vec<String> }

#[tauri::command]
pub async fn lt_fetch_missing_manifests(
    app_id: u64,
    token: String,
    cache_headers: Option<std::collections::HashMap<String, String>>,
) -> Result<ManifestFetchResult, String> {
    let steam = steam_path_from_registry().ok_or("Steam не найден")?;
    let lua = std::fs::read_to_string(stplugin_dir(&steam).join(format!("{app_id}.lua"))).map_err(|_| "Lua не установлен".to_string())?;
    let dir = depotcache_dir(&steam);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let base = lt_config_get()["api_base"].as_str().map(str::trim).filter(|s| !s.is_empty()).unwrap_or("https://lua.tools").trim_end_matches('/').to_string();
    let client = lt_client_builder().timeout(std::time::Duration::from_secs(60)).build().map_err(|e| e.to_string())?;
    let mut res = ManifestFetchResult { fetched: 0, present: 0, failed: vec![] };
    for (depot, gid) in manifest_pins(&lua) {
        let dest = dir.join(format!("{depot}_{gid}.manifest"));
        if dest.exists() { res.present += 1; continue; }
        let cache_key = format!("depot:{depot}:{gid}");
        if let Some(ref hdrs) = cache_headers {
            if let Ok(Some(hit_path)) = lt_cache_get(cache_key.clone(), hdrs.clone(), dir.to_string_lossy().into_owned()).await {
                let hp = PathBuf::from(&hit_path);
                if hp != dest {
                    let _ = std::fs::rename(&hp, &dest);
                }
                if dest.exists() {
                    res.fetched += 1;
                    continue;
                }
            }
        }
        let bytes = match fetch_one_manifest(&client, &base, &token, depot, &gid).await {
            Ok(b) => Some(b),
            Err(_) => try_mirrors(&client, app_id, depot, &gid).await.ok(),
        };
        match bytes {
            Some(b) => {
                let tmp = dest.with_extension("part");
                if std::fs::write(&tmp, &b).and_then(|_| std::fs::rename(&tmp, &dest)).is_ok() {
                    res.fetched += 1;
                    if let Some(ref hdrs) = cache_headers {
                        let ck = cache_key.clone();
                        let dp = dest.to_string_lossy().into_owned();
                        let h = hdrs.clone();
                        let lbl = format!("App {app_id} · Depot {depot}");
                        tauri::async_runtime::spawn(async move {
                            let _ = lt_cache_put(ck, lbl, dp, h).await;
                        });
                    }
                } else { res.failed.push(format!("{depot}: запись не удалась")); }
            }
            None => res.failed.push(format!("{depot}: не найден ни на сервере, ни в зеркалах")),
        }
    }
    Ok(res)
}

#[derive(Serialize)]
pub struct BulkManifestResult {
    pub games: u32,
    pub fetched: u32,
    pub present: u32,
    pub missing: u32,
    pub failed: Vec<String>,
}

#[tauri::command]
pub async fn lt_fetch_missing_all(
    token: String,
    cache_headers: Option<std::collections::HashMap<String, String>>,
) -> Result<BulkManifestResult, String> {
    use futures_util::stream::{self, StreamExt};
    let steam = steam_path_from_registry().ok_or("Steam не найден")?;
    let plug_dir = stplugin_dir(&steam);
    let dir = depotcache_dir(&steam);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let base = lt_config_get()["api_base"]
        .as_str().map(str::trim).filter(|s| !s.is_empty())
        .unwrap_or("https://lua.tools").trim_end_matches('/').to_string();
    let client = lt_client_builder().timeout(std::time::Duration::from_secs(60)).build().map_err(|e| e.to_string())?;

    let mut out = BulkManifestResult { games: 0, fetched: 0, present: 0, missing: 0, failed: vec![] };
    let entries = match std::fs::read_dir(&plug_dir) {
        Ok(it) => it,
        Err(_) => return Ok(out),
    };

    struct FetchTask {
        app_id: u64,
        depot: u64,
        gid: String,
        dest: PathBuf,
        cache_key: String,
    }
    let mut tasks: Vec<FetchTask> = Vec::new();
    let mut queued: std::collections::HashSet<(u64, String)> = std::collections::HashSet::new();
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if !name.ends_with(".lua") { continue; }
        let Some(stem) = name.strip_suffix(".lua") else { continue };
        let Ok(app_id) = stem.parse::<u64>() else { continue };
        let lua = match std::fs::read_to_string(entry.path()) { Ok(s) => s, Err(_) => continue };
        out.games += 1;
        for (depot, gid) in manifest_pins(&lua) {
            let dest = dir.join(format!("{depot}_{gid}.manifest"));
            if dest.exists() { out.present += 1; continue; }
            if !queued.insert((depot, gid.clone())) { continue; }
            out.missing += 1;
            tasks.push(FetchTask {
                app_id, depot, gid: gid.clone(), dest,
                cache_key: format!("depot:{depot}:{gid}"),
            });
        }
    }

    let dir_str = dir.to_string_lossy().into_owned();
    let results: Vec<(FetchTask, Result<bool, String>)> = stream::iter(tasks.into_iter())
        .map(|t| {
            let client = client.clone();
            let base = base.clone();
            let token = token.clone();
            let cache_headers = cache_headers.clone();
            let dir_str = dir_str.clone();
            async move {
                if let Some(ref hdrs) = cache_headers {
                    if let Ok(Some(hit_path)) = lt_cache_get(t.cache_key.clone(), hdrs.clone(), dir_str.clone()).await {
                        let hp = PathBuf::from(&hit_path);
                        if hp != t.dest { let _ = std::fs::rename(&hp, &t.dest); }
                        if t.dest.exists() { return (t, Ok(true)); }
                    }
                }
                let bytes = match fetch_one_manifest(&client, &base, &token, t.depot, &t.gid).await {
                    Ok(b) => Some(b),
                    Err(_) => try_mirrors(&client, t.app_id, t.depot, &t.gid).await.ok(),
                };
                match bytes {
                    Some(b) => {
                        let tmp = t.dest.with_extension("part");
                        if std::fs::write(&tmp, &b).and_then(|_| std::fs::rename(&tmp, &t.dest)).is_ok() {
                            stamp_now(&t.dest);
                            if let Some(ref hdrs) = cache_headers {
                                let ck = t.cache_key.clone();
                                let dp = t.dest.to_string_lossy().into_owned();
                                let h = hdrs.clone();
                                let lbl = format!("App {} · Depot {}", t.app_id, t.depot);
                                tauri::async_runtime::spawn(async move {
                                    let _ = lt_cache_put(ck, lbl, dp, h).await;
                                });
                            }
                            (t, Ok(true))
                        } else {
                            (t, Err("запись не удалась".to_string()))
                        }
                    }
                    None => (t, Err("ни сервер, ни зеркала".to_string())),
                }
            }
        })
        .buffer_unordered(6)
        .collect()
        .await;

    for (t, res) in results {
        match res {
            Ok(_) => out.fetched += 1,
            Err(reason) => out.failed.push(format!("{}/{}: {reason}", t.app_id, t.depot)),
        }
    }
    Ok(out)
}

#[derive(Serialize)]
pub struct OrphanScanResult {
    pub total: u32,
    pub orphans: Vec<OrphanManifest>,
    pub used_bytes: u64,
    pub orphan_bytes: u64,
}

#[derive(Serialize)]
pub struct OrphanManifest {
    pub name: String,
    pub depot_id: Option<u64>,
    pub size: u64,
}

fn used_manifest_names(plug_dir: &Path) -> std::collections::HashSet<String> {
    let mut set = std::collections::HashSet::new();
    let it = match std::fs::read_dir(plug_dir) { Ok(i) => i, Err(_) => return set };
    for entry in it.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if !name.ends_with(".lua") { continue; }
        if let Ok(lua) = std::fs::read_to_string(entry.path()) {
            for (depot, gid) in manifest_pins(&lua) {
                set.insert(format!("{depot}_{gid}.manifest"));
            }
        }
    }
    set
}

#[tauri::command]
pub fn lt_scan_orphan_manifests() -> Result<OrphanScanResult, String> {
    let steam = steam_path_from_registry().ok_or("Steam не найден")?;
    let dir = depotcache_dir(&steam);
    let plug_dir = stplugin_dir(&steam);
    let used = used_manifest_names(&plug_dir);
    let mut out = OrphanScanResult { total: 0, orphans: vec![], used_bytes: 0, orphan_bytes: 0 };
    let it = match std::fs::read_dir(&dir) { Ok(i) => i, Err(_) => return Ok(out) };
    for entry in it.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if !name.ends_with(".manifest") { continue; }
        out.total += 1;
        let size = entry.metadata().map(|m| m.len()).unwrap_or(0);
        if used.contains(&name) {
            out.used_bytes += size;
            continue;
        }
        let depot_id = name.split('_').next().and_then(|s| s.parse::<u64>().ok());
        out.orphan_bytes += size;
        out.orphans.push(OrphanManifest { name, depot_id, size });
    }
    out.orphans.sort_by(|a, b| b.size.cmp(&a.size));
    Ok(out)
}

#[tauri::command]
pub fn lt_delete_orphan_manifests(names: Vec<String>) -> Result<u32, String> {
    let steam = steam_path_from_registry().ok_or("Steam не найден")?;
    let dir = depotcache_dir(&steam);
    let plug_dir = stplugin_dir(&steam);
    let used = used_manifest_names(&plug_dir);
    let mut deleted = 0u32;
    for name in names {
        if !name.ends_with(".manifest") { continue; }
        if name.contains('/') || name.contains('\\') || name.contains("..") { continue; }
        if used.contains(&name) { continue; }
        let path = dir.join(&name);
        if path.exists() && std::fs::remove_file(&path).is_ok() { deleted += 1; }
    }
    Ok(deleted)
}

#[tauri::command]
pub async fn lt_install_manifest_pair(
    app_id: u64,
    depot_id: u64,
    manifest_gid: String,
    token: String,
    cache_headers: Option<std::collections::HashMap<String, String>>,
) -> Result<String, String> {
    if depot_id == 0 { return Err("Нужен depot_id".into()); }
    if manifest_gid.is_empty() || !manifest_gid.chars().all(|c| c.is_ascii_digit()) {
        return Err("manifest_gid: только цифры".into());
    }
    let steam = steam_path_from_registry().ok_or("Steam не найден")?;
    let dir = depotcache_dir(&steam);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let dest = dir.join(format!("{depot_id}_{manifest_gid}.manifest"));
    if dest.exists() { return Ok(dest.to_string_lossy().into_owned()); }

    let cache_key = format!("depot:{depot_id}:{manifest_gid}");
    if let Some(ref hdrs) = cache_headers {
        if let Ok(Some(hit_path)) = lt_cache_get(cache_key.clone(), hdrs.clone(), dir.to_string_lossy().into_owned()).await {
            let hp = PathBuf::from(&hit_path);
            if hp != dest { let _ = std::fs::rename(&hp, &dest); }
            if dest.exists() { return Ok(dest.to_string_lossy().into_owned()); }
        }
    }

    let base = lt_config_get()["api_base"]
        .as_str().map(str::trim).filter(|s| !s.is_empty())
        .unwrap_or("https://lua.tools").trim_end_matches('/').to_string();
    let client = lt_client_builder().timeout(std::time::Duration::from_secs(60)).build().map_err(|e| e.to_string())?;
    let bytes = match fetch_one_manifest(&client, &base, &token, depot_id, &manifest_gid).await {
        Ok(b) => b,
        Err(first) => try_mirrors(&client, app_id, depot_id, &manifest_gid).await
            .map_err(|m| format!("{first}; зеркала: {m}"))?,
    };
    let tmp = dest.with_extension("part");
    std::fs::write(&tmp, &bytes).and_then(|_| std::fs::rename(&tmp, &dest)).map_err(|e| e.to_string())?;
    stamp_now(&dest);
    if let Some(hdrs) = cache_headers {
        let dp = dest.to_string_lossy().into_owned();
        let lbl = if app_id != 0 { format!("App {app_id} · Depot {depot_id}") } else { format!("Depot {depot_id}") };
        let ck = cache_key;
        tauri::async_runtime::spawn(async move {
            let _ = lt_cache_put(ck, lbl, dp, hdrs).await;
        });
    }
    Ok(dest.to_string_lossy().into_owned())
}

fn depot_key_from_lua(lua: &str, depot_id: u64) -> Option<String> {
    let needle = depot_id.to_string();
    for line in lua.lines() {
        let t = line.trim_start();
        if t.starts_with("--") || !t.to_lowercase().starts_with("addappid(") { continue; }
        let Some(open) = t.find('(') else { continue };
        let mut parts = t[open + 1..].split(',');
        if parts.next().map(|p| p.trim()) != Some(needle.as_str()) { continue; }
        let Some(raw) = parts.nth(1) else { continue };
        let key = raw.trim().trim_end_matches(')').trim().trim_matches('"');
        if !key.is_empty() && key.chars().all(|c| c.is_ascii_hexdigit()) { return Some(key.to_string()); }
    }
    None
}

fn encode_steam_args(args: &str) -> String {
    let mut out = String::with_capacity(args.len() * 2);
    for b in args.as_bytes() {
        if b.is_ascii_alphanumeric() || matches!(*b, b'-' | b'_' | b'.' | b'~' | b'+' | b'=') {
            out.push(*b as char);
        } else {
            out.push_str(&format!("%{:02X}", b));
        }
    }
    out
}

#[tauri::command]
pub fn lt_launch_game(app: tauri::AppHandle, app_id: u64, args: String) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    let url = if args.is_empty() {
        format!("steam://rungameid/{app_id}")
    } else {
        format!("steam://run/{app_id}//{}/", encode_steam_args(&args))
    };
    app.opener().open_url(&url, None::<&str>).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn lt_open_in_steam(app: tauri::AppHandle, app_id: u64) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    app.opener().open_url(&format!("steam://store/{app_id}"), None::<&str>).map_err(|e| e.to_string())
}

fn steamless_dir() -> PathBuf {
    let base = std::env::var("LOCALAPPDATA").unwrap_or_else(|_| std::env::temp_dir().to_string_lossy().into_owned());
    PathBuf::from(base).join("project-desktop").join("Steamless")
}

#[derive(Serialize)]
pub struct SteamlessInfo {
    pub installed: bool,
    pub version: Option<String>,
    pub path: Option<String>,
}

#[tauri::command]
pub fn lt_steamless_info() -> SteamlessInfo {
    let dir = steamless_dir();
    let exe = dir.join("Steamless.CLI.exe");
    if exe.exists() {
        let ver = dir.join("version.txt");
        let version = std::fs::read_to_string(&ver).ok().map(|s| s.trim().to_string());
        SteamlessInfo { installed: true, version, path: Some(exe.to_string_lossy().into_owned()) }
    } else {
        SteamlessInfo { installed: false, version: None, path: None }
    }
}

#[tauri::command]
pub async fn lt_steamless_install() -> Result<String, String> {
    let client = lt_client_builder().timeout(std::time::Duration::from_secs(120))
        .build().map_err(|e| e.to_string())?;
    let api_url = "https://api.github.com/repos/atom0s/Steamless/releases/latest";
    let resp = client.get(api_url).header("User-Agent", "project-desktop")
        .send().await.map_err(|e| e.to_string())?;
    if !resp.status().is_success() { return Err("GitHub API error".into()); }
    let release: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;
    let tag = release["tag_name"].as_str().unwrap_or("unknown").to_string();
    let asset = release["assets"].as_array().ok_or("No assets")?
        .iter().find(|a| a["name"].as_str().map(|n| n.contains("Steamless") && n.ends_with(".zip")).unwrap_or(false))
        .ok_or("Steamless zip not found in release")?;
    let dl_url = asset["browser_download_url"].as_str().ok_or("No download URL")?;
    let bytes = gh_download(&client, dl_url).await?;
    let dir = steamless_dir();
    let _ = std::fs::create_dir_all(&dir);
    let zip_path = dir.join("steamless.zip");
    std::fs::write(&zip_path, &bytes).map_err(|e| e.to_string())?;
    let file = std::fs::File::open(&zip_path).map_err(|e| e.to_string())?;
    let mut archive = zip::ZipArchive::new(file).map_err(|e| e.to_string())?;
    for i in 0..archive.len() {
        let mut entry = archive.by_index(i).map_err(|e| e.to_string())?;
        if entry.is_dir() { continue; }
        let Some((out_path, _)) = zip_entry_dest(&dir, &entry) else { continue };
        if let Some(p) = out_path.parent() { let _ = std::fs::create_dir_all(p); }
        let mut buf = vec![];
        std::io::Read::read_to_end(&mut entry, &mut buf).map_err(|e| e.to_string())?;
        std::fs::write(&out_path, &buf).map_err(|e| e.to_string())?;
    }
    let _ = std::fs::remove_file(&zip_path);
    let _ = std::fs::write(dir.join("version.txt"), &tag);
    Ok(tag)
}

#[tauri::command]
pub fn lt_steamless_run(exe_path: String) -> Result<String, String> {
    let cli = steamless_dir().join("Steamless.CLI.exe");
    if !cli.exists() { return Err("Steamless не установлен".into()); }
    let target = PathBuf::from(&exe_path);
    if !target.exists() { return Err(format!("Файл не найден: {exe_path}")); }
    let bak = target.with_extension("exe.bak");
    if !bak.exists() {
        std::fs::copy(&target, &bak).map_err(|e| e.to_string())?;
    }
    let mut cmd = std::process::Command::new(&cli);
    cmd.arg(&exe_path);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    let out = cmd.output().map_err(|e| e.to_string())?;
    let stdout = String::from_utf8_lossy(&out.stdout).into_owned();
    let unpacked_full = target.with_file_name(format!("{}.unpacked.exe", target.file_name().unwrap_or_default().to_string_lossy()));
    let unpacked_stem = target.with_file_name(format!("{}.unpacked.exe", target.file_stem().unwrap_or_default().to_string_lossy()));
    let unpacked = if unpacked_full.exists() { unpacked_full } else { unpacked_stem };
    if unpacked.exists() {
        std::fs::copy(&unpacked, &target).map_err(|e| e.to_string())?;
        let _ = std::fs::remove_file(&unpacked);
        Ok(format!("DRM снят. Бэкап: {}\n{stdout}", bak.display()))
    } else if !out.status.success() {
        Err(format!("Steamless ошибка:\n{stdout}"))
    } else {
        Err(format!("Steamless не создал unpacked файл:\n{stdout}"))
    }
}

const KERNELUA_BASE: &str = "https://kernelos.org/games";

#[tauri::command]
pub async fn lt_kernelua_validate(token: String) -> Result<serde_json::Value, String> {
    let token = token.trim().to_string();
    if token.is_empty() { return Err("Нет токена KerneLua".into()); }
    let client = lt_client_builder().timeout(std::time::Duration::from_secs(15))
        .build().map_err(|e| e.to_string())?;
    let resp = client.get(format!("{KERNELUA_BASE}/v2.php?validate=1"))
        .header("Authorization", format!("Bearer {token}"))
        .header("User-Agent", "project-desktop")
        .send().await.map_err(|e| e.to_string())?;
    if resp.status() == reqwest::StatusCode::UNAUTHORIZED || resp.status() == reqwest::StatusCode::FORBIDDEN {
        return Err("Токен KerneLua истёк или недействителен".into());
    }
    if !resp.status().is_success() { return Err(format!("KerneLua HTTP {}", resp.status())); }
    let text = resp.text().await.map_err(|e| e.to_string())?;
    Ok(serde_json::from_str(&text).unwrap_or(serde_json::json!({"valid": true})))
}

#[tauri::command]
pub async fn lt_kernelua_status(app_id: u64, token: String) -> Result<bool, String> {
    let token = token.trim().to_string();
    if token.is_empty() { return Err("Нет токена KerneLua".into()); }
    let client = lt_client_builder().timeout(std::time::Duration::from_secs(20))
        .build().map_err(|e| e.to_string())?;
    let resp = client.get(format!("{KERNELUA_BASE}/v2.php?gen=1&id={app_id}"))
        .header("Authorization", format!("Bearer {token}"))
        .header("User-Agent", "project-desktop")
        .send().await.map_err(|e| e.to_string())?;
    if resp.status() == reqwest::StatusCode::NOT_FOUND { return Ok(false); }
    if !resp.status().is_success() { return Err(format!("KerneLua HTTP {}", resp.status())); }
    let json: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;
    Ok(json["url"].as_str().map(|u| u.starts_with("/games/")).unwrap_or(false))
}

#[tauri::command]
pub async fn lt_kernelua_fetch(app_id: u64, token: String) -> Result<String, String> {
    let token = token.trim().to_string();
    if token.is_empty() { return Err("Нет токена KerneLua".into()); }
    let client = lt_client_builder().timeout(std::time::Duration::from_secs(120))
        .build().map_err(|e| e.to_string())?;
    let resp = client.get(format!("{KERNELUA_BASE}/v2.php?gen=1&id={app_id}"))
        .header("Authorization", format!("Bearer {token}"))
        .header("User-Agent", "project-desktop")
        .send().await.map_err(|e| e.to_string())?;
    if resp.status() == reqwest::StatusCode::NOT_FOUND { return Err("Нет в KerneLua".into()); }
    if resp.status() == reqwest::StatusCode::UNAUTHORIZED || resp.status() == reqwest::StatusCode::FORBIDDEN {
        return Err("Токен KerneLua истёк".into());
    }
    if resp.status() == reqwest::StatusCode::TOO_MANY_REQUESTS { return Err("KerneLua: слишком много запросов".into()); }
    if !resp.status().is_success() { return Err(format!("KerneLua HTTP {}", resp.status())); }
    let json: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;
    let rel_url = json["url"].as_str().ok_or("KerneLua: нет ссылки на скачивание")?;
    if !rel_url.starts_with("/games/") { return Err("KerneLua: некорректная ссылка".into()); }
    let download_url = format!("https://kernelos.org{rel_url}&r={}", rand_hex(8));
    let resp2 = client.get(&download_url)
        .header("User-Agent", "project-desktop")
        .send().await.map_err(|e| e.to_string())?;
    if !resp2.status().is_success() { return Err(format!("KerneLua download HTTP {}", resp2.status())); }
    let bytes = resp2.bytes().await.map_err(|e| e.to_string())?;
    let dest_dir = std::env::temp_dir().join("luatools_dl");
    std::fs::create_dir_all(&dest_dir).map_err(|e| e.to_string())?;
    let ext = if bytes.starts_with(b"PK") { "zip" } else { "lua" };
    let dest = dest_dir.join(format!("{app_id}_kernelua.{ext}"));
    std::fs::write(&dest, &bytes).map_err(|e| e.to_string())?;
    Ok(dest.to_string_lossy().into_owned())
}

fn rand_hex(n: usize) -> String {
    use std::fmt::Write;
    use std::time::{SystemTime, UNIX_EPOCH};
    let seed = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
    let mut s = String::with_capacity(n * 2);
    let mut h = seed;
    for _ in 0..n {
        h = h.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
        let _ = write!(s, "{:02x}", (h >> 33) as u8);
    }
    s
}

const GAMELIST_KINDS: [&str; 5] = ["games", "dlc", "hardware", "software", "videos"];

fn gamelist_file(kind: &str) -> PathBuf { dirs_cache_dir().join(format!("steamtools-{kind}.json")) }

#[tauri::command]
pub async fn lt_gamelist_sync() -> Result<serde_json::Value, String> {
    let mut updated = u32::from(refresh_applist().await.unwrap_or_else(|e| {
        log::warn!("Каталог приложений Steam не обновился: {e}");
        false
    }));
    let max_age = std::time::Duration::from_secs(86400);
    let fresh = |p: &std::path::Path| -> bool {
        std::fs::metadata(p).ok()
            .and_then(|m| m.modified().ok())
            .map(|t| t.elapsed().map(|e| e < max_age).unwrap_or(false))
            .unwrap_or(false)
    };
    if GAMELIST_KINDS.iter().all(|k| fresh(&gamelist_file(k))) {
        return Ok(serde_json::json!({"updated": updated}));
    }
    let client = lt_client_builder().timeout(std::time::Duration::from_secs(90))
        .build().map_err(|e| e.to_string())?;
    let _ = std::fs::create_dir_all(dirs_cache_dir());
    let base = "https://raw.githubusercontent.com/SteamTools-Team/GameList/main";
    for kind in GAMELIST_KINDS {
        let dest = gamelist_file(kind);
        if fresh(&dest) { continue; }
        let Ok(resp) = client.get(format!("{base}/{kind}.json")).header("User-Agent", "project-desktop").send().await else { continue };
        if !resp.status().is_success() { continue; }
        let Ok(bytes) = resp.bytes().await else { continue };
        if serde_json::from_slice::<Vec<serde_json::Value>>(&bytes).is_err() { continue; }
        std::fs::write(&dest, &bytes).map_err(|e| e.to_string())?;
        updated += 1;
    }
    Ok(serde_json::json!({"updated": updated}))
}

#[derive(serde::Deserialize)]
struct AppRow {
    #[serde(default)]
    appid: u64,
    #[serde(default)]
    name: Option<String>,
}

#[derive(serde::Deserialize)]
#[serde(untagged)]
enum AppRows {
    Flat(Vec<AppRow>),
    Apps { apps: Vec<AppRow> },
    Steam { applist: Box<AppRows> },
}

fn read_app_rows(path: &std::path::Path) -> Vec<AppRow> {
    let Ok(bytes) = std::fs::read(path) else { return Vec::new() };
    if let Ok(rows) = serde_json::from_slice::<Vec<AppRow>>(&bytes) { return rows; }
    let mut parsed = serde_json::from_slice::<AppRows>(&bytes);
    loop {
        match parsed {
            Ok(AppRows::Flat(rows)) | Ok(AppRows::Apps { apps: rows }) => return rows,
            Ok(AppRows::Steam { applist }) => parsed = Ok(*applist),
            Err(e) => {
                log::warn!("Список {} не разобран: {e}", path.display());
                return Vec::new();
            }
        }
    }
}

#[tauri::command]
pub async fn lt_game_names(ids: Vec<u64>) -> Result<std::collections::HashMap<u64, String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let want: std::collections::HashSet<u64> = ids.into_iter().collect();
        let mut names = std::collections::HashMap::new();
        for file in std::iter::once(applist_file()).chain(GAMELIST_KINDS.iter().map(|k| gamelist_file(k))) {
            for row in read_app_rows(&file) {
                if !want.contains(&row.appid) { continue; }
                if let Some(name) = row.name.filter(|n| !n.is_empty()) { names.insert(row.appid, name); }
            }
        }
        names
    }).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn lt_non_game_appids() -> Result<Vec<u64>, String> {
    tauri::async_runtime::spawn_blocking(|| {
        ["hardware", "software", "videos"].iter()
            .flat_map(|k| read_app_rows(&gamelist_file(k)))
            .map(|r| r.appid)
            .filter(|id| *id > 0)
            .collect()
    }).await.map_err(|e| e.to_string())
}

const HUBCAP_API: &str = "https://hubcapmanifest.com/api/v1";

fn is_html(resp: &reqwest::Response) -> bool {
    resp.headers().get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .map(|v| v.starts_with("text/html"))
        .unwrap_or(false)
}

async fn hubcap_error(resp: reqwest::Response) -> String {
    let status = resp.status();
    let body = resp.text().await.unwrap_or_default();
    let detail = serde_json::from_str::<serde_json::Value>(&body).ok()
        .and_then(|v| v["detail"].as_str().or(v["error"].as_str()).map(String::from));
    match (status.as_u16(), detail) {
        (401 | 403, Some(d)) => format!("Ключ не принят: {d}"),
        (401 | 403, None) => "Ключ не принят".into(),
        (404, _) => "Нет в Hubcap".into(),
        (_, Some(d)) => format!("Hubcap: {d}"),
        _ => format!("Hubcap HTTP {status}"),
    }
}

#[tauri::command]
pub async fn lt_hubcap_validate(api_key: String) -> Result<serde_json::Value, String> {
    let api_key = api_key.trim().to_string();
    if api_key.is_empty() { return Err("Введите API-ключ".into()); }
    let client = lt_client_builder().timeout(std::time::Duration::from_secs(15))
        .build().map_err(|e| e.to_string())?;
    let resp = client.get(format!("{HUBCAP_API}/user/stats"))
        .header("X-API-Key", &api_key)
        .header("User-Agent", "project-desktop")
        .send().await.map_err(|e| e.to_string())?;
    if !resp.status().is_success() { return Err(hubcap_error(resp).await); }
    if is_html(&resp) { return Err("Hubcap вернул страницу вместо ответа API — адрес API изменился".into()); }
    let text = resp.text().await.map_err(|e| e.to_string())?;
    Ok(serde_json::from_str(&text).unwrap_or(serde_json::json!({})))
}

#[tauri::command]
pub async fn lt_hubcap_status(app_id: u64, api_key: String) -> Result<serde_json::Value, String> {
    let api_key = api_key.trim().to_string();
    if api_key.is_empty() { return Err("Нет API-ключа Hubcap".into()); }
    let client = lt_client_builder().timeout(std::time::Duration::from_secs(15))
        .build().map_err(|e| e.to_string())?;
    let resp = client.get(format!("{HUBCAP_API}/status/{app_id}"))
        .header("X-API-Key", &api_key)
        .header("User-Agent", "project-desktop")
        .send().await.map_err(|e| e.to_string())?;
    if resp.status() == reqwest::StatusCode::NOT_FOUND { return Ok(serde_json::Value::Null); }
    if !resp.status().is_success() { return Err(hubcap_error(resp).await); }
    if is_html(&resp) { return Err("Hubcap вернул страницу вместо ответа API".into()); }
    let text = resp.text().await.map_err(|e| e.to_string())?;
    Ok(serde_json::from_str(&text).unwrap_or(serde_json::json!({})))
}

#[tauri::command]
pub async fn lt_hubcap_fetch(app_id: u64, api_key: String) -> Result<String, String> {
    let client = lt_client_builder().timeout(std::time::Duration::from_secs(120))
        .build().map_err(|e| e.to_string())?;
    let resp = client.get(format!("{HUBCAP_API}/manifest/{app_id}"))
        .header("X-API-Key", api_key.trim())
        .header("User-Agent", "project-desktop")
        .send().await.map_err(|e| e.to_string())?;
    if !resp.status().is_success() { return Err(hubcap_error(resp).await); }
    if is_html(&resp) { return Err("Hubcap вернул страницу вместо архива — адрес API изменился".into()); }
    let is_json = resp.headers().get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok()).map(|v| v.contains("json")).unwrap_or(false);
    let bytes = if is_json {
        let v: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;
        let link = v["download_url"].as_str().or(v["url"].as_str())
            .ok_or_else(|| v["detail"].as_str().or(v["error"].as_str()).unwrap_or("Hubcap: нет ссылки на архив").to_string())?;
        if !link.starts_with("https://") { return Err("Hubcap: некорректная ссылка на архив".into()); }
        let r = client.get(link).header("User-Agent", "project-desktop")
            .send().await.map_err(|e| e.to_string())?;
        if !r.status().is_success() { return Err(format!("Hubcap HTTP {}", r.status())); }
        r.bytes().await.map_err(|e| e.to_string())?
    } else {
        resp.bytes().await.map_err(|e| e.to_string())?
    };
    if !bytes.starts_with(b"PK") { return Err("Hubcap вернул не zip-архив".into()); }
    let dest_dir = std::env::temp_dir().join("luatools_dl");
    std::fs::create_dir_all(&dest_dir).map_err(|e| e.to_string())?;
    let dest = dest_dir.join(format!("{app_id}_hubcap.zip"));
    std::fs::write(&dest, &bytes).map_err(|e| e.to_string())?;
    Ok(dest.to_string_lossy().into_owned())
}

#[tauri::command]
pub async fn lt_mfg_api(endpoint: String, method: Option<String>, body: Option<serde_json::Value>) -> Result<serde_json::Value, String> {
    let client = lt_client_builder().timeout(std::time::Duration::from_secs(10))
        .build().map_err(|e| e.to_string())?;
    let url = format!("http://127.0.0.1:6767{}", if endpoint.starts_with('/') { endpoint.clone() } else { format!("/{endpoint}") });
    let m = method.unwrap_or_else(|| "GET".into()).to_uppercase();
    let mut rb = match m.as_str() {
        "POST" => client.post(&url),
        "PUT" => client.put(&url),
        "DELETE" => client.delete(&url),
        _ => client.get(&url),
    };
    if let Some(b) = body { rb = rb.json(&b); }
    let resp = rb.send().await.map_err(|e| format!("MFG API недоступен: {e}"))?;
    if !resp.status().is_success() { return Err(format!("MFG HTTP {}", resp.status())); }
    resp.json().await.or_else(|_| Ok(serde_json::json!({"ok": true})))
}

#[tauri::command]
pub async fn lt_mfg_ping() -> bool {
    let client = match lt_client_builder().timeout(std::time::Duration::from_secs(2)).build() {
        Ok(c) => c, Err(_) => return false
    };
    client.get("http://127.0.0.1:6767/").send().await.map(|r| r.status().is_success()).unwrap_or(false)
}

#[tauri::command]
pub async fn lt_cef_targets() -> Result<serde_json::Value, String> {
    let client = lt_client_builder().timeout(std::time::Duration::from_secs(5))
        .build().map_err(|e| e.to_string())?;
    let targets: serde_json::Value = client.get("http://127.0.0.1:8080/json")
        .send().await.map_err(|e| format!("Steam CEF debug порт недоступен: {e}"))?
        .json().await.map_err(|e| e.to_string())?;
    Ok(targets)
}

#[tauri::command]
pub async fn lt_cef_dismiss_loaded_apps() -> Result<String, String> {
    let client = lt_client_builder().timeout(std::time::Duration::from_secs(5))
        .build().map_err(|e| e.to_string())?;
    let resp = client.post("http://127.0.0.1:6767/dismiss-loaded-apps")
        .send().await.map_err(|e| e.to_string())?;
    if resp.status().is_success() { return Ok("Загруженные приложения сброшены".into()); }
    Err(format!("HTTP {}", resp.status()))
}

#[cfg(windows)]
fn dpapi_protect(data: &[u8], unprotect: bool) -> Result<Vec<u8>, String> {
    use windows::Win32::Security::Cryptography::{CryptProtectData, CryptUnprotectData, CRYPT_INTEGER_BLOB};
    let mut input = CRYPT_INTEGER_BLOB { cbData: data.len() as u32, pbData: data.as_ptr() as *mut u8 };
    let mut output = CRYPT_INTEGER_BLOB::default();
    unsafe {
        let ok = if unprotect {
            CryptUnprotectData(&mut input, None, None, None, None, 0, &mut output)
        } else {
            CryptProtectData(&mut input, None, None, None, None, 0, &mut output)
        };
        ok.map_err(|e| format!("DPAPI: {e}"))?;
        let v = std::slice::from_raw_parts(output.pbData, output.cbData as usize).to_vec();
        let _ = windows::Win32::Foundation::LocalFree(Some(windows::Win32::Foundation::HLOCAL(output.pbData as *mut _)));
        Ok(v)
    }
}

#[tauri::command]
pub fn lt_dpapi_encrypt(plaintext: String) -> Result<String, String> {
    #[cfg(windows)]
    {
        use base64::Engine;
        let bytes = dpapi_protect(plaintext.as_bytes(), false)?;
        Ok(base64::engine::general_purpose::STANDARD.encode(bytes))
    }
    #[cfg(not(windows))]
    { Ok(plaintext) }
}

#[tauri::command]
pub fn lt_dpapi_decrypt(ciphertext_b64: String) -> Result<String, String> {
    #[cfg(windows)]
    {
        use base64::Engine;
        let bytes = base64::engine::general_purpose::STANDARD.decode(&ciphertext_b64).map_err(|e| e.to_string())?;
        let out = dpapi_protect(&bytes, true)?;
        String::from_utf8(out).map_err(|e| e.to_string())
    }
    #[cfg(not(windows))]
    { Ok(ciphertext_b64) }
}

#[tauri::command]
pub async fn lt_redeem_code(code: String, token: String) -> Result<serde_json::Value, String> {
    let client = lt_client_builder().timeout(std::time::Duration::from_secs(15))
        .build().map_err(|e| e.to_string())?;
    let resp = client.post("https://lua.tools/api/auth/code/redeem")
        .header("Authorization", format!("Bearer {token}"))
        .header("User-Agent", "project-desktop")
        .json(&serde_json::json!({ "code": code }))
        .send().await.map_err(|e| e.to_string())?;
    let status = resp.status();
    let json: serde_json::Value = resp.json().await.unwrap_or(serde_json::json!({}));
    if !status.is_success() {
        let msg = json["error"].as_str().unwrap_or("Ошибка").to_string();
        return Err(msg);
    }
    Ok(json)
}

fn config_path() -> PathBuf {
    let base = std::env::var("LOCALAPPDATA").unwrap_or_else(|_| std::env::temp_dir().to_string_lossy().into_owned());
    PathBuf::from(base).join("project-desktop").join("luatools_config.json")
}

#[tauri::command]
pub fn lt_config_get() -> serde_json::Value {
    let _g = CONFIG_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    std::fs::read_to_string(config_path()).ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or(serde_json::json!({}))
}

#[tauri::command]
pub fn lt_config_set(key: String, value: serde_json::Value) -> Result<(), String> {
    let _g = CONFIG_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let p = config_path();
    let mut cfg = std::fs::read_to_string(&p).ok()
        .and_then(|s| serde_json::from_str::<serde_json::Value>(&s).ok())
        .unwrap_or(serde_json::json!({}));
    if let Some(obj) = cfg.as_object_mut() { obj.insert(key.clone(), value); }
    else {
        let mut m = serde_json::Map::new();
        m.insert(key.clone(), value);
        cfg = serde_json::Value::Object(m);
    }
    if let Some(parent) = p.parent() { let _ = std::fs::create_dir_all(parent); }
    let tmp = p.with_extension("json.tmp");
    std::fs::write(&tmp, serde_json::to_string_pretty(&cfg).unwrap_or_default()).map_err(|e| e.to_string())?;
    let _ = std::fs::remove_file(&p);
    std::fs::rename(&tmp, &p).map_err(|e| e.to_string())?;
    if key == "steam_path_override" {
        if let Ok(mut sc) = STEAM_PATH_CACHE.lock() { *sc = None; }
    }
    Ok(())
}

#[tauri::command]
pub fn lt_list_autoupdate_appids() -> Result<Vec<u64>, String> {
    let installed = lt_list_installed()?;
    let mut out = Vec::new();
    for item in installed {
        if let Ok(text) = lt_read_lua(item.app_id) {
            if !has_active_pin(&text) { out.push(item.app_id); }
        }
    }
    Ok(out)
}

const LT_OAUTH_PORT: u16 = 53789;

const LT_CALLBACK_PAGE: &str = "<!doctype html><meta charset=utf-8><title>LuaTools</title>\
<body style=\"font-family:sans-serif;background:#111;color:#eee;text-align:center;padding-top:20vh\">\
<p id=m>Завершаю вход…</p><script>\
fetch('/token',{method:'POST',body:location.hash.slice(1)})\
.then(r=>{document.getElementById('m').textContent=r.ok?'Готово, можно закрыть вкладку.':'Ошибка входа.'})\
.catch(()=>{document.getElementById('m').textContent='Ошибка входа.'});\
</script>";

fn parse_form(s: &str) -> std::collections::HashMap<String, String> {
    s.split('&').filter_map(|kv| {
        let (k, v) = kv.split_once('=')?;
        Some((percent_decode(k), percent_decode(&v.replace('+', " "))))
    }).collect()
}

fn http_reply(stream: &mut std::net::TcpStream, status: &str, ctype: &str, body: &str) {
    let _ = write!(stream, "HTTP/1.1 {status}\r\nContent-Type: {ctype}\r\nContent-Length: {}\r\nConnection: close\r\nCache-Control: no-store\r\n\r\n{body}", body.len());
}

fn oauth_wait(listener: std::net::TcpListener) -> Result<serde_json::Value, String> {
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(300);
    listener.set_nonblocking(true).map_err(|e| e.to_string())?;
    while std::time::Instant::now() < deadline {
        let (mut stream, _) = match listener.accept() {
            Ok(c) => c,
            Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                std::thread::sleep(std::time::Duration::from_millis(150));
                continue;
            }
            Err(e) => return Err(e.to_string()),
        };
        let _ = stream.set_nonblocking(false);
        let _ = stream.set_read_timeout(Some(std::time::Duration::from_secs(5)));
        let mut buf = vec![0u8; 16 * 1024];
        let mut len = 0;
        loop {
            match stream.read(&mut buf[len..]) {
                Ok(0) => break,
                Ok(n) => {
                    len += n;
                    let text = String::from_utf8_lossy(&buf[..len]);
                    if let Some(h_end) = text.find("\r\n\r\n") {
                        let cl = text[..h_end].lines()
                            .find_map(|l| l.to_ascii_lowercase().strip_prefix("content-length:").map(|v| v.trim().parse::<usize>().unwrap_or(0)))
                            .unwrap_or(0);
                        if len >= h_end + 4 + cl || len == buf.len() { break; }
                    }
                    if len == buf.len() { break; }
                }
                Err(_) => break,
            }
        }
        let text = String::from_utf8_lossy(&buf[..len]).into_owned();
        let first = text.lines().next().unwrap_or("");
        if first.starts_with("GET /callback") {
            let query = first.split_whitespace().nth(1).and_then(|p| p.split_once('?')).map(|(_, q)| q).unwrap_or("");
            let q = parse_form(query);
            if let Some(err) = q.get("error_description").or(q.get("error")) {
                http_reply(&mut stream, "200 OK", "text/plain; charset=utf-8", "Вход отменён.");
                return Err(err.clone());
            }
            if let Some(code) = q.get("code") {
                http_reply(&mut stream, "200 OK", "text/plain; charset=utf-8", "Вход выполнен — можно закрыть вкладку.");
                return Ok(serde_json::json!({ "code": code }));
            }
            http_reply(&mut stream, "200 OK", "text/html; charset=utf-8", LT_CALLBACK_PAGE);
        } else if first.starts_with("POST /token") {
            let body = text.split_once("\r\n\r\n").map(|(_, b)| b).unwrap_or("");
            let f = parse_form(body.trim());
            if let Some(err) = f.get("error_description").or(f.get("error")) {
                http_reply(&mut stream, "400 Bad Request", "text/plain", "error");
                return Err(err.clone());
            }
            let Some(access) = f.get("access_token").filter(|v| !v.is_empty()) else {
                http_reply(&mut stream, "400 Bad Request", "text/plain", "no token");
                continue;
            };
            http_reply(&mut stream, "200 OK", "text/plain", "ok");
            let expires_in: u64 = f.get("expires_in").and_then(|v| v.parse().ok()).unwrap_or(3600);
            let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
            return Ok(serde_json::json!({
                "access_token": access,
                "refresh_token": f.get("refresh_token"),
                "expires_at": now + expires_in,
            }));
        } else {
            http_reply(&mut stream, "404 Not Found", "text/plain", "");
        }
    }
    Err("Время ожидания входа истекло".into())
}

#[tauri::command]
pub async fn lt_oauth_login(app: tauri::AppHandle, login_url: String) -> Result<serde_json::Value, String> {
    use tauri_plugin_opener::OpenerExt;
    if !login_url.starts_with("https://") { return Err("Некорректный адрес входа".into()); }
    let listener = std::net::TcpListener::bind(("127.0.0.1", LT_OAUTH_PORT))
        .map_err(|e| format!("Порт {LT_OAUTH_PORT} занят: {e}"))?;
    app.opener().open_url(&login_url, None::<&str>).map_err(|e| e.to_string())?;
    tauri::async_runtime::spawn_blocking(move || oauth_wait(listener))
        .await.map_err(|e| e.to_string())?
}

const LT_HTTP_HOSTS: &[&str] = &["store.steampowered.com", "lua.tools", "db.lua.tools", "167.235.229.108", "api.steamcmd.net"];

fn lt_http_allowed(url: &reqwest::Url) -> bool {
    if !matches!(url.scheme(), "https" | "http") { return false; }
    let Some(host) = url.host_str() else { return false };
    if LT_HTTP_HOSTS.iter().any(|h| h.eq_ignore_ascii_case(host)) { return true; }
    let cfg = lt_config_get();
    ["api_base", "manifest_backend_url", "supabase_url"].iter()
        .filter_map(|k| cfg[*k].as_str())
        .filter_map(|v| reqwest::Url::parse(v).ok())
        .any(|u| u.host_str().map(|h| h.eq_ignore_ascii_case(host)).unwrap_or(false))
}

#[derive(Serialize)]
pub struct LtHttpResponse {
    pub status: u16,
    pub headers: std::collections::HashMap<String, String>,
    pub body: String,
}

#[tauri::command]
pub async fn lt_http(
    method: Option<String>,
    url: String,
    headers: Option<std::collections::HashMap<String, String>>,
    body: Option<String>,
) -> Result<LtHttpResponse, String> {
    let parsed = reqwest::Url::parse(&url).map_err(|e| e.to_string())?;
    if !lt_http_allowed(&parsed) {
        return Err(format!("Хост не разрешён: {}", parsed.host_str().unwrap_or("?")));
    }
    let client = lt_client_builder()
        .timeout(std::time::Duration::from_secs(30))
        .redirect(reqwest::redirect::Policy::custom(|attempt| {
            if attempt.previous().len() >= 10 || !lt_http_allowed(attempt.url()) {
                attempt.stop()
            } else {
                attempt.follow()
            }
        }))
        .build().map_err(|e| e.to_string())?;
    let m = reqwest::Method::from_bytes(method.as_deref().unwrap_or("GET").to_uppercase().as_bytes())
        .map_err(|e| e.to_string())?;
    let headers = headers.unwrap_or_default();
    let mut rb = client.request(m, parsed);
    if !headers.keys().any(|k| k.eq_ignore_ascii_case("user-agent")) {
        rb = rb.header("User-Agent", "project-desktop");
    }
    for (k, v) in headers { rb = rb.header(k, v); }
    if let Some(b) = body { rb = rb.body(b); }
    let resp = rb.send().await.map_err(|e| e.to_string())?;
    let status = resp.status().as_u16();
    let headers = resp.headers().iter()
        .filter_map(|(k, v)| v.to_str().ok().map(|v| (k.as_str().to_ascii_lowercase(), v.to_string())))
        .collect();
    let body = resp.text().await.unwrap_or_default();
    Ok(LtHttpResponse { status, headers, body })
}

fn variant_safe_name(name: &str) -> String {
    name.chars().map(|c| if c.is_alphanumeric() || c == '-' || c == '_' { c } else { '_' }).collect()
}

#[tauri::command]
pub fn lt_rename_variant(app_id: u64, from: String, to: String) -> Result<(), String> {
    let steam = steam_path_from_registry().ok_or("Steam не найден")?;
    let dir = variants_dir(&steam, app_id);
    let (from_s, to_s) = (variant_safe_name(&from), variant_safe_name(to.trim()));
    if to_s.is_empty() { return Err("Пустое имя".into()); }
    let src = dir.join(format!("{from_s}.lua"));
    let dst = dir.join(format!("{to_s}.lua"));
    if !src.exists() { return Err("Пресет не найден".into()); }
    if dst.exists() { return Err("Пресет с таким именем уже есть".into()); }
    std::fs::rename(&src, &dst).map_err(|e| e.to_string())
}

fn kv_read_cstr(b: &[u8], pos: &mut usize) -> Result<String, String> {
    let start = *pos;
    let len = b.get(start..).and_then(|s| s.iter().position(|&c| c == 0)).ok_or("KeyValues: строка без конца")?;
    *pos = start + len + 1;
    Ok(String::from_utf8_lossy(&b[start..start + len]).into_owned())
}

fn kv_take<'a>(b: &'a [u8], pos: &mut usize, n: usize) -> Result<&'a [u8], String> {
    if *pos + n > b.len() { return Err("KeyValues: обрезанный файл".into()); }
    let v = &b[*pos..*pos + n];
    *pos += n;
    Ok(v)
}

fn kv_parse_binary(b: &[u8], pos: &mut usize, depth: u32) -> Result<serde_json::Value, String> {
    if depth > 64 { return Err("KeyValues: слишком глубокая вложенность".into()); }
    let mut map = serde_json::Map::new();
    while *pos < b.len() {
        let t = b[*pos];
        *pos += 1;
        if t == 8 || t == 11 { return Ok(serde_json::Value::Object(map)); }
        let key = kv_read_cstr(b, pos)?;
        let val = match t {
            0 => kv_parse_binary(b, pos, depth + 1)?,
            1 => serde_json::Value::String(kv_read_cstr(b, pos)?),
            2 | 4 | 6 => {
                let v = kv_take(b, pos, 4)?;
                serde_json::json!(i32::from_le_bytes([v[0], v[1], v[2], v[3]]))
            }
            3 => {
                let v = kv_take(b, pos, 4)?;
                serde_json::json!(f32::from_le_bytes([v[0], v[1], v[2], v[3]]) as f64)
            }
            5 => {
                let mut units: Vec<u16> = Vec::new();
                loop {
                    let v = kv_take(b, pos, 2)?;
                    let u = u16::from_le_bytes([v[0], v[1]]);
                    if u == 0 { break; }
                    units.push(u);
                }
                serde_json::Value::String(String::from_utf16_lossy(&units))
            }
            7 => {
                let v = kv_take(b, pos, 8)?;
                serde_json::json!(u64::from_le_bytes([v[0], v[1], v[2], v[3], v[4], v[5], v[6], v[7]]))
            }
            10 => {
                let v = kv_take(b, pos, 8)?;
                serde_json::json!(i64::from_le_bytes([v[0], v[1], v[2], v[3], v[4], v[5], v[6], v[7]]))
            }
            other => return Err(format!("KeyValues: неизвестный тип {other}")),
        };
        map.insert(key, val);
    }
    Ok(serde_json::Value::Object(map))
}

fn kv_read_file(path: &Path) -> Option<serde_json::Value> {
    let bytes = std::fs::read(path).ok()?;
    let mut pos = 0;
    kv_parse_binary(&bytes, &mut pos, 0).ok()
}

fn steam_user_dir(steam: &str) -> Option<(String, PathBuf)> {
    let root = PathBuf::from(steam).join("userdata");
    std::fs::read_dir(&root).ok()?
        .flatten()
        .filter(|e| e.file_name().to_string_lossy().chars().all(|c| c.is_ascii_digit()))
        .filter_map(|e| {
            let lc = e.path().join("config").join("localconfig.vdf");
            let mtime = std::fs::metadata(&lc).and_then(|m| m.modified()).ok()?;
            Some((mtime, e.file_name().to_string_lossy().into_owned(), e.path()))
        })
        .max_by_key(|(t, _, _)| *t)
        .map(|(_, id, p)| (id, p))
}

#[derive(Serialize)]
pub struct GameStatsData {
    pub account_id: Option<String>,
    pub schema: Option<serde_json::Value>,
    pub user: Option<serde_json::Value>,
}

#[tauri::command]
pub fn lt_game_stats(app_id: u64) -> Result<GameStatsData, String> {
    let steam = steam_path_from_registry().ok_or("Steam не найден")?;
    let dir = PathBuf::from(&steam).join("appcache").join("stats");
    let schema = kv_read_file(&dir.join(format!("UserGameStatsSchema_{app_id}.bin")));
    let account = steam_user_dir(&steam).map(|(id, _)| id);
    let user = account.as_ref()
        .and_then(|a| kv_read_file(&dir.join(format!("UserGameStats_{a}_{app_id}.bin"))));
    Ok(GameStatsData { account_id: account, schema, user })
}

#[derive(Serialize)]
pub struct WebAchievement {
    pub name: String,
    pub desc: String,
    pub icon: String,
    pub got: bool,
    pub hidden: bool,
    pub time: u64,
}

// Fallback used when Steam has not cached UserGameStatsSchema locally (common for
// lua-manifest games): read the public achievements list from the owner's Steam
// community profile XML. View-only; needs the profile to be public.
#[tauri::command]
pub async fn lt_game_stats_web(app_id: u64, lang: Option<String>) -> Result<Vec<WebAchievement>, String> {
    let steam = steam_path_from_registry().ok_or("Steam не найден")?;
    let account = steam_user_dir(&steam).map(|(id, _)| id).ok_or("Нет профиля Steam")?;
    let acc_id: u64 = account.parse().map_err(|_| "Некорректный ID профиля")?;
    let steam_id64 = 76561197960265728u64 + acc_id;
    let lang = lang.unwrap_or_else(|| "russian".into());
    let lang: String = lang.chars().filter(|c| c.is_ascii_alphabetic()).collect();
    let url = format!(
        "https://steamcommunity.com/profiles/{steam_id64}/stats/{app_id}/?tab=achievements&xml=1&l={lang}"
    );
    let client = lt_client_builder().timeout(std::time::Duration::from_secs(15))
        .build().map_err(|e| e.to_string())?;
    let resp = client.get(&url)
        .header("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64)")
        .send().await.map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        return Err(format!("Steam Community HTTP {}", resp.status()));
    }
    let body = resp.text().await.map_err(|e| e.to_string())?;
    if body.contains("<privacyState>") && !body.contains("<privacyState>public</privacyState>") {
        return Err("Профиль Steam закрыт — достижения недоступны".into());
    }
    Ok(parse_community_achievements(&body))
}

fn cdata_tag(block: &str, tag: &str) -> String {
    let open = format!("<{tag}>");
    let close = format!("</{tag}>");
    let Some(s) = block.find(&open) else { return String::new() };
    let s = s + open.len();
    let Some(e) = block[s..].find(&close) else { return String::new() };
    let mut inner = block[s..s + e].trim();
    inner = inner.strip_prefix("<![CDATA[").unwrap_or(inner);
    inner = inner.strip_suffix("]]>").unwrap_or(inner);
    inner.trim().to_string()
}

fn parse_community_achievements(xml: &str) -> Vec<WebAchievement> {
    let mut out = Vec::new();
    let mut rest = xml;
    while let Some(start) = rest.find("<achievement ") {
        rest = &rest[start..];
        let Some(end) = rest.find("</achievement>") else { break };
        let block = &rest[..end];
        rest = &rest[end + "</achievement>".len()..];
        let open_tag = &block[..block.find('>').unwrap_or(block.len())];
        let got = open_tag.contains("closed=\"1\"") || block.contains("<unlockTimestamp>");
        let time = cdata_tag(block, "unlockTimestamp").parse::<u64>().unwrap_or(0);
        let icon = if got { cdata_tag(block, "iconClosed") } else { cdata_tag(block, "iconOpen") };
        let name = cdata_tag(block, "name");
        let desc = cdata_tag(block, "description");
        let hidden = open_tag.contains("protected=\"1\"") || (name.is_empty() && desc.is_empty());
        out.push(WebAchievement { name, desc, icon, got, hidden, time });
    }
    out
}

enum VdfTok {
    Str { start: usize, end: usize, text: String },
    Open(usize),
    Close,
}

fn vdf_tokens(s: &str) -> Vec<VdfTok> {
    let b = s.as_bytes();
    let mut out = Vec::new();
    let mut i = 0;
    while i < b.len() {
        match b[i] {
            b'"' => {
                let start = i + 1;
                let mut j = start;
                let mut text: Vec<u8> = Vec::new();
                while j < b.len() && b[j] != b'"' {
                    if b[j] == b'\\' && j + 1 < b.len() {
                        text.push(b[j + 1]);
                        j += 2;
                        continue;
                    }
                    text.push(b[j]);
                    j += 1;
                }
                out.push(VdfTok::Str { start, end: j, text: String::from_utf8_lossy(&text).into_owned() });
                i = j + 1;
            }
            b'{' => { out.push(VdfTok::Open(i)); i += 1; }
            b'}' => { out.push(VdfTok::Close); i += 1; }
            b'/' if i + 1 < b.len() && b[i + 1] == b'/' => {
                while i < b.len() && b[i] != b'\n' { i += 1; }
            }
            _ => i += 1,
        }
    }
    out
}

struct AppBlock {
    open: usize,
    playtime: Option<(usize, usize, String)>,
    last_played: Option<String>,
    launch_options: Option<(usize, usize, String)>,
}

fn vdf_find_app_block(s: &str, app_id: u64) -> Option<AppBlock> {
    let toks = vdf_tokens(s);
    let app = app_id.to_string();
    let mut path: Vec<String> = Vec::new();
    let mut depth_inside: Option<usize> = None;
    let mut result: Option<AppBlock> = None;
    let mut i = 0;
    while i < toks.len() {
        match &toks[i] {
            VdfTok::Str { text, .. } => {
                match toks.get(i + 1) {
                    Some(VdfTok::Open(pos)) => {
                        path.push(text.clone());
                        let n = path.len();
                        if depth_inside.is_none() && n >= 3 && path[n - 1] == app
                            && path[n - 2].eq_ignore_ascii_case("apps")
                            && path[n - 3].eq_ignore_ascii_case("steam")
                        {
                            depth_inside = Some(n);
                            result = Some(AppBlock { open: *pos, playtime: None, last_played: None, launch_options: None });
                        }
                        i += 2;
                    }
                    Some(VdfTok::Str { start, end, text: val }) => {
                        if let (Some(d), Some(r)) = (depth_inside, result.as_mut()) {
                            if path.len() == d {
                                if text.eq_ignore_ascii_case("Playtime") { r.playtime = Some((*start, *end, val.clone())); }
                                if text.eq_ignore_ascii_case("LastPlayed") { r.last_played = Some(val.clone()); }
                                if text.eq_ignore_ascii_case("LaunchOptions") { r.launch_options = Some((*start, *end, val.clone())); }
                            }
                        }
                        i += 2;
                    }
                    _ => i += 1,
                }
            }
            VdfTok::Open(_) => { path.push(String::new()); i += 1; }
            VdfTok::Close => {
                if depth_inside == Some(path.len()) { return result; }
                path.pop();
                i += 1;
            }
        }
    }
    result
}

fn localconfig_path(steam: &str) -> Result<PathBuf, String> {
    let (_, dir) = steam_user_dir(steam).ok_or("Не найден профиль Steam (userdata)")?;
    Ok(dir.join("config").join("localconfig.vdf"))
}

#[derive(Serialize)]
pub struct PlaytimeInfo {
    pub minutes: Option<u64>,
    pub last_played: Option<u64>,
    pub known: bool,
    pub steam_running: bool,
}

#[tauri::command]
pub fn lt_get_playtime(app_id: u64) -> Result<PlaytimeInfo, String> {
    let steam = steam_path_from_registry().ok_or("Steam не найден")?;
    let text = std::fs::read_to_string(localconfig_path(&steam)?).map_err(|e| format!("localconfig.vdf: {e}"))?;
    let block = vdf_find_app_block(&text, app_id);
    let minutes = block.as_ref().and_then(|b| b.playtime.as_ref()).and_then(|(_, _, v)| v.parse().ok());
    let last_played = block.as_ref().and_then(|b| b.last_played.as_ref()).and_then(|v| v.parse().ok());
    Ok(PlaytimeInfo { minutes, last_played, known: block.is_some(), steam_running: is_steam_running() })
}

fn vdf_escape(v: &str) -> String { v.replace('\\', "\\\\").replace('"', "\\\"") }

fn write_app_value(path: &Path, app_id: u64, key: &str, value: &str) -> Result<(), String> {
    let text = std::fs::read_to_string(path).map_err(|e| format!("localconfig.vdf: {e}"))?;
    let block = vdf_find_app_block(&text, app_id)
        .ok_or("Steam ещё не записал данные об этой игре — запустите её хотя бы раз")?;
    let existing = if key == "LaunchOptions" { &block.launch_options } else { &block.playtime };
    let value = vdf_escape(value);
    let new_text = match existing {
        Some((start, end, _)) => format!("{}{}{}", &text[..*start], value, &text[*end..]),
        None => {
            let line_start = text[..block.open].rfind('\n').map(|p| p + 1).unwrap_or(0);
            let indent: String = text[line_start..block.open].chars().take_while(|c| c.is_whitespace()).collect();
            let at = block.open + 1;
            format!("{}\n{}\t\"{}\"\t\t\"{}\"{}", &text[..at], indent, key, value, &text[at..])
        }
    };
    let bak = path.with_extension("vdf.ltbak");
    if !bak.exists() {
        let _ = std::fs::copy(path, &bak);
    }
    let tmp = path.with_extension("vdf.lttmp");
    std::fs::write(&tmp, new_text).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, path).map_err(|e| e.to_string())
}

fn write_playtime(path: &Path, app_id: u64, minutes: u64) -> Result<(), String> {
    write_app_value(path, app_id, "Playtime", &minutes.to_string())
}

#[tauri::command]
pub async fn lt_set_playtime(app_id: u64, minutes: u64) -> Result<(), String> {
    if minutes > 100_000_000 { return Err("Слишком большое значение".into()); }
    let steam = steam_path_from_registry().ok_or("Steam не найден")?;
    let path = localconfig_path(&steam)?;
    let was_running = stop_steam().await;
    let res = write_playtime(&path, app_id, minutes);
    if was_running { start_steam(&steam); }
    res
}

#[tauri::command]
pub fn lt_get_launch_options(app_id: u64) -> Result<Option<String>, String> {
    let steam = steam_path_from_registry().ok_or("Steam не найден")?;
    let text = std::fs::read_to_string(localconfig_path(&steam)?).map_err(|e| format!("localconfig.vdf: {e}"))?;
    Ok(vdf_find_app_block(&text, app_id).and_then(|b| b.launch_options.map(|(_, _, v)| v)))
}

#[tauri::command]
pub async fn lt_set_launch_options(app_id: u64, value: String) -> Result<(), String> {
    if value.len() > 4096 || value.contains(['\n', '\r']) { return Err("Недопустимые параметры".into()); }
    let steam = steam_path_from_registry().ok_or("Steam не найден")?;
    let path = localconfig_path(&steam)?;
    let was_running = stop_steam().await;
    let res = write_app_value(&path, app_id, "LaunchOptions", &value);
    if was_running { start_steam(&steam); }
    res
}

struct ExtTool { key: &'static str, repo: &'static str, exe: &'static str, files: &'static [&'static str], zip: Option<&'static str> }

const EXT_TOOLS: &[ExtTool] = &[
    ExtTool { key: "cloudredirect", repo: "madoiscool/CloudRedirect", exe: "CloudRedirect.exe", files: &["CloudRedirect.exe", "cloud_redirect.dll"], zip: None },
    ExtTool { key: "steamautocrack", repo: "SteamAutoCracks/Steam-auto-crack", exe: "SteamAutoCrack.exe", files: &[], zip: Some("SteamAutoCrack.zip") },
];

fn ext_tool(key: &str) -> Result<&'static ExtTool, String> {
    EXT_TOOLS.iter().find(|t| t.key == key).ok_or_else(|| format!("Неизвестный инструмент: {key}"))
}

fn ext_tool_dir(t: &ExtTool) -> PathBuf {
    let base = std::env::var("LOCALAPPDATA").unwrap_or_else(|_| std::env::temp_dir().to_string_lossy().into_owned());
    PathBuf::from(base).join("project-desktop").join(t.key)
}

fn ext_tool_exe(t: &ExtTool) -> Option<PathBuf> {
    fn walk(dir: &Path, name: &str, depth: u8) -> Option<PathBuf> {
        let rd = std::fs::read_dir(dir).ok()?;
        let mut subdirs = vec![];
        for e in rd.flatten() {
            let p = e.path();
            if p.is_dir() { subdirs.push(p); }
            else if p.file_name().map(|f| f.to_string_lossy().eq_ignore_ascii_case(name)).unwrap_or(false) { return Some(p); }
        }
        if depth == 0 { return None; }
        subdirs.iter().find_map(|d| walk(d, name, depth - 1))
    }
    walk(&ext_tool_dir(t), t.exe, 2)
}

#[derive(Serialize)]
pub struct ExtToolInfo { pub installed: bool, pub version: Option<String> }

#[tauri::command]
pub fn lt_tool_info(tool: String) -> Result<ExtToolInfo, String> {
    let t = ext_tool(&tool)?;
    let version = std::fs::read_to_string(ext_tool_dir(t).join("version.txt")).ok().map(|s| s.trim().to_string());
    Ok(ExtToolInfo { installed: ext_tool_exe(t).is_some(), version })
}

async fn gh_latest_tag(client: &reqwest::Client, repo: &str) -> Result<String, String> {
    let resp = client.get(format!("https://github.com/{repo}/releases/latest"))
        .header("User-Agent", "project-desktop").send().await.map_err(|e| e.to_string())?;
    let url = resp.url().clone();
    let segs: Vec<&str> = url.path_segments().map(|s| s.collect()).unwrap_or_default();
    match segs.iter().position(|s| *s == "tag") {
        Some(i) if i + 1 < segs.len() => Ok(segs[i + 1].to_string()),
        _ => Err("GitHub: не удалось узнать последнюю версию".into()),
    }
}

#[tauri::command]
pub async fn lt_tool_latest(tool: String) -> Result<String, String> {
    let t = ext_tool(&tool)?;
    let client = lt_client_builder().timeout(std::time::Duration::from_secs(20)).build().map_err(|e| e.to_string())?;
    gh_latest_tag(&client, t.repo).await
}

#[tauri::command]
pub async fn lt_tool_install(tool: String) -> Result<String, String> {
    let t = ext_tool(&tool)?;
    let client = lt_client_builder().timeout(std::time::Duration::from_secs(600)).build().map_err(|e| e.to_string())?;
    let tag = gh_latest_tag(&client, t.repo).await.unwrap_or_else(|_| "latest".into());
    let asset = |name: &str| format!("https://github.com/{}/releases/latest/download/{name}", t.repo);

    let dir = ext_tool_dir(t);
    let staging = dir.with_extension("new");
    let _ = std::fs::remove_dir_all(&staging);
    std::fs::create_dir_all(&staging).map_err(|e| e.to_string())?;
    let fail = |e: String| { let _ = std::fs::remove_dir_all(&staging); e };

    for name in t.files {
        let bytes = gh_download(&client, &asset(name)).await.map_err(&fail)?;
        if let Ok(sum) = gh_download(&client, &asset(&format!("{name}.sha256"))).await {
            let sum = String::from_utf8_lossy(&sum).to_lowercase();
            let want = sum.split_whitespace().next().unwrap_or("");
            if want.len() == 64 && want != sha256_hex(&bytes) {
                return Err(fail(format!("{name}: контрольная сумма не совпала — файл повреждён или подменён")));
            }
        }
        std::fs::write(staging.join(name), &bytes).map_err(|e| fail(e.to_string()))?;
    }
    if let Some(zip_name) = t.zip {
        let bytes = gh_download(&client, &asset(zip_name)).await.map_err(&fail)?;
        let mut archive = zip::ZipArchive::new(std::io::Cursor::new(bytes)).map_err(|e| fail(e.to_string()))?;
        for i in 0..archive.len() {
            let mut entry = archive.by_index(i).map_err(|e| fail(e.to_string()))?;
            if entry.is_dir() { continue; }
            let Some((out_path, _)) = zip_entry_dest(&staging, &entry) else { continue };
            if let Some(p) = out_path.parent() { let _ = std::fs::create_dir_all(p); }
            let mut buf = vec![];
            std::io::Read::read_to_end(&mut entry, &mut buf).map_err(|e| fail(e.to_string()))?;
            std::fs::write(&out_path, &buf).map_err(|e| fail(e.to_string()))?;
        }
    }
    let _ = std::fs::write(staging.join("version.txt"), &tag);
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::rename(&staging, &dir).map_err(|e| format!("Не удалось заменить папку (инструмент запущен?): {e}"))?;
    if ext_tool_exe(t).is_none() { return Err(format!("{} не найден в релизе {tag}", t.exe)); }
    Ok(tag)
}

#[tauri::command]
pub fn lt_tool_launch(tool: String) -> Result<(), String> {
    let t = ext_tool(&tool)?;
    let exe = ext_tool_exe(t).ok_or("Инструмент не установлен")?;
    std::process::Command::new(&exe)
        .current_dir(exe.parent().unwrap_or(Path::new(".")))
        .spawn().map(|_| ()).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn lt_find_game_exes(app_id: u64) -> Result<Vec<String>, String> {
    let info = lt_game_install_path(app_id);
    let root = PathBuf::from(info.path.ok_or("Игра не установлена")?);
    const SKIP: &[&str] = &["unins", "crash", "redist", "vcredist", "dxsetup", "dotnet", "ue4prereq", "launcherhelper", "easyanticheat", "battleye", "cefprocess", "setup"];
    let mut found: Vec<(u64, PathBuf)> = vec![];
    fn walk(dir: &Path, depth: u8, out: &mut Vec<(u64, PathBuf)>) {
        let Ok(rd) = std::fs::read_dir(dir) else { return };
        for e in rd.flatten() {
            let p = e.path();
            if p.is_dir() {
                if depth > 0 { walk(&p, depth - 1, out); }
            } else if p.extension().map(|x| x.eq_ignore_ascii_case("exe")).unwrap_or(false) {
                out.push((e.metadata().map(|m| m.len()).unwrap_or(0), p));
            }
        }
    }
    walk(&root, 3, &mut found);
    found.retain(|(_, p)| {
        let n = p.file_name().map(|f| f.to_string_lossy().to_lowercase()).unwrap_or_default();
        !SKIP.iter().any(|s| n.contains(s)) && !n.ends_with(".unpacked.exe")
    });
    found.sort_by(|a, b| b.0.cmp(&a.0));
    Ok(found.into_iter().take(10).map(|(_, p)| p.to_string_lossy().into_owned()).collect())
}

const STORE_CDP_PORT: u16 = 8080;
static STORE_LOOP: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
static STORE_STATUS: std::sync::Mutex<Vec<(u64, String)>> = std::sync::Mutex::new(Vec::new());

const STORE_INJECT_JS: &str = r##"(() => {
  const m = location.href.match(/store\.steampowered\.com\/app\/(\d+)/);
  if (!m) return;
  if (!window.__ltp) {
    window.__ltp = { q: [] };
    const add = () => {
      if (document.getElementById("ltp-add")) return;
      const host = document.querySelector("#queueActionsCtn") || document.querySelector(".game_area_purchase_game");
      if (!host) return;
      const b = document.createElement("a");
      b.id = "ltp-add";
      b.className = "btnv6_blue_hoverfade btn_medium";
      b.style.marginLeft = "6px";
      b.href = "#";
      const s = document.createElement("span");
      s.textContent = "Добавить в LuaProject";
      b.appendChild(s);
      b.addEventListener("click", e => { e.preventDefault(); window.__ltp.q.push(m[1]); s.textContent = "Отправлено…"; });
      host.appendChild(b);
    };
    add();
    new MutationObserver(add).observe(document.documentElement, { childList: true, subtree: true });
  }
  window.__ltpSet = (id, text) => { const b = document.getElementById("ltp-add"); if (b && m[1] === String(id)) b.firstChild.textContent = text; };
})();"##;

fn cdp_http_get(path: &str) -> Result<String, String> {
    use std::io::{Read, Write};
    let mut s = std::net::TcpStream::connect_timeout(&([127, 0, 0, 1], STORE_CDP_PORT).into(), std::time::Duration::from_secs(2))
        .map_err(|e| e.to_string())?;
    s.set_read_timeout(Some(std::time::Duration::from_secs(5))).ok();
    write!(s, "GET {path} HTTP/1.0\r\nHost: 127.0.0.1:{STORE_CDP_PORT}\r\n\r\n").map_err(|e| e.to_string())?;
    let mut buf = Vec::new();
    s.read_to_end(&mut buf).map_err(|e| e.to_string())?;
    let text = String::from_utf8_lossy(&buf).into_owned();
    Ok(text.split_once("\r\n\r\n").map(|(_, b)| b.to_string()).unwrap_or_default())
}

struct Ws(std::net::TcpStream);

impl Ws {
    fn connect(url: &str) -> Result<Ws, String> {
        use std::io::{Read, Write};
        let rest = url.strip_prefix("ws://").ok_or("bad ws url")?;
        let (hostport, path) = rest.split_once('/').ok_or("bad ws url")?;
        if hostport != format!("127.0.0.1:{STORE_CDP_PORT}") && hostport != format!("localhost:{STORE_CDP_PORT}") {
            return Err("unexpected ws host".into());
        }
        let mut s = std::net::TcpStream::connect_timeout(&([127, 0, 0, 1], STORE_CDP_PORT).into(), std::time::Duration::from_secs(2))
            .map_err(|e| e.to_string())?;
        s.set_read_timeout(Some(std::time::Duration::from_secs(5))).ok();
        let nonce = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
        use base64::Engine;
        let key = base64::engine::general_purpose::STANDARD.encode(nonce.to_le_bytes());
        write!(s, "GET /{path} HTTP/1.1\r\nHost: {hostport}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\n\r\n")
            .map_err(|e| e.to_string())?;
        let mut head = Vec::new();
        let mut byte = [0u8; 1];
        while !head.ends_with(b"\r\n\r\n") {
            s.read_exact(&mut byte).map_err(|e| e.to_string())?;
            head.push(byte[0]);
            if head.len() > 8192 { return Err("ws handshake too long".into()); }
        }
        if !head.starts_with(b"HTTP/1.1 101") { return Err("ws handshake refused".into()); }
        Ok(Ws(s))
    }

    fn send_text(&mut self, text: &str) -> Result<(), String> {
        use std::io::Write;
        let payload = text.as_bytes();
        let mut frame = vec![0x81u8];
        let len = payload.len();
        if len < 126 { frame.push(0x80 | len as u8); }
        else if len <= 0xFFFF { frame.push(0x80 | 126); frame.extend_from_slice(&(len as u16).to_be_bytes()); }
        else { frame.push(0x80 | 127); frame.extend_from_slice(&(len as u64).to_be_bytes()); }
        let mask: [u8; 4] = (std::process::id() ^ 0x5a3c_9e17).to_le_bytes();
        frame.extend_from_slice(&mask);
        frame.extend(payload.iter().enumerate().map(|(i, b)| b ^ mask[i % 4]));
        self.0.write_all(&frame).map_err(|e| e.to_string())
    }

    fn read_text(&mut self) -> Result<String, String> {
        use std::io::Read;
        let mut msg = Vec::new();
        loop {
            let mut h = [0u8; 2];
            self.0.read_exact(&mut h).map_err(|e| e.to_string())?;
            let fin = h[0] & 0x80 != 0;
            let opcode = h[0] & 0x0F;
            let mut len = (h[1] & 0x7F) as u64;
            if len == 126 { let mut b = [0u8; 2]; self.0.read_exact(&mut b).map_err(|e| e.to_string())?; len = u16::from_be_bytes(b) as u64; }
            else if len == 127 { let mut b = [0u8; 8]; self.0.read_exact(&mut b).map_err(|e| e.to_string())?; len = u64::from_be_bytes(b); }
            if len > 64 * 1024 * 1024 { return Err("ws frame too large".into()); }
            let mut mask = [0u8; 4];
            if h[1] & 0x80 != 0 { self.0.read_exact(&mut mask).map_err(|e| e.to_string())?; }
            let mut data = vec![0u8; len as usize];
            self.0.read_exact(&mut data).map_err(|e| e.to_string())?;
            if h[1] & 0x80 != 0 { for (i, b) in data.iter_mut().enumerate() { *b ^= mask[i % 4]; } }
            match opcode {
                0x8 => return Err("ws closed".into()),
                0x9 | 0xA => continue,
                _ => msg.extend_from_slice(&data),
            }
            if fin { return Ok(String::from_utf8_lossy(&msg).into_owned()); }
        }
    }
}

fn cdp_eval(ws_url: &str, expr: &str) -> Result<String, String> {
    let mut ws = Ws::connect(ws_url)?;
    let req = serde_json::json!({ "id": 1, "method": "Runtime.evaluate", "params": { "expression": expr, "returnByValue": true } });
    ws.send_text(&req.to_string())?;
    for _ in 0..50 {
        let msg: serde_json::Value = serde_json::from_str(&ws.read_text()?).unwrap_or_default();
        if msg["id"] == 1 { return Ok(msg["result"]["result"]["value"].as_str().unwrap_or("").to_string()); }
    }
    Err("no CDP reply".into())
}

fn store_tick(app: &tauri::AppHandle) {
    let Ok(body) = cdp_http_get("/json") else { return };
    let targets: Vec<serde_json::Value> = serde_json::from_str(&body).unwrap_or_default();
    let statuses: Vec<(u64, String)> = std::mem::take(&mut *STORE_STATUS.lock().unwrap_or_else(|e| e.into_inner()));
    let mut set_js = String::new();
    for (id, text) in &statuses {
        set_js.push_str(&format!("window.__ltpSet&&window.__ltpSet({id},{});", serde_json::Value::String(text.clone())));
    }
    for t in targets {
        let url = t["url"].as_str().unwrap_or("");
        let Some(ws_url) = t["webSocketDebuggerUrl"].as_str() else { continue };
        if t["type"] != "page" || !url.contains("store.steampowered.com/app/") { continue; }
        let expr = format!("{STORE_INJECT_JS}{set_js}(()=>{{const q=(window.__ltp&&window.__ltp.q)||[];if(window.__ltp)window.__ltp.q=[];return q.join(',');}})()");
        if let Ok(v) = cdp_eval(ws_url, &expr) {
            for id in v.split(',').filter_map(|x| x.trim().parse::<u64>().ok()) {
                let _ = app.emit("lt-store-add", id);
            }
        }
    }
}

fn store_loop_start(app: tauri::AppHandle) {
    if STORE_LOOP.swap(true, std::sync::atomic::Ordering::SeqCst) { return; }
    std::thread::spawn(move || {
        while lt_config_get()["store_button"].as_bool().unwrap_or(false) {
            store_tick(&app);
            std::thread::sleep(std::time::Duration::from_millis(1500));
        }
        STORE_LOOP.store(false, std::sync::atomic::Ordering::SeqCst);
    });
}

#[derive(Serialize)]
pub struct StoreButtonState { pub enabled: bool, pub cef_debug: bool }

#[tauri::command]
pub fn lt_store_button_state(app: tauri::AppHandle) -> StoreButtonState {
    let enabled = lt_config_get()["store_button"].as_bool().unwrap_or(false);
    if enabled { store_loop_start(app); }
    StoreButtonState { enabled, cef_debug: cdp_http_get("/json/version").is_ok() }
}

#[tauri::command]
pub async fn lt_store_button_set(app: tauri::AppHandle, enabled: bool) -> Result<(), String> {
    lt_config_set("store_button".into(), serde_json::Value::Bool(enabled))?;
    if enabled {
        if let Some(steam) = steam_path_from_registry() {
            if cdp_http_get("/json/version").is_err() {
                stop_steam().await;
                start_steam(&steam);
            }
        }
        store_loop_start(app);
    }
    Ok(())
}

#[tauri::command]
pub fn lt_store_status(app_id: u64, text: String) {
    let text: String = text.chars().take(80).collect();
    STORE_STATUS.lock().unwrap_or_else(|e| e.into_inner()).push((app_id, text));
}

#[tauri::command]
pub fn lt_steam_update_blocked() -> bool {
    let steam = match steam_path_from_registry() { Some(p) => p, None => return false };
    let cfg_path = PathBuf::from(&steam).join("steam.cfg");
    match std::fs::read_to_string(&cfg_path) {
        Ok(text) => text.lines().any(|l| {
            let l = l.trim().to_lowercase();
            l.starts_with("bootstrapperinhibitall") && l.contains("enable")
        }),
        Err(_) => false,
    }
}

#[tauri::command]
pub fn lt_steam_update_set_blocked(blocked: bool) -> Result<(), String> {
    let steam = steam_path_from_registry().ok_or("Steam не найден")?;
    let cfg_path = PathBuf::from(&steam).join("steam.cfg");
    let existing = std::fs::read_to_string(&cfg_path).unwrap_or_default();
    let mut lines: Vec<String> = existing
        .lines()
        .filter(|l| !l.trim().to_ascii_lowercase().starts_with("bootstrapperinhibitall"))
        .map(|l| l.to_string())
        .collect();
    if blocked {
        lines.push("BootStrapperInhibitAll=enable".to_string());
    }
    if lines.iter().all(|l| l.trim().is_empty()) {
        if cfg_path.exists() {
            std::fs::remove_file(&cfg_path).map_err(|e| e.to_string())?;
        }
        return Ok(());
    }
    std::fs::write(&cfg_path, lines.join("\n") + "\n").map_err(|e| e.to_string())
}

fn find_steam_api_dirs(root: &Path) -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    let mut seen = std::collections::HashSet::new();
    let mut stack: Vec<(PathBuf, usize)> = vec![(root.to_path_buf(), 0)];
    let markers = ["steam_api.dll", "steam_api64.dll", "steam_api_o.dll", "steam_api64_o.dll", "steam_api.dll.bak", "steam_api64.dll.bak"];
    while let Some((dir, depth)) = stack.pop() {
        let Ok(entries) = std::fs::read_dir(&dir) else { continue };
        let mut has_api = false;
        let mut subdirs = Vec::new();
        for entry in entries.flatten() {
            let path = entry.path();
            if let Ok(ft) = entry.file_type() {
                if ft.is_file() {
                    if let Some(name) = path.file_name().and_then(|n| n.to_str()) {
                        if markers.iter().any(|m| name.eq_ignore_ascii_case(m)) { has_api = true; }
                    }
                } else if ft.is_dir() && depth < 5 {
                    subdirs.push((path, depth + 1));
                }
            }
        }
        if has_api && seen.insert(dir.clone()) { dirs.push(dir); }
        stack.extend(subdirs);
    }
    dirs
}

#[tauri::command]
pub async fn lt_smokeapi_install(app_id: u64) -> Result<String, String> {
    let info = lt_game_install_path(app_id);
    let game_dir = PathBuf::from(info.path.ok_or("Игра не установлена")?);
    let targets = find_steam_api_dirs(&game_dir);
    if targets.is_empty() { return Err("steam_api.dll не найден в папке игры".into()); }
    let client = lt_client_builder().timeout(std::time::Duration::from_secs(60)).build().map_err(|e| e.to_string())?;
    let json: serde_json::Value = client.get("https://api.github.com/repos/acidicoala/SmokeAPI/releases/latest")
        .header("User-Agent", "project-desktop").send().await.map_err(|e| e.to_string())?
        .json().await.map_err(|e| e.to_string())?;
    let assets = json["assets"].as_array().ok_or("Нет assets")?;
    let tag = json["tag_name"].as_str().unwrap_or("unknown");

    let mut cache: std::collections::HashMap<String, Vec<u8>> = std::collections::HashMap::new();
    let mut installed = Vec::new();
    for dir in &targets {
        for (original, orig_o, proxy_dll, arch) in [
            ("steam_api.dll", "steam_api_o.dll", "smoke_api32.dll", "32"),
            ("steam_api64.dll", "steam_api64_o.dll", "smoke_api64.dll", "64"),
        ] {
            let orig_path = dir.join(original);
            if !orig_path.exists() { continue; }
            let backup = dir.join(orig_o);
            if !backup.exists() {
                std::fs::copy(&orig_path, &backup).map_err(|e| format!("Бэкап {original}: {e}"))?;
            }
            let zip_name = format!("SmokeAPI_{arch}.zip");
            let zip_asset = assets.iter()
                .find(|a| a["name"].as_str().map(|n| n.eq_ignore_ascii_case(&zip_name)).unwrap_or(false))
                .or_else(|| assets.iter().find(|a| a["name"].as_str().map(|n| {
                    let low = n.to_ascii_lowercase();
                    low.starts_with("smokeapi") && low.ends_with(".zip")
                }).unwrap_or(false)))
                .ok_or_else(|| format!("{zip_name} не найден в релизе"))?;
            let dl_url = zip_asset["browser_download_url"].as_str().ok_or("Нет URL")?;
            let bytes = if let Some(b) = cache.get(dl_url) {
                b.clone()
            } else {
                let b = gh_download(&client, dl_url).await?;
                cache.insert(dl_url.to_string(), b.clone());
                b
            };
            let mut archive = zip::ZipArchive::new(std::io::Cursor::new(bytes)).map_err(|e| e.to_string())?;
            let mut wrote_dll = false;
            for i in 0..archive.len() {
                let mut entry = archive.by_index(i).map_err(|e| e.to_string())?;
                if entry.is_dir() { continue; }
                let fname = Path::new(entry.name()).file_name().map(|f| f.to_string_lossy().into_owned()).unwrap_or_default();
                let dest_name = if fname.eq_ignore_ascii_case(proxy_dll) || fname.eq_ignore_ascii_case(original) {
                    wrote_dll = true;
                    original.to_string()
                } else if fname.to_ascii_lowercase().starts_with("smoke_api") && fname.to_ascii_lowercase().ends_with(".dll") {
                    continue;
                } else {
                    fname.clone()
                };
                let dest = dir.join(&dest_name);
                let mut buf = vec![];
                std::io::Read::read_to_end(&mut entry, &mut buf).map_err(|e| e.to_string())?;
                std::fs::write(&dest, &buf).map_err(|e| format!("{dest_name}: {e}"))?;
            }
            if !wrote_dll {
                return Err(format!("В архиве SmokeAPI не найден {proxy_dll}"));
            }
            installed.push(original.to_string());
        }
    }
    if installed.is_empty() { return Err("steam_api.dll не найден в папке игры".into()); }
    installed.sort();
    installed.dedup();
    Ok(format!("SmokeAPI {tag} установлен для {}", installed.join(", ")))
}

#[tauri::command]
pub fn lt_smokeapi_uninstall(app_id: u64) -> Result<(), String> {
    let info = lt_game_install_path(app_id);
    let game_dir = PathBuf::from(info.path.ok_or("Игра не установлена")?);
    let mut dirs = find_steam_api_dirs(&game_dir);
    if !dirs.iter().any(|d| d == &game_dir) { dirs.push(game_dir); }
    for dir in dirs {
        for (original, orig_o) in [("steam_api.dll", "steam_api_o.dll"), ("steam_api64.dll", "steam_api64_o.dll")] {
            for cand in [orig_o.to_string(), format!("{original}.bak")] {
                let backup = dir.join(&cand);
                if backup.exists() {
                    let _ = std::fs::copy(&backup, dir.join(original));
                    let _ = std::fs::remove_file(&backup);
                }
            }
        }
        for name in ["SmokeAPI.config.json", "SmokeAPI32.config.json", "SmokeAPI64.config.json"] {
            let p = dir.join(name);
            if p.exists() { let _ = std::fs::remove_file(&p); }
        }
    }
    Ok(())
}

#[tauri::command]
pub fn lt_smokeapi_status(app_id: u64) -> bool {
    let info = lt_game_install_path(app_id);
    let game_dir = match info.path { Some(p) => PathBuf::from(p), None => return false };
    let dirs = find_steam_api_dirs(&game_dir);
    let backups = ["steam_api_o.dll", "steam_api64_o.dll", "steam_api.dll.bak", "steam_api64.dll.bak"];
    dirs.iter().any(|dir| backups.iter().any(|n| dir.join(n).exists()))
}

#[derive(Deserialize)]
pub struct DlcEntry { pub id: u64, pub name: Option<String> }

#[tauri::command]
pub fn lt_smokeapi_write_config(app_id: u64, unlock_all: bool, dlcs: Vec<DlcEntry>, logging: Option<bool>) -> Result<String, String> {
    let info = lt_game_install_path(app_id);
    let game_dir = PathBuf::from(info.path.ok_or("Игра не установлена")?);
    let mut override_dlc_status = serde_json::Map::new();
    let mut dlc_map = serde_json::Map::new();
    for d in &dlcs {
        let key = d.id.to_string();
        let label = d.name.as_deref().map(str::trim).filter(|s| !s.is_empty()).map(String::from)
            .unwrap_or_else(|| format!("DLC {}", d.id));
        dlc_map.insert(key.clone(), serde_json::Value::String(label));
        if !unlock_all {
            override_dlc_status.insert(key, serde_json::Value::String("unlocked".to_string()));
        }
    }
    let mut extra_dlcs = serde_json::Map::new();
    if !dlc_map.is_empty() && app_id != 0 {
        extra_dlcs.insert(app_id.to_string(), serde_json::json!({ "dlcs": dlc_map }));
    }
    let cfg = serde_json::json!({
        "$version": 4,
        "logging": logging.unwrap_or(false),
        "log_steam_http": false,
        "default_app_status": if unlock_all { "unlocked" } else { "original" },
        "override_app_status": {},
        "override_dlc_status": override_dlc_status,
        "auto_inject_inventory": true,
        "extra_inventory_items": [],
        "extra_dlcs": extra_dlcs,
    });
    let text = serde_json::to_string_pretty(&cfg).map_err(|e| e.to_string())?;
    let mut dirs = find_steam_api_dirs(&game_dir);
    if dirs.is_empty() { dirs.push(game_dir); }
    let mut count = 0usize;
    for dir in dirs {
        let p = dir.join("SmokeAPI.config.json");
        std::fs::write(&p, &text).map_err(|e| format!("SmokeAPI.config.json: {e}"))?;
        count += 1;
    }
    Ok(if count > 1 { format!("Записано: SmokeAPI.config.json ({count} шт.)") } else { "Записано: SmokeAPI.config.json".to_string() })
}

#[tauri::command]
pub async fn lt_creamapi_install(app_id: u64) -> Result<String, String> {
    let info = lt_game_install_path(app_id);
    info.path.ok_or("Игра не установлена")?; // CreamInstaller finds the folder itself; only check the game is installed
    let client = lt_client_builder().timeout(std::time::Duration::from_secs(60)).build().map_err(|e| e.to_string())?;
    let json: serde_json::Value = client.get("https://api.github.com/repos/acidicoala/CreamInstaller/releases/latest")
        .header("User-Agent", "project-desktop").send().await.map_err(|e| e.to_string())?
        .json().await.map_err(|e| e.to_string())?;
    let assets = json["assets"].as_array().ok_or("Нет assets")?;
    let tag = json["tag_name"].as_str().unwrap_or("unknown");
    let zip_asset = assets.iter()
        .find(|a| a["name"].as_str().map(|n| n.ends_with(".zip")).unwrap_or(false))
        .ok_or("Zip не найден в релизе")?;
    let dl_url = zip_asset["browser_download_url"].as_str().ok_or("Нет URL")?;
    let bytes = gh_download(&client, dl_url).await?;
    let dir = ext_tool_dir(&ExtTool { key: "creaminstaller", repo: "acidicoala/CreamInstaller", exe: "CreamInstaller.exe", files: &[], zip: None });
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let mut archive = zip::ZipArchive::new(std::io::Cursor::new(bytes)).map_err(|e| e.to_string())?;
    for i in 0..archive.len() {
        let mut entry = archive.by_index(i).map_err(|e| e.to_string())?;
        if entry.is_dir() { continue; }
        let Some((out_path, _)) = zip_entry_dest(&dir, &entry) else { continue };
        if let Some(p) = out_path.parent() { let _ = std::fs::create_dir_all(p); }
        let mut buf = vec![];
        std::io::Read::read_to_end(&mut entry, &mut buf).map_err(|e| e.to_string())?;
        std::fs::write(&out_path, &buf).map_err(|e| e.to_string())?;
    }
    let _ = std::fs::write(dir.join("version.txt"), &tag);
    let exe = ext_tool_exe(&ExtTool { key: "creaminstaller", repo: "", exe: "CreamInstaller.exe", files: &[], zip: None });
    if let Some(exe) = exe {
        let _ = std::process::Command::new(&exe)
            .arg(app_id.to_string())
            .current_dir(exe.parent().unwrap_or(Path::new(".")))
            .spawn();
    }
    Ok(format!("CreamInstaller {tag} запущен"))
}

#[tauri::command]
pub fn lt_save_backup_create(app_id: u64) -> Result<String, String> {
    let info = lt_game_install_path(app_id);
    let game_dir = PathBuf::from(info.path.ok_or("Игра не установлена")?);
    let backup_root = PathBuf::from(std::env::var("APPDATA").unwrap_or_else(|_| std::env::temp_dir().to_string_lossy().into_owned()))
        .join("project-desktop").join("save_backups").join(app_id.to_string());
    let ts = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
    let dest = backup_root.join(ts.to_string());
    std::fs::create_dir_all(&dest).map_err(|e| e.to_string())?;

    let userdata_dir = {
        let steam = steam_path_from_registry().ok_or("Steam не найден")?;
        PathBuf::from(&steam).join("userdata")
    };
    let mut count = 0u32;
    if userdata_dir.is_dir() {
        for user_entry in std::fs::read_dir(&userdata_dir).map_err(|e| e.to_string())?.flatten() {
            let save_dir = user_entry.path().join(app_id.to_string());
            if !save_dir.is_dir() { continue; }
            let rel = user_entry.file_name();
            let target = dest.join("userdata").join(&rel).join(app_id.to_string());
            copy_dir_recursive(&save_dir, &target)?;
            count += 1;
        }
    }
    let compat = game_dir.join("save").join("remote");
    if compat.is_dir() {
        copy_dir_recursive(&compat, &dest.join("game_saves"))?;
        count += 1;
    }
    if count == 0 { let _ = std::fs::remove_dir_all(&dest); return Err("Сохранения не найдены".into()); }
    Ok(dest.to_string_lossy().into_owned())
}

fn copy_dir_recursive(src: &Path, dst: &Path) -> Result<(), String> {
    std::fs::create_dir_all(dst).map_err(|e| e.to_string())?;
    for entry in std::fs::read_dir(src).map_err(|e| e.to_string())?.flatten() {
        let p = entry.path();
        let name = entry.file_name();
        if p.is_dir() {
            copy_dir_recursive(&p, &dst.join(&name))?;
        } else {
            std::fs::copy(&p, dst.join(&name)).map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

#[tauri::command]
pub fn lt_save_backup_list(app_id: u64) -> Vec<u64> {
    let backup_root = PathBuf::from(std::env::var("APPDATA").unwrap_or_else(|_| std::env::temp_dir().to_string_lossy().into_owned()))
        .join("project-desktop").join("save_backups").join(app_id.to_string());
    let mut stamps: Vec<u64> = std::fs::read_dir(&backup_root).ok()
        .map(|rd| rd.flatten().filter_map(|e| e.file_name().to_string_lossy().parse::<u64>().ok()).collect())
        .unwrap_or_default();
    stamps.sort_unstable_by(|a, b| b.cmp(a));
    stamps
}

#[tauri::command]
pub fn lt_save_backup_restore(app_id: u64, timestamp: u64) -> Result<(), String> {
    let backup_root = PathBuf::from(std::env::var("APPDATA").unwrap_or_else(|_| std::env::temp_dir().to_string_lossy().into_owned()))
        .join("project-desktop").join("save_backups").join(app_id.to_string()).join(timestamp.to_string());
    if !backup_root.is_dir() { return Err("Бэкап не найден".into()); }
    let steam = steam_path_from_registry().ok_or("Steam не найден")?;
    let userdata_src = backup_root.join("userdata");
    if userdata_src.is_dir() {
        for user_entry in std::fs::read_dir(&userdata_src).map_err(|e| e.to_string())?.flatten() {
            let save_src = user_entry.path().join(app_id.to_string());
            if !save_src.is_dir() { continue; }
            let target = PathBuf::from(&steam).join("userdata").join(user_entry.file_name()).join(app_id.to_string());
            copy_dir_recursive(&save_src, &target)?;
        }
    }
    let game_saves_src = backup_root.join("game_saves");
    if game_saves_src.is_dir() {
        let info = lt_game_install_path(app_id);
        if let Some(game_path) = info.path {
            let compat = PathBuf::from(game_path).join("save").join("remote");
            copy_dir_recursive(&game_saves_src, &compat)?;
        }
    }
    Ok(())
}

// ── Library Scanner ──────────────────────────────────────────────────

#[derive(Serialize)]
pub struct ScannedGame {
    pub app_id: u64,
    pub name: String,
    pub install_dir: String,
    pub size_on_disk: u64,
    pub has_lua: bool,
    pub needs_manifest: bool,
    /// 0 = not Ren'Py, 1 = Ren'Py without hints, 2 = hints installed.
    pub renpy: u8,
}

fn parse_acf_field(text: &str, key: &str) -> Option<String> {
    for line in text.lines() {
        let t = line.trim().trim_matches('\t');
        if let Some(rest) = t.strip_prefix(&format!("\"{key}\"")) {
            let val = rest.trim().trim_matches('"');
            if !val.is_empty() { return Some(val.to_string()); }
        }
    }
    None
}

#[tauri::command]
pub fn lt_scan_library(app: tauri::AppHandle) -> Result<Vec<ScannedGame>, String> {
    let steam = steam_path_from_registry().ok_or("Steam не найден")?;
    let mut lib_paths = vec![PathBuf::from(&steam)];
    let vdf = PathBuf::from(&steam).join("steamapps").join("libraryfolders.vdf");
    if let Ok(text) = std::fs::read_to_string(&vdf) {
        for line in text.lines() {
            let t = line.trim();
            if let Some(rest) = t.strip_prefix("\"path\"") {
                let p = rest.trim().trim_matches('"').replace("\\\\", "\\");
                if !p.is_empty() && !lib_paths.iter().any(|l| l.to_string_lossy().eq_ignore_ascii_case(&p)) {
                    lib_paths.push(PathBuf::from(p));
                }
            }
        }
    }
    let sp_dir = stplugin_dir(&steam);
    let mut games = vec![];
    let mut seen = std::collections::HashSet::new();
    for lib in &lib_paths {
        let apps_dir = lib.join("steamapps");
        let Ok(rd) = std::fs::read_dir(&apps_dir) else { continue };
        for entry in rd.flatten() {
            let name = entry.file_name().to_string_lossy().to_lowercase();
            if !name.starts_with("appmanifest_") || !name.ends_with(".acf") { continue; }
            let Ok(text) = std::fs::read_to_string(entry.path()) else { continue };
            let Some(app_id) = parse_acf_field(&text, "appid").and_then(|s| s.parse::<u64>().ok()) else { continue };
            // Steam's own packages (redistributables, runtimes) are not games.
            if matches!(app_id, 228980 | 1070560 | 1391110 | 1628350 | 1493710 | 1826330 | 1887720 | 2180100 | 2348590) {
                continue;
            }
            // StateFlags bit 4 = fully installed. A game being uninstalled (or
            // left half-removed) keeps its manifest for a while without it.
            let installed = parse_acf_field(&text, "StateFlags").and_then(|s| s.parse::<u32>().ok()).map(|f| f & 4 != 0).unwrap_or(true);
            if !installed { continue; }
            if !seen.insert(app_id) { continue; }
            let game_name = parse_acf_field(&text, "name").unwrap_or_default();
            let install_dir = parse_acf_field(&text, "installdir").unwrap_or_default();
            let size_on_disk = parse_acf_field(&text, "SizeOnDisk").and_then(|s| s.parse::<u64>().ok()).unwrap_or(0);
            let full_path = apps_dir.join("common").join(&install_dir);
            if game_name.is_empty() || !full_path.exists() { continue; }
            let has_lua = sp_dir.join(format!("{app_id}.lua")).exists();
            let needs_manifest = !has_lua;
            // Ren'Py games: keep installed hint mods current on every scan.
            let renpy = match renpy_root_game(&full_path) {
                None => 0,
                Some(game) if game.join(RENPY_HINTS_FILE).exists() => {
                    renpy_sync(&app, &game);
                    2
                }
                Some(_) => 1,
            };
            games.push(ScannedGame {
                app_id,
                name: game_name,
                install_dir: full_path.to_string_lossy().into_owned(),
                size_on_disk,
                has_lua,
                needs_manifest,
                renpy,
            });
        }
    }
    games.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    Ok(games)
}

// ── Online-Fix opener ────────────────────────────────────────────────

#[tauri::command]
pub fn lt_open_onlinefix(game_name: String) -> Result<(), String> {
    let query = format!("site:online-fix.me/games {game_name}");
    let url = format!("https://www.google.com/search?q={}", percent_encode_simple(&query));
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        std::process::Command::new("cmd").args(["/C", "start", "", &url])
            .creation_flags(0x0800_0000)
            .spawn().map_err(|e| e.to_string())?;
    }
    Ok(())
}

const OF_UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36";

fn of_read_secret(key_enc: &str, key_plain: &str) -> Option<String> {
    let cfg = lt_config_get();
    if let Some(enc) = cfg[key_enc].as_str().map(str::trim).filter(|s| !s.is_empty()) {
        if let Ok(v) = lt_dpapi_decrypt(enc.to_string()) {
            if !v.is_empty() { return Some(v); }
        }
    }
    cfg[key_plain].as_str().map(str::trim).filter(|s| !s.is_empty()).map(String::from)
}

fn of_store_secret(key_enc: &str, key_plain: &str, value: &str) {
    let _ = lt_config_set(key_plain.into(), serde_json::Value::Null);
    if value.is_empty() {
        let _ = lt_config_set(key_enc.into(), serde_json::Value::Null);
        return;
    }
    match lt_dpapi_encrypt(value.to_string()) {
        Ok(enc) => { let _ = lt_config_set(key_enc.into(), serde_json::json!(enc)); }
        Err(_) => { let _ = lt_config_set(key_plain.into(), serde_json::json!(value)); }
    }
}

fn of_cookie_header() -> Option<String> {
    let cf = of_read_secret("onlinefix_cf_clearance_enc", "onlinefix_cf_clearance")?;
    let mut out = format!("cf_clearance={cf}");
    if let Some(bm) = of_read_secret("onlinefix_cf_bm_enc", "onlinefix_cf_bm") {
        out.push_str(&format!("; __cf_bm={bm}"));
    }
    Some(out)
}

fn of_user_agent() -> String {
    lt_config_get()["onlinefix_cf_ua"].as_str().map(str::to_string).filter(|s| !s.is_empty()).unwrap_or_else(|| OF_UA.to_string())
}

fn cf_solver_data_dir(app: &tauri::AppHandle) -> PathBuf {
    use tauri::Manager;
    app.path()
        .app_local_data_dir()
        .unwrap_or_else(|_| std::env::temp_dir().join("project-desktop"))
        .join("cf-solver-webview")
}

async fn close_and_wait(app: &tauri::AppHandle, label: &str) {
    use tauri::Manager;
    if let Some(existing) = app.get_webview_window(label) {
        let _ = existing.close();
        for _ in 0..20 {
            if app.get_webview_window(label).is_none() { break; }
            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        }
    }
}

#[tauri::command]
pub async fn lt_onlinefix_solve_cf(app: tauri::AppHandle) -> Result<String, String> {
    use tauri::{Manager, WebviewWindowBuilder, WebviewUrl};
    let url: tauri::Url = "https://online-fix.me/".parse().map_err(|e| format!("Bad URL: {e:?}"))?;
    close_and_wait(&app, "lt-of-cf").await;
    let win = WebviewWindowBuilder::new(&app, "lt-of-cf", WebviewUrl::External(url.clone()))
        .title("Online-Fix · пройдите проверку Cloudflare")
        .inner_size(960.0, 720.0)
        .data_directory(cf_solver_data_dir(&app))
        .user_agent(OF_UA)
        .focused(true)
        .build()
        .map_err(|e| e.to_string())?;

    let started = std::time::Instant::now();
    let deadline = started + std::time::Duration::from_secs(300);
    let initial_cf = win.cookies_for_url(url.clone()).ok()
        .and_then(|cs| cs.into_iter().find(|c| c.name() == "cf_clearance").map(|c| c.value().to_string()))
        .unwrap_or_default();
    let mut got_cf = String::new();
    let mut got_bm = String::new();
    loop {
        if app.get_webview_window("lt-of-cf").is_none() {
            if !got_cf.is_empty() && started.elapsed() >= std::time::Duration::from_secs(3) {
                break;
            }
            return Err("Окно закрыто до завершения проверки".into());
        }
        if std::time::Instant::now() > deadline {
            let _ = win.close();
            return Err("Превышено время ожидания (5 мин)".into());
        }
        if let Ok(cookies) = win.cookies_for_url(url.clone()) {
            for c in cookies {
                match c.name() {
                    "cf_clearance" => got_cf = c.value().to_string(),
                    "__cf_bm" => got_bm = c.value().to_string(),
                    _ => {}
                }
            }
            if !got_cf.is_empty() && got_cf != initial_cf { break; }
        }
        tokio::time::sleep(std::time::Duration::from_millis(1200)).await;
    }
    let _ = win.close();

    of_store_secret("onlinefix_cf_clearance_enc", "onlinefix_cf_clearance", &got_cf);
    of_store_secret("onlinefix_cf_bm_enc", "onlinefix_cf_bm", &got_bm);
    let _ = lt_config_set("onlinefix_cf_ua".into(), serde_json::json!(OF_UA));
    Ok("Проверка Cloudflare пройдена".into())
}

#[tauri::command]
pub fn lt_onlinefix_cf_clear() -> Result<(), String> {
    for k in [
        "onlinefix_cf_clearance", "onlinefix_cf_clearance_enc",
        "onlinefix_cf_bm", "onlinefix_cf_bm_enc",
        "onlinefix_cf_ua",
    ] {
        let _ = lt_config_set(k.into(), serde_json::Value::Null);
    }
    Ok(())
}

#[tauri::command]
pub fn lt_onlinefix_cf_status() -> bool {
    of_cookie_header().is_some()
}

#[derive(Serialize)]
pub struct CfSolveResult {
    pub host: String,
    pub cookies: String,
    pub cf_clearance: String,
    pub ua: String,
}

fn cf_cookies_key(host: &str) -> String { format!("cf_cookies_enc.{host}") }
fn cf_ua_key(host: &str) -> String { format!("cf_cookies_ua.{host}") }

#[tauri::command]
pub async fn lt_cf_solve_url(app: tauri::AppHandle, url: String) -> Result<CfSolveResult, String> {
    use tauri::{Manager, WebviewWindowBuilder, WebviewUrl};
    let parsed: tauri::Url = url.parse().map_err(|e| format!("Bad URL: {e:?}"))?;
    if !matches!(parsed.scheme(), "http" | "https") { return Err("Нужен http(s) URL".into()); }
    let host = parsed.host_str().ok_or("Не удалось определить домен")?.to_string();
    let label = "lt-cf-solver";
    close_and_wait(&app, label).await;
    let win = WebviewWindowBuilder::new(&app, label, WebviewUrl::External(parsed.clone()))
        .title(format!("Пройдите проверку и закройте окно · {host}"))
        .inner_size(960.0, 720.0)
        .data_directory(cf_solver_data_dir(&app))
        .user_agent(OF_UA)
        .focused(true)
        .build()
        .map_err(|e| e.to_string())?;

    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(300);
    let mut cf_clearance = String::new();
    let mut all_cookies: Vec<(String, String)> = Vec::new();
    loop {
        if app.get_webview_window(label).is_none() {
            if !all_cookies.is_empty() {
                break;
            }
            return Err("Куки не получены: дождитесь загрузки страницы перед закрытием окна".into());
        }
        if std::time::Instant::now() > deadline {
            let _ = win.close();
            if !all_cookies.is_empty() {
                break;
            }
            return Err("Превышено время ожидания (5 мин)".into());
        }
        let target_url = win.url().ok().filter(|u| matches!(u.scheme(), "http" | "https")).unwrap_or_else(|| parsed.clone());
        if let Ok(cookies) = win.cookies_for_url(target_url) {
            if !cookies.is_empty() {
                all_cookies.clear();
                cf_clearance.clear();
                for c in cookies {
                    let name = c.name().to_string();
                    let value = c.value().to_string();
                    if name == "cf_clearance" { cf_clearance = value.clone(); }
                    all_cookies.push((name, value));
                }
            }
        }
        tokio::time::sleep(std::time::Duration::from_millis(500)).await;
    }
    let _ = win.close();

    let header = all_cookies.iter()
        .map(|(n, v)| format!("{n}={v}"))
        .collect::<Vec<_>>()
        .join("; ");
    cf_store_cookies_inner(&host, &header, OF_UA);
    Ok(CfSolveResult { host, cookies: header, cf_clearance, ua: OF_UA.to_string() })
}

const PAGE_WATCH_JS: &str = r##"(() => {
  if (window.__pdSeen) return;
  const setup = window.__pdSetup || {};
  const seen = window.__pdSeen = new Set();
  const top = window.top === window;
  const hit = /\.(m3u8|mpd|mp4|webm)(\?|:|$)/i;
  const tell = u => {
    if (typeof u !== "string" || !/^https?:/.test(u) || seen.has(u) || !hit.test(u.split("#")[0])) return;
    seen.add(u);
    window.top.postMessage({ __pdStream: u, from: location.href }, "*");
  };
  try { new PerformanceObserver(l => l.getEntries().forEach(e => tell(e.name))).observe({ type: "resource", buffered: true }); } catch {}
  if (setup.quiet) {
    window.open = () => null;
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function () { this.muted = true; return play.apply(this, arguments); };
  }
  let tries = 0;
  setInterval(() => {
    document.querySelectorAll("video, source").forEach(v => tell(v.currentSrc || v.src));
    if (!setup.quiet || seen.size || ++tries > 12) return;
    document.querySelectorAll('.play_button, .vjs-big-play-button, .plyr__control--overlaid, .jw-icon-display, [class*="play-button" i], [class*="play_button" i], [class*="playbutton" i], [class*="play-btn" i], [class*="btn-play" i]').forEach(b => { if (!b.closest("a[href]")) b.click(); });
    document.querySelectorAll("video").forEach(v => { if (v.paused) { v.click(); v.play().catch(() => {}); } });
  }, 900);
  if (!top) return;
  const found = [];
  let done = false;
  let mark = () => {};
  addEventListener("message", e => {
    const d = e.data;
    if (!d || typeof d.__pdStream !== "string" || found.length >= 200) return;
    found.push([d.__pdStream, String(d.from || "")]);
    mark();
  });
  window.__pdRead = full => ({
    url: setup.embed || location.href,
    title: setup.embed ? "" : document.title,
    challenge: /just a moment|один момент|attention required|checking your browser|ddos-guard/i.test(document.title),
    frames: [...document.querySelectorAll("iframe")].map(f => f.src).filter(s => /^https?:/.test(s)).slice(0, 40),
    found, done,
    ...(full ? { html: document.documentElement.outerHTML.slice(0, 2500000) } : {}),
  });
  if (setup.embed) {
    const plant = () => {
      if (!document.documentElement) { setTimeout(plant, 5); return; }
      window.stop();
      const f = document.createElement("iframe");
      f.allow = "autoplay; fullscreen; encrypted-media";
      f.style.cssText = "position:fixed;inset:0;width:100%;height:100%;border:0;background:#000";
      f.src = setup.embed;
      document.documentElement.replaceChildren(document.createElement("head"), document.createElement("body"));
      document.body.append(f);
    };
    plant();
  }
  if (setup.quiet) return;
  const bar = () => {
    if (!document.body) { setTimeout(bar, 100); return; }
    const box = document.createElement("div");
    const root = box.attachShadow({ mode: "closed" });
    const note = document.createElement("span");
    const ok = document.createElement("button");
    const panel = document.createElement("div");
    box.style.cssText = "all:initial;position:fixed;left:50%;bottom:22px;transform:translateX(-50%);z-index:2147483647";
    panel.style.cssText = "display:flex;align-items:center;gap:14px;padding:10px 10px 10px 18px;border-radius:16px;background:rgba(18,14,28,.92);color:#fff;font:500 14px/1.3 system-ui,sans-serif;box-shadow:0 12px 40px rgba(0,0,0,.5),inset 0 0 0 1px rgba(255,255,255,.14)";
    ok.style.cssText = "border:0;border-radius:10px;padding:9px 16px;font:600 14px system-ui,sans-serif;background:#8b5cf6;color:#fff;cursor:pointer";
    ok.textContent = "Готово";
    note.textContent = "Войдите, если сайт просит, и включите видео";
    ok.onclick = () => { done = true; note.textContent = "Читаю страницу…"; };
    mark = () => { note.textContent = "Поймал видео, можно нажать «Готово»"; ok.style.background = "#22c55e"; };
    panel.append(note, ok);
    root.append(panel);
    document.documentElement.append(box);
    if (found.length) mark();
  };
  bar();
})();"##;

#[tauri::command]
pub async fn lt_page_read(app: tauri::AppHandle, url: String, referer: Option<String>, visible: bool) -> Result<serde_json::Value, String> {
    use tauri::{Manager, WebviewWindowBuilder, WebviewUrl};
    let target: tauri::Url = url.parse().map_err(|_| "Неверная ссылка".to_string())?;
    if !matches!(target.scheme(), "http" | "https") { return Err("Нужна http(s)-ссылка".into()); }
    let host = target.host_str().unwrap_or_default().to_string();
    let parent = referer.as_deref()
        .and_then(|r| r.parse::<tauri::Url>().ok())
        .filter(|r| matches!(r.scheme(), "http" | "https") && r.host_str() != target.host_str())
        .and_then(|r| r.join("/").ok());
    let embed = if parent.is_some() { serde_json::json!(target.as_str()) } else { serde_json::Value::Null };
    let setup = format!("window.__pdSetup = {{ embed: {embed}, quiet: {} }};\n{PAGE_WATCH_JS}", !visible);
    let label = "lt-page-reader";
    close_and_wait(&app, label).await;
    let mut builder = WebviewWindowBuilder::new(&app, label, WebviewUrl::External(parent.unwrap_or(target)))
        .title(format!("Включите видео и нажмите «Готово» · {host}"))
        .inner_size(1100.0, 760.0)
        .data_directory(cf_solver_data_dir(&app))
        .initialization_script_for_all_frames(setup)
        .on_new_window(move |_, _| if visible { tauri::webview::NewWindowResponse::Allow } else { tauri::webview::NewWindowResponse::Deny })
        .focused(visible);
    if !visible {
        builder = builder.position(-12000.0, -12000.0).skip_taskbar(true).decorations(false);
    }
    let win = builder.build().map_err(|e| e.to_string())?;

    let slot: std::sync::Arc<std::sync::Mutex<serde_json::Map<String, serde_json::Value>>> = Default::default();
    let started = std::time::Instant::now();
    let limit = std::time::Duration::from_secs(if visible { 600 } else { 22 });
    let mut caught: Option<std::time::Instant> = None;
    let mut tick = 0u32;
    while app.get_webview_window(label).is_some() && started.elapsed() < limit {
        tick += 1;
        let keep = slot.clone();
        let _ = win.eval_with_callback(format!("window.__pdRead ? window.__pdRead({}) : null", tick % 3 == 0), move |raw| {
            if let (Ok(serde_json::Value::Object(fresh)), Ok(mut all)) = (serde_json::from_str::<serde_json::Value>(&raw), keep.lock()) {
                all.extend(fresh);
            }
        });
        tokio::time::sleep(std::time::Duration::from_millis(700)).await;
        let (done, challenge, found, whole) = match slot.lock() {
            Ok(all) => (
                all.get("done").and_then(|v| v.as_bool()).unwrap_or(false),
                all.get("challenge").and_then(|v| v.as_bool()).unwrap_or(false),
                all.get("found").and_then(|v| v.as_array()).is_some_and(|v| !v.is_empty()),
                all.contains_key("html"),
            ),
            Err(_) => break,
        };
        if !whole { continue; }
        if done || (!visible && challenge && started.elapsed().as_secs() > 6) { break; }
        if !visible && found && caught.get_or_insert_with(std::time::Instant::now).elapsed().as_millis() > 1500 { break; }
    }
    let _ = win.close();
    let page = slot.lock().map(|all| all.clone()).unwrap_or_default();
    if !page.contains_key("html") { return Err("Страница не успела загрузиться".into()); }
    Ok(serde_json::Value::Object(page))
}

fn cf_store_cookies_inner(host: &str, cookies: &str, ua: &str) {
    of_store_secret(&cf_cookies_key(host), &format!("cf_cookies.{host}"), cookies);
    if !ua.is_empty() { let _ = lt_config_set(cf_ua_key(host), serde_json::json!(ua)); }
}

#[tauri::command]
pub fn lt_cf_store_cookies(host: String, cookies: String, ua: Option<String>) -> Result<(), String> {
    if host.is_empty() { return Err("Нужен host".into()); }
    cf_store_cookies_inner(&host, &cookies, &ua.unwrap_or_default());
    Ok(())
}

#[tauri::command]
pub fn lt_cf_get_cookies(host: String) -> Option<CfSolveResult> {
    let cookies = of_read_secret(&cf_cookies_key(&host), &format!("cf_cookies.{host}"))?;
    let ua = lt_config_get()[cf_ua_key(&host)].as_str().unwrap_or("").to_string();
    let cf_clearance = cookies.split(';')
        .map(|s| s.trim())
        .find(|s| s.starts_with("cf_clearance="))
        .map(|s| s.trim_start_matches("cf_clearance=").to_string())
        .unwrap_or_default();
    Some(CfSolveResult { host, cookies, cf_clearance, ua })
}

#[tauri::command]
pub fn lt_cf_list() -> Vec<String> {
    let cfg = lt_config_get();
    let Some(obj) = cfg.as_object() else { return vec![] };
    let mut out = Vec::new();
    let prefix_enc = "cf_cookies_enc.";
    let prefix_plain = "cf_cookies.";
    for key in obj.keys() {
        if let Some(h) = key.strip_prefix(prefix_enc) { out.push(h.to_string()); }
        else if let Some(h) = key.strip_prefix(prefix_plain) { if !obj.contains_key(&format!("{prefix_enc}{h}")) { out.push(h.to_string()); } }
    }
    out.sort();
    out.dedup();
    out
}

#[tauri::command]
pub fn lt_cf_clear(host: String) -> Result<(), String> {
    for k in [cf_cookies_key(&host), format!("cf_cookies.{host}"), cf_ua_key(&host)] {
        let _ = lt_config_set(k, serde_json::Value::Null);
    }
    Ok(())
}

#[derive(Serialize)]
pub struct OnlineFixCandidate {
    pub url: String,
    pub title: String,
    pub image: Option<String>,
    pub excerpt: Option<String>,
}

fn html_decode(s: &str) -> String {
    s.replace("&amp;", "&")
        .replace("&quot;", "\"")
        .replace("&#039;", "'")
        .replace("&apos;", "'")
        .replace("&laquo;", "«")
        .replace("&raquo;", "»")
        .replace("&ndash;", "–")
        .replace("&mdash;", "—")
        .replace("&nbsp;", " ")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
}

fn strip_tags(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut in_tag = false;
    for c in s.chars() {
        if c == '<' { in_tag = true; continue; }
        if c == '>' { in_tag = false; continue; }
        if !in_tag { out.push(c); }
    }
    html_decode(out.trim())
}

fn find_attr<'a>(hay: &'a str, start: usize, attr: &str) -> Option<&'a str> {
    let needle = format!(r#"{attr}=""#);
    let p = hay[start..].find(&needle)?;
    let abs = start + p + needle.len();
    let end = hay[abs..].find('"')?;
    Some(&hay[abs..abs + end])
}

fn extract_between<'a>(hay: &'a str, start: &str, end: &str) -> Option<&'a str> {
    let i = hay.find(start)?;
    let s = i + start.len();
    let j = hay[s..].find(end)?;
    Some(&hay[s..s + j])
}

fn floor_char_boundary(s: &str, mut i: usize) -> usize {
    i = i.min(s.len());
    while i > 0 && !s.is_char_boundary(i) { i -= 1; }
    i
}

fn ceil_char_boundary(s: &str, mut i: usize) -> usize {
    i = i.min(s.len());
    while i < s.len() && !s.is_char_boundary(i) { i += 1; }
    i
}

fn is_cf_challenge(cf_mitigated: bool, body: &str) -> bool {
    cf_mitigated
        || body.contains("Just a moment")
        || body.contains("cf-browser-verification")
        || body.contains("challenges.cloudflare.com")
}

#[tauri::command]
pub async fn lt_onlinefix_search(query: String) -> Result<Vec<OnlineFixCandidate>, String> {
    let q = query.trim();
    if q.is_empty() { return Err("Пустой запрос".into()); }
    let ua = of_user_agent();
    let client = lt_client_builder()
        .timeout(std::time::Duration::from_secs(25))
        .user_agent(&ua)
        .build().map_err(|e| e.to_string())?;
    let url = format!("https://online-fix.me/index.php?do=search&subaction=search&story={}", percent_encode_simple(q));
    let mut req = client.get(&url)
        .header("Accept-Language", "ru-RU,ru;q=0.9,en;q=0.8")
        .header("Referer", "https://online-fix.me/");
    if let Some(ck) = of_cookie_header() { req = req.header("Cookie", ck); }
    let resp = req.send().await.map_err(|e| e.to_string())?;
    let status = resp.status();
    let cf_mitigated = resp.headers().get("cf-mitigated")
        .and_then(|v| v.to_str().ok())
        .map(|s| s.eq_ignore_ascii_case("challenge"))
        .unwrap_or(false);
    let body = resp.text().await.map_err(|e| e.to_string())?;
    if is_cf_challenge(cf_mitigated, &body) {
        return Err("CF_CHALLENGE".into());
    }
    if !status.is_success() { return Err(format!("HTTP {}", status.as_u16())); }
    let mut out = Vec::new();
    let mut seen = std::collections::HashSet::new();
    let mut cursor = 0;
    while let Some(off) = body[cursor..].find("href=\"https://online-fix.me/games/") {
        let abs = cursor + off;
        let after = abs + "href=\"".len();
        let end = match body[after..].find('"') { Some(e) => after + e, None => break };
        let link = &body[after..end];
        cursor = end;
        if !link.ends_with(".html") { continue; }
        if seen.contains(link) { continue; }
        seen.insert(link.to_string());
        let tag_end = body[abs..].find('>').map(|e| abs + e).unwrap_or(body.len());
        let mut title = find_attr(&body[..tag_end], abs, "title").map(html_decode).unwrap_or_default();
        if title.is_empty() {
            if let Some(gt) = body[end..].find('>') {
                let inner_start = end + gt + 1;
                if let Some(lt) = body[inner_start..].find("</a>") {
                    let raw = &body[inner_start..inner_start + lt];
                    title = strip_tags(raw);
                }
            }
        }
        if title.is_empty() { continue; }
        let image = {
            let lo = floor_char_boundary(&body, abs.saturating_sub(600));
            let hi = ceil_char_boundary(&body, (end + 600).min(body.len()));
            let ctx = &body[lo..hi];
            ctx.find("src=\"").and_then(|p| {
                let s = p + "src=\"".len();
                ctx[s..].find('"').map(|e| ctx[s..s + e].to_string())
            }).filter(|u| u.contains("online-fix.me") || u.starts_with("/uploads/") || u.contains("/thumbs/"))
        };
        out.push(OnlineFixCandidate {
            url: link.to_string(),
            title,
            image,
            excerpt: None,
        });
        if out.len() >= 25 { break; }
    }
    Ok(out)
}

#[derive(Serialize)]
pub struct OnlineFixPage {
    pub url: String,
    pub title: String,
    pub image: Option<String>,
    pub password: Option<String>,
    pub size: Option<String>,
    pub release_date: Option<String>,
    pub download_links: Vec<OnlineFixLink>,
    pub notes: Vec<String>,
}

#[derive(Serialize)]
pub struct OnlineFixLink {
    pub label: String,
    pub url: String,
}

#[tauri::command]
pub async fn lt_onlinefix_page(url: String) -> Result<OnlineFixPage, String> {
    if !url.starts_with("https://online-fix.me/") {
        return Err("Ожидается ссылка на online-fix.me".into());
    }
    let ua = of_user_agent();
    let client = lt_client_builder()
        .timeout(std::time::Duration::from_secs(25))
        .user_agent(&ua)
        .build().map_err(|e| e.to_string())?;
    let mut req = client.get(&url)
        .header("Accept-Language", "ru-RU,ru;q=0.9,en;q=0.8")
        .header("Referer", "https://online-fix.me/");
    if let Some(ck) = of_cookie_header() { req = req.header("Cookie", ck); }
    let resp = req.send().await.map_err(|e| e.to_string())?;
    let status = resp.status();
    let cf_mitigated = resp.headers().get("cf-mitigated")
        .and_then(|v| v.to_str().ok())
        .map(|s| s.eq_ignore_ascii_case("challenge"))
        .unwrap_or(false);
    let body = resp.text().await.map_err(|e| e.to_string())?;
    if is_cf_challenge(cf_mitigated, &body) {
        return Err("CF_CHALLENGE".into());
    }
    if !status.is_success() { return Err(format!("HTTP {}", status.as_u16())); }

    let title = extract_between(&body, "<meta property=\"og:title\" content=\"", "\"")
        .map(html_decode)
        .or_else(|| extract_between(&body, "<title>", "</title>").map(html_decode))
        .unwrap_or_default();
    let image = extract_between(&body, "<meta property=\"og:image\" content=\"", "\"").map(String::from);

    let body_low = body.to_lowercase();
    let text_search = |needle: &str| -> Option<String> {
        let low_pos = body_low.find(&needle.to_lowercase())?;
        let char_idx = body_low[..low_pos].chars().count();
        let pos = body.char_indices().nth(char_idx).map(|(b, _)| b)?;
        let rest = &body[pos..];
        let end = rest.find(['<', '\n']).unwrap_or_else(|| ceil_char_boundary(rest, 120.min(rest.len())));
        let slice = &rest[..end];
        let text = strip_tags(slice);
        let text = text.trim_start_matches(|c: char| !c.is_alphanumeric()).to_string();
        let parts: Vec<&str> = text.splitn(2, ':').collect();
        let v = if parts.len() == 2 { parts[1].trim().to_string() } else { text.trim().to_string() };
        if v.is_empty() { None } else { Some(v) }
    };
    let password = text_search("пароль от архива")
        .or_else(|| text_search("пароль:"))
        .or_else(|| if body.contains("online-fix.me") { Some("online-fix.me".into()) } else { None });
    let size = text_search("размер:")
        .or_else(|| text_search("вес:"));
    let release_date = text_search("дата выхода")
        .or_else(|| text_search("опубликовано"));

    let host_tags: &[(&str, &str)] = &[
        ("pixeldrain.com", "PixelDrain"),
        ("workupload.com", "WorkUpload"),
        ("mega.nz", "Mega"),
        ("mediafire.com", "MediaFire"),
        ("1fichier.com", "1fichier"),
        ("uploady.io", "Uploady"),
        ("dropmefiles.com", "DropMeFiles"),
        ("multiup.io", "MultiUp"),
        ("gofile.io", "GoFile"),
        ("rapidgator.net", "RapidGator"),
        ("online-fix.me/engine/download.php", "Online-Fix прямая"),
        ("online-fix.me/uploads/", "Online-Fix uploads"),
    ];
    let mut links = Vec::new();
    let mut seen_urls = std::collections::HashSet::new();
    let lower = body.to_ascii_lowercase();
    for (host, label) in host_tags {
        let mut from = 0;
        while let Some(p) = lower[from..].find(host) {
            let abs = from + p;
            let (bs, be) = scan_url_bounds(&body, abs);
            let link = &body[bs..be];
            if link.len() > 8 && !seen_urls.contains(link) {
                seen_urls.insert(link.to_string());
                links.push(OnlineFixLink { label: (*label).to_string(), url: link.to_string() });
            }
            from = be.max(abs + 1);
        }
    }

    let mut notes = Vec::new();
    if body.to_ascii_lowercase().contains("torrent") { notes.push("Есть торрент".into()); }
    if body.to_ascii_lowercase().contains("peer-to-peer") || body.to_ascii_lowercase().contains("peer to peer") { notes.push("P2P (Hamachi/Radmin/ZeroTier)".into()); }
    if body.to_ascii_lowercase().contains("steam") && body.to_ascii_lowercase().contains("goldberg") { notes.push("Goldberg эмулятор".into()); }

    Ok(OnlineFixPage {
        url,
        title,
        image,
        password,
        size,
        release_date,
        download_links: links,
        notes,
    })
}

fn scan_url_bounds(body: &str, pos: usize) -> (usize, usize) {
    let bytes = body.as_bytes();
    let mut s = pos;
    while s > 0 {
        let c = bytes[s - 1];
        if c == b'"' || c == b'\'' || c == b' ' || c == b'<' || c == b'>' || c == b'(' || c == b'[' { break; }
        s -= 1;
    }
    let mut e = pos;
    while e < bytes.len() {
        let c = bytes[e];
        if c == b'"' || c == b'\'' || c == b' ' || c == b'<' || c == b'>' || c == b')' || c == b']' { break; }
        e += 1;
    }
    (s, e)
}

fn percent_encode_simple(s: &str) -> String {
    let mut out = String::with_capacity(s.len() * 3);
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || b == b'-' || b == b'_' || b == b'.' || b == b'~' {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

// ── Settings export / import ─────────────────────────────────────────

#[tauri::command]
pub fn lt_config_export() -> Result<String, String> {
    let cfg = lt_config_get();
    serde_json::to_string_pretty(&cfg).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn lt_config_import(json: String) -> Result<(), String> {
    let val: serde_json::Value = serde_json::from_str(&json).map_err(|_| "Некорректный JSON".to_string())?;
    if !val.is_object() { return Err("Ожидается JSON-объект".into()); }
    let p = config_path();
    if let Some(parent) = p.parent() { let _ = std::fs::create_dir_all(parent); }
    std::fs::write(&p, serde_json::to_string_pretty(&val).unwrap_or_default()).map_err(|e| e.to_string())
}

// ── Recent files ─────────────────────────────────────────────────────

fn recent_files_path() -> PathBuf {
    let base = std::env::var("LOCALAPPDATA").unwrap_or_else(|_| std::env::temp_dir().to_string_lossy().into_owned());
    PathBuf::from(base).join("project-desktop").join("lt_recent.json")
}

#[derive(Serialize, Deserialize, Clone)]
pub struct RecentFile {
    pub app_id: u64,
    pub name: String,
    pub timestamp: u64,
}

#[tauri::command]
pub fn lt_recent_files() -> Vec<RecentFile> {
    std::fs::read_to_string(recent_files_path()).ok()
        .and_then(|s| serde_json::from_str::<Vec<RecentFile>>(&s).ok())
        .unwrap_or_default()
}

#[tauri::command]
pub fn lt_recent_files_add(app_id: u64, name: String) -> Result<(), String> {
    let mut list = lt_recent_files();
    list.retain(|r| r.app_id != app_id);
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
    list.insert(0, RecentFile { app_id, name, timestamp: now });
    list.truncate(50);
    let p = recent_files_path();
    if let Some(parent) = p.parent() { let _ = std::fs::create_dir_all(parent); }
    std::fs::write(&p, serde_json::to_string(&list).unwrap_or_default()).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn lt_recent_files_clear() -> Result<(), String> {
    let p = recent_files_path();
    if p.exists() { std::fs::remove_file(&p).map_err(|e| e.to_string())?; }
    Ok(())
}

// ── Manifest watcher (stale manifest detection) ──────────────────────

#[derive(Serialize)]
pub struct StaleManifest {
    pub app_id: u64,
    pub name: String,
    pub local_buildid: String,
    pub remote_buildid: Option<String>,
}

#[tauri::command]
pub fn lt_check_stale_manifests() -> Result<Vec<StaleManifest>, String> {
    let steam = steam_path_from_registry().ok_or("Steam не найден")?;
    let installed = lt_list_installed()?;
    let mut stale = vec![];
    let libs = steam_library_folders(&steam);
    for item in &installed {
        let acf_name = format!("appmanifest_{}.acf", item.app_id);
        let text = libs.iter().find_map(|lib| {
            std::fs::read_to_string(PathBuf::from(lib).join("steamapps").join(&acf_name)).ok()
        });
        let Some(text) = text else { continue };
        let local_bid = parse_acf_field(&text, "buildid").unwrap_or_default();
        let name = parse_acf_field(&text, "name").unwrap_or_else(|| item.app_id.to_string());
        let lua_path = stplugin_dir(&steam).join(format!("{}.lua", item.app_id));
        if !lua_path.exists() { continue; }
        if has_active_pin(&std::fs::read_to_string(&lua_path).unwrap_or_default()) {
            stale.push(StaleManifest {
                app_id: item.app_id,
                name,
                local_buildid: local_bid,
                remote_buildid: None,
            });
        }
    }
    Ok(stale)
}

// ── Context menu integration (Windows) ───────────────────────────────

#[tauri::command]
pub fn lt_context_menu_install() -> Result<(), String> {
    #[cfg(windows)]
    {
        use windows::Win32::System::Registry::*;
        let exe = std::env::current_exe().map_err(|e| e.to_string())?;
        let exe_str = exe.to_string_lossy();
        let cmd_val = format!("\"{exe_str}\" --lua \"%1\"");
        let label = "Открыть в LuaProject";
        let icon_val = format!("{exe_str},0");
        for (sub, val_name, val) in [
            (r"Software\Classes\.lua\shell\LuaProject\command", "", cmd_val.as_str()),
            (r"Software\Classes\.lua\shell\LuaProject", "", label),
            (r"Software\Classes\.lua\shell\LuaProject", "Icon", icon_val.as_str()),
        ] {
            let sub_w: Vec<u16> = sub.encode_utf16().chain(std::iter::once(0)).collect();
            let name_w: Vec<u16> = val_name.encode_utf16().chain(std::iter::once(0)).collect();
            let val_w: Vec<u16> = val.encode_utf16().chain(std::iter::once(0)).collect();
            let mut key = HKEY::default();
            unsafe {
                RegCreateKeyExW(HKEY_CURRENT_USER, windows::core::PCWSTR(sub_w.as_ptr()),
                    Some(0), None, REG_OPTION_NON_VOLATILE, KEY_WRITE, None, &mut key, None)
                    .ok().map_err(|e| e.to_string())?;
                let set = RegSetValueExW(key, windows::core::PCWSTR(name_w.as_ptr()), Some(0), REG_SZ,
                    Some(std::slice::from_raw_parts(val_w.as_ptr() as *const u8, val_w.len() * 2)));
                let _ = RegCloseKey(key);
                set.ok().map_err(|e| e.to_string())?;
            }
        }
    }
    Ok(())
}

#[tauri::command]
pub fn lt_context_menu_uninstall() -> Result<(), String> {
    #[cfg(windows)]
    {
        use windows::Win32::System::Registry::*;
        let sub = r"Software\Classes\.lua\shell\LuaProject";
        let sub_w: Vec<u16> = sub.encode_utf16().chain(std::iter::once(0)).collect();
        unsafe { let _ = RegDeleteTreeW(HKEY_CURRENT_USER, windows::core::PCWSTR(sub_w.as_ptr())); }
    }
    Ok(())
}

#[tauri::command]
pub fn lt_context_menu_status() -> bool {
    #[cfg(windows)]
    {
        use windows::Win32::System::Registry::*;
        let sub = r"Software\Classes\.lua\shell\LuaProject\command";
        let sub_w: Vec<u16> = sub.encode_utf16().chain(std::iter::once(0)).collect();
        let mut key = HKEY::default();
        let ok = unsafe { RegOpenKeyExW(HKEY_CURRENT_USER, windows::core::PCWSTR(sub_w.as_ptr()), Some(0), KEY_READ, &mut key) };
        if ok.is_ok() { unsafe { let _ = RegCloseKey(key); } true } else { false }
    }
    #[cfg(not(windows))]
    { false }
}

// ── Injection profiles (global multi-profile) ────────────────────────

fn profiles_dir(steam: &str) -> PathBuf {
    PathBuf::from(steam).join("config").join("stplug-in").join("profiles")
}

#[derive(Serialize)]
pub struct InjectionProfile {
    pub name: String,
    pub file_count: u32,
    pub timestamp: u64,
}

#[tauri::command]
pub fn lt_list_profiles() -> Result<Vec<InjectionProfile>, String> {
    let steam = steam_path_from_registry().ok_or("Steam не найден")?;
    let dir = profiles_dir(&steam);
    if !dir.exists() { return Ok(vec![]); }
    let mut out = vec![];
    for entry in std::fs::read_dir(&dir).map_err(|e| e.to_string())?.flatten() {
        let path = entry.path();
        if !path.is_dir() { continue; }
        let name = path.file_name().unwrap_or_default().to_string_lossy().into_owned();
        let file_count = std::fs::read_dir(&path).ok().map(|rd| rd.flatten().filter(|e| {
            e.path().extension().map(|x| x.eq_ignore_ascii_case("lua")).unwrap_or(false)
        }).count() as u32).unwrap_or(0);
        let timestamp = entry.metadata().ok().and_then(|m| m.modified().ok())
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map(|d| d.as_secs()).unwrap_or(0);
        out.push(InjectionProfile { name, file_count, timestamp });
    }
    out.sort_by(|a, b| b.timestamp.cmp(&a.timestamp));
    Ok(out)
}

#[tauri::command]
pub fn lt_save_profile(name: String) -> Result<(), String> {
    let steam = steam_path_from_registry().ok_or("Steam не найден")?;
    let safe = variant_safe_name(name.trim());
    if safe.is_empty() { return Err("Пустое имя профиля".into()); }
    let dest = profiles_dir(&steam).join(&safe);
    std::fs::create_dir_all(&dest).map_err(|e| e.to_string())?;
    // Overwriting a profile must drop lua files that are no longer installed.
    if let Ok(old) = std::fs::read_dir(&dest) {
        for entry in old.flatten() {
            let p = entry.path();
            if p.extension().map(|x| x.eq_ignore_ascii_case("lua")).unwrap_or(false) {
                std::fs::remove_file(&p).map_err(|e| e.to_string())?;
            }
        }
    }
    let src = stplugin_dir(&steam);
    let Ok(rd) = std::fs::read_dir(&src) else { return Ok(()); };
    for entry in rd.flatten() {
        let p = entry.path();
        if p.extension().map(|x| x.eq_ignore_ascii_case("lua")).unwrap_or(false) {
            let fname = p.file_name().unwrap_or_default();
            std::fs::copy(&p, dest.join(fname)).map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

#[tauri::command]
pub fn lt_load_profile(name: String) -> Result<u32, String> {
    let steam = steam_path_from_registry().ok_or("Steam не найден")?;
    let safe = variant_safe_name(name.trim());
    let src = profiles_dir(&steam).join(&safe);
    if !src.exists() { return Err("Профиль не найден".into()); }
    let dest = stplugin_dir(&steam);
    let Ok(rd) = std::fs::read_dir(&dest) else { return Ok(0); };
    for entry in rd.flatten() {
        let p = entry.path();
        if p.extension().map(|x| x.eq_ignore_ascii_case("lua")).unwrap_or(false) {
            let _ = std::fs::remove_file(&p);
        }
    }
    let mut count = 0u32;
    for entry in std::fs::read_dir(&src).map_err(|e| e.to_string())?.flatten() {
        let p = entry.path();
        if p.extension().map(|x| x.eq_ignore_ascii_case("lua")).unwrap_or(false) {
            let fname = p.file_name().unwrap_or_default();
            std::fs::copy(&p, dest.join(fname)).map_err(|e| e.to_string())?;
            count += 1;
        }
    }
    Ok(count)
}

#[tauri::command]
pub fn lt_delete_profile(name: String) -> Result<(), String> {
    let steam = steam_path_from_registry().ok_or("Steam не найден")?;
    let safe = variant_safe_name(name.trim());
    let dir = profiles_dir(&steam).join(&safe);
    if dir.exists() { std::fs::remove_dir_all(&dir).map_err(|e| e.to_string())?; }
    Ok(())
}

#[tauri::command]
pub fn lt_merge_profile(name: String) -> Result<u32, String> {
    let steam = steam_path_from_registry().ok_or("Steam не найден")?;
    let safe = variant_safe_name(name.trim());
    let src = profiles_dir(&steam).join(&safe);
    if !src.exists() { return Err("Профиль не найден".into()); }
    let dest = stplugin_dir(&steam);
    let mut count = 0u32;
    for entry in std::fs::read_dir(&src).map_err(|e| e.to_string())?.flatten() {
        let p = entry.path();
        if p.extension().map(|x| x.eq_ignore_ascii_case("lua")).unwrap_or(false) {
            let fname = p.file_name().unwrap_or_default();
            let dst = dest.join(fname);
            if !dst.exists() {
                std::fs::copy(&p, &dst).map_err(|e| e.to_string())?;
                count += 1;
            }
        }
    }
    Ok(count)
}

#[tauri::command]
pub fn lt_read_lua_file(path: String) -> Result<String, String> {
    let p = Path::new(&path);
    let ext = p.extension().and_then(|e| e.to_str()).unwrap_or("").to_lowercase();
    if ext == "lua" {
        return std::fs::read_to_string(p).map_err(|e| e.to_string());
    }
    if ext == "zip" {
        let file = std::fs::File::open(p).map_err(|e| e.to_string())?;
        let mut archive = zip::ZipArchive::new(file).map_err(|e| e.to_string())?;
        for i in 0..archive.len() {
            if let Ok(mut entry) = archive.by_index(i) {
                if entry.name().to_lowercase().ends_with(".lua") {
                    let mut buf = String::new();
                    entry.read_to_string(&mut buf).map_err(|e| e.to_string())?;
                    return Ok(buf);
                }
            }
        }
        return Err("В архиве нет .lua файла".into());
    }
    Err("Ожидается .lua или .zip".into())
}

#[tauri::command]
pub fn lt_applied_fixes_list() -> Vec<u64> {
    let Some(steam) = steam_path_from_registry() else { return vec![] };
    let dummy = fix_backup_dir(&steam, 0);
    let Some(parent) = dummy.parent() else { return vec![] };
    let Ok(rd) = std::fs::read_dir(parent) else { return vec![] };
    let mut out = Vec::new();
    for entry in rd.flatten() {
        if let Ok(id) = entry.file_name().to_string_lossy().parse::<u64>() {
            if entry.path().join("_manifest.txt").exists() {
                out.push(id);
            }
        }
    }
    out.sort_unstable();
    out
}

#[derive(Deserialize)]
pub struct AchEdit {
    pub stat_id: String,
    pub bit: u32,
    pub got: bool,
}

#[derive(Deserialize)]
pub struct StatEdit {
    pub stat_id: String,
    pub is_float: bool,
    pub value: f64,
}

fn kv_write_cstr(out: &mut Vec<u8>, s: &str) {
    out.extend_from_slice(s.as_bytes());
    out.push(0);
}

fn kv_write_obj(out: &mut Vec<u8>, map: &serde_json::Map<String, serde_json::Value>) {
    for (k, v) in map {
        match v {
            serde_json::Value::Object(sub) => {
                out.push(0);
                kv_write_cstr(out, k);
                kv_write_obj(out, sub);
                out.push(8);
            }
            serde_json::Value::String(s) => {
                out.push(1);
                kv_write_cstr(out, k);
                kv_write_cstr(out, s);
            }
            serde_json::Value::Number(n) => {
                if let Some(i) = n.as_i64() {
                    if i >= i32::MIN as i64 && i <= i32::MAX as i64 {
                        out.push(2);
                        kv_write_cstr(out, k);
                        out.extend_from_slice(&(i as i32).to_le_bytes());
                    } else if i >= 0 {
                        out.push(7);
                        kv_write_cstr(out, k);
                        out.extend_from_slice(&(i as u64).to_le_bytes());
                    } else {
                        out.push(10);
                        kv_write_cstr(out, k);
                        out.extend_from_slice(&i.to_le_bytes());
                    }
                } else if let Some(u) = n.as_u64() {
                    if u <= u32::MAX as u64 {
                        out.push(2);
                        kv_write_cstr(out, k);
                        out.extend_from_slice(&(u as i32).to_le_bytes());
                    } else {
                        out.push(7);
                        kv_write_cstr(out, k);
                        out.extend_from_slice(&u.to_le_bytes());
                    }
                } else if let Some(f) = n.as_f64() {
                    out.push(3);
                    kv_write_cstr(out, k);
                    out.extend_from_slice(&(f as f32).to_le_bytes());
                }
            }
            serde_json::Value::Bool(b) => {
                out.push(2);
                kv_write_cstr(out, k);
                out.extend_from_slice(&(if *b { 1i32 } else { 0i32 }).to_le_bytes());
            }
            _ => {}
        }
    }
}

#[tauri::command]
pub fn lt_game_stats_save(app_id: u64, achievements: Vec<AchEdit>, stats: Vec<StatEdit>) -> Result<String, String> {
    let steam = steam_path_from_registry().ok_or("Steam не найден")?;
    let (account, _) = steam_user_dir(&steam).ok_or("Профиль Steam не найден")?;
    let dir = PathBuf::from(&steam).join("appcache").join("stats");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let path = dir.join(format!("UserGameStats_{account}_{app_id}.bin"));
    let mut root = kv_read_file(&path).unwrap_or_else(|| serde_json::json!({ "UserGameStats": { "Version": 1, "cache": {} } }));
    let root_obj = root.as_object_mut().ok_or("Некорректный формат UserGameStats")?;
    let container_key = if root_obj.contains_key("UserGameStats") {
        "UserGameStats".to_string()
    } else if root_obj.contains_key("cache") {
        String::new()
    } else {
        root_obj.keys().next().cloned().unwrap_or_else(|| "UserGameStats".to_string())
    };
    let target = if container_key.is_empty() {
        root_obj
    } else {
        root_obj.entry(container_key).or_insert_with(|| serde_json::json!({ "Version": 1, "cache": {} }))
            .as_object_mut().ok_or("Некорректная секция UserGameStats")?
    };
    let cache = target.entry("cache").or_insert_with(|| serde_json::json!({}))
        .as_object_mut().ok_or("Некорректная секция cache")?;
    let now_ts = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0);
    for a in achievements {
        if a.bit >= 32 { continue; }
        let entry = cache.entry(a.stat_id).or_insert_with(|| serde_json::json!({ "data": 0 }))
            .as_object_mut().ok_or("Некорректная запись достижения")?;
        let cur = entry.get("data").and_then(|v| v.as_i64()).unwrap_or(0) as u32;
        let bit_mask = 1u32 << a.bit;
        let next = if a.got { cur | bit_mask } else { cur & !bit_mask };
        entry.insert("data".into(), serde_json::json!(next as i32));
        let times = entry.entry("AchievementTimes").or_insert_with(|| serde_json::json!({}))
            .as_object_mut();
        if let Some(tm) = times {
            let bk = a.bit.to_string();
            if a.got {
                tm.entry(bk).or_insert_with(|| serde_json::json!(now_ts as i32));
            } else {
                tm.remove(&bk);
            }
        }
    }
    for s in stats {
        let entry = cache.entry(s.stat_id).or_insert_with(|| serde_json::json!({ "data": 0 }))
            .as_object_mut().ok_or("Некорректная запись статистики")?;
        let raw_i32 = if s.is_float {
            (s.value as f32).to_bits() as i32
        } else {
            s.value.round() as i32
        };
        entry.insert("data".into(), serde_json::json!(raw_i32));
    }
    let mut bytes = Vec::new();
    if let Some(m) = root.as_object() {
        kv_write_obj(&mut bytes, m);
    }
    bytes.push(8);
    if path.exists() {
        let bak = dir.join(format!("UserGameStats_{account}_{app_id}.bin.ltbak"));
        if !bak.exists() { let _ = std::fs::copy(&path, &bak); }
    }
    let tmp = dir.join(format!("UserGameStats_{account}_{app_id}.bin.tmp"));
    std::fs::write(&tmp, &bytes).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, &path).map_err(|e| e.to_string())?;
    Ok(if is_steam_running() { "saved_restart".into() } else { "saved".into() })
}

#[tauri::command]
pub fn lt_disk_free_space(path: String) -> Result<u64, String> {
    #[cfg(windows)]
    {
        use windows::Win32::Storage::FileSystem::GetDiskFreeSpaceExW;
        let mut cur = PathBuf::from(&path);
        while !cur.exists() {
            if !cur.pop() { break; }
        }
        let target = if cur.exists() { cur } else { PathBuf::from("C:\\") };
        let wide: Vec<u16> = target.to_string_lossy().encode_utf16().chain(std::iter::once(0)).collect();
        let mut avail: u64 = 0;
        unsafe {
            GetDiskFreeSpaceExW(windows::core::PCWSTR(wide.as_ptr()), Some(&mut avail), None, None)
                .map_err(|e| e.to_string())?;
        }
        Ok(avail)
    }
    #[cfg(not(windows))]
    {
        let _ = path;
        Ok(0)
    }
}

static DDM_PIDS: std::sync::Mutex<Option<std::collections::HashMap<u64, u32>>> = std::sync::Mutex::new(None);
static DDM_CANCELS: std::sync::Mutex<Option<std::collections::HashSet<u64>>> = std::sync::Mutex::new(None);

#[tauri::command]
pub fn lt_depot_downloader_cancel(app_id: u64) -> bool {
    if let Ok(mut c) = DDM_CANCELS.lock() {
        c.get_or_insert_with(std::collections::HashSet::new).insert(app_id);
    }
    let pid = DDM_PIDS.lock().ok().and_then(|mut g| g.as_mut().and_then(|m| m.remove(&app_id)));
    if let Some(pid) = pid {
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            let _ = std::process::Command::new("taskkill")
                .args(["/PID", &pid.to_string(), "/T", "/F"])
                .creation_flags(0x0800_0000)
                .output();
        }
        return true;
    }
    false
}

fn parse_ddm_percent(line: &str) -> Option<u64> {
    let idx = line.find('%')?;
    let before = line[..idx].trim();
    let token = before.rsplit(|c: char| !c.is_ascii_digit() && c != '.').next()?;
    let v: f64 = token.parse().ok()?;
    Some(v.clamp(0.0, 100.0).round() as u64)
}

#[tauri::command]
pub async fn lt_depot_downloader_start(
    app: tauri::AppHandle,
    app_id: u64,
    depots: Vec<u64>,
    dest_dir: String,
) -> Result<String, String> {
    let exe = ddm_dir().join("DepotDownloaderMod.exe");
    if !exe.exists() { return Err("DepotDownloaderMod не установлен".into()); }
    if depots.is_empty() { return Err("Не выбраны депо".into()); }
    std::fs::create_dir_all(&dest_dir).map_err(|e| e.to_string())?;
    if let Ok(mut c) = DDM_CANCELS.lock() {
        if let Some(s) = c.as_mut() { s.remove(&app_id); }
    }
    let steam = steam_path_from_registry();
    let total = depots.len();
    let mut log_all = String::new();
    for (idx, depot_id) in depots.into_iter().enumerate() {
        let cancelled = DDM_CANCELS.lock().ok().and_then(|g| g.as_ref().map(|s| s.contains(&app_id))).unwrap_or(false);
        if cancelled { return Err("Отменено".into()); }
        let mut args = vec![
            "-app".to_string(), app_id.to_string(),
            "-depot".to_string(), depot_id.to_string(),
            "-dir".to_string(), dest_dir.clone(),
        ];
        if let Some(ref st) = steam {
            if let Ok(lua) = std::fs::read_to_string(stplugin_dir(st).join(format!("{app_id}.lua"))) {
                if let Some(key) = depot_key_from_lua(&lua, depot_id) {
                    let keys = ddm_dir().join(format!("keys_{depot_id}.txt"));
                    if std::fs::write(&keys, format!("{depot_id};{key}\n")).is_ok() {
                        args.push("-depotkeys".into());
                        args.push(keys.to_string_lossy().into_owned());
                    }
                }
            }
            if let Ok(rd) = std::fs::read_dir(depotcache_dir(st)) {
                let prefix = format!("{depot_id}_");
                let newest = rd.flatten()
                    .filter(|e| {
                        let n = e.file_name().to_string_lossy().into_owned();
                        n.starts_with(&prefix) && n.ends_with(".manifest")
                    })
                    .max_by_key(|e| e.metadata().and_then(|m| m.modified()).ok());
                if let Some(m) = newest {
                    let name = m.file_name().to_string_lossy().into_owned();
                    if let Some(mid) = name.trim_end_matches(".manifest").split('_').nth(1) {
                        args.push("-manifest".into());
                        args.push(mid.to_string());
                        args.push("-manifestfile".into());
                        args.push(m.path().to_string_lossy().into_owned());
                    }
                }
            }
        }
        let exe_c = exe.clone();
        let app_c = app.clone();
        let res = tauri::async_runtime::spawn_blocking(move || -> Result<String, String> {
            use std::io::BufRead;
            let mut cmd = std::process::Command::new(&exe_c);
            cmd.args(&args).stdout(std::process::Stdio::piped()).stderr(std::process::Stdio::piped());
            #[cfg(windows)]
            {
                use std::os::windows::process::CommandExt;
                cmd.creation_flags(0x0800_0000);
            }
            let mut child = cmd.spawn().map_err(|e| e.to_string())?;
            let pid = child.id();
            if let Ok(mut g) = DDM_PIDS.lock() {
                g.get_or_insert_with(std::collections::HashMap::new).insert(app_id, pid);
            }
            let err_handle = child.stderr.take().map(|stderr| {
                std::thread::spawn(move || {
                    let mut s = String::new();
                    let mut r = std::io::BufReader::new(stderr);
                    let _ = r.read_to_string(&mut s);
                    s
                })
            });
            let mut out_buf = String::new();
            if let Some(stdout) = child.stdout.take() {
                let reader = std::io::BufReader::new(stdout);
                for line in reader.lines().map_while(Result::ok) {
                    if let Some(pct) = parse_ddm_percent(&line) {
                        let overall = ((idx as u64 * 100 + pct) / total as u64).min(100);
                        let _ = app_c.emit("lt-ddm-progress", serde_json::json!({
                            "app_id": app_id, "depot_id": depot_id, "percent": overall,
                            "depot_percent": pct, "line": line, "index": idx + 1, "total": total
                        }));
                    }
                    out_buf.push_str(&line);
                    out_buf.push('\n');
                }
            }
            let status = child.wait().map_err(|e| e.to_string())?;
            let err_buf = err_handle.and_then(|h| h.join().ok()).unwrap_or_default();
            if let Ok(mut g) = DDM_PIDS.lock() {
                if let Some(m) = g.as_mut() { m.remove(&app_id); }
            }
            let was_cancelled = DDM_CANCELS.lock().ok().and_then(|g| g.as_ref().map(|s| s.contains(&app_id))).unwrap_or(false);
            if was_cancelled { return Err("Отменено".into()); }
            if !status.success() {
                if !err_buf.trim().is_empty() {
                    if !out_buf.is_empty() { out_buf.push('\n'); }
                    out_buf.push_str(err_buf.trim());
                }
                return Err(out_buf);
            }
            Ok(out_buf)
        }).await.map_err(|e| e.to_string())??;
        log_all.push_str(&res);
    }
    Ok(log_all)
}

#[derive(Serialize)]
pub struct LaunchOverrideStatus {
    pub app_id: u64,
    pub saved: String,
    pub current: String,
    pub drifted: bool,
}

#[tauri::command]
pub fn lt_launch_overrides_check() -> Result<Vec<LaunchOverrideStatus>, String> {
    let steam = steam_path_from_registry().ok_or("Steam не найден")?;
    let cfg = lt_config_get();
    let Some(map) = cfg["launch_saved"].as_object() else { return Ok(vec![]) };
    if map.is_empty() { return Ok(vec![]); }
    let text = std::fs::read_to_string(localconfig_path(&steam)?).map_err(|e| format!("localconfig.vdf: {e}"))?;
    let mut out = Vec::new();
    for (k, v) in map {
        let Ok(app_id) = k.parse::<u64>() else { continue };
        let saved = v.as_str().unwrap_or("").to_string();
        if saved.is_empty() { continue; }
        let current = vdf_find_app_block(&text, app_id)
            .and_then(|b| b.launch_options.map(|(_, _, s)| s))
            .unwrap_or_default();
        let drifted = current != saved;
        out.push(LaunchOverrideStatus { app_id, saved, current, drifted });
    }
    out.sort_by_key(|x| x.app_id);
    Ok(out)
}
