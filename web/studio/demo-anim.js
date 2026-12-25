// Pure animation state machine for the Claude demo strip.
// No DOM, no rAF, no clocks: the caller passes fake/real times to toggle()
// and tick(), which advances every running tween and the gel sweep in one
// pass. The settled state is a pure function of the three flags, so any
// click order/speed converges to layout(flags) once ticked past the end.
import { layout } from './demo-layout.js';

const ALL_IDS = ['title', 'shot1', 'silence0', 'shot2', 'shot3', 'silence2', 'shot4', 'shot5'];
const KIND_OF = (id) => (id === 'title' ? 'title' : id.startsWith('silence') ? 'silence' : 'card');
const CARD_RATIO = 0.72; // card height / normal width (matches sections.js)

const easeInOut = (u) => u * u * (3 - 2 * u);
const easeSettle = (u) => { const c = 1.2; return 1 + (c + 1) * Math.pow(u - 1, 3) + c * Math.pow(u - 1, 2); };

export function createDemoAnim(width, { reduced = false } = {}) {
  let W = Math.max(0, Number(width) || 0);
  const flags = { cut: false, title: false, warm: false };
  const cards = new Map(); // id -> {id,kind,boat,x,y,rot,opacity,w,hidden,warm}
  const tweens = new Map(); // id -> {from,to,start,duration,delay,ease,hideOnDone}
  let gel = null; // {pos,from,to,start,duration,on,w,h}

  const layNow = () => layout(flags, W);
  const cardH = (lay) => lay.normalW * CARD_RATIO;

  function settle() {
    tweens.clear();
    gel = null;
    const lay = layNow();
    const h = cardH(lay);
    const inLay = new Map(lay.cards.map((c) => [c.id, c]));
    for (const id of ALL_IDS) {
      const t = inLay.get(id);
      const prev = cards.get(id);
      cards.set(id, {
        id, kind: KIND_OF(id), boat: t ? t.boat : (prev?.boat ?? null),
        x: t ? t.x : (prev?.x ?? 0), y: 0, rot: 0, opacity: 1,
        w: t ? t.w : (prev?.w ?? lay.normalW),
        hidden: !t, warm: id !== 'title' && flags.warm,
      });
    }
    return h;
  }
  settle();

  function tween(id, to, { duration = 380, delay = 0, ease = easeInOut, hideOnDone = false, now = 0 } = {}) {
    const c = cards.get(id);
    tweens.set(id, {
      from: { x: c.x, y: c.y, rot: c.rot, opacity: c.opacity },
      to: { x: to.x ?? c.x, y: to.y ?? c.y, rot: to.rot ?? c.rot, opacity: to.opacity ?? c.opacity },
      start: now, duration, delay, ease, hideOnDone,
    });
  }

  function startGel(on, now) {
    const lay = layNow();
    const gelW = 0.9 * lay.normalW, gelH = 1.25 * cardH(lay);
    const offLeft = -gelW - 10, offRight = W + 10;
    const from = gel ? gel.pos : (on ? offLeft : offRight);
    const total = offRight - offLeft;
    const span = Math.abs((on ? offRight : offLeft) - from);
    gel = {
      pos: from, from, to: on ? offRight : offLeft, start: now,
      duration: total > 0 ? 900 * span / total : 0, on, w: gelW, h: gelH,
    };
    if (!(gel.duration > 0)) finishGel();
  }
  function finishGel() {
    const on = gel ? gel.on : flags.warm;
    gel = null;
    // Cards may have moved while the gel swept; the settled warm state is
    // the flag, for every shot/silence (hidden ones included, so a silence
    // that later returns from a cut comes back already warm).
    for (const c of cards.values()) if (c.kind !== 'title') c.warm = on;
  }

  function toggle(key, now = 0) {
    if (!['cut', 'title', 'warm'].includes(key)) return;
    flags[key] = !flags[key];
    const on = flags[key];
    if (reduced) { settle(); return; }
    const lay = layNow();
    const h = cardH(lay);
    const target = new Map(lay.cards.map((c) => [c.id, c]));

    if (key === 'cut') {
      if (on) {
        for (const id of ['silence0', 'silence2']) {
          const c = cards.get(id);
          c.hidden = false;
          tween(id, { y: h + 70, rot: 16, opacity: 0 }, { duration: 420, ease: easeInOut, hideOnDone: true, now });
        }
        for (const c of lay.cards) {
          const card = cards.get(c.id);
          card.w = c.w; card.boat = c.boat;
          tween(c.id, { x: c.x, y: 0, rot: 0, opacity: 1 }, { duration: 380, delay: 140, now });
        }
      } else {
        for (const c of lay.cards) {
          const card = cards.get(c.id);
          const wasHidden = card.hidden;
          card.hidden = false; card.w = c.w; card.boat = c.boat;
          if (c.kind === 'silence') {
            if (wasHidden) { card.x = c.x; card.y = h + 70; card.rot = 16; card.opacity = 0; }
            tween(c.id, { x: c.x, y: 0, rot: 0, opacity: 1 }, { duration: 420, delay: 140, now });
          } else {
            tween(c.id, { x: c.x, y: 0, rot: 0, opacity: 1 }, { duration: 380, now });
          }
        }
      }
    } else if (key === 'title') {
      const title = cards.get('title');
      if (on) {
        const c = target.get('title');
        title.w = c.w; title.boat = c.boat;
        if (title.hidden) { title.x = c.x; title.y = -(h + 30); title.rot = 0; title.opacity = 1; }
        title.hidden = false;
        tween('title', { x: c.x, y: 0, opacity: 1 }, { duration: 460, ease: easeSettle, now });
        for (const cc of lay.cards) {
          if (cc.id === 'title') continue;
          const card = cards.get(cc.id);
          card.w = cc.w; card.boat = cc.boat;
          tween(cc.id, { x: cc.x, y: 0, rot: 0, opacity: 1 }, { duration: 380, now });
        }
      } else {
        tween('title', { y: -(h + 30), opacity: 0 }, { duration: 460, ease: easeInOut, hideOnDone: true, now });
        for (const cc of lay.cards) {
          const card = cards.get(cc.id);
          card.w = cc.w; card.boat = cc.boat;
          tween(cc.id, { x: cc.x, y: 0, rot: 0, opacity: 1 }, { duration: 380, delay: 120, now });
        }
      }
    } else if (key === 'warm') {
      startGel(on, now);
    }
  }

  function tick(now = 0) {
    if (reduced) return snapshot();
    // Advance every tween first, then let the gel judge warm against the
    // poses as they are this frame.
    for (const [id, tw] of [...tweens]) {
      let u = tw.duration > 0 ? (now - tw.start - tw.delay) / tw.duration : 1;
      const c = cards.get(id);
      if (u >= 1) {
        Object.assign(c, tw.to);
        tweens.delete(id);
        if (tw.hideOnDone) c.hidden = true;
        continue;
      }
      if (u < 0) u = 0;
      const e = tw.ease(u);
      for (const k of ['x', 'y', 'rot', 'opacity']) c[k] = tw.from[k] + (tw.to[k] - tw.from[k]) * e;
    }
    if (gel) {
      let u = gel.duration > 0 ? (now - gel.start) / gel.duration : 1;
      u = Math.min(1, Math.max(0, u));
      gel.pos = gel.from + (gel.to - gel.from) * easeInOut(u);
      // Trailing edge passes a card's near edge: left edge for a
      // left-to-right sweep, right edge coming back.
      const edge = gel.on ? gel.pos : gel.pos + gel.w;
      for (const c of cards.values()) {
        if (c.kind === 'title') continue;
        c.warm = gel.on ? edge >= c.x : edge <= c.x + c.w;
      }
      if (u >= 1) finishGel();
    }
    return snapshot();
  }

  function snapshot() {
    const lay = layNow();
    const h = cardH(lay);
    return {
      width: W, flags: { ...flags }, done: tweens.size === 0 && !gel,
      normalW: lay.normalW, gap: lay.gap, cardH: h, stripH: h + 12,
      cards: ALL_IDS.map((id) => {
        const c = cards.get(id);
        return { id: c.id, kind: c.kind, boat: c.boat, x: c.x, y: c.y, rot: c.rot,
          opacity: c.opacity, w: c.w, h, hidden: c.hidden, warm: c.warm };
      }),
      gel: {
        pos: gel ? gel.pos : (flags.warm ? W + 10 : -10),
        w: gel ? gel.w : 0.9 * lay.normalW,
        h: gel ? gel.h : 1.25 * h,
        visible: !!gel,
      },
    };
  }

  function reset(newWidth) {
    W = Math.max(0, Number(newWidth) || 0);
    settle();
    return snapshot();
  }

  return {
    get flags() { return flags; },
    get done() { return tweens.size === 0 && !gel; },
    toggle, tick, snapshot, reset,
  };
}
