use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Mutex;

const MIN_LEN: usize = 6;
const QUOTED_MIN_LEN: usize = 5;
const TABLE_MIN_LEN: usize = 2;
const MAX_LEN: usize = 4000;
const CHUNK: usize = 16 << 20;
const CACHE_FILE: &str = "extracted.txt";
const CACHE_KEY: &str = "extracted.key";
const CACHE_VERSION: &str = "9";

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

const TEXT_EXT: &[&str] = &[".txt", ".json", ".csv", ".tsv", ".xml", ".yaml", ".yml", ".lang", ".loc", ".ini", ".srt", ".po"];
const TEXT_LIMIT: u64 = 64 << 20;

#[derive(Clone, Copy)]
enum Source {
    Asset,
    Text,
    Code,
    Il2cpp,
}

fn classify(path: &Path, data: &Path) -> Option<Source> {
    let name = path.file_name()?.to_string_lossy().to_ascii_lowercase();
    let rel = path.strip_prefix(data).ok()?.to_string_lossy().to_ascii_lowercase().replace('\\', "/");
    if rel.starts_with("managed/") {
        return (name.starts_with("assembly-csharp") && name.ends_with(".dll")).then_some(Source::Code);
    }
    if name == "global-metadata.dat" {
        return Some(Source::Il2cpp);
    }
    if rel.starts_with("streamingassets/") && TEXT_EXT.iter().any(|e| name.ends_with(e)) {
        let addressables = rel.starts_with("streamingassets/aa/") && (name.starts_with("catalog") || name == "settings.json" || name == "link.xml");
        let small = fs::metadata(path).is_ok_and(|m| m.len() <= TEXT_LIMIT);
        return (!addressables && small && !foreign_table(&name)).then_some(Source::Text);
    }
    if skip_ext(&name) || foreign_table(&name) {
        return None;
    }
    Some(Source::Asset)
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
                if n != "plugins" && n != "monobleedingedge" && n != "resources" || dir == data && n == "resources" {
                    stack.push(p);
                }
                continue;
            }
            if classify(&p, data).is_some() {
                out.push(p);
            }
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

fn strip_placeholders(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut rest = s;
    while let Some(i) = rest.find('{') {
        out.push_str(&rest[..i]);
        let tail = &rest[i + 1..];
        match tail.find('}') {
            Some(j) if j > 0 && j <= 40 && tail[..j].chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | ':' | '0'..='9')) => {
                out.push('X');
                rest = &tail[j + 1..];
            }
            _ => {
                out.push('{');
                rest = tail;
            }
        }
    }
    out.push_str(rest);
    out
}

fn quoted_word(t: &str) -> bool {
    let Some(inner) = t.strip_prefix('"').and_then(|x| x.strip_suffix('"')) else { return false };
    let plain = strip_tags(inner);
    let first = plain.chars().find(|c| c.is_alphabetic());
    (plain.ends_with(['.', '!', '?', '…', '~', '❤', '*']) || first.is_some_and(char::is_uppercase))
        && plain.chars().filter(char::is_ascii_alphabetic).count() >= 2
        && !plain.chars().any(|c| c.is_whitespace() || c.is_control() || c.is_ascii_digit() || matches!(c, '_' | '/' | '\\' | '=' | '{' | '}' | '"'))
        && plain.chars().all(|c| !c.is_alphabetic() || c.is_ascii())
}

fn accept_table(s: &str) -> bool {
    let t = s.trim().trim_end_matches('\0');
    if t.len() > MAX_LEN || t.chars().any(|c| c == '\u{fffd}' || c.is_control() && !matches!(c, '\n' | '\r' | '\t')) {
        return false;
    }
    let low = t.to_ascii_lowercase();
    if ["assets/", "cab-", "unity.", "unityengine."].iter().any(|p| low.starts_with(p))
        || low.ends_with(".bundle")
        || !low.contains(' ') && strip_tags(&low).contains('_')
        || t == "SmartFormatTag"
    {
        return false;
    }
    let plain = strip_placeholders(&strip_tags(t));
    let ascii = plain.chars().filter(char::is_ascii_alphabetic).count();
    let other = plain.chars().filter(|c| c.is_alphabetic() && !c.is_ascii()).count();
    ascii >= 2 && other * 10 <= ascii
}

fn accept(s: &str) -> bool {
    let t = s.trim();
    if !t.contains(' ') {
        return (QUOTED_MIN_LEN..=MAX_LEN).contains(&t.len()) && quoted_word(t);
    }
    if t.len() < MIN_LEN {
        return false;
    }
    let body = strip_placeholders(&strip_tags(t));
    if body.chars().any(|c| matches!(c, '{' | '}' | '\\' | '_' | '\u{0}'..='\u{8}' | '\u{b}'..='\u{1f}' | '\u{7f}' | '\u{fffd}')) {
        return false;
    }
    let low = t.to_ascii_lowercase();
    if ["assets/", "packages/", "http://", "https://", ".prefab", ".asset", ".png", ".mat ", ".shader", ".cs ", "unityengine", "system."]
        .iter()
        .any(|p| low.contains(p))
    {
        return false;
    }
    if low.contains("stencil:") || t.split_whitespace().any(|w| !w.contains("..") && w.trim_end_matches(['.', ',', '!', '?']).matches('.').count() >= 2) {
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

fn accept_code(s: &str) -> bool {
    if s != s.trim() || !accept(s) || s.chars().any(|c| c.is_alphabetic() && !c.is_ascii()) {
        return false;
    }
    let first = s.chars().next().unwrap_or(' ');
    if !(first.is_ascii_uppercase() || first == '"') || s.ends_with([':', '\'', '=', ',', '(', '[', '-']) {
        return false;
    }
    if s.contains(['[', ']', '#', '=', '|', '{', '}']) || s.contains(": ") && s.split(": ").next().is_some_and(|h| h.split_whitespace().count() <= 3 && h.chars().next().is_some_and(char::is_uppercase)) {
        return false;
    }
    let low = s.to_ascii_lowercase();
    ![
        "gameobject", "component", "serializ", "unassigned", "null", "exception", "debug", "inspector", "prefab", "animator", "node", "proxy",
        "invalid", "failed", "error", "warning", "unable to", "can't find", "cannot find", "not found", "missing", "developer", "instance",
        "yyyy", "mm/dd", "hh:mm", "scrollwheel", "input manager", "callback", "deprecated", "initializ",
    ]
    .iter()
    .any(|w| low.contains(w))
}

struct Scanner {
    out: Vec<String>,
    seen: HashSet<String>,
    code: bool,
    table: bool,
}

impl Scanner {
    fn push(&mut self, s: &str) {
        let t = s.trim_matches(|c: char| c == '\0' || c == '\r' || c == '\u{feff}');
        if (if self.code { accept_code(t) } else { accept(t) }) && self.seen.insert(t.to_string()) {
            self.out.push(t.to_string());
        }
    }

    fn scan(&mut self, buf: &[u8], base: u64, old: usize) {
        let mut i = ((4 - (base % 4) as usize) % 4) as usize;
        while i + 4 <= buf.len() {
            let len = u32::from_le_bytes([buf[i], buf[i + 1], buf[i + 2], buf[i + 3]]) as usize;
            let min = if self.table { TABLE_MIN_LEN } else { QUOTED_MIN_LEN };
            if (min..=MAX_LEN).contains(&len) && i + 4 + len <= buf.len() && (i >= old || i + 4 + len > old) {
                let body = &buf[i + 4..i + 4 + len];
                let b0 = body[0];
                if (0x20..0x7f).contains(&b0) || b0 >= 0xc2 {
                    if let Ok(s) = std::str::from_utf8(body) {
                        if if self.table { accept_table(s) } else { accept(s) } {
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

const MAX_BLOCK: usize = 256 << 20;

fn decompress(kind: u32, data: &[u8], size: usize) -> Option<Vec<u8>> {
    if size > MAX_BLOCK {
        return None;
    }
    match kind {
        0 => Some(data.to_vec()),
        1 => {
            let mut out = Vec::with_capacity(size);
            let opts = lzma_rs::decompress::Options {
                unpacked_size: lzma_rs::decompress::UnpackedSize::UseProvided(Some(size as u64)),
                ..Default::default()
            };
            lzma_rs::lzma_decompress_with_options(&mut &data[..], &mut out, &opts).ok()?;
            Some(out)
        }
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
    if csz as u64 > file_len || usz > MAX_BLOCK {
        return None;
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
        if c as u64 > file_len || u > MAX_BLOCK {
            return None;
        }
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

const FOREIGN: &[&str] = &[
    "fr", "de", "es", "it", "pt", "ptbr", "pt-br", "ru", "ja", "jp", "zh", "zhcn", "zh-cn", "zh-hans", "zhtw", "zh-tw", "zh-hant", "cn", "tw", "ko", "kr",
    "pl", "tr", "uk", "ua", "nl", "sv", "cs", "hu", "ro", "ar", "th", "vi", "id", "french", "german", "spanish", "italian", "portuguese", "russian",
    "japanese", "chinese", "korean", "polish", "turkish", "schinese", "tchinese", "simplifiedchinese", "traditionalchinese", "brazilian", "ukrainian",
];
const ENGLISH: &[&str] = &["en", "eng", "english", "en-us", "en-gb", "enus", "engb", "text_en", "en_us", "en_gb"];

fn lang_key(k: &str) -> String {
    k.trim().to_ascii_lowercase().chars().filter(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_')).collect()
}

fn json_strings(v: &serde_json::Value, sc: &mut Scanner) {
    match v {
        serde_json::Value::String(s) => sc.push(s),
        serde_json::Value::Array(a) => a.iter().for_each(|x| json_strings(x, sc)),
        serde_json::Value::Object(o) => {
            for (k, x) in o {
                if !FOREIGN.contains(&lang_key(k).as_str()) {
                    json_strings(x, sc);
                }
            }
        }
        _ => {}
    }
}

fn csv_rows(text: &str, sep: char) -> Vec<Vec<String>> {
    let mut rows = Vec::new();
    let mut row = Vec::new();
    let mut cell = String::new();
    let mut quoted = false;
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        if quoted {
            if c == '"' {
                if chars.peek() == Some(&'"') {
                    cell.push('"');
                    chars.next();
                } else {
                    quoted = false;
                }
            } else {
                cell.push(c);
            }
        } else if c == '"' && cell.is_empty() {
            quoted = true;
        } else if c == sep {
            row.push(std::mem::take(&mut cell));
        } else if c == '\n' {
            row.push(std::mem::take(&mut cell));
            rows.push(std::mem::take(&mut row));
        } else if c != '\r' {
            cell.push(c);
        }
    }
    if !cell.is_empty() || !row.is_empty() {
        row.push(cell);
        rows.push(row);
    }
    rows
}

fn csv_strings(text: &str, sep: char, sc: &mut Scanner) {
    let rows = csv_rows(text, sep);
    let Some(head) = rows.first() else { return };
    let keys: Vec<String> = head.iter().map(|h| lang_key(h)).collect();
    let pick: Vec<usize> = if let Some(i) = keys.iter().position(|k| ENGLISH.contains(&k.as_str())) {
        vec![i]
    } else {
        (0..keys.len()).filter(|&i| !FOREIGN.contains(&keys[i].as_str())).collect()
    };
    for r in &rows[1..] {
        for &i in &pick {
            if let Some(c) = r.get(i) {
                sc.push(c);
            }
        }
    }
}

fn scan_text(path: &Path, sc: &mut Scanner) -> Option<()> {
    let bytes = fs::read(path).ok()?;
    let text = if bytes.starts_with(&[0xff, 0xfe]) {
        let u: Vec<u16> = bytes[2..].chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect();
        String::from_utf16_lossy(&u)
    } else {
        String::from_utf8_lossy(&bytes).into_owned()
    };
    let name = path.file_name()?.to_string_lossy().to_ascii_lowercase();
    if name.ends_with(".json") {
        if let Ok(v) = serde_json::from_str::<serde_json::Value>(text.trim_start_matches('\u{feff}')) {
            json_strings(&v, sc);
            return Some(());
        }
    }
    if name.ends_with(".csv") || name.ends_with(".tsv") {
        let first = text.lines().next().unwrap_or("");
        let sep = if name.ends_with(".tsv") || first.matches('\t').count() > first.matches(',').count() { '\t' } else if first.matches(';').count() > first.matches(',').count() { ';' } else { ',' };
        csv_strings(&text, sep, sc);
        return Some(());
    }
    let plain = if name.ends_with(".xml") { strip_tags(&text.replace('>', ">\n")) } else { text };
    for line in plain.lines() {
        let l = line.trim();
        let l = l.split_once('=').filter(|(k, _)| !k.contains(' ') && !k.is_empty()).map(|(_, v)| v.trim()).unwrap_or(l);
        let l = l.strip_prefix("msgstr ").or_else(|| l.strip_prefix("msgid ")).unwrap_or(l).trim_matches('"');
        sc.push(l);
    }
    Some(())
}

fn le_u16(b: &[u8], o: usize) -> Option<u16> {
    Some(u16::from_le_bytes(b.get(o..o + 2)?.try_into().ok()?))
}

fn le_u32(b: &[u8], o: usize) -> Option<u32> {
    Some(u32::from_le_bytes(b.get(o..o + 4)?.try_into().ok()?))
}

fn scan_dotnet(path: &Path, sc: &mut Scanner) -> Option<()> {
    let b = fs::read(path).ok()?;
    let pe = le_u32(&b, 0x3c)? as usize;
    if b.get(pe..pe + 4)? != b"PE\0\0" {
        return None;
    }
    let sections = le_u16(&b, pe + 6)? as usize;
    let opt_size = le_u16(&b, pe + 20)? as usize;
    let opt = pe + 24;
    let dirs = match le_u16(&b, opt)? {
        0x10b => opt + 96,
        0x20b => opt + 112,
        _ => return None,
    };
    let rva_to_off = |rva: u32| -> Option<usize> {
        let table = opt + opt_size;
        for i in 0..sections {
            let s = table + i * 40;
            let (vsize, va, raw_size, raw) = (le_u32(&b, s + 8)?, le_u32(&b, s + 12)?, le_u32(&b, s + 16)?, le_u32(&b, s + 20)?);
            if rva >= va && rva < va + vsize.max(raw_size) {
                return Some((rva - va + raw) as usize);
            }
        }
        None
    };
    let cli = rva_to_off(le_u32(&b, dirs + 14 * 8)?)?;
    let meta = rva_to_off(le_u32(&b, cli + 8)?)?;
    if le_u32(&b, meta)? != 0x424a_5342 {
        return None;
    }
    let vlen = le_u32(&b, meta + 12)? as usize;
    let mut p = meta + 16 + vlen + 2;
    let streams = le_u16(&b, p)? as usize;
    p += 2;
    for _ in 0..streams {
        let (off, size) = (le_u32(&b, p)? as usize, le_u32(&b, p + 4)? as usize);
        p += 8;
        let name_start = p;
        while *b.get(p)? != 0 {
            p += 1;
        }
        let name = &b[name_start..p];
        p = (p + 4) & !3;
        if name != b"#US" {
            continue;
        }
        let heap = b.get(meta + off..meta + off + size)?;
        let mut i = 1;
        while i < heap.len() {
            let c = heap[i] as usize;
            let (len, hdr) = if c & 0x80 == 0 {
                (c, 1)
            } else if c & 0xc0 == 0x80 {
                (((c & 0x3f) << 8) | *heap.get(i + 1)? as usize, 2)
            } else if c & 0xe0 == 0xc0 {
                (((c & 0x1f) << 24) | (*heap.get(i + 1)? as usize) << 16 | (*heap.get(i + 2)? as usize) << 8 | *heap.get(i + 3)? as usize, 4)
            } else {
                break;
            };
            i += hdr;
            if len == 0 {
                continue;
            }
            let body = heap.get(i..i + len - 1)?;
            let u: Vec<u16> = body.chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect();
            sc.push(&String::from_utf16_lossy(&u));
            i += len;
        }
    }
    Some(())
}

fn literal_table(b: &[u8], entries: usize, esize: usize, count: usize, data: usize, dsize: usize, sc: &mut Scanner) -> bool {
    if data.checked_add(dsize).is_none_or(|e| e > b.len()) || entries.checked_add(count * esize).is_none_or(|e| e > b.len()) || count == 0 {
        return false;
    }
    let mut spans = Vec::with_capacity(count);
    for k in 0..count {
        let o = entries + k * esize;
        let (len, idx) = if esize == 8 {
            (le_u32(b, o).unwrap_or(u32::MAX) as usize, le_u32(b, o + 4).unwrap_or(u32::MAX) as usize)
        } else {
            (usize::MAX, le_u32(b, o).unwrap_or(u32::MAX) as usize)
        };
        if idx > dsize || len != usize::MAX && idx + len > dsize {
            return false;
        }
        spans.push((idx, len));
    }
    if esize == 4 {
        let mut starts: Vec<usize> = spans.iter().map(|s| s.0).collect();
        starts.push(dsize);
        starts.sort_unstable();
        for s in spans.iter_mut() {
            let next = starts[starts.partition_point(|&x| x <= s.0)..].first().copied().unwrap_or(dsize);
            s.1 = next - s.0;
        }
    }
    for (idx, len) in spans {
        if let Ok(t) = std::str::from_utf8(&b[data + idx..data + idx + len]) {
            sc.push(t);
        }
    }
    true
}

fn scan_il2cpp(path: &Path, sc: &mut Scanner) -> Option<()> {
    let b = fs::read(path).ok()?;
    if le_u32(&b, 0)? != 0xfab1_1baf {
        return None;
    }
    let h = |i: usize| le_u32(&b, 8 + i * 4).map(|v| v as usize);
    let (o, s, d, ds) = (h(0)?, h(1)?, h(2)?, h(3)?);
    if s % 8 == 0 && literal_table(&b, o, 8, s / 8, d, ds, &mut Scanner { out: Vec::new(), seen: HashSet::new(), code: false, table: false }) {
        literal_table(&b, o, 8, s / 8, d, ds, sc);
        return Some(());
    }
    let (o, s, c, d, ds, _dc) = (h(0)?, h(1)?, h(2)?, h(3)?, h(4)?, h(5)?);
    for esize in [8usize, 4] {
        if c > 0 && s == c * esize && literal_table(&b, o, esize, c, d, ds, &mut Scanner { out: Vec::new(), seen: HashSet::new(), code: false, table: false }) {
            literal_table(&b, o, esize, c, d, ds, sc);
            return Some(());
        }
    }
    None
}

fn scan_file(path: &Path, data: &Path) -> Vec<String> {
    let mut sc = Scanner { out: Vec::new(), seen: HashSet::new(), code: false, table: false };
    match classify(path, data) {
        Some(Source::Text) => {
            let _ = scan_text(path, &mut sc);
            return sc.out;
        }
        Some(Source::Code) => {
            sc.code = true;
            let _ = scan_dotnet(path, &mut sc);
            return sc.out;
        }
        Some(Source::Il2cpp) => {
            sc.code = true;
            let _ = scan_il2cpp(path, &mut sc);
            return sc.out;
        }
        _ => {}
    }
    let name = path.file_name().map(|n| n.to_string_lossy().to_ascii_lowercase()).unwrap_or_default();
    let mut sig = [0u8; 8];
    let is_bundle = fs::File::open(path).and_then(|mut f| f.read_exact(&mut sig)).is_ok() && &sig == b"UnityFS\0";
    if is_bundle {
        sc.table = name.starts_with("localization-string-tables-") && (name.contains("english") || name.contains("(en"));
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
    let threads = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(4).clamp(2, 8);
    std::thread::scope(|s| {
        for _ in 0..threads {
            s.spawn(|| loop {
                let i = next.fetch_add(1, Ordering::Relaxed);
                let Some(p) = files.get(i) else { break };
                *results[i].lock().unwrap_or_else(|e| e.into_inner()) = scan_file(p, &data);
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

pub struct StoryLine {
    pub text: String,
    pub who: String,
    pub kind: &'static str,
    pub file: String,
}

const STORY_DIR: &str = "SCRIPTS~";
const STORY_COMMANDS: &[&str] = &[
    "ambient", "auto", "bool", "button", "character", "combat", "else", "elseif", "end", "flag", "float", "gallery", "game", "if", "image", "imagelocked", "index", "int",
    "items", "jump", "load", "local", "mark", "menu", "music", "name", "namelocked", "pause", "profile", "ref", "return", "scene", "script", "sound", "sprite", "start",
    "string", "type", "unlock", "version", "video", "voice",
];
const STORY_STYLES: &[(char, &str)] = &[('i', "i"), ('b', "b"), ('s', "s"), ('u', "u"), ('C', "uppercase"), ('c', "smallcaps")];

#[derive(Default)]
struct StoryText {
    out: String,
    open: Vec<char>,
    raw: bool,
    small: bool,
}

impl StoryText {
    fn close(&mut self) {
        for (c, tag) in STORY_STYLES {
            if self.open.contains(c) {
                self.out.push_str(&format!("</{tag}>"));
            }
        }
        self.open.clear();
        if self.small {
            self.out.push_str("></size>\n");
        }
    }

    fn escape(&mut self, c: char) {
        match c {
            'n' => self.out.push('\n'),
            'r' => {}
            't' => self.out.push('\t'),
            'p' => self.raw = !self.raw,
            _ if self.raw => self.out.push(c),
            '>' => {
                self.close();
                self.small = !self.small;
                if self.small {
                    self.out.push_str("\n<size=90%><noparse><</noparse>");
                }
            }
            _ => {
                let Some((_, tag)) = STORY_STYLES.iter().find(|(k, _)| *k == c) else {
                    self.out.push(c);
                    return;
                };
                if let Some(at) = self.open.iter().position(|&o| o == c) {
                    self.open.remove(at);
                    self.out.push_str(&format!("</{tag}>"));
                } else {
                    self.open.push(c);
                    self.out.push_str(&format!("<{tag}>"));
                }
            }
        }
    }

    fn feed(&mut self, line: &str, quote: Option<char>) -> bool {
        let mut chars = line.char_indices();
        while let Some((at, c)) = chars.next() {
            if quote == Some(c) {
                return false;
            }
            if c == '\\' {
                let rest = line[at + 1..].trim_start();
                if quote.is_none() && (rest.is_empty() || rest.starts_with('#')) {
                    return true;
                }
                match chars.next() {
                    Some((_, '!')) if quote.is_none() => return false,
                    Some((_, e)) => self.escape(e),
                    None => return false,
                }
            } else if c == '<' && !self.raw {
                self.out.push_str("<noparse><</noparse>");
            } else {
                self.out.push(c);
            }
        }
        false
    }

    fn finish(mut self) -> String {
        self.close();
        self.out.trim().to_string()
    }
}

fn story_quoted(line: &str) -> Option<String> {
    let at = line.find(['"', '\''])?;
    let quote = line[at..].chars().next()?;
    let mut text = StoryText::default();
    text.feed(&line[at + 1..], Some(quote));
    Some(text.finish())
}

fn without_tags(s: &str) -> String {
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
    out.trim().to_string()
}

fn story_word(line: &str) -> (&str, &str) {
    let end = line.find(|c: char| !c.is_ascii_alphanumeric() && c != '_').unwrap_or(line.len());
    line.split_at(end)
}

fn story_order(path: &Path) -> String {
    let mut out = String::new();
    let mut digits = String::new();
    for c in path.to_string_lossy().to_ascii_lowercase().chars().chain(['\0']) {
        if c.is_ascii_digit() {
            digits.push(c);
            continue;
        }
        if !digits.is_empty() {
            out.push_str(&format!("{digits:0>8}"));
            digits.clear();
        }
        out.push(c);
    }
    out
}

pub fn unity_read_story(root: &Path) -> Vec<StoryLine> {
    let Some(dir) = data_dir(root).map(|d| d.join(STORY_DIR)).filter(|d| d.is_dir()) else { return Vec::new() };
    let mut files = Vec::new();
    let mut stack = vec![dir.clone()];
    while let Some(d) = stack.pop() {
        for p in fs::read_dir(&d).into_iter().flatten().flatten().map(|e| e.path()) {
            if p.is_dir() {
                stack.push(p);
            } else if p.extension().is_some_and(|e| e.eq_ignore_ascii_case("txt")) && fs::metadata(&p).is_ok_and(|m| m.len() <= TEXT_LIMIT) {
                files.push(p);
            }
        }
    }
    files.sort_by_cached_key(|p| story_order(p));
    let texts: Vec<(String, String)> = files
        .iter()
        .filter_map(|p| {
            let bytes = fs::read(p).ok()?;
            let name = p.strip_prefix(&dir).unwrap_or(p).to_string_lossy().replace('\\', "/");
            Some((name, String::from_utf8_lossy(&bytes).trim_start_matches('\u{feff}').to_string()))
        })
        .collect();
    let mut out = Vec::new();
    let mut names: HashMap<String, String> = HashMap::new();
    for (file, text) in &texts {
        for line in text.lines().map(str::trim_start) {
            let (word, rest) = story_word(line);
            if word != "character" {
                continue;
            }
            let (code, rest) = story_word(rest.trim_start());
            let name = story_quoted(rest.split('#').next().unwrap_or("")).map(|n| without_tags(&n)).unwrap_or_default();
            if !code.is_empty() && names.insert(code.to_ascii_lowercase(), name.clone()).is_none() && !name.is_empty() {
                out.push(StoryLine { text: name, who: String::new(), kind: "ui", file: file.clone() });
            }
        }
    }
    for (file, text) in &texts {
        let mut lines = text.lines();
        while let Some(line) = lines.next().map(str::trim_start) {
            let (word, rest) = story_word(line);
            let low = word.to_ascii_lowercase();
            if STORY_COMMANDS.contains(&low.as_str()) {
                let kind = match low.as_str() {
                    "button" => "menu",
                    "name" | "namelocked" => "ui",
                    _ => continue,
                };
                if let Some(t) = story_quoted(rest).filter(|t| !t.contains('{')) {
                    out.push(StoryLine { text: t, who: String::new(), kind, file: file.clone() });
                }
                continue;
            }
            let Some(who) = names.get(&low).filter(|_| rest.starts_with([' ', '\t'])) else { continue };
            let mut rest = rest.trim_start();
            while let Some(tail) = rest.strip_prefix(['+', '-']) {
                let (sprite, after) = story_word(tail);
                if sprite.is_empty() || !(after.is_empty() || after.starts_with([' ', '\t'])) {
                    break;
                }
                rest = after.trim_start();
            }
            let mut said = StoryText::default();
            let mut more = said.feed(rest, None);
            while more {
                let Some(next) = lines.next() else { break };
                more = said.feed(next.trim_start(), None);
            }
            let text = said.finish();
            if !text.is_empty() && !text.contains('{') {
                out.push(StoryLine { text, who: who.clone(), kind: "say", file: file.clone() });
            }
        }
    }
    out
}
