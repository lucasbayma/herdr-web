import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import { spawn, execFileSync } from "node:child_process";
import { once } from "node:events";
import { findPeerExe, herdrPid } from "../../daemon/auth.mjs";

const HERDR = "/Applications/Herdr.app/Contents/MacOS/Herdr";

async function listen(t) {
  const server = net.createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close()); // don't wait: open connections are torn down by their own hooks
  return server;
}

test("findPeerExe reports the peer's real executable, not its argv[0]", async (t) => {
  const server = await listen(t);
  const accepted = once(server, "connection");
  const script = `require("net").connect(${server.address().port}, "127.0.0.1"); setTimeout(() => process.exit(0), 30000);`;
  // `exec -a` sets argv[0] to Herdr's path: `ps -o comm=` then reports Herdr.
  const child = spawn("/bin/bash", ["-c", 'exec -a "$1" "$2" -e "$3"', "bash", HERDR, process.execPath, script], { stdio: "ignore" });
  t.after(() => child.kill("SIGKILL"));
  const [sock] = await accepted;
  t.after(() => sock.destroy());
  const comm = execFileSync("ps", ["-o", "comm=", "-p", String(child.pid)], { encoding: "utf8" }).trim();
  assert.equal(comm, HERDR, "the spoof works on ps, so this test means something");
  const opts = { ownPid: process.pid, serverPort: server.address().port };
  assert.equal(await findPeerExe(sock.remotePort, { ...opts, expectedPid: async () => child.pid }), fs.realpathSync(process.execPath));
  assert.equal(await findPeerExe(sock.remotePort, { ...opts, expectedPid: async () => process.ppid }), null, "right exe, wrong pid");
  assert.equal(await findPeerExe(sock.remotePort, { ...opts, serverPort: opts.serverPort + 1, expectedPid: async () => child.pid }), null, "not our 4-tuple");
});

test("findPeerExe is null when both ends are this process", async (t) => {
  const server = await listen(t);
  const accepted = once(server, "connection");
  const client = net.connect(server.address().port, "127.0.0.1");
  t.after(() => client.destroy());
  const [sock] = await accepted;
  t.after(() => sock.destroy());
  const expectedPid = async () => process.ppid; // a real, other pid: still not the socket's owner
  assert.equal(await findPeerExe(sock.remotePort, { ownPid: process.pid, serverPort: server.address().port, expectedPid }), null);
});

test("herdrPid finds the running Herdr app, or null when it isn't running", async () => {
  let running = [];
  try { running = execFileSync("pgrep", ["-x", "Herdr"], { encoding: "utf8" }).split("\n").filter(Boolean).map(Number); } catch {}
  const pid = await herdrPid();
  if (running.length === 0) return assert.equal(pid, null);
  assert.ok(running.includes(pid), `lsappinfo pid ${pid} is a running Herdr (${running})`);
  const txt = execFileSync("/usr/sbin/lsof", ["-nP", "-a", "-p", String(pid), "-d", "txt", "-Fn"], { encoding: "utf8" });
  assert.equal(txt.split("\n").find((l) => l.startsWith("n")), `n${HERDR}`);
});
