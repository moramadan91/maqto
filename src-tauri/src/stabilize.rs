use super::{
    background_command, command, err, media_source_key, probe_one, proxy_hash, sidecar, tail, tone_map_ok,
    AppHandle, Emitter, Manager, MediaServer, R, State,
};
use serde::Deserialize;
use serde_json::json;
use std::collections::HashMap;
use std::fs;
use std::io::{BufRead, BufReader, Read};
use std::path::Path;
use std::process::{Child, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, LazyLock, Mutex, OnceLock};
use std::time::Duration;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Request {
    path: String,
    source_key: Option<String>,
    smooth: u8,
    zoom: bool,
    tone_map: Option<String>,
}

#[derive(Default)]
struct JobState {
    cancelled: bool,
    child: Option<Child>,
}

static JOBS: LazyLock<Mutex<HashMap<String, Arc<Mutex<JobState>>>>> =
    LazyLock::new(Mutex::default);
static PROCESS: Mutex<()> = Mutex::new(());
static NEXT_WORK: AtomicU64 = AtomicU64::new(0);
static VIDSTAB: OnceLock<R<bool>> = OnceLock::new();

struct Job {
    id: String,
    state: Arc<Mutex<JobState>>,
}

impl Job {
    fn start(id: String) -> R<Self> {
        let mut jobs = JOBS.lock().unwrap();
        if jobs.contains_key(&id) {
            return Err("Stabilization job is already running".into());
        }
        let state = Arc::new(Mutex::new(JobState::default()));
        jobs.insert(id.clone(), state.clone());
        Ok(Self { id, state })
    }

    fn check(&self) -> R<()> {
        if self.state.lock().unwrap().cancelled {
            return Err("cancelled".into());
        }
        Ok(())
    }

    fn run(
        &self,
        bin: &Path,
        work: &Path,
        args: &[&str],
        on_time: impl Fn(f64),
    ) -> R<()> {
        let mut state = self.state.lock().unwrap();
        if state.cancelled {
            return Err("cancelled".into());
        }
        let mut child = background_command(bin)
            .current_dir(work)
            .args(args)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(err)?;
        let stdout = child.stdout.take().unwrap();
        let mut stderr = child.stderr.take().unwrap();
        state.child = Some(child);
        drop(state);

        let log = std::thread::spawn(move || {
            let mut log = String::new();
            let _ = stderr.read_to_string(&mut log);
            log
        });
        for line in BufReader::new(stdout).lines().map_while(Result::ok) {
            if let Some(us) = line.strip_prefix("out_time_us=").and_then(|s| s.parse::<f64>().ok()) {
                on_time(us / 1e6);
            }
        }
        let log = log.join().unwrap_or_default();
        let mut state = self.state.lock().unwrap();
        let status = state.child.take().unwrap().wait().map_err(err)?;
        if state.cancelled {
            return Err("cancelled".into());
        }
        if status.success() {
            Ok(())
        } else {
            Err(format!("{status}\n{}", tail(&log)))
        }
    }
}

impl Drop for Job {
    fn drop(&mut self) {
        JOBS.lock().unwrap().remove(&self.id);
    }
}

#[tauri::command]
pub fn cancel_video_stab(job: String) {
    let state = JOBS.lock().unwrap().get(&job).cloned();
    if let Some(state) = state {
        let mut state = state.lock().unwrap();
        state.cancelled = true;
        if let Some(child) = &mut state.child {
            let _ = child.kill();
        }
    }
}

pub(crate) fn cleanup() { if let Ok(mut jobs)=JOBS.lock(){ for (_,state) in jobs.drain(){ if let Ok(mut s)=state.lock(){ s.cancelled=true; if let Some(c)=s.child.as_mut(){let _=c.kill();} } } } }

fn vidstab_available(bin: &Path) -> R<bool> {
    VIDSTAB.get_or_init(|| {
        let output = command(bin).args(["-hide_banner", "-filters"]).output().map_err(err)?;
        if !output.status.success() {
            return Err(tail(&String::from_utf8_lossy(&output.stderr)));
        }
        let filters = String::from_utf8_lossy(&output.stdout);
        let has = |name| filters.lines().any(|line| line.split_whitespace().nth(1) == Some(name));
        Ok(has("vidstabdetect") && has("vidstabtransform"))
    }).clone()
}

fn transform_filter(vidstab: bool, smooth: u8, zoom: bool) -> String {
    if vidstab {
        return format!(
            "vidstabtransform=input=motion.trf:smoothing={smooth}:zoom=0:optzoom={}:interpol=bicubic",
            u8::from(zoom)
        );
    }
    // Deshake has no smoothing or auto-zoom controls. Use the search radius as strength and
    // crop up to that radius, with reflected edges for motion beyond the crop.
    let radius = 16 * (1 + (smooth - 1) / 10);
    let mut filter = format!("deshake=rx={radius}:ry={radius}:edge=mirror:search=less");
    if zoom {
        filter.push_str(&format!(
            ",crop=w='iw-2*min({radius},trunc(iw/10)*2)':h='ih-2*min({radius},trunc(ih/10)*2)'"
        ));
    }
    filter
}

fn render(
    job: &Job, app: &AppHandle, bin: &Path, work: &Path, req: &Request, vidstab: bool, source: &serde_json::Value,
) -> R<()> {
    if req.tone_map.as_deref().is_some_and(|s| !tone_map_ok(s)) { return Err("Invalid tone map".into()); }
    let base = ["-v", "error", "-nostdin", "-y", "-nostats", "-progress", "pipe:1",
        "-filter_threads", "2", "-threads", "2", "-i", &req.path, "-map", "0:V:0", "-an", "-sn", "-dn"];
    let duration = source["dur"].as_f64().unwrap_or(0.0);
    let fraction = |seconds: f64| if duration > 0.0 { (seconds / duration).clamp(0.0, 0.99) } else { 0.0 };
    let report = |p| { let _ = app.emit("video-stab-progress", json!({ "job": job.id, "p": p })); };
    let tone = req.tone_map.as_deref().filter(|s| !s.is_empty());
    let pre = tone.map(|f| format!("{f},")).unwrap_or_default();
    let pad = "format=yuv420p,pad=ceil(iw/2)*2:ceil(ih/2)*2";
    if vidstab {
        let filter = format!("{pre}{pad},vidstabdetect=result=motion.trf");
        job.run(bin, work, &[base.as_slice(), &["-vf", &filter, "-fps_mode", "passthrough", "-f", "null", "-"]].concat(),
            |seconds| report(fraction(seconds) * 0.5))?;
    }
    let transform = transform_filter(vidstab, req.smooth, req.zoom);
    let mut filter = format!("{pre}{pad},{transform}");
    if !vidstab && req.zoom {
        let even = |key| source[key].as_u64().unwrap_or(0).div_ceil(2) * 2;
        filter.push_str(&format!(",scale={}:{}:flags=bicubic,setsar=1", even("w"), even("h")));
    }
    let mut args = base.to_vec();
    args.extend(["-vf", &filter, "-c:v", "libx264", "-preset", "veryfast", "-crf", "16",
        "-pix_fmt", "yuv420p", "-threads", "2", "-map_chapters", "-1", "-fps_mode", "passthrough",
        "-enc_time_base:v", "-1", "-movflags", "+faststart"]);
    if tone.is_some() {
        args.extend(["-color_primaries", "bt709", "-color_trc", "bt709", "-colorspace", "bt709", "-color_range", "tv"]);
    }
    args.push("out.mp4");
    let start = if vidstab { 0.5 } else { 0.0 };
    job.run(bin, work, &args, |seconds| report(start + (1.0 - start) * fraction(seconds)))
}

#[tauri::command]
pub async fn video_stab(
    app: AppHandle, srv: State<'_, Arc<MediaServer>>, request: Request, job: String,
) -> R<serde_json::Value> {
    if !(1..=30).contains(&request.smooth) {
        return Err("Invalid stabilization strength".into());
    }
    let srv = srv.inner().clone();
    let job = Job::start(job)?;
    tauri::async_runtime::spawn_blocking(move || {
        let req = request;
        let source_key = media_source_key(&req.path)?;
        if req.source_key.as_ref().is_some_and(|key| *key != source_key) {
            return Err("Source changed".into());
        }
        let bin = sidecar("ffmpeg");
        let vidstab = vidstab_available(&bin)?;
        let key = proxy_hash(("stab-v2", &source_key, req.smooth, req.zoom, &req.tone_map, vidstab));
        let dir = app.path().app_data_dir().map_err(err)?.join("stab");
        let out = dir.join(format!("{key}.mp4"));
        if !out.is_file() {
            // Serialize encodes so clips with the same source and settings share the completed cache.
            let _lock = loop {
                job.check()?;
                match PROCESS.try_lock() {
                    Ok(lock) => break lock,
                    Err(std::sync::TryLockError::WouldBlock) => std::thread::sleep(Duration::from_millis(50)),
                    Err(e) => return Err(err(e)),
                }
            };
            if !out.is_file() {
                let source = probe_one(&req.path)?;
                if source["kind"] != "video" {
                    return Err("Expected video".into());
                }
                fs::create_dir_all(&dir).map_err(err)?;
                let work = loop {
                    let n = NEXT_WORK.fetch_add(1, Ordering::Relaxed);
                    let work = out.with_extension(format!("{}.{n}.work", std::process::id()));
                    match fs::create_dir(&work) {
                        Ok(()) => break work,
                        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
                        Err(e) => return Err(err(e)),
                    }
                };
                let result = render(&job, &app, &bin, &work, &req, vidstab, &source)
                    .and_then(|_| {
                        let state = job.state.lock().unwrap();
                        if state.cancelled { return Err("cancelled".into()); }
                        if media_source_key(&req.path)? != source_key { return Err("Source changed".into()); }
                        #[cfg(windows)]
                        match fs::remove_file(&out) {
                            Ok(()) => {},
                            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {},
                            Err(e) => return Err(err(e)),
                        }
                        fs::rename(work.join("out.mp4"), &out).map_err(err)
                    });
                let _ = fs::remove_dir_all(&work);
                result?;
            }
        }
        job.check()?;
        if media_source_key(&req.path)? != source_key { return Err("Source changed".into()); }
        let path = out.to_string_lossy().into_owned();
        srv.allow(&path);
        let _ = app.emit("video-stab-progress", json!({ "job": job.id, "p": 1 }));
        Ok(json!({ "path": path, "vidstab": vidstab }))
    }).await.map_err(err)?
}
