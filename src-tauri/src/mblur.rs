use super::{background_command, err, media_source_key, probe_one, proxy_hash, sidecar, tail, AppHandle, Emitter, Manager, MediaServer, R, State};
#[cfg(any(target_os = "ios", target_os = "macos"))]
use super::flow::pair_motion;
use serde::Deserialize;
use serde_json::json;
use std::{collections::HashMap, fs, io::{BufRead, BufReader, Read, Write}, path::{Path, PathBuf}, process::{Child, Stdio}, sync::{Arc, LazyLock, Mutex}, time::Duration};

#[derive(Deserialize)]
#[serde(rename_all="camelCase")]
pub struct Request { path: String, source_key: Option<String>, strength: f64, tone_map: Option<String> }
#[derive(Default)] struct StateJob { cancelled: bool, children: Vec<Child> }
static JOBS: LazyLock<Mutex<HashMap<String, Arc<Mutex<StateJob>>>>> = LazyLock::new(Mutex::default);
static LOCK: Mutex<()> = Mutex::new(());
struct Job { id: String, state: Arc<Mutex<StateJob>> }
impl Job {
 fn start(id:String)->R<Self>{ let mut j=JOBS.lock().unwrap(); if j.contains_key(&id){return Err("Motion blur job is already running".into())} let state=Arc::new(Mutex::new(StateJob::default())); j.insert(id.clone(),state.clone()); Ok(Self{id,state}) }
 fn check(&self)->R<()>{if self.state.lock().unwrap().cancelled{Err("cancelled".into())}else{Ok(())}}
 fn cancelled(&self)->bool{ self.state.lock().unwrap().cancelled }
 fn push_child(&self, mut child:Child)->R<()>{ let mut s=self.state.lock().map_err(err)?; if s.cancelled { let _=child.kill(); return Err("cancelled".into()); } s.children.push(child); Ok(()) }
 fn take_children(&self)->Vec<Child>{ std::mem::take(&mut self.state.lock().unwrap().children) }
 fn report(&self, app:&AppHandle, p:f64){ let _=app.emit("video-mblur-progress",json!({"job":self.id,"p":p.clamp(0.0,1.0)})); }
}
impl Drop for Job { fn drop(&mut self){ JOBS.lock().unwrap().remove(&self.id); } }
#[tauri::command] pub fn cancel_video_mblur(job:String){if let Some(s)=JOBS.lock().unwrap().get(&job).cloned(){let mut s=s.lock().unwrap();s.cancelled=true;for c in &mut s.children{let _=c.kill();}}}
pub(crate) fn cleanup(){if let Ok(mut jobs)=JOBS.lock(){for (_,state) in jobs.drain(){if let Ok(mut s)=state.lock(){s.cancelled=true;for c in &mut s.children{let _=c.kill();}}}}}
/// Inverse similarity transform for one blur sample: output pixel q samples
/// source p = c + R(-rot) * (q - c - t). Precomputed per sample.
struct Sample { cos: f64, sin: f64, tx: f64, ty: f64 }
fn sample_params(tx_px: f64, ty_px: f64, rot: f64) -> Sample {
 let (s, c) = rot.sin_cos();
 Sample { cos: c, sin: s, tx: tx_px, ty: ty_px }
}
/// Warp one RGBA frame by the inverse similarity and add it into the f32 accumulator.
/// Bilinear sampling with clamped edges.
fn warp_add(acc: &mut [f32], src: &[u8], w: usize, h: usize, s: &Sample) {
 let cx = w as f64 / 2.0; let cy = h as f64 / 2.0;
 for y in 0..h {
  for x in 0..w {
   let dx = (x as f64 + 0.5) - cx - s.tx;
   let dy = (y as f64 + 0.5) - cy - s.ty;
   // R(-rot) * (dx, dy): cos stays, sin flips sign.
   let rx = cx + s.cos * dx + s.sin * dy;
   let ry = cy - s.sin * dx + s.cos * dy;
   let fx = (rx - 0.5).clamp(0.0, (w - 1) as f64);
   let fy = (ry - 0.5).clamp(0.0, (h - 1) as f64);
   let x0 = fx as usize; let y0 = fy as usize;
   let x1 = (x0 + 1).min(w - 1); let y1 = (y0 + 1).min(h - 1);
   let ax = fx - x0 as f64; let ay = fy - y0 as f64;
   for c in 0..4 {
    let v = src[(y0 * w + x0) * 4 + c] as f64 * (1.0 - ax) * (1.0 - ay)
     + src[(y0 * w + x1) * 4 + c] as f64 * ax * (1.0 - ay)
     + src[(y1 * w + x0) * 4 + c] as f64 * (1.0 - ax) * ay
     + src[(y1 * w + x1) * 4 + c] as f64 * ax * ay;
    acc[(y * w + x) * 4 + c] += v as f32;
   }
  }
 }
}
/// Average K warped copies of one frame. `samples` holds per-sample (tx_px, ty_px, rot).
fn render_blurred(src: &[u8], w: usize, h: usize, samples: &[(f64, f64, f64)]) -> Vec<u8> {
 let mut acc = vec![0f32; w * h * 4];
 for &(tx, ty, rot) in samples {
  warp_add(&mut acc, src, w, h, &sample_params(tx, ty, rot));
 }
 let k = samples.len().max(1) as f32;
 acc.into_iter().map(|v| (v / k).round().clamp(0.0, 255.0) as u8).collect()
}
#[cfg(any(target_os = "ios", target_os = "macos"))]
fn vf_arg(tone: &Option<String>, rest: &str) -> String {
 match tone { Some(t) => format!("{t},{rest}"), None => rest.to_owned() }
}
#[cfg(any(target_os = "ios", target_os = "macos"))]
/// Spawn ffmpeg with piped stdout/stderr; stderr is drained on a thread.
fn spawn_piped(bin: &Path, args: &[String]) -> R<(Child, BufReader<std::process::ChildStdout>, std::thread::JoinHandle<String>)> {
 let mut child = background_command(bin).args(args).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().map_err(err)?;
 let Some(stdout) = child.stdout.take() else { let _=child.kill(); return Err("missing child stdout".into()) };
 let Some(mut stderr) = child.stderr.take() else { let _=child.kill(); return Err("missing child stderr".into()) };
 let stdout = BufReader::new(stdout);
 let log = std::thread::spawn(move || { let mut s = String::new(); let _ = stderr.read_to_string(&mut s); s });
 Ok((child, stdout, log))
}
#[cfg(any(target_os = "ios", target_os = "macos"))]
/// Read one exact frame; Ok(false) on clean EOF, Err on truncated input.
fn read_frame(r: &mut impl Read, buf: &mut [u8]) -> R<bool> {
 let mut off = 0;
 while off < buf.len() {
  match r.read(&mut buf[off..]).map_err(err)? {
   0 if off == 0 => return Ok(false),
   0 => return Err("ffmpeg ended mid-frame".into()),
   n => off += n,
  }
 }
 Ok(true)
}
#[cfg(any(target_os = "ios", target_os = "macos"))]
fn render(job: &Job, app: &AppHandle, req: &Request, source: &serde_json::Value, duration: f64, out: &PathBuf) -> R<()> {
 let r = render_inner(job, app, req, source, duration, out);
 for mut c in job.take_children() { let _ = c.kill(); }
 r
}
#[cfg(any(target_os = "ios", target_os = "macos"))]
fn render_inner(job: &Job, app: &AppHandle, req: &Request, source: &serde_json::Value, duration: f64, out: &PathBuf) -> R<()> {
 let strength = req.strength;
 let k = 4 + (strength * 4.0).round() as usize; // 4..=8 samples per frame
 let w = source["w"].as_u64().unwrap_or(0) as usize;
 let h = source["h"].as_u64().unwrap_or(0) as usize;
 if w == 0 || h == 0 { return Err("Expected video".into()); }
 let fps = source["fps"].as_f64().filter(|f| f.is_finite() && *f > 0.0).unwrap_or(30.0);
 let tone: Option<String> = req.tone_map.clone().filter(|s| !s.is_empty());
 let bin = sidecar("ffmpeg");
 // Pass A: small RGBA at source fps for Vision motion estimation.
 let sw = 192usize; let sh = (192 * h / w).max(1);
 let vf = vf_arg(&tone, &format!("scale={sw}:{sh}:flags=bicubic,format=rgba"));
 let a_args = vec!["-v".to_owned(), "error".into(), "-nostdin".into(), "-y".into(), "-i".into(), req.path.clone(),
  "-map".into(), "0:V:0".into(), "-an".into(), "-sn".into(), "-dn".into(),
  "-vf".into(), vf, "-c:v".into(), "rawvideo".into(), "-pix_fmt".into(), "rgba".into(), "-f".into(), "rawvideo".into(), "pipe:1".into()];
 let (dec, mut dec_out, dec_log) = spawn_piped(&bin, &a_args)?;
 job.push_child(dec)?;
 // Stream in chunks of 24 new frames with 1-frame overlap; only ~25 small frames in memory.
 let est = ((duration * fps).round() as usize).max(1);
 let mut motions: Vec<(f64, f64, f64)> = vec![];
 let mut prev: Option<Vec<u8>> = None;
 let fl = sw * sh * 4;
 loop {
  job.check()?;
  let mut chunk: Vec<Vec<u8>> = Vec::with_capacity(24);
  for _ in 0..24 {
   let mut buf = vec![0u8; fl];
   if !read_frame(&mut dec_out, &mut buf)? { break; }
   chunk.push(buf);
  }
  if chunk.is_empty() { break; }
  let done = chunk.len() < 24;
  let mut refs: Vec<&[u8]> = Vec::with_capacity(chunk.len() + 1);
  if let Some(p) = &prev { refs.push(p); }
  for f in &chunk { refs.push(f); }
  let mv = pair_motion(sw, sh, &refs).map_err(|e| {
   if e.contains("-6662") { "flow: Vision unavailable in this sandbox (IOSurface -6662)".to_owned() } else { e }
  })?;
  for &(tx, ty, rot, conf) in &mv {
   // Every pair in this window is new: the previous chunk ended at `prev`.
   if conf < 0.2 { motions.push((0.0, 0.0, 0.0)); } else { motions.push((tx, ty, rot)); }
  }
  job.report(app, 0.3 * (motions.len() as f64 / est as f64));
  prev = chunk.last().cloned();
  if done { break; }
 }
 drop(dec_out);
 let mut dec = job.take_children().pop().ok_or("motion blur decoder lost")?;
 let status = dec.wait().map_err(err)?;
 let dec_log = dec_log.join().unwrap_or_default();
 if job.cancelled() { return Err("cancelled".into()); }
 if !status.success() { return Err(format!("{status}\n{}", tail(&dec_log))); }
 // m[i] = motion i->i+1; last frame copies the previous pair (zero for a still).
 let mut m = motions;
 if m.is_empty() { m.push((0.0, 0.0, 0.0)); }
 job.report(app, 0.3);
 // Pass B: full-res RGBA through stdin, warped average per frame, x264 out like stabilize.
 let vf_b = vf_arg(&tone, "format=rgba");
 let d_args: Vec<String> = ["-v", "error", "-nostdin", "-y", "-i", &req.path, "-map", "0:V:0", "-an", "-sn", "-dn",
  "-vf", &vf_b, "-c:v", "rawvideo", "-pix_fmt", "rgba", "-f", "rawvideo", "pipe:1"].into_iter().map(str::to_owned).collect();
 let (fdec, mut full_out, full_log) = spawn_piped(&bin, &d_args)?;
 let mut e_args: Vec<String> = ["-v", "error", "-nostats", "-progress", "pipe:1", "-y",
  "-f", "rawvideo", "-pix_fmt", "rgba", "-s", &format!("{w}x{h}"), "-framerate", &fps.to_string(),
  "-i", "pipe:0", "-map", "0:V", "-an", "-sn", "-dn",
  "-c:v", "libx264", "-preset", "veryfast", "-crf", "16", "-pix_fmt", "yuv420p", "-threads", "2",
  "-map_chapters", "-1", "-fps_mode", "passthrough", "-enc_time_base:v", "-1", "-movflags", "+faststart"]
  .into_iter().map(str::to_owned).collect();
 if tone.is_some() {
  e_args.extend(["-color_primaries", "bt709", "-color_trc", "bt709", "-colorspace", "bt709", "-color_range", "tv"].into_iter().map(str::to_owned));
 }
 e_args.push(out.to_string_lossy().into_owned());
 let mut enc = background_command(&bin).args(&e_args).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().map_err(err)?;
 let Some(mut ein) = enc.stdin.take() else { let _=enc.kill(); return Err("missing encoder stdin".into()) };
 let Some(eout) = enc.stdout.take() else { let _=enc.kill(); return Err("missing encoder stdout".into()) };
 let Some(mut eerr) = enc.stderr.take() else { let _=enc.kill(); return Err("missing encoder stderr".into()) };
 let eout = BufReader::new(eout);
 let elog = std::thread::spawn(move || { let mut s = String::new(); let _ = eerr.read_to_string(&mut s); s });
 let job_id = job.id.clone();
 let app_b = app.clone();
 let prog = std::thread::spawn(move || {
  for line in eout.lines().map_while(Result::ok) {
   if let Some(us) = line.strip_prefix("out_time_us=").and_then(|s| s.parse::<f64>().ok()) {
    let p = if duration > 0.0 { (us / 1e6 / duration).clamp(0.0, 0.99) } else { 0.0 };
    let _ = app_b.emit("video-mblur-progress", json!({ "job": job_id, "p": 0.3 + 0.7 * p }));
   }
  }
 });
 job.push_child(fdec)?;
 job.push_child(enc)?;
 let ffl = w * h * 4;
 let mut frame = vec![0u8; ffl];
 let mut idx = 0usize;
 loop {
  job.check()?;
  if !read_frame(&mut full_out, &mut frame)? { break; }
  let (tx, ty, rot) = m[idx.min(m.len() - 1)];
  let samples: Vec<(f64, f64, f64)> = (0..k).map(|i| {
   let s = (i as f64 / (k - 1) as f64 - 0.5) * strength;
   (tx * s * w as f64, ty * s * h as f64, rot * s)
  }).collect();
  let blurred = render_blurred(&frame, w, h, &samples);
  if ein.write_all(&blurred).is_err() {
   job.check()?;
   return Err("motion blur encoder closed".into());
  }
  idx += 1;
 }
 drop(ein);
 drop(full_out);
 prog.join().ok();
 let mut children = job.take_children();
 let mut enc = children.pop().ok_or("motion blur encoder lost")?;
 let mut fdec = children.pop().ok_or("motion blur decoder lost")?;
 let estatus = enc.wait().map_err(err)?;
 let dstatus = fdec.wait().map_err(err)?;
 let el = elog.join().unwrap_or_default();
 let fl = full_log.join().unwrap_or_default();
 if job.cancelled() { return Err("cancelled".into()); }
 if !estatus.success() { return Err(format!("{estatus}\n{}", tail(&el))); }
 if !dstatus.success() { return Err(format!("{dstatus}\n{}", tail(&fl))); }
 Ok(())
}
#[cfg(not(any(target_os = "ios", target_os = "macos")))]
fn render(_job: &Job, _app: &AppHandle, _req: &Request, _source: &serde_json::Value, _duration: f64, _out: &PathBuf) -> R<()> {
 Err("unsupported".into())
}
#[tauri::command]
pub async fn video_mblur(app:AppHandle,srv:State<'_,Arc<MediaServer>>,request:Request,job:String)->R<serde_json::Value>{
 if !request.strength.is_finite()||!(0.0..=1.0).contains(&request.strength){return Err("Invalid motion blur strength".into())}
 let srv=srv.inner().clone();let job=Job::start(job)?;
 tauri::async_runtime::spawn_blocking(move||{
  let source_key=media_source_key(&request.path)?;if request.source_key.as_ref().is_some_and(|k|*k!=source_key){return Err("Source changed".into())}
  let source=probe_one(&request.path)?;if source["kind"]!="video"{return Err("Expected video".into())}
  let strength=request.strength;let key=proxy_hash(("mblur-v1",&source_key,(strength*1000.0).round() as u16,&request.tone_map));let dir=app.path().app_data_dir().map_err(err)?.join("mblur");let out=dir.join(format!("{key}.mp4"));
  if !out.is_file(){let _guard=loop{job.check()?;match LOCK.try_lock(){Ok(g)=>break g,Err(std::sync::TryLockError::WouldBlock)=>std::thread::sleep(Duration::from_millis(50)),Err(e)=>return Err(err(e))}};if !out.is_file(){fs::create_dir_all(&dir).map_err(err)?;let duration=source["dur"].as_f64().unwrap_or(0.0);let tmp=out.with_extension(format!("{}.part.mp4", std::process::id()));let result=render(&job,&app,&request,&source,duration,&tmp);if result.is_ok(){if let Err(e)=fs::rename(&tmp,&out){let _=fs::remove_file(&tmp);return Err(err(e));}}else{let _=fs::remove_file(&tmp);result?;}
  }}job.check()?;if media_source_key(&request.path)?!=source_key{return Err("Source changed".into())}let path=out.to_string_lossy().into_owned();srv.allow(&path);let _=app.emit("video-mblur-progress",json!({"job":job.id,"p":1}));Ok(json!({"path":path}))
 }).await.map_err(err)?
}
#[cfg(test)]
mod tests {
 use super::*;
 #[test]
 fn single_pixel_spreads_into_row() {
  let (w, h) = (9usize, 1usize);
  let mut src = vec![0u8; w * h * 4];
  src[4 * 4..4 * 4 + 4].copy_from_slice(&[255, 255, 255, 255]);
  // K = 3 samples shifting the frame by -1, 0, +1 px.
  let samples = [(-1.0, 0.0, 0.0), (0.0, 0.0, 0.0), (1.0, 0.0, 0.0)];
  let out = render_blurred(&src, w, h, &samples);
  let px = |x: usize| out[x * 4];
  assert_eq!(px(3), 85);
  assert_eq!(px(4), 85);
  assert_eq!(px(5), 85);
  for x in [0, 1, 2, 6, 7, 8] { assert_eq!(px(x), 0, "x={x}"); }
  let sum: u32 = (0..w).map(|x| px(x) as u32).sum();
  assert_eq!(sum, 255);
 }
}
