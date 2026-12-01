import test from "node:test";
import assert from "node:assert/strict";
import { profileToPin, profileName } from "../../lib/profile.js";
const profiles = [{ dir: "Default", name: "Personal" }, { dir: "Profile 1", name: "Work" }];
test("profileToPin", () => {
  assert.equal(profileToPin({ chosen: "Default", lastUsed: "Profile 1", profiles }), null);
  assert.equal(profileToPin({ chosen: "", lastUsed: "Profile 1", profiles }), "Profile 1");
  assert.equal(profileToPin({ chosen: null, lastUsed: "gone", profiles }), "Default");
  assert.equal(profileToPin({ chosen: null, lastUsed: null, profiles: [] }), null);
});
test("profileName", () => {
  assert.equal(profileName(profiles, "Profile 1"), "Work");
  assert.equal(profileName(profiles, "X"), "X");
  // The profile button shows the name alone, even when the menu needs a second key.
  assert.equal(profileName([{ dir: "Profile 3", name: "Acme", email: "ana@acme.example" }], "Profile 3"), "Acme");
});
