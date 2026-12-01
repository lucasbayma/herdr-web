import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { withChrome } from "../helpers/chrome.mjs";
import { recorder } from "../helpers/events.mjs";
import { startSite } from "../fixtures/site.mjs";
import { openPage } from "../../daemon/page.mjs";
import { createFrameStore } from "../../daemon/frames.mjs";
import { createDownloads } from "../../daemon/downloads.mjs";

test("a download lands in the destination under a unique name", async (t) => {
  const browser = await withChrome(t);
  const site = await startSite(t);
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "web-test-dl-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const destDir = path.join(root, "Downloads");
  const tmpDir = path.join(root, "state", "downloads"); // missing: created 700
  await fs.mkdir(destDir);
  await fs.writeFile(path.join(destDir, "file.txt"), "mine");
  const framesDir = path.join(root, "frames");
  await fs.mkdir(framesDir);
  const frames = createFrameStore({ dir: framesDir, prefix: "mods/web/.frames" });
  const downloadsRec = recorder();
  const downloads = createDownloads({ browser, tmpDir, destDir, emit: downloadsRec.emit, log: () => {} });
  t.after(() => downloads.close());
  await downloads.ready;
  assert.equal((await fs.stat(tmpDir)).mode & 0o777, 0o700);

  const page = await openPage(browser, { tab: "t1", frames, log: () => {} });
  t.after(() => page.close());
  const rec = recorder();
  await page.attach(rec.emit, { width: 800, height: 600, dpr: 1 });
  const loaded = rec.waitFor((e) => e.ev === "state" && e.url === site.url("/dl.html") && e.loading === false);
  await page.navigate(site.url("/dl.html"));
  await loaded;
  const m = { op: "mouse", x: 50, y: 25, button: "left", buttons: 1, clickCount: 1, modifiers: 0 };
  await page.input({ ...m, type: "mousePressed" });
  await page.input({ ...m, type: "mouseReleased", buttons: 0 });

  const ev = await downloadsRec.waitFor((e) => e.ev === "download");
  assert.deepEqual(ev, { ev: "download", name: "file (1).txt", path: path.join(destDir, "file (1).txt"), state: "done" });
  assert.equal(await fs.readFile(ev.path, "utf8"), "hello");
  assert.equal(await fs.readFile(path.join(destDir, "file.txt"), "utf8"), "mine");
  assert.deepEqual(await fs.readdir(tmpDir), []);
});
