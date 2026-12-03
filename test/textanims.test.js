// test/textanims.test.js — contract checks for the Maqto text animation library.
// Run: node --test test/textanims.test.js  (loaded like other src browser files: plain require).
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const T = require('../src/textanims.js');

const EXISTING_IN = ['fade', 'slideUp', 'slideDown', 'slideLeft', 'slideRight', 'pop', 'zoomIn', 'grow', 'drop', 'rotateIn', 'spin', 'wipe', 'type', 'wordPop', 'wordFade', 'wordRise', 'flipIn', 'unfold', 'stretchIn', 'bounceIn', 'elastic', 'swingIn', 'rollIn', 'jackBox', 'blinkIn', 'glitchIn', 'wordDrop', 'wordZoom'];
const EXISTING_OUT = ['fade', 'slideUp', 'slideDown', 'slideLeft', 'slideRight', 'shrink', 'zoomOut', 'rotateOut', 'sink', 'wipe', 'typeErase', 'flipOut', 'squash', 'stretchOut', 'fall', 'blinkOut', 'glitchOut', 'wordFadeOut'];
const SIZE = 48, CTX = { text: 'hello world', len: 11 };
const vals = o => Object.values(o);

describe('MaqtoTextAnims catalog', () => {
  it('exports the exact API shape', () => {
    for (const k of ['IN', 'OUT', 'WORD_IN', 'WORD_OUT', 'CATS', 'name', 'catName']) assert.ok(k in T, 'missing ' + k);
    assert.ok(Array.isArray(T.CATS) && T.CATS.length >= 11);
    assert.equal(typeof T.name, 'function');
    assert.equal(typeof T.catName, 'function');
  });

  it('has 110+ IN-side and 110+ OUT-side anims, 25+ WORD_IN, 20+ WORD_OUT', () => {
    const nin = Object.keys(T.IN).length + Object.keys(T.WORD_IN).length;
    const nout = Object.keys(T.OUT).length + Object.keys(T.WORD_OUT).length;
    assert.ok(nin >= 110, 'IN side ' + nin);
    assert.ok(nout >= 110, 'OUT side ' + nout);
    assert.ok(Object.keys(T.WORD_IN).length >= 25);
    assert.ok(Object.keys(T.WORD_OUT).length >= 20);
  });

  it('ids are unique, camelCase, x-prefixed, and do not clash with built-ins', () => {
    const ids = [...Object.keys(T.IN), ...Object.keys(T.OUT), ...Object.keys(T.WORD_IN), ...Object.keys(T.WORD_OUT)];
    assert.equal(new Set(ids).size, ids.length, 'duplicate ids');
    for (const id of ids) assert.match(id, /^x[A-Z][A-Za-z0-9]*$/, 'bad id ' + id);
    for (const id of [...EXISTING_IN, ...EXISTING_OUT]) {
      assert.ok(!(id in T.IN) && !(id in T.OUT) && !(id in T.WORD_IN) && !(id in T.WORD_OUT), 'clash ' + id);
      assert.ok(!ids.includes(id), 'clash ' + id);
    }
  });

  it('every id has a cat listed in CATS and ar+en names', () => {
    const check = (table) => {
      for (const [id, e] of Object.entries(table)) {
        assert.ok(T.CATS.includes(e.cat), `${id}: unknown cat ${e.cat}`);
        assert.equal(typeof e.f, 'function', id);
        for (const lang of ['ar', 'en']) {
          const n = T.name(id, lang);
          assert.ok(typeof n === 'string' && n.length > 0 && n !== id, `${id} missing ${lang} name`);
        }
      }
    };
    check(T.IN); check(T.OUT); check(T.WORD_IN); check(T.WORD_OUT);
    for (const c of T.CATS) {
      assert.ok(T.catName(c, 'ar') && T.catName(c, 'ar') !== c);
      assert.ok(T.catName(c, 'en') && T.catName(c, 'en') !== c);
    }
  });
});

describe('rest poses', () => {
  it('IN f(1) equals rest pose (tolerance 1e-3)', () => {
    for (const [id, e] of Object.entries(T.IN)) {
      const r = e.f(1, SIZE, CTX);
      const get = (k, d) => (k in r ? r[k] : d);
      assert.ok(Math.abs(get('alpha', 1) - 1) < 1e-3, id + ' alpha');
      for (const k of ['dx', 'dy', 'rot']) assert.ok(Math.abs(get(k, 0)) < 1e-3, `${id} ${k}=${get(k, 0)}`);
      for (const k of ['sc', 'sx', 'sy']) assert.ok(Math.abs(get(k, 1) - 1) < 1e-3, `${id} ${k}=${get(k, 1)}`);
      assert.ok(Math.abs(get('wipe', 1) - 1) < 1e-3, id + ' wipe');
    }
  });

  it('OUT f(0) equals rest pose (tolerance 1e-3)', () => {
    for (const [id, e] of Object.entries(T.OUT)) {
      const r = e.f(0, SIZE, CTX);
      const get = (k, d) => (k in r ? r[k] : d);
      assert.ok(Math.abs(get('alpha', 1) - 1) < 1e-3, id + ' alpha');
      for (const k of ['dx', 'dy', 'rot']) assert.ok(Math.abs(get(k, 0)) < 1e-3, `${id} ${k}=${get(k, 0)}`);
      for (const k of ['sc', 'sx', 'sy']) assert.ok(Math.abs(get(k, 1) - 1) < 1e-3, `${id} ${k}=${get(k, 1)}`);
      assert.ok(Math.abs(get('wipeOut', 0)) < 1e-3, id + ' wipeOut');
    }
  });

  it('WORD_IN f(1) is rest, WORD_OUT f(0) is rest (tolerance 1e-3)', () => {
    for (const [id, e] of Object.entries(T.WORD_IN)) {
      for (let n = 1; n <= 4; n++) for (let i = 0; i < n; i++) {
        const r = e.f(1, SIZE, i, n);
        assert.ok(Math.abs((r.a ?? 1) - 1) < 1e-3, `${id} a`);
        assert.ok(Math.abs((r.sc ?? 1) - 1) < 1e-3, `${id} sc`);
        assert.ok(Math.abs((r.dy ?? 0)) < 1e-3, `${id} dy`);
        assert.ok(Math.abs((r.dx ?? 0)) < 1e-3, `${id} dx`);
        assert.ok(Math.abs((r.rot ?? 0)) < 1e-3, `${id} rot`);
      }
    }
    for (const [id, e] of Object.entries(T.WORD_OUT)) {
      for (let n = 1; n <= 4; n++) for (let i = 0; i < n; i++) {
        const r = e.f(0, SIZE, i, n);
        assert.ok(Math.abs((r.a ?? 1) - 1) < 1e-3, `${id} a`);
        assert.ok(Math.abs((r.sc ?? 1) - 1) < 1e-3, `${id} sc`);
        assert.ok(Math.abs((r.dy ?? 0)) < 1e-3, `${id} dy`);
        assert.ok(Math.abs((r.dx ?? 0)) < 1e-3, `${id} dx`);
        assert.ok(Math.abs((r.rot ?? 0)) < 1e-3, `${id} rot`);
      }
    }
  });
});

describe('numeric hygiene', () => {
  it('all outputs finite for p in 0..1 step 0.05, scales nonzero, alpha in 0..1', () => {
    const scales = ['sc', 'sx', 'sy'];
    const check = (r, id, where) => {
      for (const v of vals(r)) assert.ok(Number.isFinite(v), `${id}@${where} not finite`);
      if ('alpha' in r) assert.ok(r.alpha >= 0 && r.alpha <= 1, `${id}@${where} alpha`);
      if ('a' in r) assert.ok(r.a >= 0 && r.a <= 1, `${id}@${where} a`);
      for (const k of scales) if (k in r) assert.ok(r[k] !== 0 && Math.abs(r[k]) >= 0.001, `${id}@${where} ${k}=${r[k]}`);
    };
    for (let k = 0; k <= 20; k++) {
      const p = k / 20;
      for (const [id, e] of Object.entries(T.IN)) check(e.f(p, SIZE, CTX), id, 'in' + p);
      for (const [id, e] of Object.entries(T.OUT)) check(e.f(p, SIZE, CTX), id, 'out' + p);
      for (let n = 1; n <= 3; n++) for (let i = 0; i < n; i++) {
        for (const [id, e] of Object.entries(T.WORD_IN)) check(e.f(p, SIZE, i, n), id, `win${p}/${i}/${n}`);
        for (const [id, e] of Object.entries(T.WORD_OUT)) check(e.f(p, SIZE, i, n), id, `wout${p}/${i}/${n}`);
      }
    }
  });

  it('deterministic: two calls give identical results', () => {
    for (let k = 0; k <= 10; k++) {
      const p = k / 10;
      for (const e of vals(T.IN)) assert.deepEqual(e.f(p, SIZE, CTX), e.f(p, SIZE, CTX));
      for (const e of vals(T.OUT)) assert.deepEqual(e.f(p, SIZE, CTX), e.f(p, SIZE, CTX));
      for (let n = 1; n <= 3; n++) for (let i = 0; i < n; i++) {
        for (const e of vals(T.WORD_IN)) assert.deepEqual(e.f(p, SIZE, i, n), e.f(p, SIZE, i, n));
        for (const e of vals(T.WORD_OUT)) assert.deepEqual(e.f(p, SIZE, i, n), e.f(p, SIZE, i, n));
      }
    }
  });
});
