//! Startup prune of regenerable output folders in app data (proxy renders, denoise,
//! mattes, RIFE output). Each file is rebuilt when missing and app.js keeps these paths
//! only in in-memory maps, never in the saved project, so deleting them is safe.
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};
use tauri::{AppHandle, Manager};

const CAP: u64 = 5 * 1024 * 1024 * 1024;
const MIN_AGE: Duration = Duration::from_secs(24 * 60 * 60);

fn old(modified: Option<SystemTime>, min_age: Duration, now: SystemTime) -> bool {
    modified.is_some_and(|t| now.duration_since(t).is_ok_and(|d| d > min_age))
}

/// Deletes `.part` files and `work-*` dirs older than `min_age`, then plain files
/// oldest-first until the folder's plain files total at most `cap_bytes`
/// (never a file modified within `min_age`). Symlinks and other subdirs are skipped.
pub fn prune(dir: &Path, cap_bytes: u64, min_age: Duration, now: SystemTime) {
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    let mut files: Vec<(PathBuf, u64, Option<SystemTime>)> = Vec::new();
    for e in entries.flatten() {
        let path = e.path();
        let Ok(md) = std::fs::symlink_metadata(&path) else { continue };
        let ft = md.file_type();
        if ft.is_symlink() { continue; }
        let name = e.file_name();
        let name = name.to_string_lossy();
        if ft.is_dir() {
            if name.starts_with("work-") && old(md.modified().ok(), min_age, now) {
                let _ = std::fs::remove_dir_all(&path);
            }
            continue;
        }
        if !ft.is_file() { continue; }
        let modified = md.modified().ok();
        if name.contains(".part") && old(modified, min_age, now) {
            let _ = std::fs::remove_file(&path);
            continue;
        }
        files.push((path, md.len(), modified));
    }
    let mut total: u64 = files.iter().map(|f| f.1).sum();
    if total <= cap_bytes { return; }
    files.sort_by(|a, b| a.2.cmp(&b.2).then_with(|| a.0.cmp(&b.0)));
    for (path, len, modified) in &files {
        if total <= cap_bytes { break; }
        if old(*modified, min_age, now) && std::fs::remove_file(path).is_ok() {
            total -= len;
        }
    }
}

/// Runs the prune once on a background thread; errors are ignored.
pub fn start(app: AppHandle) {
    std::thread::spawn(move || {
        let Ok(base) = app.path().app_data_dir() else { return };
        let now = SystemTime::now();
        for name in ["proxy", "denoise", "matte"] {
            prune(&base.join(name), CAP, MIN_AGE, now);
        }
        // rife root: only stale .part files and work-* dirs, never the tool itself.
        prune(&base.join("rife"), u64::MAX, MIN_AGE, now);
        prune(&base.join("rife/out"), CAP, MIN_AGE, now);
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    static NEXT: AtomicUsize = AtomicUsize::new(0);

    fn tempdir() -> PathBuf {
        let n = NEXT.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!("maqto-cache-{}-{n}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn file(dir: &Path, name: &str, len: usize) -> PathBuf {
        let p = dir.join(name);
        std::fs::write(&p, vec![0u8; len]).unwrap();
        p
    }

    fn mtime(p: &Path) -> SystemTime { std::fs::symlink_metadata(p).unwrap().modified().unwrap() }

    /// A `now` that makes every file in the dir older than 24h.
    fn old_now(dir: &Path) -> SystemTime {
        let latest = std::fs::read_dir(dir).unwrap().flatten()
            .filter_map(|e| std::fs::symlink_metadata(e.path()).ok())
            .filter_map(|m| m.modified().ok()).max().unwrap();
        latest + Duration::from_secs(48 * 60 * 60)
    }

    const AGE: Duration = Duration::from_secs(24 * 60 * 60);

    #[test]
    fn under_cap_keeps_everything() {
        let dir = tempdir();
        let a = file(&dir, "a.mp4", 10);
        let b = file(&dir, "b.mp4", 10);
        prune(&dir, 100, AGE, old_now(&dir));
        assert!(a.exists() && b.exists());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn over_cap_removes_oldest_first() {
        let dir = tempdir();
        let a = file(&dir, "a.mp4", 60);
        let b = file(&dir, "b.mp4", 60);
        let c = file(&dir, "c.mp4", 60);
        prune(&dir, 120, AGE, old_now(&dir));
        assert!(!a.exists() && b.exists() && c.exists(), "only the oldest goes");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn recent_files_kept_even_over_cap() {
        let dir = tempdir();
        let a = file(&dir, "a.mp4", 60);
        let b = file(&dir, "b.mp4", 60);
        prune(&dir, 1, AGE, mtime(&a)); // "now" before either file is 24h old
        assert!(a.exists() && b.exists());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn part_files_and_work_dirs_age_out() {
        let dir = tempdir();
        let part = file(&dir, "x.part.mp4", 10);
        let plain = file(&dir, "plain.mp4", 10);
        std::fs::create_dir_all(dir.join("work-old")).unwrap();
        file(&dir.join("work-old"), "in.png", 1);
        std::fs::create_dir_all(dir.join("keepme")).unwrap();
        file(&dir.join("keepme"), "in.png", 1);
        prune(&dir, u64::MAX, AGE, mtime(&part)); // nothing is old yet
        assert!(part.exists() && dir.join("work-old").exists());
        prune(&dir, u64::MAX, AGE, old_now(&dir));
        assert!(!part.exists() && plain.exists());
        assert!(!dir.join("work-old").exists() && dir.join("keepme").exists());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn unrelated_names_and_subdirs_untouched_over_cap() {
        let dir = tempdir();
        let a = file(&dir, "a.mp4", 60);
        let sub = dir.join("sub");
        std::fs::create_dir_all(&sub).unwrap();
        let inner = file(&sub, "inner.mp4", 1_000);
        prune(&dir, 1, AGE, old_now(&dir));
        assert!(!a.exists() && inner.exists(), "subdir contents never counted or deleted");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn symlinks_skipped() {
        let dir = tempdir();
        let target = file(&dir, "target.mp4", 60);
        let link = dir.join("link.mp4");
        std::os::unix::fs::symlink(&target, &link).unwrap();
        prune(&dir, 1, AGE, old_now(&dir));
        assert!(link.symlink_metadata().is_ok(), "symlink itself untouched");
        assert!(!target.exists(), "the real file is pruned as a plain file");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
