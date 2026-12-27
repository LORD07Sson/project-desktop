use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::fs;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::Value;

mod hints;

const MOD_GD: &str = include_str!("game/mod.gd");
const TR_GD: &str = include_str!("game/tr.gd");
const WORK_DIR: &str = "pd_godot";
const OVERRIDE: &str = "override.cfg";
const MARK_BEGIN: &str = "; pd_godot begin";
const MARK_END: &str = "; pd_godot end";
const GATHERED: &str = "texts.pck";
const GATHER_MARK: &str = "gather";
const GATHER_EXT: &[&str] = &["json", "remap", "translation", "scn", "res", "tscn", "tres", "gdc", "dtl"];
const LOCKED: &str = "Архив игры зашифрован, поэтому тексты собирает мод внутри игры. Запустите игру один раз, подождите минуту в меню и повторите";
const MAX_FILE: u64 = 24 * 1024 * 1024;

const LOCALES: &[&str] = &[
    "en", "ru", "es", "de", "fr", "it", "ja", "jp", "ko", "kr", "pl", "pt", "tr", "uk", "ua", "zh", "cn", "ar", "hi", "id", "sv", "nl", "cs", "hu",
    "ro", "th", "vi", "fi", "da", "no", "nb", "el", "bg", "he", "tw",
];
const TEXT_KEYS: &[&str] = &[
    "text", "title", "label", "caption", "description", "desc", "message", "msg", "dialog", "dialogue", "line", "tooltip", "descriptor", "hint",
    "prompt", "subtitle", "header", "body", "content", "choice", "option", "question", "answer", "occupation", "display_name", "displayname",
];
const NAME_KEYS: &[&str] = &["name", "npc_nametag", "nametag", "speaker_name", "surname"];

#[derive(Clone, Debug)]
pub struct Entry {
    path: String,
    off: u64,
    size: u64,
    locked: bool,
}

pub struct Pack {
    entries: Vec<Entry>,
}

struct Rd<'a> {
    b: &'a [u8],
    p: usize,
}

impl<'a> Rd<'a> {
    fn take(&mut self, n: usize) -> Option<&'a [u8]> {
        let s = self.b.get(self.p..self.p.checked_add(n)?)?;
        self.p += n;
        Some(s)
    }
    fn u16(&mut self) -> Option<u16> {
        Some(u16::from_le_bytes(self.take(2)?.try_into().ok()?))
    }
    fn u32(&mut self) -> Option<u32> {
        Some(u32::from_le_bytes(self.take(4)?.try_into().ok()?))
    }
    fn u64(&mut self) -> Option<u64> {
        Some(u64::from_le_bytes(self.take(8)?.try_into().ok()?))
    }
    fn str(&mut self) -> Option<String> {
        let n = self.u32()? as usize;
        let s = self.take(n)?;
        Some(String::from_utf8_lossy(s).trim_end_matches('\0').to_string())
    }
}

fn pack_start(f: &mut fs::File) -> Option<u64> {
    let mut m = [0u8; 4];
    f.seek(SeekFrom::Start(0)).ok()?;
    f.read_exact(&mut m).ok()?;
    if &m == b"GDPC" {
        return Some(0);
    }
    let len = f.seek(SeekFrom::End(0)).ok()?;
    if len < 64 {
        return None;
    }
    let mut tail = [0u8; 12];
    f.seek(SeekFrom::Start(len - 12)).ok()?;
    f.read_exact(&mut tail).ok()?;
    if &tail[8..] != b"GDPC" {
        return None;
    }
    let size = u64::from_le_bytes(tail[..8].try_into().ok()?);
    let start = (len - 12).checked_sub(size)?;
    f.seek(SeekFrom::Start(start)).ok()?;
    f.read_exact(&mut m).ok()?;
    (&m == b"GDPC").then_some(start)
}

fn pack_version(path: &Path) -> Option<(u32, u32)> {
    let mut f = fs::File::open(path).ok()?;
    let start = pack_start(&mut f)?;
    let mut h = [0u8; 16];
    f.seek(SeekFrom::Start(start)).ok()?;
    f.read_exact(&mut h).ok()?;
    let n = |i: usize| u32::from_le_bytes([h[i], h[i + 1], h[i + 2], h[i + 3]]);
    Some((n(8), n(12)))
}

pub(super) fn detect_godot_dir(dir: &Path) -> Option<(PathBuf, (u32, u32))> {
    let mut packs = Vec::new();
    let mut exes = Vec::new();
    for e in fs::read_dir(dir).ok()?.flatten() {
        let p = e.path();
        match p.extension().and_then(|x| x.to_str()).map(|x| x.to_ascii_lowercase()).as_deref() {
            Some("pck") => packs.push(p),
            Some("exe") => exes.push(p),
            _ => {}
        }
    }
    packs.sort_by_key(|p| std::cmp::Reverse((exes.iter().any(|e| e.file_stem() == p.file_stem()), fs::metadata(p).map(|m| m.len()).unwrap_or(0))));
    exes.sort_by_key(|p| std::cmp::Reverse(fs::metadata(p).map(|m| m.len()).unwrap_or(0)));
    packs.into_iter().chain(exes).find_map(|p| pack_version(&p).filter(|v| (3..=4).contains(&v.0)).map(|v| (p, v)))
}

impl Pack {
    pub fn open(file: &Path) -> Result<Pack, String> {
        let bad = || "Архив игры Godot не читается".to_string();
        let mut f = fs::File::open(file).map_err(|e| format!("Не удалось открыть {}: {e}", file.display()))?;
        let start = pack_start(&mut f).ok_or_else(bad)?;
        let len = f.metadata().map_err(|e| e.to_string())?.len();
        let mut head = vec![0u8; 100.min((len - start) as usize)];
        f.seek(SeekFrom::Start(start)).map_err(|e| e.to_string())?;
        f.read_exact(&mut head).map_err(|e| e.to_string())?;
        let mut h = Rd { b: &head, p: 4 };
        let fmt = h.u32().ok_or_else(bad)?;
        h.take(12).ok_or_else(bad)?;
        let (mut flags, mut base, mut dir) = (0, 0, start + 84);
        if fmt >= 2 {
            flags = h.u32().ok_or_else(bad)?;
            base = h.u64().ok_or_else(bad)?;
            dir = start + 96;
            if flags & 2 != 0 || fmt >= 3 {
                base += start;
            }
            if fmt >= 3 {
                dir = start + h.u64().ok_or_else(bad)?;
            }
        }
        if flags & 1 != 0 {
            return Err(LOCKED.into());
        }
        if dir >= len {
            return Err(bad());
        }
        f.seek(SeekFrom::Start(dir)).map_err(|e| e.to_string())?;
        let mut buf = Vec::new();
        f.take(64 * 1024 * 1024).read_to_end(&mut buf).map_err(|e| e.to_string())?;
        let mut r = Rd { b: &buf, p: 0 };
        let count = r.u32().ok_or_else(bad)?;
        let mut entries = Vec::new();
        for _ in 0..count {
            let one = (|| {
                let path = r.str()?;
                let (off, size) = (r.u64()?, r.u64()?);
                r.take(16)?;
                let fl = if fmt >= 2 { r.u32()? } else { 0 };
                Some((path, off, size, fl))
            })();
            let Some((path, off, size, fl)) = one else { return Err(bad()) };
            if fl & 2 != 0 {
                continue;
            }
            entries.push(Entry { path: path.trim_start_matches("res://").to_string(), off: base + off, size, locked: fl & 1 != 0 });
        }
        Ok(Pack { entries })
    }

    fn read(&self, f: &mut fs::File, e: &Entry) -> Option<Vec<u8>> {
        if e.locked || e.size > MAX_FILE {
            return None;
        }
        let mut b = vec![0u8; e.size as usize];
        f.seek(SeekFrom::Start(e.off)).ok()?;
        f.read_exact(&mut b).ok()?;
        Some(b)
    }
}

fn unpack_resource(b: Vec<u8>) -> Option<Vec<u8>> {
    if b.starts_with(b"RSRC") {
        return Some(b);
    }
    if !b.starts_with(b"RSCC") {
        return None;
    }
    let mut r = Rd { b: &b, p: 4 };
    let (mode, block, total) = (r.u32()?, r.u32()? as usize, r.u32()? as usize);
    if mode != 2 || block == 0 || total > 256 * 1024 * 1024 {
        return None;
    }
    let sizes: Vec<usize> = (0..total / block + 1).map(|_| r.u32().map(|x| x as usize)).collect::<Option<_>>()?;
    let mut out = Vec::with_capacity(total);
    for s in sizes {
        let part = r.take(s)?;
        if out.len() < total {
            out.extend(zstd::bulk::decompress(part, block).ok()?);
        }
    }
    out.truncate(total);
    out.starts_with(b"RSRC").then_some(out)
}

fn variant(r: &mut Rd, names: &[String], real: usize) -> Option<Value> {
    let skip = |r: &mut Rd, n: usize| r.take(n).map(|_| Value::Null);
    let t = r.u32()?;
    Some(match t {
        1 => Value::Null,
        2 => Value::Bool(r.u32()? != 0),
        3 => (r.u32()? as i32).into(),
        4 if real == 8 => f64::from_bits(r.u64()?).into(),
        4 => (f32::from_bits(r.u32()?) as f64).into(),
        5 | 44 => r.str()?.into(),
        10 => skip(r, 2 * real)?,
        11 | 14 | 20 | 50 | 13 => skip(r, 4 * if t == 20 { 4 } else { real })?,
        12 => skip(r, 3 * real)?,
        15 | 18 => skip(r, 6 * real)?,
        16 => skip(r, 9 * real)?,
        17 => skip(r, 12 * real)?,
        52 => skip(r, 16 * real)?,
        45 => skip(r, 8)?,
        46 | 51 => skip(r, 16)?,
        47 => skip(r, 12)?,
        22 => {
            let (a, b) = (r.u16()? as usize, (r.u16()? & 0x7fff) as usize);
            for _ in 0..a + b {
                if r.u32()? & 0x8000_0000 != 0 {
                    let back = r.p - 4;
                    r.p = back;
                    let n = (r.u32()? & 0x7fff_ffff) as usize;
                    r.take(n)?;
                }
            }
            Value::Null
        }
        23 => skip(r, 4)?,
        24 => {
            match r.u32()? {
                0 => {}
                1 => {
                    r.str()?;
                    r.str()?;
                }
                _ => {
                    r.u32()?;
                }
            }
            Value::Null
        }
        26 => {
            let n = r.u32()? & 0x7fff_ffff;
            let mut m = serde_json::Map::new();
            for _ in 0..n {
                let k = variant(r, names, real)?;
                let v = variant(r, names, real)?;
                m.insert(k.as_str().map(String::from).unwrap_or_else(|| k.to_string()), v);
            }
            Value::Object(m)
        }
        30 => {
            let n = r.u32()? & 0x7fff_ffff;
            Value::Array((0..n).map(|_| variant(r, names, real)).collect::<Option<_>>()?)
        }
        31 => {
            let n = r.u32()? as usize;
            skip(r, n.div_ceil(4) * 4)?
        }
        32 | 33 => {
            let n = r.u32()? as usize;
            skip(r, n * 4)?
        }
        34 => {
            let n = r.u32()?;
            Value::Array((0..n).map(|_| r.str().map(Value::from)).collect::<Option<_>>()?)
        }
        35 => {
            let n = r.u32()? as usize;
            skip(r, n * 3 * real)?
        }
        36 => {
            let n = r.u32()? as usize;
            skip(r, n * 16)?
        }
        37 => {
            let n = r.u32()? as usize;
            skip(r, n * 2 * real)?
        }
        40 => (r.u64()? as i64).into(),
        41 => f64::from_bits(r.u64()?).into(),
        42 | 43 => Value::Null,
        48 | 49 => {
            let n = r.u32()? as usize;
            skip(r, n * 8)?
        }
        53 => {
            let n = r.u32()? as usize;
            skip(r, n * 4 * real)?
        }
        _ => return None,
    })
}

struct ResObject {
    kind: String,
    props: Vec<(String, Value)>,
}

fn parse_resource(b: &[u8]) -> Option<Vec<ResObject>> {
    let mut r = Rd { b, p: 4 };
    if r.u32()? != 0 {
        return None;
    }
    r.u32()?;
    r.u32()?;
    r.u32()?;
    r.u32()?;
    r.str()?;
    r.u64()?;
    let flags = r.u32()?;
    r.u64()?;
    if flags & 8 != 0 {
        r.str()?;
    }
    r.take(44)?;
    let real = if flags & 4 != 0 { 8 } else { 4 };
    let n = r.u32()?;
    let names: Vec<String> = (0..n).map(|_| r.str()).collect::<Option<_>>()?;
    for _ in 0..r.u32()? {
        r.str()?;
        r.str()?;
        if flags & 2 != 0 {
            r.u64()?;
        }
    }
    let mut offs = Vec::new();
    for _ in 0..r.u32()? {
        r.str()?;
        offs.push(r.u64()? as usize);
    }
    let mut out = Vec::new();
    for o in offs {
        r.p = o;
        let kind = r.str()?;
        let mut props = Vec::new();
        for _ in 0..r.u32()? {
            let id = r.u32()?;
            let name = if id & 0x8000_0000 != 0 {
                String::from_utf8_lossy(r.take((id & 0x7fff_ffff) as usize)?).trim_end_matches('\0').to_string()
            } else {
                names.get(id as usize)?.clone()
            };
            let Some(v) = variant(&mut r, &names, real) else { break };
            props.push((name, v));
        }
        out.push(ResObject { kind, props });
    }
    Some(out)
}

fn script_literals(b: &[u8]) -> Option<Vec<String>> {
    if !b.starts_with(b"GDSC") {
        return None;
    }
    let mut r = Rd { b, p: 4 };
    let (ver, size) = (r.u32()?, r.u32()? as usize);
    if !(100..=110).contains(&ver) || size > 64 * 1024 * 1024 {
        return None;
    }
    let raw = if size > 0 { zstd::bulk::decompress(&b[12..], size).ok()? } else { b[12..].to_vec() };
    let mut r = Rd { b: &raw, p: 0 };
    let (ni, nc, nl) = (r.u32()?, r.u32()?, r.u32()?);
    if ver == 100 {
        r.u32()?;
    }
    let nt = r.u32()?;
    let mut ids = Vec::new();
    for _ in 0..ni {
        let n = r.u32()? as usize;
        let s: String = r.take(n.checked_mul(4)?)?.chunks(4).filter_map(|c| char::from_u32(u32::from_le_bytes([c[0] ^ 0xb6, c[1] ^ 0xb6, c[2] ^ 0xb6, c[3] ^ 0xb6]))).collect();
        ids.push(s);
    }
    let mut consts: Vec<Option<String>> = Vec::new();
    for _ in 0..nc {
        let h = r.u32()?;
        let wide = h >> 16 & 1 != 0;
        consts.push(match h & 0xff {
            0 => None,
            1 => {
                r.u32()?;
                None
            }
            2 | 3 => {
                r.take(if wide { 8 } else { 4 })?;
                None
            }
            4 | 21 => {
                let n = r.u32()? as usize;
                let s = String::from_utf8_lossy(r.take(n)?).to_string();
                r.take((4 - n % 4) % 4)?;
                (h & 0xff == 4).then_some(s)
            }
            _ => return None,
        });
    }
    r.take(nl as usize * 16)?;
    let mut toks = Vec::new();
    for _ in 0..nt {
        let wide = r.b.get(r.p)? & 0x80 != 0;
        let t = if wide {
            let t = r.u32()? & !0x80;
            r.u32()?;
            t
        } else {
            let t = r.take(1)?[0] as u32;
            r.u32()?;
            t
        };
        toks.push(((t & 0x7f) as usize, (t >> 8) as usize));
    }
    let open = scan_kind(&toks, &ids)?;
    let quiet = |s: &str| {
        let s = s.to_ascii_lowercase();
        s.starts_with("print") || s.starts_with("push_") || s.starts_with("get_node") || s.contains("signal") || s.contains("load")
            || matches!(s.as_str(), "assert" | "connect" | "has_method" | "call" | "call_deferred" | "has" | "get" | "play" | "begins_with" | "ends_with" | "find_child" | "is_in_group" | "add_to_group" | "log")
    };
    let mut stack: Vec<bool> = Vec::new();
    let mut out = Vec::new();
    for (i, &(k, x)) in toks.iter().enumerate() {
        if k == open {
            let name = i.checked_sub(1).and_then(|p| toks.get(p)).filter(|t| t.0 == 2).and_then(|t| ids.get(t.1));
            stack.push(stack.last() == Some(&true) || name.is_some_and(|n| quiet(n)));
        } else if k == open + 1 {
            stack.pop();
        } else if k == 3 && stack.last() != Some(&true) {
            if let Some(Some(s)) = consts.get(x) {
                if s.contains(' ') {
                    out.push(s.clone());
                }
            }
        }
    }
    Some(out)
}

fn scan_kind(toks: &[(usize, usize)], ids: &[String]) -> Option<usize> {
    let mut votes: HashMap<usize, usize> = HashMap::new();
    for w in toks.windows(2) {
        if w[0].0 == 2 && ids.get(w[0].1).is_some_and(|n| matches!(n.as_str(), "_ready" | "_process" | "_input" | "emit_signal" | "connect" | "print" | "str" | "load" | "get_node" | "size" | "append")) {
            *votes.entry(w[1].0).or_default() += 1;
        }
    }
    votes.into_iter().max_by_key(|v| v.1).map(|v| v.0).or(Some(usize::MAX - 1))
}

#[derive(Clone, Debug)]
pub struct Line {
    pub text: String,
    pub who: String,
    pub kind: &'static str,
    pub file: String,
}

#[derive(Default)]
pub struct GodotTexts {
    pub lines: Vec<Line>,
    pub native: HashMap<String, String>,
    pub spoiled: BTreeMap<String, BTreeSet<String>>,
    variants: BTreeMap<String, BTreeSet<String>>,
    pub needs_dump: bool,
    keys: BTreeSet<String>,
    seen: HashSet<String>,
    names: HashMap<String, String>,
    trees: BTreeMap<String, Value>,
    paths: HashMap<String, String>,
    reactions: HashMap<String, Value>,
    timelines: Vec<(String, String)>,
}

fn cyrillic(s: &str) -> bool {
    s.chars().any(|c| matches!(c, 'А'..='я' | 'ё' | 'Ё'))
}

fn is_spoiled(en: &str, ru: &str) -> bool {
    let foreign = |s: &str| s.chars().any(|c| matches!(c, '\u{3041}'..='\u{30fa}' | '\u{4e00}'..='\u{9fff}' | '\u{ac00}'..='\u{d7a3}'));
    let remark = |s: &str| ["\nNote:", "\nTranslation:", "\nExplanation:"].iter().any(|m| s.contains(m));
    foreign(ru) && !foreign(en) || remark(ru) && !remark(en)
}

fn wordy(s: &str) -> bool {
    let t = s.trim();
    t.len() <= 4000 && t.chars().filter(|c| c.is_ascii_alphabetic()).count() >= 2 && !cyrillic(t) && !t.starts_with("res://") && !t.starts_with("uid://") && !t.starts_with("user://")
}

fn split_locale(path: &str, all: &HashSet<String>) -> Option<(String, String)> {
    let segs: Vec<&str> = path.split('/').collect();
    for (i, s) in segs.iter().enumerate() {
        let last = i + 1 == segs.len();
        let stem = if last { s.split('.').next().unwrap_or(s) } else { s };
        let low = stem.to_ascii_lowercase();
        let (head, code) = match low.rfind(['_', '-', '.']) {
            _ if LOCALES.contains(&low.split(['_', '-']).next().unwrap_or("")) && low.len() <= 7 => ("", low.as_str()),
            Some(p) if last && LOCALES.contains(&&low[p + 1..]) => (&stem[..=p], &low[p + 1..]),
            _ => continue,
        };
        let lang = code.split(['_', '-']).next().unwrap_or("").to_string();
        let rest = if last { s[stem.len()..].to_string() } else { String::new() };
        for en in ["en", "en_US", "en-US", "en_us", "EN"] {
            let mut v: Vec<String> = segs.iter().map(|x| x.to_string()).collect();
            v[i] = format!("{head}{en}{rest}");
            let twin = v.join("/");
            let dir = v[..=i].join("/") + "/";
            if all.contains(&twin) || !last && all.contains(&dir) {
                return Some((lang, twin));
            }
        }
    }
    None
}

impl GodotTexts {
    fn add(&mut self, text: &str, who: &str, kind: &'static str, file: &str) {
        if wordy(text) && self.seen.insert(text.to_string()) {
            self.lines.push(Line { text: text.to_string(), who: who.to_string(), kind, file: file.to_string() });
        }
    }

    fn walk(&mut self, v: &Value, key: &str, file: &str, all: bool) {
        match v {
            Value::String(s) => {
                let low = key.to_ascii_lowercase();
                let text_key = TEXT_KEYS.contains(&low.as_str());
                if low.starts_with('_') || low.ends_with("_id") || low == "id" || matches!(low.as_str(), "path" | "image" | "icon" | "file" | "scene" | "sound" | "comment" | "note" | "node title") {
                    return;
                }
                if s.starts_with('#') || !(all || text_key || NAME_KEYS.contains(&low.as_str()) || s.trim().contains(' ')) {
                    return;
                }
                if s.contains(' ') || text_key {
                    self.keys.insert(key.to_string());
                }
                self.add(s, "", if s.split_whitespace().count() <= 4 && !s.ends_with(['.', '!', '?', '…']) { "ui" } else { "say" }, file);
            }
            Value::Array(a) => a.iter().for_each(|x| self.walk(x, key, file, all)),
            Value::Object(m) => m.iter().for_each(|(k, x)| self.walk(x, k, file, all)),
            _ => {}
        }
    }

    fn pair(&mut self, en: &Value, ru: &Value) {
        match (en, ru) {
            (Value::String(a), Value::String(b)) if wordy(a) && cyrillic(b) => {
                if is_spoiled(a, b) {
                    self.spoiled.entry(a.clone()).or_default().insert(b.clone());
                } else {
                    self.variants.entry(a.clone()).or_default().insert(b.clone());
                    self.native.entry(a.clone()).or_insert_with(|| b.clone());
                }
            }
            (Value::Object(a), Value::Object(b)) => {
                for (k, x) in a {
                    if let Some(y) = b.get(k) {
                        self.pair(x, y);
                    }
                }
            }
            (Value::Array(a), Value::Array(b)) => a.iter().zip(b).for_each(|(x, y)| self.pair(x, y)),
            _ => {}
        }
    }

    fn learn_names(&mut self, v: &Value) {
        let Value::Object(m) = v else { return };
        for (k, x) in m {
            let name = match x {
                Value::String(s) => Some(s),
                Value::Object(o) => ["title", "name", "label", "descriptor"].iter().find_map(|t| match o.get(*t) {
                    Some(Value::String(s)) => Some(s),
                    _ => None,
                }),
                _ => None,
            };
            if let Some(s) = name.filter(|s| !s.is_empty() && s.chars().count() <= 48 && !s.contains("<<") && !s.contains('[')) {
                if k.len() > 2 && (cyrillic(s) || !self.names.contains_key(k)) {
                    self.names.insert(k.clone(), s.clone());
                }
            }
            self.learn_names(x);
        }
    }
}

pub fn extract(pack: &Path) -> Result<GodotTexts, String> {
    let pk = Pack::open(pack)?;
    let mut f = fs::File::open(pack).map_err(|e| e.to_string())?;
    let mut out = GodotTexts::default();
    let mut all: HashSet<String> = pk.entries.iter().map(|e| e.path.clone()).collect();
    for e in &pk.entries {
        for (i, _) in e.path.match_indices('/') {
            all.insert(e.path[..=i].to_string());
        }
    }
    let json = |pk: &Pack, f: &mut fs::File, e: &Entry| -> Option<Value> {
        let b = pk.read(f, e)?;
        serde_json::from_slice(b.strip_prefix(b"\xef\xbb\xbf").unwrap_or(&b)).ok()
    };
    let by_path: HashMap<&str, &Entry> = pk.entries.iter().map(|e| (e.path.as_str(), e)).collect();
    let mut english = Vec::new();
    let mut plain = Vec::new();
    for e in pk.entries.iter().filter(|e| !e.path.starts_with(".godot/") && !e.path.starts_with("addons/")) {
        if !e.path.to_ascii_lowercase().ends_with(".json") {
            continue;
        }
        match split_locale(&e.path, &all) {
            Some((l, twin)) if l == "ru" => {
                if let (Some(ru), Some(en)) = (json(&pk, &mut f, e), by_path.get(twin.as_str()).and_then(|t| json(&pk, &mut f, t))) {
                    out.pair(&en, &ru);
                    out.learn_names(&ru);
                }
            }
            Some((l, _)) if l == "en" => english.push(e),
            Some(_) => {}
            None => plain.push(e),
        }
    }
    let mut graphs = Vec::new();
    for e in &plain {
        let Some(mut v) = json(&pk, &mut f, e) else { continue };
        if hints::is_graph(&v) {
            graphs.push((e.path.clone(), v));
            continue;
        }
        if v.get("inkVersion").is_some() {
            strip_ink(&mut v);
        }
        out.learn_names(&v);
        out.walk(&v, "", &e.path, false);
    }
    hints::name_trees(&mut out, graphs);
    hints::graph_lines(&mut out);
    for e in &english {
        if let Some(v) = json(&pk, &mut f, e) {
            out.learn_names(&v);
            out.walk(&v, "", &e.path, true);
        }
    }
    let mut remap: HashMap<String, String> = HashMap::new();
    for e in pk.entries.iter().filter(|e| e.path.ends_with(".remap")) {
        if let Some(t) = pk.read(&mut f, e).and_then(|b| String::from_utf8(b).ok()) {
            if let Some(p) = t.split("path=\"").nth(1).and_then(|x| x.split('"').next()) {
                remap.insert(p.trim_start_matches("res://").to_string(), e.path.trim_end_matches(".remap").to_string());
            }
        }
    }
    for e in &pk.entries {
        let low = e.path.to_ascii_lowercase();
        let ext = low.rsplit('.').next().unwrap_or("");
        let origin = remap.get(&e.path).cloned().unwrap_or_else(|| e.path.clone());
        if origin.starts_with("addons/") && !origin.contains("dialog") {
            continue;
        }
        match ext {
            "translation" => {
                let lang = low.trim_end_matches(".translation").rsplit('.').next().unwrap_or("").to_string();
                out.needs_dump |= lang.starts_with("en");
            }
            "scn" | "res" => {
                let Some(objs) = pk.read(&mut f, e).and_then(unpack_resource).and_then(|b| parse_resource(&b)) else { continue };
                if origin.contains("reaction") {
                    let mut m = serde_json::Map::new();
                    for (k, v) in objs.iter().flat_map(|o| &o.props).filter(|(_, v)| v.is_object()) {
                        m.insert(k.clone(), v.clone());
                    }
                    let mut segs = origin.trim_end_matches(".tres").rsplit('/');
                    let (id, dir) = (segs.next().unwrap_or(""), segs.next().unwrap_or(""));
                    out.reactions.insert(format!("{dir}/{id}"), Value::Object(m));
                    continue;
                }
                let scene = ext == "scn";
                for o in &objs {
                    for (k, v) in &o.props {
                        if scene && o.kind == "PackedScene" && k == "_bundled" {
                            for s in v.get("variants").and_then(|x| x.as_array()).into_iter().flatten().filter_map(|x| x.as_str()) {
                                if s.contains(' ') || s.starts_with(|c: char| c.is_ascii_uppercase()) {
                                    out.add(s, "", "ui", &origin);
                                }
                            }
                        } else if !scene {
                            out.walk(v, k, &origin, false);
                        }
                    }
                }
            }
            "tscn" | "tres" => {
                let Some(t) = pk.read(&mut f, e).and_then(|b| String::from_utf8(b).ok()) else { continue };
                for l in t.lines() {
                    if let Some((k, v)) = l.split_once(" = \"") {
                        let k = k.trim().trim_matches('"');
                        if k.ends_with("text") || TEXT_KEYS.contains(&k) || NAME_KEYS.contains(&k) {
                            out.add(&unquote(v), "", "ui", &origin);
                        }
                    }
                }
            }
            "gdc" => {
                for s in pk.read(&mut f, e).and_then(|b| script_literals(&b)).unwrap_or_default() {
                    out.add(&s, "", "ui", &origin);
                }
            }
            "dtl" => {
                if let Some(t) = pk.read(&mut f, e).and_then(|b| String::from_utf8(b).ok()) {
                    let name = origin.rsplit('/').next().unwrap_or("").trim_end_matches(".dtl").to_string();
                    out.timelines.push((name, t));
                }
            }
            _ => {}
        }
    }
    hints::timeline_lines(&mut out);
    Ok(out)
}

fn unquote(v: &str) -> String {
    let mut s = String::new();
    let mut cs = v.chars();
    while let Some(c) = cs.next() {
        match c {
            '"' => break,
            '\\' => match cs.next() {
                Some('n') => s.push('\n'),
                Some('t') => s.push('\t'),
                Some(x) => s.push(x),
                None => {}
            },
            c => s.push(c),
        }
    }
    s
}

fn strip_ink(v: &mut Value) {
    match v {
        Value::String(s) => *s = s.strip_prefix('^').map(|x| x.trim().to_string()).unwrap_or_default(),
        Value::Array(a) => a.iter_mut().for_each(strip_ink),
        Value::Object(m) => m.values_mut().for_each(strip_ink),
        _ => {}
    }
}

#[derive(Default, Serialize, Deserialize, Clone, Copy, PartialEq)]
pub struct GodotConfig {
    #[serde(default)]
    pub hints: bool,
    #[serde(default)]
    pub tl: bool,
}

pub fn work_dir(root: &Path) -> PathBuf {
    root.join(WORK_DIR)
}

pub fn config(root: &Path) -> GodotConfig {
    fs::read_to_string(work_dir(root).join("config.json")).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default()
}

fn without_block(text: &str) -> String {
    let mut out = String::new();
    let mut inside = false;
    for l in text.lines() {
        match l.trim() {
            MARK_BEGIN => inside = true,
            MARK_END => inside = false,
            _ if !inside => {
                out.push_str(l);
                out.push('\n');
            }
            _ => {}
        }
    }
    out
}

fn write_override(root: &Path, lines: Option<&str>) -> Result<(), String> {
    let path = root.join(OVERRIDE);
    let old = match fs::read_to_string(&path) {
        Ok(s) => s,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => String::new(),
        Err(e) => return Err(format!("Не удалось прочитать {}: {e}", path.display())),
    };
    let mut new = without_block(&old);
    if let Some(l) = lines {
        new.push_str(&format!("{MARK_BEGIN}\n{l}\n{MARK_END}\n"));
    }
    if new == old {
        return Ok(());
    }
    if new.trim().is_empty() {
        return fs::remove_file(&path).map_err(|e| e.to_string());
    }
    fs::write(&path, new).map_err(|e| format!("Не удалось записать {}: {e}", path.display()))
}

fn autoload(root: &Path) -> String {
    let p = work_dir(root).join("mod.gd").to_string_lossy().replace('\\', "/");
    format!("[autoload]\n\nPdHelper=\"*{}\"", p.trim_start_matches("//?/"))
}

pub fn sync(root: &Path) -> Result<(), String> {
    let cfg = config(root);
    if !(cfg.hints || cfg.tl) {
        return Ok(());
    }
    let w = work_dir(root);
    for (name, body) in [("mod.gd", MOD_GD), ("tr.gd", TR_GD)] {
        let body = body.replace("\r\n", "\n");
        let p = w.join(name);
        if fs::read_to_string(&p).map(|c| c != body).unwrap_or(true) {
            fs::write(&p, body).map_err(|e| e.to_string())?;
            for old in ["status.json", "seen.json", "hints.json"] {
                let _ = fs::remove_file(w.join(old));
            }
        }
    }
    write_override(root, Some(&autoload(root)))
}

fn modified(p: &Path) -> Option<std::time::SystemTime> {
    fs::metadata(p).and_then(|m| m.modified()).ok()
}

fn is_locked(pack: &Path) -> bool {
    match Pack::open(pack) {
        Ok(pk) => pk.entries.iter().any(|e| e.locked && GATHER_EXT.iter().any(|x| e.path.to_ascii_lowercase().ends_with(&format!(".{x}")))),
        Err(e) => e == LOCKED,
    }
}

fn gathered(root: &Path, pack: &Path) -> Option<PathBuf> {
    let p = work_dir(root).join(GATHERED);
    (modified(&p)? >= modified(pack)?).then_some(p)
}

pub fn waits_for_game(root: &Path, pack: &Path) -> bool {
    gathered(root, pack).is_none() && is_locked(pack)
}

pub fn gather(root: &Path, pack: &Path) -> Result<(), String> {
    if !waits_for_game(root, pack) {
        return Ok(());
    }
    let w = work_dir(root);
    let _ = fs::remove_file(w.join("dump.json"));
    fs::write(w.join(GATHER_MARK), "").map_err(|e| e.to_string())?;
    dump_translations(root, pack)
}

pub fn load(root: &Path, pack: &Path) -> Result<GodotTexts, String> {
    extract(&gathered(root, pack).unwrap_or_else(|| pack.to_path_buf()))
}

pub fn refresh(root: &Path, pack: &Path) -> Result<(), String> {
    if config(root) == GodotConfig::default() {
        return Ok(());
    }
    sync(root)?;
    let source = gathered(root, pack).unwrap_or_else(|| pack.to_path_buf());
    if modified(&work_dir(root).join("hints.json")) < modified(&source) {
        match extract(&source) {
            Ok(texts) => write_data(root, &texts)?,
            Err(e) if e == LOCKED => {}
            Err(e) => return Err(e),
        }
    }
    Ok(())
}

pub fn set_hints(root: &Path, pack: &Path, version: (u32, u32), on: bool) -> Result<(), String> {
    let cfg = GodotConfig { hints: on, ..config(root) };
    configure(root, version, cfg)?;
    if on {
        if let Err(e) = gather(root, pack) {
            log::warn!("godot gather: {e}");
        }
    }
    refresh(root, pack)
}

pub fn set_translation(root: &Path, pack: &Path, version: (u32, u32), on: bool) -> Result<(), String> {
    let cfg = GodotConfig { tl: on, ..config(root) };
    configure(root, version, cfg)?;
    refresh(root, pack)
}

pub fn configure(root: &Path, version: (u32, u32), cfg: GodotConfig) -> Result<(), String> {
    let w = work_dir(root);
    if cfg.hints || cfg.tl {
        if version.0 != 4 {
            return Err(format!("Игра на Godot {}.{}, а мод работает только с Godot 4", version.0, version.1));
        }
        fs::create_dir_all(&w).map_err(|e| e.to_string())?;
        fs::write(w.join("config.json"), serde_json::to_string(&cfg).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
        return sync(root);
    }
    write_override(root, None)?;
    if w.is_dir() {
        for f in ["mod.gd", "tr.gd", "config.json", "status.json", "hints.json", "keys.json", "native.json", "dump.json", GATHERED, "texts.part", GATHER_MARK] {
            let _ = fs::remove_file(w.join(f));
        }
        let _ = fs::remove_dir(&w);
    }
    Ok(())
}

pub fn clear_translation(root: &Path, version: (u32, u32)) -> Result<(), String> {
    let cfg = config(root);
    let w = work_dir(root);
    if let Ok(rd) = fs::read_dir(&w) {
        for e in rd.flatten() {
            let n = e.file_name().to_string_lossy().into_owned();
            if n.starts_with("zz_pd_translate.") || matches!(n.as_str(), "keys.json" | "seen.json" | "dump.json") {
                let _ = fs::remove_file(e.path());
            }
        }
    }
    configure(root, version, GodotConfig { tl: false, ..cfg })
}

pub fn write_data(root: &Path, texts: &GodotTexts) -> Result<(), String> {
    let w = work_dir(root);
    fs::create_dir_all(&w).map_err(|e| e.to_string())?;
    let put = |n: &str, v: Value| fs::write(w.join(n), v.to_string()).map_err(|e| e.to_string());
    put("keys.json", serde_json::json!(texts.keys))?;
    put("native.json", serde_json::json!({ "good": texts.variants, "bad": texts.spoiled }))?;
    let hints = std::thread::scope(|sc| {
        let job = std::thread::Builder::new().stack_size(64 * 1024 * 1024).spawn_scoped(sc, || hints::build(texts)).map_err(|e| e.to_string())?;
        job.join().map_err(|_| "Не удалось разобрать выборы игры".to_string())
    })?;
    put("hints.json", hints)
}

#[derive(Default, Deserialize)]
pub struct GodotStatus {
    #[serde(default)]
    pub ok: bool,
    #[serde(default)]
    pub choices: u32,
    #[serde(default)]
    pub trees: u32,
}

pub fn status(root: &Path) -> Option<GodotStatus> {
    fs::read_to_string(work_dir(root).join("status.json")).ok().and_then(|s| serde_json::from_str(&s).ok())
}

fn read_list(p: &Path) -> Vec<String> {
    fs::read_to_string(p).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default()
}

pub fn seen_strings(root: &Path) -> Vec<String> {
    let w = work_dir(root);
    let mut v = read_list(&w.join("dump.json"));
    v.extend(read_list(&w.join("seen.json")));
    v
}

fn game_exe(root: &Path, pack: &Path) -> Option<PathBuf> {
    if pack.extension().is_some_and(|e| e.eq_ignore_ascii_case("exe")) {
        return Some(pack.to_path_buf());
    }
    let own = pack.with_extension("exe");
    if own.is_file() {
        return Some(own);
    }
    let mut v: Vec<PathBuf> = fs::read_dir(root).ok()?.flatten().map(|e| e.path()).filter(|p| p.extension().is_some_and(|e| e.eq_ignore_ascii_case("exe"))).collect();
    v.sort_by_key(|p| std::cmp::Reverse(fs::metadata(p).map(|m| m.len()).unwrap_or(0)));
    v.into_iter().next()
}

pub fn dump_translations(root: &Path, pack: &Path) -> Result<(), String> {
    let out = work_dir(root).join("dump.json");
    if out.is_file() {
        return Ok(());
    }
    let exe = game_exe(root, pack).ok_or("Не найден exe игры")?;
    let limit = if work_dir(root).join(GATHER_MARK).is_file() { 90 } else { 45 };
    let own_dir = "[application]\n\nconfig/use_custom_user_dir=true\nconfig/custom_user_dir_name=\"pd_godot_dump\"";
    let own_path = std::env::var_os("APPDATA").map(|d| PathBuf::from(d).join("pd_godot_dump"));
    write_override(root, Some(&format!("{own_dir}\n{}", autoload(root))))?;
    let mut cmd = std::process::Command::new(exe);
    cmd.arg("--headless").current_dir(root).env("PD_GODOT_DUMP", "1");
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    let res = cmd.spawn().map_err(|e| e.to_string()).map(|mut child| {
        let start = Instant::now();
        while start.elapsed() < Duration::from_secs(limit) && matches!(child.try_wait(), Ok(None)) && !out.is_file() {
            std::thread::sleep(Duration::from_millis(200));
        }
        std::thread::sleep(Duration::from_millis(500));
        let _ = child.kill();
        let _ = child.wait();
        if let Some(d) = &own_path {
            let _ = fs::remove_dir_all(d);
        }
    });
    write_override(root, Some(&autoload(root)))?;
    res
}
