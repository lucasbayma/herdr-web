// The launcher the mod runs. Prints one JSON line `{"port":<n>,"secret":"<hex>"}` on stdout
// and nothing else there; diagnostics go to stderr. Reuses a running daemon, or starts
// main.mjs detached and waits for its daemon.json. Exit 0 on success, 1 on failure.
import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { daemonCommand } from "./harden.mjs";
import { STATE_DIR, ensurePrivateDir } from "./paths.mjs";

const execFileP = promisify(execFile);
const MAIN = fileURLToPath(new URL("./main.mjs", import.meta.url));
const INFO = path.join(STATE_DIR, "daemon.json");
const LOG = path.join(STATE_DIR, "daemon.log");
const LOCK = path.join(STATE_DIR, "start.lock"); // a dir: mkdir is atomic
const WAIT_MS = 10000;
const POLL_MS = 50;
const STALE_LOCK_MS = 15000;
const MAX_LOG_BYTES = 1024 * 1024;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function readInfo() {
  try {
    const { pid, port, secret } = JSON.parse(await fsp.readFile(INFO, "utf8"));
    if (Number.isInteger(pid) && pid > 1 && Number.isInteger(port) && port > 0 && port < 65536
      && typeof secret === "string" && /^[0-9a-f]{64}$/.test(secret)) return { pid, port, secret };
  } catch {}
  return null;
}

// Alive and still our daemon: a pid from an old daemon.json may belong to anything by now.
async function isDaemon(pid) {
  try {
    const { stdout } = await execFileP("/bin/ps", ["-o", "command=", "-p", String(pid)], { timeout: 5000 });
    return stdout.includes(MAIN);
  } catch {
    return false;
  }
}

async function running() {
  const info = await readInfo();
  return info && (await isDaemon(info.pid)) ? info : null;
}

function openLog() {
  try {
    if (fs.statSync(LOG).size > MAX_LOG_BYTES) fs.truncateSync(LOG, 0);
  } catch {}
  const fd = fs.openSync(LOG, "a", 0o600);
  fs.fchmodSync(fd, 0o600);
  return fd;
}

async function launch(deadline) {
  await fsp.rm(INFO, { force: true }); // left by a daemon that died
  const out = openLog();
  let child;
  try {
    // Not the caller's pipes: the mod's `exec` would wait for the daemon otherwise.
    // `node --disable-sigusr1`, no NODE_*/DYLD_* env: the inspector stays shut.
    const { file, args, env } = daemonCommand(MAIN);
    child = spawn(file, args, { detached: true, stdio: ["ignore", out, out], env });
  } finally {
    fs.closeSync(out);
  }
  let exited = null;
  child.once("exit", (code, signal) => { exited = signal ?? `code ${code}`; });
  child.once("error", (e) => { exited = e.message; });
  child.unref();
  while (Date.now() < deadline) {
    const info = await readInfo();
    if (info && info.pid === child.pid) return info;
    if (exited) throw new Error(`daemon exited during startup (${exited}); see ${LOG}`);
    await sleep(POLL_MS);
  }
  throw new Error(`daemon did not start within ${WAIT_MS} ms; see ${LOG}`);
}

// One launcher at a time, so two panes opening together don't start two daemons.
async function withLock(deadline, fn) {
  for (;;) {
    try {
      await fsp.mkdir(LOCK, { mode: 0o700 });
      break;
    } catch (e) {
      if (e.code !== "EEXIST") throw e;
    }
    const info = await running(); // the other launcher may have finished
    if (info) return info;
    try {
      if (Date.now() - (await fsp.stat(LOCK)).mtimeMs > STALE_LOCK_MS) await fsp.rm(LOCK, { recursive: true, force: true });
    } catch {}
    if (Date.now() >= deadline) throw new Error("another launcher is still starting the daemon");
    await sleep(POLL_MS);
  }
  try {
    return await fn();
  } finally {
    await fsp.rm(LOCK, { recursive: true, force: true });
  }
}

async function start() {
  await ensurePrivateDir(STATE_DIR);
  const deadline = Date.now() + WAIT_MS;
  return (await running()) ?? withLock(deadline, async () => (await running()) ?? launch(deadline));
}

try {
  const { port, secret } = await start();
  process.stdout.write(`${JSON.stringify({ port, secret })}\n`);
} catch (e) {
  process.stderr.write(`web: ${e?.message ?? e}\n`);
  process.exitCode = 1;
}
