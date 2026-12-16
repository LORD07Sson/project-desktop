use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

use serde::Serialize;
use tauri::Emitter;

#[derive(Clone, Copy, PartialEq, Eq)]
enum ValType {
    I32,
    I64,
    F32,
    F64,
}

impl ValType {
    fn parse(s: &str) -> Result<Self, String> {
        match s.to_ascii_lowercase().as_str() {
            "i32" | "int32" | "int" => Ok(Self::I32),
            "i64" | "int64" => Ok(Self::I64),
            "f32" | "float" => Ok(Self::F32),
            "f64" | "double" => Ok(Self::F64),
            _ => Err("Неподдерживаемый тип значения".into()),
        }
    }

    fn size(self) -> usize {
        match self {
            Self::I32 | Self::F32 => 4,
            Self::I64 | Self::F64 => 8,
        }
    }

    fn encode(self, s: &str) -> Result<Vec<u8>, String> {
        let t = s.trim().replace(',', ".");
        match self {
            Self::I32 => {
                let v: i32 = t.parse().map_err(|_| "Введите целое число (i32)".to_string())?;
                Ok(v.to_le_bytes().to_vec())
            }
            Self::I64 => {
                let v: i64 = t.parse().map_err(|_| "Введите целое число (i64)".to_string())?;
                Ok(v.to_le_bytes().to_vec())
            }
            Self::F32 => {
                let v: f32 = t.parse().map_err(|_| "Введите число (f32)".to_string())?;
                if !v.is_finite() { return Err("Недопустимое число".into()); }
                Ok(v.to_le_bytes().to_vec())
            }
            Self::F64 => {
                let v: f64 = t.parse().map_err(|_| "Введите число (f64)".to_string())?;
                if !v.is_finite() { return Err("Недопустимое число".into()); }
                Ok(v.to_le_bytes().to_vec())
            }
        }
    }

    fn decode_str(self, b: &[u8]) -> String {
        if b.len() < self.size() { return String::new(); }
        match self {
            Self::I32 => i32::from_le_bytes([b[0], b[1], b[2], b[3]]).to_string(),
            Self::I64 => i64::from_le_bytes([b[0], b[1], b[2], b[3], b[4], b[5], b[6], b[7]]).to_string(),
            Self::F32 => {
                let v = f32::from_le_bytes([b[0], b[1], b[2], b[3]]);
                if v.is_finite() { format!("{v:.3}").trim_end_matches('0').trim_end_matches('.').to_string() } else { "NaN".into() }
            }
            Self::F64 => {
                let v = f64::from_le_bytes([b[0], b[1], b[2], b[3], b[4], b[5], b[6], b[7]]);
                if v.is_finite() { format!("{v:.3}").trim_end_matches('0').trim_end_matches('.').to_string() } else { "NaN".into() }
            }
        }
    }

    fn matches_exact(self, cur: &[u8], target: &[u8]) -> bool {
        if cur.len() < self.size() || target.len() < self.size() { return false; }
        match self {
            Self::I32 | Self::I64 => cur[..self.size()] == target[..self.size()],
            Self::F32 => {
                let a = f32::from_le_bytes([cur[0], cur[1], cur[2], cur[3]]);
                let b = f32::from_le_bytes([target[0], target[1], target[2], target[3]]);
                a.is_finite() && b.is_finite() && (a - b).abs() < 0.05
            }
            Self::F64 => {
                let a = f64::from_le_bytes([cur[0], cur[1], cur[2], cur[3], cur[4], cur[5], cur[6], cur[7]]);
                let b = f64::from_le_bytes([target[0], target[1], target[2], target[3], target[4], target[5], target[6], target[7]]);
                a.is_finite() && b.is_finite() && (a - b).abs() < 0.05
            }
        }
    }

    fn compare(self, cur: &[u8], prev: &[u8]) -> Option<std::cmp::Ordering> {
        if cur.len() < self.size() || prev.len() < self.size() { return None; }
        match self {
            Self::I32 => {
                let a = i32::from_le_bytes([cur[0], cur[1], cur[2], cur[3]]);
                let b = i32::from_le_bytes([prev[0], prev[1], prev[2], prev[3]]);
                Some(a.cmp(&b))
            }
            Self::I64 => {
                let a = i64::from_le_bytes([cur[0], cur[1], cur[2], cur[3], cur[4], cur[5], cur[6], cur[7]]);
                let b = i64::from_le_bytes([prev[0], prev[1], prev[2], prev[3], prev[4], prev[5], prev[6], prev[7]]);
                Some(a.cmp(&b))
            }
            Self::F32 => {
                let a = f32::from_le_bytes([cur[0], cur[1], cur[2], cur[3]]);
                let b = f32::from_le_bytes([prev[0], prev[1], prev[2], prev[3]]);
                if !a.is_finite() || !b.is_finite() { return None; }
                a.partial_cmp(&b)
            }
            Self::F64 => {
                let a = f64::from_le_bytes([cur[0], cur[1], cur[2], cur[3], cur[4], cur[5], cur[6], cur[7]]);
                let b = f64::from_le_bytes([prev[0], prev[1], prev[2], prev[3], prev[4], prev[5], prev[6], prev[7]]);
                if !a.is_finite() || !b.is_finite() { return None; }
                a.partial_cmp(&b)
            }
        }
    }
}

#[cfg(windows)]
mod winmem {
    use std::ffi::c_void;
    use windows::Win32::Foundation::{CloseHandle, HANDLE};
    use windows::Win32::System::Diagnostics::Debug::{ReadProcessMemory, WriteProcessMemory};
    use windows::Win32::System::Memory::{
        VirtualQueryEx, MEMORY_BASIC_INFORMATION, MEM_COMMIT, MEM_IMAGE, MEM_MAPPED, MEM_PRIVATE,
        PAGE_EXECUTE_READWRITE, PAGE_EXECUTE_WRITECOPY, PAGE_GUARD, PAGE_NOACCESS, PAGE_READWRITE,
        PAGE_WRITECOPY,
    };
    use windows::Win32::System::Threading::{
        GetExitCodeProcess, OpenProcess, PROCESS_QUERY_INFORMATION, PROCESS_VM_OPERATION,
        PROCESS_VM_READ, PROCESS_VM_WRITE,
    };

    pub struct ProcHandle(HANDLE);

    impl ProcHandle {
        pub fn open(pid: u32) -> Result<Self, String> {
            let access = PROCESS_VM_READ | PROCESS_VM_WRITE | PROCESS_VM_OPERATION | PROCESS_QUERY_INFORMATION;
            let h = unsafe { OpenProcess(access, false, pid) }
                .map_err(|e| format!("Не удалось открыть процесс {pid}: {e}"))?;
            Ok(Self(h))
        }

        pub fn is_alive(&self) -> bool {
            let mut code = 0u32;
            unsafe { GetExitCodeProcess(self.0, &mut code).is_ok() && code == 259 }
        }

        pub fn read(&self, addr: u64, buf: &mut [u8]) -> bool {
            let mut got = 0usize;
            let ok = unsafe {
                ReadProcessMemory(
                    self.0,
                    addr as *const c_void,
                    buf.as_mut_ptr() as *mut c_void,
                    buf.len(),
                    Some(&mut got),
                )
            };
            ok.is_ok() && got == buf.len()
        }

        pub fn scan_region<F: FnMut(u64, &[u8]) -> bool>(&self, base: u64, len: usize, chunk_size: usize, buf: &mut Vec<u8>, mut f: F) -> bool {
            let mut chunk_off = 0usize;
            while chunk_off < len {
                let to_read = chunk_size.min(len - chunk_off);
                buf.resize(to_read, 0);
                let chunk_addr = base + chunk_off as u64;
                if self.read(chunk_addr, buf) {
                    if !f(chunk_addr, buf) {
                        return false;
                    }
                } else {
                    const PAGE: usize = 4096;
                    let mut p_off = 0usize;
                    while p_off < to_read {
                        let p_len = PAGE.min(to_read - p_off);
                        let p_addr = chunk_addr + p_off as u64;
                        if self.read(p_addr, &mut buf[..p_len]) {
                            if !f(p_addr, &buf[..p_len]) {
                                return false;
                            }
                        }
                        p_off += p_len;
                    }
                }
                chunk_off += to_read;
            }
            true
        }

        pub fn write(&self, addr: u64, data: &[u8]) -> Result<(), String> {
            let mut written = 0usize;
            unsafe {
                WriteProcessMemory(
                    self.0,
                    addr as *const c_void,
                    data.as_ptr() as *const c_void,
                    data.len(),
                    Some(&mut written),
                )
            }
            .map_err(|e| format!("Запись по 0x{addr:X} не удалась: {e}"))?;
            if written != data.len() {
                return Err(format!("Частичная запись по 0x{addr:X}"));
            }
            Ok(())
        }

        pub fn can_read_memory(&self) -> bool {
            let regions = self.rw_regions();
            if regions.is_empty() {
                return false;
            }
            let mut probe = [0u8; 4];
            for (base, len) in regions.into_iter().take(24) {
                if len >= 4 && self.read(base, &mut probe) {
                    return true;
                }
            }
            false
        }

        pub fn rw_regions(&self) -> Vec<(u64, usize)> {
            let mut out = Vec::new();
            let mut cur: usize = 0x10000;
            let max_addr: usize = 0x7FFF_FFFF_0000;
            let mut mbi = MEMORY_BASIC_INFORMATION::default();
            let mbi_size = std::mem::size_of::<MEMORY_BASIC_INFORMATION>();
            let mut guard = 0usize;
            while cur < max_addr && guard < 200_000 {
                guard += 1;
                let res = unsafe { VirtualQueryEx(self.0, Some(cur as *const c_void), &mut mbi, mbi_size) };
                if res == 0 || mbi.RegionSize == 0 { break; }
                let next = (mbi.BaseAddress as usize).saturating_add(mbi.RegionSize);
                if next <= cur { break; }
                let prot = mbi.Protect;
                let base_prot = prot.0 & 0xFF;
                let writable = (base_prot == PAGE_READWRITE.0
                    || base_prot == PAGE_EXECUTE_READWRITE.0
                    || base_prot == PAGE_WRITECOPY.0
                    || base_prot == PAGE_EXECUTE_WRITECOPY.0)
                    && (prot.0 & PAGE_GUARD.0) == 0
                    && (prot.0 & PAGE_NOACCESS.0) == 0;
                if mbi.State == MEM_COMMIT
                    && (mbi.Type == MEM_PRIVATE || mbi.Type == MEM_IMAGE || mbi.Type == MEM_MAPPED)
                    && writable
                {
                    out.push((mbi.BaseAddress as u64, mbi.RegionSize));
                }
                cur = next;
            }
            out
        }
    }

    impl Drop for ProcHandle {
        fn drop(&mut self) {
            unsafe { let _ = CloseHandle(self.0); }
        }
    }
}

struct ScanState {
    pid: u32,
    val_type: ValType,
    hits: Vec<(u64, [u8; 8])>,
}

fn scan_state() -> &'static Mutex<Option<ScanState>> {
    static STATE: OnceLock<Mutex<Option<ScanState>>> = OnceLock::new();
    STATE.get_or_init(|| Mutex::new(None))
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum LockMode {
    Freeze,
    NoDecrease,
    NoIncrease,
    Multiply(u32),
}

impl LockMode {
    fn parse(s: &str) -> Self {
        match s {
            "no_decrease" => Self::NoDecrease,
            "no_increase" => Self::NoIncrease,
            "x2" => Self::Multiply(2),
            "x5" => Self::Multiply(5),
            "x10" => Self::Multiply(10),
            _ => Self::Freeze,
        }
    }

    fn as_str(self) -> &'static str {
        match self {
            Self::Freeze => "freeze",
            Self::NoDecrease => "no_decrease",
            Self::NoIncrease => "no_increase",
            Self::Multiply(2) => "x2",
            Self::Multiply(5) => "x5",
            Self::Multiply(10) => "x10",
            Self::Multiply(_) => "x2",
        }
    }
}

#[derive(Clone)]
struct FreezeEntry {
    pid: u32,
    addr: u64,
    val_type: ValType,
    mode: LockMode,
    bytes: Vec<u8>,
    hotkey_slot: u8,
    active: bool,
    fail_count: u8,
}

fn app_handle_store() -> &'static Mutex<Option<tauri::AppHandle>> {
    static HANDLE: OnceLock<Mutex<Option<tauri::AppHandle>>> = OnceLock::new();
    HANDLE.get_or_init(|| Mutex::new(None))
}

fn freeze_map() -> &'static Mutex<HashMap<(u32, u64), FreezeEntry>> {
    static MAP: OnceLock<Mutex<HashMap<(u32, u64), FreezeEntry>>> = OnceLock::new();
    MAP.get_or_init(|| {
        std::thread::spawn(freeze_worker);
        Mutex::new(HashMap::new())
    })
}

fn freeze_worker() {
    #[cfg(windows)]
    let mut prev_keys = [false; 9];
    #[cfg(windows)]
    let mut proc_cache: HashMap<u32, winmem::ProcHandle> = HashMap::new();
    let mut had_active = false;
    let mut had_hotkeys = false;
    #[cfg(windows)]
    let my_pid = std::process::id();
    loop {
        let delay_ms = if had_active { 25 } else if had_hotkeys { 35 } else { 80 };
        std::thread::sleep(std::time::Duration::from_millis(delay_ms));
        #[cfg(windows)]
        {
            use windows::Win32::UI::Input::KeyboardAndMouse::GetAsyncKeyState;
            let mut toggled_slots: Vec<u8> = Vec::new();
            for i in 0..9usize {
                let vk = 0x61i32 + i as i32;
                let state = unsafe { GetAsyncKeyState(vk) as u16 };
                let down = (state & 0x8000) != 0;
                let pressed_since = (state & 0x0001) != 0;
                if (down && !prev_keys[i]) || (!down && !prev_keys[i] && pressed_since) {
                    toggled_slots.push((i + 1) as u8);
                }
                prev_keys[i] = down;
            }
            if !toggled_slots.is_empty() {
                use windows::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, GetWindowThreadProcessId};
                let mut fg_pid: u32 = 0;
                unsafe {
                    let hwnd = GetForegroundWindow();
                    if !hwnd.0.is_null() {
                        GetWindowThreadProcessId(hwnd, Some(&mut fg_pid));
                    }
                }
                let mut toggled_events: Vec<(u8, u32, u64, bool, String)> = Vec::new();
                let mut refresh_targets: Vec<(u32, u64, ValType)> = Vec::new();
                if fg_pid != 0 {
                    if let Ok(mut g) = freeze_map().lock() {
                        for &slot in &toggled_slots {
                            let mut next_active: Option<bool> = None;
                            let mut first_info: Option<(u32, u64, bool, String)> = None;
                            for e in g.values_mut() {
                                if e.hotkey_slot == slot && (e.pid == fg_pid || fg_pid == my_pid) {
                                    let target = *next_active.get_or_insert(!e.active);
                                    e.active = target;
                                    e.fail_count = 0;
                                    if target && !matches!(e.mode, LockMode::Freeze) {
                                        refresh_targets.push((e.pid, e.addr, e.val_type));
                                    }
                                    if first_info.is_none() {
                                        first_info = Some((e.pid, e.addr, e.active, e.mode.as_str().to_string()));
                                    }
                                }
                            }
                            if let Some((pid, addr, active, mode)) = first_info {
                                toggled_events.push((slot, pid, addr, active, mode));
                            }
                        }
                    }
                }
                if !refresh_targets.is_empty() {
                    let mut snapped: Vec<((u32, u64), Vec<u8>)> = Vec::new();
                    for (pid, addr, vt) in refresh_targets {
                        if let Ok(proc) = winmem::ProcHandle::open(pid) {
                            let mut cur = vec![0u8; vt.size()];
                            if proc.is_alive() && proc.read(addr, &mut cur) {
                                snapped.push(((pid, addr), cur));
                            }
                        }
                    }
                    if !snapped.is_empty() {
                        if let Ok(mut g) = freeze_map().lock() {
                            for (k, b) in snapped {
                                if let Some(e) = g.get_mut(&k) {
                                    e.bytes = b;
                                }
                            }
                        }
                    }
                }
                if !toggled_events.is_empty() {
                    if let Ok(h) = app_handle_store().lock() {
                        if let Some(app) = h.as_ref() {
                            for (slot, pid, addr, active, mode) in toggled_events {
                                let _ = app.emit("lt-trainer-hotkey", serde_json::json!({
                                    "slot": slot, "pid": pid, "addr": addr, "active": active, "mode": mode
                                }));
                            }
                        }
                    }
                }
            }
        }
        let entries: Vec<FreezeEntry> = {
            let Ok(g) = freeze_map().lock() else { continue };
            if g.is_empty() {
                had_active = false;
                had_hotkeys = false;
                #[cfg(windows)]
                proc_cache.clear();
                continue;
            }
            had_hotkeys = g.values().any(|e| e.hotkey_slot > 0);
            g.values().filter(|e| e.active).cloned().collect()
        };
        had_active = !entries.is_empty();
        if entries.is_empty() {
            #[cfg(windows)]
            proc_cache.clear();
            continue;
        }
        #[cfg(windows)]
        {
            let mut by_pid: HashMap<u32, Vec<FreezeEntry>> = HashMap::new();
            for e in entries {
                by_pid.entry(e.pid).or_default().push(e);
            }
            proc_cache.retain(|pid, _| by_pid.contains_key(pid));
            let mut dead_pids = Vec::new();
            let mut updated_bytes: Vec<((u32, u64), Vec<u8>)> = Vec::new();
            let mut write_failed: Vec<(u32, u64)> = Vec::new();
            let mut write_ok: Vec<(u32, u64)> = Vec::new();
            for (pid, list) in by_pid {
                if !proc_cache.contains_key(&pid) {
                    match winmem::ProcHandle::open(pid) {
                        Ok(h) => { proc_cache.insert(pid, h); }
                        Err(_) => {
                            dead_pids.push(pid);
                            continue;
                        }
                    }
                }
                let alive = proc_cache.get(&pid).map(|p| p.is_alive()).unwrap_or(false);
                if !alive {
                    proc_cache.remove(&pid);
                    dead_pids.push(pid);
                    continue;
                }
                let Some(proc) = proc_cache.get(&pid) else {
                    dead_pids.push(pid);
                    continue;
                };
                for item in list {
                    let sz = item.val_type.size();
                    if item.bytes.len() < sz { continue; }
                    match item.mode {
                        LockMode::Freeze => {
                            if proc.write(item.addr, &item.bytes[..sz]).is_ok() {
                                write_ok.push((pid, item.addr));
                            } else {
                                write_failed.push((pid, item.addr));
                            }
                        }
                        LockMode::NoDecrease => {
                            let mut cur = vec![0u8; sz];
                            if proc.read(item.addr, &mut cur) {
                                match item.val_type.compare(&cur, &item.bytes[..sz]) {
                                    Some(std::cmp::Ordering::Less) => {
                                        if proc.write(item.addr, &item.bytes[..sz]).is_ok() {
                                            write_ok.push((pid, item.addr));
                                        } else {
                                            write_failed.push((pid, item.addr));
                                        }
                                    }
                                    Some(std::cmp::Ordering::Greater) => {
                                        updated_bytes.push(((pid, item.addr), cur));
                                        write_ok.push((pid, item.addr));
                                    }
                                    _ => { write_ok.push((pid, item.addr)); }
                                }
                            } else {
                                write_failed.push((pid, item.addr));
                            }
                        }
                        LockMode::NoIncrease => {
                            let mut cur = vec![0u8; sz];
                            if proc.read(item.addr, &mut cur) {
                                match item.val_type.compare(&cur, &item.bytes[..sz]) {
                                    Some(std::cmp::Ordering::Greater) => {
                                        if proc.write(item.addr, &item.bytes[..sz]).is_ok() {
                                            write_ok.push((pid, item.addr));
                                        } else {
                                            write_failed.push((pid, item.addr));
                                        }
                                    }
                                    Some(std::cmp::Ordering::Less) => {
                                        updated_bytes.push(((pid, item.addr), cur));
                                        write_ok.push((pid, item.addr));
                                    }
                                    _ => { write_ok.push((pid, item.addr)); }
                                }
                            } else {
                                write_failed.push((pid, item.addr));
                            }
                        }
                        LockMode::Multiply(mult) => {
                            let mut cur = vec![0u8; sz];
                            if proc.read(item.addr, &mut cur) {
                                if cur != item.bytes[..sz] {
                                    let boosted = match item.val_type {
                                        ValType::I32 => {
                                            let prev = i32::from_le_bytes([item.bytes[0], item.bytes[1], item.bytes[2], item.bytes[3]]) as i64;
                                            let now = i32::from_le_bytes([cur[0], cur[1], cur[2], cur[3]]) as i64;
                                            let diff = now - prev;
                                            if diff > 0 && diff <= 500_000 {
                                                let next = (prev + diff * mult as i64).clamp(i32::MIN as i64, i32::MAX as i64) as i32;
                                                Some(next.to_le_bytes().to_vec())
                                            } else { None }
                                        }
                                        ValType::I64 => {
                                            let prev = i64::from_le_bytes([item.bytes[0], item.bytes[1], item.bytes[2], item.bytes[3], item.bytes[4], item.bytes[5], item.bytes[6], item.bytes[7]]);
                                            let now = i64::from_le_bytes([cur[0], cur[1], cur[2], cur[3], cur[4], cur[5], cur[6], cur[7]]);
                                            let diff = now.saturating_sub(prev);
                                            if diff > 0 && diff <= 5_000_000 {
                                                let next = prev.saturating_add(diff.saturating_mul(mult as i64));
                                                Some(next.to_le_bytes().to_vec())
                                            } else { None }
                                        }
                                        ValType::F32 => {
                                            let prev = f32::from_le_bytes([item.bytes[0], item.bytes[1], item.bytes[2], item.bytes[3]]);
                                            let now = f32::from_le_bytes([cur[0], cur[1], cur[2], cur[3]]);
                                            let diff = now - prev;
                                            let next = prev + diff * mult as f32;
                                            if prev.is_finite() && now.is_finite() && next.is_finite() && diff > 0.0 && diff <= 100_000.0 {
                                                Some(next.to_le_bytes().to_vec())
                                            } else { None }
                                        }
                                        ValType::F64 => {
                                            let prev = f64::from_le_bytes([item.bytes[0], item.bytes[1], item.bytes[2], item.bytes[3], item.bytes[4], item.bytes[5], item.bytes[6], item.bytes[7]]);
                                            let now = f64::from_le_bytes([cur[0], cur[1], cur[2], cur[3], cur[4], cur[5], cur[6], cur[7]]);
                                            let diff = now - prev;
                                            let next = prev + diff * mult as f64;
                                            if prev.is_finite() && now.is_finite() && next.is_finite() && diff > 0.0 && diff <= 100_000.0 {
                                                Some(next.to_le_bytes().to_vec())
                                            } else { None }
                                        }
                                    };
                                    if let Some(b) = boosted {
                                        if proc.write(item.addr, &b).is_ok() {
                                            updated_bytes.push(((pid, item.addr), b));
                                            write_ok.push((pid, item.addr));
                                        } else {
                                            write_failed.push((pid, item.addr));
                                        }
                                    } else {
                                        updated_bytes.push(((pid, item.addr), cur));
                                        write_ok.push((pid, item.addr));
                                    }
                                } else {
                                    write_ok.push((pid, item.addr));
                                }
                            } else {
                                write_failed.push((pid, item.addr));
                            }
                        }
                    }
                }
            }
            let mut stale_events: Vec<(u8, u32, u64, String)> = Vec::new();
            if !dead_pids.is_empty() || !updated_bytes.is_empty() || !write_failed.is_empty() || !write_ok.is_empty() {
                if let Ok(mut g) = freeze_map().lock() {
                    if !dead_pids.is_empty() {
                        g.retain(|(pid, _), _| !dead_pids.contains(pid));
                    }
                    for (k, b) in updated_bytes {
                        if let Some(e) = g.get_mut(&k) {
                            e.bytes = b;
                        }
                    }
                    for k in write_ok {
                        if let Some(e) = g.get_mut(&k) {
                            e.fail_count = 0;
                        }
                    }
                    for k in write_failed {
                        if let Some(e) = g.get_mut(&k) {
                            e.fail_count = e.fail_count.saturating_add(1);
                            if e.fail_count >= 5 && e.active {
                                e.active = false;
                                stale_events.push((e.hotkey_slot, e.pid, e.addr, e.mode.as_str().to_string()));
                            }
                        }
                    }
                }
            }
            if !stale_events.is_empty() {
                if let Ok(h) = app_handle_store().lock() {
                    if let Some(app) = h.as_ref() {
                        for (slot, pid, addr, mode) in stale_events {
                            let _ = app.emit("lt-trainer-hotkey", serde_json::json!({
                                "slot": slot, "pid": pid, "addr": addr, "active": false, "mode": mode, "stale": true
                            }));
                        }
                    }
                }
            }
        }
        #[cfg(not(windows))]
        {
            let _ = entries;
        }
    }
}

#[derive(Serialize)]
pub struct ProcEntry {
    pub pid: u32,
    pub name: String,
    pub exe: String,
    pub matched_game: bool,
}

#[derive(Serialize)]
pub struct TrainerAnalysis {
    pub installed: bool,
    pub install_path: Option<String>,
    pub engine: String,
    pub engine_detail: String,
    pub anticheat: Option<String>,
    pub recommended_types: Vec<String>,
    pub game_process: Option<ProcEntry>,
    pub processes: Vec<ProcEntry>,
    pub save_dirs: Vec<String>,
}

fn detect_engine(root: &Path) -> (String, String, Vec<String>) {
    if root.join("Engine").is_dir() {
        let mut detail = String::from("UE4/UE5");
        if let Ok(rd) = std::fs::read_dir(root) {
            for e in rd.flatten() {
                let p = e.path();
                if p.is_dir() && p.join("Content").join("Paks").is_dir() {
                    let paks = p.join("Content").join("Paks");
                    let has_iostore = std::fs::read_dir(&paks)
                        .ok()
                        .map(|r| r.flatten().any(|f| f.file_name().to_string_lossy().ends_with(".utoc")))
                        .unwrap_or(false);
                    detail = if has_iostore { "Unreal Engine 5 (IoStore .utoc/.ucas)".into() } else { "Unreal Engine (.pak)".into() };
                    break;
                }
            }
        }
        return ("Unreal Engine".into(), detail, vec!["i32".into(), "f64".into(), "f32".into(), "i64".into()]);
    }
    if root.join("GameAssembly.dll").exists() {
        return ("Unity (IL2CPP)".into(), "GameAssembly.dll + metadata".into(), vec!["i32".into(), "f32".into(), "i64".into(), "f64".into()]);
    }
    if root.join("UnityPlayer.dll").exists() {
        return ("Unity (Mono)".into(), "UnityPlayer.dll + Managed".into(), vec!["i32".into(), "f32".into(), "i64".into(), "f64".into()]);
    }
    if root.join("renpy").is_dir() && root.join("game").is_dir() {
        return ("Ren'Py".into(), "Python / .rpy".into(), vec!["i64".into(), "i32".into(), "f64".into()]);
    }
    if let Ok(rd) = std::fs::read_dir(root) {
        for e in rd.flatten() {
            let p = e.path();
            if p.is_dir() && p.join("renpy").is_dir() && p.join("game").is_dir() {
                return ("Ren'Py".into(), "Python / .rpy".into(), vec!["i64".into(), "i32".into(), "f64".into()]);
            }
        }
    }
    let has_pck = std::fs::read_dir(root)
        .ok()
        .map(|r| r.flatten().any(|f| f.file_name().to_string_lossy().to_lowercase().ends_with(".pck")))
        .unwrap_or(false);
    if has_pck {
        return ("Godot".into(), "Godot .pck".into(), vec!["i64".into(), "f64".into(), "i32".into()]);
    }
    if root.join("www").join("js").is_dir() || root.join("resources").join("app.asar").exists() {
        return ("NW.js / RPG Maker".into(), "JS / Electron".into(), vec!["f64".into(), "i32".into()]);
    }
    ("Native / Custom".into(), "Обычный x64/x86 бинарник".into(), vec!["i32".into(), "f32".into(), "i64".into(), "f64".into()])
}

fn detect_anticheat_in_dir(dir: &Path, depth: u8) -> Option<String> {
    let patterns: &[(&str, &str)] = &[
        ("easyanticheat_eos", "Easy Anti-Cheat (EOS)"),
        ("easyanticheat", "Easy Anti-Cheat"),
        ("battleye", "BattlEye"),
        ("gameguard", "nProtect GameGuard"),
        ("vanguard", "Riot Vanguard"),
        ("eaanticheat", "EA AntiCheat"),
        ("denuvo_anticheat", "Denuvo Anti-Cheat"),
        ("xigncode", "XIGNCODE3"),
        ("x3.xem", "XIGNCODE3"),
        (".xem", "XIGNCODE3"),
        ("xhunter", "XIGNCODE3"),
        ("wellbia", "XIGNCODE3"),
        ("anti-cheat-expert", "Anti-Cheat Expert (ACE)"),
        ("sguard64", "Anti-Cheat Expert (ACE)"),
        ("randgrid", "RICOCHET Anti-Cheat"),
        ("mhyprot", "HoYoKProtect"),
        ("hoyokprotect", "HoYoKProtect"),
    ];
    let Ok(rd) = std::fs::read_dir(dir) else { return None; };
    let mut subdirs = Vec::new();
    for e in rd.flatten() {
        let low = e.file_name().to_string_lossy().to_lowercase();
        for (needle, label) in patterns {
            if low.contains(needle) {
                return Some((*label).into());
            }
        }
        if depth > 0 && e.file_type().map(|ft| ft.is_dir()).unwrap_or(false) {
            if !matches!(low.as_str(), "content" | "paks" | "movies" | "assets" | "audio" | "textures" | "locales" | "aa" | "remoteresource" | "il2cpp_data" | "resources") {
                subdirs.push(e.path());
            }
        }
    }
    if depth > 0 {
        for sub in subdirs.into_iter().take(24) {
            if let Some(found) = detect_anticheat_in_dir(&sub, depth - 1) {
                return Some(found);
            }
        }
    }
    None
}

fn detect_anticheat(root: &Path) -> Option<String> {
    detect_anticheat_in_dir(root, 4)
}

fn detect_save_dirs(root: &Path) -> Vec<String> {
    let mut dirs = Vec::new();
    let folder_name = root.file_name().and_then(|n| n.to_str()).unwrap_or("");
    let mut ue_project: Option<String> = None;
    if root.join("Engine").is_dir() {
        if let Ok(rd) = std::fs::read_dir(root) {
            for e in rd.flatten() {
                let p = e.path();
                if p.is_dir() && p.join("Content").join("Paks").is_dir() {
                    if let Some(name) = e.file_name().to_str() {
                        ue_project = Some(name.to_string());
                        break;
                    }
                }
            }
        }
    }
    let mut candidates = vec![
        root.join("Saved").join("SaveGames"),
        root.join("game").join("saves"),
        root.join("saves"),
        root.join("save"),
        root.join("www").join("save"),
    ];
    let local_app = std::env::var("LOCALAPPDATA").ok();
    let roaming_app = std::env::var("APPDATA").ok();
    let user_prof = std::env::var("USERPROFILE").ok();
    if let Some(ref proj) = ue_project {
        candidates.push(root.join(proj).join("Saved").join("SaveGames"));
        if let Some(ref local) = local_app {
            candidates.push(PathBuf::from(local).join(proj).join("Saved").join("SaveGames"));
            candidates.push(PathBuf::from(local).join(proj));
        }
    }
    if !folder_name.is_empty() {
        candidates.push(root.join(folder_name).join("Saved").join("SaveGames"));
        if let Some(ref local) = local_app {
            candidates.push(PathBuf::from(local).join(folder_name).join("Saved").join("SaveGames"));
            candidates.push(PathBuf::from(local).join(folder_name));
        }
        if let Some(ref roaming) = roaming_app {
            candidates.push(PathBuf::from(roaming).join(folder_name));
            candidates.push(PathBuf::from(roaming).join("Godot").join("app_userdata").join(folder_name));
        }
        if let Some(ref prof) = user_prof {
            candidates.push(PathBuf::from(prof).join("AppData").join("LocalLow").join(folder_name));
            candidates.push(PathBuf::from(prof).join("Documents").join("My Games").join(folder_name));
        }
    }
    for c in candidates {
        if c.is_dir() {
            let s = c.to_string_lossy().into_owned();
            if !dirs.iter().any(|x: &String| x.eq_ignore_ascii_case(&s)) {
                dirs.push(s);
            }
        }
    }
    dirs
}

#[tauri::command]
pub fn lt_trainer_analyze(app_id: u64) -> TrainerAnalysis {
    let info = crate::luatools::lt_game_install_path(app_id);
    let install_path = info.path.clone();
    let (engine, engine_detail, recommended_types, anticheat, save_dirs) = match install_path.as_deref() {
        Some(p) => {
            let root = Path::new(p);
            let (e, d, r) = detect_engine(root);
            (e, d, r, detect_anticheat(root), detect_save_dirs(root))
        }
        None => ("Не установлена".into(), "Игра не найдена на диске".into(), vec!["i32".into(), "f32".into(), "i64".into(), "f64".into()], None, vec![]),
    };

    let mut matched = Vec::new();
    let mut others = Vec::new();
    let norm_root = install_path.as_deref().map(|s| s.to_lowercase().replace('/', "\\"));
    let mut root_exes: std::collections::HashSet<String> = std::collections::HashSet::new();
    if let Some(p) = install_path.as_deref() {
        if let Ok(rd) = std::fs::read_dir(p) {
            for e in rd.flatten() {
                let low = e.file_name().to_string_lossy().to_lowercase();
                if low.ends_with(".exe") && !low.contains("crash") && !low.contains("unins") {
                    root_exes.insert(low);
                }
            }
        }
    }
    if let Ok(mut sys) = sysinfo::System::new() {
        sys.refresh_processes(sysinfo::ProcessesToUpdate::All, true);
        let me = std::process::id();
        for (pid, p) in sys.processes() {
            let pid_u = pid.as_u32();
            if pid_u == me { continue; }
            let name = p.name().to_string_lossy().to_string();
            let name_low = name.to_lowercase();
            let exe = p.exe().map(|e| e.to_string_lossy().to_string()).unwrap_or_default();
            let exe_low = exe.to_lowercase().replace('/', "\\");
            let is_helper = name_low.contains("crash")
                || name_low.contains("webview")
                || name_low.contains("vuplex")
                || name_low.contains("cef")
                || !name_low.ends_with(".exe");
            let in_root = norm_root.as_deref().map(|r| {
                let prefix = format!("{}\\", r.trim_end_matches('\\'));
                !exe_low.is_empty() && exe_low.starts_with(&prefix)
            }).unwrap_or(false);
            let by_name = exe.is_empty() && root_exes.contains(&name_low);
            let is_game = !is_helper && (in_root || by_name);
            if is_game {
                matched.push(ProcEntry { pid: pid_u, name, exe, matched_game: true });
            } else if !exe.is_empty() && !exe_low.starts_with("c:\\windows\\") && name_low.ends_with(".exe") {
                others.push(ProcEntry { pid: pid_u, name, exe, matched_game: false });
            }
        }
    }
    matched.sort_by_key(|p| {
        let low = p.name.to_lowercase();
        let shipping = low.contains("shipping") || low.contains("win64") || root_exes.contains(&low);
        let sz = std::fs::metadata(&p.exe).map(|m| m.len()).unwrap_or(0);
        (!shipping, std::cmp::Reverse(sz))
    });
    others.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    others.truncate(200);

    let game_process = matched.first().map(|p| ProcEntry {
        pid: p.pid, name: p.name.clone(), exe: p.exe.clone(), matched_game: true,
    });
    #[cfg(windows)]
    let anticheat = if anticheat.is_none() {
        let blocked = game_process.as_ref().map(|gp| match winmem::ProcHandle::open(gp.pid) {
            Ok(proc) => proc.is_alive() && !proc.can_read_memory(),
            Err(_) => true,
        }).unwrap_or(false);
        if blocked {
            Some("Защита памяти (античит / права процесса)".into())
        } else {
            None
        }
    } else {
        anticheat
    };
    let mut processes = matched;
    processes.extend(others);

    TrainerAnalysis {
        installed: info.installed,
        install_path,
        engine,
        engine_detail,
        anticheat,
        recommended_types,
        game_process,
        processes,
        save_dirs,
    }
}

#[derive(Serialize)]
pub struct AddrValue {
    pub addr: u64,
    pub hex: String,
    pub value: String,
}

#[derive(Serialize)]
pub struct ScanSummary {
    pub total: usize,
    pub shown: Vec<AddrValue>,
}

fn summarize_hits(hits: &[(u64, [u8; 8])], vt: ValType) -> ScanSummary {
    let shown = hits.iter().take(100).map(|(addr, bytes)| AddrValue {
        addr: *addr,
        hex: format!("0x{addr:X}"),
        value: vt.decode_str(bytes),
    }).collect();
    ScanSummary { total: hits.len(), shown }
}

#[tauri::command]
pub async fn lt_trainer_scan_first(pid: u32, val_type: String, value: String) -> Result<ScanSummary, String> {
    let vt = ValType::parse(&val_type)?;
    let target = vt.encode(&value)?;
    tauri::async_runtime::spawn_blocking(move || -> Result<ScanSummary, String> {
        #[cfg(windows)]
        {
            let proc = winmem::ProcHandle::open(pid)?;
            if !proc.is_alive() { return Err("Процесс уже завершён".into()); }
            let regions = proc.rw_regions();
            let had_regions = !regions.is_empty();
            let sz = vt.size();
            let step = 4usize;
            let mut hits: Vec<(u64, [u8; 8])> = Vec::new();
            let mut buf = Vec::new();
            let mut read_bytes = 0usize;
            const MAX_HITS: usize = 400_000;
            const CHUNK: usize = 8 * 1024 * 1024;
            for (base, len) in regions {
                if hits.len() >= MAX_HITS { break; }
                proc.scan_region(base, len, CHUNK, &mut buf, |slice_base, data| {
                    read_bytes += data.len();
                    let mut off = 0usize;
                    while off + sz <= data.len() {
                        if vt.matches_exact(&data[off..off + sz], &target) {
                            let mut snap = [0u8; 8];
                            snap[..sz].copy_from_slice(&data[off..off + sz]);
                            hits.push((slice_base + off as u64, snap));
                            if hits.len() >= MAX_HITS { return false; }
                        }
                        off += step;
                    }
                    true
                });
            }
            if had_regions && read_bytes == 0 {
                return Err("Доступ к памяти заблокирован (античит или права процесса: ReadProcessMemory → ACCESS_DENIED)".into());
            }
            let summary = summarize_hits(&hits, vt);
            if let Ok(mut g) = scan_state().lock() {
                *g = Some(ScanState { pid, val_type: vt, hits });
            }
            Ok(summary)
        }
        #[cfg(not(windows))]
        {
            let _ = (pid, vt, target);
            Err("Поддерживается только Windows".into())
        }
    }).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn lt_trainer_scan_next(pid: u32, mode: String, value: Option<String>) -> Result<ScanSummary, String> {
    tauri::async_runtime::spawn_blocking(move || -> Result<ScanSummary, String> {
        #[cfg(windows)]
        {
            let (vt, prev_hits) = {
                let g = scan_state().lock().map_err(|_| "Ошибка состояния сканера".to_string())?;
                let st = g.as_ref().ok_or("Сначала выполните первый скан")?;
                if st.pid != pid { return Err("Процесс изменился — начните новый скан".into()); }
                (st.val_type, st.hits.clone())
            };
            let target = if mode == "exact" {
                Some(vt.encode(value.as_deref().unwrap_or(""))?)
            } else {
                None
            };
            let proc = winmem::ProcHandle::open(pid)?;
            if !proc.is_alive() { return Err("Процесс уже завершён".into()); }
            let sz = vt.size();
            let mut next_hits = Vec::new();
            let mut raw = [0u8; 8];
            for (addr, prev) in prev_hits {
                if !proc.read(addr, &mut raw[..sz]) { continue; }
                let keep = match mode.as_str() {
                    "exact" => target.as_ref().map(|t| vt.matches_exact(&raw[..sz], t)).unwrap_or(false),
                    "increased" => vt.compare(&raw[..sz], &prev[..sz]) == Some(std::cmp::Ordering::Greater),
                    "decreased" => vt.compare(&raw[..sz], &prev[..sz]) == Some(std::cmp::Ordering::Less),
                    "changed" => raw[..sz] != prev[..sz],
                    "unchanged" => raw[..sz] == prev[..sz],
                    _ => return Err("Неизвестный режим отсева".into()),
                };
                if keep {
                    next_hits.push((addr, raw));
                }
            }
            let summary = summarize_hits(&next_hits, vt);
            if let Ok(mut g) = scan_state().lock() {
                *g = Some(ScanState { pid, val_type: vt, hits: next_hits });
            }
            Ok(summary)
        }
        #[cfg(not(windows))]
        {
            let _ = (pid, mode, value);
            Err("Поддерживается только Windows".into())
        }
    }).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn lt_trainer_read(pid: u32, addrs: Vec<u64>, val_type: String) -> Result<Vec<AddrValue>, String> {
    let vt = ValType::parse(&val_type)?;
    #[cfg(windows)]
    {
        let proc = winmem::ProcHandle::open(pid)?;
        if !proc.is_alive() { return Err("Процесс уже завершён".into()); }
        let sz = vt.size();
        let mut out = Vec::with_capacity(addrs.len().min(200));
        let mut raw = [0u8; 8];
        for addr in addrs.into_iter().take(200) {
            if proc.read(addr, &mut raw[..sz]) {
                out.push(AddrValue { addr, hex: format!("0x{addr:X}"), value: vt.decode_str(&raw[..sz]) });
            }
        }
        Ok(out)
    }
    #[cfg(not(windows))]
    {
        let _ = (pid, addrs, vt);
        Err("Поддерживается только Windows".into())
    }
}

#[tauri::command]
pub fn lt_trainer_write(pid: u32, addr: u64, val_type: String, value: String) -> Result<(), String> {
    let vt = ValType::parse(&val_type)?;
    let bytes = vt.encode(&value)?;
    #[cfg(windows)]
    {
        let proc = winmem::ProcHandle::open(pid)?;
        if !proc.is_alive() { return Err("Процесс уже завершён".into()); }
        proc.write(addr, &bytes)?;
        if let Ok(mut g) = freeze_map().lock() {
            if let Some(entry) = g.get_mut(&(pid, addr)) {
                entry.bytes = bytes;
            }
        }
        Ok(())
    }
    #[cfg(not(windows))]
    {
        let _ = (pid, addr, bytes);
        Err("Поддерживается только Windows".into())
    }
}

#[tauri::command]
pub fn lt_trainer_freeze_set(
    app: tauri::AppHandle,
    pid: u32,
    addr: u64,
    val_type: String,
    value: String,
    enabled: bool,
    mode: Option<String>,
    hotkey_slot: Option<u8>,
) -> Result<(), String> {
    if let Ok(mut h) = app_handle_store().lock() {
        *h = Some(app);
    }
    let vt = ValType::parse(&val_type)?;
    let mut g = freeze_map().lock().map_err(|_| "Ошибка блокировки".to_string())?;
    let slot = hotkey_slot.unwrap_or(0);
    let lock_mode = LockMode::parse(mode.as_deref().unwrap_or("freeze"));
    if !enabled && slot == 0 {
        g.remove(&(pid, addr));
        return Ok(());
    }
    let bytes = vt.encode(&value)?;
    g.insert((pid, addr), FreezeEntry {
        pid,
        addr,
        val_type: vt,
        mode: lock_mode,
        bytes,
        hotkey_slot: slot,
        active: enabled,
        fail_count: 0,
    });
    Ok(())
}

#[derive(Serialize)]
pub struct FreezeStatus {
    pub addr: u64,
    pub active: bool,
    pub mode: String,
    pub hotkey_slot: u8,
}

#[tauri::command]
pub fn lt_trainer_freeze_list(pid: u32) -> Vec<FreezeStatus> {
    let Ok(g) = freeze_map().lock() else { return vec![]; };
    g.values()
        .filter(|e| e.pid == pid)
        .map(|e| FreezeStatus {
            addr: e.addr,
            active: e.active,
            mode: e.mode.as_str().to_string(),
            hotkey_slot: e.hotkey_slot,
        })
        .collect()
}

#[tauri::command]
pub fn lt_trainer_freeze_clear(pid: Option<u32>) -> Result<(), String> {
    let mut g = freeze_map().lock().map_err(|_| "Ошибка блокировки".to_string())?;
    match pid {
        Some(p) => g.retain(|(kpid, _), _| *kpid != p),
        None => g.clear(),
    }
    Ok(())
}

#[derive(Clone, Serialize)]
pub struct WatchedCandidate {
    pub addr: u64,
    pub hex: String,
    pub val_type: String,
    pub value: String,
    pub prev_value: String,
    pub delta: String,
    pub changes: u32,
    pub stable_ticks: u32,
    pub category: String,
    pub confidence: u8,
    pub score: u8,
    pub mirrors: u32,
}

#[derive(Clone, Serialize)]
pub struct WatchSnapshot {
    pub running: bool,
    pub pid: u32,
    pub ticks: u32,
    pub tracked: usize,
    pub candidates: Vec<WatchedCandidate>,
}

struct CandMeta {
    val_type: ValType,
    cur: [u8; 8],
    prev: [u8; 8],
    min_val: f64,
    max_val: f64,
    changes: u32,
    inc_count: u32,
    dec_count: u32,
    deltas: [f64; 4],
    delta_len: usize,
    stable_ticks: u32,
    max_stable: u32,
    last_change_tick: u32,
    noisy: bool,
}

struct WatchRuntime {
    running: bool,
    pid: u32,
    generation: u64,
    ticks: u32,
    candidates: HashMap<u64, CandMeta>,
    blacklist: std::collections::HashSet<u64>,
}

fn watch_runtime() -> &'static Mutex<WatchRuntime> {
    static RT: OnceLock<Mutex<WatchRuntime>> = OnceLock::new();
    RT.get_or_init(|| {
        std::thread::spawn(watch_worker);
        Mutex::new(WatchRuntime {
            running: false,
            pid: 0,
            generation: 0,
            ticks: 0,
            candidates: HashMap::new(),
            blacklist: std::collections::HashSet::new(),
        })
    })
}

fn hash_page(bytes: &[u8]) -> u64 {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    let mut i = 0usize;
    while i + 8 <= bytes.len() {
        let w = u64::from_le_bytes([
            bytes[i], bytes[i + 1], bytes[i + 2], bytes[i + 3],
            bytes[i + 4], bytes[i + 5], bytes[i + 6], bytes[i + 7],
        ]);
        h = (h ^ w).wrapping_mul(0x1000_0000_01b3);
        i += 8;
    }
    h
}

fn plausible_i32(v: i32) -> bool {
    (0..=5_000_000).contains(&v)
}

fn is_bitflag_or_packed_i32(prev: i32, cur: i32) -> bool {
    if prev < 0 || cur < 0 { return false; }
    let pu = prev as u32;
    let cu = cur as u32;
    let xor = pu ^ cu;
    if xor == 0 { return false; }
    if (xor & 0xFFFF) == 0 { return true; }
    let diff = (cu as i64 - pu as i64).unsigned_abs();
    if cu == 0xFF00 || pu == 0xFF00 || diff == 0xFF00 { return true; }
    if pu >= 4 && cu >= 4 && pu.is_power_of_two() && cu.is_power_of_two() { return true; }
    if (pu == 0 && cu >= 256 && cu.is_power_of_two()) || (cu == 0 && pu >= 256 && pu.is_power_of_two()) { return true; }
    if cu >= 256 && (cu & 0xFF) == 0 && (pu == 0 || (pu & 0xFF) == 0) && cu.count_ones() <= 8 { return true; }
    false
}

fn plausible_f32(v: f32) -> bool {
    v.is_finite() && (0.0..=100_000.0).contains(&v) && (v == 0.0 || v >= 0.01)
}

fn plausible_f64(v: f64) -> bool {
    v.is_finite() && (0.0..=1_000_000.0).contains(&v) && (v == 0.0 || v >= 0.01)
}

fn decode_f64(vt: ValType, b: &[u8; 8]) -> f64 {
    match vt {
        ValType::I32 => i32::from_le_bytes([b[0], b[1], b[2], b[3]]) as f64,
        ValType::F32 => f32::from_le_bytes([b[0], b[1], b[2], b[3]]) as f64,
        ValType::F64 => f64::from_le_bytes(*b),
        ValType::I64 => i64::from_le_bytes(*b) as f64,
    }
}

fn is_timer_or_oscillation(c: &CandMeta) -> bool {
    if c.delta_len >= 3 {
        let d0 = c.deltas[0];
        let d1 = c.deltas[1];
        let d2 = c.deltas[2];
        if (d0 - d1).abs() < 0.01 && (d1 - d2).abs() < 0.01 && c.max_stable <= 1 {
            return true;
        }
        if (d0 + d1).abs() < 0.01 && (d1 + d2).abs() < 0.01 {
            return true;
        }
    }
    false
}

fn push_delta(c: &mut CandMeta, d: f64) {
    if c.delta_len < 4 {
        c.deltas[c.delta_len] = d;
        c.delta_len += 1;
    } else {
        c.deltas[0] = c.deltas[1];
        c.deltas[1] = c.deltas[2];
        c.deltas[2] = c.deltas[3];
        c.deltas[3] = d;
    }
}

fn classify_candidate(c: &CandMeta, struct_neighbors: u32, current_tick: u32, mirrors: u32) -> (String, String, u8, u8) {
    let cur = decode_f64(c.val_type, &c.cur);
    let prev = decode_f64(c.val_type, &c.prev);
    let d = cur - prev;
    let delta = match c.val_type {
        ValType::I32 | ValType::I64 => {
            let di = d.round() as i64;
            if di > 0 { format!("+{di}") } else { di.to_string() }
        }
        _ => {
            if d > 0.0 { format!("+{d:.1}") } else { format!("{d:.1}") }
        }
    };
    let cat = match c.val_type {
        ValType::I32 => {
            if c.dec_count > 0 && c.inc_count > 0 && (cur >= 50.0 || d.abs() >= 10.0) {
                "Монеты / Валюта"
            } else if d < 0.0 && d.abs() >= 5.0 && c.max_val <= 5000.0 {
                "Трата / Урон"
            } else if d > 0.0 && d.abs() >= 5.0 {
                "Очки / Награда"
            } else if c.max_val <= 99.0 && d.abs() <= 4.0 {
                "Навыки / Ходы"
            } else {
                "Ресурс / Счёт"
            }
        }
        ValType::F32 => if d < 0.0 { "Здоровье / Урон (f32)" } else { "Шкала / Сила (f32)" },
        ValType::F64 => if d < 0.0 { "Здоровье / Урон (f64)" } else { "Параметр UE5 (f64)" },
        ValType::I64 => "Ресурс (i64)",
    };

    let mut score: i32 = 14;
    let age = current_tick.saturating_sub(c.last_change_tick);
    if age <= 12 { score += 18; } else if age <= 30 { score += 8; } else { score -= 12; }
    if c.stable_ticks >= 2 && c.max_stable >= 2 { score += 14; } else if c.stable_ticks >= 1 { score += 6; }
    if (2..=12).contains(&c.changes) && c.max_stable >= 2 { score += 12; }
    if c.inc_count > 0 && c.dec_count > 0 { score += 20; }
    if (2..=4).contains(&mirrors) { score += 16; } else if mirrors > 6 { score -= 15; }
    let da = d.abs().round() as i64;
    let pow2_mult = da >= 256 && (da % 256 == 0);
    let mono_plus_one = c.dec_count == 0 && c.inc_count >= 2 && (d - 1.0).abs() < 0.01;
    let huge_unrounded = cur > 50_000.0 && (da % 100 != 0);
    let clean_step = !pow2_mult && !mono_plus_one && !huge_unrounded && (da % 5 == 0 || (d.abs() >= 1.0 && d.abs() <= 50.0));
    if clean_step { score += 8; }
    if (1.0..=20_000.0).contains(&cur) { score += 8; }
    if (1..=4).contains(&struct_neighbors) { score += 6; }
    if mono_plus_one { score -= 42; }
    if huge_unrounded { score -= 42; }
    let score = score.clamp(15, 96) as u8;
    let conf = if score >= 80 { 3 } else if score >= 55 { 2 } else { 1 };
    (cat.into(), delta, conf, score)
}

fn watch_worker() {
    #[cfg(windows)]
    let mut local_gen: u64 = 0;
    #[cfg(windows)]
    let mut page_hashes: HashMap<u64, u64> = HashMap::new();
    #[cfg(windows)]
    let mut hot_pages: HashMap<u64, Vec<u8>> = HashMap::new();
    #[cfg(windows)]
    let mut hot_order: std::collections::VecDeque<u64> = std::collections::VecDeque::new();
    #[cfg(windows)]
    let mut noisy_pages: std::collections::HashSet<u64> = std::collections::HashSet::new();
    loop {
        std::thread::sleep(std::time::Duration::from_millis(1400));
        let (pid, generation) = {
            let Ok(g) = watch_runtime().lock() else { continue };
            if !g.running || g.pid == 0 {
                #[cfg(windows)]
                if !page_hashes.is_empty() || !hot_pages.is_empty() {
                    page_hashes.clear();
                    hot_pages.clear();
                    hot_order.clear();
                    noisy_pages.clear();
                }
                continue;
            }
            (g.pid, g.generation)
        };
        #[cfg(windows)]
        {
            if local_gen != generation {
                local_gen = generation;
                page_hashes.clear();
                hot_pages.clear();
                hot_order.clear();
                noisy_pages.clear();
            }
            let Ok(proc) = winmem::ProcHandle::open(pid) else {
                if let Ok(mut g) = watch_runtime().lock() {
                    g.running = false;
                    g.candidates.clear();
                }
                page_hashes.clear();
                hot_pages.clear();
                hot_order.clear();
                noisy_pages.clear();
                continue;
            };
            if !proc.is_alive() {
                if let Ok(mut g) = watch_runtime().lock() {
                    g.running = false;
                    g.candidates.clear();
                }
                page_hashes.clear();
                hot_pages.clear();
                hot_order.clear();
                noisy_pages.clear();
                continue;
            }
            let regions = proc.rw_regions();
            let mut changed_pages: Vec<(u64, Vec<u8>)> = Vec::new();
            let mut total_bytes = 0usize;
            const MAX_TOTAL: usize = 4096 * 1024 * 1024;
            let mut scratch = Vec::new();
            let has_baseline = !page_hashes.is_empty();

            const CHUNK: usize = 8 * 1024 * 1024;
            for (base, len) in regions {
                if total_bytes >= MAX_TOTAL { break; }
                let allowed_len = len.min(MAX_TOTAL - total_bytes);
                proc.scan_region(base, allowed_len, CHUNK, &mut scratch, |slice_base, data| {
                    total_bytes += data.len();
                    let mut page_off = 0usize;
                    while page_off < data.len() {
                        let page_end = (page_off + 4096).min(data.len());
                        let page_addr = slice_base + page_off as u64;
                        if !noisy_pages.contains(&page_addr) {
                            let slice = &data[page_off..page_end];
                            let h = hash_page(slice);
                            if !has_baseline {
                                page_hashes.insert(page_addr, h);
                            } else if let Some(&old_h) = page_hashes.get(&page_addr) {
                                if old_h != h {
                                    page_hashes.insert(page_addr, h);
                                    if changed_pages.len() < 1200 {
                                        changed_pages.push((page_addr, slice.to_vec()));
                                    }
                                }
                            } else {
                                page_hashes.insert(page_addr, h);
                            }
                        }
                        page_off = page_end;
                    }
                    total_bytes < MAX_TOTAL
                });
            }

            let Ok(mut rt) = watch_runtime().lock() else { continue };
            if !rt.running || rt.pid != pid || rt.generation != generation { continue; }
            rt.ticks = rt.ticks.saturating_add(1);
            let tick = rt.ticks;

            let mut newly_noisy = Vec::new();
            for (&addr, c) in rt.candidates.iter_mut() {
                let sz = c.val_type.size();
                let mut raw = [0u8; 8];
                if !proc.read(addr, &mut raw[..sz]) {
                    c.noisy = true;
                    newly_noisy.push(addr);
                    continue;
                }
                if raw[..sz] != c.cur[..sz] {
                    let old_v = decode_f64(c.val_type, &c.cur);
                    let new_v = decode_f64(c.val_type, &raw);
                    let diff = new_v - old_v;
                    let valid = match c.val_type {
                        ValType::I32 => plausible_i32(new_v as i32) && diff.abs() <= 500_000.0 && !is_bitflag_or_packed_i32(old_v as i32, new_v as i32),
                        ValType::I64 => new_v >= 0.0 && new_v <= 1e12 && diff.abs() <= 5_000_000.0,
                        ValType::F32 => plausible_f32(new_v as f32) && diff.abs() >= 0.5 && diff.abs() <= 50_000.0,
                        ValType::F64 => plausible_f64(new_v) && diff.abs() >= 0.5 && diff.abs() <= 100_000.0,
                    };
                    push_delta(c, diff);
                    if !valid || (c.changes >= 4 && c.max_stable == 0) || c.changes > 16 || is_timer_or_oscillation(c) {
                        c.noisy = true;
                        newly_noisy.push(addr);
                    } else {
                        if diff > 0.0 { c.inc_count += 1; } else if diff < 0.0 { c.dec_count += 1; }
                        if new_v < c.min_val { c.min_val = new_v; }
                        if new_v > c.max_val { c.max_val = new_v; }
                        c.prev = c.cur;
                        c.cur = raw;
                        c.changes += 1;
                        c.stable_ticks = 0;
                        c.last_change_tick = tick;
                    }
                } else {
                    c.stable_ticks = c.stable_ticks.saturating_add(1);
                    if c.stable_ticks > c.max_stable {
                        c.max_stable = c.stable_ticks;
                    }
                }
            }
            for addr in newly_noisy {
                rt.candidates.remove(&addr);
                if rt.blacklist.len() < 160_000 {
                    rt.blacklist.insert(addr);
                }
            }

            for (page_addr, new_buf) in changed_pages {
                if let Some(old_buf) = hot_pages.get(&page_addr).cloned() {
                    let len = old_buf.len().min(new_buf.len());
                    let mut page_changes = 0usize;
                    let mut p = 0usize;
                    while p + 4 <= len {
                        if old_buf[p..p + 4] != new_buf[p..p + 4] {
                            page_changes += 1;
                            if page_changes > 24 { break; }
                        }
                        p += 4;
                    }
                    if page_changes > 24 {
                        hot_pages.remove(&page_addr);
                        if noisy_pages.len() < 200_000 {
                            noisy_pages.insert(page_addr);
                        }
                        continue;
                    }
                    if page_changes > 0 && rt.candidates.len() < 15_000 {
                        let mut off = 0usize;
                        while off + 4 <= len {
                            if old_buf[off..off + 4] != new_buf[off..off + 4] {
                                let addr = page_addr + off as u64;
                                if !rt.blacklist.contains(&addr) && !rt.candidates.contains_key(&addr) {
                                    let mut ob = [0u8; 8];
                                    let mut nb = [0u8; 8];
                                    ob[..4].copy_from_slice(&old_buf[off..off + 4]);
                                    nb[..4].copy_from_slice(&new_buf[off..off + 4]);
                                    let oi = i32::from_le_bytes([ob[0], ob[1], ob[2], ob[3]]);
                                    let ni = i32::from_le_bytes([nb[0], nb[1], nb[2], nb[3]]);
                                    let diff_i = (ni as i64 - oi as i64).abs();
                                    let mut inserted = false;
                                    if plausible_i32(oi) && plausible_i32(ni) && diff_i >= 1 && diff_i <= 100_000 && !(oi == 0 && ni == 1) && !is_bitflag_or_packed_i32(oi, ni) {
                                        let d = (ni as f64) - (oi as f64);
                                        rt.candidates.insert(addr, CandMeta {
                                            val_type: ValType::I32,
                                            cur: nb,
                                            prev: ob,
                                            min_val: (oi.min(ni)) as f64,
                                            max_val: (oi.max(ni)) as f64,
                                            changes: 1,
                                            inc_count: u32::from(ni > oi),
                                            dec_count: u32::from(ni < oi),
                                            deltas: [d, 0.0, 0.0, 0.0],
                                            delta_len: 1,
                                            stable_ticks: 0,
                                            max_stable: 0,
                                            last_change_tick: tick,
                                            noisy: false,
                                        });
                                        inserted = true;
                                    } else {
                                        let of = f32::from_le_bytes([ob[0], ob[1], ob[2], ob[3]]);
                                        let nf = f32::from_le_bytes([nb[0], nb[1], nb[2], nb[3]]);
                                        if plausible_f32(of) && plausible_f32(nf) && (nf - of).abs() >= 1.0 && (nf - of).abs() <= 10_000.0 {
                                            let d = (nf - of) as f64;
                                            rt.candidates.insert(addr, CandMeta {
                                                val_type: ValType::F32,
                                                cur: nb,
                                                prev: ob,
                                                min_val: (of.min(nf)) as f64,
                                                max_val: (of.max(nf)) as f64,
                                                changes: 1,
                                                inc_count: u32::from(nf > of),
                                                dec_count: u32::from(nf < of),
                                                deltas: [d, 0.0, 0.0, 0.0],
                                                delta_len: 1,
                                                stable_ticks: 0,
                                                max_stable: 0,
                                                last_change_tick: tick,
                                                noisy: false,
                                            });
                                            inserted = true;
                                        }
                                    }
                                    if !inserted && (off % 8 == 0) && off + 8 <= len {
                                        ob.copy_from_slice(&old_buf[off..off + 8]);
                                        nb.copy_from_slice(&new_buf[off..off + 8]);
                                        let od = f64::from_le_bytes(ob);
                                        let nd = f64::from_le_bytes(nb);
                                        if plausible_f64(od) && plausible_f64(nd) && (nd - od).abs() >= 1.0 && (nd - od).abs() <= 50_000.0 {
                                            rt.candidates.insert(addr, CandMeta {
                                                val_type: ValType::F64,
                                                cur: nb,
                                                prev: ob,
                                                min_val: od.min(nd),
                                                max_val: od.max(nd),
                                                changes: 1,
                                                inc_count: u32::from(nd > od),
                                                dec_count: u32::from(nd < od),
                                                deltas: [nd - od, 0.0, 0.0, 0.0],
                                                delta_len: 1,
                                                stable_ticks: 0,
                                                max_stable: 0,
                                                last_change_tick: tick,
                                                noisy: false,
                                            });
                                        }
                                    }
                                    if rt.candidates.len() >= 15_000 { break; }
                                }
                            }
                            off += 4;
                        }
                    }
                    hot_pages.insert(page_addr, new_buf);
                } else {
                    while hot_pages.len() >= 4096 {
                        if let Some(evicted) = hot_order.pop_front() {
                            hot_pages.remove(&evicted);
                        } else {
                            break;
                        }
                    }
                    hot_pages.insert(page_addr, new_buf);
                    hot_order.push_back(page_addr);
                }
            }
        }
        #[cfg(not(windows))]
        {
            let _ = (pid, generation);
        }
    }
}

#[tauri::command]
pub fn lt_trainer_watch_start(pid: u32) -> Result<(), String> {
    if pid == 0 { return Err("Выберите процесс игры".into()); }
    let mut rt = watch_runtime().lock().map_err(|_| "Ошибка наблюдателя".to_string())?;
    rt.running = true;
    rt.pid = pid;
    rt.generation = rt.generation.wrapping_add(1);
    rt.ticks = 0;
    rt.candidates.clear();
    rt.blacklist.clear();
    Ok(())
}

#[tauri::command]
pub fn lt_trainer_watch_stop() -> Result<(), String> {
    let mut rt = watch_runtime().lock().map_err(|_| "Ошибка наблюдателя".to_string())?;
    rt.running = false;
    rt.generation = rt.generation.wrapping_add(1);
    Ok(())
}

#[tauri::command]
pub fn lt_trainer_watch_status() -> WatchSnapshot {
    let Ok(rt) = watch_runtime().lock() else {
        return WatchSnapshot { running: false, pid: 0, ticks: 0, tracked: 0, candidates: vec![] };
    };
    let mut active_addrs: Vec<u64> = rt.candidates.iter()
        .filter(|(_, c)| {
            if c.noisy || c.stable_ticks < 2 { return false; }
            if rt.ticks.saturating_sub(c.last_change_tick) > 90 { return false; }
            let cur = decode_f64(c.val_type, &c.cur);
            let prev = decode_f64(c.val_type, &c.prev);
            if cur == 0.0 || (cur == 1.0 && prev == 0.0) || (cur == 0.0 && prev == 1.0) { return false; }
            if c.val_type == ValType::I32 && is_bitflag_or_packed_i32(prev as i32, cur as i32) { return false; }
            true
        })
        .map(|(&a, _)| a)
        .collect();
    active_addrs.sort_unstable();
    let mut grouped: HashMap<(u8, [u8; 8], [u8; 8], u32), Vec<u64>> = HashMap::new();
    for &addr in &active_addrs {
        let Some(c) = rt.candidates.get(&addr) else { continue };
        let vt_code: u8 = match c.val_type { ValType::I32 => 1, ValType::F32 => 2, ValType::F64 => 3, ValType::I64 => 4 };
        grouped.entry((vt_code, c.cur, c.prev, c.changes)).or_default().push(addr);
    }
    let mut list: Vec<(u8, u32, u32, WatchedCandidate)> = Vec::new();
    for addrs in grouped.into_values() {
        let mirrors = addrs.len() as u32;
        let mut best: Option<(u8, u32, u32, WatchedCandidate)> = None;
        for &addr in &addrs {
            let Some(c) = rt.candidates.get(&addr) else { continue };
            let lo = active_addrs.partition_point(|&x| x < addr.saturating_sub(0x200));
            let hi = active_addrs.partition_point(|&x| x <= addr.saturating_add(0x200));
            let neighbors = hi.saturating_sub(lo).saturating_sub(1) as u32;
            let (_cat, delta, confidence, score) = classify_candidate(c, neighbors, rt.ticks, mirrors);
            if score < 40 { continue; }
            let vt_str = match c.val_type { ValType::I32 => "i32", ValType::F32 => "f32", ValType::F64 => "f64", ValType::I64 => "i64" };
            let cand = WatchedCandidate {
                addr,
                hex: format!("0x{addr:X}"),
                val_type: vt_str.into(),
                value: c.val_type.decode_str(&c.cur),
                prev_value: c.val_type.decode_str(&c.prev),
                delta,
                changes: c.changes,
                stable_ticks: c.stable_ticks,
                category: vt_str.to_uppercase(),
                confidence,
                score,
                mirrors,
            };
            if best.as_ref().map(|b| score > b.0).unwrap_or(true) {
                best = Some((score, c.last_change_tick, c.changes, cand));
            }
        }
        if let Some(b) = best {
            list.push(b);
        }
    }
    list.sort_by(|a, b| b.0.cmp(&a.0).then(b.1.cmp(&a.1)).then(b.2.cmp(&a.2)));
    let candidates = list.into_iter().take(25).map(|x| x.3).collect();
    WatchSnapshot {
        running: rt.running,
        pid: rt.pid,
        ticks: rt.ticks,
        tracked: rt.candidates.len(),
        candidates,
    }
}

#[derive(Clone)]
struct SmartCand {
    addr: u64,
    vt: ValType,
    prev_val: f64,
    cur_val: f64,
    stable_ticks: u8,
    changes: u8,
    consecutive_churn: u8,
}

struct SmartTrackState {
    pid: u32,
    epoch: u64,
    truncated: bool,
    initial_str: String,
    initial_val: f64,
    pruned_noise: usize,
    cands: Vec<SmartCand>,
}

fn smart_track() -> &'static Mutex<Option<SmartTrackState>> {
    static ST: OnceLock<Mutex<Option<SmartTrackState>>> = OnceLock::new();
    ST.get_or_init(|| Mutex::new(None))
}

#[derive(Serialize)]
pub struct SmartHit {
    pub addr: u64,
    pub hex: String,
    pub val_type: String,
    pub prev_value: String,
    pub value: String,
    pub delta: String,
    pub mirrors: u32,
    pub mirror_addrs: Vec<u64>,
    pub changes: u8,
    pub confidence: u8,
}

#[derive(Serialize)]
pub struct SmartStartResult {
    pub count: usize,
    pub pruned_noise: usize,
    pub truncated: bool,
}

#[derive(Serialize)]
pub struct SmartTrackPoll {
    pub active: bool,
    pub phase: String,
    pub warmup_done: u8,
    pub warmup_total: u8,
    pub total_candidates: usize,
    pub pruned_noise: usize,
    pub truncated: bool,
    pub initial_value: String,
    pub changed: Vec<SmartHit>,
}

fn vt_str(vt: ValType) -> &'static str {
    match vt {
        ValType::I32 => "i32",
        ValType::I64 => "i64",
        ValType::F32 => "f32",
        ValType::F64 => "f64",
    }
}

fn fmt_val(vt: ValType, v: f64) -> String {
    match vt {
        ValType::I32 | ValType::I64 => (v.round() as i64).to_string(),
        ValType::F32 | ValType::F64 => {
            if v.is_finite() {
                format!("{v:.3}").trim_end_matches('0').trim_end_matches('.').to_string()
            } else {
                "NaN".into()
            }
        }
    }
}

fn fmt_delta(vt: ValType, diff: f64) -> String {
    match vt {
        ValType::I32 | ValType::I64 => {
            let di = diff.round() as i64;
            if di > 0 { format!("+{di}") } else { di.to_string() }
        }
        ValType::F32 | ValType::F64 => {
            if diff > 0.0 { format!("+{diff:.1}") } else { format!("{diff:.1}") }
        }
    }
}

fn is_plausible_smart(vt: ValType, v: f64) -> bool {
    match vt {
        ValType::I32 => v >= -2_000_000_000.0 && v <= 2_000_000_000.0 && (v.fract().abs() < 0.001),
        ValType::I64 => v >= -1e15 && v <= 1e15,
        ValType::F32 => v.is_finite() && v.abs() <= 1e9,
        ValType::F64 => v.is_finite() && v.abs() <= 1e12,
    }
}

fn build_smart_hits(cands: &[SmartCand], total_candidates: usize, min_stable: u8) -> Vec<SmartHit> {
    let mut by_key: HashMap<(String, String, String, u8), SmartHit> = HashMap::new();
    for c in cands {
        if c.changes == 0 || c.stable_ticks < min_stable { continue; }
        let vt_s = vt_str(c.vt).to_string();
        let prev_s = fmt_val(c.vt, c.prev_val);
        let cur_s = fmt_val(c.vt, c.cur_val);
        let diff = c.cur_val - c.prev_val;
        let key = (vt_s.clone(), prev_s.clone(), cur_s.clone(), c.changes);
        if let Some(hit) = by_key.get_mut(&key) {
            hit.mirrors += 1;
            if hit.mirror_addrs.len() < 8 {
                hit.mirror_addrs.push(c.addr);
            }
        } else {
            by_key.insert(key, SmartHit {
                addr: c.addr,
                hex: format!("0x{:X}", c.addr),
                val_type: vt_s,
                prev_value: prev_s,
                value: cur_s,
                delta: fmt_delta(c.vt, diff),
                mirrors: 1,
                mirror_addrs: vec![c.addr],
                changes: c.changes,
                confidence: 65,
            });
        }
    }
    let group_count = by_key.len();
    let mut changed: Vec<SmartHit> = by_key.into_values().collect();
    for h in &mut changed {
        h.confidence = if h.mirrors > 4 {
            50
        } else if h.changes >= 2 && total_candidates <= 4 {
            99
        } else if group_count == 1 && total_candidates <= 4 {
            98
        } else if group_count == 1 && total_candidates <= 2000 && h.mirrors <= 4 {
            96
        } else if h.changes >= 2 && h.mirrors <= 4 {
            92
        } else if (2..=4).contains(&h.mirrors) && group_count <= 3 {
            86
        } else {
            65
        };
    }
    changed.sort_by(|a, b| {
        b.confidence.cmp(&a.confidence)
            .then(b.changes.cmp(&a.changes))
            .then(b.mirrors.cmp(&a.mirrors))
            .then(a.addr.cmp(&b.addr))
    });
    changed.truncate(20);
    changed
}

#[tauri::command]
pub async fn lt_trainer_smart_track_start(pid: u32, val_type: String, value: String) -> Result<SmartStartResult, String> {
    let init_str = value.trim().replace(',', ".");
    let parsed_f64: f64 = init_str.parse().map_err(|_| "Введите корректное число".to_string())?;
    if !parsed_f64.is_finite() {
        return Err("Недопустимое число".into());
    }
    let is_auto = val_type.eq_ignore_ascii_case("auto");
    let single_vt = if is_auto { None } else { Some(ValType::parse(&val_type)?) };
    let is_int = parsed_f64.fract().abs() < 1e-6 && parsed_f64 >= i32::MIN as f64 && parsed_f64 <= i32::MAX as f64;
    let is_i64 = parsed_f64.fract().abs() < 1e-6 && parsed_f64 >= i64::MIN as f64 && parsed_f64 <= i64::MAX as f64;
    let target_i32 = if is_int { Some((parsed_f64.round() as i32).to_le_bytes()) } else { None };
    let target_i64 = if is_i64 { Some((parsed_f64.round() as i64).to_le_bytes()) } else { None };
    let target_f32 = (parsed_f64 as f32).to_le_bytes();
    let target_f64 = parsed_f64.to_le_bytes();
    let single_bytes = match single_vt {
        Some(vt) => Some(vt.encode(&init_str)?),
        None => None,
    };

    tauri::async_runtime::spawn_blocking(move || -> Result<SmartStartResult, String> {
        #[cfg(windows)]
        {
            let proc = winmem::ProcHandle::open(pid)?;
            if !proc.is_alive() { return Err("Процесс уже завершён".into()); }
            let regions = proc.rw_regions();
            let had_regions = !regions.is_empty();
            let mut cands: Vec<SmartCand> = Vec::new();
            let mut buf = Vec::new();
            let mut read_bytes = 0usize;
            let mut truncated = false;
            const MAX_ADDRS: usize = 1_200_000;
            const CHUNK: usize = 8 * 1024 * 1024;

            for (base, len) in regions {
                if cands.len() >= MAX_ADDRS { truncated = true; break; }
                proc.scan_region(base, len, CHUNK, &mut buf, |chunk_base, data| {
                    read_bytes += data.len();
                    if let (Some(vt), Some(ref target)) = (single_vt, &single_bytes) {
                        let sz = vt.size();
                        let mut off = 0usize;
                        while off + sz <= data.len() {
                            if vt.matches_exact(&data[off..off + sz], target) {
                                cands.push(SmartCand {
                                    addr: chunk_base + off as u64,
                                    vt,
                                    prev_val: parsed_f64,
                                    cur_val: parsed_f64,
                                    stable_ticks: 0,
                                    changes: 0,
                                    consecutive_churn: 0,
                                });
                                if cands.len() >= MAX_ADDRS { truncated = true; return false; }
                            }
                            off += 4;
                        }
                    } else {
                        let mut off = 0usize;
                        while off + 4 <= data.len() {
                            let slice4 = &data[off..off + 4];
                            let abs_addr = chunk_base + off as u64;
                            if let Some(ref ti) = target_i32 {
                                if slice4 == ti.as_slice() {
                                    cands.push(SmartCand {
                                        addr: abs_addr,
                                        vt: ValType::I32,
                                        prev_val: parsed_f64,
                                        cur_val: parsed_f64,
                                        stable_ticks: 0,
                                        changes: 0,
                                        consecutive_churn: 0,
                                    });
                                    if cands.len() >= MAX_ADDRS { truncated = true; return false; }
                                }
                            }
                            if let Some(ref ti64) = target_i64 {
                                if (abs_addr % 8 == 0) && off + 8 <= data.len() && &data[off..off + 8] == ti64.as_slice() {
                                    cands.push(SmartCand {
                                        addr: abs_addr,
                                        vt: ValType::I64,
                                        prev_val: parsed_f64,
                                        cur_val: parsed_f64,
                                        stable_ticks: 0,
                                        changes: 0,
                                        consecutive_churn: 0,
                                    });
                                    if cands.len() >= MAX_ADDRS { truncated = true; return false; }
                                }
                            }
                            if ValType::F32.matches_exact(slice4, &target_f32) {
                                cands.push(SmartCand {
                                    addr: abs_addr,
                                    vt: ValType::F32,
                                    prev_val: parsed_f64,
                                    cur_val: parsed_f64,
                                    stable_ticks: 0,
                                    changes: 0,
                                    consecutive_churn: 0,
                                });
                                if cands.len() >= MAX_ADDRS { truncated = true; return false; }
                            }
                            if (abs_addr % 8 == 0) && off + 8 <= data.len() && ValType::F64.matches_exact(&data[off..off + 8], &target_f64) {
                                cands.push(SmartCand {
                                    addr: abs_addr,
                                    vt: ValType::F64,
                                    prev_val: parsed_f64,
                                    cur_val: parsed_f64,
                                    stable_ticks: 0,
                                    changes: 0,
                                    consecutive_churn: 0,
                                });
                                if cands.len() >= MAX_ADDRS { truncated = true; return false; }
                            }
                            off += 4;
                        }
                    }
                    true
                });
            }

            if had_regions && read_bytes == 0 {
                return Err("Доступ к памяти заблокирован (античит или права процесса: ReadProcessMemory → ACCESS_DENIED)".into());
            }

            let mut pruned_noise = 0usize;
            if cands.len() <= 120_000 && !cands.is_empty() {
                std::thread::sleep(std::time::Duration::from_millis(260));
                let mut raw = [0u8; 8];
                let before = cands.len();
                cands.retain(|c| {
                    let sz = c.vt.size();
                    if !proc.read(c.addr, &mut raw[..sz]) { return false; }
                    let nv = decode_f64(c.vt, &raw);
                    nv.is_finite() && (nv - parsed_f64).abs() < 0.05
                });
                pruned_noise = before.saturating_sub(cands.len());
            }

            let count = cands.len();
            if let Ok(mut g) = smart_track().lock() {
                *g = Some(SmartTrackState {
                    pid,
                    epoch: 1,
                    truncated,
                    initial_str: init_str,
                    initial_val: parsed_f64,
                    pruned_noise,
                    cands,
                });
            }
            Ok(SmartStartResult { count, pruned_noise, truncated })
        }
        #[cfg(not(windows))]
        {
            let _ = (pid, single_vt, single_bytes, target_i32, target_i64, target_f32, target_f64, init_str, parsed_f64);
            Err("Поддерживается только Windows".into())
        }
    }).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn lt_trainer_smart_track_stop() -> Result<(), String> {
    if let Ok(mut g) = smart_track().lock() { *g = None; }
    Ok(())
}

#[tauri::command]
pub async fn lt_trainer_smart_track_poll(pid: u32) -> Result<SmartTrackPoll, String> {
    tauri::async_runtime::spawn_blocking(move || -> Result<SmartTrackPoll, String> {
        let taken = {
            let g = smart_track().lock().map_err(|_| "Ошибка трекера".to_string())?;
            let Some(st) = g.as_ref() else {
                return Ok(SmartTrackPoll {
                    active: false, phase: "idle".into(), warmup_done: 0, warmup_total: 2,
                    total_candidates: 0, pruned_noise: 0, truncated: false, initial_value: String::new(), changed: vec![],
                });
            };
            if st.pid != pid {
                return Ok(SmartTrackPoll {
                    active: false, phase: "idle".into(), warmup_done: 0, warmup_total: 2,
                    total_candidates: 0, pruned_noise: 0, truncated: false, initial_value: String::new(), changed: vec![],
                });
            }
            (st.epoch, st.truncated, st.initial_str.clone(), st.initial_val, st.pruned_noise, st.cands.clone())
        };
        let (epoch, truncated, init_str, init_val, mut pruned_noise, mut cands) = taken;
        #[cfg(windows)]
        {
            if cands.len() > 120_000 {
                return Ok(SmartTrackPoll {
                    active: true,
                    phase: "refine_needed".into(),
                    warmup_done: 2,
                    warmup_total: 2,
                    total_candidates: cands.len(),
                    pruned_noise,
                    truncated,
                    initial_value: init_str,
                    changed: vec![],
                });
            }
            let proc = winmem::ProcHandle::open(pid)?;
            if !proc.is_alive() {
                let _ = lt_trainer_smart_track_stop();
                return Err("Процесс игры завершён".into());
            }
            let _ = init_val;
            const WARMUP_TOTAL: u8 = 2;
            let mut raw = [0u8; 8];
            let mut next_cands = Vec::with_capacity(cands.len());

            for mut c in cands.drain(..) {
                let sz = c.vt.size();
                if !proc.read(c.addr, &mut raw[..sz]) {
                    pruned_noise += 1;
                    continue;
                }
                let nv = decode_f64(c.vt, &raw);
                if !nv.is_finite() {
                    pruned_noise += 1;
                    continue;
                }
                if (nv - c.cur_val).abs() < 0.05 {
                    c.consecutive_churn = 0;
                    if c.changes > 0 {
                        c.stable_ticks = c.stable_ticks.saturating_add(1);
                    }
                    next_cands.push(c);
                } else {
                    if c.stable_ticks == 0 {
                        c.consecutive_churn = c.consecutive_churn.saturating_add(1);
                    } else {
                        c.consecutive_churn = 1;
                    }
                    let diff = nv - c.cur_val;
                    if c.consecutive_churn >= 6 || !is_plausible_smart(c.vt, nv) || diff.abs() > 500_000.0 {
                        pruned_noise += 1;
                        continue;
                    }
                    if c.changes == 0 {
                        c.prev_val = c.cur_val;
                    } else if c.stable_ticks >= 2 {
                        c.prev_val = c.cur_val;
                    }
                    c.cur_val = nv;
                    c.changes = c.changes.saturating_add(1);
                    c.stable_ticks = 0;
                    next_cands.push(c);
                }
            }

            let total_candidates = next_cands.len();
            let changed = build_smart_hits(&next_cands, total_candidates, 2);
            let phase = "ready";

            if let Ok(mut g) = smart_track().lock() {
                if let Some(st) = g.as_mut() {
                    if st.pid == pid && st.epoch == epoch {
                        st.pruned_noise = pruned_noise;
                        st.cands = next_cands;
                    }
                }
            }

            Ok(SmartTrackPoll {
                active: true,
                phase: phase.into(),
                warmup_done: WARMUP_TOTAL,
                warmup_total: WARMUP_TOTAL,
                total_candidates,
                pruned_noise,
                truncated,
                initial_value: init_str,
                changed,
            })
        }
        #[cfg(not(windows))]
        {
            let _ = (epoch, truncated, init_str, init_val, pruned_noise, cands);
            Err("Поддерживается только Windows".into())
        }
    }).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn lt_trainer_smart_track_refine(pid: u32, value: Option<String>, mode: Option<String>) -> Result<SmartTrackPoll, String> {
    let refine_mode = mode.unwrap_or_else(|| "exact".into()).to_ascii_lowercase();
    let target_v: Option<f64> = if refine_mode == "exact" {
        let val_str = value.unwrap_or_default().trim().replace(',', ".");
        let parsed: f64 = val_str.parse().map_err(|_| "Введите корректное новое число".to_string())?;
        if !parsed.is_finite() {
            return Err("Недопустимое число".into());
        }
        Some(parsed)
    } else {
        None
    };
    tauri::async_runtime::spawn_blocking(move || -> Result<SmartTrackPoll, String> {
        let taken = {
            let g = smart_track().lock().map_err(|_| "Ошибка трекера".to_string())?;
            let Some(st) = g.as_ref() else {
                return Err("Сначала запустите умный поиск".into());
            };
            if st.pid != pid {
                return Err("Процесс изменился".into());
            }
            (st.truncated, st.initial_str.clone(), st.initial_val, st.pruned_noise, st.cands.clone())
        };
        let (truncated, init_str, init_val, mut pruned_noise, cands) = taken;
        #[cfg(windows)]
        {
            let proc = winmem::ProcHandle::open(pid)?;
            if !proc.is_alive() {
                let _ = lt_trainer_smart_track_stop();
                return Err("Процесс игры завершён".into());
            }
            let prev_total = cands.len();
            let mut raw = [0u8; 8];
            let mut matched = Vec::new();
            for mut c in cands {
                let sz = c.vt.size();
                if !proc.read(c.addr, &mut raw[..sz]) {
                    pruned_noise += 1;
                    continue;
                }
                let nv = decode_f64(c.vt, &raw);
                if !nv.is_finite() {
                    pruned_noise += 1;
                    continue;
                }
                let ok = match refine_mode.as_str() {
                    "exact" => target_v.map(|tv| match c.vt {
                        ValType::I32 | ValType::I64 => tv.fract().abs() < 1e-6 && (nv.round() as i64) == (tv.round() as i64),
                        ValType::F32 | ValType::F64 => (nv - tv).abs() < 0.05,
                    }).unwrap_or(false),
                    "increased" => is_plausible_smart(c.vt, nv) && nv > c.cur_val + 0.05 && (nv - c.cur_val) <= 500_000.0,
                    "decreased" => is_plausible_smart(c.vt, nv) && nv < c.cur_val - 0.05 && (c.cur_val - nv) <= 500_000.0,
                    "changed" => is_plausible_smart(c.vt, nv) && (nv - c.cur_val).abs() >= 0.05 && (nv - c.cur_val).abs() <= 500_000.0,
                    _ => false,
                };
                if ok {
                    c.prev_val = if (c.cur_val - nv).abs() >= 0.05 { c.cur_val } else { init_val };
                    c.cur_val = nv;
                    c.changes = c.changes.max(1).saturating_add(1);
                    c.stable_ticks = 2;
                    c.consecutive_churn = 0;
                    matched.push(c);
                } else {
                    pruned_noise += 1;
                }
            }
            let total_candidates = if matched.is_empty() { prev_total } else { matched.len() };
            let changed = build_smart_hits(&matched, total_candidates, 1);
            if let Ok(mut g) = smart_track().lock() {
                if let Some(st) = g.as_mut() {
                    if st.pid == pid && !matched.is_empty() {
                        st.epoch = st.epoch.wrapping_add(1);
                        st.pruned_noise = pruned_noise;
                        st.cands = matched;
                    }
                }
            }
            Ok(SmartTrackPoll {
                active: true,
                phase: if total_candidates > 120_000 { "refine_needed".into() } else { "ready".into() },
                warmup_done: 2,
                warmup_total: 2,
                total_candidates,
                pruned_noise,
                truncated,
                initial_value: init_str,
                changed,
            })
        }
        #[cfg(not(windows))]
        {
            let _ = (truncated, init_str, init_val, pruned_noise, cands, target_v, refine_mode);
            Err("Поддерживается только Windows".into())
        }
    }).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn lt_trainer_detect_mirrors(_pid: u32, addr: u64, _val_type: String) -> Vec<u64> {
    vec![addr]
}

#[derive(Clone, Serialize)]
pub struct GameTerm {
    pub label: String,
    pub mode: String,
    pub desc: String,
    pub hits: u32,
}

struct TermRule {
    label: &'static str,
    mode: &'static str,
    desc: &'static str,
    needles: &'static [&'static str],
}

const GAME_TERM_RULES: &[TermRule] = &[
    TermRule { label: "Монеты", mode: "no_decrease", desc: "Монеты не уменьшаются при тратах и покупках", needles: &["монет", "coins", "coin"] },
    TermRule { label: "Золото", mode: "no_decrease", desc: "Золото не тратится при покупках", needles: &["золот", "gold"] },
    TermRule { label: "Деньги", mode: "no_decrease", desc: "Деньги не уменьшаются при тратах", needles: &["деньг", "денег", "money", "cash"] },
    TermRule { label: "Кредиты", mode: "no_decrease", desc: "Кредиты не расходуются", needles: &["кредит", "credits"] },
    TermRule { label: "Фишки", mode: "no_decrease", desc: "Фишки не тратятся при ставках", needles: &["фишк", "chips"] },
    TermRule { label: "Души", mode: "no_decrease", desc: "Души не уменьшаются при тратах", needles: &["душ", "souls"] },
    TermRule { label: "Кристаллы", mode: "no_decrease", desc: "Кристаллы / самоцветы не тратятся", needles: &["кристал", "crystals", "gems"] },
    TermRule { label: "Замена (цена)", mode: "freeze", desc: "Фиксирует цену замены (можно поставить 0)", needles: &["замен", "reroll"] },
    TermRule { label: "Базовые очки", mode: "x2", desc: "Увеличивает или умножает базовые очки", needles: &["базовые очки", "base score"] },
    TermRule { label: "Очки", mode: "x2", desc: "Умножает получаемые очки (×2 / ×5 / ×10)", needles: &["очки", "очков", "score", "points"] },
    TermRule { label: "Бонус", mode: "x2", desc: "Усиливает бонусную награду", needles: &["бонус", "bonus"] },
    TermRule { label: "Трюки", mode: "no_decrease", desc: "Трюки / способности не расходуются", needles: &["трюк", "trick"] },
    TermRule { label: "Напиток", mode: "no_decrease", desc: "Бонус или запас напитка не уменьшается", needles: &["напит", "алкогол", "drink"] },
    TermRule { label: "Здоровье (HP)", mode: "no_decrease", desc: "Здоровье не падает ниже текущего значения", needles: &["здоров", "health", "жизн"] },
    TermRule { label: "Броня / Щит", mode: "no_decrease", desc: "Броня и щит не уменьшаются от урона", needles: &["брон", "щит", "armor", "shield"] },
    TermRule { label: "Выносливость", mode: "no_decrease", desc: "Выносливость не расходуется", needles: &["выносл", "стамин", "stamina"] },
    TermRule { label: "Мана / Энергия", mode: "no_decrease", desc: "Мана или энергия не тратится", needles: &["мана", "энерг", "mana", "energy"] },
    TermRule { label: "Патроны", mode: "no_decrease", desc: "Патроны не уменьшаются при стрельбе", needles: &["патрон", "боезап", "ammo"] },
    TermRule { label: "Очки навыков", mode: "no_decrease", desc: "Очки навыков не тратятся при прокачке", needles: &["навык", "талант", "skill point"] },
    TermRule { label: "Опыт (XP)", mode: "x2", desc: "Умножает получаемый опыт", needles: &["опыт", "experience"] },
    TermRule { label: "Урон", mode: "freeze", desc: "Фиксирует или повышает урон", needles: &["урон", "damage"] },
    TermRule { label: "Ходы", mode: "no_decrease", desc: "Оставшиеся ходы не уменьшаются", needles: &["ходов", "хода", "turns"] },
];

fn utf16le_bytes(s: &str) -> Vec<u8> {
    let mut out = Vec::with_capacity(s.len() * 2);
    for u in s.encode_utf16() {
        out.extend_from_slice(&u.to_le_bytes());
    }
    out
}

fn count_subslice(hay: &[u8], needle: &[u8], cap: u32) -> u32 {
    if needle.is_empty() || hay.len() < needle.len() { return 0; }
    let first = needle[0];
    let nlen = needle.len();
    let mut i = 0usize;
    let mut cnt = 0u32;
    while i + nlen <= hay.len() {
        if hay[i] == first && &hay[i..i + nlen] == needle {
            cnt += 1;
            if cnt >= cap { break; }
            i += nlen;
        } else {
            i += 1;
        }
    }
    cnt
}

#[tauri::command]
pub async fn lt_trainer_game_terms(pid: u32) -> Result<Vec<GameTerm>, String> {
    if pid == 0 { return Ok(vec![]); }
    tauri::async_runtime::spawn_blocking(move || -> Result<Vec<GameTerm>, String> {
        #[cfg(windows)]
        {
            let proc = winmem::ProcHandle::open(pid)?;
            if !proc.is_alive() { return Ok(vec![]); }
            let regions = proc.rw_regions();
            let compiled: Vec<(usize, Vec<Vec<u8>>)> = GAME_TERM_RULES.iter().enumerate().map(|(idx, r)| {
                let mut pats = Vec::new();
                for &n in r.needles {
                    let cap_first = {
                        let mut chs = n.chars();
                        match chs.next() {
                            Some(c) => c.to_uppercase().collect::<String>() + chs.as_str(),
                            None => String::new(),
                        }
                    };
                    pats.push(utf16le_bytes(n));
                    if cap_first != n {
                        pats.push(utf16le_bytes(&cap_first));
                    }
                    pats.push(n.as_bytes().to_vec());
                    if cap_first != n {
                        pats.push(cap_first.into_bytes());
                    }
                }
                (idx, pats)
            }).collect();

            let mut scores = vec![0u32; GAME_TERM_RULES.len()];
            let mut buf = Vec::new();
            let mut scanned_bytes = 0usize;
            const MAX_SCAN: usize = 512 * 1024 * 1024;
            const CHUNK: usize = 4 * 1024 * 1024;

            for (base, len) in regions {
                if scanned_bytes >= MAX_SCAN { break; }
                let mut off = 0usize;
                while off < len && scanned_bytes < MAX_SCAN {
                    let to_read = CHUNK.min(len - off);
                    buf.resize(to_read, 0);
                    if proc.read(base + off as u64, &mut buf) {
                        scanned_bytes += to_read;
                        for (idx, pats) in &compiled {
                            if scores[*idx] >= 12 { continue; }
                            for p in pats {
                                let c = count_subslice(&buf, p, 4);
                                if c > 0 {
                                    scores[*idx] = scores[*idx].saturating_add(c);
                                    if scores[*idx] >= 12 { break; }
                                }
                            }
                        }
                    }
                    off += to_read;
                }
            }

            let mut out: Vec<GameTerm> = GAME_TERM_RULES.iter().enumerate()
                .filter_map(|(i, r)| {
                    let h = scores[i];
                    if h >= 2 {
                        Some(GameTerm {
                            label: r.label.into(),
                            mode: r.mode.into(),
                            desc: r.desc.into(),
                            hits: h,
                        })
                    } else {
                        None
                    }
                })
                .collect();
            out.sort_by(|a, b| b.hits.cmp(&a.hits).then(a.label.cmp(&b.label)));
            out.truncate(8);
            Ok(out)
        }
        #[cfg(not(windows))]
        {
            let _ = pid;
            Ok(vec![])
        }
    }).await.map_err(|e| e.to_string())?
}
