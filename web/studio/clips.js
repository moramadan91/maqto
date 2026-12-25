// Pure pose maths for the floating picture clips (SPEC7 section 4).
// clipPose(i, t, seconds) -> { cx, cy, scale, rot, opacity, hidden, mode,
//   boatU, sunLift, playhead, playheadOpacity }
// cx/cy are viewport fractions (card centre), scale multiplies the base
// card width (CLIP_W of the viewport width). Deterministic: seeded
// constants only, no Math.random. t is story time 0..6, seconds is wall
// time since load (fixed at 2 by main.js when ?t= is frozen).
const clamp01 = (v) => Math.min(1, Math.max(0, v));
const smooth = (u) => { u = clamp01(u); return u * u * (3 - 2 * u); };
const lerp = (a, b, u) => a + (b - a) * u;
const TAU = Math.PI * 2;

export const CLIP_N = 6;
export const CLIP_W = 0.084; // base card width, fraction of viewport width (SPEC8: 12% larger)
export const CLIP_END_SCALE = 0.82; // lined-up strip cards, fraction of base
export const CLIP_STRIP_X0 = 0.075; // strip left edge, fraction of width
export const CLIP_STRIP_Y = 0.62; // strip centre height, fraction of height

// Seeded hero cluster: loose, lightly overlapping, under the hero copy.
const HERO = [
  { x: 0.115, y: 0.705, rot: -12, scale: 1.00 },
  { x: 0.215, y: 0.690, rot: 8, scale: 0.90 },
  { x: 0.305, y: 0.715, rot: -6, scale: 1.05 }, // the dark bad take (card 2)
  { x: 0.145, y: 0.850, rot: 10, scale: 0.95 },
  { x: 0.250, y: 0.835, rot: -14, scale: 1.10 },
  { x: 0.305, y: 0.875, rot: 5, scale: 0.85 },
];
// Drift periods (s) and phases, seeded per card.
const DRIFT_P1 = [6.5, 8.0, 5.5, 7.5, 9.0, 6.0];
const DRIFT_P2 = [8.5, 5.2, 9.0, 6.2, 7.2, 8.2];
const PHASE = [0.0, 1.7, 3.9, 2.6, 5.1, 4.4];

function drift(i, seconds) {
  const p1 = DRIFT_P1[i], p2 = DRIFT_P2[i], ph = PHASE[i];
  return {
    dx: 0.004 * Math.sin(TAU * seconds / p1 + ph) + 0.003 * Math.sin(TAU * seconds / p2 + ph * 1.7),
    dy: 0.008 * Math.sin(TAU * seconds / p2 + ph * 2.3) + 0.005 * Math.sin(TAU * seconds / p1 + 1.3 + ph),
    dr: 2.0 * Math.sin(TAU * seconds / p1 + ph * 0.9) + 1.0 * Math.sin(TAU * seconds / p2 + 2.1),
  };
}
function heroBoatU(i, seconds) {
  const p = DRIFT_P1[i] * 1.4;
  return 0.5 - 0.36 * Math.cos(TAU * seconds / p + PHASE[i]);
}
function heroSunLift(i, seconds) {
  return 0.5 + 0.5 * Math.sin(TAU * seconds / (DRIFT_P2[i] * 1.7) + PHASE[i] * 1.3);
}
function entrance(i, seconds) {
  return smooth((seconds - i * 0.09) / 0.45);
}

const LEAVE_T0 = 0.12, LEAVE_T1 = 0.26;
const FLY_TO = { x: 0.42, y: 0.78, scale: 0.4 };
const END_T0 = 5.80, END_STAGGER = 0.024, END_DUR = 0.06;

// Hero cluster placement in the free band under the copy (px): the raised
// cluster sits ~76px under the copy (60-90px band incl. drift); shrinks and
// recentres around cy when the band is shorter than the full cluster.
// 0.175*H is the offset from the cluster centre (0.79*H in pose coords) up to
// its topmost rotated corner.
export function clipFit(copyBottom, H) {
  const top = copyBottom + 76, bottom = 0.97 * H;
  const fit = Math.min(1, Math.max(0.35, (bottom - top) / (0.34 * H)));
  return { fit, cy: fit < 1 ? (top + bottom) / 2 + 0.01 * H * fit : top + 0.175 * H };
}

export function clipPose(i, t, seconds) {
  const base = { playhead: null, playheadOpacity: 0 };
  if (t > LEAVE_T1 && t < END_T0) {
    return { ...base, cx: 0, cy: 0, scale: 0, rot: 0, opacity: 0, hidden: true, mode: 'gone', boatU: 0.5, sunLift: 0.5 };
  }
  if (t >= END_T0) {
    // End: cards fly in from the left and snap edge to edge into one strip.
    const slotCx = CLIP_STRIP_X0 + (i + 0.5) * CLIP_W * CLIP_END_SCALE;
    const u = smooth((t - (END_T0 + i * END_STAGGER)) / END_DUR);
    const playhead = t >= 5.98 ? ((seconds / 4) % 1 + 1) % 1 : null;
    let boatU;
    if (playhead === null) boatU = heroBoatU(i, seconds);
    else boatU = 0.12 + 0.76 * clamp01(playhead * CLIP_N - i);
    return {
      cx: lerp(slotCx - 0.22, slotCx, u),
      cy: CLIP_STRIP_Y,
      scale: CLIP_END_SCALE * lerp(0.75, 1, u),
      rot: lerp(-6, 0, u),
      opacity: u,
      hidden: u <= 0,
      mode: 'end',
      boatU,
      sunLift: playhead === null ? heroSunLift(i, seconds) : playhead,
      playhead,
      playheadOpacity: playhead === null ? 0 : clamp01((t - 5.98) / 0.02),
    };
  }
  // Hero cluster, with the staggered load entrance.
  const h = HERO[i], d = drift(i, seconds), e = entrance(i, seconds);
  const hero = {
    cx: h.x + d.dx,
    cy: h.y + d.dy + (1 - e) * 0.02,
    scale: h.scale * lerp(0.85, 1, e),
    rot: h.rot + d.dr + (1 - e) * -8,
    opacity: e,
    hidden: e <= 0,
    mode: 'hero',
    boatU: heroBoatU(i, seconds),
    sunLift: heroSunLift(i, seconds),
  };
  if (t <= LEAVE_T0) return { ...base, ...hero };
  // Leaving: fly right towards the conveyor start, shrinking and fading.
  const u0 = clamp01((t - LEAVE_T0 - i * 0.015) / (LEAVE_T1 - LEAVE_T0 - 5 * 0.015));
  const u = smooth(u0);
  return {
    ...base,
    cx: lerp(hero.cx, FLY_TO.x, u),
    cy: lerp(hero.cy, FLY_TO.y, u) - 0.10 * Math.sin(Math.PI * u),
    scale: lerp(hero.scale, FLY_TO.scale, u),
    rot: lerp(hero.rot, 0, u),
    opacity: hero.opacity * (1 - smooth((u0 - 0.55) / 0.45)),
    hidden: u0 >= 1,
    mode: 'leave',
    boatU: hero.boatU,
    sunLift: hero.sunLift,
  };
}
export default clipPose;
