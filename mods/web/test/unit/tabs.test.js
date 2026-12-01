import test from "node:test";
import assert from "node:assert/strict";
import { rememberTab, pruneTabs } from "../../lib/tabs.js";
test("tabs", () => {
  assert.deepEqual(pruneTabs({ A: {}, B: {} }, ["A"]).gone, ["B"]);
  assert.deepEqual(pruneTabs({ A: {}, B: {} }, ["A"]).store, { A: {} });
  assert.deepEqual(pruneTabs(undefined, ["A"]), { store: {}, gone: [] });
  const s = rememberTab({ A: { url: "u", title: "t", at: 1 } }, "B", { url: "v", title: "w" }, 5);
  assert.deepEqual(s, { A: { url: "u", title: "t", at: 1 }, B: { url: "v", title: "w", at: 5 } });
});
