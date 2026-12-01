import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { createBrowser } from "../../daemon/browser.mjs";
import { fakeChromeRoot, insertCookie } from "../helpers/chrome-root.mjs";

let nextPid = 1000;

/** A fake `launch`: counts launches, records options, hands out controllable fake Browsers. */
function fakeLaunch() {
  const l = { launches: [], browsers: [] };
  l.launch = async (opts) => {
    let exit;
    const exited = new Promise((r) => { exit = r; });
    const b = {
      pid: nextPid++,
      dead: false,
      exited,
      send: async () => ({ cookies: [] }),
      on: () => () => {},
      close: async () => { b.dead = true; exit(); },
      kill() { b.dead = true; exit(); },
    };
    l.launches.push(opts);
    l.browsers.push(b);
    return b;
  };
  return l;
}

async function setup(t, extra = {}) {
  const fake = await fakeChromeRoot(t);
  const l = fakeLaunch();
  const ctl = createBrowser({ ...fake, launch: l.launch, ...extra });
  t.after(() => ctl.stop());
  return { ...fake, ...l, ctl };
}

const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

test("profiles() carries each profile's account email, which hello hands to the mod", async (t) => {
  const { ctl, chromeRoot } = await setup(t);
  const file = `${chromeRoot}/Local State`;
  const state = JSON.parse(await fs.readFile(file, "utf8"));
  state.profile.info_cache["Profile 1"].user_name = "ana@example.com";
  await fs.writeFile(file, JSON.stringify(state));
  const { profiles } = await ctl.profiles();
  assert.equal(profiles.find((p) => p.dir === "Profile 1").email, "ana@example.com");
  assert.equal("email" in profiles.find((p) => p.dir === "Default"), false);
});

test("ensure shares one start and pins lastUsed when nothing is chosen", async (t) => {
  const { ctl, launches, stateDir, cacheDir } = await setup(t);
  assert.equal(ctl.profile, null);
  const [a, b] = await Promise.all([ctl.ensure(1), ctl.ensure(1)]);
  assert.equal(a, b);
  assert.equal(launches.length, 1);
  assert.ok(launches[0].userDataDir.endsWith("/profiles/Profile 1"));
  assert.equal(launches[0].dpr, 1);
  assert.equal(launches[0].cacheDir, cacheDir);
  assert.ok(launches[0].pidFile.endsWith("/chrome.pid"));
  assert.equal(ctl.profile, "Profile 1");
  assert.equal((await fs.stat(`${stateDir}/profiles`)).mode & 0o777, 0o700);
  assert.equal(await ctl.ensure(1), a); // already running: no new launch
  assert.equal(launches.length, 1);
});

test("setProfile restarts only when Chrome runs with another profile", async (t) => {
  const { ctl, launches } = await setup(t);
  const events = [];
  const order = [];
  ctl.on((e) => events.push(e));
  ctl.setHooks({ beforeRestart: async () => order.push("before"), afterRestart: async () => order.push("after") });

  assert.deepEqual(await ctl.setProfile("Default"), { restarted: false });
  assert.equal(launches.length, 0);
  assert.equal(ctl.profile, "Default");

  await ctl.setProfile("Profile 1");
  await ctl.ensure(1);
  assert.equal(launches.length, 1);
  assert.deepEqual(await ctl.setProfile("Profile 1"), { restarted: false });

  assert.deepEqual(await ctl.setProfile("Default"), { restarted: true });
  assert.equal(launches.length, 2);
  assert.ok(launches[1].userDataDir.endsWith("/profiles/Default"));
  assert.deepEqual(events, [{ state: "restarting", reason: "profile" }, { state: "up" }]);
  assert.deepEqual(order, ["before", "after"]);

  for (const bad of ["../x", ".", "..", "Nope", "Default/../Default", "", 5, null]) {
    await assert.rejects(ctl.setProfile(bad), { code: "profile" });
  }
  assert.equal(ctl.profile, "Default");
});

test("restart joins a running restart; ensure during it waits and gets the new Chrome", async (t) => {
  const { ctl, launches } = await setup(t);
  await ctl.ensure(1);
  let release;
  const gate = new Promise((r) => { release = r; });
  ctl.setHooks({ beforeRestart: () => gate });
  const events = [];
  ctl.on((e) => events.push(e));
  const r1 = ctl.restart("refresh");
  const r2 = ctl.restart("refresh");
  assert.equal(r1, r2);
  const waiting = ctl.ensure(1);
  await tick(20);
  assert.equal(launches.length, 1);
  release();
  await Promise.all([r1, r2]);
  const b = await waiting;
  assert.equal(launches.length, 2);
  assert.equal(b, await ctl.ensure(1));
  assert.deepEqual(events, [{ state: "restarting", reason: "refresh" }, { state: "up" }]);
});

test("restart('scale') relaunches at the new scale; otherwise the same scale", async (t) => {
  const { ctl, launches } = await setup(t);
  await ctl.ensure(2);
  assert.equal(ctl.dpr, 2);
  await ctl.restart("refresh");
  assert.equal(launches[1].dpr, 2);
  await ctl.restart("scale", 1);
  assert.equal(launches[2].dpr, 1);
  assert.equal(ctl.dpr, 1);
});

test("a crash emits restarting/crash, calls hooks.crashed, and the next ensure starts fresh", async (t) => {
  const { ctl, launches, browsers } = await setup(t);
  const events = [];
  let crashed = 0;
  ctl.on((e) => events.push(e));
  ctl.setHooks({ crashed: () => { crashed++; } });
  const first = await ctl.ensure(1);
  browsers[0].kill();
  await tick(20);
  assert.deepEqual(events, [{ state: "restarting", reason: "crash" }]);
  assert.equal(crashed, 1);
  const second = await ctl.ensure(1);
  assert.notEqual(second, first);
  assert.equal(launches.length, 2);
  assert.deepEqual(events.at(-1), { state: "up" });
});

test("stop() and restart() exits are not crashes", async (t) => {
  const { ctl } = await setup(t);
  const events = [];
  let crashed = 0;
  ctl.on((e) => events.push(e));
  ctl.setHooks({ crashed: () => { crashed++; } });
  await ctl.ensure(1);
  await ctl.stop();
  await tick(20);
  assert.equal(crashed, 0);
  assert.deepEqual(events, []);
});

test("a failed start emits failed with the code and rejects", async (t) => {
  const fake = await fakeChromeRoot(t);
  const { WebError } = await import("../../daemon/errors.mjs");
  const ctl = createBrowser({ ...fake, launch: async () => { throw new WebError("browser", "boom"); } });
  const events = [];
  ctl.on((e) => events.push(e));
  await assert.rejects(ctl.ensure(1), { code: "browser" });
  assert.deepEqual(events, [{ state: "failed", code: "browser" }]);
});

test("a failed cookie check marks the copy stale and rejects", async (t) => {
  const fake = await fakeChromeRoot(t);
  insertCookie(fake.cookies("Profile 1"));
  const l = fakeLaunch();
  const ctl = createBrowser({ ...fake, launch: l.launch });
  const events = [];
  ctl.on((e) => events.push(e));
  await assert.rejects(ctl.ensure(1), { code: "profile" }); // fake Chrome loads zero cookies
  assert.deepEqual(events, [{ state: "failed", code: "profile" }]);
  assert.equal(l.browsers[0].dead, true);
  await assert.rejects(fs.stat(`${fake.stateDir}/profiles/Profile 1/Default/Cookies`));
});

test("Chrome stops idleMs after the last page", async (t) => {
  const { ctl, browsers } = await setup(t, { idleMs: 50 });
  await ctl.ensure(1);
  ctl.pageCount(1);
  ctl.pageCount(0);
  await tick(20);
  ctl.pageCount(1); // before the timer fires: still running
  await tick(120);
  assert.equal(browsers[0].dead, false);

  ctl.pageCount(0);
  await tick(200);
  assert.equal(browsers[0].dead, true);

  // a later ensure cancels an armed timer
  await ctl.ensure(1);
  ctl.pageCount(0);
  await ctl.ensure(1);
  await tick(120);
  assert.equal(browsers[1].dead, false);
});

test("pageCount(0) with Chrome stopped arms nothing", async (t) => {
  const { ctl, launches } = await setup(t, { idleMs: 20 });
  ctl.pageCount(0);
  await tick(60);
  assert.equal(launches.length, 0);
});

test("an idle timer armed before a restart does not close the restarted Chrome", async (t) => {
  const { ctl, browsers } = await setup(t, { idleMs: 60 });
  await ctl.ensure(1);
  ctl.pageCount(0);
  await tick(30);
  ctl.setHooks({ afterRestart: async () => ctl.pageCount(1) });
  await ctl.restart("refresh");
  await tick(150);
  assert.equal(browsers.length, 2);
  assert.equal(browsers[1].dead, false);
});

test("pageCount(0) during a restart arms the idle timer when the restart ends", async (t) => {
  const { ctl, browsers } = await setup(t, { idleMs: 50 });
  await ctl.ensure(1);
  ctl.pageCount(1);
  let release;
  ctl.setHooks({ beforeRestart: () => new Promise((r) => { release = r; }) });
  const r = ctl.restart("refresh");
  await tick(10);
  ctl.pageCount(0); // last page closes mid-restart
  release();
  await r;
  assert.equal(browsers[1].dead, false);
  await tick(200);
  assert.equal(browsers[1].dead, true);
});

test("a crash inside beforeRestart yields one up and one afterRestart on a live Chrome", async (t) => {
  const { ctl, browsers } = await setup(t);
  await ctl.ensure(1);
  const events = [];
  const after = [];
  let release;
  ctl.on((e) => events.push(e));
  ctl.setHooks({
    beforeRestart: () => new Promise((r) => { release = r; }),
    afterRestart: async () => after.push(browsers.at(-1).dead),
  });
  const r = ctl.restart("refresh");
  await tick(10);
  browsers[0].kill();
  await tick(10);
  release();
  await r;
  assert.deepEqual(events, [
    { state: "restarting", reason: "refresh" },
    { state: "restarting", reason: "crash" },
    { state: "up" },
  ]);
  assert.deepEqual(after, [false]);
  assert.equal(browsers.length, 2);
});

test("the new Chrome dying right after a restart's start emits no up", async (t) => {
  const fake = await fakeChromeRoot(t);
  const l = fakeLaunch();
  let n = 0;
  const launch = async (o) => {
    const b = await l.launch(o);
    if (++n === 2) b.kill();
    return b;
  };
  const ctl = createBrowser({ ...fake, launch });
  t.after(() => ctl.stop());
  const events = [];
  let after = 0;
  ctl.setHooks({ afterRestart: async () => { after++; } });
  await ctl.ensure(1);
  ctl.on((e) => events.push(e));
  await assert.rejects(ctl.restart("refresh"), { code: "browser" });
  assert.equal(after, 0);
  assert.ok(!events.some((e) => e.state === "up"));
  assert.ok(events.some((e) => e.state === "failed" || (e.state === "restarting" && e.reason === "crash")));
});
