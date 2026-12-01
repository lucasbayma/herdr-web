import { test } from "node:test";
import assert from "node:assert/strict";
import { createClient } from "../../lib/client.js";

// Fake socket: read() is fed by push(); end() simulates peer close (null).
function fakeSocket(onWrite) {
  const queue = [];
  let waiter = null;
  let closed = false;
  const sock = {
    written: [],
    read() {
      if (queue.length) return Promise.resolve(queue.shift());
      if (closed) return Promise.resolve(null);
      return new Promise((resolve) => { waiter = resolve; });
    },
    async write(s) { sock.written.push(JSON.parse(s)); onWrite && onWrite(sock, JSON.parse(s)); },
    async close() { sock.end(); },
    push(obj) {
      const s = JSON.stringify(obj);
      if (waiter) { const w = waiter; waiter = null; w(s); } else queue.push(s);
    },
    end() { closed = true; if (waiter) { const w = waiter; waiter = null; w(null); } },
  };
  return sock;
}

const HELLO = { profiles: [{ dir: "d", name: "n" }], lastUsed: "d", profile: null };

// A socket that answers hello, then hands every other op to `onOp`.
function daemonSocket(onOp) {
  return fakeSocket((s, m) => {
    if (m.op === "hello") s.push({ id: m.id, ok: true, ...HELLO });
    else if (onOp) onOp(s, m);
  });
}

const tick = () => new Promise((r) => setTimeout(r, 5));
const launcher = () => ({ launch: async () => ({ port: 1, secret: "s" }) });

test("request round-trips after hello, and connects to the secret URL", async () => {
  const sock = daemonSocket((s, m) => s.push({ id: m.id, ok: true, url: "u", loading: false }));
  let url;
  const c = createClient({ launch: async () => ({ port: 1234, secret: "abc" }), connect: async (u) => { url = u; return sock; } });
  const r = await c.request("show", { tab: "t1" });
  assert.equal(url, "ws://127.0.0.1:1234/abc");
  assert.deepEqual(r, { url: "u", loading: false });
  await c.close();
});

test("hello goes first on every connection, then the queued request", async () => {
  const sock = daemonSocket((s, m) => s.push({ id: m.id, ok: true }));
  const c = createClient({ ...launcher(), connect: async () => sock });
  await c.request("nav", { tab: "t", url: "https://a.test/" });
  assert.equal(sock.written[0].op, "hello");
  assert.equal(sock.written[0].view, "panel");
  assert.equal(typeof sock.written[0].id, "number");
  assert.equal(sock.written[1].op, "nav");
  assert.equal(sock.written.length, 2);
  await c.close();
});

test("requests issued while connecting wait for hello and share one launch", async () => {
  const sock = daemonSocket((s, m) => s.push({ id: m.id, ok: true, n: m.n }));
  let launches = 0;
  const c = createClient({ launch: async () => { launches++; return { port: 1, secret: "s" }; }, connect: async () => sock });
  const [a, b] = await Promise.all([c.request("x", { n: 1 }), c.request("x", { n: 2 })]);
  assert.equal(a.n, 1);
  assert.equal(b.n, 2);
  assert.equal(launches, 1);
  assert.deepEqual(sock.written.map((m) => m.op), ["hello", "x", "x"]);
  await c.close();
});

test("concurrent requests answered out of order resolve by id", async () => {
  const sock = daemonSocket();
  const c = createClient({ ...launcher(), connect: async () => sock });
  const p1 = c.request("read", { url: "a" });
  const p2 = c.request("read", { url: "b" });
  await tick();
  const [, m1, m2] = sock.written;
  assert.equal(m1.url, "a");
  sock.push({ id: m2.id, ok: true, title: "B" });
  sock.push({ id: m1.id, ok: true, title: "A" });
  assert.equal((await p1).title, "A");
  assert.equal((await p2).title, "B");
  await c.close();
});

test("events arrive in order; connected and disconnected are emitted", async () => {
  const sock = daemonSocket((s, m) => {
    s.push({ id: m.id, ok: true });
    s.push({ ev: "frame", seq: 1 });
    s.push({ ev: "frame", seq: 2 });
  });
  const c = createClient({ ...launcher(), connect: async () => sock });
  await c.request("show", { tab: "t" });
  assert.deepEqual(await c.nextEvent(), { ev: "connected", hello: HELLO });
  assert.deepEqual(await c.nextEvent(), { ev: "frame", seq: 1 });
  assert.deepEqual(await c.nextEvent(), { ev: "frame", seq: 2 });
  const waiting = c.nextEvent(); // nobody has emitted yet: a waiter
  sock.end();
  assert.deepEqual(await waiting, { ev: "disconnected" });
  await c.close();
});

test("a waiting nextEvent gets the next event; replies never reach the event queue", async () => {
  const sock = daemonSocket((s, m) => s.push({ id: m.id, ok: true }));
  const c = createClient({ ...launcher(), connect: async () => sock });
  const first = c.nextEvent();
  await c.request("hide");
  assert.equal((await first).ev, "connected");
  const second = c.nextEvent();
  sock.push({ ev: "state", tab: "t", url: "u" });
  assert.deepEqual(await second, { ev: "state", tab: "t", url: "u" });
  // two replies and nothing else were seen: the next event is a later one
  sock.push({ ev: "chrome", state: "up" });
  assert.deepEqual(await c.nextEvent(), { ev: "chrome", state: "up" });
  await c.close();
});

test("send writes without an id and drops when not connected", async () => {
  const sock = daemonSocket((s, m) => m.id && s.push({ id: m.id, ok: true }));
  let launches = 0;
  const c = createClient({ launch: async () => { launches++; return { port: 1, secret: "s" }; }, connect: async () => sock });
  c.send("mouse", { tab: "t", x: 1 }); // not connected: dropped, no launch
  await tick();
  assert.equal(launches, 0);
  assert.equal(sock.written.length, 0);
  await c.request("show", { tab: "t" });
  c.send("mouse", { tab: "t", x: 2 });
  await tick();
  const last = sock.written[sock.written.length - 1];
  assert.deepEqual(last, { op: "mouse", tab: "t", x: 2 });
  assert.equal("id" in last, false);
  await c.close();
});

test("reconnects and says hello again", async () => {
  const s1 = daemonSocket((s, m) => s.push({ id: m.id, ok: true }));
  const s2 = daemonSocket((s, m) => s.push({ id: m.id, ok: true }));
  const socks = [s1, s2];
  let launches = 0;
  const c = createClient({ launch: async () => { launches++; return { port: 1, secret: "s" }; }, connect: async () => socks.shift() });
  await c.request("show", { tab: "t" });
  assert.equal((await c.nextEvent()).ev, "connected");
  s1.end();
  assert.deepEqual(await c.nextEvent(), { ev: "disconnected" });
  c.send("mouse", { tab: "t" }); // dropped: nothing relaunches for input
  await tick();
  assert.equal(launches, 1);
  await c.request("show", { tab: "t" });
  assert.equal(launches, 2);
  assert.equal(s2.written[0].op, "hello");
  assert.equal(s2.written[1].op, "show");
  assert.equal((await c.nextEvent()).ev, "connected");
  await c.close();
});

test("a close code 4000 style drop is just a disconnect; reconnect waits for the next request", async () => {
  const s1 = daemonSocket();
  let launches = 0;
  const c = createClient({ launch: async () => { launches++; return { port: 1, secret: "s" }; }, connect: async () => s1 });
  const p = c.request("hide");
  await tick();
  s1.push({ id: s1.written[1].id, ok: true });
  await p;
  s1.end();
  await c.nextEvent(); // connected
  assert.deepEqual(await c.nextEvent(), { ev: "disconnected" });
  await tick();
  assert.equal(launches, 1);
  await c.close();
});

test("a failed hello drops the connection and rejects the request with browser", async () => {
  const sock = fakeSocket((s, m) => s.push({ id: m.id, ok: false, error: { code: "bad_request", message: "no view" } }));
  const c = createClient({ ...launcher(), connect: async () => sock });
  await assert.rejects(c.request("show", {}), (e) => e.code === "browser");
  assert.equal(sock.written.length, 1); // the request was never sent
  assert.equal(sock.written[0].op, "hello");
  c.send("mouse", {});
  await tick();
  assert.equal(sock.written.length, 1); // dropped: not connected
});

test("a socket drop during hello rejects the request with browser", async () => {
  const sock = fakeSocket((s) => s.end());
  const c = createClient({ ...launcher(), connect: async () => sock });
  await assert.rejects(c.request("show", {}), (e) => e.code === "browser");
});

test("a hello that never answers times out into browser and drops the connection", async () => {
  const sock = fakeSocket();
  let closed = false;
  const realClose = sock.close;
  sock.close = async () => { closed = true; return realClose(); };
  const c = createClient({ ...launcher(), connect: async () => sock, timeoutMs: 30 });
  await assert.rejects(c.request("show", {}), (e) => e.code === "browser");
  await tick();
  assert.equal(closed, true);
  const n = sock.written.length;
  c.send("mouse", {});
  await tick();
  assert.equal(sock.written.length, n); // not connected: dropped
});

test("a dropped connection never delivers: stale events and replies are ignored after a reconnect", async () => {
  const timer = fakeTimer();
  const s1 = daemonSocket();
  s1.close = async () => {}; // a socket whose read loop outlives the drop
  const s2 = daemonSocket();
  const socks = [s1, s2];
  const c = createClient({ ...launcher(), connect: async () => socks.shift(), timer });
  const p1 = c.request("show", { tab: "a" });
  p1.catch(() => {});
  for (let i = 0; i < 100 && s1.written.length < 2; i++) await Promise.resolve();
  const oldId = s1.written[1].id;
  assert.equal((await c.nextEvent()).ev, "connected");
  timer.timers[1].fn(); // p1 times out: s1 is dropped but still being read
  await assert.rejects(p1, (e) => e.code === "timeout");
  assert.deepEqual(await c.nextEvent(), { ev: "disconnected" });
  const p2 = c.request("show", { tab: "b" });
  for (let i = 0; i < 200 && s2.written.length < 2; i++) await Promise.resolve();
  assert.equal((await c.nextEvent()).ev, "connected");
  s1.push({ ev: "frame", seq: 99 });
  s1.push({ id: oldId, ok: true, stale: true });
  s1.push({ id: s2.written[1].id, ok: true, stale: true }); // a matching id, from the old socket
  await tick();
  s2.push({ id: s2.written[1].id, ok: true, fresh: true });
  assert.deepEqual(await p2, { fresh: true });
  s2.push({ ev: "frame", seq: 1 });
  assert.deepEqual(await c.nextEvent(), { ev: "frame", seq: 1 }); // never seq 99
  await c.close();
});

test("a drop between hello and the queued request resuming rejects browser", async () => {
  const sock = daemonSocket();
  const c = createClient({ ...launcher(), connect: async () => sock });
  const p = c.request("show", {});
  // the hello reply lands and the socket ends in the same turn, before request() resumes
  for (let i = 0; i < 100 && sock.written.length < 1; i++) await Promise.resolve();
  sock.end();
  await assert.rejects(p, (e) => e.code === "browser");
  assert.equal(sock.written.filter((m) => m.op === "show").length, 0);
});

test("a request timeout drops the connection; the next request relaunches", async () => {
  const timer = fakeTimer();
  const s1 = daemonSocket();
  const s2 = daemonSocket((s, m) => s.push({ id: m.id, ok: true }));
  const socks = [s1, s2];
  let launches = 0;
  const c = createClient({ launch: async () => { launches++; return { port: 1, secret: "s" }; }, connect: async () => socks.shift(), timer });
  const p1 = c.request("show", {});
  const p2 = c.request("hide", {});
  p1.catch(() => {});
  for (let i = 0; i < 100 && s1.written.length < 3; i++) await Promise.resolve();
  assert.equal((await c.nextEvent()).ev, "connected");
  timer.timers[1].fn(); // the show request times out
  await assert.rejects(p1, (e) => e.code === "timeout");
  await assert.rejects(p2, (e) => e.code === "browser"); // its sibling goes with the connection
  assert.deepEqual(await c.nextEvent(), { ev: "disconnected" });
  await c.request("show", {});
  assert.equal(launches, 2);
  assert.equal(s2.written[0].op, "hello");
  await c.close();
});

test("ok:false rejects with code and message", async () => {
  const sock = daemonSocket((s, m) => s.push({ id: m.id, ok: false, error: { code: "profile", message: "unknown" } }));
  const c = createClient({ ...launcher(), connect: async () => sock });
  await assert.rejects(c.request("profile", {}), (e) => e instanceof Error && e.code === "profile" && e.message === "unknown");
  await c.close();
});

test("ok:false keeps a numeric HTTP status; nothing else gets through", async () => {
  const replies = [
    { code: "browser", message: "HTTP 404", status: 404 },
    { code: "browser", message: "HTTP ?", status: "404" },
  ];
  const sock = daemonSocket((s, m) => s.push({ id: m.id, ok: false, error: replies.shift() }));
  const c = createClient({ ...launcher(), connect: async () => sock });
  await assert.rejects(c.request("nav", {}), (e) => e.status === 404);
  await assert.rejects(c.request("nav", {}), (e) => e.status === undefined);
  await c.close();
});

test("drop with pending rejects browser; next request relaunches", async () => {
  const s1 = daemonSocket();
  const s2 = daemonSocket((s, m) => s.push({ id: m.id, ok: true }));
  const socks = [s1, s2];
  let launches = 0;
  const c = createClient({ launch: async () => { launches++; return { port: 1, secret: "s" }; }, connect: async () => socks.shift() });
  const p = c.request("show", {});
  await tick();
  s1.end();
  await assert.rejects(p, (e) => e.code === "browser");
  await c.request("show", {});
  assert.equal(launches, 2);
  await c.close();
});

test("read() rejecting counts as a drop", async () => {
  const bad = { read: () => Promise.reject(new Error("reset")), write: async () => {}, close: async () => {} };
  const c = createClient({ ...launcher(), connect: async () => bad });
  await assert.rejects(c.request("show"), (e) => e.code === "browser");
});

test("launch or connect failure rejects browser; concurrent share one launch", async () => {
  let launches = 0;
  const c = createClient({ launch: async () => { launches++; await tick(); throw new Error("x"); }, connect: async () => fakeSocket() });
  const rs = await Promise.allSettled([c.request("show"), c.request("show")]);
  assert.ok(rs.every((r) => r.status === "rejected" && r.reason.code === "browser"));
  assert.equal(launches, 1);
  const c2 = createClient({ ...launcher(), connect: async () => { throw new Error("401"); } });
  await assert.rejects(c2.request("show"), (e) => e.code === "browser");
});

test("no response within timeoutMs rejects timeout", async () => {
  const sock = daemonSocket();
  const c = createClient({ ...launcher(), connect: async () => sock, timeoutMs: 50 });
  await assert.rejects(c.request("show"), (e) => e.code === "timeout");
  await c.close();
});

test("error messages never contain the secret", async () => {
  const c = createClient({ launch: async () => ({ port: 1, secret: "TOPSECRET" }), connect: async (u) => { throw new Error("failed " + u); } });
  await assert.rejects(c.request("show"), (e) => !e.message.includes("TOPSECRET"));
});

test("close(): later requests reject browser without launching; waiters stay pending; no disconnected", async () => {
  const sock = daemonSocket(); // never answers anything but hello
  let launches = 0;
  const c = createClient({ launch: async () => { launches++; return { port: 1, secret: "s" }; }, connect: async () => sock });
  const p0 = c.request("show", {});
  p0.catch(() => {});
  await tick();
  assert.equal((await c.nextEvent()).ev, "connected");
  const waiter = c.nextEvent(); // left pending after close: the view is gone
  let settled = false;
  waiter.then(() => { settled = true; });
  await c.close(); // closes the socket: the read loop ends after close
  await assert.rejects(p0, (e) => e.code === "browser");
  await assert.rejects(c.request("show", {}), (e) => e.code === "browser");
  c.send("mouse", {});
  await tick();
  assert.equal(launches, 1);
  assert.equal(settled, false);
});

test("close() during in-flight connect: late socket is closed, not adopted", async () => {
  let release;
  let closed = false, reads = 0;
  const late = { read: () => { reads++; return new Promise(() => {}); }, write: async () => {}, close: async () => { closed = true; } };
  const c = createClient({ launch: async () => ({ port: 1, secret: "s" }), connect: () => new Promise((r) => { release = () => r(late); }) });
  const p = c.request("show");
  await tick();
  await c.close();
  release();
  await assert.rejects(p, (e) => e.code === "browser");
  assert.equal(closed, true);
  assert.equal(reads, 0);
});

test("late write failure on a closed connection is harmless", async () => {
  let failWrite;
  const old = { read: () => new Promise(() => {}), write: () => new Promise((_, rej) => { failWrite = () => rej(new Error("w")); }), close: async () => {} };
  const c = createClient({ ...launcher(), connect: async () => old });
  const p0 = c.request("show");
  await tick();
  await c.close();
  await assert.rejects(p0, (e) => e.code === "browser");
  failWrite();
  await tick();
});

// The Herdr shell has no setTimeout: request timeouts go through the injected timer.
function fakeTimer() {
  const timers = [];
  return {
    timers,
    after(ms, fn) {
      const t = { ms, fn, cancelled: false, cancel() { t.cancelled = true; } };
      timers.push(t);
      return t;
    },
  };
}

test("request() times out through the injected timer, never the global setTimeout", async () => {
  const sock = daemonSocket();
  const timer = fakeTimer();
  const c = createClient({ ...launcher(), connect: async () => sock, timeoutMs: 1234, timer });
  const real = globalThis.setTimeout;
  globalThis.setTimeout = () => { throw new Error("`setTimeout` is not available in the shell"); };
  let p;
  try {
    p = c.request("show");
    p.catch(() => {});
    for (let i = 0; i < 100 && sock.written.length < 2; i++) await Promise.resolve();
  } finally {
    globalThis.setTimeout = real;
  }
  assert.equal(sock.written.length, 2);
  assert.equal(timer.timers.length, 2); // hello and the request
  assert.equal(timer.timers[1].ms, 1234);
  timer.timers[1].fn();
  await assert.rejects(p, (e) => e.code === "timeout");
  await c.close();
});

test("a reply cancels its timer, and a late fire is harmless", async () => {
  const timer = fakeTimer();
  const sock = daemonSocket((s, m) => s.push({ id: m.id, ok: true }));
  const c = createClient({ ...launcher(), connect: async () => sock, timer });
  await c.request("show");
  assert.equal(timer.timers.length, 2);
  assert.ok(timer.timers.every((t) => t.cancelled));
  timer.timers[1].fn();
  await c.close();
});

test("close() cancels the timers of pending requests", async () => {
  const timer = fakeTimer();
  const sock = daemonSocket();
  const c = createClient({ ...launcher(), connect: async () => sock, timer });
  const p = c.request("show");
  for (let i = 0; i < 100 && sock.written.length < 2; i++) await Promise.resolve();
  await c.close();
  await assert.rejects(p, (e) => e.code === "browser");
  assert.ok(timer.timers.every((t) => t.cancelled));
});

test("open() launches and says hello without sending an op; connected follows", async () => {
  const sock = daemonSocket();
  let launches = 0;
  const c = createClient({ launch: async () => { launches++; return { port: 1, secret: "s" }; }, connect: async () => sock });
  await c.open();
  await c.open(); // already connected: nothing new
  assert.equal(launches, 1);
  assert.deepEqual(sock.written.map((m) => m.op), ["hello"]);
  assert.deepEqual(await c.nextEvent(), { ev: "connected", hello: HELLO });
  await c.close();
});

test("open() failure rejects browser and is not marked dropped", async () => {
  const c = createClient({ launch: async () => { throw new Error("no node"); }, connect: async () => fakeSocket() });
  await assert.rejects(c.open(), (e) => e.code === "browser" && !e.dropped);
});

test("a lost connection marks its rejections dropped; a daemon's own error is not", async () => {
  const s1 = daemonSocket((s, m) => { if (m.op === "bad") s.push({ id: m.id, ok: false, error: { code: "browser", message: "Chrome failed" } }); });
  const c = createClient({ ...launcher(), connect: async () => s1 });
  await assert.rejects(c.request("bad"), (e) => e.code === "browser" && !e.dropped);
  const p = c.request("show");
  await tick();
  s1.end();
  await assert.rejects(p, (e) => e.code === "browser" && e.dropped === true);
  await c.close();
});

test("a request timeout is marked dropped: the connection goes with it", async () => {
  const timer = fakeTimer();
  const sock = daemonSocket();
  const c = createClient({ ...launcher(), connect: async () => sock, timer });
  const p = c.request("show");
  p.catch(() => {});
  for (let i = 0; i < 100 && sock.written.length < 2; i++) await Promise.resolve();
  timer.timers[1].fn();
  await assert.rejects(p, (e) => e.code === "timeout" && e.dropped === true);
  await c.close();
});

test("a drop between hello and the request resuming is marked dropped", async () => {
  const sock = daemonSocket();
  const c = createClient({ ...launcher(), connect: async () => sock });
  const p = c.request("show", {});
  for (let i = 0; i < 100 && sock.written.length < 1; i++) await Promise.resolve();
  sock.end();
  await assert.rejects(p, (e) => e.code === "browser" && e.dropped === true);
});
