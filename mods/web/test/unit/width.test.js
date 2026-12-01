import test from "node:test";
import assert from "node:assert/strict";
import { widthToggle } from "../../lib/width.js";
test("widthToggle", () => {
  assert.deepEqual(widthToggle({ size: { px: 368 } }, null), { resize: { id: "panel", weight: 3 }, saveNarrowPx: 368 });
  assert.deepEqual(widthToggle({ size: { weight: 3 } }, 420), { resize: { id: "panel", px: 420 } });
  assert.deepEqual(widthToggle({ size: { weight: 3 } }, null), { resize: { id: "panel", px: 368 } });
  assert.deepEqual(widthToggle({ size: { px: 500 } }, 420), { resize: { id: "panel", weight: 3 }, saveNarrowPx: 500 });
  assert.deepEqual(widthToggle({}, null), { resize: { id: "panel", weight: 3 }, saveNarrowPx: 368 });
});
