import test from "node:test";
import assert from "node:assert/strict";
import { find, panelShown, hasWebBlock, wantedTab } from "../../lib/view-state.js";
const tree = (panel = {}, active = "web") => ({ id: "root", children: [{ id: "panel", ...panel, children: [{ id: "panel-body", active, children: [{ id: "web" }, { id: "files" }] }] }] });
const shown = tree(), hiddenPanel = tree({ hidden: true }), filesActive = tree({}, "files");
const f = { tab: "w1:t2" };
test("panelShown / hasWebBlock / find", () => {
  assert.equal(panelShown(shown), true);
  assert.equal(panelShown(hiddenPanel), false);
  assert.equal(panelShown(filesActive), false);
  assert.equal(panelShown(null), false);
  assert.equal(hasWebBlock(shown), true);
  assert.equal(hasWebBlock({ id: "root" }), false);
  assert.equal(find(shown, "files").id, "files");
});
test("wantedTab", () => {
  assert.equal(wantedTab({ root: shown, focused: f, windowVisible: true }), "w1:t2");
  assert.equal(wantedTab({ root: hiddenPanel, focused: f, windowVisible: true }), null);
  assert.equal(wantedTab({ root: filesActive, focused: f, windowVisible: true }), null);
  assert.equal(wantedTab({ root: shown, focused: f, windowVisible: false }), null);
  assert.equal(wantedTab({ root: shown, focused: null, windowVisible: true }), null);
});
