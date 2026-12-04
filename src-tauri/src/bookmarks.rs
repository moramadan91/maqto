//! Security-scoped bookmarks for the Mac App Store (sandboxed) build.
//!
//! The sandbox forgets user-picked files across launches, so the `mas` build
//! remembers them here: `bookmark_add` stores one security-scoped bookmark
//! per path in `<app_data_dir>/bookmarks.json`, and `restore` (called once
//! from setup) resolves them and calls `startAccessingSecurityScopedResource`
//! for the lifetime of the app. Everything else builds a no-op stub.

use tauri::AppHandle;

/// Remember user-picked files/folders so the sandboxed app keeps access.
#[tauri::command]
pub fn bookmark_add(app: AppHandle, paths: Vec<String>) {
    #[cfg(all(target_os = "macos", feature = "mas"))]
    mas::add(app, paths);
    #[cfg(not(all(target_os = "macos", feature = "mas")))]
    {
        let _ = (app, paths);
    }
}

/// Re-enter every stored bookmark. Called once from setup under the mas cfg.
#[allow(dead_code)] // only called under `mas`; a no-op stub everywhere else
pub fn restore(app: &AppHandle) {
    #[cfg(all(target_os = "macos", feature = "mas"))]
    mas::restore(app);
    #[cfg(not(all(target_os = "macos", feature = "mas")))]
    {
        let _ = app;
    }
}

#[cfg(all(target_os = "macos", feature = "mas"))]
mod mas {
    use super::*;
    use objc2::runtime::Bool;
    use objc2_foundation::{
        NSData, NSString, NSURL, NSURLBookmarkCreationOptions, NSURLBookmarkResolutionOptions,
    };
    use std::collections::{HashMap, HashSet};
    use tauri::Manager;

    const FILE: &str = "bookmarks.json";
    const MAX: usize = 500;

    fn store(app: &AppHandle) -> Option<std::path::PathBuf> {
        app.path().app_data_dir().ok().map(|d| d.join(FILE))
    }

    const ALPH: &[u8; 64] =
        b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

    fn encode(bytes: &[u8]) -> String {
        let mut s = String::with_capacity((bytes.len() + 2) / 3 * 4);
        for c in bytes.chunks(3) {
            let n = (c[0] as u32) << 16
                | (*c.get(1).unwrap_or(&0) as u32) << 8
                | (*c.get(2).unwrap_or(&0) as u32);
            s.push(ALPH[(n >> 18 & 63) as usize] as char);
            s.push(ALPH[(n >> 12 & 63) as usize] as char);
            s.push(if c.len() > 1 {
                ALPH[(n >> 6 & 63) as usize] as char
            } else {
                '='
            });
            s.push(if c.len() > 2 {
                ALPH[(n & 63) as usize] as char
            } else {
                '='
            });
        }
        s
    }

    fn val(c: u8) -> Option<u32> {
        match c {
            b'A'..=b'Z' => Some((c - b'A') as u32),
            b'a'..=b'z' => Some((c - b'a' + 26) as u32),
            b'0'..=b'9' => Some((c - b'0' + 52) as u32),
            b'+' => Some(62),
            b'/' => Some(63),
            b'=' => Some(0),
            _ => None,
        }
    }

    fn decode(s: &str) -> Option<Vec<u8>> {
        let b = s.trim().as_bytes();
        if b.is_empty() || b.len() % 4 != 0 {
            return None;
        }
        let mut out = Vec::with_capacity(b.len() / 4 * 3);
        for (i, c) in b.chunks(4).enumerate() {
            let last = i == b.len() / 4 - 1;
            if c[0] == b'=' || c[1] == b'=' {
                return None;
            }
            if !last && (c[2] == b'=' || c[3] == b'=') {
                return None;
            }
            let n = (val(c[0])? << 18) | (val(c[1])? << 12) | (val(c[2])? << 6) | val(c[3])?;
            out.push((n >> 16) as u8);
            if c[2] != b'=' {
                out.push((n >> 8) as u8);
            }
            if c[3] != b'=' {
                out.push(n as u8);
            }
        }
        Some(out)
    }

    fn bookmark_of(url: &NSURL) -> Option<Vec<u8>> {
        url.bookmarkDataWithOptions_includingResourceValuesForKeys_relativeToURL_error(
            // NSURLBookmarkCreationWithSecurityScope (1<<11)
            NSURLBookmarkCreationOptions::WithSecurityScope,
            None,
            None,
        )
        .ok()
        .map(|d| d.to_vec())
    }

    pub fn add(app: AppHandle, paths: Vec<String>) {
        let mut fresh = Vec::new();
        for p in paths {
            let url = NSURL::fileURLWithPath(&NSString::from_str(&p));
            if let Some(bytes) = bookmark_of(&url) {
                fresh.push((p, encode(&bytes)));
            }
            // paths that fail are skipped
        }
        if fresh.is_empty() {
            return;
        }
        let Some(path) = store(&app) else {
            return;
        };
        let mut map: HashMap<String, String> = std::fs::read_to_string(&path)
            .ok()
            .and_then(|c| serde_json::from_str(&c).unwrap_or_default())
            .unwrap_or_default();
        let new_keys: HashSet<String> = fresh.iter().map(|(p, _)| p.clone()).collect();
        for (p, b) in fresh {
            map.insert(p, b);
        }
        if map.len() > MAX {
            // drop the oldest: pre-existing entries first, then sorted order
            let mut victims: Vec<String> = map
                .keys()
                .filter(|k| !new_keys.contains(k.as_str()))
                .cloned()
                .collect();
            victims.sort();
            if victims.len() < map.len() - MAX {
                let mut extra: Vec<String> = map
                    .keys()
                    .filter(|k| new_keys.contains(k.as_str()))
                    .cloned()
                    .collect();
                extra.sort();
                victims.extend(extra);
            }
            let drop = map.len() - MAX;
            for k in victims.into_iter().take(drop) {
                map.remove(&k);
            }
        }
        if let Some(dir) = path.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        if let Ok(json) = serde_json::to_string(&map) {
            let _ = std::fs::write(&path, json);
        }
    }

    pub fn restore(app: &AppHandle) {
        let Some(path) = store(app) else { return };
        let Ok(content) = std::fs::read_to_string(&path) else {
            return;
        };
        let map: HashMap<String, String> =
            serde_json::from_str(&content).unwrap_or_default();
        if map.is_empty() {
            return;
        }
        let mut next = map.clone();
        let mut changed = false;
        for (p, b64) in &map {
            let Some(raw) = decode(b64) else {
                next.remove(p);
                changed = true;
                continue;
            };
            let data = NSData::with_bytes(&raw);
            let mut stale = Bool::NO;
            let url = unsafe {
                NSURL::URLByResolvingBookmarkData_options_relativeToURL_bookmarkDataIsStale_error(
                    &data,
                    // NSURLBookmarkResolutionWithSecurityScope (1<<10)
                    NSURLBookmarkResolutionOptions::WithSecurityScope,
                    None,
                    &mut stale,
                )
            };
            let Ok(url) = url else {
                next.remove(p);
                changed = true;
                continue;
            };
            // never stopped: access lasts for the app's lifetime
            let accessed = unsafe { url.startAccessingSecurityScopedResource() };
            if !accessed {
                next.remove(p);
                changed = true;
                continue;
            }
            if stale.as_bool() {
                if let Some(bytes) = bookmark_of(&url) {
                    next.insert(p.clone(), encode(&bytes));
                    changed = true;
                }
            }
        }
        if changed {
            if let Ok(json) = serde_json::to_string(&next) {
                let _ = std::fs::write(&path, json);
            }
        }
    }
}
