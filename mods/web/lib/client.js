// Daemon client. No imports, no host APIs: runs in QuickJS (the Herdr shell) and in Node tests.
// launch() -> {port, secret}; connect(url) -> {read, write, close}.
// open() -> void (launch and hello only); request(op, args) -> reply; send(op, args) -> void
// (input, no reply, never connects); nextEvent() -> next daemon event, plus the client's own
// {ev:"connected", hello} and {ev:"disconnected"}; close().
// A rejection caused by a lost connection carries `dropped: true`: "disconnected" follows it.

function fail(code, message) {
  const e = new Error(message);
  e.code = code;
  return e;
}

// The connection went away under this call (it is not the daemon's answer).
function lost(e) {
  e.dropped = true;
  return e;
}

// timer.after(ms, fn) -> {cancel()}. Node's setTimeout by default; the Herdr shell has no
// setTimeout, so lib/runtime.js passes the view's cx.timer.
const nodeTimer = {
  after(ms, fn) {
    const h = setTimeout(fn, ms);
    return { cancel: () => clearTimeout(h) };
  },
};

function quietClose(sock) {
  try {
    const r = sock.close();
    if (r && r.catch) r.catch(() => {});
  } catch (_) {}
}

export function createClient({
  launch,
  connect,
  timeoutMs = 30000,
  timer = nodeTimer,
  hello = () => ({ view: "panel" }),
}) {
  let nextId = 1;
  let conn = null; // current connection: { sock, ready, dropped }
  let connecting = null; // shared launch+connect+hello promise
  let closed = false; // set by close(): nothing reconnects afterwards
  const pending = new Map(); // id -> { c, resolve, reject, timer, onReply }
  const events = []; // daemon events nobody has asked for yet
  const waiters = []; // nextEvent() promises waiting for an event

  function pushEvent(ev) {
    if (waiters.length) waiters.shift()(ev);
    else events.push(ev);
  }

  function nextEvent() {
    if (events.length) return Promise.resolve(events.shift());
    return new Promise((resolve) => waiters.push(resolve));
  }

  function rejectAll(c, err) {
    for (const [id, p] of [...pending]) {
      if (p.c !== c) continue;
      pending.delete(id);
      p.timer.cancel();
      p.reject(err);
    }
  }

  function drop(c, message) {
    if (c.dropped) return;
    c.dropped = true;
    if (conn === c) conn = null;
    rejectAll(c, lost(fail("browser", message)));
    quietClose(c.sock);
    if (c.ready && !closed) pushEvent({ ev: "disconnected" });
  }

  function handleReply(c, msg) {
    const p = pending.get(msg.id);
    if (!p || p.c !== c) return; // ids are global, but a reply only counts from its own socket
    pending.delete(msg.id);
    p.timer.cancel();
    if (msg.ok) {
      const { id, ok, ...rest } = msg;
      if (p.onReply) p.onReply(rest);
      p.resolve(rest);
    } else {
      const err = msg.error || {};
      const e = fail(err.code || "browser", err.message || "request failed");
      if (Number.isInteger(err.status)) e.status = err.status; // a navigation error's HTTP status
      p.reject(e);
    }
  }

  async function readLoop(c) {
    try {
      for (;;) {
        const data = await c.sock.read();
        if (data === null || data === undefined) break; // peer closed
        let msg;
        try {
          msg = JSON.parse(typeof data === "string" ? data : new TextDecoder().decode(data));
        } catch (_) {
          continue;
        }
        if (!msg || typeof msg !== "object") continue;
        if (typeof msg.id === "number") handleReply(c, msg);
        else if (!c.dropped && typeof msg.ev === "string") pushEvent(msg);
      }
    } catch (_) {
      // read rejected: treat as dropped connection
    }
    drop(c, "connection to daemon lost");
  }

  // Sends {id, op, ...args} on c and waits for its reply. A timeout rejects only this call.
  function call(c, op, args, onReply) {
    const id = nextId++;
    return new Promise((resolve, reject) => {
      const t = timer.after(timeoutMs, () => {
        if (!pending.has(id)) return;
        pending.delete(id);
        reject(lost(fail("timeout", `request timed out (${op})`)));
        // A daemon that stops answering without closing is as good as gone: drop the connection
        // so the next request relaunches and reconnects.
        drop(c, "daemon stopped answering");
      });
      pending.set(id, { c, resolve, reject, timer: t, onReply });
      Promise.resolve()
        .then(() => c.sock.write(JSON.stringify({ id, op, ...(args || {}) })))
        .catch(() => {
          if (!pending.has(id)) return;
          drop(c, "connection to daemon lost");
        });
    });
  }

  function ensureConnected() {
    if (closed) return Promise.reject(fail("browser", "client closed"));
    if (conn && conn.ready) return Promise.resolve(conn);
    if (!connecting) {
      const attempt = (async () => {
        let c = null;
        try {
          const { port, secret } = await launch();
          const sock = await connect(`ws://127.0.0.1:${port}/${secret}`);
          if (closed) {
            quietClose(sock);
            throw new Error("closed");
          }
          c = { sock, ready: false, dropped: false };
          conn = c;
          readLoop(c);
          // hello must come first; its reply makes the connection ready and emits "connected".
          await call(c, "hello", hello(), (rest) => {
            c.ready = true;
            pushEvent({ ev: "connected", hello: rest });
          });
          return c;
        } catch (e) {
          if (c) drop(c, "daemon refused the connection");
          throw fail("browser", "could not connect to daemon");
        } finally {
          if (connecting === attempt) connecting = null;
        }
      })();
      connecting = attempt;
    }
    return connecting;
  }

  async function open() {
    await ensureConnected();
  }

  async function request(op, args) {
    const c = await ensureConnected();
    if (conn !== c) throw lost(fail("browser", "connection to daemon lost"));
    return call(c, op, args);
  }

  // Fire-and-forget input. Never connects: with no ready connection it is dropped.
  function send(op, args) {
    const c = conn;
    if (!c || !c.ready) return;
    Promise.resolve()
      .then(() => c.sock.write(JSON.stringify({ op, ...(args || {}) })))
      .catch(() => drop(c, "connection to daemon lost"));
  }

  async function close() {
    const c = conn;
    closed = true;
    conn = null;
    connecting = null;
    if (c) {
      c.dropped = true;
      rejectAll(c, fail("browser", "client closed"));
      try {
        await c.sock.close();
      } catch (_) {}
    }
  }

  return { open, request, send, nextEvent, close };
}
