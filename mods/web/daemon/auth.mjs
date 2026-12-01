import crypto from "node:crypto";
import { execFile } from "node:child_process";

// Absolute paths: a `lsof` earlier on PATH (e.g. in a user-writable Homebrew dir) can't answer for it.
const LSOF = "/usr/sbin/lsof";
const LSAPPINFO = "/usr/bin/lsappinfo";
const RUN_TIMEOUT_MS = 5000;

const digest = (s) => crypto.createHash("sha256").update(s).digest();
const isPort = (p) => Number.isInteger(p) && p >= 1 && p <= 65535;

/**
 * True only when the request path is exactly `/<secret>` (no query, no suffix).
 * Compares fixed-size digests, so the time taken doesn't depend on where the strings differ.
 */
export function secretMatches(reqUrl, secret) {
  if (typeof reqUrl !== "string" || typeof secret !== "string" || secret === "") return false;
  return crypto.timingSafeEqual(digest(reqUrl), digest(`/${secret}`));
}

/** Per pid, the file names (`n` lines) in `lsof -F` output, in order. */
export function parseLsofNames(output) {
  const byPid = new Map();
  let names = null;
  for (const raw of String(output).split("\n")) {
    const line = raw.trim();
    if (line.startsWith("p")) {
      const m = /^p(\d+)$/.exec(line);
      const pid = m ? Number(m[1]) : 0;
      names = pid > 0 ? (byPid.get(pid) ?? byPid.set(pid, []).get(pid)) : null;
    } else if (line.startsWith("n") && names) {
      names.push(line.slice(1));
    }
  }
  return byPid;
}

/** Pids from `lsof -F` output (`p<pid>` lines), in order, without duplicates. */
export function parseLsofPids(output) {
  return [...parseLsofNames(output).keys()];
}

/** The pid in `lsappinfo info -only pid` output (exactly `"pid"=<n>`), or null. */
export function parseLsappinfoPid(output) {
  const m = /^"pid"=(\d+)$/.exec(String(output).trim());
  const pid = m ? Number(m[1]) : 0;
  return pid > 1 ? pid : null;
}

const defaultRun = (cmd, args) => new Promise((resolve, reject) => {
  execFile(cmd, args, { timeout: RUN_TIMEOUT_MS, maxBuffer: 1 << 20 }, (err, stdout) => (err ? reject(err) : resolve(stdout)));
});

/** The pid of the running Herdr GUI app, from LaunchServices, or null (not running, or any error). */
export async function herdrPid({ run = defaultRun } = {}) {
  try {
    return parseLsappinfoPid(await run(LSAPPINFO, ["info", "-only", "pid", "-app", "Herdr"]));
  } catch {
    return null;
  }
}

/**
 * The executable of the process on the other end of our connection, or null. The
 * connection is the exact 4-tuple: client end `127.0.0.1:<remotePort>`, server end
 * `127.0.0.1:<serverPort>`. Fails closed: any command error, `ownPid` not holding the
 * server end, zero or several owners of the client end, or an owner that isn't
 * `await expectedPid()` all give null.
 *
 * The executable comes from lsof's first `txt` file, which the kernel reports from the
 * process's mapped binary. `ps -o comm=` is not used: it shows argv[0], which any
 * process can set (`exec -a /Applications/Herdr.app/Contents/MacOS/Herdr node ...`).
 */
export async function findPeerExe(remotePort, { ownPid = process.pid, serverPort, expectedPid, run = defaultRun } = {}) {
  if (!isPort(remotePort) || !isPort(serverPort) || typeof expectedPid !== "function") return null;
  try {
    const want = await expectedPid();
    if (!Number.isInteger(want) || want <= 1 || want === ownPid) return null;
    const names = parseLsofNames(await run(LSOF, ["-nP", `-iTCP@127.0.0.1:${remotePort}`, "-sTCP:ESTABLISHED", "-Fpn"]));
    const clientEnd = `127.0.0.1:${remotePort}->127.0.0.1:${serverPort}`;
    const serverEnd = `127.0.0.1:${serverPort}->127.0.0.1:${remotePort}`;
    if (!names.get(ownPid)?.includes(serverEnd)) return null;
    const owners = [...names].filter(([, n]) => n.includes(clientEnd)).map(([pid]) => pid);
    if (owners.length !== 1 || owners[0] !== want) return null;
    return firstName(await run(LSOF, ["-nP", "-a", "-p", String(want), "-d", "txt", "-Fn"]), want);
  } catch {
    return null;
  }
}

/** The first file name (`n<path>`) in `lsof -F` output for exactly `pid`, or null. */
function firstName(output, pid) {
  const lines = String(output).split("\n").map((l) => l.trim());
  if (lines[0] !== `p${pid}`) return null;
  const n = lines.find((l) => l.startsWith("n"));
  return n && n.length > 1 ? n.slice(1) : null;
}
