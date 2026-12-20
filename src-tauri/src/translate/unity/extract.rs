use std::collections::HashSet;
use std::fs;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Mutex;

const MIN_LEN: usize = 6;
const MAX_LEN: usize = 4000;
const CHUNK: usize = 16 << 20;
const CACHE_FILE: &str = "extracted.txt";
const CACHE_KEY: &str = "extracted.key";
const CACHE_VERSION: &str = "4";

fn is_serialized_name(name: &str) -> bool {
    name.ends_with(".assets") || name.starts_with("level") && name[5..].chars().all(|c| c.is_ascii_digit()) && name.len() > 5
}

fn skip_ext(name: &str) -> bool {
    [".ress", ".resource", ".dll", ".bank", ".json", ".txt", ".xml", ".hash", ".bin", ".config", ".info", ".mp4", ".webm", ".ogg", ".wav", ".usm", ".acb", ".awb"]
        .iter()
        .any(|e| name.ends_with(e))
}

fn foreign_table(name: &str) -> bool {
    (name.contains("string-tables") || name.contains("stringtables") || name.contains("localization-assets"))
        && !(name.contains("english") || name.contains("(en)") || name.contains("_en_") || name.contains("-en_") || name.contains("shared"))
}

fn collect_files(data: &Path) -> Vec<PathBuf> {
    let mut out = Vec::new();
    let mut stack = vec![data.to_path_buf()];
    while let Some(dir) = stack.pop() {
        let Ok(rd) = fs::read_dir(&dir) else { continue };
        for e in rd.flatten() {
            let p = e.path();
            let Ok(ft) = e.file_type() else { continue };
            if ft.is_dir() {
                let n = e.file_name().to_string_lossy().to_ascii_lowercase();
                if n != "managed" && n != "plugins" && n != "monobleedingedge" && n != "il2cpp_data" {
                    stack.push(p);
                }
                continue;
            }
            let name = e.file_name().to_string_lossy().to_ascii_lowercase();
            if skip_ext(&name) || foreign_table(&name) {
                continue;
            }
            out.push(p);
        }
    }
    out.sort();
    out
}

fn data_dir(root: &Path) -> Option<PathBuf> {
    fs::read_dir(root)
        .ok()?
        .flatten()
        .map(|e| e.path())
        .find(|p| p.is_dir() && p.file_name().and_then(|n| n.to_str()).is_some_and(|n| n.ends_with("_Data")))
}

fn has_word_shape(s: &str) -> bool {
    let mut run = 0;
    for c in s.chars() {
        if c.is_ascii_lowercase() {
            run += 1;
            if run >= 3 {
                return true;
            }
        } else {
            run = 0;
        }
    }
    false
}

fn strip_tags(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut depth = 0usize;
    for c in s.chars() {
        match c {
            '<' => depth += 1,
            '>' if depth > 0 => depth -= 1,
            _ if depth == 0 => out.push(c),
            _ => {}
        }
    }
    out
}

fn accept(s: &str) -> bool {
    let t = s.trim();
    if t.len() < MIN_LEN || !t.contains(' ') {
        return false;
    }
    if t.chars().any(|c| matches!(c, '{' | '}' | '\\' | '_' | '\u{0}'..='\u{8}' | '\u{b}'..='\u{1f}' | '\u{7f}' | '\u{fffd}')) {
        return false;
    }
    let low = t.to_ascii_lowercase();
    if ["assets/", "packages/", "http://", "https://", ".prefab", ".asset", ".png", ".mat ", ".shader", ".cs ", "unityengine", "system."]
        .iter()
        .any(|p| low.contains(p))
    {
        return false;
    }
    if low.contains("base layer") || t.contains(" -> ") || t.split_whitespace().any(|w| w.matches('-').count() >= 2 && w.split('-').filter(|p| p.len() >= 3).count() >= 2) {
        return false;
    }
    let plain = strip_tags(t);
    if !has_word_shape(&plain) {
        return false;
    }
    let (mut ascii, mut other) = (0usize, 0usize);
    for c in plain.chars().filter(|c| c.is_alphabetic()) {
        if c.is_ascii() {
            ascii += 1;
        } else {
            other += 1;
        }
    }
    ascii >= 4 && other * 10 <= ascii
}

struct Scanner {
    out: Vec<String>,
    seen: HashSet<String>,
}

impl Scanner {
    fn scan(&mut self, buf: &[u8], base: u64, old: usize) {
        let mut i = ((4 - (base % 4) as usize) % 4) as usize;
        while i + 4 <= buf.len() {
            let len = u32::from_le_bytes([buf[i], buf[i + 1], buf[i + 2], buf[i + 3]]) as usize;
            if (MIN_LEN..=MAX_LEN).contains(&len) && i + 4 + len <= buf.len() && (i >= old || i + 4 + len > old) {
                let body = &buf[i + 4..i + 4 + len];
                let b0 = body[0];
                if (0x20..0x7f).contains(&b0) || b0 >= 0xc2 {
                    if let Ok(s) = std::str::from_utf8(body) {
                        if accept(s) {
                            let s = s.trim_end_matches('\0').to_string();
                            if self.seen.insert(s.clone()) {
                                self.out.push(s);
                            }
                            i += (4 + len + 3) & !3;
                            continue;
                        }
                    }
                }
            }
            i += 4;
        }
    }
}

fn scan_stream(sc: &mut Scanner, carry: &mut Vec<u8>, base: &mut u64, block: &[u8]) {
    let old = carry.len();
    carry.extend_from_slice(block);
    sc.scan(carry, *base, old);
    let keep = (MAX_LEN + 8).min(carry.len());
    let drop = carry.len() - keep;
    let drop = drop - drop % 4;
    carry.drain(..drop);
    *base += drop as u64;
}

fn read_cstr(f: &mut fs::File) -> Option<()> {
    let mut b = [0u8; 1];
    for _ in 0..256 {
        f.read_exact(&mut b).ok()?;
        if b[0] == 0 {
            return Some(());
        }
    }
    None
}

fn be_u32(b: &[u8], o: usize) -> u32 {
    u32::from_be_bytes([b[o], b[o + 1], b[o + 2], b[o + 3]])
}

fn decompress(kind: u32, data: &[u8], size: usize) -> Option<Vec<u8>> {
    match kind {
        0 => Some(data.to_vec()),
        2 | 3 => lz4_flex::block::decompress(data, size).ok(),
        _ => None,
    }
}

fn scan_bundle(path: &Path, sc: &mut Scanner) -> Option<()> {
    let mut f = fs::File::open(path).ok()?;
    let file_len = f.metadata().ok()?.len();
    let mut sig = [0u8; 8];
    f.read_exact(&mut sig).ok()?;
    let mut ver = [0u8; 4];
    f.read_exact(&mut ver).ok()?;
    let version = u32::from_be_bytes(ver);
    read_cstr(&mut f)?;
    read_cstr(&mut f)?;
    let mut hdr = [0u8; 20];
    f.read_exact(&mut hdr).ok()?;
    let csz = be_u32(&hdr, 8) as usize;
    let usz = be_u32(&hdr, 12) as usize;
    let flags = be_u32(&hdr, 16);
    if version >= 7 {
        let pos = f.stream_position().ok()?;
        f.seek(SeekFrom::Start((pos + 15) & !15)).ok()?;
    }
    let mut info = vec![0u8; csz];
    if flags & 0x80 != 0 {
        let back = f.stream_position().ok()?;
        f.seek(SeekFrom::Start(file_len.checked_sub(csz as u64)?)).ok()?;
        f.read_exact(&mut info).ok()?;
        f.seek(SeekFrom::Start(back)).ok()?;
    } else {
        f.read_exact(&mut info).ok()?;
    }
    let info = decompress(flags & 0x3f, &info, usz)?;
    if flags & 0x200 != 0 {
        let pos = f.stream_position().ok()?;
        f.seek(SeekFrom::Start((pos + 15) & !15)).ok()?;
    }
    let count = u32::from_be_bytes(info.get(16..20)?.try_into().ok()?) as usize;
    let mut carry = Vec::new();
    let mut base = 0u64;
    let mut buf = Vec::new();
    for k in 0..count {
        let o = 20 + k * 10;
        let b = info.get(o..o + 10)?;
        let (u, c, fl) = (be_u32(b, 0) as usize, be_u32(b, 4) as usize, u16::from_be_bytes([b[8], b[9]]) as u32);
        buf.resize(c, 0);
        f.read_exact(&mut buf).ok()?;
        let block = decompress(fl & 0x3f, &buf, u)?;
        scan_stream(sc, &mut carry, &mut base, &block);
    }
    Some(())
}

fn scan_plain(path: &Path, sc: &mut Scanner) -> Option<()> {
    let mut f = fs::File::open(path).ok()?;
    let mut carry = Vec::new();
    let mut base = 0u64;
    let mut buf = vec![0u8; CHUNK];
    loop {
        let n = f.read(&mut buf).ok()?;
        if n == 0 {
            return Some(());
        }
        scan_stream(sc, &mut carry, &mut base, &buf[..n]);
    }
}

fn scan_file(path: &Path) -> Vec<String> {
    let mut sc = Scanner { out: Vec::new(), seen: HashSet::new() };
    let name = path.file_name().map(|n| n.to_string_lossy().to_ascii_lowercase()).unwrap_or_default();
    let mut sig = [0u8; 8];
    let is_bundle = fs::File::open(path).and_then(|mut f| f.read_exact(&mut sig)).is_ok() && &sig == b"UnityFS\0";
    if is_bundle {
        let _ = scan_bundle(path, &mut sc);
    } else if is_serialized_name(&name) || name.starts_with("sharedassets") || name == "resources.assets" {
        let _ = scan_plain(path, &mut sc);
    }
    sc.out
}

fn fingerprint(files: &[PathBuf]) -> String {
    let mut out = String::from(CACHE_VERSION);
    for p in files {
        let Ok(m) = fs::metadata(p) else { continue };
        let t = m.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map(|d| d.as_secs()).unwrap_or(0);
        out.push_str(&format!("\n{}|{}|{}", p.display(), m.len(), t));
    }
    format!("{:x}", <sha2::Sha256 as sha2::Digest>::digest(out.as_bytes()))
}

pub fn unity_extract_strings(root: &Path, work: &Path) -> Vec<String> {
    let Some(data) = data_dir(root) else { return Vec::new() };
    let files = collect_files(&data);
    let key = fingerprint(&files);
    if fs::read_to_string(work.join(CACHE_KEY)).is_ok_and(|k| k.trim() == key) {
        if let Ok(text) = fs::read_to_string(work.join(CACHE_FILE)) {
            return text.lines().map(|l| l.replace("\\n", "\n")).collect();
        }
    }
    let results: Vec<Mutex<Vec<String>>> = files.iter().map(|_| Mutex::new(Vec::new())).collect();
    let next = AtomicUsize::new(0);
    let threads = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(4).clamp(2, 16);
    std::thread::scope(|s| {
        for _ in 0..threads {
            s.spawn(|| loop {
                let i = next.fetch_add(1, Ordering::Relaxed);
                let Some(p) = files.get(i) else { break };
                *results[i].lock().unwrap_or_else(|e| e.into_inner()) = scan_file(p);
            });
        }
    });
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for r in results {
        for s in r.into_inner().unwrap_or_default() {
            if seen.insert(s.clone()) {
                out.push(s);
            }
        }
    }
    if fs::create_dir_all(work).is_ok() {
        let body: Vec<String> = out.iter().map(|s| s.replace('\n', "\\n")).collect();
        let _ = fs::write(work.join(CACHE_FILE), body.join("\n"));
        let _ = fs::write(work.join(CACHE_KEY), key);
    }
    out
}
