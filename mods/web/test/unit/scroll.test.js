import test from "node:test";
import assert from "node:assert/strict";
import { createOptimistic } from "../../lib/scroll.js";
test("optimistic scroll", () => {
  const s = createOptimistic(); s.wheel(100, 0, 4400, 1000); assert.equal(s.offset(0), -100);
  s.wheel(10000, 0, 4400, 1010); assert.equal(s.offset(0), -4400);
  const s2 = createOptimistic(); s2.wheel(100, 0, 0, 1000); assert.equal(s2.offset(0), 0);
  assert.equal(s.settle(1110), false); assert.equal(s.settle(1270), true); assert.equal(s.offset(0), 0);
  assert.equal(s.settle(5000), false);
});
test("edge cases", () => {
  const s = createOptimistic();
  s.wheel(10, undefined, 100, 0); assert.equal(s.offset(0), 0);
  s.wheel(-500, 20, 100, 0); assert.equal(s.offset(30), 30);
  s.reset(); assert.equal(s.offset(30), 0);
});

// --- fix round 1: inner scrollers, fewer redraws, one settle timer ---
import { SETTLE_MS, INNER_MS } from "../../lib/scroll.js";

test("wheel says whether the predicted position moved; at an end, or with no root scroll, it did not", () => {
  const s = createOptimistic();
  assert.equal(s.wheel(100, 0, 400, 0), true);
  assert.equal(s.wheel(1000, 0, 400, 10), true); // to maxY
  assert.equal(s.wheel(50, 0, 400, 20), false); // held at maxY
  assert.equal(createOptimistic().wheel(-30, 0, 400, 0), false); // at the top, wheeling up
  assert.equal(createOptimistic().wheel(10, 0, 0, 0), false); // the root does not scroll
  assert.equal(createOptimistic().wheel(10, undefined, 400, 0), false); // no frame yet
});

test("wait: how long until settle can snap back; null when nothing waits", () => {
  const s = createOptimistic();
  assert.equal(s.wait(0), null);
  s.wheel(10, 0, 400, 1000);
  assert.equal(s.wait(1000), SETTLE_MS);
  assert.equal(s.wait(1100), SETTLE_MS - 100);
  s.wheel(10, 0, 400, 1200);
  assert.equal(s.wait(1300), SETTLE_MS - 100);
  assert.equal(s.wait(5000), 0);
  assert.equal(s.settle(5000), true);
  assert.equal(s.wait(5000), null);
  // A wheel at an end still waits to settle (it set the prediction).
  const end = createOptimistic();
  end.wheel(-10, 0, 400, 0);
  assert.equal(end.wait(0), SETTLE_MS);
});

test("root scroll: frames that move with the wheel keep the shift, also later back at the start", () => {
  const s = createOptimistic();
  s.wheel(40, 100, 4000, 0);
  assert.equal(s.frame(100, 20), false); // too early to judge
  assert.equal(s.frame(130, 45), false); // the root moved
  s.wheel(40, 130, 4000, 50);
  assert.equal(s.frame(100, 200), false); // proven: a frame back at the start proves nothing now
  assert.equal(s.offset(100), -80);
});

test("inner scroll: frames that stay at the start INNER_MS after the first wheel turn the shift off for the gesture", () => {
  // Past the study's input-to-frame p95 (75-124 ms to onEvent), under SETTLE_MS.
  assert.equal(INNER_MS, 150);
  const s = createOptimistic();
  assert.equal(s.wheel(40, 300, 4000, 0), true);
  assert.equal(s.frame(300, 30), false);
  assert.equal(s.offset(300), -40);
  assert.equal(s.frame(300, INNER_MS), true); // off: redraw
  assert.equal(s.offset(300), 0);
  // The rest of the gesture moves nothing.
  assert.equal(s.wheel(40, 300, 4000, 180), false);
  assert.equal(s.offset(300), 0);
  assert.equal(s.frame(300, 200), false);
  // SETTLE_MS after its last wheel the gesture ends, with nothing to snap back.
  assert.equal(s.wait(200), SETTLE_MS - 20);
  assert.equal(s.settle(180 + SETTLE_MS), false);
  assert.equal(s.wait(180 + SETTLE_MS), null);
  // The next gesture predicts again.
  assert.equal(s.wheel(40, 300, 4000, 1000), true);
  assert.equal(s.offset(300), -40);
});

test("no turn-off at an end: the page cannot move, so frames staying put prove nothing", () => {
  const top = createOptimistic();
  top.wheel(-40, 0, 4000, 0);
  assert.equal(top.frame(0, INNER_MS + 10), false);
  // Wheeling back down from the top: judged from that wheel, not the first one.
  assert.equal(top.wheel(40, 0, 4000, 200), true);
  assert.equal(top.frame(0, 210), false);
  assert.equal(top.offset(0), -40);
  const bottom = createOptimistic();
  bottom.wheel(40, 4000, 4000, 0);
  assert.equal(bottom.frame(4000, INNER_MS + 10), false);
  assert.equal(bottom.wheel(40, 4000, 4000, INNER_MS + 20), false);
});

test("an inner scroller that hits its end hands the wheel to the root: the shift stays", () => {
  // Within one gesture: the root starts moving before INNER_MS.
  const s = createOptimistic();
  s.wheel(40, 500, 4000, 0);
  s.wheel(40, 500, 4000, 16);
  assert.equal(s.frame(500, 25), false); // the inner scroller took the first wheel
  assert.equal(s.frame(520, 40), false); // at its end: the root scrolls
  assert.equal(s.frame(560, 80), false);
  assert.equal(s.offset(560), -20); // predicted 580
  // After a gesture that was turned off, the next one where the root scrolls keeps it.
  const t = createOptimistic();
  t.wheel(40, 500, 4000, 0);
  assert.equal(t.frame(500, INNER_MS), true);
  t.settle(SETTLE_MS);
  t.wheel(40, 500, 4000, 1000);
  assert.equal(t.frame(530, 1060), false);
  assert.equal(t.offset(530), -10);
});

test("reset ends a turned-off gesture too", () => {
  const s = createOptimistic();
  s.wheel(40, 0, 4000, 0);
  assert.equal(s.frame(0, INNER_MS), true);
  s.reset();
  assert.equal(s.wait(INNER_MS), null);
  assert.equal(s.wheel(40, 0, 4000, INNER_MS + 10), true);
});

// --- fix round 2: the check waits past the real latency ---

test("a page that animates: old-sy frames keep coming until Chrome applies the wheel, and the shift stays", () => {
  const s = createOptimistic();
  s.wheel(40, 1000, 4000, 0);
  // ~60 frames/s with the old scrollOffsetY, up to ~130 ms (the study's p95 to onEvent is 75-124 ms).
  for (let t = 16; t <= 130; t += 16) {
    s.wheel(40, 1000, 4000, t);
    assert.equal(s.frame(1000, t), false, `frame at ${t} ms`);
  }
  assert.equal(s.offset(1000), -360); // still predicted: 9 wheels of 40
  // Then the root moves: proven.
  assert.equal(s.frame(1040, 140), false);
  assert.equal(s.frame(1000, 400), false);
  assert.notEqual(s.offset(1040), 0);
});
