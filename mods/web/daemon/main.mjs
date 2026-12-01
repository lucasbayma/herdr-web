// Daemon entry. Started detached by start.mjs, which points stdout/stderr at STATE_DIR/daemon.log.
import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { findPeerExe, herdrPid } from "./auth.mjs";
import { createBrowser } from "./browser.mjs";
import { killStale } from "./chrome.mjs";
import { createFrameStore } from "./frames.mjs";
import { hardenProcess } from "./harden.mjs";
import { createPages } from "./pages.mjs";
import {
  CACHE_DIR, CHROME_BIN, CHROME_ROOT, DOWNLOADS_DIR, FRAMES_DIR, FRAMES_PREFIX, STATE_DIR, ensurePrivateDir,
} from "./paths.mjs";
import { createServer } from "./server.mjs";

const ALLOW_EXE = "/Applications/Herdr.app/Contents/MacOS/Herdr";
const IDLE_MS = 30000;
const STOP_GRACE_MS = 5000;

/** Writes `data` as JSON to `file`, mode 600, through a temp file and a rename. */
export async function writePrivateJson(file, data) {
  const tmp = `${file}.${process.pid}.tmp`;
  await fs.rm(tmp, { force: true });
  try {
    const fh = await fs.open(tmp, "wx", 0o600);
    try { await fh.writeFile(JSON.stringify(data)); } finally { await fh.close(); }
    await fs.rename(tmp, file);
  } catch (e) {
    await fs.rm(tmp, { force: true });
    throw e;
  }
}

/** Frames show logged-in pages: nothing survives the daemon. Empties `dir`, keeps the dir. */
export async function wipeFrames(dir) {
  let names = [];
  try { names = await fs.readdir(dir); } catch { return; }
  await Promise.all(names.map((n) => fs.rm(path.join(dir, n), { recursive: true, force: true }).catch(() => {})));
}

const log = (msg) => process.stderr.write(`${new Date().toISOString()} [${process.pid}] ${msg}\n`);

async function main() {
  hardenProcess();
  const downloadsTmp = path.join(STATE_DIR, "downloads");
  for (const dir of [STATE_DIR, CACHE_DIR, FRAMES_DIR, downloadsTmp]) await ensurePrivateDir(dir);
  const infoFile = path.join(STATE_DIR, "daemon.json");
  await wipeFrames(FRAMES_DIR);
  if (await killStale(path.join(STATE_DIR, "chrome.pid"))) log("killed a stale Chrome");

  const secret = crypto.randomBytes(32).toString("hex");
  const browserCtl = createBrowser({
    chromeRoot: CHROME_ROOT, stateDir: STATE_DIR, cacheDir: CACHE_DIR, chromeBin: CHROME_BIN, log,
  });
  const frames = createFrameStore({ dir: FRAMES_DIR, prefix: FRAMES_PREFIX });
  const pages = createPages({ browserCtl, frames, downloadsDir: DOWNLOADS_DIR, tmpDir: downloadsTmp, log });
  let server = null;
  let stopping = false;

  const removeInfo = async () => {
    try {
      if (JSON.parse(await fs.readFile(infoFile, "utf8")).pid === process.pid) await fs.rm(infoFile, { force: true });
    } catch {}
  };

  const stop = async (reason, code = 0) => {
    if (stopping) return;
    stopping = true;
    log(`stopping (${reason})`);
    setTimeout(() => process.exit(code), STOP_GRACE_MS).unref();
    await removeInfo();
    try { await server?.close(); } catch {}
    try { await pages.close(); } catch {}
    try { await browserCtl.stop(); } catch {}
    await wipeFrames(FRAMES_DIR);
    process.exit(code);
  };
  process.on("SIGTERM", () => stop("SIGTERM"));
  process.on("SIGINT", () => stop("SIGINT"));
  process.on("uncaughtException", (e) => { log(`uncaught: ${e?.stack ?? e}`); stop("crash", 1); });
  process.on("unhandledRejection", (e) => { log(`unhandled rejection: ${e?.stack ?? e}`); stop("crash", 1); });

  server = await createServer({
    secret, allowExe: ALLOW_EXE, findPeerExe, expectedPid: herdrPid, pages, browserCtl,
    idleMs: IDLE_MS, onIdle: () => stop("idle"), log,
  });
  await writePrivateJson(infoFile, { pid: process.pid, port: server.port, secret });
  log(`listening on 127.0.0.1:${server.port}`);
}

if (import.meta.main) {
  main().catch((e) => {
    log(`startup failed: ${e?.stack ?? e}`);
    process.exit(1);
  });
}
