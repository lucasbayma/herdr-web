import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { createBrowser } from "../../daemon/browser.mjs";
import { fakeChromeRoot } from "../helpers/chrome-root.mjs";

const tick = (ms) => new Promise((r) => setTimeout(r, ms));
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

async function setup(t) {
  const fake = await fakeChromeRoot(t, { cleanup: false });
  const ctl = createBrowser(fake);
  t.after(async () => {
    try { await ctl.stop(); } finally { await fs.rm(fake.root, { recursive: true, force: true }); }
  });
  return { ...fake, ctl };
}

test("refresh copies only a newer Cookies file and restarts only then", async (t) => {
  const { ctl, cookies } = await setup(t);
  const events = [];
  ctl.on((e) => events.push(e));
  const first = await ctl.ensure(1);
  assert.equal(ctl.profile, "Profile 1");
  assert.deepEqual(await ctl.refresh(), { copied: false });
  assert.equal((await ctl.ensure(1)).pid, first.pid);
  assert.deepEqual(events, []);

  const later = new Date(Date.now() + 1000);
  await fs.utimes(cookies("Profile 1"), later, later);
  assert.deepEqual(await ctl.refresh(), { copied: true });
  const second = await ctl.ensure(1);
  assert.notEqual(second.pid, first.pid);
  assert.equal(second.dead, false);
  assert.equal(alive(first.pid), false);
  assert.deepEqual(events, [{ state: "restarting", reason: "refresh" }, { state: "up" }]);
});

test("a killed Chrome comes back on the next ensure", async (t) => {
  const { ctl } = await setup(t);
  const events = [];
  let crashed = 0;
  ctl.on((e) => events.push(e));
  ctl.setHooks({ crashed: () => { crashed++; } });
  const first = await ctl.ensure(1);
  process.kill(first.pid, "SIGKILL");
  for (let i = 0; i < 50 && !events.length; i++) await tick(100);
  assert.deepEqual(events[0], { state: "restarting", reason: "crash" });
  assert.equal(crashed, 1);
  const second = await ctl.ensure(1);
  assert.equal(second.dead, false);
  assert.notEqual(second.pid, first.pid);
  assert.deepEqual(events.at(-1), { state: "up" });
});

test("a crash after Chrome loaded its cookie copy restarts on that same copy", async (t) => {
  const { ctl, stateDir } = await setup(t);
  const events = [];
  ctl.on((e) => events.push(e));
  const first = await ctl.ensure(1);
  const copy = `${stateDir}/profiles/Profile 1`;
  const stamp = await fs.readFile(`${copy}/.synced-at`, "utf8");
  await first.send("Storage.getCookies"); // Chrome opens its copy (and would empty one it cannot use)
  await tick(300);
  process.kill(first.pid, "SIGKILL");
  for (let i = 0; i < 50 && !events.length; i++) await tick(100);
  assert.deepEqual(events[0], { state: "restarting", reason: "crash" });
  const second = await ctl.ensure(1);
  assert.notEqual(second.pid, first.pid);
  assert.equal(await fs.readFile(`${copy}/.synced-at`, "utf8"), stamp, "the copy was copied again, not reused");
});

test("a profile switch relaunches Chrome on the other profile's copy", async (t) => {
  const { ctl, stateDir } = await setup(t);
  const first = await ctl.ensure(1);
  assert.deepEqual(await ctl.setProfile("Default"), { restarted: true });
  const second = await ctl.ensure(1);
  assert.notEqual(second.pid, first.pid);
  await fs.stat(`${stateDir}/profiles/Default/Default/Cookies`);
  assert.equal(alive(first.pid), false);
});
