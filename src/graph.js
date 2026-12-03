// Project JSON -> ffmpeg arguments. Pure; runs in the app and in test/selftest.js.
(function (root) {
  const S = typeof module !== 'undefined' && module.exports ? require('./shared') : root.MaqtoShared;
  const num = S.num;
  const f3 = v => (+v).toFixed(3);
  const signed = v => (v >= 0 ? '+' : '-') + Math.abs(v).toFixed(3);

  function atempo(sp) {
    const f = [];
    let s = sp;
    while (s > 2) { f.push('atempo=2'); s /= 2; }
    while (s < 0.5) { f.push('atempo=0.5'); s /= 0.5; }
    if (Math.abs(s - 1) > 1e-6) f.push('atempo=' + +s.toFixed(6));
    return f;
  }

  function audible(p, it) {
    const m = it.media && p.media[it.media];
    return !!m && !it.muted && (it.kf?.volume?.length || num(it.volume, 1) > 0) &&
      (m.kind === 'audio' || (m.kind === 'video' && m.hasAudio));
  }

  const ENCODERS = {
    h264: q => ['-c:v', 'libx264', '-preset', 'medium', '-crf', String({ low: 23, rec: 18, high: 14 }[q] ?? 18), '-pix_fmt', 'yuv420p'],
    hevc: q => ['-c:v', 'libx265', '-preset', 'medium', '-crf', String({ low: 26, rec: 20, high: 16 }[q] ?? 20), '-pix_fmt', 'yuv420p', '-tag:v', 'hvc1'],
    h264_hw: q => ['-c:v', 'h264_videotoolbox', '-q:v', String({ low: 50, rec: 65, high: 80 }[q] ?? 65), '-pix_fmt', 'yuv420p'],
    hevc_hw: q => ['-c:v', 'hevc_videotoolbox', '-q:v', String({ low: 50, rec: 65, high: 80 }[q] ?? 65), '-pix_fmt', 'yuv420p', '-tag:v', 'hvc1'],
    prores: () => ['-c:v', 'prores_ks', '-profile:v', '2', '-pix_fmt', 'yuv422p10le',
      '-bsf:v', 'prores_metadata=color_primaries=bt709:color_trc=bt709:colorspace=bt709'], // tag frame headers as well as the MOV container
    // alpha formats: see ALPHA. GIF and image sequences have no audio; GIF palette passes live in the graph.
    prores4444: () => ['-c:v', 'prores_ks', '-profile:v', '4444', '-pix_fmt', 'yuva444p10le',
      '-bsf:v', 'prores_metadata=color_primaries=bt709:color_trc=bt709:colorspace=bt709'],
    vp9a: q => ['-c:v', 'libvpx-vp9', '-pix_fmt', 'yuva420p', '-b:v', '0', '-crf', String({ low: 38, rec: 32, high: 26 }[q] ?? 32), '-auto-alt-ref', '0', '-row-mt', '1'], // alt-ref frames drop alpha
    gif: () => ['-c:v', 'gif', '-loop', '0'],
    png: () => ['-c:v', 'png', '-pix_fmt', 'rgba'],
    jpg: () => ['-c:v', 'mjpeg', '-q:v', '2', '-pix_fmt', 'yuvj420p'],
    proxy: () => ['-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '24', '-g', '12', '-pix_fmt', 'yuv420p'], // preview only: quick to make, quick to seek
  };
  const ALPHA = { prores4444: 'yuva444p10le', vp9a: 'yuva420p', png: 'rgba' }; // codec -> pixel format that keeps alpha
  const STILLS = ['gif', 'png', 'jpg']; // no audio track, no colour tags
  const SDR_TAGS = ['-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709', '-color_range', 'tv'];
  const LOUDNESS_TARGETS = [-14, -16, -23];

  function loudnormFilter(target, stats) {
    if (!LOUDNESS_TARGETS.includes(target)) return '';
    const base = `loudnorm=I=${target}:TP=-1:LRA=11`;
    if (!stats) return base + ':print_format=json';
    if (stats.input_i === '-inf') return '';
    const fields = [
      ['measured_I', 'input_i', -99, 0], ['measured_TP', 'input_tp', -99, 99],
      ['measured_LRA', 'input_lra', 0, 99], ['measured_thresh', 'input_thresh', -99, 0],
      ['offset', 'target_offset', -99, 99],
    ];
    const measured = fields.map(([option, key, min, max]) => {
      const value = Number(stats[key]);
      if (!Number.isFinite(value)) throw new Error('Invalid loudness analysis');
      return `${option}=${S.clamp(value, min, max)}`;
    });
    return [base, ...measured, 'linear=true'].join(':');
  }

  function toneMap(m) {
    if (m.kind !== 'video' || !m.hdr) return '';
    const input = (m.trc === null ? ':tin=bt2020-10' : '') + (m.primaries === null ? ':pin=bt2020' : '') + (m.matrix === null ? ':min=bt2020nc' : '');
    // BT.2020 with an SDR transfer needs gamut conversion at the original brightness.
    const wideGamutSdr = m.trc !== undefined && m.trc !== 'arib-std-b67' && m.trc !== 'smpte2084';
    const curve = wideGamutSdr ? 'mobius:peak=1' : 'hable';
    return `zscale=t=linear:npl=100${input},format=gbrpf32le,zscale=p=bt709,tonemap=tonemap=${curve}:desat=0,zscale=t=bt709:m=bt709:r=tv,format=yuv420p`;
  }

  // Source time -> clip time. A curve becomes a piecewise-linear setpts over source seconds.
  function timeChain(it, fps, ai) {
    const ch = [];
    if (S.hasCurve(it)) {
      const n = 64, pts = [];
      for (let i = 0; i <= n; i++) pts.push([it.curve.src * i / n, S.ltAt(it, it.curve.src * i / n)]);
      ch.push('setpts=PTS-STARTPTS', `setpts='(${S.pwExpr(pts, 0, false, 'T')})/TB'`);
    } else ch.push(`setpts=(PTS-STARTPTS)/${num(it.speed, 1)}`);
    // smooth slow motion: motion-compensated in-between frames where the clip plays slower than real time
    const slow = S.hasCurve(it) ? it.curve.pts.some(p => p[1] < 1) : num(it.speed, 1) < 1;
    if (it.smooth && slow && !ai) ch.push(`minterpolate=fps=${fps}:mi_mode=mci:mc_mode=aobmc:me_mode=bidir:vsbmc=1`);
    ch.push(`fps=${fps}`);
    return ch;
  }
  // Constant-rate tempo change: keeps pitch (atempo) unless the clip asks for the pitch to follow the speed.
  const tempo = (it, r) => it.pitch ? (Math.abs(r - 1) > 1e-6 ? [`asetrate=${Math.round(48000 * r)}`, 'aresample=48000'] : []) : atempo(r);

  // colour: a baked 3D LUT (advanced colour) or the basic grade as lutrgb + saturation
  function gradeChain(it, g, lut) {
    if (lut) return [`lut3d=file='${lut.replace(/\\/g, '/').replace(/:/g, '\\:').replace(/'/g, '')}':interp=trilinear`]; // trilinear = what the preview's 3D texture does
    if (g.identity) return [];
    const e = c => `'clip(val*${c.slope.toFixed(5)}${signed(c.intercept * 255)},0,255)'`;
    return [`lutrgb=r=${e(g.ch[0])}:g=${e(g.ch[1])}:b=${e(g.ch[2])}`, ...(Math.abs(g.s - 1) > 1e-4 ? [`hue=s=${g.s.toFixed(4)}`] : [])];
  }

  // o: { out, textList (ffconcat path or null), audioOnly, codec }
  function buildArgs(p, o) {
    p = S.expandMulticam(p);
    const W = p.w, H = p.h, fps = p.fps, T = S.projectDur(p);
    if (!(T > 0)) throw new Error('empty timeline');
    const audioOnly = o.audioOnly || o.audioExport || o.loudnessAnalysis;
    const vt = p.tracks.filter(t => t.kind === 'video').map(t => t.id).reverse(); // bottom layer first
    const vis = audioOnly ? [] : p.items
      .filter(i => vt.includes(i.track) && !i.hidden && !i.audioOnly && i.media && p.media[i.media] && p.media[i.media].kind !== 'audio')
      .sort((a, b) => vt.indexOf(a.track) - vt.indexOf(b.track) || a.start - b.start);
    const noAudio = !audioOnly && STILLS.includes(o.codec); // GIF / image sequences: no sound graph at all
    const aud = noAudio ? [] : p.items.filter(i => audible(p, i));

    const alpha = !audioOnly && !!ALPHA[o.codec] && o.transparent !== false;
    const args = ['-y', '-hide_banner', '-nostats'];
    const even = v => Math.max(2, Math.round(v / 2) * 2);
    const fc = [];
    const idx = new Map();
    let n = 0;
    const chapterInput = !audioOnly && o.chapterFile ? n++ : -1;
    if (chapterInput >= 0) args.push('-f', 'ffmetadata', '-i', o.chapterFile);
    const visuals = o.visuals || o.upscales;
    const input = it => {
      if (idx.has(it.id)) return idx.get(it.id);
      const m = p.media[it.media];
      const fill = o.fills?.[it.id], visual = visuals?.[it.id];
      if (!fill && visual?.animatedStill) args.push('-i', visual.path);
      else if (m.kind === 'image') args.push('-loop', '1', '-framerate', String(fps), '-t', f3(it.dur), '-i', fill ? fill.path + '/000000000.png' : visual?.path || m.path);
      else if (fill) args.push('-f', 'concat', '-safe', '0', '-i', fill.manifest);
      else if (visual?.wholeSource) args.push('-ss', f3(num(it.in, 0)), '-t', f3(S.srcLen(it)), '-i', visual.path);
      else if (visual) args.push('-i', visual.path);
      else if (o.rife && o.rife[it.id]) args.push('-i', o.rife[it.id]); // AI copy already covers [in, in + srcLen]
      else args.push('-ss', f3(num(it.in, 0)), '-t', f3(S.srcLen(it)), '-i', m.path);
      idx.set(it.id, n);
      return n++;
    };

    // Combine mattes with the alpha already present in the source.
    const multiplyAlpha = (video, mask, label) => {
      fc.push(`[${video}]split[${label}c][${label}a0]`,
        `[${label}a0]alphaextract[${label}a]`,
        `[${label}a][${mask}]blend=all_mode=multiply[${label}m]`,
        `[${label}c][${label}m]alphamerge[${label}]`);
      return label;
    };

    if (!audioOnly) {
      let base = 'b0';
      fc.push(`color=c=black${alpha ? '@0' : ''}:s=${W}x${H}:r=${fps}:d=${f3(T)},format=${alpha ? 'yuva420p' : 'yuv420p'}[b0]`);
      // text layers (rasterized per group of adjacent text tracks) go in at their track's place in the stack
      const stack = p.tracks.filter(x => x.kind !== 'audio').map(x => x.id).reverse(), pos = id => id == null ? Infinity : stack.indexOf(id);
      const clipBase = it => { const k = p.tracks.filter(x => x.kind !== 'audio'), i = k.findIndex(x => x.id === it.track); return i < 0 ? undefined : k[i + 1]?.id; };
      const clipBases = new Set(vis.filter(i => i.clipBelow).map(clipBase).filter(Boolean));
      const trackList = p.tracks.filter(x => x.kind !== 'audio');
      const clipConsumers = new Map();
      vis.filter(i => i.clipBelow && clipBase(i)).forEach(i => {
        const b = clipBase(i); if (!clipConsumers.has(b)) clipConsumers.set(b, []); clipConsumers.get(b).push(i);
      });
      const visualBases = new Set([...clipBases].filter(id => trackList.find(x => x.id === id)?.kind === 'video' && vis.some(i => i.track === id && !p.media[i.media]?.adj)));
      const visualClear = new Map(), clipMaskUse = new Map();
      for (const id of visualBases) {
        const label = `cb_${id}_0`;
        fc.push(`color=c=black@0:s=${W}x${H}:r=${fps}:d=${f3(T)},format=yuva420p[${label}]`);
        visualClear.set(id, label);
      }
      const baseMasks = new Map();
      const tls = [...(o.textLists || (o.textList ? [{ path: o.textList, track: null }] : [])).map(x => ({ ...x, at: pos(x.track) })),
        ...(o.transLists || []).map(x => ({ ...x, at: pos(x.track) + 0.5 }))].sort((a, b) => a.at - b.at); // a shader transition sits just above its own track
      let tn = 0;
      const flush = before => {
        while (tls.length && tls[0].at < before) {
          const x = tls.shift(), k = n++;
          args.push('-reinit_filter', '0', '-f', 'concat', '-safe', '0', '-i', x.path); // opaque and clear PNGs differ in format: keep one graph
          if (clipBases.has(x.track) && !visualBases.has(x.track)) {
            const consumers = clipConsumers.get(x.track) || [];
            fc.push(`[${k}:v]format=rgba${x.start != null ? `,scale=${W}:${H},setpts=PTS+${f3(x.start)}/TB` : ''},split[tx${tn}][txm${tn}]`, `[txm${tn}]alphaextract[txa${tn}]`);
            const labels = consumers.map((_, q) => `txa${tn}_${q}`);
            if (labels.length > 1) fc.push(`[txa${tn}]split=${labels.length}${labels.map(x => `[${x}]`).join('')}`);
            else if (labels.length === 1) fc.push(`[txa${tn}]copy[${labels[0]}]`);
            consumers.forEach((consumer, q) => clipMaskUse.set(consumer.id, labels[q]));
            baseMasks.set(x.track, `txa${tn}`);
          } else fc.push(`[${k}:v]format=rgba${x.start != null ? `,scale=${W}:${H},setpts=PTS+${f3(x.start)}/TB` : ''}[tx${tn}]`);
          fc.push(`[${base}][tx${tn}]overlay=0:0:eof_action=pass[bt${tn}]`);
          base = `bt${tn++}`;
        }
      };
      vis.forEach((it0, j) => {
        flush(pos(it0.track));
        if (p.media[it0.media].adj) { // adjustment layer: grades / effects everything below it over its own time span
          const ch = [`trim=start=${f3(it0.start)}:end=${f3(it0.start + it0.dur)}`, 'setpts=PTS-STARTPTS',
            ...gradeChain(it0, S.grade(it0), o.luts && o.luts[it0.id]), ...S.fxChain(it0, W, H), 'format=yuva420p'];
          const op = num(it0.opacity, 1), fi = num(it0.fadeIn, 0), fo = num(it0.fadeOut, 0);
          if (op < 1) ch.push(`colorchannelmixer=aa=${op.toFixed(3)}`);
          if (fi > 0) ch.push(`fade=t=in:st=0:d=${f3(fi)}:alpha=1`);
          if (fo > 0) ch.push(`fade=t=out:st=${f3(it0.dur - fo)}:d=${f3(fo)}:alpha=1`);
          ch.push(`setpts=PTS+${f3(it0.start)}/TB`);
          fc.push(`[${base}]split[as${j}][at${j}]`, `[at${j}]${ch.join(',')}[av${j}]`, `[as${j}][av${j}]overlay=0:0:eof_action=pass[b${j + 1}]`);
          base = `b${j + 1}`;
          return;
        }
        const k = input(it0), m = p.media[it0.media], pinned = S.validPin(it0.pin), baked = S.bakeVa(it0, W, H), it = pinned ? { ...it0, x: 0, y: 0, scale: 1, rotate: 0, flipH: false, flipV: false, trk: null, kf: null, _loop: null, va: null, anim: null, out: null, logo: null } : baked, g = S.grade(it), C = S.srcCrop(it, m);
        const baseTrack = clipBase(it0);
        const kf = S.hasKf(it, S.VIS_KF) ? it.kf : null, LP = it._loop ? S.VA_LOOP[it._loop] : null, sm = !it._lin;
        const LK = { scale: 's', rotate: 'r', x: 'dx', y: 'dy' };
        const has = f => !!(kf && kf[f] && kf[f].length) || !!(LP && LP.e[LK[f]]);
        const dyn = kf || LP;
        // property f as an expression of clock tv (off = clip start in that clock): keyframes/static, then the loop on top
        const ex = (f, off, tv, def) => {
          let e = kf && kf[f] && kf[f].length ? S.pwExpr(kf[f], off, sm, tv) : String(num(it[f], def));
          const l = LP && LP.e[LK[f]];
          if (l) {
            const q = l(`(${tv}-${(+off).toFixed(4)})`, it.dur);
            e = f === 'scale' ? `(${e})*(${q})` : f === 'x' ? `(${e})+(${q})*${W}` : f === 'y' ? `(${e})+(${q})*${H}` : `(${e})+(${q})`;
          }
          return e;
        };
        // animated scale: lay out at the largest scale, then shrink per frame
        const smax = (kf && kf.scale ? Math.max(...kf.scale.map(q => q[1])) : num(it.scale, 1)) * (LP && LP.smax || 1);
        const L = S.layout({ ...it, scale: smax }, m, W, H);
        const fill = o.fills?.[it.id], visual = !fill && visuals?.[it.id], ai = !!(o.rife && o.rife[it.id]);
        // RIFE's PNG frames are already tone-mapped. Its RGB-to-YUV encode uses the default BT.601 matrix.
        const color = fill || visual ? '' : ai ? (m.hdr ? 'zscale=min=170m:m=709' : '') : toneMap(m);
        const TI = S.transIn(p, it0), TO = S.transOut(p, it0), d3 = v => (+v).toFixed(4);
        const TIB = TI && !S.GLT.includes(TI.id) ? TI : null, TOB = TO && !S.GLT.includes(TO.id) ? TO : null;
        const hp = TIB ? TIB.d / 2 : 0; // head hold: the incoming clip's first frame, shown over [cut - d/2, cut)
        const ch = visual?.animatedStill ? ['setpts=PTS-STARTPTS', `fps=${fps}`, `trim=duration=${it.dur.toFixed(8)}`]
          : timeChain(it, fps, ai || !!fill || !!visual?.depth || !!visual?.wholeSource);
        const isFilledVideo = fill && m.kind === 'video';
        if (isFilledVideo) {
          ch.splice(-1, 1, `fps=${fps}:round=up`, `trim=duration=${it.dur.toFixed(8)}`);
          ch.unshift("setpts='max(0,PTS-STARTPTS-1)'");
        }
        // centred on the cut: the outgoing side holds its last frame for d/2, the incoming side its
        // first frame for d/2 (its overlay starts d/2 early, below). Stream time t = 0 is the window
        // start, so window-relative expressions keep their form; content-anchored ones shift by hp.
        if (TOB) ch.push(`tpad=stop_mode=clone:stop_duration=${f3(TOB.d / 2)}`);
        if (TIB) ch.push(`tpad=start_mode=clone:start_duration=${f3(hp)}`);
        const factor = visual?.w / m.w || 1;
        const sourceSize = `${m.w * factor}:${m.h * factor}`;
        let vin = `${k}:v`;
        const matte = o.mattes?.[it0.id], object = matte?.object;
        const mt = typeof matte === 'string' ? matte : matte?.background;
        if (object || mt) {
          const colorChain = color ? color + ',' : '';
          if (object) {
            const mi = n++, start = m.kind === 'image' ? 0 : num(it.in, 0);
            const seek = Math.max(0, Math.min(start, object.last) - object.origin);
            const sourceLen = S.srcLen(it);
            const head = Math.min(sourceLen, Math.max(0, object.origin - start));
            const duration = f3(sourceLen + 1 / object.fps);
            args.push('-ss', seek.toFixed(6), '-t', duration, '-i', object.path);
            const pad = `tpad=start_mode=clone:start_duration=${f3(head)}:stop_mode=clone:stop_duration=${duration}`;
            const tail = TOB ? [`tpad=stop_mode=clone:stop_duration=${f3(TOB.d / 2)}`] : [];
            const mHead = TIB ? [`tpad=start_mode=clone:start_duration=${f3(hp)}`] : [];
            const mtTime = [...timeChain({ ...it, smooth: false }, fps, false), ...mHead, ...tail];
            fc.push(`[${k}:v]${colorChain}${ch.join(',')},scale=${sourceSize},format=gbrap[ob${j}]`,
              `[${mi}:v]${pad},trim=duration=${f3(sourceLen)},${mtTime.join(',')},scale=${sourceSize}:in_range=limited:out_range=full,format=gray[om${j}]`);
            if (object.mode === 'pixel' || object.mode === 'pop') {
              const gray = 'colorchannelmixer=.299:.587:.114:0:.299:.587:.114:0:.299:.587:.114';
              const block = ['X', 'Y'].map(v => `floor(${v}/${16 * factor})*${16 * factor}+${7 * factor}`).join(',');
              const pixel = `geq=r='r(${block})':g='g(${block})':b='b(${block})'`;
              const pop = object.mode === 'pop';
              fc.push(`[ob${j}]split[oc${j}][of${j}]`, `[of${j}]${pop ? gray : pixel}[oe${j}]`,
                `[om${j}]format=gbrap[og${j}]`,
                `[${pop ? 'oe' : 'oc'}${j}][${pop ? 'oc' : 'oe'}${j}][og${j}]maskedmerge=planes=7[oo${j}]`);
              // For colour pop the filtered branch carries the original alpha too.
              vin = `oo${j}`;
            } else vin = multiplyAlpha(`ob${j}`, `om${j}`, `oo${j}`);
          }
          if (mt) {
            const mi = n++;
            args.push('-ss', f3(num(it.in, 0)), '-t', f3(S.srcLen(it)), '-i', mt);
            const bgTime = fill ? timeChain(it, fps, false) : ch;
            if (fill && TOB) bgTime.push(`tpad=stop_mode=clone:stop_duration=${f3(TOB.d / 2)}`);
            if (fill && TIB) bgTime.push(`tpad=start_mode=clone:start_duration=${f3(hp)}`);
            fc.push(`[${mi}:v]${bgTime.join(',')},scale=${sourceSize},format=gray[bgm${j}]`);
            if (object) vin = multiplyAlpha(vin, `bgm${j}`, `bgo${j}`);
            else {
              fc.push(`[${k}:v]${colorChain}${ch.join(',')},scale=${sourceSize},format=yuva420p[bg${j}]`);
              if (fill) vin = multiplyAlpha(`bg${j}`, `bgm${j}`, `bgo${j}`);
              else {
                fc.push(`[bg${j}][bgm${j}]alphamerge[bgo${j}]`);
                vin = `bgo${j}`;
              }
            }
          }
          ch.length = 0; ch.push('null');
        } else if (color) ch.unshift(color);
        if (it.logo && it.logo.on) { const b = S.logoBox(it.logo, m); ch.push(`delogo=x=${b.x * factor}:y=${b.y * factor}:w=${b.w * factor}:h=${b.h * factor}`); }
        if (S.hasKey(it)) { const K = it.chroma; ch.push('format=yuva444p', `chromakey=color=${String(K.color || '#00ff00').replace('#', '0x')}:similarity=${num(K.sim, 0.3).toFixed(3)}:blend=${num(K.blend, 0.1).toFixed(3)}`); }
        if (C.any) {
          if (!visual || visual.depth || visual.wholeSource) ch.push(`scale=${sourceSize}`);
          ch.push(`crop=${C.w * factor}:${C.h * factor}:${C.x * factor}:${C.y * factor}`);
        }
        if (it.flipH) ch.push('hflip');
        if (it.flipV) ch.push('vflip');
        ch.push(`scale=${L.sw}:${L.sh}:flags=bicubic`, `crop=${L.cw}:${L.ch}:${L.cx}:${L.cy}`, 'setsar=1');
        ch.push(...gradeChain(it, g, o.luts && o.luts[it0.id]), ...S.fxChain(it, L.cw, L.ch));
        const mk = o.masks && o.masks[it0.id];
        if (mk) { // mask: grey PNG at the box size, its brightness becomes the clip's alpha
          const mi = n++;
          args.push('-loop', '1', '-framerate', String(fps), '-t', f3(it.dur + 3), '-i', mk);
          fc.push(`[${vin}]${ch.join(',')},format=yuva420p[pm${j}]`, `[${mi}:v]scale=${L.cw}:${L.ch},format=gray[mm${j}]`);
          if (object || fill) multiplyAlpha(`pm${j}`, `mm${j}`, `ma${j}`);
          else fc.push(`[pm${j}][mm${j}]alphamerge[ma${j}]`);
          ch.length = 0; ch.push('null');
        }
        ch.push('format=yuva420p');
        if (TI) { // the incoming side: with a head hold, stream t = 0 is the window start, so window-relative forms stay
          const d = TI.d, c = S.TR_DIP[TI.id];
          if (TI.id === 'fade') ch.push(`fade=t=in:st=0:d=${d3(d)}:alpha=1`);
          else if (S.TR_MOVE[TI.id]) ch.push(`fade=t=in:st=${d3(d / 2)}:d=${d3(1 / fps)}:alpha=1`); // new clip takes over at the middle
          else if (c) ch.push(`fade=t=in:st=${d3(d / 2)}:d=${d3(1 / fps)}:alpha=1`, `fade=t=in:st=${d3(d / 2)}:d=${d3(d / 2)}:color=${c.replace('#', '0x')}`);
          else if (S.GLT.includes(TI.id)) ch.push(`fade=t=in:st=${d3(Math.max(0, d / 2 - 1 / fps))}:d=${d3(0.999 / fps)}:alpha=1`); // the rendered frames (centred on the cut) cover it until then
          else if (S.TR_GEQ[TI.id]) ch.push(`geq=lum='lum(X,Y)':cb='cb(X,Y)':cr='cr(X,Y)':a='alpha(X,Y)*(${S.TR_GEQ[TI.id].replace(/P/g, S.easeExpr(`clip(T/${d3(d)},0,1)`))})':enable='lt(t,${d3(d)})'`);
        }
        { // zoom / spin / colour split on either half of a centred transition (t = 0 is the window start)
          const MA = TOB && S.TR_MOVE[TOB.id] && S.TR_MOVE[TOB.id].a, MB = TIB && S.TR_MOVE[TIB.id] && S.TR_MOVE[TIB.id].b;
          const sides = pinned ? [] : [MB && [MB, `clip((t-${d3(TIB.d / 2)})/${d3(TIB.d / 2)},0,1)`, `lt(t,${d3(TIB.d)})`], MA && [MA, `clip((t-${d3(it.dur + hp - TOB.d / 2)})/${d3(TOB.d / 2)},0,1)`, `gte(t,${d3(it.dur + hp - TOB.d / 2)})`]].filter(Boolean);
          const part = (k, def, op) => sides.filter(([M]) => M[k] != null).map(([M, u, on]) => `if(${on},${S.trSub(M[k], u)},${def})`).join(op);
          const Z = part('z', 1, '*'), R = part('r', 0, '+');
          if (Z) ch.push(`scale=w='max(2,trunc(iw*(${Z})/2)*2)':h='max(2,trunc(ih*(${Z})/2)*2)':eval=frame`); // rotate (below) or crop brings it back to the box
          if (Z && !R) ch.push(`crop=${L.cw}:${L.ch}:(iw-ow)/2:(ih-oh)/2`);
          if (R) ch.push(`rotate=a='(${R})*PI/180':ow=${L.cw}:oh=${L.ch}:c=black@0`);
          const G = sides.filter(([M]) => M.rgb).map(([, , on]) => on).join('+');
          if (G) { const px = Math.max(2, Math.round(L.cw * 0.012)); ch.push('format=gbrap', `rgbashift=rh=-${px}:bh=${px}:enable='${G}'`, 'format=yuva420p'); }
        }
        if (TOB && S.TR_DIP[TOB.id]) ch.push(`fade=t=out:st=${f3(it.dur + hp - TOB.d / 2)}:d=${d3(TOB.d / 2)}:color=${S.TR_DIP[TOB.id].replace('#', '0x')}`);
        let ox = L.ox, oy = L.oy;
        const rot = num(it.rotate, 0) * Math.PI / 180;
        // keyframed: rotate on a fixed square canvas first, then shrink per frame (rotate can't take changing sizes)
        let bw = L.cw, bh = L.ch;
        if (dyn && (has('rotate') || rot)) {
          bw = bh = even(Math.hypot(L.cw, L.ch));
          ch.push(`rotate=a='${has('rotate') ? `(${ex('rotate', hp, 't', 0)})*PI/180` : rot.toFixed(6)}':ow=${bw}:oh=${bh}:c=black@0`);
        }
        if (has('opacity')) ch.push(`geq=lum='lum(X,Y)':cb='cb(X,Y)':cr='cr(X,Y)':a='alpha(X,Y)*clip(${S.pwExpr(kf.opacity, hp, sm, 'T')},0,1)'`);
        if (has('scale') && (LP?.e.s || kf.scale.some(q => q[1] !== smax))) {
          const sc = ex('scale', hp, 't', 1);
          ch.push(`scale=w='max(2,trunc(${bw}*(${sc})/${smax}/2)*2)':h='max(2,trunc(${bh}*(${sc})/${smax}/2)*2)':eval=frame`);
          // pad back to a fixed size every frame: overlay keeps stale pixels when its input size changes
          ch.push(`pad=w=${bw}:h=${bh}:x='(ow-iw)/2':y='(oh-ih)/2':color=black@0:eval=frame`);
        }
        if (dyn) {} else if (rot) { // rotate about the box centre; the bigger canvas stays centred on the same point
          const rw = even(Math.abs(L.cw * Math.cos(rot)) + Math.abs(L.ch * Math.sin(rot))), rh = even(Math.abs(L.cw * Math.sin(rot)) + Math.abs(L.ch * Math.cos(rot)));
          ch.push(`rotate=a=${rot.toFixed(6)}:ow=${rw}:oh=${rh}:c=black@0`);
          ox = Math.round(L.ox + (L.cw - rw) / 2); oy = Math.round(L.oy + (L.ch - rh) / 2);
        }
        const opacity = num(it.opacity, 1);
        if (!has('opacity') && opacity < 1) ch.push(`colorchannelmixer=aa=${opacity.toFixed(3)}`);
        const fi = num(it.fadeIn, 0), fo = num(it.fadeOut, 0);
        if (fi > 0) ch.push(`fade=t=in:st=0:d=${f3(fi)}:alpha=1`);
        if (fo > 0) ch.push(`fade=t=out:st=${f3(it.dur + hp - fo)}:d=${f3(fo)}:alpha=1`);
        const rs = pinned ? [] : S.richSegs(it0); // rich animation stretches come as rendered frames: hide the clip under them
        if (rs.length) ch.push(`colorchannelmixer=aa=0:enable='${rs.map(sg => `between(t,${f3(sg[0] + hp)},${f3(sg[0] + hp + S.segFrames(sg, fps) / fps - 0.001)})`).join('+')}'`);
        if (pinned) {
          const q = it0.pin.p, cv = ([x,y]) => [num(x,0)*W, num(y,0)*H];
          const [tl,tr,br,bl] = q.map(cv);
          ch.push(`scale=${W}:${H}:flags=bicubic`, `format=rgba`, `perspective=x0=${tl[0]}:y0=${tl[1]}:x1=${tr[0]}:y1=${tr[1]}:x2=${bl[0]}:y2=${bl[1]}:x3=${br[0]}:y3=${br[1]}:sense=destination:interpolation=linear`, 'format=yuva444p', `geq=lum='lum(X,Y)':cb='cb(X,Y)':cr='cr(X,Y)':a='${S.pinAlphaExpr(q,W,H)}'`);
        }
        ch.push(`setpts=PTS+${f3(it.start - hp)}/TB`);
        fc.push(`[${mk ? `ma${j}` : vin}]${ch.join(',')}[v${j}]`);
        let tx = pinned ? 0 : it.trk ? `'${ox}+${S.trkExpr(it, W, 0)}'` : ox, ty = pinned ? 0 : it.trk ? `'${oy}+${S.trkExpr(it, H, 1)}'` : oy;
        if (dyn) { // centre-based so size changes (scale/rotate canvas) stay anchored
          const px = ex('x', it.start, 't', 0), py = ex('y', it.start, 't', 0);
          tx = `'W/2+(${px})-w/2${it.trk ? '+' + S.trkExpr(it, W, 0) : ''}'`; ty = `'H/2+(${py})-h/2${it.trk ? '+' + S.trkExpr(it, H, 1) : ''}'`;
        }
        // slides move the whole layer: an offset on the overlay position
        const term = (v, add) => typeof v === 'number' ? `'${v}${add}'` : v.slice(0, -1) + add + "'";
        const slide = (s0, d, sign, of) => { const [dx, dy] = S.TR_SLIDE[of], e = S.easeExpr(`clip((t-${d3(s0)})/${d3(d)},0,1)`), f = sign > 0 ? `(1-${e})` : e;
          if (dx) tx = term(tx, `${dx * sign > 0 ? '+' : '-'}W*${f}`);
          if (dy) ty = term(ty, `${dy * sign > 0 ? '+' : '-'}H*${f}`); };
        // shortcut: pinned clips skip slide/zoom/spin geometry transitions; upgrade when transitions can warp the destination quad.
        if (!pinned && TIB && S.TR_SLIDE[TIB.id]) slide(it.start - TIB.d / 2, TIB.d, 1, TIB.id);
        if (!pinned && TOB && S.TR_SLIDE[TOB.id]) slide(it.start + it.dur - TOB.d / 2, TOB.d, -1, TOB.id);
        const shift = (M, s0, h) => { if (M && M.x != null) tx = term(tx, `+W*if(between(t,${d3(s0)},${d3(s0 + h)}),${S.trSub(M.x, `clip((t-${d3(s0)})/${d3(h)},0,1)`)},0)`); };
        if (!pinned && TIB && S.TR_MOVE[TIB.id]) shift(S.TR_MOVE[TIB.id].b, it.start, TIB.d / 2);
        if (!pinned && TOB && S.TR_MOVE[TOB.id]) shift(S.TR_MOVE[TOB.id].a, it.start + it.dur - TOB.d / 2, TOB.d / 2);
        const BM = it.blend && S.BLEND_FF[it.blend];
        let layerLabel = `v${j}`;
        if (visualClear.has(it0.track)) {
          const oldClear = visualClear.get(it0.track), nextClear = `cb_${it0.track}_${j + 1}`;
          fc.push(`[v${j}]split[vmain${j}][vbcopy${j}]`, `[${oldClear}][vbcopy${j}]overlay=x=${tx}:y=${ty}:eof_action=pass[${nextClear}]`);
          layerLabel = `vmain${j}`;
          visualClear.set(it0.track, nextClear);
        }
        if (it0.clipBelow && (baseMasks.has(baseTrack) || visualClear.has(baseTrack))) {
          let mask = clipMaskUse.get(it0.id);
          if (visualClear.has(baseTrack)) {
            const consumers = clipConsumers.get(baseTrack) || [];
            const extracted = `cbm_${baseTrack}`;
            if (!baseMasks.has(baseTrack)) {
              fc.push(`[${visualClear.get(baseTrack)}]alphaextract[${extracted}]`);
              const labels = consumers.map((_, q) => `cbm_${baseTrack}_${q}`);
              if (labels.length > 1) fc.push(`[${extracted}]split=${labels.length}${labels.map(x => `[${x}]`).join('')}`);
              else if (labels.length === 1) fc.push(`[${extracted}]copy[${labels[0]}]`);
              consumers.forEach((consumer, q) => clipMaskUse.set(consumer.id, labels[q]));
              baseMasks.set(baseTrack, extracted);
            }
            mask = clipMaskUse.get(it0.id);
          }
          fc.push(`color=c=black@0:s=${W}x${H}:r=${fps}:d=${f3(T)},format=yuva420p[cc${j}]`, `[cc${j}][${layerLabel}]overlay=x=${tx}:y=${ty}:eof_action=pass,format=yuva444p,split[cy${j}][cz${j}]`, `[cz${j}]alphaextract[ca${j}]`, `[ca${j}][${mask}]blend=all_mode=multiply[cm${j}]`, `[cy${j}][cm${j}]alphamerge[cv${j}]`, `[${base}][cv${j}]overlay=0:0:eof_action=pass[b${j + 1}]`);
        } else if (it0.clipBelow) { fc.push(`[${layerLabel}]nullsink`, `[${base}]null[b${j + 1}]`); } // no base stream: Photoshop clipping to an empty layer is invisible
        else if (BM) { // blend mode: place the layer on a clear frame, blend it with everything below, keep only where the layer is
          const [bx, lg] = BM[1] ? [`lg${j}`, `bx${j}`] : [`bx${j}`, `lg${j}`];
          fc.push(`color=c=black@0:s=${W}x${H}:r=${fps}:d=${f3(T)},format=yuva420p[cl${j}]`,
            `[cl${j}][${layerLabel}]overlay=x=${tx}:y=${ty}:eof_action=pass,format=yuva444p,split[ly${j}][lz${j}]`, `[lz${j}]alphaextract[la${j}]`,
            `[${base}]split[bs${j}][bt${j}]`, `[bs${j}]format=gbrp[bx${j}]`, `[ly${j}]format=gbrp[lg${j}]`,
            `[${bx}][${lg}]blend=all_mode=${BM[0]},format=yuv420p[bl${j}]`, `[bl${j}][la${j}]alphamerge[bm${j}]`,
            `[bt${j}][bm${j}]overlay=0:0[b${j + 1}]`);
        } else fc.push(`[${base}][${layerLabel}]overlay=x=${tx}:y=${ty}:eof_action=pass[b${j + 1}]`);
        base = `b${j + 1}`;
      });
      flush(Infinity);
      // shortcut: blend-mode layers flatten to opaque in the blend branch; upgrade if blends over transparency matter
      if (o.codec === 'gif') {
        const gw = Math.max(2, Math.round(num(o.gifWidth, Math.min(W, 480))));
        fc.push(`[${base}]fps=${num(o.gifFps, 15)},scale=${gw}:-1:flags=lanczos,split[ga][gb]`, '[ga]palettegen=stats_mode=diff[gp]', '[gb][gp]paletteuse=dither=sierra2_4a[vout]');
      } else fc.push(`[${base}]format=${alpha ? ALPHA[o.codec] : 'yuv420p'}[vout]`);
      if (alpha) for (let i = 0; i < fc.length; i++) fc[i] = fc[i].replace(/overlay=/g, 'overlay=format=auto:'); // default overlay output drops alpha
    }

    const al = [];
    aud.forEach((it, j) => {
      const am = p.media[it.media], fk = S.fxKey(it), fx = fk && am.fx && am.fx[fk]; // processed copy of the same source
      const asrc = fx || ((o.fills?.[it.id] || o.rife?.[it.id] || visuals?.[it.id]) && am.path); // the AI copy has no sound
      const k = asrc ? (args.push('-ss', f3(num(it.in, 0)), '-t', f3(S.srcLen(it)), '-i', asrc), n++) : input(it), v = num(it.volume, 1);
      const fi = Math.max(num(it.fadeIn, 0), num(it.afIn, 0)), fo = Math.max(num(it.fadeOut, 0), num(it.afOut, 0));
      const ch = ['aresample=48000', 'aformat=sample_fmts=fltp:channel_layouts=stereo', 'asetpts=PTS-STARTPTS'];
      let src = `${k}:a`;
      if (S.hasCurve(it)) { // curve: short constant-speed pieces joined back together
        const K = Math.min(48, Math.max(8, Math.ceil(it.curve.src / 0.2))), seg = [];
        fc.push(`[${k}:a]${ch.join(',')},asplit=${K}${Array.from({ length: K }, (_, q) => `[s${j}_${q}]`).join('')}`);
        for (let q = 0; q < K; q++) {
          const a = it.curve.src * q / K, b = it.curve.src * (q + 1) / K, r = (b - a) / Math.max(1e-4, S.ltAt(it, b) - S.ltAt(it, a));
          fc.push(`[s${j}_${q}]atrim=start=${f3(a)}:end=${f3(b)},asetpts=PTS-STARTPTS${tempo(it, r).map(x => ',' + x).join('')}[c${j}_${q}]`);
          seg.push(`[c${j}_${q}]`);
        }
        fc.push(`${seg.join('')}concat=n=${K}:v=0:a=1[cv${j}]`);
        src = `cv${j}`; ch.length = 0;
      } else ch.push(...tempo(it, num(it.speed, 1)));
      const keys = it.kf?.volume;
      if (keys?.length) ch.push(`volume='${S.pwExpr(keys, 0, true)}':eval=frame`);
      else if (v !== 1) ch.push(`volume=${v}`);
      if (fi > 0) ch.push(`afade=t=in:st=0:d=${f3(fi)}`);
      if (fo > 0) ch.push(`afade=t=out:st=${f3(it.dur - fo)}:d=${f3(fo)}`);
      const audioFx = S.audioFxFilter(it.audioFx);
      if (audioFx) ch.push(audioFx);
      ch.push(`adelay=${Math.round(it.start * 1000)}:all=1`);
      fc.push(`[${src}]${ch.join(',') || 'anull'}[a${j}]`);
      al.push(`[a${j}]`);
    });
    const mix = al.length ? `${al.join('')}amix=inputs=${al.length}:normalize=0:duration=longest,apad=whole_dur=${f3(T)}`
      : `anullsrc=r=48000:cl=stereo,atrim=duration=${f3(T)}`;
    const norm = o.loudnessAnalysis ? loudnormFilter(o.loudnessTarget || LOUDNESS_TARGETS[0])
      : o.loudnessStats && loudnormFilter(o.loudnessTarget, o.loudnessStats);
    // The filter must see the same complete timeline in both passes, before the muxer's duration limit.
    const master = norm ? `,atrim=duration=${f3(T)},${norm},aformat=sample_rates=48000:channel_layouts=stereo` : '';
    if (!noAudio) fc.push(`${mix}${master}[aout]`);

    args.push('-filter_complex', fc.join(';'));
    if (o.loudnessAnalysis) {
      args.push('-map', '[aout]', '-f', 'null', '-');
    } else if (o.audioExport) {
      const ac = { mp3: ['-c:a', 'libmp3lame', '-b:a', '320k'], wav: ['-c:a', 'pcm_s16le', '-ar', '48000'], m4a: ['-c:a', 'aac', '-b:a', '256k'] }[o.audioExport];
      args.push('-map', '[aout]', ...ac, '-t', f3(T), '-progress', 'pipe:1', o.out);
    } else if (o.audioOnly) {
      args.push('-map', '[aout]', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', '-t', f3(T), o.out);
    } else {
      if (chapterInput >= 0) args.push('-map_metadata', String(chapterInput));
      args.push('-map_chapters', String(chapterInput));
      const still = STILLS.includes(o.codec), enc = (ENCODERS[o.codec] || ENCODERS.h264)(o.quality);
      if (still) args.push('-map', '[vout]', ...enc, ...(o.codec === 'gif' ? [] : ['-r', String(fps)]), '-an', '-t', f3(T), '-progress', 'pipe:1', o.out);
      else {
        const audio = o.codec === 'vp9a' ? ['-c:a', 'libopus', '-b:a', '160k'] : o.codec === 'prores4444' ? ['-c:a', 'pcm_s16le'] : ['-c:a', 'aac', '-b:a', '192k'];
        args.push('-map', '[vout]', '-map', '[aout]', ...enc, ...SDR_TAGS, '-r', String(fps), ...audio,
          ...(o.codec === 'vp9a' ? [] : ['-movflags', '+faststart']), '-t', f3(T), '-progress', 'pipe:1', o.out);
      }
    }
    return { args, duration: T };
  }

  // list: [{name, frames}] -> ffconcat text (paths relative to the list file).
  function concatText(list, fps) {
    const L = ['ffconcat version 1.0'];
    for (const f of list) L.push(`file '${f.name}'`, `duration ${(f.frames / fps).toFixed(6)}`);
    L.push(`file '${list[list.length - 1].name}'`);
    return L.join('\n') + '\n';
  }

  function chapterMetadata(markers, duration, intro = 'Intro', unnamed = 'Marker') {
    const end = Math.round(duration * 1000);
    const chapters = S.normalizeMarkers(markers)
      .map(m => ({ start: Math.round(m.time * 1000), title: m.name || unnamed }))
      .filter((m, i, all) => m.start < end && m.start !== all[i - 1]?.start);
    if (!chapters.length) return '';
    // MP4/MOV players start the first chapter at zero, so give the lead-in its own chapter.
    if (chapters[0].start > 0) chapters.unshift({ start: 0, title: intro });
    return ';FFMETADATA1\n' + chapters.map((m, i) => {
      const title = m.title.replace(/[\\=;#]/g, '\\$&');
      // FFmpeg treats a newline after an escaped backslash as a continuation. NUL ends the value first.
      return `[CHAPTER]\nTIMEBASE=1/1000\nSTART=${m.start}\nEND=${chapters[i + 1]?.start ?? end}\ntitle=${title}${title.endsWith('\\') ? '\0' : ''}\n`;
    }).join('');
  }

  const api = { buildArgs, concatText, chapterMetadata, atempo, audible, ENCODERS, ALPHA, STILLS, SDR_TAGS, toneMap, LOUDNESS_TARGETS, loudnormFilter };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.MaqtoGraph = api;
})(this);
