// Pure timeline maths for the studio maquette. No three.js.
// state(t) -> { bladeY, cards[8], bars[37], leveller, gel, swatches[6],
//   plates[5], plate1, plate2, bubble, titleCard, screen, camera, shadowFocus }
// Coordinates: x right, y up, z towards viewer. Units are model units.
// t 0..1 is the cutting room (p = t, maths unchanged). 1..2 sound, 2..3 colour,
// 3..4 titles, 4..5 Claude, 5..6 premiere.

export const BLADE_X = -0.3;
export const BENCH = { x1: -6.9, x2: 6.75, y1: 0.87, y2: 0.92, z1: -0.22, z2: 0.34 };
export const BIN = { x1: 0.25, x2: 1.35, y1: 0, y2: 0.5, z1: 0.5, z2: 1.05 };
export const CARD = { w: 0.5, h: 0.36, t: 0.012 };
export const CUTS = [0.38, 0.47, 0.56, 0.66];

export const SCROLL_WEIGHTS = [460, 250, 250, 250, 240, 280]; // vh per unit of t
const SCROLL_TOTAL = SCROLL_WEIGHTS.reduce((a, b) => a + b, 0);
export function tFromScrollFrac(f) { // f = scroll travel fraction 0..1
  let acc = 0;
  for (let i = 0; i < 6; i++) {
    const w = SCROLL_WEIGHTS[i] / SCROLL_TOTAL;
    if (f <= acc + w || i === 5) return i + Math.min(1, Math.max(0, (f - acc) / w));
    acc += w;
  }
  return 6;
}
const clamp01 = (v) => Math.min(1, Math.max(0, v));
const smooth = (u) => { u = clamp01(u); return u * u * (3 - 2 * u); };
const seg = (p, a, b) => smooth((p - a) / (b - a));
const lerp = (a, b, u) => a + (b - a) * u;
const clamp6 = (t) => Math.min(6, Math.max(0, Number.isFinite(t) ? t : 0));

// --- Blade: drop 0.012 (accelerating), rest 0.008, rise 0.03, per cut. ---
const BLADE_UP = 1.6, BLADE_DOWN = 0.9; // y of the blade's bottom edge
export function bladeY(p) {
  for (const c of CUTS) {
    if (p < c || p >= c + 0.05) continue;
    if (p < c + 0.012) { const u = (p - c) / 0.012; return BLADE_UP - (BLADE_UP - BLADE_DOWN) * u * u; }
    if (p < c + 0.02) return BLADE_DOWN;
    return BLADE_DOWN + (BLADE_UP - BLADE_DOWN) * smooth((p - c - 0.02) / 0.03);
  }
  return BLADE_UP;
}

// --- Bench pose: card bottom in the groove at z=0.06, leaning back 8deg. ---
const LEAN = -0.14; // rotation.x, top towards -z
const BENCH_Y = 0.92 + (CARD.h / 2) * Math.cos(0.14) + (CARD.t / 2) * Math.sin(0.14); // centre y, lowest corner on bench top
const BENCH_Z = 0.06 - (CARD.h / 2) * Math.sin(0.14);            // card centre z on bench
// Card 0 leads (right-most); leading edge starts at x=-2.75.
const X0 = Array.from({ length: 8 }, (_, i) => -3.0 - i * 0.5);  // initial centres

// Feed windows (all eased, all stopped before the next blade lands).
// F1 .432-.466 (B,C,D,E +0.5; A +0.53 opens the 0.03 gap)
// B slide .508-.532 (+0.5, pushing A), B tip .532-.560
// F3 .515-.556 (C,D,E +1.0), F4 .612-.656 (D,E +1.0; C +1.03; A +1.03, closing the B hole to 0.03)
// D slide .696-.720 (+0.3, pushing C,A), D tip .720-.750
// Close .78-.86 (E +1.39, C +0.06, A +0.03 -> five contiguous), Exit .86-1 (+0.5)
function segs(p) {
  return {
    roll: seg(p, 0.20, 0.36),
    f1: seg(p, 0.432, 0.466),
    bSlide: seg(p, 0.508, 0.532),
    f3: seg(p, 0.515, 0.556),
    f4: seg(p, 0.612, 0.656),
    dSlide: seg(p, 0.696, 0.720),
    close: seg(p, 0.78, 0.86),
    exit: seg(p, 0.86, 1.0),
  };
}
// Per-card cumulative x offset from its initial centre (bad cards: bench part only).
function benchX(i, s) {
  const roll = 3.45 * s.roll;
  switch (i) {
    case 0: case 1: // A
      return roll + 0.53 * s.f1 + 0.5 * s.bSlide + 1.03 * s.f4 + 0.3 * s.dSlide + 0.03 * s.close + 0.5 * s.exit;
    case 2: // B (bad)
      return roll + 0.5 * s.f1 + 0.5 * s.bSlide;
    case 3: case 4: // C
      return roll + 0.5 * s.f1 + 1.0 * s.f3 + 1.03 * s.f4 + 0.3 * s.dSlide + 0.06 * s.close + 0.5 * s.exit;
    case 5: case 6: // D (bad)
      return roll + 0.5 * s.f1 + 1.0 * s.f3 + 1.0 * s.f4 + 0.3 * s.dSlide;
    default: // 7 = E
      return roll + 0.5 * s.f1 + 1.0 * s.f3 + 1.0 * s.f4 + 1.39 * s.close + 0.5 * s.exit;
  }
}

// Tumble into the bin: centre follows a lifted quadratic bezier to a fixed
// landing pose (overlapping in the bin at fixed angles); rotation.x tips
// forward, yaw/roll blend in late.
const LAND = {
  2: { x: 0.80, y: 0.16, z: 0.77, rx: 1.40, ry: 0.18, rz: 0.05 },
  5: { x: 0.92, y: 0.20, z: 0.74, rx: 1.45, ry: -0.22, rz: 0.08 },
  6: { x: 0.62, y: 0.13, z: 0.78, rx: 1.38, ry: 0.24, rz: -0.06 },
};
const TIP = { 2: [0.532, 0.560], 5: [0.720, 0.750], 6: [0.720, 0.750] };

function tumbled(i, bx, u) {
  const L = LAND[i], w = 1 - u;
  const cx = bx + (L.x - bx) * 0.45, cy = 1.45, cz = 0.62; // bezier control: up and forward, off the bench front edge
  return {
    x: w * w * bx + 2 * w * u * cx + u * u * L.x,
    y: w * w * (BENCH_Y + RAISE) + 2 * w * u * cy + u * u * L.y,
    z: w * w * BENCH_Z + 2 * w * u * cz + u * u * L.z,
    rx: lerp(LEAN, L.rx, smooth(u)),
    ry: lerp(0, L.ry, smooth((u - 0.35) / 0.65)),
    rz: lerp(0, L.rz, smooth((u - 0.35) / 0.65)),
    mode: u >= 1 ? 'bin' : 'tip',
  };
}

// Bad cards rise 0.07 out of the row between p 0.335 and 0.365 (marked),
// and stay raised until they tip into the bin.
export const RAISE_T = [0.335, 0.365];
export const RAISE = 0.07;

// ======================= t 1..6: the strip's journey =======================
// Good cards left to right: 7,4,3,1,0 (pitch 0.5, centre offsets -1..1).
export const GOOD = [0, 1, 3, 4, 7];
export const ORDER_LR = [7, 4, 3, 1, 0];
const OFF5 = { 7: -1, 4: -0.5, 3: 0, 1: 0.5, 0: 1 };
// After the +0.25 shift the five sit at absolute -0.75..1.25 (same OFF5 about
// the shifted centre 0.25) and the title card lands at -1.25: six centred on 0.
export const STRIP_CENTRE_T1 = 2.34;
export function stripCentreX(t) {
  return STRIP_CENTRE_T1 + 2.51 * seg(t, 1.00, 1.22) - 4.85 * seg(t, 2.72, 3.00) + 0.25 * seg(t, 4.52, 4.74);
}
export function stripTopY(t) { // bench/plate top the cards stand on
  return 0.92 + 2.88 * seg(t, 1.80, 2.05) + 2.30 * seg(t, 3.82, 4.10);
}
export const PLATE1 = { x1: 3.55, x2: 6.15, z1: -0.02, z2: 0.14, top0: 0.921, top1: 3.801 };
export const PLATE2 = { x1: -1.55, x2: 1.55, z1: -0.02, z2: 0.14, top0: 3.801, top1: 6.101 };
export const SLIT1 = { x1: 3.45, x2: 6.25, z1: -0.10, z2: 0.22, yLo: 2.70, yHi: 2.889 };
export const SLIT2 = { x1: -1.65, x2: 1.65, z1: -0.10, z2: 0.22, yLo: 5.56, yHi: 5.78 };
export const DIVIDER_SLOT = { x1: 2.34, x2: 2.46, y1: 3.74, y2: 4.30, z1: -0.18, z2: 0.30 };
const CENTRE_DY = BENCH_Y - 0.92; // card centre above bench top
function benchPose(x, topY) { return { x, y: topY + CENTRE_DY, z: BENCH_Z, rx: LEAN, ry: 0, rz: 0, mode: 'bench' }; }

// --- Sound bars: 37 round bars on the white table (top y 1.15, z -0.85). ---
export const BAR_N = 37, BAR_X0 = 3.0, BAR_PITCH = 0.10, BAR_R = 0.032, TABLE_Y = 1.15, BAR_Z = -0.85;
export const CLEAN_MAX_H = 0.42;
export function cleanBarH(i) {
  const h = 0.21 + 0.11 * Math.sin(i * 0.55) + 0.07 * Math.sin(i * 0.23 + 1.7);
  return Math.min(0.42, Math.max(0.10, h));
}
const SPIKES = { 3: 0.80, 7: 0.68, 11: 0.74, 16: 0.63, 20: 0.79, 24: 0.66, 28: 0.77, 31: 0.64, 34: 0.71 };
const hash01 = (i) => { const v = Math.sin(i * 127.1 + 311.7) * 43758.5453; return v - Math.floor(v); };
export function levellerBottomY(t) {
  if (t < 1.34) return 2.45;
  if (t < 1.50) return lerp(2.45, TABLE_Y + CLEAN_MAX_H, seg(t, 1.34, 1.50));
  if (t < 1.54) return TABLE_Y + CLEAN_MAX_H;
  if (t < 1.66) return lerp(TABLE_Y + CLEAN_MAX_H, 2.80, seg(t, 1.54, 1.66));
  return 2.80;
}
function barAt(t, i) {
  const x = BAR_X0 + i * BAR_PITCH, clean = cleanBarH(i);
  const jitter = (Math.sin(t * 7 + i * 1.37) * 0.018 + Math.sin(t * 13 + i * 2.9) * 0.008) * (1 - seg(t, 1.34, 1.50));
  let noisy = SPIKES[i] !== undefined ? SPIKES[i] : clean + 0.04 + hash01(i) * 0.20;
  noisy = Math.min(0.85, Math.max(0.05, noisy + jitter));
  const levH = levellerBottomY(t) - TABLE_Y;
  const pressed = Math.min(noisy, levH);
  const h = lerp(pressed, clean, seg(t, 1.50, 1.66)) * seg(t, 1.00, 1.12);
  const crestX = lerp(2.95, 6.65, seg(t, 1.58, 1.78));
  const env = seg(t, 1.58, 1.62) * (1 - seg(t, 1.74, 1.78));
  const tealK = env * Math.max(0, 1 - Math.abs(x - crestX) / 0.30);
  return { x, z: BAR_Z, baseY: TABLE_Y, h, cleanH: clean, tealK };
}

// --- Colour: gel frame, swatches. ---
export const GEL = { x0: 3.0, x1: 6.75, w: 0.80, h: 0.85, z: 0.32, yBot: 3.80 };
export const SWATCH_PALETTE = ['#0f4f4a', '#17786d', '#5cd3c6', '#f7d9a0', '#f0a24a', '#d9634a'];
export const SWATCH_X = Array.from({ length: 6 }, (_, i) => 2.95 + 0.64 * i);
const SW_LEAN = -7 * Math.PI / 180;
export function gelX(t) { return lerp(GEL.x0, GEL.x1, seg(t, 2.22, 2.66)); }
function swatchAt(t, i) {
  const cx = SWATCH_X[i];
  const cy = 2.889 + 0.675 * Math.cos(SW_LEAN) + 0.02 * Math.sin(-SW_LEAN);
  const cz = -1.70 - 0.675 * Math.sin(-SW_LEAN) + 0.02 * Math.cos(SW_LEAN);
  const edge = gelX(t) - GEL.w / 2;
  return { x: cx, y: cy, z: cz, rx: SW_LEAN, ry: 0, rz: 0, graded: clamp01((edge - (cx - 0.13)) / 0.26) };
}

// --- Caption plates (titles). ---
export const PLATE_WORDS_EN = ['We', 'sailed', 'out', 'at', 'dawn'];
export const PLATE_WORDS_AR = ['ضوء', 'أول', 'مع', 'للبحر', 'خرجنا']; // left -> right; reads rtl
const PLATE_LY = -0.058, PLATE_LZ = 0.014; // local offset from card centre (lower third, front face)
function plateFlip(t, i) { // i = left->right index; flips run right to left
  const j = 4 - i;
  return Math.PI * (seg(t, 3.50 + j * 0.02, 3.60 + j * 0.02) - seg(t, 4.02 + j * 0.01, 4.08 + j * 0.01));
}
function plateAt(t, i, card) {
  const landT = 3.10 + i * 0.035 + 0.18;
  const uRaw = clamp01((t - (3.10 + i * 0.035)) / 0.18);
  const dockY = 3.80 + 0.12;
  let x, y, z;
  if (uRaw < 1) {
    x = card.x;
    y = lerp(5.3, dockY, uRaw * uRaw);
    z = BENCH_Z + 0.022;
  } else {
    const settle = t < landT + 0.08 ? 0.006 * Math.sin(seg(t, landT, landT + 0.08) * Math.PI) : 0;
    const c = Math.cos(card.rx), s = Math.sin(card.rx);
    x = card.x; y = card.y + PLATE_LY * c - PLATE_LZ * s + settle; z = card.z + PLATE_LY * s + PLATE_LZ * c;
  }
  return { x, y, z, rx: card.rx + plateFlip(t, i), ry: card.ry, rz: card.rz, visible: t >= 3.10, cardIndex: ORDER_LR[i] };
}

// --- Claude bubble + title card. ---
export const BUBBLE = { x: 5.2, y: 7.15, z: 1.2, w: 2.7, h: 0.80, text: 'Add a title at the start' };
export const BUBBLE_TIP = { x: 0.98, y: -0.68 }; // tail tip from the bubble body centre
// Text plane inside the bubble body, and the glyph cap height as a fraction
// of the plane height (canvas font fitted to ~100px on a 300px canvas,
// cap ~0.72em). On phones the bubble scales up about its tail tip (in
// main.js) so the text stays readable and the body still fits the width.
export const BUBBLE_TEXT = { w: 2.55, h: 0.62, capFrac: 0.72 * 100 / 300 };
export function bubbleScale(portrait) { return portrait ? 2.0 : 1; }
export const TITLE_CARD_X = -1.25;
function titleCardAt(t) {
  const topY = 6.10, dockCY = topY + CENTRE_DY;
  let y = dockCY + 1.1, mode = 'bench';
  if (t >= 4.52) {
    const u = clamp01((t - 4.52) / 0.22);
    y = lerp(dockCY + 1.1, dockCY, u * u);
    if (t > 4.74 && t < 4.82) y += 0.005 * Math.sin(seg(t, 4.74, 4.82) * Math.PI);
  }
  return { x: TITLE_CARD_X, y, z: BENCH_Z, rx: LEAN, ry: 0, rz: 0, visible: t >= 4.52, mode };
}

// --- Premiere flight into the screen slot. ---
export const SCREEN_FACE = { x1: -1.45, x2: 1.45, y1: 6.27, y2: 7.90, z1: -1.62, z2: -1.56 };
export const SCREEN_FRAME = [
  { x1: -1.55, x2: -0.30, y1: 7.85, y2: 7.95, z1: -1.555, z2: -1.455 },
  { x1: 0.30, x2: 1.55, y1: 7.85, y2: 7.95, z1: -1.555, z2: -1.455 },
  { x1: -1.55, x2: 1.55, y1: 6.19, y2: 6.29, z1: -1.555, z2: -1.455 },
  { x1: -1.55, x2: -1.43, y1: 6.29, y2: 7.85, z1: -1.555, z2: -1.455 },
  { x1: 1.43, x2: 1.55, y1: 6.29, y2: 7.85, z1: -1.555, z2: -1.455 },
];
export const GUESTS = { x1: -1.65, x2: 1.65, y1: 5.78, y2: 6.25, z1: -0.42, z2: -0.15 };
export const SLOT = { x: 0, z: -1.652, centreY: 7.72, apexY: 8.25 };
export const FLY_T0 = 5.04, FLY_DUR = 0.12, FLY_STAGGER = 0.06;
function flyPose(start, k, t) { // k = 0..5 left to right
  const u = clamp01((t - (FLY_T0 + k * FLY_STAGGER)) / FLY_DUR);
  if (u <= 0) return { ...start, mode: 'bench' };
  const slotCY = SLOT.centreY - k * 0.03;
  const x = lerp(start.x, SLOT.x, seg(u, 0.05, 0.55));
  const z = lerp(start.z, SLOT.z, seg(u, 0.35, 0.65));
  let y;
  if (u < 0.6) y = lerp(start.y, SLOT.apexY, seg(u, 0, 0.5));
  else y = lerp(SLOT.apexY, slotCY, seg(u, 0.6, 1));
  const rx = lerp(start.rx, 0, seg(u, 0, 0.4)) - 0.10 * Math.sin(Math.PI * u);
  return { x, y, z, rx, ry: 0.06 * Math.sin(Math.PI * u), rz: 0, mode: u >= 1 ? 'slot' : 'fly' };
}
const ORD6 = ['title', 7, 4, 3, 1, 0]; // flight order, left to right
function shadowFocus(t) {
  if (t < 1) return [0.6, 1, 0];
  if (t < 2.05) return [4.8, 1.35, -0.5];
  if (t < 3.0) return [4.8, 4.1, -0.5];
  if (t < 3.82) return [0, 4.2, -0.5];
  if (t < 5.0) return [4.5, 6.7, -0.5];
  if (t < 5.55) return [0, 6.9, -0.5];
  return [0.8, 3, -0.3];
}

// --- Camera keys (fov 17). Duplicate keys hold still during actions. ---
// The old t=1 pull-out key is gone: cutting -> sound is one continuous glide.
const CAM_DESK = [
  [0.00, [-13, 9.2, 31], [0.2, 3.9, 0]],
  [0.20, [-11.5, 8.2, 28.5], [0.3, 3.6, 0]],
  [0.36, [2.6, 2.9, 12.2], [0.1, 1.12, 0]],
  [0.86, [2.6, 2.9, 12.2], [0.1, 1.12, 0]],
  [1.22, [3.0, 2.9, 12.8], [4.9, 1.35, 0]],
  [2.05, [3.0, 2.9, 12.8], [4.9, 1.35, 0]],
  [2.22, [3.0, 5.4, 12.8], [4.9, 4.1, 0]],
  [3.00, [3.0, 5.4, 12.8], [4.9, 4.1, 0]],
  [3.10, [2.4, 5.4, 12.6], [0, 4.2, 0]],
  [3.82, [2.4, 5.4, 12.6], [0, 4.2, 0]],
  [4.10, [0.5, 8.6, 20], [2.3, 6.7, 0]],
  [4.92, [0.5, 8.6, 20], [2.3, 6.7, 0]],
  [5.04, [-1.5, 8.2, 13.5], [0, 6.9, 0]],
  [5.55, [-1.5, 8.2, 13.5], [0, 6.9, 0]],
  [6.00, [-13, 9.2, 31], [0.2, 3.9, 0]],
];
const smoother = (u) => { u = clamp01(u); return u * u * u * (u * (u * 6 - 15) + 10); };
function cameraAt(p, keys) {
  let a = keys[0], b = keys[keys.length - 1];
  for (let k = 0; k < keys.length - 1; k++) if (p <= keys[k + 1][0]) { a = keys[k]; b = keys[k + 1]; break; }
  const u = smoother((p - a[0]) / Math.max(1e-9, b[0] - a[0]));
  return {
    pos: a[1].map((v, j) => lerp(v, b[1][j], u)),
    look: a[2].map((v, j) => lerp(v, b[2][j], u)),
  };
}

// --- View offset (three setViewOffset equivalent, as fractions): a point
// whose plain fov-17 projection is (fx, fy) lands at
// (0.5 + k*(fx-0.5) + q, 0.5 + k*(fy-0.5) + qy) with sub-view scale k and
// centre shifts q,qy. Desktop phases: hero, cutting, sound, colour, titles,
// Claude, premiere, end. Copy is LEFT except sound/colour where copy is
// RIGHT at 71vw; placements keep every projected outline surface (walls,
// slabs, stair, balcony, trees, terrace, screen) at least 24px clear of
// the copy and logo rectangles (FIX4, asserted in check.mjs) — sound and
// colour keep the strip span and shift left, titles shifts right and
// shrinks, cutting drops a little. Crossovers happen in the travel
// windows below; copy-visible samples inside a blend are checked too.
const corners = (x1, x2, y1, y2, z1, z2) => {
  const out = [];
  for (const x of [x1, x2]) for (const y of [y1, y2]) for (const z of [z1, z2]) out.push([x, y, z]);
  return out;
};
export const MODEL_BOX = corners(-7.4, 9, -0.35, 8, -3.2, 2.6);
export const BUILDING_BOX = corners(-2.4, 7.2, 0, 7.95, -2, 1.1);
export const SUBJECT_BOXES = {
  hero: MODEL_BOX,
  cutting: corners(-2.52, 2.52, 0, 2.7, -2, 1.1),
  sound: corners(2.4, 7.2, 0, 2.7, -2, 1.1),
  colour: corners(2.4, 7.2, 2.889, 5.56, -2, 1.1),
  titles: corners(-2.52, 2.52, 2.889, 5.56, -2, 1.1),
  claude: corners(-2.4, 7.2, 5.6, 8, -2, 1.1),
  premiere: corners(-2.4, 2.4, 5.7, 7.95, -2, 1.1),
  end: MODEL_BOX,
};
// The five-card strip (2.5 wide) standing on each bench, and the screen face.
// Card top = bench top + CARD.h*cos(lean); z spans the leaned card depth.
const STRIP_Z = [BENCH_Z - 0.032, BENCH_Z + 0.032];
const stripBox = (cx, topY) => corners(cx - 1.25, cx + 1.25, topY, topY + CARD.h * Math.cos(0.14), STRIP_Z[0], STRIP_Z[1]);
export const STRIP_BOXES = {
  sound: stripBox(4.85, 0.92),
  colour: stripBox(4.85, 3.80),
  titles: stripBox(0, 3.80),
};
export const SCREEN_BOX = corners(-1.45, 1.45, 6.27, 7.90, -1.62, -1.56);
const PHASES = ['hero', 'cutting', 'sound', 'colour', 'titles', 'claude', 'premiere', 'end'];
const WIN_DESK = [[0.20, 0.36], [0.92, 1.16], [2.05, 2.22], [2.80, 3.06], [3.82, 4.10], [4.92, 5.04], [5.55, 6.00]];
const WIN_PORT = [[0.20, 0.36], [0.86, 1.22], [2.05, 2.22], [3.00, 3.10], [3.82, 4.10], [4.92, 5.04], [5.55, 6.00]];
function projBase(pt, cam, aspect) {
  const d = pt.map((v, j) => v - cam.pos[j]);
  const fwdRaw = cam.look.map((v, j) => v - cam.pos[j]);
  const fl = Math.hypot(...fwdRaw), fwd = fwdRaw.map((v) => v / fl);
  let right = [-fwd[2], 0, fwd[0]]; // fwd x world-up, normalised
  const rl = Math.hypot(...right); right = right.map((v) => v / rl);
  const up = [right[1] * fwd[2] - right[2] * fwd[1], right[2] * fwd[0] - right[0] * fwd[2], right[0] * fwd[1] - right[1] * fwd[0]];
  const dot = (a, b) => a.reduce((s, v, j) => s + v * b[j], 0);
  const z = dot(d, fwd), x = dot(d, right), y = dot(d, up);
  const t = Math.tan(17 * Math.PI / 360);
  return [0.5 + 0.5 * (x / (z * t * aspect)), 0.5 - 0.5 * (y / (z * t))];
}
function spanOf(box, cam, aspect) {
  const pr = box.map((c) => projBase(c, cam, aspect));
  const xs = pr.map((c) => c[0]), ys = pr.map((c) => c[1]);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  return { x0, x1, y0, y1, sx: x1 - x0, sy: y1 - y0, cx: (x0 + x1) / 2, cy: (y0 + y1) / 2 };
}
function placeLeft(box, cam, aspect, left, width) {
  const s = spanOf(box, cam, aspect);
  const k = Math.min(width / s.sx, 0.90 / s.sy, 1.5);
  return { k, q: left - (0.5 + k * (s.x0 - 0.5)), qy: 0 };
}
function placeCentre(box, cam, aspect, centre, width) {
  const s = spanOf(box, cam, aspect);
  const k = Math.min(width / s.sx, 0.90 / s.sy, 1.5);
  return { k, q: centre - (0.5 + k * (s.cx - 0.5)), qy: 0 };
}
function fitPort(box, cam, aspect, width, cx, cy) {
  const s = spanOf(box, cam, aspect);
  const k = Math.min(width / s.sx, 0.56 / s.sy);
  return { k, q: cx - 0.5 - k * (s.cx - 0.5), qy: cy - 0.5 - k * (s.cy - 0.5) };
}
// Desktop: put `box` at an exact viewport width span and centre (x, and y
// when centreY is given), with no height cap (the caller picked the span).
function placeBox(box, cam, aspect, width, centreX, centreY = null) {
  const s = spanOf(box, cam, aspect);
  const k = width / s.sx;
  return {
    k,
    q: centreX - (0.5 + k * (s.cx - 0.5)),
    qy: centreY === null ? 0 : centreY - (0.5 + k * (s.cy - 0.5)),
  };
}
export function viewOffset(t, portrait = false, aspect = 1.7) {
  t = clamp6(t);
  const cam = cameraAt(t, CAM_DESK);
  let targets, wins;
  if (portrait) {
    // Fit each phase at its own representative camera, then blend: fitting a
    // small box at the wide hero camera (or vice versa) would blow up k.
    // Sound/colour/titles fit the strip itself: 0.86 of the width, centre
    // height 0.34. Premiere fits the screen face at 0.80 of the width.
    const REP_T = [0.1, 0.5, 1.5, 2.4, 3.3, 4.5, 5.3, 5.95];
    const BOXES = [SUBJECT_BOXES.hero, SUBJECT_BOXES.cutting, STRIP_BOXES.sound, STRIP_BOXES.colour,
      STRIP_BOXES.titles, SUBJECT_BOXES.claude, SCREEN_BOX, SUBJECT_BOXES.end];
    const FIT = [[0.94, 0.5, 0.38], [0.94, 0.5, 0.38], [0.86, 0.5, 0.34], [0.86, 0.5, 0.34],
      [0.86, 0.5, 0.34], [0.94, 0.5, 0.38], [0.80, 0.5, 0.38], [0.94, 0.5, 0.38]];
    targets = PHASES.map((ph, i) => fitPort(BOXES[i], cameraAt(REP_T[i], CAM_DESK), aspect, ...FIT[i]));
    targets[7] = targets[0]; // end frame = hero frame, exactly
    wins = WIN_PORT;
  } else {
    // Hero and end use the identical placement (same box, same camera key),
    // so the end frame matches the hero frame exactly.
    // FIX4 placement: the subject keeps its size and moves away from the
    // copy block where that clears the projected outline by >=24px:
    // hero/end shift right (tree vs hero copy), cutting drops slightly
    // (tree passes below the copy), sound/colour shift left at the same
    // span (stair, balcony and handrail clear the right copy and logo),
    // titles shift right and shrink (upper left wall clears the copy).
    targets = [
      { ...placeLeft(SUBJECT_BOXES.hero, cam, aspect, 0.36, 0.63), qy: 0.08 },
      { ...placeLeft(SUBJECT_BOXES.cutting, cam, aspect, 0.40, 0.52), qy: 0.035 },
      placeBox(STRIP_BOXES.sound, cam, aspect, 0.30, 0.25),
      placeBox(STRIP_BOXES.colour, cam, aspect, 0.30, 0.25),
      placeBox(STRIP_BOXES.titles, cam, aspect, 0.34, 0.79),
      placeBox(SUBJECT_BOXES.claude, cam, aspect, 0.60, 0.70, 0.50),
      placeBox(SCREEN_BOX, cam, aspect, 0.40, 0.75, 0.48),
      { ...placeLeft(SUBJECT_BOXES.end, cam, aspect, 0.36, 0.63), qy: 0.08 },
    ];
    wins = WIN_DESK;
  }
  let cur = targets[0];
  for (let i = 0; i < wins.length; i++) {
    const u = seg(t, wins[i][0], wins[i][1]);
    const nx = targets[i + 1];
    cur = { k: lerp(cur.k, nx.k, u), q: lerp(cur.q, nx.q, u), qy: lerp(cur.qy || 0, nx.qy || 0, u) };
  }
  return cur;
}

function baseState(p) { // the cutting room, unchanged (p = t for t <= 1)
  p = clamp01(p);
  const s = segs(p);
  const settle = (p > 0.855 && p < 0.9) ? 0.004 * seg(p, 0.855, 0.875) : 0;
  const cards = [];
  for (let i = 0; i < 8; i++) {
    const bx = X0[i] + benchX(i, s);
    const bad = TIP[i];
    if (bad && p >= bad[0]) {
      cards.push(tumbled(i, X0[i] + benchX(i, segs(bad[0])), clamp01((p - bad[0]) / (bad[1] - bad[0]))));
    } else {
      const raised = bad ? RAISE * seg(p, RAISE_T[0], RAISE_T[1]) : 0;
      cards.push({ x: bx, y: BENCH_Y + raised - settle, z: BENCH_Z, rx: LEAN, ry: 0, rz: 0, mode: 'bench' });
    }
  }
  return { bladeY: bladeY(p), cards, camera: cameraAt(p, CAM_DESK) };
}

export function state(tIn, portrait = false) {
  const t = clamp6(tIn);
  const base = baseState(Math.min(t, 1));
  const cards = base.cards;
  const title = titleCardAt(t);
  if (t > 1) {
    const cx = stripCentreX(t), topY = stripTopY(t);
    for (const idx of ORDER_LR) cards[idx] = benchPose(cx + OFF5[idx], topY);
    // Premiere flight (title card first, then the strip left to right).
    for (let k = 0; k < 6; k++) {
      const key = ORD6[k];
      const start = key === 'title'
        ? { x: title.x, y: title.y, z: title.z, rx: title.rx, ry: 0, rz: 0 }
        : cards[key];
      const fp = flyPose(start, k, t);
      if (key === 'title') { title.x = fp.x; title.y = fp.y; title.z = fp.z; title.rx = fp.rx; title.mode = fp.mode; }
      else cards[key] = fp;
    }
  }
  const bars = [];
  for (let i = 0; i < BAR_N; i++) bars.push(barAt(t, i));
  const plate1Top = lerp(PLATE1.top0, PLATE1.top1, seg(t, 1.80, 2.05));
  const plate2Top = lerp(PLATE2.top0, PLATE2.top1, seg(t, 3.82, 4.10));
  const bu = seg(t, 4.18, 4.44);
  return {
    bladeY: base.bladeY,
    cards,
    titleCard: title,
    bars,
    leveller: { x1: 2.92, x2: 6.68, z: BAR_Z, bottomY: levellerBottomY(t), visible: t >= 1.0 && t < 1.66 },
    gel: { x: gelX(t), trailingEdge: gelX(t) - GEL.w / 2, z: GEL.z, yBot: GEL.yBot, visible: t >= 2.05 },
    swatches: Array.from({ length: 6 }, (_, i) => swatchAt(t, i)),
    plates: ORDER_LR.map((idx, i) => plateAt(t, i, cards[idx])),
    plate1: { ...PLATE1, topY: plate1Top, cx: (PLATE1.x1 + PLATE1.x2) / 2, cz: (PLATE1.z1 + PLATE1.z2) / 2, visible: t >= 1.22 },
    plate2: { ...PLATE2, topY: plate2Top, cx: (PLATE2.x1 + PLATE2.x2) / 2, cz: (PLATE2.z1 + PLATE2.z2) / 2, visible: t >= 2.72 },
    bubble: { ...BUBBLE, visible: t >= 4.18, unfold: bu, scaleY: 0.02 + 0.98 * bu, typed: seg(t, 4.26, 4.44), scale: bubbleScale(portrait) },
    screen: { lit: seg(t, 5.16, 5.18), filmT: Math.max(0, t - 5.18), visible: t >= 5.16 },
    stripCentreX: t <= 1 ? cards[3].x : stripCentreX(t),
    stripTopY: t <= 1 ? 0.92 : stripTopY(t),
    camera: cameraAt(t, CAM_DESK),
    shadowFocus: shadowFocus(t),
  };
}
export default state;
