//! Unreal Engine 4 и 5: перевод строк `.locres` (патч `.pak`) или, если их нет,
//! строк прямо в пакетах IoStore (.utoc/.ucas) с резервной копией оглавления.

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
    let enabled = paks_dir.join(UNREAL_PAK_NAME).is_file() || io_enabled(paks_dir);
    let meta: UnrealTlMeta = fs::read_to_string(paks_dir.join(UNREAL_META_FILE))
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default();
    (enabled, meta.translated, meta.total)
}

pub fn unreal_set(paks_dir: &Path, enable: bool) -> Result<(), String> {
    let mut toggled = io_set(paks_dir, enable)?;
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
    io_clear(paks_dir)?;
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
    (!paks_dir.join(UNREAL_PAK_NAME).is_file() && paks_dir.join(UNREAL_PAK_OFF).is_file()) || io_switched_off(paks_dir)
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

const IO_TOC_MAGIC: &[u8; 16] = b"-==--==--==--==-";
const IO_ORIG_SUFFIX: &str = ".pd_orig";
const IO_RU_SUFFIX: &str = ".pd_ru";
const IO_STATE_SUFFIX: &str = ".pd_state.json";
const IO_HASH_VERSION: u64 = 0xC164_0000;

fn rd_u16(d: &[u8], o: usize) -> Option<u16> {
    d.get(o..o + 2).map(|b| u16::from_le_bytes([b[0], b[1]]))
}

fn rd_u32(d: &[u8], o: usize) -> Option<u32> {
    d.get(o..o + 4).map(|b| u32::from_le_bytes([b[0], b[1], b[2], b[3]]))
}

fn rd_i32(d: &[u8], o: usize) -> Option<i32> {
    rd_u32(d, o).map(|v| v as i32)
}

fn rd_u64(d: &[u8], o: usize) -> Option<u64> {
    d.get(o..o + 8).map(|b| u64::from_le_bytes([b[0], b[1], b[2], b[3], b[4], b[5], b[6], b[7]]))
}

fn rd_fstring_at(d: &[u8], o: usize, max_chars: usize) -> Option<(String, usize)> {
    let n = rd_i32(d, o)?;
    let o = o + 4;
    if n == 0 {
        return Some((String::new(), o));
    }
    if n > 0 {
        let n = n as usize;
        if n > max_chars + 1 {
            return None;
        }
        let b = d.get(o..o + n)?;
        if b[n - 1] != 0 {
            return None;
        }
        let body = &b[..n - 1];
        if body.iter().any(|&c| c < 9 || (c > 13 && c < 32) || c >= 0x80) {
            return None;
        }
        return Some((body.iter().map(|&c| c as char).collect(), o + n));
    }
    let n = n.unsigned_abs() as usize;
    if n > max_chars + 1 {
        return None;
    }
    let b = d.get(o..o + n * 2)?;
    if b[n * 2 - 2] != 0 || b[n * 2 - 1] != 0 {
        return None;
    }
    let units: Vec<u16> = b[..n * 2 - 2].chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect();
    let s = String::from_utf16(&units).ok()?;
    if s.chars().any(|c| (c.is_control() && !matches!(c, '\r' | '\n' | '\t')) || ('\u{E000}'..='\u{F8FF}').contains(&c) || c == '\u{FFFD}') {
        return None;
    }
    Some((s, o + n * 2))
}

fn fstring_bytes(s: &str) -> Vec<u8> {
    let mut out = Vec::with_capacity(s.len() * 2 + 6);
    let _ = write_fstring(&mut out, s);
    out
}

struct IoToc {
    raw: Vec<u8>,
    header_size: usize,
    entries: usize,
    blocks: usize,
    block_size: u64,
    ol_off: usize,
    blocks_off: usize,
    methods_off: usize,
    method_count: usize,
    method_len: usize,
    dir_off: usize,
    dir_size: usize,
    meta_off: usize,
}

impl IoToc {
    fn parse(raw: Vec<u8>) -> Result<Self, String> {
        if raw.len() < 144 || &raw[..16] != IO_TOC_MAGIC {
            return Err("Неподдерживаемый формат .utoc".into());
        }
        let g = |o| rd_u32(&raw, o).unwrap_or(0) as usize;
        let header_size = g(20);
        let entries = g(24);
        let blocks = g(28);
        let method_count = g(36);
        let method_len = g(40);
        let block_size = g(44) as u64;
        let dir_size = g(48);
        let flags = raw[80];
        let seeds = g(84);
        let no_hash = g(96);
        if flags & 0x02 != 0 {
            return Err("Архив .utoc зашифрован (требуется AES-ключ)".into());
        }
        if flags & 0x04 != 0 {
            return Err("Архив .utoc подписан: менять его нельзя".into());
        }
        if block_size == 0 || header_size < 144 {
            return Err("Повреждённый заголовок .utoc".into());
        }
        let ol_off = header_size + entries * 12;
        let blocks_off = ol_off + entries * 10 + seeds * 4 + no_hash * 4;
        let methods_off = blocks_off + blocks * 12;
        let dir_off = methods_off + method_count * method_len;
        let meta_off = dir_off + dir_size;
        if meta_off > raw.len() {
            return Err("Повреждённый .utoc".into());
        }
        Ok(Self {
            raw,
            header_size,
            entries,
            blocks,
            block_size,
            ol_off,
            blocks_off,
            methods_off,
            method_count,
            method_len,
            dir_off,
            dir_size,
            meta_off,
        })
    }

    fn chunk_type(&self, i: usize) -> u8 {
        self.raw[self.header_size + i * 12 + 11]
    }

    fn chunk_range(&self, i: usize) -> (u64, u64) {
        let b = &self.raw[self.ol_off + i * 10..self.ol_off + i * 10 + 10];
        let be = |s: &[u8]| s.iter().fold(0u64, |a, &x| (a << 8) | x as u64);
        (be(&b[..5]), be(&b[5..]))
    }

    fn block(&self, i: usize) -> (u64, usize, usize, u8) {
        let e = &self.raw[self.blocks_off + i * 12..self.blocks_off + i * 12 + 12];
        let le = |s: &[u8]| s.iter().rev().fold(0u64, |a, &x| (a << 8) | x as u64);
        (le(&e[..5]), le(&e[5..8]) as usize, le(&e[8..11]) as usize, e[11])
    }

    fn method(&self, m: u8) -> String {
        if m == 0 || m as usize > self.method_count {
            return String::new();
        }
        let o = self.methods_off + (m as usize - 1) * self.method_len;
        let s = &self.raw[o..o + self.method_len];
        String::from_utf8_lossy(&s[..s.iter().position(|&c| c == 0).unwrap_or(s.len())]).to_ascii_lowercase()
    }

    fn names(&self) -> HashMap<usize, String> {
        let d = &self.raw[self.dir_off..self.dir_off + self.dir_size];
        let mut out = HashMap::new();
        let Some((mount, mut o)) = rd_fstring_at(d, 0, 4096) else { return out };
        let count = |o: usize| rd_u32(d, o).unwrap_or(0) as usize;
        let nd = count(o);
        let dirs_o = o + 4;
        o = dirs_o + nd * 16;
        let nf = count(o);
        let files_o = o + 4;
        o = files_o + nf * 12;
        let ns = count(o);
        o += 4;
        let mut strs = Vec::with_capacity(ns.min(1 << 20));
        for _ in 0..ns {
            let Some((s, n)) = rd_fstring_at(d, o, 4096) else { return out };
            strs.push(s);
            o = n;
        }
        let none = u32::MAX;
        let mut stack = vec![(0usize, String::new())];
        let mut guard = 0;
        while let Some((di, path)) = stack.pop() {
            guard += 1;
            if di >= nd || guard > nd + 8 {
                break;
            }
            let f = |k: usize| rd_u32(d, dirs_o + di * 16 + k * 4).unwrap_or(none);
            let (name, child, sib, file) = (f(0), f(1), f(2), f(3));
            let p = if name != none { format!("{path}{}/", strs.get(name as usize).cloned().unwrap_or_default()) } else { path.clone() };
            let mut fi = file;
            let mut fguard = 0;
            while fi != none && (fi as usize) < nf && fguard <= nf {
                let g = |k: usize| rd_u32(d, files_o + fi as usize * 12 + k * 4).unwrap_or(none);
                out.insert(g(2) as usize, format!("{mount}{p}{}", strs.get(g(0) as usize).cloned().unwrap_or_default()));
                fi = g(1);
                fguard += 1;
            }
            if sib != none {
                stack.push((sib as usize, path));
            }
            if child != none {
                stack.push((child as usize, p));
            }
        }
        out
    }

    fn read_chunk(&self, ucas: &mut fs::File, i: usize, ooz: &mut oozextract::Extractor) -> Result<Vec<u8>, String> {
        use std::io::{Seek, SeekFrom};
        let (off, len) = self.chunk_range(i);
        if len == 0 {
            return Ok(Vec::new());
        }
        let first = (off / self.block_size) as usize;
        let last = ((off + len - 1) / self.block_size) as usize;
        if last >= self.blocks {
            return Err("Повреждённый .utoc".into());
        }
        let mut out = Vec::with_capacity((last - first + 1) * self.block_size as usize);
        let mut buf = Vec::new();
        for b in first..=last {
            let (pos, csize, usize_, m) = self.block(b);
            buf.resize(csize, 0);
            ucas.seek(SeekFrom::Start(pos)).map_err(|e| e.to_string())?;
            ucas.read_exact(&mut buf).map_err(|e| e.to_string())?;
            let start = out.len();
            out.resize(start + usize_, 0);
            let dst = &mut out[start..];
            if m == 0 {
                dst.copy_from_slice(&buf[..usize_]);
                continue;
            }
            let method = self.method(m);
            if method == "oodle" {
                ooz.read_from_slice(&buf, dst).map_err(|e| format!("Oodle: {e:?}"))?;
            } else if method == "zlib" {
                flate2::read::ZlibDecoder::new(&buf[..]).read_exact(dst).map_err(|e| e.to_string())?;
            } else if method == "lz4" {
                lz4_flex::block::decompress_into(&buf, dst).map_err(|e| e.to_string())?;
            } else {
                return Err(format!("Неподдерживаемое сжатие архива: {method}"));
            }
        }
        let skip = (off % self.block_size) as usize;
        Ok(out[skip..skip + len as usize].to_vec())
    }

    fn with_new_chunks(&self, ucas_start: u64, new_chunks: &[(usize, Vec<u8>)]) -> (Vec<u8>, Vec<u8>) {
        let mut blocks = self.raw[self.blocks_off..self.methods_off].to_vec();
        let mut offsets = self.raw[self.ol_off..self.ol_off + self.entries * 10].to_vec();
        let mut metas = self.raw[self.meta_off..].to_vec();
        let per = if self.entries > 0 { metas.len() / self.entries } else { 0 };
        let bs = self.block_size as usize;
        let mut count = self.blocks;
        let mut pos = ucas_start;
        let mut tail = Vec::new();
        for (idx, data) in new_chunks {
            let start_block = count as u64;
            for part in data.chunks(bs) {
                tail.extend_from_slice(part);
                blocks.extend_from_slice(&pos.to_le_bytes()[..5]);
                blocks.extend_from_slice(&(part.len() as u32).to_le_bytes()[..3]);
                blocks.extend_from_slice(&(part.len() as u32).to_le_bytes()[..3]);
                blocks.push(0);
                pos += part.len() as u64;
                count += 1;
            }
            let off = start_block * self.block_size;
            let e = &mut offsets[idx * 10..idx * 10 + 10];
            e[..5].copy_from_slice(&off.to_be_bytes()[3..]);
            e[5..].copy_from_slice(&(data.len() as u64).to_be_bytes()[3..]);
            if per >= 20 {
                metas[idx * per..idx * per + 20].copy_from_slice(&blake3::hash(data).as_bytes()[..20]);
            }
        }
        let mut out = self.raw[..self.header_size].to_vec();
        out[28..32].copy_from_slice(&(count as u32).to_le_bytes());
        out.extend_from_slice(&self.raw[self.header_size..self.ol_off]);
        out.extend_from_slice(&offsets);
        out.extend_from_slice(&self.raw[self.ol_off + self.entries * 10..self.blocks_off]);
        out.extend_from_slice(&blocks);
        out.extend_from_slice(&self.raw[self.methods_off..self.meta_off]);
        out.extend_from_slice(&metas);
        (out, tail)
    }
}

struct ZenExport {
    off: u64,
    size: u64,
    name: String,
    class: u64,
}

struct ZenPkg {
    header_size: usize,
    exp_off: usize,
    names: Vec<String>,
    names_end: usize,
    imports: Vec<u64>,
    imported_pkgs: Vec<String>,
    exports: Vec<ZenExport>,
}

fn read_name_batch(d: &[u8], at: usize) -> Option<(Vec<String>, usize)> {
    let count = rd_u32(d, at)? as usize;
    if count > 1 << 20 {
        return None;
    }
    let mut o = at + 16 + count * 8;
    let mut heads = Vec::with_capacity(count);
    for i in 0..count {
        let b = d.get(o + i * 2..o + i * 2 + 2)?;
        heads.push(u16::from_be_bytes([b[0], b[1]]));
    }
    o += count * 2;
    let mut names = Vec::with_capacity(count);
    for h in heads {
        if h & 0x8000 != 0 {
            let n = (h & 0x7FFF) as usize;
            let b = d.get(o..o + n * 2)?;
            let units: Vec<u16> = b.chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect();
            names.push(String::from_utf16_lossy(&units));
            o += n * 2;
        } else {
            let n = h as usize;
            names.push(d.get(o..o + n)?.iter().map(|&c| c as char).collect::<String>());
            o += n;
        }
    }
    Some((names, o))
}

impl ZenPkg {
    fn parse(d: &[u8]) -> Option<Self> {
        if rd_u32(d, 0)? != 0 {
            return None;
        }
        let header_size = rd_u32(d, 4)? as usize;
        let mut summary = 0;
        let mut p = 40;
        while p <= 96 {
            if rd_u64(d, p + 8)? == IO_HASH_VERSION {
                summary = p;
                break;
            }
            p += 4;
        }
        if summary == 0 || header_size > d.len() {
            return None;
        }
        let exp_off = rd_u32(d, 32)? as usize;
        let mut exp_end = header_size;
        let mut o = 24;
        while o < summary {
            let v = rd_u32(d, o)? as usize;
            if v > exp_off && v < exp_end {
                exp_end = v;
            }
            o += 4;
        }
        let (names, o) = read_name_batch(d, summary)?;
        let imp_off = rd_u32(d, 28)? as usize;
        let imports: Vec<u64> = if imp_off < exp_off { (0..(exp_off - imp_off) / 8).filter_map(|i| rd_u64(d, imp_off + i * 8)).collect() } else { Vec::new() };
        let imported_pkgs = if summary >= 52 {
            let ip = rd_u32(d, 48)? as usize;
            if rd_u64(d, ip + 8) == Some(IO_HASH_VERSION) { read_name_batch(d, ip).map(|x| x.0).unwrap_or_default() } else { Vec::new() }
        } else {
            Vec::new()
        };
        if exp_end < exp_off || (exp_end - exp_off) % 72 != 0 {
            return None;
        }
        let mut exports = Vec::new();
        for i in 0..(exp_end - exp_off) / 72 {
            let e = exp_off + i * 72;
            let ni = (rd_u32(d, e + 16)? & 0x3FFF_FFFF) as usize;
            exports.push(ZenExport {
                off: rd_u64(d, e)?,
                size: rd_u64(d, e + 8)?,
                name: names.get(ni).cloned().unwrap_or_default(),
                class: rd_u64(d, e + 32)?,
            });
        }
        for x in &exports {
            if (header_size as u64).saturating_add(x.off).saturating_add(x.size) > d.len() as u64 {
                return None;
            }
        }
        Some(Self { header_size, exp_off, names, names_end: o, imports, imported_pkgs, exports })
    }

    fn range(&self, i: usize) -> (usize, usize) {
        let a = self.header_size + self.exports[i].off as usize;
        (a, a + self.exports[i].size as usize)
    }
}

#[derive(Clone, Copy, PartialEq)]
enum KRole {
    Code,
    Text,
    Key,
}

struct KNode {
    op: u8,
    spos: usize,
    send: usize,
    mpos: u32,
    kids: Vec<usize>,
    val: i32,
    var: u64,
}

struct KFix {
    pos: usize,
    region: u32,
    absolute: bool,
}

/// Дизассемблер байткода блюпринтов: позиции строк и всех смещений переходов.
struct Kismet<'a> {
    d: &'a [u8],
    p: usize,
    m: u32,
    name_mem: u32,
    nodes: Vec<KNode>,
    fixes: Vec<KFix>,
    strings: Vec<(usize, KRole)>,
    top: Vec<u32>,
    depth: u32,
}

impl<'a> Kismet<'a> {
    fn run(d: &'a [u8], start: usize, end: usize, name_mem: u32) -> Option<Self> {
        let mut k = Kismet { d: &d[..end], p: start, m: 0, name_mem, nodes: Vec::new(), fixes: Vec::new(), strings: Vec::new(), top: Vec::new(), depth: 0 };
        while k.p < end {
            k.top.push(k.m);
            k.expr()?;
        }
        if k.p != end {
            return None;
        }
        k.d = d;
        Some(k)
    }

    fn adv(&mut self, ser: usize, mem: u32) -> Option<()> {
        if self.p + ser > self.d.len() {
            return None;
        }
        self.p += ser;
        self.m += mem;
        Some(())
    }

    fn int(&mut self) -> Option<i32> {
        let v = rd_i32(self.d, self.p)?;
        self.adv(4, 4)?;
        Some(v)
    }

    fn obj(&mut self) -> Option<i32> {
        let v = rd_i32(self.d, self.p)?;
        self.adv(4, 8)?;
        Some(v)
    }

    fn name(&mut self) -> Option<()> {
        let nm = self.name_mem;
        self.adv(8, nm)
    }

    fn prop(&mut self) -> Option<u64> {
        let n = rd_i32(self.d, self.p)?;
        if !(0..=64).contains(&n) {
            return None;
        }
        let last = if n > 0 { rd_u64(self.d, self.p + 4 + (n as usize - 1) * 8)? & 0xFFFF_FFFF_3FFF_FFFF } else { u64::MAX };
        self.adv(4 + n as usize * 8 + 4, 8)?;
        Some(last)
    }

    fn skip_field(&mut self, absolute: bool) -> Option<i32> {
        let pos = self.p;
        let v = self.int()?;
        self.fixes.push(KFix { pos, region: self.m, absolute });
        Some(v)
    }

    fn args(&mut self, kids: &mut Vec<usize>, end: u8) -> Option<()> {
        loop {
            let k = self.expr()?;
            kids.push(k);
            if self.nodes[k].op == end {
                return Some(());
            }
        }
    }

    fn expr(&mut self) -> Option<usize> {
        self.depth += 1;
        if self.depth > 512 {
            return None;
        }
        let r = self.expr_inner();
        self.depth -= 1;
        r
    }

    fn expr_inner(&mut self) -> Option<usize> {
        let op = *self.d.get(self.p)?;
        let spos = self.p;
        let mpos = self.m;
        self.adv(1, 1)?;
        let mut kids = Vec::new();
        let mut val = 0;
        let mut var = u64::MAX;
        let mut text = false;
        match op {
            0x00 | 0x01 | 0x02 | 0x48 | 0x6C => var = self.prop()?,
            0x33 => {
                self.prop()?;
            }
            0x04 | 0x4E | 0x4F | 0x51 | 0x5D | 0x67 | 0x6D | 0x72 => kids.push(self.expr()?),
            0x06 | 0x4C | 0x5B => val = self.skip_field(true)?,
            0x07 => {
                val = self.skip_field(true)?;
                kids.push(self.expr()?);
            }
            0x09 => {
                self.adv(3, 3)?;
                kids.push(self.expr()?);
            }
            0x0B | 0x15 | 0x16 | 0x17 | 0x25 | 0x26 | 0x27 | 0x28 | 0x2A | 0x2D | 0x30 | 0x32 | 0x3A | 0x3C | 0x3E | 0x40
            | 0x4A | 0x4D | 0x50 | 0x53 | 0x5A | 0x5E | 0x66 => {}
            0x0C | 0x1E => self.adv(4, 4)?,
            0x0F => {
                var = self.prop()?;
                kids.push(self.expr()?);
                kids.push(self.expr()?);
            }
            0x11 => {
                self.prop()?;
                self.adv(1, 1)?;
            }
            0x12 | 0x19 | 0x1A => {
                kids.push(self.expr()?);
                let pos = self.p;
                self.int()?;
                self.prop()?;
                self.fixes.push(KFix { pos, region: self.m, absolute: false });
                kids.push(self.expr()?);
            }
            0x13 | 0x2E | 0x52 | 0x54 | 0x55 => {
                self.obj()?;
                kids.push(self.expr()?);
            }
            0x14 | 0x43 | 0x44 | 0x5C | 0x5F | 0x60 | 0x62 | 0x6B => {
                kids.push(self.expr()?);
                kids.push(self.expr()?);
            }
            0x18 => {
                self.skip_field(false)?;
                kids.push(self.expr()?);
            }
            0x1B | 0x45 => {
                self.name()?;
                self.args(&mut kids, 0x16)?;
            }
            0x1C | 0x46 | 0x63 | 0x68 => {
                val = self.obj()?;
                self.args(&mut kids, 0x16)?;
            }
            0x1D => val = self.int()?,
            0x1F => {
                let z = self.d.get(self.p..)?.iter().position(|&c| c == 0)?;
                self.adv(z + 1, z as u32 + 1)?;
                text = true;
            }
            0x34 => {
                let mut q = self.p;
                while rd_u16(self.d, q)? != 0 {
                    q += 2;
                }
                let n = q + 2 - self.p;
                self.adv(n, n as u32)?;
                text = true;
            }
            0x20 => val = self.obj()?,
            0x21 | 0x4B => self.name()?,
            0x22 | 0x23 => self.adv(24, 24)?,
            0x24 | 0x2C | 0x71 => self.adv(1, 1)?,
            0x29 => {
                let t = *self.d.get(self.p)?;
                self.adv(1, 1)?;
                val = t as i32;
                let roles: &[KRole] = match t {
                    0 => &[],
                    1 => &[KRole::Text, KRole::Key, KRole::Key],
                    2 | 3 => &[KRole::Text],
                    4 => {
                        self.obj()?;
                        &[KRole::Key, KRole::Key]
                    }
                    _ => return None,
                };
                for &role in roles {
                    let k = self.expr()?;
                    if let Some(s) = self.strings.iter_mut().find(|s| s.0 == k) {
                        s.1 = role;
                    }
                    kids.push(k);
                }
            }
            0x2B => self.adv(80, 80)?,
            0x2F => {
                self.obj()?;
                self.int()?;
                self.args(&mut kids, 0x30)?;
            }
            0x31 => {
                kids.push(self.expr()?);
                self.args(&mut kids, 0x32)?;
            }
            0x35 | 0x36 | 0x37 => self.adv(8, 8)?,
            0x38 => {
                self.adv(1, 1)?;
                kids.push(self.expr()?);
            }
            0x39 | 0x3B => {
                kids.push(self.expr()?);
                self.int()?;
                self.args(&mut kids, if op == 0x39 { 0x3A } else { 0x3C })?;
            }
            0x3D | 0x65 => {
                self.prop()?;
                self.int()?;
                self.args(&mut kids, if op == 0x3D { 0x3E } else { 0x66 })?;
            }
            0x3F => {
                self.prop()?;
                self.prop()?;
                self.int()?;
                self.args(&mut kids, 0x40)?;
            }
            0x41 => self.adv(12, 12)?,
            0x42 | 0x64 => {
                self.prop()?;
                kids.push(self.expr()?);
            }
            0x61 => {
                self.name()?;
                kids.push(self.expr()?);
                kids.push(self.expr()?);
            }
            0x69 => {
                let n = rd_u16(self.d, self.p)?;
                self.adv(2, 2)?;
                self.skip_field(true)?;
                kids.push(self.expr()?);
                for _ in 0..n {
                    kids.push(self.expr()?);
                    self.skip_field(true)?;
                    kids.push(self.expr()?);
                }
                kids.push(self.expr()?);
            }
            0x6A => {
                let t = *self.d.get(self.p)?;
                self.adv(1, 1)?;
                if t == 4 {
                    self.name()?;
                }
            }
            0x70 => {
                self.int()?;
                self.skip_field(false)?;
                self.args(&mut kids, 0x71)?;
            }
            _ => return None,
        }
        let idx = self.nodes.len();
        self.nodes.push(KNode { op, spos, send: self.p, mpos, kids, val, var });
        if text {
            self.strings.push((idx, KRole::Code));
        }
        Some(idx)
    }

    fn string(&self, node: usize) -> String {
        let n = &self.nodes[node];
        let body = &self.d[n.spos + 1..n.send];
        if n.op == 0x1F {
            body[..body.len() - 1].iter().map(|&c| c as char).collect()
        } else {
            let units: Vec<u16> = body[..body.len() - 2].chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect();
            String::from_utf16_lossy(&units)
        }
    }
}

struct KFunc<'a> {
    export: usize,
    head: usize,
    k: Kismet<'a>,
}

fn disasm_export(d: &[u8], a: usize, b: usize) -> Option<KFunc<'_>> {
    for tail in [12usize, 14] {
        if b < a + 8 + tail {
            continue;
        }
        for p in a..=b - 8 - tail {
            let (Some(bb), Some(ss)) = (rd_i32(d, p), rd_i32(d, p + 4)) else { continue };
            if bb <= 0 || ss <= 0 || p + 8 + ss as usize + tail != b {
                continue;
            }
            for nm in [12u32, 8] {
                if let Some(k) = Kismet::run(d, p + 8, p + 8 + ss as usize, nm) {
                    if k.m == bb as u32 {
                        return Some(KFunc { export: 0, head: p, k });
                    }
                }
            }
        }
    }
    None
}

fn code_line_ok(s: &str) -> bool {
    let t = s.trim();
    if !t.chars().any(|c| c.is_ascii_alphabetic()) || t.starts_with('/') || t.contains("://") || t.contains("Node failed") {
        return false;
    }
    if !t.contains(' ') && t.contains('_') {
        return false;
    }
    t.contains(' ') || t.ends_with(['.', '!', '?', '…'])
}

fn text_line_ok(s: &str) -> bool {
    let t = s.trim();
    if !t.chars().any(|c| c.is_alphabetic()) || t.contains("://") || t.starts_with('/') {
        return false;
    }
    !(t.matches(',').count() >= 2 && !t.ends_with(['.', '!', '?', '…']))
}

fn find_ftexts(d: &[u8], a: usize, b: usize) -> Vec<(usize, usize, String)> {
    let d = &d[..b];
    let mut out = Vec::new();
    let mut i = a;
    while i + 9 < b {
        if d[i] < 0x20 && d[i + 1] == 0 && d[i + 2] == 0 && d[i + 3] == 0 && d[i + 4] == 0 {
            if let Some((_, o1)) = rd_fstring_at(d, i + 5, 300) {
                if let Some((key, o2)) = rd_fstring_at(d, o1, 300) {
                    let key_ok = !key.is_empty()
                        && key.len() <= 120
                        && key.chars().all(|c| c.is_ascii_alphanumeric() || "_-.:/ ".contains(c));
                    if key_ok {
                        if let Some((src, o3)) = rd_fstring_at(d, o2, 4000) {
                            if !src.is_empty() {
                                out.push((o2, o3, src));
                                i = o3;
                                continue;
                            }
                        }
                    }
                }
            }
        }
        i += 1;
    }
    out
}

fn find_string_table(d: &[u8], a: usize, b: usize) -> Option<Vec<(usize, usize, String)>> {
    let d = &d[..b];
    for start in a..(a + 16).min(b) {
        let Some((_, mut o)) = rd_fstring_at(d, start, 1024) else { continue };
        let Some(n) = rd_i32(d, o) else { continue };
        if !(1..=200_000).contains(&n) {
            continue;
        }
        o += 4;
        let mut out = Vec::new();
        let mut ok = true;
        for _ in 0..n {
            let Some((_, k)) = rd_fstring_at(d, o, 1024) else { ok = false; break };
            let Some((src, e)) = rd_fstring_at(d, k, 1 << 16) else { ok = false; break };
            out.push((k, e, src));
            o = e;
        }
        if ok && rd_i32(d, o) == Some(0) && o + 4 == b {
            return Some(out);
        }
    }
    None
}

type StrEdit = (usize, usize, Vec<u8>, u32);

fn edit_delta(e: &StrEdit) -> i64 {
    e.2.len() as i64 - (e.1 - e.0) as i64
}

/// Ищет строки в пакете (байткод блюпринтов, FText в свойствах, таблицы строк) и, если `f`
/// вернул перевод, собирает пакет заново с пересчитанными переходами и размерами экспортов.
/// Кто говорит реплику: виджет, последним записанный в переменную перед вызовом
/// (`Create` с классом из пакета `/Game/UI/sohbetakira` → «sohbetakira»), или имя переменной.
fn speaker_keys(z: &ZenPkg, k: &Kismet) -> HashMap<usize, String> {
    let mut parent = vec![usize::MAX; k.nodes.len()];
    for (i, n) in k.nodes.iter().enumerate() {
        for &c in &n.kids {
            parent[c] = i;
        }
    }
    let class_key = |root: usize| -> Option<String> {
        let mut stack = vec![root];
        while let Some(i) = stack.pop() {
            let n = &k.nodes[i];
            if n.op == 0x20 && n.val < 0 {
                let e = *z.imports.get((-n.val - 1) as usize)?;
                if e >> 62 == 2 {
                    let pkg = z.imported_pkgs.get(((e >> 32) & 0x3FFF_FFFF) as usize)?;
                    if pkg.starts_with("/Game/") {
                        return pkg.rsplit('/').next().map(|s| s.to_lowercase());
                    }
                }
            }
            stack.extend(n.kids.iter().copied());
        }
        None
    };
    let named = |var: u64| -> Option<String> {
        let n = z.names.get((var & 0x3FFF_FFFF) as usize)?;
        let generic = ["NewVar", "CallFunc_", "Temp_", "K2Node_", "UberGraphFrame", "Widget", "AsBP", "Ref"].iter().any(|p| n.starts_with(p));
        (!generic && n.chars().any(|c| c.is_alphabetic())).then(|| n.to_lowercase())
    };
    let strings: std::collections::HashSet<usize> = k.strings.iter().map(|s| s.0).collect();
    let mut order: Vec<usize> = (0..k.nodes.len()).collect();
    order.sort_by_key(|&i| k.nodes[i].spos);
    let mut held: HashMap<u64, String> = HashMap::new();
    let mut out = HashMap::new();
    for i in order {
        let n = &k.nodes[i];
        if matches!(n.op, 0x0F | 0x5F) && n.kids.len() == 2 {
            let lhs = k.nodes[n.kids[0]].var;
            let rhs = &k.nodes[n.kids[1]];
            let key = if rhs.var != u64::MAX { held.get(&rhs.var).cloned() } else { class_key(n.kids[1]) };
            if lhs != u64::MAX {
                match key {
                    Some(key) => {
                        held.insert(lhs, key);
                    }
                    None => {
                        held.remove(&lhs);
                    }
                }
            }
        }
        if !strings.contains(&i) {
            continue;
        }
        let (mut child, mut up) = (i, parent[i]);
        for _ in 0..8 {
            if up == usize::MAX {
                break;
            }
            let p = &k.nodes[up];
            if matches!(p.op, 0x19 | 0x1A) && p.kids.len() == 2 && p.kids[1] == child {
                let obj = &k.nodes[p.kids[0]];
                if obj.var != u64::MAX {
                    if let Some(key) = held.get(&obj.var).cloned().or_else(|| named(obj.var)) {
                        out.insert(i, key);
                    }
                }
                break;
            }
            child = up;
            up = parent[up];
        }
    }
    out
}

/// Размер шрифта текстового блока сразу после его текста: ссылка на шрифт (импорт),
/// имя начертания (FName) и размер (float).
fn font_size_after(d: &[u8], z: &ZenPkg, from: usize, end: usize) -> Option<usize> {
    let stop = (from + 48).min(end.saturating_sub(16));
    for p in from..stop {
        let obj = rd_i32(d, p)?;
        if !(-(z.imports.len() as i32)..0).contains(&obj) {
            continue;
        }
        for q in p + 4..p + 20 {
            let (name, num) = (rd_u32(d, q)? as usize, rd_u32(d, q + 4)?);
            if num != 0 || name >= z.names.len() || !z.names[name].chars().all(|c| c.is_ascii_alphanumeric()) {
                continue;
            }
            let size = f32::from_le_bytes(d.get(q + 8..q + 12)?.try_into().ok()?);
            if (4.0..=200.0).contains(&size) && size.fract() * 4.0 == (size.fract() * 4.0).round() {
                return Some(q + 8);
            }
        }
    }
    None
}

fn process_package(d: &[u8], f: &mut dyn FnMut(&str, &str) -> Option<String>) -> Option<Vec<u8>> {
    let z = ZenPkg::parse(d)?;
    let uber = z.exports.iter().position(|e| e.name.starts_with("ExecuteUbergraph_"));
    let func_class = uber.map(|u| z.exports[u].class);
    let mut funcs: Vec<KFunc> = Vec::new();
    for i in 0..z.exports.len() {
        let (a, b) = z.range(i);
        if let Some(fc) = func_class {
            if z.exports[i].class != fc {
                continue;
            }
            let mut kf = disasm_export(d, a, b)?;
            kf.export = i;
            funcs.push(kf);
        } else if let Some(mut kf) = disasm_export(d, a, b) {
            kf.export = i;
            funcs.push(kf);
        }
    }
    for kf in &funcs {
        let starts: std::collections::HashSet<u32> = kf.k.top.iter().copied().collect();
        for fx in kf.k.fixes.iter().filter(|x| x.absolute) {
            let v = rd_i32(d, fx.pos)? as u32;
            if v != kf.k.m && !starts.contains(&v) {
                return None;
            }
        }
    }
    let mut edits: Vec<Vec<StrEdit>> = vec![Vec::new(); z.exports.len()];
    for kf in &funcs {
        let speakers = speaker_keys(&z, &kf.k);
        for &(node, role) in &kf.k.strings {
            let s = kf.k.string(node);
            let ok = match role {
                KRole::Key => false,
                KRole::Code => code_line_ok(&s),
                KRole::Text => text_line_ok(&s),
            };
            if !ok {
                continue;
            }
            if let Some(ru) = f(&s, speakers.get(&node).map(|x| x.as_str()).unwrap_or("")) {
                let n = &kf.k.nodes[node];
                let mut nb = Vec::with_capacity(ru.len() * 2 + 3);
                if ru.is_ascii() {
                    nb.push(0x1F);
                    nb.extend_from_slice(ru.as_bytes());
                    nb.push(0);
                } else {
                    nb.push(0x34);
                    for u in ru.encode_utf16() {
                        nb.extend_from_slice(&u.to_le_bytes());
                    }
                    nb.extend_from_slice(&[0, 0]);
                }
                edits[kf.export].push((n.spos, n.send, nb, n.mpos));
            }
        }
    }
    let has_funcs = !funcs.is_empty();
    for (i, list) in edits.iter_mut().enumerate() {
        if funcs.iter().any(|kf| kf.export == i) {
            continue;
        }
        let (a, b) = z.range(i);
        let found = match find_string_table(d, a, b) {
            Some(st) => st,
            None if has_funcs => find_ftexts(d, a, b),
            None => Vec::new(),
        };
        for (s0, s1, src) in found {
            if !text_line_ok(&src) {
                continue;
            }
            if let Some(ru) = f(&src, "") {
                let grow = ru.chars().count() as f32 / src.chars().count().max(1) as f32;
                if grow > 1.1 {
                    if let Some(at) = font_size_after(d, &z, s1, b) {
                        let size = f32::from_le_bytes(d[at..at + 4].try_into().ok()?);
                        let k = (0.95 / grow.sqrt()).clamp(0.7, 1.0);
                        list.push((at, at + 4, (size * k).to_le_bytes().to_vec(), 0));
                    }
                }
                list.push((s0, s1, fstring_bytes(&ru), 0));
            }
        }
    }
    if edits.iter().all(|e| e.is_empty()) {
        return None;
    }
    let shift = |ei: usize, pos: u32| -> i64 { edits[ei].iter().filter(|e| e.3 < pos).map(edit_delta).sum() };
    let shift_in = |ei: usize, lo: u32, hi: u32| -> i64 { edits[ei].iter().filter(|e| e.3 >= lo && e.3 < hi).map(edit_delta).sum() };
    let mut blobs: Vec<Vec<u8>> = (0..z.exports.len()).map(|i| { let (a, b) = z.range(i); d[a..b].to_vec() }).collect();
    let uber_ref = uber.map(|u| u as i32 + 1);
    for kf in &funcs {
        let ei = kf.export;
        let (a, b) = z.range(ei);
        let blob = &mut blobs[ei];
        let put = |blob: &mut Vec<u8>, pos: usize, v: i64| blob[pos - a..pos - a + 4].copy_from_slice(&(v as i32).to_le_bytes());
        for fx in &kf.k.fixes {
            let v = rd_i32(d, fx.pos)? as i64;
            let nv = if fx.absolute { v + shift(ei, v as u32) } else { v + shift_in(ei, fx.region, fx.region + v as u32) };
            if nv != v {
                put(blob, fx.pos, nv);
            }
        }
        if let (Some(ur), Some(u)) = (uber_ref, uber) {
            for n in &kf.k.nodes {
                if (n.op == 0x46 || n.op == 0x1C) && n.val == ur {
                    if let Some(kn) = n.kids.first().map(|&k| &kf.k.nodes[k]) {
                        if kn.op == 0x1D {
                            let nv = kn.val as i64 + shift(u, kn.val as u32);
                            if nv != kn.val as i64 {
                                put(blob, kn.spos + 1, nv);
                            }
                        }
                    }
                }
            }
            if ei != u && rd_i32(d, b - 8)? == ur {
                let cgo = rd_i32(d, b - 4)?;
                if cgo > 0 {
                    put(blob, b - 4, cgo as i64 + shift(u, cgo as u32));
                }
            }
        }
        let total: i64 = edits[ei].iter().map(edit_delta).sum();
        if total != 0 {
            put(blob, kf.head, rd_i32(d, kf.head)? as i64 + total);
            put(blob, kf.head + 4, rd_i32(d, kf.head + 4)? as i64 + total);
        }
    }
    for (i, list) in edits.iter().enumerate() {
        let (a, _) = z.range(i);
        let mut list: Vec<&StrEdit> = list.iter().collect();
        list.sort_by(|x, y| y.0.cmp(&x.0));
        for (s0, s1, nb, _) in list {
            blobs[i].splice(s0 - a..s1 - a, nb.iter().copied());
        }
    }
    let mut order: Vec<usize> = (0..z.exports.len()).collect();
    order.sort_by_key(|&i| z.exports[i].off);
    let data_end = (0..z.exports.len()).map(|i| z.range(i).1).max().unwrap_or(z.header_size);
    let mut out = d[..z.header_size].to_vec();
    let mut new_off = vec![0u64; z.exports.len()];
    for &i in &order {
        new_off[i] = (out.len() - z.header_size) as u64;
        out.extend_from_slice(&blobs[i]);
    }
    out.extend_from_slice(&d[data_end..]);
    for i in 0..z.exports.len() {
        let e = z.exp_off + i * 72;
        out[e..e + 8].copy_from_slice(&new_off[i].to_le_bytes());
        out[e + 8..e + 16].copy_from_slice(&(blobs[i].len() as u64).to_le_bytes());
    }
    Some(out)
}

#[derive(Serialize, Deserialize, Default)]
struct IoState {
    ucas_size: u64,
    orig_hash: String,
    patched_hash: String,
}

fn io_path(utoc: &Path, suffix: &str) -> PathBuf {
    let mut s = utoc.as_os_str().to_os_string();
    s.push(suffix);
    PathBuf::from(s)
}

fn io_state(utoc: &Path) -> Option<IoState> {
    fs::read_to_string(io_path(utoc, IO_STATE_SUFFIX)).ok().and_then(|s| serde_json::from_str(&s).ok())
}

fn hash_file(p: &Path) -> String {
    fs::read(p).map(|d| blake3::hash(&d).to_hex().to_string()).unwrap_or_default()
}

/// Резервная копия годится, только если игра не обновлялась после патча.
fn io_state_valid(utoc: &Path) -> Option<IoState> {
    let st = io_state(utoc)?;
    let ucas = utoc.with_extension("ucas");
    if !io_path(utoc, IO_ORIG_SUFFIX).is_file() || fs::metadata(&ucas).map(|m| m.len()).unwrap_or(0) < st.ucas_size {
        return None;
    }
    let live = hash_file(utoc);
    (live == st.orig_hash || live == st.patched_hash).then_some(st)
}

fn io_drop_backup(utoc: &Path) {
    for sfx in [IO_ORIG_SUFFIX, IO_RU_SUFFIX, IO_STATE_SUFFIX] {
        let _ = fs::remove_file(io_path(utoc, sfx));
    }
}

fn game_utocs(paks_dir: &Path) -> Vec<PathBuf> {
    let mut v: Vec<PathBuf> = fs::read_dir(paks_dir)
        .map(|rd| {
            rd.flatten()
                .map(|e| e.path())
                .filter(|p| {
                    let n = p.file_name().map(|s| s.to_string_lossy().to_lowercase()).unwrap_or_default();
                    n.ends_with(".utoc") && n != "global.utoc" && !n.starts_with("zzz_pd_translate_")
                })
                .collect()
        })
        .unwrap_or_default();
    v.sort();
    v
}

fn io_patched_utocs(paks_dir: &Path) -> Vec<PathBuf> {
    game_utocs(paks_dir).into_iter().filter(|u| io_state(u).is_some()).collect()
}

pub struct IoStoreTexts {
    containers: Vec<IoContainer>,
    strings: Vec<String>,
    speakers: HashMap<String, Vec<String>>,
}

struct IoContainer {
    utoc: PathBuf,
    pkgs: Vec<usize>,
    fonts: Vec<usize>,
}

fn open_base_toc(utoc: &Path) -> Result<IoToc, String> {
    let base = if io_state_valid(utoc).is_some() { io_path(utoc, IO_ORIG_SUFFIX) } else { utoc.to_path_buf() };
    IoToc::parse(fs::read(&base).map_err(|e| e.to_string())?)
}

fn for_each_package(utoc: &Path, toc: &IoToc, only: Option<&[usize]>, mut cb: impl FnMut(usize, Vec<u8>)) -> Result<(), String> {
    let names = toc.names();
    let mut ucas = fs::File::open(utoc.with_extension("ucas")).map_err(|e| e.to_string())?;
    let mut ooz = oozextract::Extractor::new();
    for i in 0..toc.entries {
        match only {
            Some(list) if !list.contains(&i) => continue,
            Some(_) => {}
            None => {
                if toc.chunk_type(i) != 1 {
                    continue;
                }
                let Some(n) = names.get(&i) else { continue };
                if n.contains("/Engine/") || n.contains("/Plugins/") {
                    continue;
                }
            }
        }
        cb(i, toc.read_chunk(&mut ucas, i, &mut ooz)?);
    }
    Ok(())
}

fn extract_iostore(paks_dir: &Path) -> Result<IoStoreTexts, String> {
    let mut containers = Vec::new();
    let mut seen = std::collections::HashSet::new();
    let mut strings = Vec::new();
    let mut refs = std::collections::HashSet::new();
    let mut speakers: HashMap<String, Vec<String>> = HashMap::new();
    for utoc in game_utocs(paks_dir) {
        let toc = open_base_toc(&utoc)?;
        let mut pkgs = Vec::new();
        for_each_package(&utoc, &toc, None, |i, data| {
            if let Some(z) = ZenPkg::parse(&data) {
                refs.extend(z.names.into_iter().filter(|n| n.starts_with("/Engine/") || n.starts_with("/Game/")));
            }
            let mut found = false;
            process_package(&data, &mut |s: &str, who: &str| {
                found = true;
                if seen.insert(s.to_string()) {
                    strings.push(s.to_string());
                }
                if !who.is_empty() {
                    let list = speakers.entry(s.to_string()).or_default();
                    if !list.iter().any(|w| w == who) {
                        list.push(who.to_string());
                    }
                }
                None
            });
            if found {
                pkgs.push(i);
            }
        })?;
        containers.push(IoContainer { utoc, pkgs, fonts: Vec::new() });
    }
    if strings.is_empty() {
        return Err("Не нашёл текста игры ни в .locres, ни внутри архивов .utoc".into());
    }
    for c in &mut containers {
        let toc = open_base_toc(&c.utoc)?;
        let names = toc.names();
        let cand: Vec<usize> = (0..toc.entries)
            .filter(|&i| toc.chunk_type(i) == 1 && names.get(&i).and_then(|n| package_path_of(n)).is_some_and(|p| refs.contains(&p)))
            .collect();
        let mut fonts = Vec::new();
        for_each_package(&c.utoc, &toc, Some(&cand), |i, data| {
            if ZenPkg::parse(&data).is_some_and(|z| z.names.iter().any(|n| n == "PF_G8")) && patch_offline_font(&data).is_some() {
                fonts.push(i);
            }
        })?;
        c.fonts = fonts;
    }
    containers.retain(|c| !c.pkgs.is_empty() || !c.fonts.is_empty());
    Ok(IoStoreTexts { containers, strings, speakers })
}

/// Пакеты с переводом дописываются в конец .ucas, оглавление .utoc переписывается.
/// Пока пишем, в игре лежит исходный .utoc: при сбое игра остаётся рабочей.
fn io_write(utoc: &Path, chunks: Vec<(usize, Vec<u8>)>, enable: bool) -> Result<(), String> {
    use std::io::{Seek, SeekFrom};
    let ucas = utoc.with_extension("ucas");
    let orig = io_path(utoc, IO_ORIG_SUFFIX);
    let mut st = match io_state_valid(utoc) {
        Some(st) => st,
        None => {
            io_drop_backup(utoc);
            fs::copy(utoc, &orig).map_err(pak_write_error)?;
            let st = IoState {
                ucas_size: fs::metadata(&ucas).map_err(|e| e.to_string())?.len(),
                orig_hash: hash_file(utoc),
                patched_hash: String::new(),
            };
            fs::write(io_path(utoc, IO_STATE_SUFFIX), serde_json::to_string(&st).unwrap_or_default()).map_err(pak_write_error)?;
            st
        }
    };
    let toc = IoToc::parse(fs::read(&orig).map_err(|e| e.to_string())?)?;
    fs::copy(&orig, utoc).map_err(pak_write_error)?;
    let (new_toc, tail) = toc.with_new_chunks(st.ucas_size, &chunks);
    let mut f = fs::OpenOptions::new().write(true).open(&ucas).map_err(pak_write_error)?;
    f.set_len(st.ucas_size).map_err(pak_write_error)?;
    f.seek(SeekFrom::Start(st.ucas_size)).map_err(|e| e.to_string())?;
    f.write_all(&tail).map_err(pak_write_error)?;
    f.flush().map_err(|e| e.to_string())?;
    drop(f);
    st.patched_hash = blake3::hash(&new_toc).to_hex().to_string();
    fs::write(io_path(utoc, IO_STATE_SUFFIX), serde_json::to_string(&st).unwrap_or_default()).map_err(pak_write_error)?;
    if enable {
        let tmp = io_path(utoc, ".tmp");
        fs::write(&tmp, &new_toc).map_err(pak_write_error)?;
        crate::translate::renpy::engine::replace_file(&tmp, utoc).map_err(pak_write_error)?;
        let _ = fs::remove_file(io_path(utoc, IO_RU_SUFFIX));
    } else {
        fs::write(io_path(utoc, IO_RU_SUFFIX), &new_toc).map_err(pak_write_error)?;
    }
    Ok(())
}

/// `adjust(оригинал, перевод, говорящий)` правит перевод под конкретного говорящего (род).
pub type SpeakerAdjust<'a> = &'a dyn Fn(&str, &str, &str) -> String;

fn write_iostore(texts: &IoStoreTexts, translated: &HashMap<String, String>, adjust: SpeakerAdjust, enable: bool) -> Result<(), String> {
    for c in &texts.containers {
        let toc = open_base_toc(&c.utoc)?;
        let mut chunks = Vec::new();
        for_each_package(&c.utoc, &toc, Some(&c.pkgs), |i, data| {
            let mut tr = |s: &str, who: &str| translated.get(s).filter(|t| !t.trim().is_empty() && t.as_str() != s).map(|t| adjust(s, t, who));
            if let Some(out) = process_package(&data, &mut tr) {
                chunks.push((i, out));
            }
        })?;
        for_each_package(&c.utoc, &toc, Some(&c.fonts), |i, data| {
            if let Some(out) = patch_offline_font(&data) {
                chunks.push((i, out));
            }
        })?;
        chunks.sort_by_key(|x| x.0);
        io_write(&c.utoc, chunks, enable)?;
    }
    Ok(())
}

fn io_set(paks_dir: &Path, enable: bool) -> Result<bool, String> {
    let mut any = false;
    for utoc in io_patched_utocs(paks_dir) {
        if io_state_valid(&utoc).is_none() {
            continue;
        }
        any = true;
        let ru = io_path(&utoc, IO_RU_SUFFIX);
        if enable && ru.is_file() {
            crate::translate::renpy::engine::replace_file(&ru, &utoc).map_err(pak_write_error)?;
        } else if !enable && !ru.is_file() {
            fs::copy(&utoc, &ru).map_err(pak_write_error)?;
            fs::copy(io_path(&utoc, IO_ORIG_SUFFIX), &utoc).map_err(pak_write_error)?;
        }
    }
    Ok(any)
}

fn io_enabled(paks_dir: &Path) -> bool {
    io_patched_utocs(paks_dir).iter().any(|u| !io_path(u, IO_RU_SUFFIX).is_file() && io_state_valid(u).is_some())
}

fn io_switched_off(paks_dir: &Path) -> bool {
    io_patched_utocs(paks_dir).iter().any(|u| io_path(u, IO_RU_SUFFIX).is_file())
}

fn io_clear(paks_dir: &Path) -> Result<(), String> {
    for utoc in io_patched_utocs(paks_dir) {
        if let Some(st) = io_state_valid(&utoc) {
            fs::copy(io_path(&utoc, IO_ORIG_SUFFIX), &utoc).map_err(pak_write_error)?;
            let f = fs::OpenOptions::new().write(true).open(utoc.with_extension("ucas")).map_err(pak_write_error)?;
            f.set_len(st.ucas_size).map_err(pak_write_error)?;
        }
        io_drop_backup(&utoc);
    }
    Ok(())
}

pub enum UnrealTexts {
    Locres(Vec<LocresFile>),
    IoStore(IoStoreTexts),
}

impl UnrealTexts {
    pub fn strings(&self) -> Vec<&str> {
        match self {
            UnrealTexts::Locres(files) => files.iter().flat_map(|lf| lf.strings.iter().map(|(s, _)| s.as_str())).collect(),
            UnrealTexts::IoStore(t) => t.strings.iter().map(|s| s.as_str()).collect(),
        }
    }

    /// Кто произносит строку (ключи говорящих из байткода); у `.locres` их нет.
    pub fn speakers(&self) -> Option<&HashMap<String, Vec<String>>> {
        match self {
            UnrealTexts::Locres(_) => None,
            UnrealTexts::IoStore(t) => Some(&t.speakers),
        }
    }

    pub fn files(&self) -> usize {
        match self {
            UnrealTexts::Locres(files) => files.len(),
            UnrealTexts::IoStore(t) => t.containers.iter().map(|c| c.pkgs.len() + c.fonts.len()).sum(),
        }
    }
}

/// `.locres`, если они есть; иначе строки прямо из пакетов IoStore (.utoc/.ucas).
pub fn extract_unreal_texts(paks_dir: &Path, game_dir: &Path) -> Result<UnrealTexts, String> {
    match extract_unreal_locres(paks_dir, game_dir) {
        Ok(files) => Ok(UnrealTexts::Locres(files)),
        Err(locres_err) => {
            if game_utocs(paks_dir).is_empty() {
                return Err(locres_err);
            }
            extract_iostore(paks_dir).map(UnrealTexts::IoStore)
        }
    }
}

pub fn write_unreal_patch(
    paks_dir: &Path,
    texts: &UnrealTexts,
    translated: &HashMap<String, String>,
    adjust: SpeakerAdjust,
    enable: bool,
) -> Result<(), String> {
    match texts {
        UnrealTexts::Locres(files) => write_unreal_patch_pak(paks_dir, files, translated, enable),
        UnrealTexts::IoStore(t) => write_iostore(t, translated, adjust, enable),
    }
}

/// Символы, которых может не хватать офлайн-шрифтам (TextRender): кириллица и знаки препинания.
fn font_wanted_chars() -> Vec<char> {
    let mut v: Vec<char> = ('А'..='я').collect();
    v.extend(['Ё', 'ё']);
    v.extend(",!()«»—–…;*%+=№\"'?:.-".chars());
    v
}

struct FontChar {
    u: i32,
    v: i32,
    w: i32,
    h: i32,
}

/// Квадраты расстояний до ближайшей точки `set` (Felzenszwalb), по строкам и столбцам.
fn edt(set: &[bool], w: usize, h: usize) -> Vec<f32> {
    const INF: f32 = 1e20;
    let mut f: Vec<f32> = set.iter().map(|&s| if s { 0.0 } else { INF }).collect();
    let n = w.max(h);
    let mut buf = vec![0f32; n];
    let mut out = vec![0f32; n];
    let mut v = vec![0usize; n];
    let mut z = vec![0f32; n + 1];
    let mut pass = |line: &mut dyn FnMut(usize) -> f32, len: usize, put: &mut dyn FnMut(usize, f32)| {
        for (q, b) in buf.iter_mut().enumerate().take(len) {
            *b = line(q);
        }
        let mut k = 0usize;
        v[0] = 0;
        z[0] = -INF;
        z[1] = INF;
        for q in 1..len {
            let mut s;
            loop {
                let p = v[k];
                s = ((buf[q] + (q * q) as f32) - (buf[p] + (p * p) as f32)) / (2.0 * q as f32 - 2.0 * p as f32);
                if s <= z[k] && k > 0 {
                    k -= 1;
                } else {
                    break;
                }
            }
            if s <= z[k] {
                v[0] = q;
                z[0] = -INF;
                z[1] = INF;
                k = 0;
                continue;
            }
            k += 1;
            v[k] = q;
            z[k] = s;
            z[k + 1] = INF;
        }
        k = 0;
        for (q, o) in out.iter_mut().enumerate().take(len) {
            while z[k + 1] < q as f32 {
                k += 1;
            }
            let p = v[k];
            *o = (q as f32 - p as f32).powi(2) + buf[p];
        }
        for (q, &o) in out.iter().enumerate().take(len) {
            put(q, o);
        }
    };
    for x in 0..w {
        let col: Vec<f32> = (0..h).map(|y| f[y * w + x]).collect();
        let mut res = vec![0f32; h];
        pass(&mut |q| col[q], h, &mut |q, val| res[q] = val);
        for y in 0..h {
            f[y * w + x] = res[y];
        }
    }
    for y in 0..h {
        let row: Vec<f32> = f[y * w..y * w + w].to_vec();
        let mut res = vec![0f32; w];
        pass(&mut |q| row[q], w, &mut |q, val| res[q] = val);
        f[y * w..y * w + w].copy_from_slice(&res);
    }
    f
}

fn system_font(black: bool) -> Option<Vec<u8>> {
    let win = std::env::var("WINDIR").unwrap_or_else(|_| "C:\\Windows".into());
    let fonts = Path::new(&win).join("Fonts");
    let order: &[&str] = if black { &["ariblk.ttf", "arialbd.ttf", "arial.ttf"] } else { &["arialbd.ttf", "arial.ttf"] };
    order.iter().find_map(|n| fs::read(fonts.join(n)).ok())
}

/// Офлайн-шрифт UE (TextRender): таблица символов, `CharRemap` и одна страница-текстура
/// без сжатия (distance field). Дорисовывает недостающие символы в новые ряды страницы.
fn patch_offline_font(d: &[u8]) -> Option<Vec<u8>> {
    use ab_glyph::{Font, FontRef, ScaleFont};
    let z = ZenPkg::parse(d)?;
    if z.exports.len() < 2 {
        return None;
    }
    let pad = rd_u64(d, z.names_end)? as usize;
    let bulk_size_at = z.names_end + 8 + pad;
    if rd_u64(d, bulk_size_at)? != 32 {
        return None;
    }
    let bulk = bulk_size_at + 8;
    let bulk_off = rd_u64(d, bulk)? as usize;
    let bulk_len = rd_u64(d, bulk + 16)? as usize;

    let mut font_ei = None;
    let mut chars: Vec<FontChar> = Vec::new();
    let mut chars_at = 0;
    let mut remap_at = 0;
    let mut remap: Vec<(u16, u16)> = Vec::new();
    for i in 0..z.exports.len() {
        let (a, b) = z.range(i);
        let mut p = a;
        loop {
            let frag = rd_u16(d, p)?;
            p += 2;
            if frag & 0x80 != 0 {
                p = usize::MAX;
                break;
            }
            if frag & 0x100 != 0 {
                break;
            }
            if p >= b {
                p = usize::MAX;
                break;
            }
        }
        if p == usize::MAX {
            continue;
        }
        let Some(n) = rd_i32(d, p) else { continue };
        if !(32..=4096).contains(&n) || p + 4 + n as usize * 21 > b {
            continue;
        }
        let mut list = Vec::with_capacity(n as usize);
        let mut ok = true;
        for k in 0..n as usize {
            let o = p + 4 + k * 21;
            let c = FontChar { u: rd_i32(d, o)?, v: rd_i32(d, o + 4)?, w: rd_i32(d, o + 8)?, h: rd_i32(d, o + 12)? };
            if d[o + 16] != 0 || c.u < 0 || c.v < 0 || c.w < 0 || c.h < 0 || c.w > 4096 || c.h > 4096 {
                ok = false;
                break;
            }
            list.push(c);
        }
        if !ok {
            continue;
        }
        let mut q = b.checked_sub(4)?;
        let mut found = None;
        while q > p + 4 + n as usize * 21 {
            if let Some(m) = rd_i32(d, q) {
                if m > 0 && q + 4 + m as usize * 4 == b {
                    found = Some((q, m as usize));
                    break;
                }
            }
            q -= 1;
        }
        let Some((q, m)) = found else { continue };
        let pairs: Vec<(u16, u16)> = (0..m).map(|k| (rd_u16(d, q + 4 + k * 4).unwrap_or(0), rd_u16(d, q + 6 + k * 4).unwrap_or(0))).collect();
        if pairs.iter().any(|&(_, idx)| idx as usize >= list.len()) {
            continue;
        }
        font_ei = Some(i);
        chars = list;
        chars_at = p;
        remap_at = q;
        remap = pairs;
        break;
    }
    let font_ei = font_ei?;
    let idx_of = |c: char| -> Option<usize> {
        let cu = c as u32;
        remap.iter().find(|&&(k, _)| k as u32 == cu).map(|&(_, i)| i as usize).filter(|&i| chars[i].w > 0 && chars[i].h > 0)
    };
    let missing: Vec<char> = font_wanted_chars().into_iter().filter(|&c| idx_of(c).is_none()).collect();
    if missing.is_empty() {
        return None;
    }

    let mut tex = None;
    for i in 0..z.exports.len() {
        if i == font_ei {
            continue;
        }
        let (a, b) = z.range(i);
        let hay = &d[a..b];
        if let Some(pos) = hay.windows(10).position(|w| w == b"\x06\x00\x00\x00PF_G8\x00") {
            let f = a + pos;
            let sx = rd_u32(d, f - 12)? as usize;
            let sy = rd_u32(d, f - 8)? as usize;
            let pix = a + bulk_off;
            if rd_u32(d, f + 14)? == 1 && sx * sy == bulk_len && pix + bulk_len + 8 <= b
                && rd_u32(d, pix + bulk_len)? as usize == sx && rd_u32(d, pix + bulk_len + 4)? as usize == sy {
                tex = Some((i, f, sx, sy, pix));
                break;
            }
        }
    }
    let (tex_ei, fmt_at, sx, sy, pix) = tex?;
    let page = &d[pix..pix + sx * sy];
    let px = |x: i32, y: i32| page[y as usize * sx + x as usize];

    let hc = idx_of('H').map(|i| &chars[i])?;
    let rows_in = |c: &FontChar| -> Option<(i32, i32, i32, i32)> {
        let mut top = None;
        let mut bot = 0;
        let mut left = i32::MAX;
        let mut right = 0;
        for y in 0..c.h {
            for x in 0..c.w {
                if px(c.u + x, c.v + y) >= 128 {
                    top.get_or_insert(y);
                    bot = y;
                    left = left.min(x);
                    right = right.max(x);
                }
            }
        }
        top.map(|t| (t, bot, left, right))
    };
    let (h_top, h_bot, h_left, _) = rows_in(hc)?;
    let cap_px = (h_bot - h_top + 1) as f32;
    let baseline = (h_bot + 1) as f32;
    let mid = hc.v + (h_top + h_bot) / 2;
    let edge_v = px(hc.u + h_left, mid) as f32;
    let far_v = px(hc.u, mid) as f32;
    let slope = if h_left > 0 { ((edge_v - far_v) / h_left as f32).clamp(1.0, 64.0) } else { 2.6 };
    let stem = idx_of('I').and_then(|i| rows_in(&chars[i])).map(|(_, _, l, r)| (r - l + 1) as f32).unwrap_or(cap_px * 0.15);

    let ttf = system_font(stem / cap_px > 0.28)?;
    let font = FontRef::try_from_slice(&ttf).ok()?;
    let unit_glyph = font.glyph_id('H').with_scale(font.height_unscaled());
    let cap_units = -font.outline_glyph(unit_glyph)?.px_bounds().min.y;
    if cap_units <= 0.0 {
        return None;
    }
    let scale = cap_px / cap_units * font.height_unscaled();
    let sf = font.as_scaled(scale);
    let h_adv = sf.h_advance(font.glyph_id('H'));
    let extra = (hc.w as f32 - h_adv).max(0.0);
    let cell_h = hc.h;

    let used_bottom = chars.iter().filter(|c| c.w > 0 && c.h > 0).map(|c| c.v + c.h).max().unwrap_or(0);
    let margin = chars.iter().filter(|c| c.w > 0).map(|c| c.u).min().unwrap_or(4).clamp(2, 16);
    let gap = 5;
    let mut placed: Vec<(char, FontChar)> = Vec::new();
    let (mut cx, mut cy) = (margin, used_bottom + gap);
    for &c in &missing {
        let gid = font.glyph_id(c);
        if gid.0 == 0 {
            continue;
        }
        let w = (sf.h_advance(gid) + extra).ceil() as i32;
        if cx + w + margin > sx as i32 {
            cx = margin;
            cy += cell_h + gap;
        }
        placed.push((c, FontChar { u: cx, v: cy, w, h: cell_h }));
        cx += w + gap;
    }
    if placed.is_empty() {
        return None;
    }
    let need = (cy + cell_h + gap) as usize;
    let mut new_sy = sy;
    while new_sy < need {
        new_sy *= 2;
    }
    if new_sy > 4096 {
        return None;
    }
    let mut new_page = page.to_vec();
    new_page.resize(sx * new_sy, 0);
    const SS: usize = 4;
    for (c, fc) in &placed {
        let (w, h) = (fc.w as usize * SS, fc.h as usize * SS);
        let mut inside = vec![false; w * h];
        let gid = font.glyph_id(*c);
        let glyph = gid.with_scale_and_position(scale * SS as f32, ab_glyph::point(extra * 0.5 * SS as f32, baseline * SS as f32));
        if let Some(outline) = font.outline_glyph(glyph) {
            let bb = outline.px_bounds();
            outline.draw(|x, y, cov| {
                let gx = x as i32 + bb.min.x as i32;
                let gy = y as i32 + bb.min.y as i32;
                if cov >= 0.5 && gx >= 0 && gy >= 0 && (gx as usize) < w && (gy as usize) < h {
                    inside[gy as usize * w + gx as usize] = true;
                }
            });
        }
        let outside: Vec<bool> = inside.iter().map(|&b| !b).collect();
        let to_in = edt(&inside, w, h);
        let to_out = edt(&outside, w, h);
        for y in 0..fc.h as usize {
            for x in 0..fc.w as usize {
                let hx = x * SS + SS / 2;
                let hy = y * SS + SS / 2;
                let k = hy * w + hx;
                let dist = if inside[k] { to_out[k].sqrt() - 0.5 } else { -(to_in[k].sqrt() - 0.5) } / SS as f32;
                let val = (128.0 + dist * slope).round().clamp(0.0, 255.0) as u8;
                new_page[(fc.v as usize + y) * sx + fc.u as usize + x] = val;
            }
        }
    }

    let (fa, fb) = z.range(font_ei);
    let mut font_blob = d[fa..fb].to_vec();
    let base = chars.len();
    let mut recs = Vec::with_capacity(placed.len() * 21);
    for (_, fc) in &placed {
        for v in [fc.u, fc.v, fc.w, fc.h] {
            recs.extend_from_slice(&v.to_le_bytes());
        }
        recs.push(0);
        recs.extend_from_slice(&0i32.to_le_bytes());
    }
    let mut pairs = Vec::with_capacity(placed.len() * 4);
    for (k, (c, _)) in placed.iter().enumerate() {
        let cu = *c as u32;
        if cu > 0xFFFF || base + k > 0xFFFF {
            return None;
        }
        pairs.extend_from_slice(&(cu as u16).to_le_bytes());
        pairs.extend_from_slice(&((base + k) as u16).to_le_bytes());
    }
    let rel_chars = chars_at - fa;
    let rel_remap = remap_at - fa;
    font_blob.extend_from_slice(&pairs);
    font_blob[rel_remap..rel_remap + 4].copy_from_slice(&((remap.len() + placed.len()) as i32).to_le_bytes());
    let recs_at = rel_chars + 4 + base * 21;
    font_blob.splice(recs_at..recs_at, recs);
    font_blob[rel_chars..rel_chars + 4].copy_from_slice(&((base + placed.len()) as i32).to_le_bytes());

    let (ta, tb) = z.range(tex_ei);
    let mut tex_blob = d[ta..tb].to_vec();
    let rel_pix = pix - ta;
    let rel_fmt = fmt_at - ta;
    let mut old_dims = (sx as u32).to_le_bytes().to_vec();
    old_dims.extend_from_slice(&(sy as u32).to_le_bytes());
    let mut new_dims = (sx as u32).to_le_bytes().to_vec();
    new_dims.extend_from_slice(&(new_sy as u32).to_le_bytes());
    let mut o = 0;
    while o + 8 <= rel_fmt {
        if tex_blob[o..o + 8] == old_dims[..] {
            tex_blob[o..o + 8].copy_from_slice(&new_dims);
            o += 8;
        } else {
            o += 1;
        }
    }
    tex_blob[rel_fmt - 8..rel_fmt - 4].copy_from_slice(&(new_sy as u32).to_le_bytes());
    tex_blob[rel_pix + bulk_len + 4..rel_pix + bulk_len + 8].copy_from_slice(&(new_sy as u32).to_le_bytes());
    tex_blob.splice(rel_pix..rel_pix + bulk_len, new_page.iter().copied());

    let mut order: Vec<usize> = (0..z.exports.len()).collect();
    order.sort_by_key(|&i| z.exports[i].off);
    let data_end = (0..z.exports.len()).map(|i| z.range(i).1).max().unwrap_or(z.header_size);
    let mut out = d[..z.header_size].to_vec();
    out[bulk + 16..bulk + 24].copy_from_slice(&((sx * new_sy) as u64).to_le_bytes());
    let mut new_off = vec![0u64; z.exports.len()];
    let mut sizes = vec![0u64; z.exports.len()];
    for &i in &order {
        new_off[i] = (out.len() - z.header_size) as u64;
        let blob: &[u8] = if i == font_ei {
            &font_blob
        } else if i == tex_ei {
            &tex_blob
        } else {
            let (a, b) = z.range(i);
            &d[a..b]
        };
        sizes[i] = blob.len() as u64;
        out.extend_from_slice(blob);
    }
    out.extend_from_slice(&d[data_end..]);
    for i in 0..z.exports.len() {
        let e = z.exp_off + i * 72;
        out[e..e + 8].copy_from_slice(&new_off[i].to_le_bytes());
        out[e + 8..e + 16].copy_from_slice(&sizes[i].to_le_bytes());
    }
    Some(out)
}

fn package_path_of(chunk_name: &str) -> Option<String> {
    let rel = chunk_name.trim_start_matches("../../../");
    let rel = rel.strip_suffix(".uasset").or_else(|| rel.strip_suffix(".umap"))?;
    if let Some(r) = rel.strip_prefix("Engine/Content/") {
        return Some(format!("/Engine/{r}"));
    }
    let (_, r) = rel.split_once("/Content/")?;
    if rel.contains("/Plugins/") {
        return None;
    }
    Some(format!("/Game/{r}"))
}
