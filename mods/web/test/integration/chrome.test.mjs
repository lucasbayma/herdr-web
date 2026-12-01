import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn, execFileSync } from "node:child_process";
import { launchChrome, killStale } from "../../daemon/chrome.mjs";

async function tmpProfile(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wr-chrome-"));
  const userDataDir = path.join(root, "herdr-web", "profiles", "test");
  await fs.mkdir(userDataDir, { recursive: true });
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return { root, userDataDir, pidFile: path.join(root, "chrome.pid") };
}

function launchTracked(t, opts) {
  return launchChrome(opts).then((b) => {
    t.after(async () => {
      try { process.kill(b.pid, "SIGKILL"); } catch {}
      await b.exited.catch(() => {});
    });
    return b;
  });
}

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

test("launch, version, flags, close", async (t) => {
  const { userDataDir, pidFile } = await tmpProfile(t);
  const b = await launchTracked(t, { userDataDir, pidFile });
  const v = await b.send("Browser.getVersion");
  assert.match(v.product, /^Chrome\//);
  assert.match(v.userAgent, /HeadlessChrome\//);
  const cmd = execFileSync("ps", ["-o", "command=", "-p", String(b.pid)], { encoding: "utf8" });
  assert.ok(cmd.includes("--disable-features=KeychainKeyProviderUserDataDirProtection"));
  assert.ok(cmd.includes("--remote-debugging-pipe"));
  assert.ok(!cmd.includes("--remote-debugging-port"));
  assert.ok(cmd.includes("--disk-cache-size=104857600"), "the HTTP cache is capped at 100 MB (M7)");
  assert.ok(cmd.includes("--disable-breakpad"), "no crash reports (M7)");
  assert.ok(cmd.includes("--disable-blink-features=AutomationControlled"), "navigator.webdriver is false");
  assert.equal((await fs.stat(pidFile)).mode & 0o777, 0o600);
  await assert.rejects(b.send("Nope.nothing"), { code: "browser" });
  const start = Date.now();
  await b.close();
  await b.exited;
  assert.ok(Date.now() - start < 3000);
  assert.throws(() => process.kill(b.pid, 0));
  await assert.rejects(fs.stat(pidFile));
});

test("killStale ignores unrelated process", async (t) => {
  const { root, pidFile } = await tmpProfile(t);
  const p = spawn("sleep", ["30"], { stdio: "ignore" });
  t.after(() => p.kill("SIGKILL"));
  await fs.writeFile(pidFile, String(p.pid), { mode: 0o600 });
  assert.equal(await killStale(pidFile), false);
  assert.ok(alive(p.pid));
  assert.equal(await killStale(path.join(root, "missing.pid")), false);
});

test("killStale kills a launched Chrome", async (t) => {
  const { userDataDir, pidFile } = await tmpProfile(t);
  const b = await launchTracked(t, { userDataDir, pidFile });
  await b.send("Browser.getVersion");
  assert.equal(await killStale(pidFile), true);
  assert.ok(!alive(b.pid));
  await assert.rejects(fs.stat(pidFile));
});

test("launchChrome leaves no Chrome behind when pidFile cannot be written", async (t) => {
  const { root, userDataDir } = await tmpProfile(t);
  await assert.rejects(launchChrome({ userDataDir, pidFile: path.join(root, "nope", "chrome.pid") }));
  let out = "";
  try { out = execFileSync("pgrep", ["-f", userDataDir], { encoding: "utf8" }); } catch {}
  assert.equal(out.trim(), "");
});

test("launchChrome rejects and leaves no pidFile when Chrome exits during launch", async (t) => {
  const { userDataDir, pidFile } = await tmpProfile(t);
  for (const chromeBin of ["/usr/bin/true", "/usr/bin/false"]) {
    await assert.rejects(
      launchChrome({ userDataDir, pidFile, chromeBin }),
      (e) => e.code === "browser" && /Chrome exited during launch|Chrome exited/.test(e.message),
    );
    await assert.rejects(fs.stat(pidFile));
  }
});

test("launchChrome passes scale and cache dir, never a debugging port or mute", async (t) => {
  const first = await tmpProfile(t);
  const cacheDir = path.join(first.root, "cache");
  const b = await launchTracked(t, { userDataDir: first.userDataDir, pidFile: first.pidFile, dpr: 2, cacheDir });
  const argv = execFileSync("ps", ["-o", "command=", "-p", String(b.pid)], { encoding: "utf8" });
  assert.match(argv, /--force-device-scale-factor=2(\s|$)/);
  assert.ok(argv.includes(`--disk-cache-dir=${cacheDir}`));
  assert.ok(argv.includes("--remote-debugging-pipe"));
  assert.ok(!argv.includes("--remote-debugging-port"));
  assert.ok(!argv.includes("--mute-audio"));

  const second = await tmpProfile(t);
  const b1 = await launchTracked(t, { userDataDir: second.userDataDir, pidFile: second.pidFile, dpr: 1, cacheDir: path.join(second.root, "cache") });
  const argv1 = execFileSync("ps", ["-o", "command=", "-p", String(b1.pid)], { encoding: "utf8" });
  assert.ok(!argv1.includes("--force-device-scale-factor"));
});
