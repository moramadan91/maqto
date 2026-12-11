const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const S = require('../src/shared');

const clip = (id, start, input, dur, speed = 1) => ({ id, media: 'm', track: 'v1', start, in: input, dur, speed });
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-5, `${a} != ${b}`);

describe('magnetic caption source placement', () => {
  it('moves after a cut before its source range', () => {
    const p = S.captionSourcePlacement([clip('c', 8, 0, 10)], 'm', 3, 4, 'c');
    near(p.timelineStart, 11); near(p.timelineEnd, 12);
  });
  it('returns no placement when speech was removed', () => {
    assert.equal(S.captionSourcePlacement([clip('left', 0, 0, 3), clip('right', 3, 5, 5)], 'm', 3.5, 4.5, 'left'), null);
  });
  it('clamps a partly removed range to the remaining source window', () => {
    const p = S.captionSourcePlacement([clip('right', 3, 4, 4)], 'm', 3, 6, 'left');
    near(p.sourceStart, 4); near(p.sourceEnd, 6); near(p.timelineStart, 3); near(p.timelineEnd, 5);
  });
  it('uses the split piece containing the source range', () => {
    const p = S.captionSourcePlacement([clip('left', 0, 0, 4), clip('right', 4, 4, 6)], 'm', 5, 6, 'left');
    assert.equal(p.clip.id, 'right'); near(p.timelineStart, 5);
  });
  it('uses a hinted clip only when it contains the full range, then stays closest to current start', () => {
    const clips = [clip('hint', 0, 0, 4), clip('near', 8, 0, 10), clip('far', 20, 0, 10)];
    const p = S.captionSourcePlacement(clips, 'm', 2, 5, 'hint', 9);
    assert.equal(p.clip.id, 'near');
    const shared = [clip('one', 0, 0, 10), clip('two', 8, 0, 10)];
    assert.equal(S.captionSourcePlacement(shared, 'm', 2, 3, 'missing', 9).clip.id, 'two');
  });
  it('splits the source interval at the caption cut', () => {
    const halves = S.captionSplitSource({ m: 'm', c: 'c', t: 3, e: 8 }, 2);
    assert.deepEqual(halves.left, { m: 'm', c: 'c', t: 3, e: 5 });
    assert.deepEqual(halves.right, { m: 'm', c: 'c', t: 5, e: 8 });
  });
  it('rewrites a copied caption link only when its clip is copied too', () => {
    const src = { m: 'm', c: 'old', t: 1, e: 2 }, ids = new Map([['old', 'new']]);
    assert.deepEqual(S.captionCopySource(src, ids), { ...src, c: 'new' });
    assert.equal(S.captionCopySource(src, new Map()), null);
  });
  it('restores stamps from restored caption placement', () => {
    const stamps = S.captionStamp([{ id: 'cap', start: 12, dur: 2, src: {} }]);
    assert.equal(stamps.get('cap'), JSON.stringify([12, 2]));
  });
  it('keeps unavailable source clips on open, detaches edited text, and deletes a cut range', () => {
    assert.equal(S.captionRangeDisposition(true, false, false, false), 'keep');
    assert.equal(S.captionRangeDisposition(false, false, false, true), 'keep');
    assert.equal(S.captionRangeDisposition(false, true, true, true), 'detach');
    assert.equal(S.captionRangeDisposition(false, false, true, true), 'delete');
  });
  it('maps source offsets through 2x speed', () => {
    const p = S.captionSourcePlacement([clip('fast', 10, 0, 5, 2)], 'm', 2, 4, 'fast');
    near(p.timelineStart, 11); near(p.timelineEnd, 12);
  });
});
