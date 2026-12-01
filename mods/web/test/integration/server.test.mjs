import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import readline from "node:readline";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";
import { createServer } from "../../daemon/server.mjs";

const CHILD = fileURLToPath(new URL("../fixtures/server-child.mjs", import.meta.url));
// The peer is this test process, so the allowed executable is this Node binary.
const EXE = fs.realpathSync(process.execPath);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Starts createServer in a child process. Returns its port and a stream of its events.
async function startServer(t, { allowExe = EXE, idleMs = 60_000, peerPid = "parent" } = {}) {
  const secret = crypto.randomBytes(32).toString("hex");
  const child = spawn(process.execPath, [CHILD], { stdio: ["pipe", "pipe", "inherit"] });
  t.after(() => {
    child.stdin.end();
    child.kill("SIGKILL");
  });
  const events = [];
  const waiters = new Set();
  readline.createInterface({ input: child.stdout }).on("line", (line) => {
    const ev = { ...JSON.parse(line), at: Date.now() };
    events.push(ev);
    for (const w of waiters) w();
  });
  const waitFor = (pred, ms = 5000) => new Promise((resolve, reject) => {
    const check = () => {
      const ev = events.find(pred);
      if (!ev) return;
      waiters.delete(check);
      clearTimeout(timer);
      resolve(ev);
    };
    const timer = setTimeout(() => {
      waiters.delete(check);
      reject(new Error("timed out waiting for a server event"));
    }, ms);
    waiters.add(check);
    check();
  });
  child.stdin.write(`${JSON.stringify({ secret, allowExe, idleMs, peerPid })}\n`);
  const { port } = await waitFor((e) => e.event === "listening");
  return { port, secret, events, waitFor, url: `ws://127.0.0.1:${port}/${secret}` };
}

// Opens a WebSocket; resolves with a small client, rejects with the handshake error.
function connect(t, url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    ws.once("error", reject);
    ws.once("open", () => {
      t.after(() => ws.terminate());
      const replies = [];
      const waiters = new Set();
      ws.on("message", (data) => {
        replies.push(JSON.parse(data.toString("utf8")));
        for (const w of waiters) w();
      });
      const reply = (id, ms = 5000) => new Promise((res, rej) => {
        const check = () => {
          const r = replies.find((x) => x.id === id);
          if (!r) return;
          waiters.delete(check);
          clearTimeout(timer);
          res(r);
        };
        const timer = setTimeout(() => {
          waiters.delete(check);
          rej(new Error(`no reply for id ${id}`));
        }, ms);
        waiters.add(check);
        check();
      });
      const send = (obj) => ws.send(typeof obj === "string" ? obj : JSON.stringify(obj));
      const request = (obj) => {
        send(obj);
        return reply(obj.id);
      };
      resolve({ ws, send, reply, request, replies });
    });
  });
}

const closed = (ws) => new Promise((r) => (ws.readyState === WebSocket.CLOSED ? r() : ws.once("close", r)));

const hello = (c, view = "panel", id = 1) => c.request({ id, op: "hello", view });
const calls = (s, name) => s.events.filter((e) => e.event === "call" && e.name === name);
// The child's stdout and the socket are separate pipes: wait for the n-th call to show up.
async function seen(s, name, n = 1) {
  const end = Date.now() + 3000;
  while (calls(s, name).length < n && Date.now() < end) await sleep(10);
  return calls(s, name);
}
const SHOW = { op: "show", tab: "t1", width: 800, height: 600, dpr: 2 };

test("a wrong secret gets 401 and a wrong peer 403, and the log never holds the secret", async (t) => {
  const s = await startServer(t);
  await assert.rejects(connect(t, `ws://127.0.0.1:${s.port}/wrong`), /Unexpected server response: 401/);
  await assert.rejects(connect(t, `ws://127.0.0.1:${s.port}/${s.secret}/x`), /401/);
  await assert.rejects(connect(t, `ws://127.0.0.1:${s.port}/${s.secret}?a=1`), /401/);
  const wrongPeer = await startServer(t, { allowExe: "/nope" });
  await assert.rejects(connect(t, wrongPeer.url), /Unexpected server response: 403/);
  const otherPid = await startServer(t, { peerPid: "other" });
  await assert.rejects(connect(t, otherPid.url), /Unexpected server response: 403/);
  for (const x of [s, wrongPeer, otherPid]) {
    const logs = JSON.stringify(x.events.filter((e) => e.event === "log"));
    assert.ok(logs.includes("refused a connection"));
    assert.ok(!logs.includes(x.secret), "the secret is never logged");
  }
});

test("createServer needs an expectedPid provider", async () => {
  const opts = { secret: "s", allowExe: EXE, findPeerExe: async () => EXE, pages: {}, browserCtl: {}, idleMs: 1000 };
  await assert.rejects(createServer(opts), TypeError);
  await assert.rejects(createServer({ ...opts, expectedPid: 1234 }), TypeError);
});

test("ops before hello get not_ready", async (t) => {
  const s = await startServer(t);
  const c = await connect(t, s.url);
  const r = await c.request({ id: 1, ...SHOW });
  assert.equal(r.ok, false);
  assert.equal(r.error.code, "not_ready");
  assert.equal((await c.request({ id: 2, op: "nav", tab: "t1", url: "https://x.test/" })).error.code, "not_ready");
  assert.equal((await c.request({ id: 3, op: "profile", dir: "Default" })).error.code, "not_ready");
  // Before hello, not_ready wins over a bad field or an unknown op.
  assert.equal((await c.request({ id: 4, op: "show", tab: "" })).error.code, "not_ready");
  assert.equal((await c.request({ id: 5, op: "frobnicate" })).error.code, "not_ready");
  assert.equal(calls(s, "show").length + calls(s, "nav").length + calls(s, "setProfile").length, 0);
});

test("hello returns the profiles and registers the connection's emit", async (t) => {
  const s = await startServer(t);
  const c = await connect(t, s.url);
  assert.deepEqual(await hello(c), {
    id: 1, ok: true, profiles: [{ dir: "Default", name: "Pessoa" }], lastUsed: "Default", profile: "Default",
  });
  assert.equal((await seen(s, "addListener", 1))[0].hasEmit, true);
});

test("ops reach pages and browserCtl as the routing says", async (t) => {
  const s = await startServer(t);
  const c = await connect(t, s.url);
  await hello(c);
  const show = await c.request({ id: 2, ...SHOW, url: "https://x.test/a" });
  assert.equal(show.ok, true);
  assert.equal(show.url, "");
  assert.deepEqual((await seen(s, "show", 1))[0].req, { tab: "t1", width: 800, height: 600, dpr: 2, url: "https://x.test/a" });
  assert.equal((await seen(s, "show", 1))[0].conn, 1);
  // A link to open now: nav goes through; nav false is the same as none.
  assert.equal((await c.request({ id: 21, ...SHOW, url: "https://x.test/link", nav: true })).ok, true);
  assert.deepEqual((await seen(s, "show", 2))[1].req, { tab: "t1", width: 800, height: 600, dpr: 2, url: "https://x.test/link", nav: true });
  assert.equal((await c.request({ id: 22, ...SHOW, url: "https://x.test/a", nav: false })).ok, true);
  assert.deepEqual((await seen(s, "show", 3))[2].req, { tab: "t1", width: 800, height: 600, dpr: 2, url: "https://x.test/a" });
  await c.request({ id: 3, op: "focus", on: true });
  assert.equal((await seen(s, "focus", 1))[0].req, true);
  await c.request({ id: 4, op: "nav", tab: "t1", url: "https://x.test/b" });
  assert.deepEqual((await seen(s, "nav", 1))[0].req, { tab: "t1", url: "https://x.test/b" });
  assert.deepEqual(await c.request({ id: 5, op: "copy", tab: "t1" }), { id: 5, ok: true, text: "x" });
  assert.deepEqual(await c.request({ id: 6, op: "profile", dir: "Default" }), { id: 6, ok: true, restarted: false });
  assert.deepEqual(await c.request({ id: 7, op: "refresh" }), { id: 7, ok: true, copied: false });
  for (const op of ["back", "forward", "reload", "forget", "closePopup"]) {
    assert.equal((await c.request({ id: 20, op, tab: "t1" })).ok, true, op);
    assert.deepEqual((await seen(s, op))[0].req, { tab: "t1" }, op);
  }
  assert.equal((await c.request({ id: 8, op: "dialog", tab: "t1", accept: true, text: "hi" })).ok, true);
  assert.equal((await c.request({ id: 9, op: "select", tab: "t1", token: "ab", index: -1 })).ok, true);
  assert.equal((await c.request({ id: 10, op: "files", tab: "t1", token: "ab", paths: [] })).ok, true);
  assert.equal((await c.request({ id: 11, op: "hide" })).ok, true);
  // Input ops carry their op to pages.input, and answer only when asked.
  c.send({ op: "wheel", tab: "t1", x: 1, y: 2, dx: 0, dy: 30, modifiers: 0 });
  assert.equal((await c.request({ id: 12, op: "text", tab: "t1", text: "oi" })).ok, true);
  const wheel = (await seen(s, "input", 1))[0].req;
  assert.equal(wheel.op, "wheel");
  assert.equal(wheel.dy, 30);
  assert.ok(!c.replies.some((r) => r.id === undefined), "no id, no reply");
  assert.equal((await c.request({ id: 13, op: "frobnicate" })).error.code, "bad_request");
});

test("a second hello with the same view closes the first", async (t) => {
  const s = await startServer(t);
  const a = await connect(t, s.url);
  const codes = new Promise((resolve, reject) => {
    a.ws.once("close", (code) => resolve(code));
    setTimeout(() => reject(new Error("the first connection was never closed")), 3000).unref();
  });
  await hello(a, "panel");
  const b = await connect(t, s.url);
  await hello(b, "panel");
  assert.equal(await codes, 4000);
  const rel = await seen(s, "release");
  assert.equal(rel.length, 1);
  assert.equal(rel[0].conn, 1);
  assert.equal(b.ws.readyState, WebSocket.OPEN);
  // A different view does not displace anyone.
  const c = await connect(t, s.url);
  await hello(c, "other");
  assert.equal(b.ws.readyState, WebSocket.OPEN);
});

test("closing a connection releases it and removes its listener", async (t) => {
  const s = await startServer(t);
  const a = await connect(t, s.url);
  await hello(a);
  a.ws.close();
  await closed(a.ws);
  await s.waitFor((e) => e.event === "call" && e.name === "release");
  assert.equal((await seen(s, "removeListener")).length, 1);
});

test("bad fields get bad_request and never reach pages", async (t) => {
  const s = await startServer(t);
  const c = await connect(t, s.url);
  await hello(c);
  let id = 100;
  const bad = async (req) => {
    const res = await c.request({ id: ++id, ...req });
    assert.equal(res.ok, false, JSON.stringify(req));
    assert.equal(res.error.code, "bad_request", JSON.stringify(req));
  };
  await bad({ ...SHOW, tab: "" });
  await bad({ ...SHOW, tab: "x".repeat(257) });
  await bad({ ...SHOW, tab: 5 });
  await bad({ ...SHOW, width: "x" });
  await bad({ ...SHOW, dpr: null });
  await bad({ ...SHOW, url: "file:///" });
  await bad({ ...SHOW, url: "https://x.test/", nav: "yes" });
  await bad({ ...SHOW, nav: true }); // nav needs a url
  await bad({ op: "nav", tab: "t1", url: "javascript:alert(1)" });
  await bad({ op: "nav", tab: "t1", url: "not a url" });
  await bad({ op: "nav", tab: "t1" });
  await bad({ op: "mouse", tab: "t1", type: "mouseMoved", x: "1", y: 2, button: "none" });
  await bad({ op: "mouse", tab: "t1", type: "teleport", x: 1, y: 2, button: "none" });
  await bad({ op: "wheel", tab: "t1", x: 1, y: 2, dx: 0, dy: null, modifiers: 0 });
  await bad({ op: "key", tab: "t1", type: "keyDown", key: "a", code: "KeyA", modifiers: 0 });
  await bad({ op: "dialog", tab: "t1", accept: "yes" });
  await bad({ op: "files", tab: "t1", token: "a", paths: "x" });
  await bad({ op: "focus", on: "yes" });
  await bad({ op: "profile" });
  assert.equal(calls(s, "show").length + calls(s, "nav").length + calls(s, "input").length, 0);
  // The viewport is clamped.
  await c.request({ id: 1, ...SHOW, width: 99999, height: 5, dpr: 9 });
  const vp = (await seen(s, "show", 1))[0].req;
  assert.deepEqual([vp.width, vp.height, vp.dpr], [4096, 100, 4]);
});

test("garbage is ignored and an oversize message closes the connection", async (t) => {
  const s = await startServer(t);
  const c = await connect(t, s.url);
  await hello(c);
  c.send("{nope");
  c.send("[1]");
    c.ws.send(Buffer.from('{"id":51,"op":"hide"}'), { binary: true });
  const noOp = await c.request({ id: 50 });
  assert.equal(noOp.error.code, "bad_request");
  assert.equal((await c.request({ id: 54, op: 7 })).error.code, "bad_request");
  assert.equal((await c.request({ id: 52, op: "hide" })).ok, true);
  assert.ok(!c.replies.some((r) => r.id === 51), "a binary frame gets no reply");
  assert.ok(!c.replies.some((r) => r.id === undefined), "no id, no reply");
  c.send(JSON.stringify({ id: 53, op: "text", tab: "t1", text: "x".repeat(300 * 1024) }));
  await closed(c.ws);
  assert.equal(calls(s, "input").length, 0);
});

test("errors carry their code; anything else is a generic browser error", async (t) => {
  const s = await startServer(t);
  const c = await connect(t, s.url);
  await hello(c);
  assert.deepEqual(await c.request({ id: 2, op: "nav", tab: "t1", url: "https://x.test/denied" }), {
    id: 2, ok: false, error: { code: "browser", message: "chrome said no" },
  });
  const crash = await c.request({ id: 3, op: "nav", tab: "t1", url: "https://x.test/boom" });
  assert.equal(crash.error.code, "browser");
  assert.ok(!JSON.stringify(crash).includes("leak"), "no stack or path leaks");
  assert.equal((await c.request({ id: 4, op: "hide" })).ok, true, "the chain keeps going");
});

test("ops run in order per connection, each after the one before finishes", async (t) => {
  const s = await startServer(t);
  const c = await connect(t, s.url);
  await hello(c);
  c.send({ op: "nav", tab: "t1", url: "https://x.test/slow" });
  for (let i = 0; i < 50; i++) c.send({ op: "wheel", tab: "t1", x: 0, y: 0, dx: 0, dy: i, modifiers: 0 });
  await c.request({ id: 9, op: "copy", tab: "t1" });
  await seen(s, "input", 50);
  await seen(s, "copy");
  const order = s.events.filter((e) => e.event === "call" && ["nav", "done", "input", "copy"].includes(e.name));
  assert.deepEqual(order.slice(0, 2).map((e) => e.name), ["nav", "done"], "the slow nav finished before any input started");
  assert.deepEqual(order.slice(2, 52).map((e) => e.req.dy), Array.from({ length: 50 }, (_, k) => k));
  assert.equal(order[52].name, "copy");
});

test("a replaced connection's queued ops never reattach a page", async (t) => {
  const s = await startServer(t);
  const a = await connect(t, s.url);
  await hello(a, "panel");
  a.send({ op: "nav", tab: "t1", url: "https://x.test/slow" });
  a.send({ id: 5, ...SHOW });
  const b = await connect(t, s.url);
  await hello(b, "panel");
  await seen(s, "release");
  await sleep(300);
  assert.equal(calls(s, "show").filter((e) => e.conn === 1).length, 0, "no show for the replaced connection");
});

test("the daemon goes idle idleMs after its last connection, never while one is connected", async (t) => {
  const idleMs = 1500; // longer than any handshake, so the connected phase is not racing it
  const s = await startServer(t, { idleMs });
  const a = await connect(t, s.url);
  await sleep(idleMs * 1.5);
  assert.ok(!s.events.some((e) => e.event === "idle"), "no idle while a client is connected");
  a.ws.close();
  await closed(a.ws);
  await s.waitFor((e) => e.event === "idle", idleMs + 1500);
});
