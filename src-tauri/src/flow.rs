use tauri::ipc::{Request, Response};

type R<T> = Result<T, String>;

#[tauri::command]
pub async fn flow_raw(request: Request<'_>) -> R<Response> {
    let header = |key: &str| -> R<u32> {
        request.headers().get(key).and_then(|v| v.to_str().ok()).and_then(|v| v.parse().ok())
            .ok_or_else(|| format!("flow: missing or invalid {key} header"))
    };
    let (w, h, n) = (header("w")? as usize, header("h")? as usize, header("n")? as usize);
    if w == 0 || h == 0 || w > 4096 || h > 4096 || !(2..=64).contains(&n) { return Err("flow: invalid dimensions or frame count".into()); }
    // Bound the allocation before copying the body for the blocking thread: the
    // page sends ~160 px frames in batches of 24, far below either cap.
    const MAX_FRAME_PIXELS: usize = 4096 * 4096;
    const MAX_TOTAL_BYTES: usize = 256 * 1024 * 1024;
    let pixels = w.checked_mul(h).ok_or("flow: dimensions overflow")?;
    if pixels > MAX_FRAME_PIXELS { return Err("flow: frame too large".into()); }
    let frame_len = pixels.checked_mul(4).ok_or("flow: dimensions overflow")?;
    let tauri::ipc::InvokeBody::Raw(raw) = request.body() else { return Err("flow: expected raw RGBA frames".into()); };
    let total = frame_len.checked_mul(n).ok_or("flow: input size overflow")?;
    if total > MAX_TOTAL_BYTES { return Err("flow: input too large".into()); }
    if raw.len() != total { return Err("flow: body length does not match w, h, and n".into()); }
    let bytes = raw.clone();
    tauri::async_runtime::spawn_blocking(move || -> R<Response> {
        #[cfg(any(target_os = "ios", target_os = "macos"))]
        { apple::process(w, h, n, &bytes) }
        #[cfg(not(any(target_os = "ios", target_os = "macos")))]
        { let _ = (w, h, n, bytes); Err("unsupported".into()) }
    }).await.map_err(|e| format!("flow: worker failed: {e}"))?
}

#[cfg(any(target_os = "ios", target_os = "macos"))]
mod apple {
    use super::*;
    use objc2::{rc::Retained, AllocAnyThread};
    use objc2_core_foundation::{CFDictionary, CFType};
    use objc2_core_video::*;
    use objc2_foundation::{NSArray, NSDictionary};
    use objc2_vision::*;
    use std::ptr::NonNull;

    fn cv_error(code: i32, what: &str) -> String { format!("flow: {what} failed (CoreVideo status {code})") }

    fn half_to_f32(bits: u16) -> f32 {
        let sign = ((bits & 0x8000) as u32) << 16;
        let exponent = (bits >> 10) & 0x1f;
        let fraction = (bits & 0x03ff) as u32;
        let value = match exponent {
            0 if fraction == 0 => sign,
            0 => {
                let mut mantissa = fraction;
                let mut e = -14i32;
                while mantissa & 0x400 == 0 { mantissa <<= 1; e -= 1; }
                mantissa &= 0x3ff;
                sign | (((e + 127) as u32) << 23) | (mantissa << 13)
            }
            0x1f => sign | 0x7f80_0000 | (fraction << 13),
            _ => sign | (((exponent as u32 + 112) as u32) << 23) | (fraction << 13),
        };
        f32::from_bits(value)
    }

    fn fourcc(value: u32) -> String {
        value.to_be_bytes().iter().map(|b| if b.is_ascii_graphic() { *b as char } else { '.' }).collect()
    }

    fn pixel(w: usize, h: usize, rgba: &[u8]) -> R<Retained<CVPixelBuffer>> {
        let mut out: *mut CVPixelBuffer = std::ptr::null_mut();
        // Vision's optical flow request requires IOSurface-backed input buffers.
        // Match Swift's [kCVPixelBufferIOSurfacePropertiesKey: [:]] attributes.
        let iosurface_properties = CFDictionary::<CFType, CFType>::empty();
        let keys = [unsafe { kCVPixelBufferIOSurfacePropertiesKey }];
        let values = [&*iosurface_properties];
        let attributes = CFDictionary::from_slices(&keys, &values);
        let attributes: &CFDictionary = attributes.as_ref();
        let status = unsafe { CVPixelBufferCreate(None, w, h, kCVPixelFormatType_32BGRA, Some(attributes), NonNull::from(&mut out)) };
        if status != kCVReturnSuccess { return Err(cv_error(status, "pixel buffer allocation")); }
        let buffer = unsafe { Retained::retain(out).ok_or("flow: CoreVideo returned a null pixel buffer")? };
        let status = unsafe { CVPixelBufferLockBaseAddress(&buffer, CVPixelBufferLockFlags::empty()) };
        if status != kCVReturnSuccess { return Err(cv_error(status, "pixel buffer lock")); }
        let base = unsafe { CVPixelBufferGetBaseAddress(&buffer).cast::<u8>() };
        let stride = unsafe { CVPixelBufferGetBytesPerRow(&buffer) };
        if base.is_null() || stride < w * 4 {
            unsafe { CVPixelBufferUnlockBaseAddress(&buffer, CVPixelBufferLockFlags::empty()); }
            return Err("flow: invalid CoreVideo pixel buffer layout".into());
        }
        for y in 0..h { for x in 0..w {
            let si = (y * w + x) * 4; let di = y * stride + x * 4;
            unsafe { *base.add(di) = rgba[si + 2]; *base.add(di + 1) = rgba[si + 1]; *base.add(di + 2) = rgba[si]; *base.add(di + 3) = rgba[si + 3]; }
        }}
        unsafe { CVPixelBufferUnlockBaseAddress(&buffer, CVPixelBufferLockFlags::empty()); }
        Ok(buffer)
    }

    pub(super) fn fit(samples: &[(f64, f64, f64, f64)]) -> (f64, f64, f64, f64, f64) {
        if samples.is_empty() { return (0., 0., 0., 1., 0.); }
        let solve = |s: &[(f64, f64, f64, f64)]| {
            let (mut cx, mut cy, mut ux, mut uy) = (0., 0., 0., 0.);
            for &(x,y,u,v) in s { cx += x; cy += y; ux += u; uy += v; }
            let m = s.len() as f64; cx/=m; cy/=m; ux/=m; uy/=m;
            let (mut a,mut b,mut den)=(0.,0.,0.);
            for &(x,y,u,v) in s { let (x,y,u,v)=(x-cx,y-cy,u-ux,v-uy); a+=x*u+y*v; b+=x*v-y*u; den+=x*x+y*y; }
            if den < 1e-9 { return (ux,uy,0.,1.); }
            let (a,b)=(a/den,b/den); (ux-a*cx+b*cy, uy-b*cx-a*cy, b.atan2(a), a.hypot(b))
        };
        let first = solve(samples);
        let mut errors: Vec<(usize,f64)> = samples.iter().enumerate().map(|(i,&(x,y,u,v))| {
            let (tx,ty,rot,scale)=first; let (a,b)=(scale*rot.cos(),scale*rot.sin());
            (i, ((u-(tx+a*x-b*y)).powi(2)+(v-(ty+b*x+a*y)).powi(2)).sqrt())
        }).collect();
        errors.sort_by(|a,b| a.1.total_cmp(&b.1));
        let keep = ((samples.len() * 70 + 99) / 100).max(1);
        let inliers: Vec<_> = errors.iter().take(keep).map(|&(i,_)| samples[i]).collect();
        let (tx,ty,rot,scale)=solve(&inliers);
        (tx,ty,rot,scale,inliers.len() as f64 / samples.len() as f64)
    }

    /// Vision motion for one consecutive pair. Returns the fitted similarity
    /// (tx_px, ty_px, rot, conf) plus the per-cell flow grid in pixels.
    /// `revision` carries the Revision1 fallback across pairs so the first
    /// failure retries once and later pairs reuse the working revision.
    fn pair_full(w: usize, h: usize, from: &[u8], to: &[u8], revision: &mut bool) -> R<((f64,f64,f64,f64,f64), Vec<(f64,f64)>)> {
        let gw=32usize; let gh=((32.0*h as f64/w as f64).round() as usize).max(1);
        let from_buf=pixel(w,h,from)?;
        let to_buf=pixel(w,h,to)?;
        let request=unsafe { VNGenerateOpticalFlowRequest::initWithTargetedCVPixelBuffer_options(VNGenerateOpticalFlowRequest::alloc(), &to_buf, &NSDictionary::new()) };
        if *revision { unsafe { request.setRevision(VNGenerateOpticalFlowRequestRevision1); } }
        unsafe { request.setComputationAccuracy(VNGenerateOpticalFlowRequestComputationAccuracy::Medium); }
        let handler=unsafe { VNImageRequestHandler::initWithCVPixelBuffer_options(VNImageRequestHandler::alloc(), &from_buf, &NSDictionary::new()) };
        let requests = NSArray::from_retained_slice(&[request.clone().into_super().into_super().into_super()]);
        if let Err(first_error) = handler.performRequests_error(&requests) {
            if *revision { return Err(format!("flow: Vision request failed: {}", first_error.localizedDescription())); }
            unsafe { request.setRevision(VNGenerateOpticalFlowRequestRevision1); }
            handler.performRequests_error(&requests).map_err(|e| format!("flow: Vision request failed: {} (default revision: {})", e.localizedDescription(), first_error.localizedDescription()))?;
            *revision = true;
        }
        let obs=unsafe { request.results() }.and_then(|x| x.firstObject()).ok_or("flow: Vision returned no flow observation")?;
        let flow=unsafe { obs.pixelBuffer() };
        let status=unsafe { CVPixelBufferLockBaseAddress(&flow, CVPixelBufferLockFlags::empty()) };
        if status != kCVReturnSuccess { return Err(cv_error(status,"flow buffer lock")); }
        let fw=unsafe{CVPixelBufferGetWidth(&flow)}; let fh=unsafe{CVPixelBufferGetHeight(&flow)};
        let stride=unsafe{CVPixelBufferGetBytesPerRow(&flow)}; let base=unsafe{CVPixelBufferGetBaseAddress(&flow).cast::<u8>()};
        let format=unsafe{CVPixelBufferGetPixelFormatType(&flow)};
        let bpp=match format { kCVPixelFormatType_TwoComponent32Float => 8, kCVPixelFormatType_TwoComponent16Half => 4, other => {
            unsafe{CVPixelBufferUnlockBaseAddress(&flow,CVPixelBufferLockFlags::empty());}
            return Err(format!("flow: unsupported Vision flow pixel format '{}' (0x{other:08x})", fourcc(other)));
        }};
        if base.is_null() || fw==0 || fh==0 || stride < fw*bpp { unsafe{CVPixelBufferUnlockBaseAddress(&flow,CVPixelBufferLockFlags::empty());} return Err("flow: invalid Vision flow buffer".into()); }
        let mut grid=Vec::with_capacity(gw*gh); let mut samples=Vec::with_capacity(gw*gh);
        for gy in 0..gh { for gx in 0..gw {
            let x=((gx as f64+0.5)*fw as f64/gw as f64) as usize; let y=((gy as f64+0.5)*fh as f64/gh as f64) as usize;
            let p=unsafe{base.add(y.min(fh-1)*stride+x.min(fw-1)*bpp)};
            let (dx,dy)=if bpp==8 {
                (f32::from_ne_bytes(unsafe{std::slice::from_raw_parts(p,4)}.try_into().unwrap()) as f64,
                 f32::from_ne_bytes(unsafe{std::slice::from_raw_parts(p.add(4),4)}.try_into().unwrap()) as f64)
            } else {
                (half_to_f32(u16::from_ne_bytes(unsafe{std::slice::from_raw_parts(p,2)}.try_into().unwrap())) as f64,
                 half_to_f32(u16::from_ne_bytes(unsafe{std::slice::from_raw_parts(p.add(2),2)}.try_into().unwrap())) as f64)
            };
            let dx=dx*w as f64/fw as f64; let dy=dy*h as f64/fh as f64;
            grid.push((dx,dy)); samples.push((((gx as f64+0.5)*w as f64/gw as f64)-w as f64/2.,((gy as f64+0.5)*h as f64/gh as f64)-h as f64/2.,dx,dy));
        }}
        unsafe{CVPixelBufferUnlockBaseAddress(&flow,CVPixelBufferLockFlags::empty());}
        let (tx,ty,rot,scale,conf)=fit(&samples);
        Ok(((tx,ty,rot,scale,conf), grid))
    }

    fn pairs_full(w: usize, h: usize, frames: &[&[u8]]) -> R<Vec<((f64,f64,f64,f64,f64), Vec<(f64,f64)>)>> {
        let mut revision = false;
        let mut out = Vec::with_capacity(frames.len().saturating_sub(1));
        for pair in 0..frames.len().saturating_sub(1) {
            out.push(pair_full(w, h, frames[pair], frames[pair + 1], &mut revision)?);
        }
        Ok(out)
    }

    /// Per consecutive pair (tx, ty, rot, conf): tx/ty as fractions of
    /// width/height, positive tx = content moves right from frame i to i+1.
    pub(crate) fn pair_motion(w: usize, h: usize, frames: &[&[u8]]) -> R<Vec<(f64,f64,f64,f64)>> {
        pairs_full(w, h, frames).map(|pairs| pairs.into_iter().map(|((tx,ty,rot,_,conf),_)|
            (tx/w as f64, ty/h as f64, rot, conf)).collect())
    }

    pub fn process(w: usize, h: usize, n: usize, bytes: &[u8]) -> R<Response> {
        let gw=32usize; let gh=((32.0*h as f64/w as f64).round() as usize).max(1);
        let fl=w*h*4;
        let frames: Vec<&[u8]> = (0..n).map(|i| &bytes[i*fl..(i+1)*fl]).collect();
        // Single code path with pair_motion: same estimation, plus the wire extras.
        let pairs = pairs_full(w, h, &frames)?;
        let mut out=Vec::with_capacity(8+(n-1)*(20+gw*gh*8));
        out.extend_from_slice(&(gw as f32).to_le_bytes()); out.extend_from_slice(&(gh as f32).to_le_bytes());
        for ((tx,ty,rot,scale,conf), grid) in &pairs {
            for value in [*tx/w as f64,*ty/h as f64,*rot,*scale,*conf] { out.extend_from_slice(&(value as f32).to_le_bytes()); }
            for &(dx,dy) in grid { out.extend_from_slice(&((dx/w as f64) as f32).to_le_bytes()); out.extend_from_slice(&((dy/h as f64) as f32).to_le_bytes()); }
        }
        Ok(Response::new(out))
    }
}

#[cfg(any(target_os = "ios", target_os = "macos"))]
pub(crate) use apple::pair_motion;

#[cfg(not(any(target_os = "ios", target_os = "macos")))]
pub(crate) fn pair_motion(_w: usize, _h: usize, _frames: &[&[u8]]) -> R<Vec<(f64, f64, f64, f64)>> {
    Err("unsupported".into())
}

#[cfg(all(test, any(target_os = "ios", target_os = "macos")))]
mod tests {
    use super::apple::fit;
    #[test]
    fn positive_translation_fit() {
        let s: Vec<_>=(0..64).map(|i| { let x=(i%8) as f64*10.; let y=(i/8) as f64*10.; (x,y,x+5.,y) }).collect();
        let (tx,ty,_,_,conf)=fit(&s);
        assert!((tx-5.).abs()<1e-5,"tx={tx}"); assert!(ty.abs()<1e-5); assert!(conf>0.69);
    }
}

#[cfg(all(test, target_os = "macos"))]
mod macos_vision_tests {
    use super::apple::process;
    use tauri::ipc::IpcResponse;

    #[test]
    fn vision_flow_reports_forward_positive_translation() {
        let (w, h) = (192usize, 108usize);
        let (shift_x, shift_y) = (6usize, 3usize);
        let mut first = vec![0u8; w * h * 4];
        for y in 0..h {
            for x in 0..w {
                // Several incommensurate smooth waves provide texture at multiple scales.
                let v = (128.0
                    + 42.0 * (x as f64 * 0.19).sin()
                    + 37.0 * (y as f64 * 0.23).cos()
                    + 29.0 * ((x + 2 * y) as f64 * 0.11).sin())
                    .round()
                    .clamp(0.0, 255.0) as u8;
                let i = (y * w + x) * 4;
                first[i..i + 4].copy_from_slice(&[v, v.wrapping_add((x % 31) as u8), v.wrapping_add((y % 29) as u8), 255]);
            }
        }
        let mut second = vec![0u8; w * h * 4];
        for y in 0..h {
            for x in 0..w {
                let sx = x.saturating_sub(shift_x).min(w - 1);
                let sy = y.saturating_sub(shift_y).min(h - 1);
                let dst = (y * w + x) * 4;
                let src = (sy * w + sx) * 4;
                second[dst..dst + 4].copy_from_slice(&first[src..src + 4]);
            }
        }
        let mut frames = first;
        frames.extend_from_slice(&second);

        // Exercise the same Vision implementation and output conversion as flow_raw,
        // while avoiding the IPC wrapper.
        let response = process(w, h, 2, &frames).expect("Vision optical flow should succeed");
        let tauri::ipc::InvokeResponseBody::Raw(bytes) = response.body().unwrap() else {
            panic!("flow response should be raw bytes");
        };
        let read_f32 = |offset: usize| f32::from_le_bytes(bytes[offset..offset + 4].try_into().unwrap()) as f64;
        let tx = read_f32(8);
        let ty = read_f32(12);
        let conf = read_f32(24);
        let expected_x = shift_x as f64 / w as f64;
        let expected_y = shift_y as f64 / h as f64;
        assert!((tx - expected_x).abs() <= expected_x * 0.30, "tx={tx}, expected {expected_x}");
        assert!((ty - expected_y).abs() <= expected_y * 0.30, "ty={ty}, expected {expected_y}");
        assert!(conf > 0.5, "conf={conf}");
        eprintln!("Vision translation: tx={tx:.6}, ty={ty:.6}, conf={conf:.3}");
    }
}
