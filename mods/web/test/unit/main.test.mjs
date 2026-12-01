import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { wipeFrames, writePrivateJson } from "../../daemon/main.mjs";

const tmp = async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "web-main-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
};

test("writePrivateJson writes 600 and wipeFrames empties the dir", async (t) => {
  const dir = await tmp(t);
  const file = path.join(dir, "daemon.json");
  await writePrivateJson(file, { pid: 1, port: 2, secret: "s" });
  assert.deepEqual(JSON.parse(await fs.readFile(file, "utf8")), { pid: 1, port: 2, secret: "s" });
  assert.equal((await fs.stat(file)).mode & 0o777, 0o600);
  await writePrivateJson(file, { pid: 3 });
  assert.deepEqual(JSON.parse(await fs.readFile(file, "utf8")), { pid: 3 });
  assert.deepEqual(await fs.readdir(dir), ["daemon.json"], "no temp file is left");

  const frames = path.join(dir, "frames");
  await fs.mkdir(path.join(frames, "sub"), { recursive: true });
  await fs.writeFile(path.join(frames, "a-1.jpg"), "x");
  await fs.writeFile(path.join(frames, "sub", "b.png"), "x");
  await wipeFrames(frames);
  assert.deepEqual(await fs.readdir(frames), []);
  await wipeFrames(path.join(dir, "missing")); // a missing dir is not an error
});
