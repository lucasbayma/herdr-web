import test from "node:test";
import assert from "node:assert/strict";
import { pushLayer, acceptFrame } from "../../lib/layers.js";
const fr = (n, w = 800, h = 600) => ({ n, w, h });
test("pushLayer", () => {
  const [a, b, c, d] = [1, 2, 3, 4].map((n) => fr(n));
  assert.equal(pushLayer([a, b, c], d).length, 3);
  assert.deepEqual(pushLayer([a, b, c], d), [b, c, d]);
  assert.deepEqual(pushLayer([], a), [a]);
  const c6 = fr(9, 600);
  assert.deepEqual(pushLayer([a, b], c6), [c6]);
  assert.deepEqual(pushLayer([a], fr(8, 800, 500)), [fr(8, 800, 500)]);
});
test("pushLayer: within 1 CSS px is the same size (a still at a fractional scale)", () => {
  // At zoom 1.2 casts say 368.333x833.333; a still of the same page says 368x833.
  const cast = { n: 1, w: 368.3333, h: 833.3333 };
  const still = { n: 2, w: 368, h: 833 };
  assert.deepEqual(pushLayer([cast], still), [cast, still]);
  assert.deepEqual(pushLayer([still], { n: 3, w: 369, h: 834 }), [still, { n: 3, w: 369, h: 834 }]);
  assert.deepEqual(pushLayer([still], { n: 4, w: 370, h: 833 }), [{ n: 4, w: 370, h: 833 }]);
  assert.deepEqual(pushLayer([still], { n: 5, w: 368, h: 831 }), [{ n: 5, w: 368, h: 831 }]);
});
test("acceptFrame", () => {
  assert.equal(acceptFrame({ tab: "A", w: 800 }, { tab: "B" }), false);
  assert.equal(acceptFrame({ tab: "B", w: 800 }, { tab: "B" }), true);
});

test("pushLayer: a cast and a still at 700x900 @ 1.2 (R2 sizes) stay in one stack", () => {
  // 841 and 840 px wide, over the dpr: image px / dpr.
  const cast = { n: 1, w: 841 / 1.2, h: 1080 / 1.2 };
  const still = { n: 2, w: 840 / 1.2, h: 1080 / 1.2 };
  assert.deepEqual(pushLayer([cast], still), [cast, still]);
  assert.deepEqual(pushLayer([still], cast), [still, cast]);
  const c2 = { n: 3, w: 1401 / 2, h: 1800 / 2 };
  assert.deepEqual(pushLayer([c2], { n: 4, w: 1400 / 2, h: 1800 / 2 }).length, 2);
});
