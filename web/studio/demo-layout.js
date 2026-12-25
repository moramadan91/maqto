// Pure layout for the Claude demo film strip.
// Seven cards: five normal shots and two narrow silence cards (45% of a
// normal card's width). The title card, when present, is a normal-width
// card at the front. Cutting removes the silence cards. Warm only changes
// colours, never geometry.
//
// layout({ cut, title, warm }, width) -> { width, gap, normalW, cards }
// cards are in strip order: { id, kind, x, w, boat }
//   kind: 'title' | 'card' | 'silence'
//   boat: centre of the boat as a fraction of the 500-wide card artwork,
//   moving from 0.28 on the first shot to 0.58 on the last. The range is
//   set so the whole boat (hull, sails and shadow copy at the story scale
//   in sections.js) lies inside the picture with >=4% margin and stays
//   clear of the sun, null when there is no boat.

// Normal (non-silence) strip order; silences sit between shots 0-1 and 2-3.
// Below 480px the strip shows only shots 1, 3, 5 (indexes 0, 2, 4) with
// both silences between them, so a card stays about 75px wide; the hidden
// shots are not in the layout (and sections.js keeps them display:none).
const SHOTS = ['shot1', 'shot2', 'shot3', 'shot4', 'shot5'];
const PHONE_SHOT_INDEXES = [0, 2, 4];
const SILENCE_AFTER = new Set([0, 2]); // shot indexes after which a silence sits
const SILENCE_RATIO = 0.45;
const BOAT_MIN = 0.28, BOAT_MAX = 0.58;

export function layout(flags, width) {
  const { cut = false, title = false } = flags || {};
  const w = Math.max(0, Number(width) || 0);
  const gap = w < 400 ? 4 : w < 600 ? 6 : 8;
  const shotIndexes = w < 480 ? PHONE_SHOT_INDEXES : SHOTS.map((_, i) => i);

  const kinds = [];
  if (title) kinds.push({ id: 'title', kind: 'title', boat: null });
  for (const i of shotIndexes) {
    kinds.push({ id: SHOTS[i], kind: 'card', boat: BOAT_MIN + (BOAT_MAX - BOAT_MIN) * i / (SHOTS.length - 1) });
    if (!cut && SILENCE_AFTER.has(i)) {
      kinds.push({ id: `silence${i}`, kind: 'silence', boat: null });
    }
  }

  const units = kinds.reduce((s, k) => s + (k.kind === 'silence' ? SILENCE_RATIO : 1), 0);
  const avail = w - gap * Math.max(0, kinds.length - 1);
  const normalW = units > 0 ? avail / units : 0;

  let x = 0;
  const cards = kinds.map((k) => {
    const cw = k.kind === 'silence' ? normalW * SILENCE_RATIO : normalW;
    const card = { id: k.id, kind: k.kind, x, w: cw, boat: k.boat };
    x += cw + gap;
    return card;
  });
  return { width: w, gap, normalW, cards };
}
