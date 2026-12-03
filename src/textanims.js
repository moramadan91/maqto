// Maqto text in/out animation library: 240+ NEW text-layer animations in one file.
// Pure functions of time (no Math.random, Date or state): preview and export match.
// IN f(p, size, ctx): p 0..1, identity at p = 1. OUT f(p, size, ctx): identity at p = 0.
// WORD_IN f(q, size, i, n): rest at q = 1. WORD_OUT f(q, size, i, n): rest at q = 0.
// Channels (same as textState in src/app.js): alpha, dx, dy (px), sc, sx, sy,
// rot (radians), wipe (IN) / wipeOut (OUT); per-word: a, sc, dy, dx, rot.
// All ids are camelCase with an 'x' prefix so they never clash with built-ins.
(function (root) {
  'use strict';
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const C = (v, a, b) => { v = +v; return !isFinite(v) ? a : Math.min(b, Math.max(a, v)); };
  const AL = v => C(v, 0, 1); // alpha clamp 0..1
  const SC = v => { v = +v; return !isFinite(v) ? 1 : Math.max(0.001, v); }; // unsigned scale, never 0
  const SS = v => { v = +v; if (!isFinite(v)) return 1; if (v >= 0) return Math.max(0.001, v); return Math.min(-0.001, v); }; // signed (mirror), never 0
  const out = p => 1 - Math.pow(1 - p, 3);
  const inn = p => p * p * p;
  const io = p => (p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2);
  const expo = p => (p >= 1 ? 1 : 1 - Math.pow(2, -10 * p));
  const back = p => { const c1 = 1.70158, c3 = c1 + 1; return 1 + c3 * Math.pow(p - 1, 3) + c1 * Math.pow(p - 1, 2); };
  const elastic = p => (p <= 0 ? 0 : p >= 1 ? 1 : Math.pow(2, -10 * p) * Math.sin((p * 10 - 0.75) * 2 * Math.PI / 3) + 1);
  const bounce = p => { const n = 7.5625, d = 2.75; return p < 1 / d ? n * p * p : p < 2 / d ? n * (p -= 1.5 / d) * p + 0.75 : p < 2.5 / d ? n * (p -= 2.25 / d) * p + 0.9375 : n * (p -= 2.625 / d) * p + 0.984375; };
  const h2 = (a, b) => { let t = (Math.imul(a | 0, 374761393) + Math.imul(b | 0, 668265263)) | 0; t = Math.imul(t ^ (t >>> 13), 1274126177); t ^= t >>> 16; return (t >>> 0) / 4294967296; };
  const TAU = Math.PI * 2;

  const IN = {}, OUT = {}, WORD_IN = {}, WORD_OUT = {}, NAMES = {};
  const CATS = ['fade', 'slide', 'scale', 'rotate', '3d', 'bounce', 'elastic', 'blur-like', 'glitch', 'reveal', 'word', 'flip', 'swing', 'drop', 'spiral', 'wave'];
  const I = (id, cat, ar, en, f) => { IN[id] = { cat, f }; NAMES[id] = [en, ar]; };
  const O = (id, cat, ar, en, f) => { OUT[id] = { cat, f }; NAMES[id] = [en, ar]; };
  const WI = (id, cat, ar, en, f) => { WORD_IN[id] = { cat, f }; NAMES[id] = [en, ar]; };
  const WO = (id, cat, ar, en, f) => { WORD_OUT[id] = { cat, f }; NAMES[id] = [en, ar]; };
  const CATN = {
    fade: ['Fade', 'تلاشي'], slide: ['Slide', 'انزلاق'], scale: ['Scale', 'تكبير وتصغير'],
    rotate: ['Rotate', 'دوران'], '3d': ['3D', 'ثلاثي الأبعاد'], bounce: ['Bounce', 'نطاط'],
    elastic: ['Elastic', 'مرن'], 'blur-like': ['Blur-like', 'ضبابي'], glitch: ['Glitch', 'جليتش'],
    reveal: ['Reveal', 'كشف'], word: ['Word', 'كلمات'], flip: ['Flip', 'قلب'],
    swing: ['Swing', 'تأرجح'], drop: ['Drop', 'سقوط'], spiral: ['Spiral', 'حلزوني'], wave: ['Wave', 'موجة'],
  };
  const name = (id, lang) => { const n = NAMES[id]; if (!n) return id; return lang === 'ar' ? n[1] : n[0]; };
  const catName = (cat, lang) => { const n = CATN[cat]; if (!n) return cat; return lang === 'ar' ? n[1] : n[0]; };

  /* ---------- IN: slides (9) ---------- */
  I('xSlideUpFar', 'slide', 'انزلاق بعيد لفوق', 'Far slide up', (p, s) => { const e = out(p); return { alpha: AL(e), dy: (1 - e) * s * 1.6 }; });
  I('xSlideDownFar', 'slide', 'انزلاق بعيد لتحت', 'Far slide down', (p, s) => { const e = out(p); return { alpha: AL(e), dy: -(1 - e) * s * 1.6 }; });
  I('xSlideLeftFar', 'slide', 'انزلاق بعيد للشمال', 'Far slide left', (p, s) => { const e = out(p); return { alpha: AL(e), dx: (1 - e) * s * 2.6 }; });
  I('xSlideRightFar', 'slide', 'انزلاق بعيد لليمين', 'Far slide right', (p, s) => { const e = out(p); return { alpha: AL(e), dx: -(1 - e) * s * 2.6 }; });
  I('xSlideUpSoft', 'slide', 'انزلاق ناعم لفوق', 'Soft slide up', (p, s) => { const e = out(p); return { alpha: AL(e), dy: (1 - e) * s * 0.35 }; });
  I('xSlideDiagUpLeft', 'slide', 'انزلاق قطري فوق شمال', 'Diagonal slide up-left', (p, s) => { const e = out(p); return { alpha: AL(e), dx: (1 - e) * s * 1.2, dy: (1 - e) * s * 0.8 }; });
  I('xSlideDiagUpRight', 'slide', 'انزلاق قطري فوق يمين', 'Diagonal slide up-right', (p, s) => { const e = out(p); return { alpha: AL(e), dx: -(1 - e) * s * 1.2, dy: (1 - e) * s * 0.8 }; });
  I('xSlideDiagDownLeft', 'slide', 'انزلاق قطري تحت شمال', 'Diagonal slide down-left', (p, s) => { const e = out(p); return { alpha: AL(e), dx: (1 - e) * s * 1.2, dy: -(1 - e) * s * 0.8 }; });
  I('xSlideDiagDownRight', 'slide', 'انزلاق قطري تحت يمين', 'Diagonal slide down-right', (p, s) => { const e = out(p); return { alpha: AL(e), dx: -(1 - e) * s * 1.2, dy: -(1 - e) * s * 0.8 }; });

  /* ---------- IN: slide + rotate + scale combos (8) ---------- */
  I('xDriftRotLeft', 'slide', 'انجراف بدوران شمال', 'Drift rotate left', (p, s) => { const e = out(p); return { alpha: AL(e), dx: (1 - e) * s * 1.4, rot: -(1 - e) * 0.35 }; });
  I('xDriftRotRight', 'slide', 'انجراف بدوران يمين', 'Drift rotate right', (p, s) => { const e = out(p); return { alpha: AL(e), dx: -(1 - e) * s * 1.4, rot: (1 - e) * 0.35 }; });
  I('xRiseTwistLeft', 'rotate', 'طلوع بلفة شمال', 'Rise twist left', (p, s) => { const e = out(p); return { alpha: AL(e), dy: (1 - e) * s * 1.1, rot: (1 - e) * 0.5, sc: SC(0.7 + 0.3 * e) }; });
  I('xRiseTwistRight', 'rotate', 'طلوع بلفة يمين', 'Rise twist right', (p, s) => { const e = out(p); return { alpha: AL(e), dy: (1 - e) * s * 1.1, rot: -(1 - e) * 0.5, sc: SC(0.7 + 0.3 * e) }; });
  I('xSkidInLeft', 'slide', 'انزلاق سريع شمال', 'Skid in left', (p, s) => { const e = io(clamp(p * 1.15, 0, 1)); return { alpha: AL(Math.min(1, p * 2.5)), dx: (1 - e) * s * 2, rot: Math.sin(p * Math.PI * 2) * (1 - p) * 0.2 }; });
  I('xSkidInRight', 'slide', 'انزلاق سريع يمين', 'Skid in right', (p, s) => { const e = io(clamp(p * 1.15, 0, 1)); return { alpha: AL(Math.min(1, p * 2.5)), dx: -(1 - e) * s * 2, rot: -Math.sin(p * Math.PI * 2) * (1 - p) * 0.2 }; });
  I('xSwoopUp', 'wave', 'انقضاض لفوق', 'Swoop up', (p, s) => { const e = out(p); return { alpha: AL(e), dy: (1 - e) * s * 1.3, dx: Math.sin(e * Math.PI) * s * 0.9 }; });
  I('xSwoopDown', 'wave', 'انقضاض لتحت', 'Swoop down', (p, s) => { const e = out(p); return { alpha: AL(e), dy: -(1 - e) * s * 1.3, dx: -Math.sin(e * Math.PI) * s * 0.9 }; });

  /* ---------- IN: scales (8) ---------- */
  I('xZoomSoft', 'scale', 'زووم ناعم', 'Soft zoom', (p, s) => { const e = out(p); return { alpha: AL(e), sc: SC(1.6 - 0.6 * e) }; });
  I('xZoomHard', 'scale', 'زووم قوي', 'Hard zoom', (p, s) => { const e = expo(p); return { alpha: AL(e), sc: SC(3.2 - 2.2 * e) }; });
  I('xZoomTiny', 'scale', 'ظهور من نقطة', 'Zoom from dot', (p, s) => { const e = out(p); return { alpha: AL(Math.min(1, p * 2)), sc: SC(e) }; });
  I('xPopOvershoot', 'scale', 'فرقعة بزيادة', 'Pop overshoot', (p, s) => { const e = out(p); return { alpha: AL(Math.min(1, p * 3)), sc: SC(back(p)), dy: (1 - e) * s * 0.15 }; });
  I('xPopSquash', 'scale', 'فرقعة مسطحة', 'Squashy pop', (p, s) => { const e = out(p); return { alpha: AL(Math.min(1, p * 3)), sx: SC(0.6 + 0.4 * back(p)), sy: SC(1.5 - 0.5 * e) }; });
  I('xGrowElastic', 'elastic', 'نمو مرن', 'Elastic grow', (p, s) => ({ alpha: AL(Math.min(1, p * 2.5)), sc: SC(elastic(p)) }));
  I('xShrinkGrow', 'scale', 'تكبير مرتد', 'Shrink grow', (p, s) => { const e = out(p); return { alpha: AL(e), sc: SC(0.3 + 0.7 * back(p)) }; });
  I('xPulseIn', 'blur-like', 'نبض داخلي', 'Pulse in', (p, s) => { const e = out(p); return { alpha: AL(e), sc: SC(1 + (1 - p) * 0.9 * Math.cos(p * 5 * Math.PI)) }; });

  /* ---------- IN: rotations (8) ---------- */
  I('xTurnCw', 'rotate', 'لفة يمين', 'Turn clockwise', (p, s) => { const e = out(p); return { alpha: AL(e), rot: -(1 - e) * Math.PI }; });
  I('xTurnCcw', 'rotate', 'لفة شمال', 'Turn counter-clockwise', (p, s) => { const e = out(p); return { alpha: AL(e), rot: (1 - e) * Math.PI }; });
  I('xSpinDouble', 'rotate', 'لفتين سريع', 'Double spin', (p, s) => { const e = out(p); return { alpha: AL(e), rot: -(1 - e) * TAU * 2, sc: SC(Math.max(0.001, e)) }; });
  I('xTumbleUp', 'rotate', 'شقلبة لفوق', 'Tumble up', (p, s) => { const e = out(p); return { alpha: AL(e), dy: (1 - e) * s * 1.5, rot: -(1 - e) * Math.PI * 1.5 }; });
  I('xTumbleDown', 'rotate', 'شقلبة لتحت', 'Tumble down', (p, s) => { const e = out(p); return { alpha: AL(e), dy: -(1 - e) * s * 1.5, rot: (1 - e) * Math.PI * 1.5 }; });
  I('xTumbleLeft', 'rotate', 'شقلبة للشمال', 'Tumble left', (p, s) => { const e = out(p); return { alpha: AL(e), dx: (1 - e) * s * 2, rot: -(1 - e) * Math.PI }; });
  I('xTumbleRight', 'rotate', 'شقلبة لليمين', 'Tumble right', (p, s) => { const e = out(p); return { alpha: AL(e), dx: -(1 - e) * s * 2, rot: (1 - e) * Math.PI }; });
  I('xHelicopter', 'rotate', 'هليكوبتر', 'Helicopter', (p, s) => { const e = out(p); return { alpha: AL(e), rot: -(1 - e) * TAU * 3, dy: -(1 - e) * s * 1.2, sc: SC(0.4 + 0.6 * e) }; });

  /* ---------- IN: flips and mirrors (6) ---------- */
  I('xFlipX', 'flip', 'قلبة أفقية', 'Flip X', (p, s) => ({ alpha: AL(Math.min(1, p * 2.5)), sy: SC(Math.abs(back(p))) }));
  I('xFlipY', 'flip', 'قلبة رأسية', 'Flip Y', (p, s) => ({ alpha: AL(Math.min(1, p * 2.5)), sx: SC(Math.abs(back(p))) }));
  I('xMirrorFromLeft', 'flip', 'مراية من الشمال', 'Mirror from left', (p, s) => { const e = out(p); return { alpha: AL(e), dx: (1 - e) * s * 1.2, sx: SS(1 - 2 * (1 - e)) }; });
  I('xMirrorFromRight', 'flip', 'مراية من اليمين', 'Mirror from right', (p, s) => { const e = out(p); return { alpha: AL(e), dx: -(1 - e) * s * 1.2, sx: SS(2 * e - 1) }; });
  I('xFoldFromTop', 'flip', 'طي من فوق', 'Fold from top', (p, s) => { const b = back(p); return { alpha: AL(Math.min(1, p * 2.5)), sy: SC(0.02 + 0.98 * b), dy: -(1 - b) * s * 0.4 }; });
  I('xUnrollLeft', 'flip', 'فرد من الشمال', 'Unroll from left', (p, s) => { const e = out(p); return { alpha: AL(e), sx: SC(Math.max(0.001, e)), dx: (1 - e) * s * 1.8 }; });

  /* ---------- IN: skew-like stretches (6) ---------- */
  I('xSkewSlideLeft', '3d', 'ميل مع انزلاق شمال', 'Skew slide left', (p, s) => { const e = out(p); return { alpha: AL(e), dx: (1 - e) * s * 1.5, sx: SC(1 + 0.6 * (1 - e)), sy: SC(1 - 0.3 * (1 - e)) }; });
  I('xSkewSlideRight', '3d', 'ميل مع انزلاق يمين', 'Skew slide right', (p, s) => { const e = out(p); return { alpha: AL(e), dx: -(1 - e) * s * 1.5, sx: SC(1 + 0.6 * (1 - e)), sy: SC(1 - 0.3 * (1 - e)) }; });
  I('xStretchXIn', 'elastic', 'تمدد أفقي', 'Stretch X in', (p, s) => { const e = out(p); return { alpha: AL(e), sx: SC(2.4 - 1.4 * e), sy: SC(0.5 + 0.5 * e) }; });
  I('xStretchYIn', 'elastic', 'تمدد رأسي', 'Stretch Y in', (p, s) => { const e = out(p); return { alpha: AL(e), sy: SC(2.4 - 1.4 * e), sx: SC(0.5 + 0.5 * e) }; });
  I('xSquashDrop', 'drop', 'وقعة مسطحة', 'Squash drop', (p, s) => ({ alpha: AL(Math.min(1, p * 4)), dy: -(1 - bounce(p)) * s * 2.2, sy: SC(1 - 0.3 * (1 - p) * Math.abs(Math.sin(p * Math.PI * 3))) }));
  I('xElasticStretch', 'elastic', 'مطاط متمدد', 'Elastic stretch', (p, s) => { const e = elastic(p); return { alpha: AL(Math.min(1, p * 2.5)), sx: SC(0.4 + 0.6 * e), sy: SC(1.6 - 0.6 * e) }; });

  /* ---------- IN: bounces and springs (8) ---------- */
  I('xBounceSoft', 'bounce', 'نطة ناعمة', 'Soft bounce', (p, s) => ({ alpha: AL(Math.min(1, p * 4)), dy: (1 - bounce(p)) * s * 1.2 }));
  I('xBounceHigh', 'bounce', 'نطة عالية', 'High bounce', (p, s) => ({ alpha: AL(Math.min(1, p * 4)), dy: (1 - bounce(p)) * s * 3 }));
  I('xBounceSlideX', 'bounce', 'نطة جانبية', 'Side bounce', (p, s) => ({ alpha: AL(Math.min(1, p * 4)), dx: (1 - bounce(p)) * s * 2.2 }));
  I('xSpringUp', 'elastic', 'سوستة لفوق', 'Spring up', (p, s) => { const e = out(p); return { alpha: AL(e), dy: (1 - e) * s * 1.2 + Math.sin(p * Math.PI * 3) * (1 - p) * s * 0.25 }; });
  I('xSpringDown', 'elastic', 'سوستة لتحت', 'Spring down', (p, s) => { const e = out(p); return { alpha: AL(e), dy: -(1 - e) * s * 1.2 - Math.sin(p * Math.PI * 3) * (1 - p) * s * 0.25 }; });
  I('xSpringLeft', 'elastic', 'سوستة للشمال', 'Spring left', (p, s) => { const e = out(p); return { alpha: AL(e), dx: (1 - e) * s * 1.6 + Math.sin(p * Math.PI * 3) * (1 - p) * s * 0.25 }; });
  I('xSpringRight', 'elastic', 'سوستة لليمين', 'Spring right', (p, s) => { const e = out(p); return { alpha: AL(e), dx: -(1 - e) * s * 1.6 - Math.sin(p * Math.PI * 3) * (1 - p) * s * 0.25 }; });
  I('xHopIn', 'bounce', 'نط داخلي', 'Hop in', (p, s) => { const e = out(p); return { alpha: AL(e), dx: (1 - e) * s * 1.6, dy: -Math.abs(Math.sin(p * Math.PI * 3)) * (1 - p) * s * 0.9 }; });

  /* ---------- IN: pendulums and swings (4) ---------- */
  I('xPendulumLeft', 'swing', 'بندول من الشمال', 'Pendulum left', (p, s) => { const e = out(p); return { alpha: AL(e), dx: (1 - e) * s * 1.5, rot: Math.sin(p * Math.PI * 4) * (1 - p) * 0.9 }; });
  I('xPendulumRight', 'swing', 'بندول من اليمين', 'Pendulum right', (p, s) => { const e = out(p); return { alpha: AL(e), dx: -(1 - e) * s * 1.5, rot: -Math.sin(p * Math.PI * 4) * (1 - p) * 0.9 }; });
  I('xSwingDrop', 'swing', 'مرجيحة واقعة', 'Swing drop', (p, s) => { const e = out(p); return { alpha: AL(e), dy: (1 - e) * s * 0.9, rot: -(1 - back(p)) * 1.1 }; });
  I('xHangSettle', 'swing', 'تعليق مستقر', 'Hang settle', (p, s) => { const e = out(p); return { alpha: AL(e), dy: -(1 - bounce(p)) * s * 0.8, rot: Math.sin(p * Math.PI * 5) * (1 - p) * 0.5 }; });

  /* ---------- IN: spirals (4) ---------- */
  I('xSpiralCw', 'spiral', 'حلزوني يمين', 'Spiral clockwise', (p, s) => { const e = out(p), r = 1 - e; return { alpha: AL(e), dx: Math.cos(p * TAU * 2) * r * s * 1.2, dy: Math.sin(p * TAU * 2) * r * s * 1.2, rot: -r * TAU, sc: SC(0.4 + 0.6 * e) }; });
  I('xSpiralCcw', 'spiral', 'حلزوني شمال', 'Spiral counter-clockwise', (p, s) => { const e = out(p), r = 1 - e; return { alpha: AL(e), dx: Math.cos(p * TAU * 2) * r * s * 1.2, dy: -Math.sin(p * TAU * 2) * r * s * 1.2, rot: r * TAU, sc: SC(0.4 + 0.6 * e) }; });
  I('xSpiralTight', 'spiral', 'حلزوني ضيق', 'Tight spiral', (p, s) => { const e = out(p), r = 1 - e; return { alpha: AL(e), dx: Math.cos(p * TAU * 3) * r * s * 0.7, dy: Math.sin(p * TAU * 3) * r * s * 0.7, rot: -r * TAU * 1.5, sc: SC(0.5 + 0.5 * e) }; });
  I('xSpiralWide', 'spiral', 'حلزوني واسع', 'Wide spiral', (p, s) => { const e = out(p), r = 1 - e; return { alpha: AL(e), dx: Math.cos(p * TAU) * r * s * 2, dy: Math.sin(p * TAU) * r * s * 2, rot: -r * Math.PI }; });

  /* ---------- IN: waves and floats (4) ---------- */
  I('xWaveUp', 'wave', 'موجة لفوق', 'Wave up', (p, s) => { const e = out(p); return { alpha: AL(e), dy: (1 - e) * s * 1.2, dx: Math.sin(p * Math.PI * 3) * (1 - p) * s * 0.5 }; });
  I('xWaveSide', 'wave', 'موجة جانبية', 'Wave side', (p, s) => { const e = out(p); return { alpha: AL(e), dx: (1 - e) * s * 1.8, dy: Math.sin(p * Math.PI * 3) * (1 - p) * s * 0.4 }; });
  I('xFloatUp', 'wave', 'طفو لفوق', 'Float up', (p, s) => { const e = io(p); return { alpha: AL(out(p)), dy: (1 - e) * s, rot: Math.sin(p * Math.PI * 2) * (1 - p) * 0.1 }; });
  I('xFloatDown', 'wave', 'طفو لتحت', 'Float down', (p, s) => { const e = io(p); return { alpha: AL(out(p)), dy: -(1 - e) * s, rot: -Math.sin(p * Math.PI * 2) * (1 - p) * 0.1 }; });

  /* ---------- IN: glitch and flicker (8) ---------- */
  I('xGlitchHard', 'glitch', 'جليتش قوي', 'Hard glitch', (p, s) => { const q = Math.floor(p * 16), a = (1 - p) * s; return { dx: (h2(q, 1) - 0.5) * a * 2, dy: (h2(q, 2) - 0.5) * a * 0.6, alpha: h2(q, 3) < p + 0.25 ? 1 : 0.15 }; });
  I('xGlitchSoft', 'glitch', 'جليتش ناعم', 'Soft glitch', (p, s) => { const q = Math.floor(p * 8), a = (1 - p) * s; return { dx: (h2(q, 5) - 0.5) * a * 0.8, alpha: AL(0.4 + 0.6 * p) }; });
  I('xGlitchShift', 'glitch', 'إزاحة جليتش', 'Glitch shift', (p, s) => { const e = out(p), q = Math.floor(p * 10); return { dx: (h2(q, 6) - 0.5) * (1 - p) * s * 2.4, alpha: AL(e) }; });
  I('xFlickerFast', 'glitch', 'وميض سريع', 'Fast flicker', (p, s) => ({ alpha: p > 0.75 ? 1 : (Math.floor(p * 20) % 2 === 0 ? 1 : 0.1) }));
  I('xFlickerSlow', 'glitch', 'وميض بطيء', 'Slow flicker', (p, s) => { const e = out(p); return { alpha: p > 0.8 ? 1 : (Math.floor(p * 8) % 2 === 0 ? 1 : 0.15), dy: (1 - e) * s * 0.3 }; });
  I('xBlinkCascade', 'glitch', 'غمز متتابع', 'Blink cascade', (p, s) => { const e = out(p); return { alpha: p > 0.85 ? 1 : ([0.1, 0.3, 0.5, 0.65].some((x, i) => p > x && p < x + 0.07 + i * 0.01) ? 1 : 0.12), dy: (1 - e) * s * 0.3 }; });
  I('xStaticBurst', 'glitch', 'وش إستاتيكي', 'Static burst', (p, s) => { const q = Math.floor(p * 24); return { dx: (h2(q, 4) - 0.5) * (1 - p) * s, alpha: h2(q, 9) < p ? 1 : 0.3 }; });
  I('xSliceJitter', 'glitch', 'اهتزاز شرائح', 'Slice jitter', (p, s) => { const e = out(p), q = Math.floor(p * 12); return { dy: (h2(q, 7) - 0.5) * (1 - p) * s * 1.2, sx: SC(1 + (h2(q, 8) - 0.5) * (1 - p) * 0.8), alpha: AL(e) }; });

  /* ---------- IN: shake-settle (4) ---------- */
  I('xShakeSettleX', 'swing', 'اهتزاز أفقي', 'Shake settle X', (p, s) => ({ alpha: AL(Math.min(1, p * 2)), dx: Math.sin(p * 40) * (1 - p) * (1 - p) * s * 0.5 }));
  I('xShakeSettleY', 'swing', 'اهتزاز رأسي', 'Shake settle Y', (p, s) => ({ alpha: AL(Math.min(1, p * 2)), dy: Math.sin(p * 40) * (1 - p) * (1 - p) * s * 0.5 }));
  I('xShakeRot', 'swing', 'اهتزاز دوار', 'Rotational shake', (p, s) => ({ alpha: AL(Math.min(1, p * 2)), rot: Math.sin(p * 36) * (1 - p) * (1 - p) * 0.4 }));
  I('xTrembleLand', 'swing', 'رجفة هبوط', 'Tremble land', (p, s) => { const e = out(p); return { alpha: AL(e), sc: SC(1.3 - 0.3 * e), dx: Math.sin(p * 46) * (1 - p) * s * 0.12 }; });

  /* ---------- IN: reveals (8) ---------- */
  I('xRevealUp', 'reveal', 'كشف لفوق', 'Reveal up', (p, s) => { const e = out(p); return { wipe: AL(e), dy: (1 - e) * s * 0.5, alpha: AL(0.3 + 0.7 * e) }; });
  I('xRevealDown', 'reveal', 'كشف لتحت', 'Reveal down', (p, s) => { const e = out(p); return { wipe: AL(e), dy: -(1 - e) * s * 0.5, alpha: AL(0.3 + 0.7 * e) }; });
  I('xRevealLeft', 'reveal', 'كشف للشمال', 'Reveal left', (p, s) => { const e = out(p); return { wipe: AL(e), dx: (1 - e) * s * 0.8, alpha: AL(0.3 + 0.7 * e) }; });
  I('xRevealRight', 'reveal', 'كشف لليمين', 'Reveal right', (p, s) => { const e = out(p); return { wipe: AL(e), dx: -(1 - e) * s * 0.8, alpha: AL(0.3 + 0.7 * e) }; });
  I('xRevealZoom', 'reveal', 'كشف بزووم', 'Reveal zoom', (p, s) => { const e = out(p); return { wipe: AL(e), sc: SC(1.8 - 0.8 * e) }; });
  I('xIrisOpen', 'reveal', 'قزحية تفتح', 'Iris open', (p, s) => { const e = out(p); return { wipe: AL(e), sc: SC(Math.max(0.001, e)), alpha: AL(Math.min(1, p * 2)) }; });
  I('xBlindsSnap', 'reveal', 'ستائر سريعة', 'Blinds snap', (p, s) => ({ wipe: p >= 1 ? 1 : Math.floor(Math.min(p, 0.999) * 6) / 6 * 0.95, alpha: AL(Math.min(1, p * 3)) }));
  I('xFadeThrough', 'fade', 'تلاشي مرحلي', 'Fade through', (p, s) => ({ alpha: p < 0.5 ? AL(p * 2 * 0.3) : AL(0.3 + 0.7 * out((p - 0.5) * 2)), dy: (1 - out(p)) * s * 0.4 }));

  /* ---------- IN: multi-stage keyframes (6) + blur-like (4) + roll (1) ---------- */
  I('xTwoStep', 'slide', 'خطوتين', 'Two step', (p, s) => { const e = out(p); return { alpha: AL(e), dx: (1 - e) * s * 1.6 + Math.sin(p * Math.PI) * (1 - p) * s * 0.4 }; });
  I('xBacktrack', 'slide', 'رجوع للخلف', 'Backtrack', (p, s) => { const e = out(p); return { alpha: AL(e), dx: (1 - e) * s * 1.6 - Math.sin(p * Math.PI) * s * 0.5 }; });
  I('xStutterIn', 'slide', 'تقطيع داخلي', 'Stutter in', (p, s) => { const q = p >= 1 ? 1 : Math.floor(p * 5) / 5; return { alpha: AL(q === 1 ? 1 : Math.max(0.05, q)), dx: (1 - out(q)) * s * 1.5 }; });
  I('xRushLand', 'drop', 'اندفاع وهبوط', 'Rush land', (p, s) => { const b = bounce(clamp(p * 1.3, 0, 1)); return { alpha: AL(Math.min(1, p * 3)), dx: (1 - b) * s * 2 }; });
  I('xDipDive', 'wave', 'غطسة ورجوع', 'Dip dive', (p, s) => ({ alpha: AL(Math.min(1, p * 1.5)), dy: Math.sin(p * Math.PI) * s * 0.8, sc: SC(1 - 0.2 * Math.sin(p * Math.PI)) }));
  I('xTripleKnock', 'bounce', 'دقات متتالية', 'Triple knock', (p, s) => { const e = out(p); return { alpha: AL(e), dx: (1 - e) * s * 0.8 + Math.abs(Math.sin(p * Math.PI * 3)) * (1 - p) * s * 0.8 }; });
  I('xZoomPulse', 'blur-like', 'نبض زووم', 'Zoom pulse', (p, s) => { const e = out(p); return { alpha: AL(e), sc: SC(1 + (1 - p) * Math.cos(p * Math.PI * 6) * 0.5) }; });
  I('xThrobLand', 'blur-like', 'خفقان هبوط', 'Throb land', (p, s) => { const e = out(p); return { alpha: AL(e), sc: SC(1 + Math.sin(p * Math.PI * 4) * (1 - p) * 0.3) }; });
  I('xSoftLand', 'blur-like', 'هبوط ناعم', 'Soft land', (p, s) => { const e = io(p); return { alpha: AL(out(p)), sc: SC(1.5 - 0.5 * e), dy: (1 - e) * s * 0.4 }; });
  I('xDeepZoom', 'blur-like', 'زووم عميق', 'Deep zoom', (p, s) => { const e = expo(p); return { alpha: AL(e), sc: SC(0.05 + 0.95 * e), rot: (1 - e) * 0.3 }; });
  I('xRollBounce', 'bounce', 'تدحرج بنطة', 'Roll bounce', (p, s) => { const e = out(p); return { alpha: AL(e), dx: (1 - e) * s * 2, rot: -(1 - e) * Math.PI, dy: -Math.abs(Math.sin(p * Math.PI * 2)) * (1 - p) * s * 0.5 }; });

  /* ---------- WORD_IN (30): q=1 is rest, i/n may shape direction and wave ---------- */
  WI('xWordRise', 'word', 'كلمات طالعة', 'Word rise', (q, s) => { const e = out(q); return { a: AL(e), sc: 1, dy: (1 - e) * s * 0.5 }; });
  WI('xWordFade', 'word', 'كلمات تلاشي', 'Word fade', (q, s) => ({ a: AL(out(q)), sc: 1, dy: 0 }));
  WI('xWordDrop', 'word', 'كلمات واقعة', 'Word drop', (q, s) => ({ a: AL(Math.min(1, q * 3)), sc: 1, dy: -(1 - bounce(q)) * s * 0.8 }));
  WI('xWordPop', 'word', 'كلمات فرقعة', 'Word pop', (q, s) => ({ a: AL(Math.min(1, q * 3)), sc: SC(0.3 + 0.7 * back(q)), dy: 0 }));
  WI('xWordZoom', 'word', 'كلمات زووم', 'Word zoom', (q, s) => { const e = out(q); return { a: AL(e), sc: SC(2 - e), dy: 0 }; });
  WI('xWordSlideLeft', 'word', 'كلمات من الشمال', 'Word slide left', (q, s) => { const e = out(q); return { a: AL(e), sc: 1, dy: 0, dx: (1 - e) * s * 1.2 }; });
  WI('xWordSlideRight', 'word', 'كلمات من اليمين', 'Word slide right', (q, s) => { const e = out(q); return { a: AL(e), sc: 1, dy: 0, dx: -(1 - e) * s * 1.2 }; });
  WI('xWordSlideUp', 'word', 'كلمات من تحت', 'Word slide up', (q, s) => { const e = out(q); return { a: AL(e), sc: 1, dy: (1 - e) * s * 0.7 }; });
  WI('xWordSpin', 'word', 'كلمات دوارة', 'Word spin', (q, s, i) => { const e = out(q), d = i % 2 ? 1 : -1; return { a: AL(e), sc: 1, dy: 0, rot: d * (1 - e) * Math.PI }; });
  WI('xWordFlip', 'word', 'كلمات مقلوبة', 'Word flip', (q, s) => ({ a: AL(Math.min(1, q * 2.5)), sc: SC(Math.abs(back(q))), dy: 0 }));
  WI('xWordWave', 'word', 'كلمات موجة', 'Word wave', (q, s, i, n) => { const e = out(q), d = i % 2 ? 1 : -1; return { a: AL(e), sc: 1, dy: (Math.sin(q * Math.PI + i * 0.9) * (1 - q) * 0.3 * d + (1 - e) * 0.4) * s }; });
  WI('xWordElastic', 'word', 'كلمات مرنة', 'Word elastic', (q, s) => ({ a: AL(Math.min(1, q * 2)), sc: SC(elastic(q)), dy: 0 }));
  WI('xWordGlitch', 'word', 'كلمات جليتش', 'Word glitch', (q, s, i) => { const k = Math.floor(q * 8); return { a: h2(k, i) < q + 0.2 ? 1 : 0.2, sc: 1, dy: 0, dx: (h2(k, i + 40) - 0.5) * (1 - q) * s }; });
  WI('xWordFlicker', 'word', 'كلمات وامضة', 'Word flicker', (q, s, i) => ({ a: q > 0.7 ? 1 : (Math.floor(q * 12 + i) % 2 ? 1 : 0.15), sc: 1, dy: 0 }));
  WI('xWordSwing', 'word', 'كلمات متأرجحة', 'Word swing', (q, s, i) => { const e = out(q), d = i % 2 ? 1 : -1; return { a: AL(e), sc: 1, dy: (1 - e) * s * 0.3, rot: Math.sin(q * Math.PI * 3) * (1 - q) * 0.6 * d }; });
  WI('xWordStretch', 'word', 'كلمات متمددة', 'Word stretch', (q, s) => { const e = out(q); return { a: AL(e), sc: SC(1.8 - 0.8 * e), dy: 0 }; });
  WI('xWordShrink', 'word', 'كلمات منكمشة', 'Word shrink', (q, s) => { const e = out(q); return { a: AL(e), sc: SC(Math.max(0.001, e)), dy: 0 }; });
  WI('xWordHop', 'word', 'كلمات ناطة', 'Word hop', (q, s) => { const e = out(q); return { a: AL(e), sc: 1, dy: -Math.abs(Math.sin(q * Math.PI * 2)) * (1 - q) * s * 0.5 }; });
  WI('xWordRoll', 'word', 'كلمات متدحرجة', 'Word roll', (q, s, i) => { const e = out(q), d = i % 2 ? 1 : -1; return { a: AL(e), sc: 1, dy: 0, dx: d * (1 - e) * s, rot: d * (1 - e) * Math.PI / 2 }; });
  WI('xWordTumble', 'word', 'كلمات شقلبة', 'Word tumble', (q, s, i) => { const e = out(q), d = i % 2 ? 1 : -1; return { a: AL(e), sc: 1, dy: (1 - e) * s * 0.8, rot: d * (1 - e) * Math.PI }; });
  WI('xWordBlurPulse', 'word', 'كلمات نابضة', 'Word pulse', (q, s) => { const e = out(q); return { a: AL(e), sc: SC(1 + (1 - q) * Math.cos(q * Math.PI * 4) * 0.4), dy: 0 }; });
  WI('xWordShake', 'word', 'كلمات مهتزة', 'Word shake', (q, s, i) => ({ a: AL(Math.min(1, q * 2)), sc: 1, dy: 0, dx: Math.sin(q * 30 + i) * (1 - q) * (1 - q) * s * 0.3 }));
  WI('xWordSpiral', 'word', 'كلمات حلزونية', 'Word spiral', (q, s, i) => { const e = out(q); return { a: AL(e), sc: 1, dx: Math.cos(q * Math.PI * 2 + i) * (1 - q) * s * 0.5, dy: Math.sin(q * Math.PI * 2 + i) * (1 - q) * s * 0.5 }; });
  WI('xWordBounce', 'word', 'كلمات نطاطة', 'Word bounce', (q, s) => ({ a: AL(Math.min(1, q * 3)), sc: 1, dy: (1 - bounce(q)) * s * 1.2 }));
  WI('xWordSpring', 'word', 'كلمات سوستة', 'Word spring', (q, s) => { const e = out(q); return { a: AL(e), sc: 1, dy: Math.sin(q * Math.PI * 4) * (1 - q) * s * 0.3 + (1 - e) * s * 0.5 }; });
  WI('xWordStagger', 'word', 'كلمات متقطعة', 'Word stagger', (q, s) => { const k = q >= 1 ? 1 : Math.floor(q * 4) / 4; return { a: AL(k === 1 ? 1 : Math.max(0.05, k)), sc: 1, dy: (1 - out(k)) * s * 0.6 }; });
  WI('xWordSkewHop', 'word', 'كلمات مائلة', 'Word skew hop', (q, s, i) => { const e = out(q), d = i % 2 ? 1 : -1; return { a: AL(e), sc: SC(1 + 0.4 * (1 - e)), dy: 0, dx: d * (1 - e) * s * 0.8 }; });
  WI('xWordBlink', 'word', 'كلمات غامزة', 'Word blink', (q, s) => ({ a: q > 0.8 ? 1 : ([0.2, 0.45].some(x => q > x && q < x + 0.1) ? 1 : 0.1), sc: 1, dy: 0 }));
  WI('xWordPendulum', 'word', 'كلمات بندول', 'Word pendulum', (q, s) => { const e = out(q); return { a: AL(e), sc: 1, dy: (1 - e) * s * 0.4, rot: Math.sin(q * Math.PI * 4) * (1 - q) * 0.7 }; });
  WI('xWordSwell', 'word', 'كلمات منتفخة', 'Word swell', (q, s) => { const e = out(q); return { a: AL(e), sc: SC(1 + Math.sin(q * Math.PI) * 0.5), dy: 0 }; });
  WI('xWordSwoop', 'word', 'كلمات منقضة', 'Word swoop', (q, s, i) => { const e = out(q), d = i % 2 ? 1 : -1; return { a: AL(e), sc: 1, dx: d * (1 - e) * s * 1.2, dy: Math.sin(e * Math.PI) * s * 0.4 * d }; });

  /* ---------- OUT: slides and flings (8), identity at p = 0 ---------- */
  O('xExitUp', 'slide', 'خروج لفوق', 'Exit up', (p, s) => ({ alpha: AL(1 - p), dy: -inn(p) * s * 1.4 }));
  O('xExitDown', 'slide', 'خروج لتحت', 'Exit down', (p, s) => ({ alpha: AL(1 - p), dy: inn(p) * s * 1.4 }));
  O('xExitLeft', 'slide', 'خروج للشمال', 'Exit left', (p, s) => ({ alpha: AL(1 - p), dx: -inn(p) * s * 2.2 }));
  O('xExitRight', 'slide', 'خروج لليمين', 'Exit right', (p, s) => ({ alpha: AL(1 - p), dx: inn(p) * s * 2.2 }));
  O('xFlingUp', 'slide', 'قذف لفوق', 'Fling up', (p, s) => ({ alpha: AL((1 - p) * (1 - p)), dy: -p * p * s * 2.5, rot: -p * 0.4 }));
  O('xFlingDown', 'slide', 'قذف لتحت', 'Fling down', (p, s) => ({ alpha: AL((1 - p) * (1 - p)), dy: p * p * s * 2.5, rot: p * 0.4 }));
  O('xFlingLeft', 'slide', 'قذف للشمال', 'Fling left', (p, s) => ({ alpha: AL((1 - p) * (1 - p)), dx: -p * p * s * 3, rot: -p * 0.6 }));
  O('xFlingRight', 'slide', 'قذف لليمين', 'Fling right', (p, s) => ({ alpha: AL((1 - p) * (1 - p)), dx: p * p * s * 3, rot: p * 0.6 }));

  /* ---------- OUT: scales (8) ---------- */
  O('xShrinkToDot', 'scale', 'انكماش لنقطة', 'Shrink to dot', (p, s) => ({ sc: SC(1 - inn(p)) }));
  O('xBlowUp', 'scale', 'انفجار كبير', 'Blow up', (p, s) => ({ alpha: AL(1 - p), sc: SC(1 + p * 2.2) }));
  O('xPopOut', 'scale', 'فرقعة خروج', 'Pop out', (p, s) => ({ alpha: AL(1 - p), sc: SC(1 + Math.sin(p * Math.PI) * 0.5) }));
  O('xSquashExit', 'scale', 'خروج مسطح', 'Squash exit', (p, s) => ({ alpha: AL(1 - p * p), sx: SC(1 + p * 0.6), sy: SC(1 - p) }));
  O('xStretchExitX', 'scale', 'تمدد خروج أفقي', 'Stretch exit X', (p, s) => ({ alpha: AL(1 - p), sx: SC(1 + p * 1.8), sy: SC(1 - 0.5 * p) }));
  O('xStretchExitY', 'scale', 'تمدد خروج رأسي', 'Stretch exit Y', (p, s) => ({ alpha: AL(1 - p), sy: SC(1 + p * 1.8), sx: SC(1 - 0.5 * p) }));
  O('xImplode', 'scale', 'انهيار داخلي', 'Implode', (p, s) => ({ alpha: AL(1 - p), sc: SC(1 - inn(p)), rot: p * Math.PI }));
  O('xDeflate', 'scale', 'تفريغ هواء', 'Deflate', (p, s) => ({ alpha: AL(1 - p * p), sy: SC(1 - inn(p)) }));

  /* ---------- OUT: rotations (8) ---------- */
  O('xSpinOutCw', 'rotate', 'دوران خروج يمين', 'Spin out clockwise', (p, s) => ({ alpha: AL(1 - p), rot: -p * TAU, sc: SC(1 - p * 0.9) }));
  O('xSpinOutCcw', 'rotate', 'دوران خروج شمال', 'Spin out counter-clockwise', (p, s) => ({ alpha: AL(1 - p), rot: p * TAU, sc: SC(1 - p * 0.9) }));
  O('xTumbleOutUp', 'rotate', 'شقلبة خروج فوق', 'Tumble out up', (p, s) => ({ alpha: AL(1 - p), dy: -p * p * s * 2, rot: -p * Math.PI * 1.5 }));
  O('xTumbleOutDown', 'rotate', 'شقلبة خروج تحت', 'Tumble out down', (p, s) => ({ alpha: AL(1 - p), dy: p * p * s * 2, rot: p * Math.PI * 1.5 }));
  O('xTwirlOut', 'rotate', 'لفة خروج', 'Twirl out', (p, s) => ({ alpha: AL(1 - p), rot: p * Math.PI * 3, sc: SC(1 + p) }));
  O('xHelixOut', 'spiral', 'حلزون خروج', 'Helix out', (p, s) => ({ alpha: AL(1 - p), dx: Math.cos(p * TAU * 2) * p * s, dy: Math.sin(p * TAU * 2) * p * s, rot: p * TAU }));
  O('xToppleLeft', 'rotate', 'سقوط جانبي شمال', 'Topple left', (p, s) => ({ alpha: AL(1 - p), rot: -p * 1.2, dx: -p * s, dy: p * p * s * 1.5 }));
  O('xToppleRight', 'rotate', 'سقوط جانبي يمين', 'Topple right', (p, s) => ({ alpha: AL(1 - p), rot: p * 1.2, dx: p * s, dy: p * p * s * 1.5 }));

  /* ---------- OUT: flips and folds (6) ---------- */
  O('xFoldUp', 'flip', 'طي لفوق', 'Fold up', (p, s) => ({ alpha: AL(1 - p), sy: SC(1 - inn(p)), dy: -p * s * 0.3 }));
  O('xFoldFlatX', 'flip', 'طي أفقي', 'Fold flat X', (p, s) => ({ alpha: AL(1 - p), sx: SC(1 - inn(p)) }));
  O('xFlipOutY', 'flip', 'قلبة خروج رأسية', 'Flip out Y', (p, s) => ({ alpha: AL(1 - p), sx: SS(Math.cos(p * Math.PI / 2)) }));
  O('xFlipOutX', 'flip', 'قلبة خروج أفقية', 'Flip out X', (p, s) => ({ alpha: AL(1 - p), sy: SS(Math.cos(p * Math.PI / 2)) }));
  O('xCardDrop', 'drop', 'كارت واقع', 'Card drop', (p, s) => ({ alpha: AL(1 - p), dy: p * p * s * 2.5, rot: p * 0.5 }));
  O('xSlamShut', 'flip', 'قفل مفاجئ', 'Slam shut', (p, s) => ({ alpha: AL(1 - p * 1.5), sy: SC(1 - p * p * p), sx: SC(1 + p * 0.3) }));

  /* ---------- OUT: bounces (6) and drops (6) ---------- */
  O('xBounceOutDown', 'bounce', 'نطة خروج تحت', 'Bounce out down', (p, s) => ({ alpha: AL(1 - p * 1.2), dy: bounce(p) * s * 2.5 }));
  O('xBounceOutUp', 'bounce', 'نطة خروج فوق', 'Bounce out up', (p, s) => ({ alpha: AL(1 - p * 1.2), dy: -bounce(p) * s * 2 }));
  O('xSpringOutLeft', 'elastic', 'سوستة خروج شمال', 'Spring out left', (p, s) => ({ alpha: AL(1 - p), dx: -inn(p) * s * 2 + Math.sin(p * Math.PI * 3) * p * s * 0.3 }));
  O('xSpringOutRight', 'elastic', 'سوستة خروج يمين', 'Spring out right', (p, s) => ({ alpha: AL(1 - p), dx: inn(p) * s * 2 - Math.sin(p * Math.PI * 3) * p * s * 0.3 }));
  O('xHopOut', 'bounce', 'نطة خروج', 'Hop out', (p, s) => ({ alpha: AL(1 - p), dy: -Math.abs(Math.sin(p * Math.PI * 2)) * p * s * 0.8 + p * p * s * 1.5 }));
  O('xRicochet', 'bounce', 'ارتداد', 'Ricochet', (p, s) => ({ alpha: AL(1 - p), dx: p * s * 2.5, dy: -Math.sin(p * Math.PI) * s * 0.8 }));
  O('xDropFall', 'drop', 'وقعة خروج', 'Drop fall', (p, s) => ({ alpha: AL(1 - p * p), dy: p * p * s * 3, rot: p * 0.6 }));
  O('xSinkSlow', 'drop', 'غرق بطيء', 'Slow sink', (p, s) => ({ alpha: AL(1 - p), dy: p * s * 1.2 }));
  O('xPlungeDown', 'drop', 'غطس لتحت', 'Plunge down', (p, s) => ({ alpha: AL(1 - p), dy: inn(p) * s * 4, sc: SC(1 + p * 0.5) }));
  O('xSlideOffLeft', 'slide', 'انزلاق خروج شمال', 'Slide off left', (p, s) => ({ alpha: AL(1 - p), dx: -io(p) * s * 2.5 }));
  O('xSlideOffRight', 'slide', 'انزلاق خروج يمين', 'Slide off right', (p, s) => ({ alpha: AL(1 - p), dx: io(p) * s * 2.5 }));
  O('xMeltDown', 'drop', 'ذوبان لتحت', 'Melt down', (p, s) => ({ alpha: AL(1 - p), dy: p * s * 0.8, sy: SC(1 - p * p) }));

  /* ---------- OUT: glitch and flicker (8) ---------- */
  O('xGlitchOut', 'glitch', 'جليتش خروج', 'Glitch out', (p, s) => { const q = Math.floor(p * 16); return { dx: (h2(q, 11) - 0.5) * p * s * 2, alpha: AL(1 - p * 0.6) * (h2(q, 12) > p - 0.1 ? 1 : 0.2) }; });
  O('xGlitchRip', 'glitch', 'تمزيق جليتش', 'Glitch rip', (p, s) => { const q = Math.floor(p * 10); return { dy: (h2(q, 13) - 0.5) * p * s * 1.6, sx: SC(1 + (h2(q, 14) - 0.5) * p), alpha: AL(1 - p) }; });
  O('xStaticOut', 'glitch', 'وش خروج', 'Static out', (p, s) => ({ alpha: h2(Math.floor(p * 24), 13) < 1 - p ? 1 : 0.25 }));
  O('xFlickerOut', 'glitch', 'وميض خروج', 'Flicker out', (p, s) => ({ alpha: p < 0.15 ? 1 : (Math.floor(p * 20) % 2 ? 0.12 : 1) }));
  O('xBlinkCascadeOut', 'glitch', 'غمز خروج', 'Blink cascade out', (p, s) => ({ alpha: p < 0.2 ? 1 : ([0.35, 0.55, 0.7].some(x => p > x && p < x + 0.08) ? 0.1 : 1), dy: p * s * 0.3 }));
  O('xSliceOut', 'glitch', 'شرائح خروج', 'Slice out', (p, s) => { const q = Math.floor(p * 12); return { dy: (h2(q, 15) - 0.5) * p * s * 1.4, alpha: AL(1 - p) }; });
  O('xBuzzOut', 'glitch', 'زنة خروج', 'Buzz out', (p, s) => ({ dx: Math.sin(p * 50) * p * s * 0.4, alpha: AL(1 - p) }));
  O('xPixelJam', 'glitch', 'تشنج بكسلات', 'Pixel jam', (p, s) => { const q = Math.floor(p * 6); return { sc: SC(1 - (p >= 1 ? 1 : Math.floor(p * 6) / 6) * 0.9), dx: (h2(q, 16) - 0.5) * p * s, alpha: AL(1 - p) }; });

  /* ---------- OUT: shake (4) ---------- */
  O('xRattleOut', 'swing', 'خشخشة خروج', 'Rattle out', (p, s) => ({ dx: Math.sin(p * 44) * p * s * 0.5, alpha: AL(1 - p) }));
  O('xShudder', 'swing', 'رعشة خروج', 'Shudder', (p, s) => ({ dx: Math.sin(p * 41) * p * s * 0.3, dy: Math.cos(p * 37) * p * s * 0.2, rot: Math.sin(p * 40) * p * 0.2, alpha: AL(1 - p) }));
  O('xQuakeOut', 'swing', 'زلزال خروج', 'Quake out', (p, s) => ({ dy: p * p * s * 2 + Math.sin(p * 36) * p * s * 0.4, alpha: AL(1 - p) }));
  O('xWobbleOut', 'swing', 'ترنح خروج', 'Wobble out', (p, s) => ({ rot: Math.sin(p * Math.PI * 4) * p * 0.6, sc: SC(1 + p * 0.4), alpha: AL(1 - p) }));

  /* ---------- OUT: wipe-outs / reveals (8) ---------- */
  O('xWipeOutUp', 'reveal', 'مسح لفوق', 'Wipe out up', (p, s) => ({ wipeOut: AL(out(p)), dy: -p * s * 0.4 }));
  O('xWipeOutDown', 'reveal', 'مسح لتحت', 'Wipe out down', (p, s) => ({ wipeOut: AL(out(p)), dy: p * s * 0.4 }));
  O('xWipeOutLeft', 'reveal', 'مسح للشمال', 'Wipe out left', (p, s) => ({ wipeOut: AL(out(p)), dx: -p * s * 0.6 }));
  O('xWipeOutRight', 'reveal', 'مسح لليمين', 'Wipe out right', (p, s) => ({ wipeOut: AL(out(p)), dx: p * s * 0.6 }));
  O('xIrisOut', 'reveal', 'قزحية تقفل', 'Iris close', (p, s) => ({ wipeOut: AL(out(p)), sc: SC(1 - inn(p)) }));
  O('xCurtainOut', 'reveal', 'ستارة خروج', 'Curtain out', (p, s) => ({ wipeOut: AL(out(p)), sx: SC(1 - p * 0.8) }));
  O('xDrainOut', 'reveal', 'تصريف لتحت', 'Drain out', (p, s) => ({ wipeOut: AL(out(p)), sy: SC(1 - p * 0.8), dy: p * s * 0.5 }));
  O('xVanishPoint', 'reveal', 'اختفاء بنقطة', 'Vanish point', (p, s) => ({ wipeOut: AL(out(p)), sc: SC(1 - inn(p)), dy: -p * s * 0.5 }));

  /* ---------- OUT: spirals (4) and floats (4) ---------- */
  O('xSpiralOutCw', 'spiral', 'حلزون خروج يمين', 'Spiral out clockwise', (p, s) => ({ alpha: AL(1 - p), dx: Math.cos(p * TAU * 2) * p * s * 1.2, dy: Math.sin(p * TAU * 2) * p * s * 1.2, rot: p * TAU, sc: SC(1 - p * 0.6) }));
  O('xSpiralOutCcw', 'spiral', 'حلزون خروج شمال', 'Spiral out counter-clockwise', (p, s) => ({ alpha: AL(1 - p), dx: Math.cos(p * TAU * 2) * p * s * 1.2, dy: -Math.sin(p * TAU * 2) * p * s * 1.2, rot: -p * TAU, sc: SC(1 - p * 0.6) }));
  O('xVortexOut', 'spiral', 'دوامة خروج', 'Vortex out', (p, s) => ({ alpha: AL(1 - p), dx: Math.cos(p * TAU * 3) * p * s * 0.7, dy: Math.sin(p * TAU * 3) * p * s * 0.7, rot: p * TAU * 2 }));
  O('xSwirlDown', 'spiral', 'دوامة لتحت', 'Swirl down', (p, s) => ({ alpha: AL(1 - p), dx: Math.cos(p * TAU * 2) * p * s, dy: Math.sin(p * TAU * 2) * p * s + p * p * s * 2, rot: p * TAU }));
  O('xDriftOffUp', 'wave', 'انجراف لفوق', 'Drift off up', (p, s) => ({ alpha: AL(1 - p), dy: -io(p) * s * 1.2, dx: Math.sin(p * Math.PI * 3) * p * s * 0.4 }));
  O('xDriftOffDown', 'wave', 'انجراف لتحت', 'Drift off down', (p, s) => ({ alpha: AL(1 - p), dy: io(p) * s * 1.2, dx: -Math.sin(p * Math.PI * 3) * p * s * 0.4 }));
  O('xFloatAway', 'wave', 'طفو بعيد', 'Float away', (p, s) => ({ alpha: AL(1 - p), dy: -p * s * 0.8, sc: SC(1 - p * 0.5) }));
  O('xWaveGoodbye', 'wave', 'موجة وداع', 'Wave goodbye', (p, s) => ({ alpha: AL(1 - p), rot: Math.sin(p * Math.PI * 5) * p * 0.5, dx: p * s * 1.2 }));

  /* ---------- OUT: two-stage (6) and fades (4) ---------- */
  O('xHesitateOut', 'slide', 'تردد خروج', 'Hesitate out', (p, s) => { const q = clamp((p - 0.3) / 0.7, 0, 1); return { dx: io(q) * s * 2, alpha: AL(p < 0.3 ? 1 : 1 - q) }; });
  O('xSlingshot', 'elastic', 'مقلاع خروج', 'Slingshot', (p, s) => ({ alpha: AL(1 - p), dx: -Math.sin(p * Math.PI) * s * 0.6 + inn(p) * s * 2.5 }));
  O('xBackOut', 'swing', 'رجوع خروج', 'Back out', (p, s) => ({ alpha: AL(1 - p), dx: Math.sin(p * Math.PI * 2) * p * s * 0.5 }));
  O('xStaggerOut', 'slide', 'تقطيع خروج', 'Stagger out', (p, s) => { const q = p >= 1 ? 1 : Math.floor(p * 5) / 5; return { dx: q * s * 2.2, alpha: AL(1 - q) }; });
  O('xEchoOut', 'blur-like', 'صدى خروج', 'Echo out', (p, s) => ({ alpha: AL(1 - p), sc: SC(1 + Math.sin(p * Math.PI * 5) * p * 0.3) }));
  O('xYoYoOut', 'elastic', 'يويو خروج', 'Yo-yo out', (p, s) => ({ alpha: AL(1 - p), dx: Math.sin(p * Math.PI) * s }));
  O('xFadeLate', 'fade', 'تلاشي متأخر', 'Late fade', (p, s) => ({ alpha: AL(p < 0.5 ? 1 : 1 - (p - 0.5) * 2) }));
  O('xFadeEarly', 'fade', 'تلاشي مبكر', 'Early fade', (p, s) => ({ alpha: AL(1 - Math.min(1, p * 2.5)) }));
  O('xGhostDrift', 'fade', 'شبح طاير', 'Ghost drift', (p, s) => ({ alpha: AL(1 - p), dy: -p * s * 0.6, sc: SC(1 + p * 0.2) }));
  O('xDimOut', 'fade', 'خمود', 'Dim out', (p, s) => ({ alpha: AL(1 - p * p), sy: SC(1 - p * 0.2) }));

  /* ---------- OUT: extra exits (15) ---------- */
  O('xZoomFadeOut', 'scale', 'زووم تلاشي', 'Zoom fade out', (p, s) => ({ alpha: AL(1 - p), sc: SC(1 + p * 1.2) }));
  O('xSpinShrink', 'rotate', 'دوران انكماش', 'Spin shrink', (p, s) => ({ alpha: AL(1 - p), rot: p * Math.PI * 2, sc: SC(1 - inn(p)) }));
  O('xRollOutLeft', 'rotate', 'تدحرج خروج شمال', 'Roll out left', (p, s) => ({ alpha: AL(1 - p), dx: -p * s * 2.5, rot: -p * Math.PI, dy: p * p * s * 0.8 }));
  O('xRollOutRight', 'rotate', 'تدحرج خروج يمين', 'Roll out right', (p, s) => ({ alpha: AL(1 - p), dx: p * s * 2.5, rot: p * Math.PI, dy: p * p * s * 0.8 }));
  O('xTossUp', 'drop', 'رمي لفوق', 'Toss up', (p, s) => ({ alpha: AL(1 - p), dy: -Math.sin(p * Math.PI) * s * 1.5 + p * p * s * 2 }));
  O('xTossSide', 'drop', 'رمي للجنب', 'Toss side', (p, s) => ({ alpha: AL(1 - p), dx: p * s * 2, dy: -Math.sin(p * Math.PI) * s * 1.2, rot: p * 0.8 }));
  O('xCrumble', 'glitch', 'تفتت', 'Crumble', (p, s) => { const q = Math.floor(p * 10); return { dx: (h2(q, 17) - 0.5) * p * s, dy: p * p * s * 2.2, alpha: AL(1 - p) }; });
  O('xShatterDrop', 'drop', 'تحطم واقع', 'Shatter drop', (p, s) => { const q = Math.floor(p * 8); return { dy: p * p * s * 2.5, sx: SC(1 + (h2(q, 18) - 0.5) * p), alpha: AL(1 - p) }; });
  O('xSwingOffLeft', 'swing', 'مرجيحة خروج شمال', 'Swing off left', (p, s) => ({ alpha: AL(1 - p), rot: -Math.sin(p * Math.PI * 2) * p * 0.5 - p * 0.6, dx: -p * s * 1.5 }));
  O('xSwingOffRight', 'swing', 'مرجيحة خروج يمين', 'Swing off right', (p, s) => ({ alpha: AL(1 - p), rot: Math.sin(p * Math.PI * 2) * p * 0.5 + p * 0.6, dx: p * s * 1.5 }));
  O('xPendulumOut', 'swing', 'بندول خروج', 'Pendulum out', (p, s) => ({ alpha: AL(1 - p), rot: Math.sin(p * Math.PI * 4) * p * 0.8, dy: p * s * 1.2 }));
  O('xStretchPop', 'elastic', 'فرقعة متمددة', 'Stretch pop', (p, s) => ({ alpha: AL(1 - p), sx: SC(1 + Math.sin(p * Math.PI) * 0.8), sc: SC(1 + p * 0.3) }));
  O('xMirrorExit', 'flip', 'مراية خروج', 'Mirror exit', (p, s) => ({ alpha: AL(1 - p), sx: SS(1 - 2 * p), dx: p * s * 1.5 }));
  O('xSkewOffLeft', '3d', 'ميل خروج شمال', 'Skew off left', (p, s) => ({ alpha: AL(1 - p), sx: SC(1 + p * 0.7), sy: SC(1 - p * 0.3), dx: -p * s * 2 }));
  O('xDiveDown', 'drop', 'غطس سريع', 'Dive down', (p, s) => ({ alpha: AL((1 - p) * (1 - p)), dy: p * p * s * 3.5, sc: SC(1 + p * 0.8), rot: p * 0.3 }));

  /* ---------- WORD_OUT (25): rest at q = 0, gone at q = 1 ---------- */
  WO('xWordVanish', 'word', 'كلمات تختفي', 'Word vanish', (q, s) => ({ a: AL(1 - out(q)), sc: 1, dy: 0 }));
  WO('xWordDropOut', 'word', 'كلمات تقع', 'Word drop out', (q, s) => ({ a: AL(1 - q * 1.2), sc: 1, dy: bounce(q) * s }));
  WO('xWordRiseOut', 'word', 'كلمات تطير فوق', 'Word rise out', (q, s) => ({ a: AL(1 - q), sc: 1, dy: -q * q * s }));
  WO('xWordZoomOut', 'word', 'كلمات تكبر', 'Word zoom out', (q, s) => ({ a: AL(1 - q), sc: SC(1 + q * 1.5), dy: 0 }));
  WO('xWordShrinkOut', 'word', 'كلمات تنكمش', 'Word shrink out', (q, s) => ({ a: AL(1 - q), sc: SC(1 - q), dy: 0 }));
  WO('xWordSlideOutLeft', 'word', 'كلمات تخرج شمال', 'Word slide out left', (q, s) => ({ a: AL(1 - q), sc: 1, dy: 0, dx: -q * q * s * 1.5 }));
  WO('xWordSlideOutRight', 'word', 'كلمات تخرج يمين', 'Word slide out right', (q, s) => ({ a: AL(1 - q), sc: 1, dy: 0, dx: q * q * s * 1.5 }));
  WO('xWordSinkOut', 'word', 'كلمات تغرق', 'Word sink out', (q, s) => ({ a: AL(1 - q), sc: 1, dy: q * s }));
  WO('xWordSpinOut', 'word', 'كلمات تلف وتخرج', 'Word spin out', (q, s, i) => ({ a: AL(1 - q), sc: 1, dy: 0, rot: (i % 2 ? 1 : -1) * q * Math.PI }));
  WO('xWordFlipOut', 'word', 'كلمات تتقلب', 'Word flip out', (q, s) => ({ a: AL(1 - q), sc: SC(Math.cos(q * Math.PI / 2)), dy: 0 }));
  WO('xWordWaveOut', 'word', 'كلمات موجة خروج', 'Word wave out', (q, s, i) => ({ a: AL(1 - q), sc: 1, dy: Math.sin(q * Math.PI) * s * 0.4 * (i % 2 ? 1 : -1) + q * s * 0.5 }));
  WO('xWordScatter', 'word', 'كلمات تتبعثر', 'Word scatter', (q, s, i) => ({ a: AL(1 - q), sc: 1, dx: (h2(i, 21) - 0.5) * q * s * 2, dy: q * q * s, rot: (h2(i, 22) - 0.5) * q * 2 }));
  WO('xWordGlitchOut', 'word', 'كلمات جليتش خروج', 'Word glitch out', (q, s, i) => { const k = Math.floor(q * 8); return { a: AL((1 - q) * (h2(k, i + 30) + 0.001 > q ? 1 : 0.3)), sc: 1, dy: 0, dx: (h2(k, i + 31) - 0.5) * q * s }; });
  WO('xWordBlinkOut', 'word', 'كلمات غمز خروج', 'Word blink out', (q, s) => ({ a: q < 0.75 ? ([0.2, 0.45].some(x => q > x && q < x + 0.08) ? 0.1 : 1) : AL(1 - q * 4), sc: 1, dy: 0 }));
  WO('xWordSpiralOut', 'word', 'كلمات حلزون خروج', 'Word spiral out', (q, s, i) => ({ a: AL(1 - q), sc: 1, dx: Math.cos(q * TAU + i) * q * s * 0.6, dy: Math.sin(q * TAU + i) * q * s * 0.6 }));
  WO('xWordSwingOut', 'word', 'كلمات مرجيحة خروج', 'Word swing out', (q, s, i) => ({ a: AL(1 - q), sc: 1, dy: 0, dx: (i % 2 ? 1 : -1) * q * s * 0.8, rot: Math.sin(q * Math.PI * 3) * q * 0.6 * (i % 2 ? 1 : -1) }));
  WO('xWordHopOut', 'word', 'كلمات نطة خروج', 'Word hop out', (q, s) => ({ a: AL(1 - q), sc: 1, dy: -Math.sin(q * Math.PI * 2) * q * s * 0.5 + q * q * s }));
  WO('xWordSqueezeOut', 'word', 'كلمات عصر خروج', 'Word squeeze out', (q, s) => ({ a: AL(1 - q), sc: SC(1 + Math.sin(q * Math.PI) * 0.6), dy: 0 }));
  WO('xWordTossOut', 'word', 'كلمات رمي خروج', 'Word toss out', (q, s, i) => ({ a: AL(1 - q), sc: 1, dy: -Math.sin(q * Math.PI) * s + q * q * s * 2, rot: (i % 2 ? 1 : -1) * q }));
  WO('xWordThrobOut', 'word', 'كلمات خفقان خروج', 'Word throb out', (q, s) => ({ a: AL(1 - q), sc: SC(1 + Math.sin(q * Math.PI * 4) * q * 0.3), dy: 0 }));
  WO('xWordSnapOut', 'word', 'كلمات طقة خروج', 'Word snap out', (q, s) => ({ a: AL(1 - q * 1.5), sc: SC(1 + (elastic(q) - 1) * q), dy: 0 }));
  WO('xWordRollOut', 'word', 'كلمات تدحرج خروج', 'Word roll out', (q, s, i) => ({ a: AL(1 - q), sc: 1, dy: 0, dx: (i % 2 ? 1 : -1) * q * s * 1.5, rot: (i % 2 ? 1 : -1) * q * Math.PI / 2 }));
  WO('xWordMeltOut', 'word', 'كلمات ذوبان', 'Word melt out', (q, s) => ({ a: AL(1 - q), sc: SC(1 - q * 0.7), dy: q * s * 0.6 }));
  WO('xWordStaticOut', 'word', 'كلمات وش خروج', 'Word static out', (q, s, i) => ({ a: AL((h2(Math.floor(q * 20), i) < 1 - q ? 1 : 0.2) * (1 - q * 1.1)), sc: 1, dy: 0 }));
  WO('xWordPopOut', 'word', 'كلمات فرقعة خروج', 'Word pop out', (q, s) => ({ a: AL(1 - q * 1.3), sc: SC(1 + Math.sin(q * Math.PI) * 0.5), dy: 0 }));

  const api = { IN, OUT, WORD_IN, WORD_OUT, CATS, name, catName };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.MaqtoTextAnims = api;
})(this);
