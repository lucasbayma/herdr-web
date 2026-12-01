import { spawn, execFile } from "node:child_process";
import fs from "node:fs/promises";
import { promisify } from "node:util";
import { CHROME_BIN, CACHE_DIR } from "./paths.mjs";
import { WebError } from "./errors.mjs";
import { splitFrames } from "./pipe.mjs";

const execFileP = promisify(execFile);
const SEND_TIMEOUT_MS = 30_000;
const CLOSE_GRACE_MS = 2_000;
export const PROFILE_MARKER = "herdr-web/profiles/";

const FLAGS = [
  "--headless=new",
  "--remote-debugging-pipe",
  "--disable-features=KeychainKeyProviderUserDataDirProtection",
  "--disable-background-networking",
  "--disable-component-update",
  "--disable-sync",
  "--disable-default-apps",
  "--disable-domain-reliability",
  "--disable-client-side-phishing-detection",
  "--metrics-recording-only",
  "--no-first-run",
  "--no-default-browser-check",
  "--disable-extensions",
  "--disable-breakpad", // no crash reports
  "--disk-cache-size=104857600", // the HTTP cache (~/Library/Caches/herdr-web/) stays under 100 MB
  "--window-size=1280,2000",
  "--disable-blink-features=AutomationControlled", // navigator.webdriver is false, as in a person's Chrome
];

class Browser {
  #child;
  #pidFile;
  #nextId = 1;
  #pending = new Map();
  #listeners = new Map();
  #buf = Buffer.alloc(0);
  #dead = false;
  #stderr = "";

  get dead() { return this.#dead; }

  /** Last ~4 KB of Chrome's stderr, formatted for error messages. */
  get stderrTail() {
    const t = this.#stderr.trim();
    return t ? ` (stderr: ${t})` : "";
  }

  constructor(child, pidFile) {
    this.#child = child;
    this.#pidFile = pidFile;
    this.pid = child.pid;
    this.exited = new Promise((resolve) => {
      child.once("exit", () => {
        this.#dead = true;
        const err = new WebError("browser", `Chrome exited${this.stderrTail}`);
        for (const p of this.#pending.values()) {
          clearTimeout(p.timer);
          p.reject(err);
        }
        this.#pending.clear();
        fs.rm(pidFile, { force: true }).finally(resolve);
      });
    });
    child.on("error", () => {});
    // Drain stderr so Chrome never blocks; keep only the last 4 KB for diagnostics.
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (d) => { this.#stderr = (this.#stderr + d).slice(-4096); });
    child.stderr.on("error", () => {});
    child.stdio[3].on("error", () => {});
    child.stdio[4].on("data", (chunk) => this.#onData(chunk));
    child.stdio[4].on("error", () => {});
  }

  #onData(chunk) {
    const { frames, rest } = splitFrames(Buffer.concat([this.#buf, chunk]));
    this.#buf = rest;
    for (const f of frames) {
      let msg;
      try { msg = JSON.parse(f); } catch { continue; }
      if (msg.id !== undefined) {
        const p = this.#pending.get(msg.id);
        if (!p) continue;
        this.#pending.delete(msg.id);
        clearTimeout(p.timer);
        if (msg.error) p.reject(new WebError("browser", `${p.method}: ${msg.error.message}`));
        else p.resolve(msg.result ?? {});
      } else if (msg.method) {
        if (msg.method === "Target.detachedFromTarget") this.#dropSession(msg.params?.sessionId);
        for (const fn of [...(this.#listeners.get(msg.method) ?? [])]) {
          try { fn(msg.params ?? {}, msg.sessionId); } catch {}
        }
      }
    }
  }

  // Chrome never answers a call in flight on a session whose target went away (a login popup that
  // closed while a still was taken of it, an iframe gone): it fails now, not after SEND_TIMEOUT_MS,
  // with `gone` set.
  #dropSession(sessionId) {
    if (!sessionId) return;
    for (const [id, p] of this.#pending) {
      if (p.sessionId !== sessionId) continue;
      this.#pending.delete(id);
      clearTimeout(p.timer);
      const e = new WebError("browser", `${p.method}: its target is gone`);
      e.gone = true;
      p.reject(e);
    }
  }

  send(method, params, sessionId) {
    if (this.#dead) return Promise.reject(new WebError("browser", "Chrome is not running"));
    const id = this.#nextId++;
    const msg = { id, method };
    if (params) msg.params = params;
    if (sessionId) msg.sessionId = sessionId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        reject(new WebError("browser", `${method}: timed out after ${SEND_TIMEOUT_MS}ms`));
      }, SEND_TIMEOUT_MS);
      this.#pending.set(id, { resolve, reject, timer, method, sessionId });
      this.#child.stdio[3].write(JSON.stringify(msg) + "\0", (err) => {
        if (!err) return;
        clearTimeout(timer);
        this.#pending.delete(id);
        reject(new WebError("browser", `${method}: write failed`, { cause: err }));
      });
    });
  }

  on(event, fn) {
    let set = this.#listeners.get(event);
    if (!set) this.#listeners.set(event, (set = new Set()));
    set.add(fn);
    return () => set.delete(fn);
  }

  async close() {
    if (!this.#dead) {
      this.send("Browser.close").catch(() => {});
      const kill = setTimeout(() => {
        try { process.kill(this.pid, "SIGKILL"); } catch {}
      }, CLOSE_GRACE_MS);
      await this.exited;
      clearTimeout(kill);
    } else {
      await this.exited;
    }
    await fs.rm(this.#pidFile, { force: true });
  }
}

export async function launchChrome({ userDataDir, chromeBin = CHROME_BIN, pidFile, dpr = 1, cacheDir = CACHE_DIR }) {
  const args = [`--user-data-dir=${userDataDir}`, ...FLAGS, `--disk-cache-dir=${cacheDir}`];
  if (dpr !== 1) args.push(`--force-device-scale-factor=${dpr}`);
  args.push("about:blank");
  const child = spawn(chromeBin, args, { stdio: ["ignore", "ignore", "pipe", "pipe", "pipe"] });
  await new Promise((resolve, reject) => {
    child.once("spawn", resolve);
    child.once("error", (e) => reject(new WebError("browser", `cannot start Chrome: ${e.message}`, { cause: e })));
  });
  const browser = new Browser(child, pidFile);
  try {
    if (browser.dead) throw new WebError("browser", `Chrome exited during launch${browser.stderrTail}`);
    await fs.writeFile(pidFile, String(child.pid), { mode: 0o600 });
    // Readiness probe: also detects a Chrome that dies right after spawn.
    await browser.send("Browser.getVersion").catch((e) => {
      if (browser.dead) throw new WebError("browser", `Chrome exited during launch${browser.stderrTail}`);
      throw e;
    });
  } catch (e) {
    if (!browser.dead) child.kill("SIGKILL");
    await browser.exited.catch(() => {});
    await fs.rm(pidFile, { force: true });
    throw e;
  }
  return browser;
}

export async function killStale(pidFile) {
  let pid;
  try { pid = Number.parseInt(await fs.readFile(pidFile, "utf8"), 10); } catch { return false; }
  if (!Number.isInteger(pid) || pid <= 1) return false;
  let command;
  try {
    ({ stdout: command } = await execFileP("ps", ["-o", "command=", "-p", String(pid)]));
  } catch { return false; }
  if (!command.includes(PROFILE_MARKER)) return false;
  try { process.kill(pid, "SIGTERM"); } catch { return false; }
  if (!(await waitGone(pid, 3000))) {
    try { process.kill(pid, "SIGKILL"); } catch {}
    await waitGone(pid, 2000);
  }
  await fs.rm(pidFile, { force: true });
  return true;
}

async function waitGone(pid, ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try { process.kill(pid, 0); } catch { return true; }
    await new Promise((r) => setTimeout(r, 50));
  }
  return false;
}
