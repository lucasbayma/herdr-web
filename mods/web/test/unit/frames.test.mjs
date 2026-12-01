import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { imageDims, createFrameStore, createEchoFilter, slowGate } from "../../daemon/frames.mjs";

const png3x2 = (() => {
  const b = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b, 0);
  b.writeUInt32BE(13, 8);
  b.write("IHDR", 12, "ascii");
  b.writeUInt32BE(3, 16);
  b.writeUInt32BE(2, 20);
  return b;
})();

const jpeg3x2 = (() => {
  const b = Buffer.alloc(24);
  b[0] = 0xff; b[1] = 0xd8; // SOI
  b[2] = 0xff; b[3] = 0xc0; // SOF0
  b.writeUInt16BE(17, 4); // length
  b[6] = 8; // precision
  b.writeUInt16BE(2, 7); // height
  b.writeUInt16BE(3, 9); // width
  return b;
})();

test("imageDims reads PNG and JPEG sizes", () => {
  assert.deepEqual(imageDims(png3x2), { w: 3, h: 2 });
  assert.deepEqual(imageDims(jpeg3x2), { w: 3, h: 2 });
  assert.equal(imageDims(Buffer.from("nope")), null);
});

test("frame store writes private, unique files and keeps 16", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "web-frames-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const store = createFrameStore({ dir, prefix: "mods/web/.frames" });
  const paths = [];
  for (let i = 0; i < 20; i++) paths.push(await store.write("a", "jpg", Buffer.from(`f${i}`)));
  assert.equal(paths[0], "mods/web/.frames/a-1.jpg");
  assert.equal(paths[19], "mods/web/.frames/a-20.jpg");
  const names = (await fs.readdir(dir)).sort();
  const expected = Array.from({ length: 16 }, (_, i) => `a-${i + 5}.jpg`).sort();
  assert.deepEqual(names, expected);
  for (const f of names) assert.equal((await fs.stat(path.join(dir, f))).mode & 0o777, 0o600);
  await store.write("b", "png", Buffer.from("x"));
  await store.drop("a");
  assert.deepEqual(await fs.readdir(dir), ["b-1.png"]);
  await store.drop("b");
  assert.equal((await fs.readdir(dir)).length, 0);
});

test("echo filter drops the still's echo, not real changes", () => {
  const f = createEchoFilter();
  assert.equal(f.cast("h1"), true);
  assert.equal(f.still("s1"), true);
  assert.equal(f.cast("h1"), false); // the echo Chrome sends after a capture
  assert.equal(f.cast("h2"), true);
  assert.equal(f.still("s1"), true); // a cast covered the still: deliver it again
  assert.equal(f.still("s1"), false);
});

test("slowGate holds frames only when unfocused and idle", () => {
  assert.deepEqual(slowGate({ now: 5000, focused: true, lastInputAt: 0, lastDeliveredAt: 4990 }), { deliver: true });
  assert.deepEqual(slowGate({ now: 5000, focused: false, lastInputAt: 4500, lastDeliveredAt: 4990 }), { deliver: true });
  assert.deepEqual(slowGate({ now: 5000, focused: false, lastInputAt: 0, lastDeliveredAt: 4950 }), { deliver: false, waitMs: 50 });
  assert.deepEqual(slowGate({ now: 5000, focused: false, lastInputAt: 0, lastDeliveredAt: 4880 }), { deliver: true });
});
