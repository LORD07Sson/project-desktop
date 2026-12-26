//! Перевод игр. У каждого движка своя папка: `renpy`, `unity`, `unreal` (Unreal Engine 4 и 5).
//! Здесь только общее: узнать по папке игры, на каком она движке.

pub mod godot;
pub mod renpy;
pub mod unity;
pub mod unreal;

use std::fs;
use std::path::{Path, PathBuf};

use godot::detect_godot_dir;
use unity::detect_unity_dir;
use unreal::detect_unreal_dir;

#[derive(Clone, Debug)]
pub enum GameEngine {
    RenPy { game_dirs: Vec<PathBuf> },
    Unity { root: PathBuf, il2cpp: bool, x64: bool },
    Unreal { root: PathBuf, paks_dir: PathBuf, game_dir: PathBuf },
    Godot { root: PathBuf, pack: PathBuf, version: (u32, u32) },
}

impl GameEngine {
    pub fn kind(&self) -> &'static str {
        match self {
            GameEngine::RenPy { .. } => "renpy",
            GameEngine::Unity { .. } => "unity",
            GameEngine::Unreal { .. } => "unreal",
            GameEngine::Godot { .. } => "godot",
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
            GameEngine::Godot { version, .. } => format!("Godot {}.{}", version.0, version.1),
        }
    }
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
    if let Some((pack, version)) = detect_godot_dir(root) {
        return Some(GameEngine::Godot { root: root.to_path_buf(), pack, version });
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
            if let Some((pack, version)) = detect_godot_dir(&sub) {
                return Some(GameEngine::Godot { root: sub, pack, version });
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
                    if let Some((pack, version)) = detect_godot_dir(&sub2) {
                        return Some(GameEngine::Godot { root: sub2, pack, version });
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
