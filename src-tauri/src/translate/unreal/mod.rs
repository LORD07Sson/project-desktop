//! Unreal Engine 4 и 5: перевод строк `.locres` и сборка патча `.pak`.

use std::collections::HashMap;
use std::fs;
use std::io::{BufReader, BufWriter, Cursor, Read, Write};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

const UNREAL_PAK_NAME: &str = "zzz_pd_translate_P.pak";
const UNREAL_PAK_OFF: &str = "zzz_pd_translate_P.pak.off";
const UNREAL_META_FILE: &str = "zz_pd_translate.unreal.json";
const UNREAL_RU_FILE: &str = "zz_pd_translate.unreal.ru.json";
const LOCRES_MAGIC: [u8; 16] = [
    0x0E, 0x14, 0x74, 0x75, 0x67, 0x4A, 0x03, 0xFC,
    0x4A, 0x15, 0x90, 0x9D, 0xC3, 0x37, 0x7F, 0x1B,
];

pub(super) fn detect_unreal_dir(dir: &Path) -> Option<(PathBuf, PathBuf, PathBuf)> {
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
    let mut toggled = false;
    if let Ok(rd) = fs::read_dir(paks_dir) {
        for entry in rd.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            if enable && name.starts_with("zzz_pd_translate_") && name.ends_with("_P.pak.off") {
                let dst = paks_dir.join(name.trim_end_matches(".off"));
                fs::rename(entry.path(), dst).map_err(|e| e.to_string())?;
                toggled = true;
            } else if !enable && name.starts_with("zzz_pd_translate_") && name.ends_with("_P.pak") {
                let dst = paks_dir.join(format!("{name}.off"));
                let _ = fs::remove_file(&dst);
                fs::rename(entry.path(), dst).map_err(|e| e.to_string())?;
                toggled = true;
            }
        }
    }
    if enable && !toggled && !paks_dir.join(UNREAL_PAK_NAME).is_file() {
        return Err("Патч перевода Unreal ещё не создан, нажмите «Перевести»".into());
    }
    Ok(())
}

pub fn unreal_ru_path(paks_dir: &Path) -> PathBuf {
    paks_dir.join(UNREAL_RU_FILE)
}

pub fn unreal_clear(paks_dir: &Path) -> Result<(), String> {
    if let Ok(rd) = fs::read_dir(paks_dir) {
        for entry in rd.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            if is_patch_name(&name) || (name.starts_with("zzz_pd_translate_") && name.ends_with("_P.pak.tmp")) {
                let _ = fs::remove_file(entry.path());
            }
        }
    }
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
    pub pak_version: repak::Version,
    pub version: u8,
    pub prefix: Vec<u8>,
    pub strings: Vec<(String, i32)>,
}

impl LocresFile {
    pub fn parse(rel_path: String, mount_point: String, pak_version: repak::Version, raw: &[u8]) -> Result<Self, String> {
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
            pak_version,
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
                    if let Ok(lf) = LocresFile::parse(rel_s, "../../../".into(), repak::Version::V3, &raw) {
                        out.push(lf);
                    }
                }
            }
        }
    }
}

fn read_pak_locres(pak_path: &Path, out: &mut Vec<LocresFile>) -> Result<(), String> {
    let f = fs::File::open(pak_path).map_err(|e| e.to_string())?;
    let file_len = f.metadata().map_err(|e| e.to_string())?.len();
    if file_len < 64 {
        return Ok(());
    }
    let mut reader = BufReader::new(f);
    let pak = match repak::PakBuilder::new().reader(&mut reader) {
        Ok(p) => p,
        Err(repak::Error::Encrypted | repak::Error::Encryption | repak::Error::UnsupportedOrEncrypted(_)) => {
            return Err("Архив .pak зашифрован (требуется AES-ключ)".into());
        }
        Err(_) => return Ok(()),
    };
    let mount_point = pak.mount_point().to_string();
    let pak_version = pak.version();
    let mut last_err: Option<String> = None;
    for filename in pak.files() {
        let low = filename.to_lowercase().replace('\\', "/");
        if !low.ends_with(".locres") {
            continue;
        }
        if format!("{}{low}", mount_point.to_lowercase()).trim_start_matches("../").starts_with("engine/") {
            continue;
        }
        if !(low.contains("/en/") || low.contains("/en-us/") || low.contains("/en_us/") || low.contains("/en-gb/")) {
            continue;
        }
        match pak.get(&filename, &mut reader) {
            Ok(data) => {
                if let Ok(lf) = LocresFile::parse(filename.replace('\\', "/"), mount_point.clone(), pak_version, &data) {
                    out.push(lf);
                }
            }
            Err(repak::Error::Encrypted | repak::Error::Encryption) => {
                last_err = Some("Файл .locres внутри .pak зашифрован".into());
            }
            Err(repak::Error::Oodle) => {
                last_err = Some("Архив .pak сжат Oodle (пока не поддерживается)".into());
            }
            Err(e) => {
                last_err = Some(e.to_string());
            }
        }
    }
    if out.is_empty() {
        if let Some(err) = last_err {
            return Err(err);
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
                n.ends_with(".pak") && !n.starts_with("zzz_pd_translate_")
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
        return Err("У игры нет английских файлов локализации (.locres): такой перевод пока не поддерживается".into());
    }
    let mut dedup: Vec<LocresFile> = Vec::with_capacity(out.len());
    let mut idx_by_rel: HashMap<String, usize> = HashMap::new();
    for lf in out {
        let key = lf.rel_path.to_ascii_lowercase();
        if let Some(&pos) = idx_by_rel.get(&key) {
            dedup[pos] = lf;
        } else {
            idx_by_rel.insert(key, dedup.len());
            dedup.push(lf);
        }
    }
    Ok(dedup)
}

fn is_patch_name(name: &str) -> bool {
    name.starts_with("zzz_pd_translate_") && (name.ends_with("_P.pak") || name.ends_with("_P.pak.off"))
}

fn pak_write_error(e: std::io::Error) -> String {
    // 5 — нет доступа, 32 — файл занят другой программой.
    if matches!(e.raw_os_error(), Some(5 | 32)) {
        "Файл перевода занят или защищён от записи. Закройте игру и попробуйте снова".into()
    } else {
        e.to_string()
    }
}

fn write_pak(path: &Path, version: repak::Version, mount_point: String, files: &[&LocresFile], translated: &HashMap<String, String>) -> Result<(), String> {
    let f = fs::File::create(path).map_err(pak_write_error)?;
    let mut writer = repak::PakBuilder::new().writer(BufWriter::new(f), version, mount_point, None);
    for lf in files {
        let payload = lf.serialize(translated)?;
        writer.write_file(&lf.rel_path, false, &payload).map_err(|e| e.to_string())?;
    }
    let mut bw = writer.write_index().map_err(|e| e.to_string())?;
    bw.flush().map_err(|e| e.to_string())
}

/// Патч уже создан, но выключен кнопкой.
pub fn unreal_switched_off(paks_dir: &Path) -> bool {
    !paks_dir.join(UNREAL_PAK_NAME).is_file() && paks_dir.join(UNREAL_PAK_OFF).is_file()
}

/// Сначала собирает новые файлы рядом, потом меняет старые: при ошибке прежний перевод остаётся.
pub fn write_unreal_patch_pak(
    paks_dir: &Path,
    locres_files: &[LocresFile],
    translated: &HashMap<String, String>,
    enable: bool,
) -> Result<(), String> {
    let mut groups: Vec<(String, repak::Version, Vec<&LocresFile>)> = Vec::new();
    for lf in locres_files {
        if let Some(g) = groups.iter_mut().find(|g| g.0 == lf.mount_point && g.1 == lf.pak_version) {
            g.2.push(lf);
        } else {
            groups.push((lf.mount_point.clone(), lf.pak_version, vec![lf]));
        }
    }
    let mut built: Vec<(PathBuf, String)> = Vec::with_capacity(groups.len());
    let mut result = Ok(());
    for (idx, (mount_point, pak_version, files)) in groups.into_iter().enumerate() {
        let pak_name = if idx == 0 {
            UNREAL_PAK_NAME.to_string()
        } else {
            format!("zzz_pd_translate_{}_P.pak", idx + 1)
        };
        let tmp_path = paks_dir.join(format!("{pak_name}.tmp"));
        result = write_pak(&tmp_path, pak_version, mount_point, &files, translated);
        built.push((tmp_path, if enable { pak_name } else { format!("{pak_name}.off") }));
        if result.is_err() {
            break;
        }
    }
    if result.is_ok() {
        for (tmp_path, name) in &built {
            result = crate::translate::renpy::engine::replace_file(tmp_path, &paks_dir.join(name)).map_err(pak_write_error);
            if result.is_err() {
                break;
            }
        }
    }
    if result.is_err() {
        for (tmp_path, _) in &built {
            let _ = fs::remove_file(tmp_path);
        }
        return result;
    }
    for entry in fs::read_dir(paks_dir).map_err(|e| e.to_string())?.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        if is_patch_name(&name) && !built.iter().any(|(_, keep)| *keep == name) {
            fs::remove_file(entry.path()).map_err(pak_write_error)?;
        }
    }
    Ok(())
}
