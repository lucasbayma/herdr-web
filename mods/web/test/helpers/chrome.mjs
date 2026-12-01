import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { launchChrome } from "../../daemon/chrome.mjs";

/** A real Chrome on an empty temp profile, temp cache and temp pid file; all gone in t.after. */
export async function withChrome(t, { dpr = 1 } = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "web-test-chrome-"));
  const userDataDir = path.join(root, "herdr-web", "profiles", "test");
  const cacheDir = path.join(root, "cache");
  await fs.mkdir(userDataDir, { recursive: true });
  await fs.mkdir(cacheDir, { recursive: true });
  const browser = await launchChrome({ userDataDir, cacheDir, pidFile: path.join(root, "chrome.pid"), dpr });
  t.after(async () => {
    try { await browser.close(); } finally { await fs.rm(root, { recursive: true, force: true }); }
  });
  return browser;
}
