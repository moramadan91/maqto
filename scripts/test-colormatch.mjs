import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const S = require('../src/shared.js');
const ramp = (tint = [0, 0, 0]) => {
  const d = new Uint8ClampedArray(256 * 4);
  for (let i = 0; i < 256; i++) { const y = i; d[i * 4] = Math.max(0, Math.min(255, y + tint[0])); d[i * 4 + 1] = Math.max(0, Math.min(255, y + tint[1])); d[i * 4 + 2] = Math.max(0, Math.min(255, y + tint[2])); d[i * 4 + 3] = 255; }
  return d;
};
const src = ramp(), blue = ramp([-18, -8, 28]);
const identity = S.matchCurves([src], [src]);
assert.equal(identity.v, 2);
const sameFn = S.colorFn({ color: { match: { ...identity, amt: 100 } } });
let err = 0;
for (let i = 8; i < 248; i += 8) { const y = i / 255, q = sameFn(y, y, y); err += (Math.abs(q[0] - y) + Math.abs(q[1] - y) + Math.abs(q[2] - y)) / 3; }
assert.ok(err / 30 < 0.035, `self match mean RGB error ${err / 30}`);
const look = S.matchCurves([src], [blue]);
const f = S.colorFn({ color: { match: { ...look, amt: 100 } } });
const gray = 0.5, out = f(gray, gray, gray);
assert.ok(out[2] > out[0] + 0.06, `expected blue tint, got ${out}`);
for (const key of ['L', 'a', 'b']) {
  const vals = look[key], step = key === 'L' ? 100 / 32 : 255 / 32;
  assert.equal(vals.length, 33);
  for (let i = 1; i < vals.length; i++) { const slope = (vals[i] - vals[i - 1]) / step; assert.ok(slope >= 0.249 && slope <= 4.001, `${key} slope ${slope}`); }
}
console.log('color match checks passed');
