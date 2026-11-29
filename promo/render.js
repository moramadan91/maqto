// usage: node render.js stills <outdir> t1 t2 ...   |   node render.js frames <outdir> [fps]
const { chromium } = require('playwright');
const path = require('path');
(async () => {
  const [mode, out, ...rest] = process.argv.slice(2);
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1080, height: 1920 } });
  await p.goto('file://' + path.join(__dirname, 'promo.html'));
  await p.evaluate(() => document.fonts.ready);
  await p.waitForFunction(() => window.ready === true, null, { timeout: 30000 });
  const stage = await p.$('#stage');
  const shot = async (t, f) => { await p.evaluate(t => seek(t), t); await stage.screenshot({ path: f, type: 'jpeg', quality: 92 }); };
  if (mode === 'stills') for (const t of rest) await shot(+t, `${out}/t${t}.jpg`);
  else {
    const fps = +(rest[0] || 30), dur = await p.evaluate(() => window.DUR);
    for (let i = 0; i < Math.round(dur * fps); i++) await shot(i / fps, `${out}/f${String(i).padStart(5, '0')}.jpg`);
    require('fs').writeFileSync(`${out}/sfx.json`, JSON.stringify(await p.evaluate(() => SFX)));
  }
  await b.close();
})();
