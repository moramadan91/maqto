// AI frame interpolation (RIFE, rife-ncnn-vulkan, MIT) for smooth slow motion.
// The tool is downloaded once into app data. A clip's source range is turned into a high-frame-rate
// copy (factor x the frames), cached by its inputs; preview proxy and export then retime that copy.
use super::{command, err, sidecar, tail, R};
use serde_json::json;
use std::io::Read;
#[cfg(not(feature = "mas"))]
use std::io::Write;
use std::path::{Path, PathBuf};
use std::collections::HashMap;
use std::process::{Command, ExitStatus, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, LazyLock, Mutex};
use tauri::{AppHandle, Emitter, Manager};

#[cfg(all(target_os = "macos", not(feature = "mas")))]
const TOOL_URL: &str = "https://github.com/moramadan91/maqto/releases/download/rife-v1/rife-macos.zip";
#[cfg(all(not(target_os = "macos"), not(feature = "mas")))]
const TOOL_URL: &str = "https://github.com/moramadan91/maqto/releases/download/rife-v1/rife-windows.zip";
const MODEL: &str = "rife-v4.6";
static JOBS: LazyLock<Mutex<HashMap<String, Arc<AtomicBool>>>> = LazyLock::new(Default::default);
static NEXT: AtomicU64 = AtomicU64::new(0);

fn check_cancel(cancel: &AtomicBool) -> R<()> {
    if cancel.load(Ordering::Relaxed) { return Err("cancelled".into()); }
    Ok(())
}

// A new run for a job replaces the old flag without un-cancelling it; the old
// run's guard removes only its own flag, never the new run's.
struct JobGuard { id: String, flag: Arc<AtomicBool> }
impl Drop for JobGuard {
    fn drop(&mut self) {
        if let Ok(mut jobs) = JOBS.lock() {
            if jobs.get(&self.id).is_some_and(|f| Arc::ptr_eq(f, &self.flag)) { jobs.remove(&self.id); }
        }
    }
}
fn start_job(id: String) -> (JobGuard, Arc<AtomicBool>) {
    let flag = Arc::new(AtomicBool::new(false));
    JOBS.lock().unwrap().insert(id.clone(), flag.clone());
    (JobGuard { id, flag: flag.clone() }, flag)
}

#[tauri::command]
pub fn rife_cancel(job: String) {
    if let Some(flag) = JOBS.lock().unwrap().get(&job) { flag.store(true, Ordering::Relaxed); }
}
pub fn cleanup() {
    if let Ok(jobs) = JOBS.lock() { for flag in jobs.values() { flag.store(true, Ordering::Relaxed); } }
}

struct RunOut { status: ExitStatus, stdout: Vec<u8>, stderr: Vec<u8> }

// Spawn, drain stdout+stderr on threads (a full pipe cannot deadlock), poll
// every 50 ms and kill+reap the child when cancelled.
fn run_cancelled(mut cmd: Command, cancel: &AtomicBool) -> R<RunOut> {
    check_cancel(cancel)?;
    let mut child = cmd.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().map_err(err)?;
    let out_thr = child.stdout.take().map(|mut s| std::thread::spawn(move || { let mut v = Vec::new(); let _ = s.read_to_end(&mut v); v }));
    let err_thr = child.stderr.take().map(|mut s| std::thread::spawn(move || { let mut v = Vec::new(); let _ = s.read_to_end(&mut v); v }));
    let status = loop {
        if cancel.load(Ordering::Relaxed) {
            let _ = child.kill(); let _ = child.wait();
            if let Some(h) = out_thr { let _ = h.join(); }
            if let Some(h) = err_thr { let _ = h.join(); }
            return Err("cancelled".into());
        }
        match child.try_wait().map_err(err)? {
            Some(s) => break s,
            None => std::thread::sleep(std::time::Duration::from_millis(50)),
        }
    };
    let stdout = out_thr.and_then(|h| h.join().ok()).unwrap_or_default();
    let stderr = err_thr.and_then(|h| h.join().ok()).unwrap_or_default();
    Ok(RunOut { status, stdout, stderr })
}

fn root(app: &AppHandle) -> R<PathBuf> {
    Ok(app.path().app_data_dir().map_err(err)?.join("rife"))
}
fn tool(app: &AppHandle) -> R<PathBuf> {
    #[cfg(feature = "mas")]
    return Ok(app.path().resource_dir().map_err(err)?.join("mas-tools/rife/rife-ncnn-vulkan"));
    #[cfg(not(feature = "mas"))]
    Ok(root(app)?.join("tool").join(if cfg!(windows) { "rife-ncnn-vulkan.exe" } else { "rife-ncnn-vulkan" }))
}

#[tauri::command]
pub fn rife_ready(app: AppHandle) -> R<bool> {
    let t = tool(&app)?;
    Ok(t.exists() && t.with_file_name(MODEL).join("flownet.bin").exists())
}

#[tauri::command]
pub fn rife_remove(app: AppHandle) -> R<()> {
    #[cfg(feature = "mas")]
    let _ = &app;
    #[cfg(feature = "mas")]
    return Ok(());
    #[cfg(not(feature = "mas"))]
    match std::fs::remove_dir_all(root(&app)?.join("tool")) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        result => result.map_err(err),
    }
}

#[tauri::command]
pub async fn rife_download(app: AppHandle) -> R<()> {
    #[cfg(feature = "mas")]
    return if tool(&app)?.is_file() { Ok(()) } else { Err("rife: bundled tool is missing".into()) };
    #[cfg(not(feature = "mas"))]
    tauri::async_runtime::spawn_blocking(move || {
        let dir = tool(&app)?.parent().unwrap().to_path_buf();
        std::fs::create_dir_all(&dir).map_err(err)?;
        let res = ureq::get(TOOL_URL).call().map_err(err)?;
        let total: f64 = res.header("content-length").and_then(|s| s.parse().ok()).unwrap_or(0.0);
        let zip = dir.join("rife.zip.part");
        let mut w = std::fs::File::create(&zip).map_err(err)?;
        let (mut r, mut buf) = (res.into_reader(), vec![0u8; 1 << 16]);
        let (mut got, mut last) = (0f64, 0f64);
        let result = (|| -> R<()> {
            loop {
                let n = r.read(&mut buf).map_err(err)?;
                if n == 0 { break; }
                w.write_all(&buf[..n]).map_err(err)?;
                got += n as f64;
                if total > 0.0 && got / total - last > 0.005 {
                    last = got / total;
                    let _ = app.emit("progress", json!({ "label": "rife", "p": last }));
                }
            }
            drop(w);
            // bsdtar reads zip on macOS and on Windows 10+
            let out = command(Path::new("tar")).arg("-xf").arg(&zip).arg("-C").arg(&dir).output().map_err(err)?;
            if !out.status.success() { return Err(tail(&String::from_utf8_lossy(&out.stderr))); }
            Ok(())
        })();
        let _ = std::fs::remove_file(&zip);
        result?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(tool(&app)?, std::fs::Permissions::from_mode(0o755));
        }
        if rife_ready(app.clone())? { Ok(()) } else { Err("rife: files missing after unpacking".into()) }
    }).await.map_err(err)?
}

fn ffmpeg(args: &[String], cancel: &AtomicBool) -> R<String> {
    let mut c = command(&sidecar("ffmpeg")); c.args(args);
    let o = run_cancelled(c, cancel)?;
    let e = String::from_utf8_lossy(&o.stderr).into_owned();
    if o.status.success() { Ok(String::from_utf8_lossy(&o.stdout).into_owned()) } else { Err(tail(&e)) }
}
fn pngs(d: &Path) -> Vec<PathBuf> {
    let mut v: Vec<PathBuf> = std::fs::read_dir(d).map(|r| r.filter_map(|e| e.ok().map(|e| e.path())).filter(|p| p.extension().is_some_and(|x| x == "png")).collect()).unwrap_or_default();
    v.sort();
    v
}

/// Source [start, start+len] of `path` -> mp4 with `factor` x the frames at the same duration.
/// Scene cuts are not interpolated across (RIFE would morph one shot into the next).
#[tauri::command]
pub async fn rife_make(app: AppHandle, path: String, start: f64, len: f64, factor: u32, job: String, run: Option<String>) -> R<String> {
    tauri::async_runtime::spawn_blocking(move || {
        let (_guard, cancel) = start_job(run.unwrap_or_else(|| job.clone()));
        use std::hash::{Hash, Hasher};
        let factor = factor.clamp(2, 8);
        let mut h = std::collections::hash_map::DefaultHasher::new();
        let mt = std::fs::metadata(&path).ok().and_then(|m| m.modified().ok()).map(|t| format!("{t:?}")).unwrap_or_default();
        (&path, mt, format!("{start:.3}"), format!("{len:.3}"), factor, MODEL).hash(&mut h);
        let outd = root(&app)?.join("out");
        std::fs::create_dir_all(&outd).map_err(err)?;
        let hash = h.finish();
        let out = outd.join(format!("{hash:016x}.mp4"));
        let srv = app.state::<std::sync::Arc<super::MediaServer>>();
        if out.exists() { let s = out.to_string_lossy().into_owned(); srv.allow(&s); return Ok(s); }
        let prog = |p: f64| { let _ = app.emit("rifeprog", json!({ "job": job, "p": p.clamp(0.0, 0.99) })); };
        let work = root(&app)?.join(format!("work-{hash:016x}-{}-{}", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed)));
        let _ = std::fs::remove_dir_all(&work);
        let (ind, outf) = (work.join("in"), work.join("out"));
        std::fs::create_dir_all(&ind).map_err(err)?;
        std::fs::create_dir_all(&outf).map_err(err)?;
        let s = |x: &str| x.to_string();
        let tmp = outd.join(format!("{hash:016x}.{}-{}.part.mp4", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed)));
        let run = || -> R<()> {
            // 1. frames of the range, long side capped at 1920
            check_cancel(&cancel)?;
            ffmpeg(&[s("-v"), s("error"), s("-ss"), format!("{start:.3}"), s("-t"), format!("{len:.3}"), s("-i"), path.clone(),
                s("-vf"), s("scale='if(gt(iw,ih),min(1920,iw),-2)':'if(gt(iw,ih),-2,min(1920,ih))'"), s("-fps_mode"), s("passthrough"), ind.join("%08d.png").to_string_lossy().into_owned()], &cancel)?;
            let frames = pngs(&ind);
            if frames.len() < 2 { return Err("rife: clip too short".into()); }
            let fps = frames.len() as f64 / len.max(0.01);
            prog(0.08);
            // 2. scene cuts: at 1 fps input, pts_time is the frame index
            let meta = ffmpeg(&[s("-v"), s("error"), s("-framerate"), s("1"), s("-i"), ind.join("%08d.png").to_string_lossy().into_owned(),
                s("-vf"), s("select='gt(scene,0.3)',metadata=print:file=-"), s("-an"), s("-f"), s("null"), s("-")], &cancel)?;
            let mut cuts: Vec<usize> = meta.lines().filter_map(|l| l.split("pts_time:").nth(1)).filter_map(|v| v.trim().parse::<f64>().ok()).map(|v| v.round() as usize).filter(|&i| i > 0).collect();
            cuts.push(frames.len());
            // 3. each shot on its own
            let (mut a, mut k) = (0usize, 0usize);
            let emit = |p: &Path, k: &mut usize| -> R<()> { *k += 1; std::fs::rename(p, outf.join(format!("{:08}.png", *k))).or_else(|_| std::fs::copy(p, outf.join(format!("{:08}.png", *k))).map(|_| ())).map_err(err) };
            for &b in &cuts {
                check_cancel(&cancel)?;
                let seg = &frames[a..b];
                if seg.len() == 1 {
                    for _ in 0..factor { std::fs::copy(&seg[0], outf.join(format!("{:08}.png", { k += 1; k }))).map_err(err)?; }
                } else if !seg.is_empty() {
                    let (si, so) = (work.join("si"), work.join("so"));
                    let _ = std::fs::remove_dir_all(&si); let _ = std::fs::remove_dir_all(&so);
                    std::fs::create_dir_all(&si).map_err(err)?; std::fs::create_dir_all(&so).map_err(err)?;
                    for (i, f) in seg.iter().enumerate() { std::fs::rename(f, si.join(format!("{:08}.png", i + 1))).map_err(err)?; }
                    let n = seg.len() * factor as usize;
                    let mut tc = command(&tool(&app)?);
                    tc.current_dir(tool(&app)?.parent().unwrap())
                        .arg("-i").arg(&si).arg("-o").arg(&so).arg("-m").arg(MODEL).arg("-n").arg(n.to_string());
                    let o = run_cancelled(tc, &cancel)?;
                    let got = pngs(&so);
                    if !o.status.success() || got.len() != n { return Err(format!("rife failed: {}", tail(&String::from_utf8_lossy(&o.stderr)))); }
                    for f in &got { emit(f, &mut k)?; }
                }
                a = b;
                prog(0.08 + 0.82 * a as f64 / frames.len() as f64);
            }
            // 4. same duration, factor x the frame rate
            ffmpeg(&[s("-v"), s("error"), s("-y"), s("-framerate"), format!("{:.4}", fps * factor as f64), s("-i"), outf.join("%08d.png").to_string_lossy().into_owned(),
                s("-c:v"), s("libx264"), s("-preset"), s("fast"), s("-crf"), s("16"), s("-g"), s("24"), s("-pix_fmt"), s("yuv420p"), tmp.to_string_lossy().into_owned()], &cancel)?;
            std::fs::rename(&tmp, &out).map_err(err)
        };
        let r = run();
        let _ = std::fs::remove_dir_all(&work);
        if r.is_err() { let _ = std::fs::remove_file(&tmp); }
        r?;
        let s = out.to_string_lossy().into_owned();
        srv.allow(&s);
        Ok(s)
    }).await.map_err(err)?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shared_job_id_new_run_survives_old_finish() {
        let (_old_guard, old_flag) = start_job("test-shared".into());
        let (new_guard, new_flag) = start_job("test-shared".into());
        drop(_old_guard);
        assert!(JOBS.lock().unwrap().get("test-shared").is_some_and(|f| Arc::ptr_eq(f, &new_flag)));
        assert!(!new_flag.load(Ordering::Relaxed));
        rife_cancel("test-shared".into());
        assert!(new_flag.load(Ordering::Relaxed));
        assert!(!old_flag.load(Ordering::Relaxed));
        drop(new_guard);
        assert!(JOBS.lock().unwrap().get("test-shared").is_none());
    }

    #[cfg(unix)]
    #[test]
    fn run_cancelled_kills_long_child_quickly() {
        let cancel = Arc::new(AtomicBool::new(false));
        let flag = cancel.clone();
        let setter = std::thread::spawn(move || { std::thread::sleep(std::time::Duration::from_millis(150)); flag.store(true, Ordering::Relaxed); });
        let t0 = std::time::Instant::now();
        let mut c = Command::new("sleep"); c.arg("30");
        let r = run_cancelled(c, &cancel);
        setter.join().unwrap();
        assert_eq!(r.err(), Some("cancelled".to_string()));
        assert!(t0.elapsed() < std::time::Duration::from_secs(5), "took {:?}", t0.elapsed());
        // a quick child still completes and captures output
        let ok = run_cancelled(Command::new("true"), &AtomicBool::new(false)).unwrap();
        assert!(ok.status.success());
    }
}
