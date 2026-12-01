import { test } from "node:test";
import assert from "node:assert/strict";
import { STATE_DIR, CACHE_DIR, FRAMES_DIR, FRAMES_PREFIX, DOWNLOADS_DIR } from "../../daemon/paths.mjs";

test("state, cache and frame paths are web's own", () => {
  assert.ok(STATE_DIR.endsWith("/Library/Application Support/herdr-web"));
  assert.ok(CACHE_DIR.endsWith("/Library/Caches/herdr-web"));
  assert.ok(FRAMES_DIR.endsWith("/.config/herdr-app/mods/web/.frames"));
  assert.equal(FRAMES_PREFIX, "mods/web/.frames");
  assert.ok(DOWNLOADS_DIR.endsWith("/Downloads"));
});
