import test from "node:test";
import assert from "node:assert/strict";
import readline from "node:readline";
import { spawn, execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { daemonCommand } from "../../daemon/harden.mjs";

const STANDIN = fileURLToPath(new URL("../fixtures/daemon-standin.mjs", import.meta.url));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Spawns a child; `status()` asks the stand-in for its inspector URL, env keys and execArgv.
function start(t, file, args, env = process.env) {
  const child = spawn(file, args, { env, stdio: ["pipe", "pipe", "pipe"] });
  t.after(() => child.kill("SIGKILL"));
  let stderr = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (d) => { stderr += d; });
  const lines = [];
  const waiters = new Set();
  readline.createInterface({ input: child.stdout }).on("line", (l) => {
    lines.push(l);
    for (const w of waiters) w();
  });
  const nextLine = (ms = 5000) => new Promise((resolve, reject) => {
    const check = () => {
      if (!lines.length) return;
      waiters.delete(check);
      clearTimeout(timer);
      resolve(lines.shift());
    };
    const timer = setTimeout(() => { waiters.delete(check); reject(new Error("no line from child")); }, ms);
    waiters.add(check);
    check();
  });
  const exited = new Promise((r) => child.once("exit", (code, signal) => r({ code, signal })));
  return {
    child,
    exited,
    stderr: () => stderr,
    ready: async () => assert.equal(await nextLine(), "ready"),
    status: async () => {
      child.stdin.write("status\n");
      return JSON.parse(await nextLine());
    },
  };
}

const listening = (pid) => {
  try {
    return execFileSync("/usr/sbin/lsof", ["-nP", "-a", "-p", String(pid), "-iTCP", "-sTCP:LISTEN"], { encoding: "utf8" });
  } catch {
    return ""; // lsof exits 1 when it finds nothing
  }
};

test("control: SIGUSR1 opens the inspector in an unguarded Node", async (t) => {
  const c = start(t, process.execPath, ["--inspect-port=0", STANDIN, "--no-harden"]);
  await c.ready();
  c.child.kill("SIGUSR1");
  let url = null;
  for (let i = 0; i < 40 && !url; i++) {
    await sleep(50);
    url = (await c.status()).inspector;
  }
  assert.match(url ?? "", /^ws:\/\/127\.0\.0\.1:\d+\//, "this Node opens an inspector on SIGUSR1, so the next tests mean something");
});

test("a daemon spawned like start.mjs ignores SIGUSR1: no inspector, no listener", async (t) => {
  const { file, args, env } = daemonCommand(STANDIN);
  const c = start(t, file, args, env);
  await c.ready();
  c.child.kill("SIGUSR1");
  c.child.kill("SIGUSR1");
  await sleep(700);
  assert.equal(c.child.exitCode, null, "still running");
  assert.equal((await c.status()).inspector, null);
  assert.equal(listening(c.child.pid), "", "nothing listening (an inspector would be on 9229)");
  assert.ok(!listening(c.child.pid).includes(":9229"));
});

test("the in-process guard alone also holds (main.mjs started by hand)", async (t) => {
  const c = start(t, process.execPath, ["--inspect-port=0", STANDIN]);
  await c.ready();
  c.child.kill("SIGUSR1");
  await sleep(700);
  assert.equal(c.child.exitCode, null);
  assert.equal((await c.status()).inspector, null);
});

test("NODE_OPTIONS and other NODE_*/DYLD_* vars in the launcher's env don't reach the daemon", async (t) => {
  const launcherEnv = { ...process.env, NODE_OPTIONS: "--inspect=127.0.0.1:0", NODE_DEBUG: "net", DYLD_WR_TEST: "1" };
  const { file, args, env } = daemonCommand(STANDIN, launcherEnv);
  const c = start(t, file, args, env);
  await c.ready();
  const s = await c.status();
  assert.equal(s.inspector, null);
  assert.deepEqual(s.envKeys, []);
  assert.deepEqual(s.execArgv, ["--disable-sigusr1"]);
  assert.equal(s.home, process.env.HOME);
  assert.equal(s.path, process.env.PATH);
  assert.equal(listening(c.child.pid), "");
});

test("with an inspector already open, the daemon refuses to run (exit 1)", async (t) => {
  const viaArg = start(t, process.execPath, ["--inspect=127.0.0.1:0", STANDIN]);
  assert.deepEqual(await viaArg.exited, { code: 1, signal: null });
  assert.match(viaArg.stderr(), /inspector is open/);
  // The same env given to a raw spawn (no daemonCommand) would open one: refused too.
  const viaEnv = start(t, process.execPath, [STANDIN], { ...process.env, NODE_OPTIONS: "--inspect=127.0.0.1:0" });
  assert.deepEqual(await viaEnv.exited, { code: 1, signal: null });
  assert.match(viaEnv.stderr(), /inspector is open/);
});
