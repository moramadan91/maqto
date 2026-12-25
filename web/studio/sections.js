import { layout } from './demo-layout.js';
import { createDemoAnim } from './demo-anim.js';

const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
const RTL = document.documentElement.lang === 'ar';
const STR = RTL
  ? { copy: 'نسخ', copied: 'اتنسخ', title: 'أول ضوء', undone: 'رجعت زي ما كانت.',
      cut: 'تم. اتشالت سكتتين.', titleDone: 'تم. العنوان بقى في الأول.', warm: 'تم. كل اللقطات بقت بنفس اللون الدافي.' }
  : { copy: 'Copy', copied: 'Copied', title: 'First light', undone: 'Undone.',
      cut: 'Done. Two silences are gone.', titleDone: 'Done. The title is at the start.', warm: 'Done. Every shot has the same warm look.' };

// ---------- Download: visitor's own system first ----------
const dlBoard = document.querySelector('.dl-board');
if (dlBoard) {
  const ua = navigator.userAgent || '';
  let own = 'mac';
  if (/Windows/i.test(ua)) own = 'win';
  else if (/iPhone|iPad|iPod/i.test(ua)) own = 'ios';
  const rows = [...dlBoard.querySelectorAll('.dl-row')];
  const mine = rows.find((r) => r.dataset.platform === own);
  if (mine && rows[0] !== mine) dlBoard.insertBefore(mine, rows[0]);
}

// ---------- #install opens both install notes ----------
if (location.hash === '#install') {
  document.querySelectorAll('#install details').forEach((d) => { d.open = true; });
}

// ---------- Boards: layers stack in when first seen ----------
const boards = document.querySelectorAll('.board');
if (!reduced && 'IntersectionObserver' in window) {
  for (const b of boards) b.classList.add('armed', 'notrans');
  void document.body.offsetWidth; // arm without animating to the offset state
  requestAnimationFrame(() => {
    for (const b of boards) b.classList.remove('notrans');
  });
  const boardIO = new IntersectionObserver((entries) => {
    for (const e of entries) {
      if (e.isIntersecting) { e.target.classList.add('in'); boardIO.unobserve(e.target); }
    }
  }, { threshold: 0.15 });
  for (const b of boards) boardIO.observe(b);
} else {
  for (const b of boards) b.classList.add('in');
}

// ---------- Copy buttons (terminal notes) ----------
for (const wrap of document.querySelectorAll('.cmd')) {
  const btn = wrap.querySelector('.copy-btn');
  const code = wrap.querySelector('code');
  if (!btn || !code) continue;
  let timer = null;
  btn.addEventListener('click', async () => {
    const text = code.textContent.trim();
    try {
      await navigator.clipboard.writeText(text);
    } catch (e) {
      const ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand('copy'); } catch (e2) { /* leave text uncopied */ }
      ta.remove();
    }
    btn.textContent = STR.copied;
    clearTimeout(timer);
    timer = setTimeout(() => { btn.textContent = STR.copy; }, 1500);
  });
}

// ---------- Claude demo ----------
const stripEl = document.getElementById('demo-strip');
if (stripEl) {
  const answerEl = document.getElementById('demo-answer');
  const buttons = {
    cut: document.querySelector('[data-edit="cut"]'),
    title: document.querySelector('[data-edit="title"]'),
    warm: document.querySelector('[data-edit="warm"]'),
  };
  const flags = { cut: false, title: false, warm: false };

  // Card artwork, drawn like the story cards in main.js (flat paper bands,
  // boat moved along the strip, sprocket dots at the bottom).
  const boat = (bx, by, s, shadow) => {
    const shape = (fill, dx, dy) => `
      <g fill="${fill}">
        <path d="M ${bx + dx - 52 * s} ${by + dy} L ${bx + dx + 52 * s} ${by + dy} L ${bx + dx + 30 * s} ${by + dy + 26 * s} L ${bx + dx - 30 * s} ${by + dy + 26 * s} Z"/>
        <path d="M ${bx + dx} ${by + dy} L ${bx + dx} ${by + dy - 44 * s} L ${bx + dx + 34 * s} ${by + dy} Z"/>
        <path d="M ${bx + dx} ${by + dy} L ${bx + dx} ${by + dy - 36 * s} L ${bx + dx - 28 * s} ${by + dy} Z"/>
      </g>`;
    return shape(shadow, 9 * s, 7 * s) + shape('#ffffff', 0, 0);
  };
  const waves = (y, horizon) => [0.42, 0.84].map((f) => {
    const wy = horizon + (y - horizon) * f;
    let d = '';
    for (let wx = -16; wx <= 492; wx += 8) {
      const yy = wy + 5 * Math.sin((wx - 24) * 0.045 + wy);
      d += `${wx === -16 ? 'M' : 'L'} ${wx} ${yy.toFixed(1)} `;
    }
    return `<path d="${d}" stroke="rgba(255,255,255,.55)" stroke-width="4" fill="none"/>`;
  }).join('');
  const sprockets = Array.from({ length: 8 }, (_, k) =>
    `<rect x="${44 + k * 54}" y="326" width="24" height="12" rx="4" fill="#14302d"/>`).join('');

  // Sun fixed at the upper right of every card; the boat (a fraction of
  // the card width, from demo-layout.js) stays between 18% and 62% so it
  // never reaches the sun.
  const SUN = { fx: 0.86, yOff: 52, r: 36 };
  function shotSVG(boatU, warm) {
    const px = 24, py = 22, pw = 452, ph = 282, horizon = py + ph * 0.58;
    const bx = boatU * 500, by = horizon - 46;
    const sunCx = px + pw * SUN.fx, sunCy = py + SUN.yOff;
    const uid = String(boatU).replace('.', 'p');
    if (!warm) {
      return `<svg viewBox="0 0 500 360" aria-hidden="true">
        <rect width="500" height="360" fill="#ffffff"/>
        <clipPath id="clipN${uid}"><rect x="${px}" y="${py}" width="${pw}" height="${ph}"/></clipPath>
        <g clip-path="url(#clipN${uid})">
          <rect x="${px - 40}" y="${py - 40}" width="${pw + 80}" height="${ph * 0.58 + 40}" fill="#e9f1ee"/>
          <rect x="${px - 40}" y="${horizon}" width="${pw + 80}" height="${ph * 0.42 + 40}" fill="#17786d"/>
          <circle cx="${sunCx}" cy="${sunCy}" r="${SUN.r}" fill="#f0b24a"/>
          ${waves(py + ph, horizon)}
          ${boat(bx, by, 1.8, '#2fa195')}
        </g>${sprockets}</svg>`;
    }
    const band = (i) => {
      const a = [247, 201, 138], b = [242, 169, 125], u = i / 4;
      const c = a.map((v, j) => Math.round(v + (b[j] - v) * u));
      const bh = (horizon - py) / 4;
      return `<rect x="${px}" y="${py + i * bh}" width="${pw}" height="${bh + 1}" fill="rgb(${c.join(',')})"/>`;
    };
    return `<svg viewBox="0 0 500 360" aria-hidden="true">
      <rect width="500" height="360" fill="#ffffff"/>
      <clipPath id="clipW${uid}"><rect x="${px}" y="${py}" width="${pw}" height="${ph}"/></clipPath>
      <g clip-path="url(#clipW${uid})">
        ${[0, 1, 2, 3].map(band).join('')}
        <rect x="${px}" y="${horizon}" width="${pw}" height="${py + ph - horizon}" fill="#0f4f4a"/>
        <circle cx="${sunCx}" cy="${sunCy}" r="${SUN.r}" fill="#f0a24a"/>
        ${waves(py + ph, horizon)}
        ${boat(bx, by, 1.8, '#f7d9a0')}
      </g>${sprockets}</svg>`;
  }
  function silenceSVG(warm) {
    // Silence cards are 45% as wide as a shot, so their artwork uses a
    // matching 225x360 viewBox instead of squeezing the shot picture.
    const px = 10, py = 22, pw = 205, ph = 282, horizon = py + ph * 0.58;
    const dots = Array.from({ length: 3 }, (_, k) =>
      `<rect x="${28 + k * 62}" y="326" width="24" height="12" rx="4" fill="#14302d"/>`).join('');
    const sky = warm
      ? [0, 1, 2, 3].map((i) => {
          const a = [247, 201, 139], b = [242, 169, 125], u = i / 4;
          const c = a.map((v, j) => Math.round(v + (b[j] - v) * u));
          const bh = (horizon - py) / 4;
          return `<rect x="${px}" y="${py + i * bh}" width="${pw}" height="${bh + 1}" fill="rgb(${c.join(',')})"/>`;
        }).join('')
      : `<rect x="${px}" y="${py}" width="${pw}" height="${horizon - py}" fill="#e9f1ee"/>`;
    const sea = warm ? '#0f4f4a' : '#17786d';
    return `<svg viewBox="0 0 225 360" aria-hidden="true">
      <rect width="225" height="360" fill="#ffffff"/>
      ${sky}
      <rect x="${px}" y="${horizon}" width="${pw}" height="${py + ph - horizon}" fill="${sea}"/>
      ${waves(py + ph, horizon)}
      ${dots}</svg>`;
  }
  const titleSVG = `<svg viewBox="0 0 500 360" aria-hidden="true">
    <rect width="500" height="360" fill="#2fa195"/>
    <text x="250" y="182" text-anchor="middle" dominant-baseline="middle"${RTL ? ' direction="rtl" transform="translate(500 0) scale(-1 1)"' : ''}
      font-family="${RTL ? "'Readex Pro',system-ui,sans-serif" : "'Funnel Display','Funnel Sans',sans-serif"}" font-weight="600" font-size="72" fill="#ffffff">${STR.title}</text></svg>`;

  // Build the seven cards plus the title card. A shot card carries both
  // palettes; the warm one is revealed when the gel edge passes it.
  const elById = new Map();
  function makeCard(id, kind, boatU) {
    const el = document.createElement('div');
    el.className = 'dcard';
    el.dataset.id = id;
    el.dataset.kind = kind;
    if (kind === 'title') el.innerHTML = titleSVG;
    else if (kind === 'silence') el.innerHTML = `<span class="art">${silenceSVG(false)}</span><span class="art warm-art">${silenceSVG(true)}</span>`;
    else el.innerHTML = `<span class="art">${shotSVG(boatU, false)}</span><span class="art warm-art">${shotSVG(boatU, true)}</span>`;
    stripEl.appendChild(el);
    elById.set(id, el);
    return el;
  }
  // Strip order and boat fractions mirror demo-layout.js (silences after
  // shots 1 and 3; boat centres between 28% and 58% of the artwork).
  const boatOf = (id) => layout({ cut: false, title: false, warm: false }, 500)
    .cards.find((c) => c.id === id)?.boat ?? 0;
  makeCard('title', 'title', null);
  for (let i = 0; i < 5; i++) {
    makeCard(`shot${i + 1}`, 'card', boatOf(`shot${i + 1}`));
    if (i === 0) makeCard('silence0', 'silence', null);
    if (i === 2) makeCard('silence2', 'silence', null);
  }
  const gel = document.createElement('div');
  gel.className = 'gel';
  gel.setAttribute('aria-hidden', 'true');
  stripEl.appendChild(gel);

  // One rAF loop advances every running animation (card tweens and the
  // gel sweep) through the pure state machine in demo-anim.js, and the
  // loop ends only when nothing is left running.
  const anim = createDemoAnim(stripEl.clientWidth, { reduced });
  let rafId = null;
  function loop(now) {
    render(anim.tick(now));
    if (!anim.done) rafId = requestAnimationFrame(loop);
    else rafId = null;
  }
  function ensureLoop() {
    if (rafId === null) rafId = requestAnimationFrame(loop);
  }
  function render(snap) {
    stripEl.style.height = `${snap.stripH}px`;
    for (const c of snap.cards) {
      const el = elById.get(c.id);
      if (c.hidden) { el.style.display = 'none'; continue; }
      el.style.display = '';
      el.style.width = `${c.w}px`;
      el.style.height = `${c.h}px`;
      el.style.transform = `translateX(${c.x}px) translateY(${c.y}px) rotate(${c.rot}deg)`;
      el.style.opacity = String(c.opacity);
      el.classList.toggle('is-warm', c.warm);
    }
    gel.style.width = `${snap.gel.w}px`;
    gel.style.height = `${snap.gel.h}px`;
    gel.style.top = `${(snap.cardH - snap.gel.h) / 2}px`;
    gel.style.transform = `translateX(${snap.gel.pos}px)`;
    gel.style.opacity = snap.gel.visible ? '1' : '0';
  }

  const messages = {
    cut: STR.cut,
    title: STR.titleDone,
    warm: STR.warm,
  };
  function onToggle(key) {
    const on = !anim.flags[key];
    anim.toggle(key, performance.now());
    buttons[key].setAttribute('aria-pressed', String(on));
    answerEl.textContent = on ? messages[key] : STR.undone;
    ensureLoop();
    render(anim.snapshot());
  }
  for (const key of Object.keys(buttons)) {
    buttons[key].addEventListener('click', () => onToggle(key));
  }

  render(anim.snapshot());
  let lastStripW = stripEl.clientWidth;
  const relayout = () => {
    const wNow = stripEl.clientWidth;
    if (wNow === lastStripW) return; // height-only change from a toggle
    lastStripW = wNow;
    if (rafId !== null) { cancelAnimationFrame(rafId); rafId = null; }
    render(anim.reset(wNow));
  };
  if ('ResizeObserver' in window) new ResizeObserver(relayout).observe(stripEl);
  addEventListener('resize', relayout);
}

// ---------- Direct downloads ----------
// Chrome blocks a .dmg that a page starts by itself, so the click must land on the file. /get/* stays as the fallback.
const FILES = { mac: /\.dmg$/i, win: /setup\.exe$/i };
fetch('https://api.github.com/repos/moramadan91/maqto/releases/latest')
  .then((r) => (r.ok ? r.json() : Promise.reject(r.status)))
  .then((rel) => {
    for (const [os, re] of Object.entries(FILES)) {
      const a = document.querySelector(`.dl-row[data-platform="${os}"] .dl-btn`);
      const file = rel.assets.find((x) => re.test(x.name));
      if (!a || !file) continue;
      a.href = file.browser_download_url;
      // Keeps the download count the /get pages gave us.
      a.addEventListener('click', () => window.va?.('pageview', { path: `/get/${os}`, route: `/get/${os}` }));
    }
  })
  .catch(() => {});
