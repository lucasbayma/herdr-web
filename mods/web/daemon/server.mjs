// The daemon's WebSocket server on 127.0.0.1 (OS-assigned port). A connection is accepted only
// when its path is `/<secret>` and its peer is the process `await expectedPid()` running
// `allowExe` (the reader's handshake: 401 wrong path, 403 wrong peer; the path is never logged).
// Protocol: JSON text frames `{id?, op, ...}` → `{id, ok, ...}` (only when `id` is given).
import { WebSocketServer } from "ws";
import { secretMatches } from "./auth.mjs";
import { WebError } from "./errors.mjs";
import { clampViewport } from "./page.mjs";

export const MAX_REQUEST_BYTES = 262144;
const CLOSE_REPLACED = 4000;

const bad = (message) => new WebError("bad_request", message);
const isNum = (v) => typeof v === "number" && Number.isFinite(v);

const tab = (r) => {
  if (typeof r.tab !== "string" || r.tab.length < 1 || r.tab.length > 256) throw bad("tab must be a string of 1 to 256 characters");
  return r.tab;
};
const num = (r, k) => {
  if (!isNum(r[k])) throw bad(`${k} must be a finite number`);
  return r[k];
};
const str = (r, k) => {
  if (typeof r[k] !== "string") throw bad(`${k} must be a string`);
  return r[k];
};
const oneOf = (r, k, values) => {
  if (!values.includes(r[k])) throw bad(`${k} must be one of ${values.join(", ")}`);
  return r[k];
};
const optStr = (r, k) => {
  if (r[k] === undefined || r[k] === null) return undefined;
  return str(r, k);
};
const webUrl = (v) => {
  if (typeof v !== "string") throw bad("url must be a string");
  let u;
  try { u = new URL(v); } catch { throw bad("invalid url"); }
  if (u.protocol !== "http:" && u.protocol !== "https:") throw bad("only http and https URLs are allowed");
  return v;
};
const modifiers = (r) => (r.modifiers === undefined ? 0 : num(r, "modifiers"));

// Each validator returns the clean request that reaches `pages` (only known fields).
const VALIDATE = {
  hello: (r) => ({ view: str(r, "view") }),
  profile: (r) => ({ dir: str(r, "dir") }),
  refresh: () => ({}),
  show: (r) => {
    const out = { tab: tab(r), ...clampViewport({ width: num(r, "width"), height: num(r, "height"), dpr: num(r, "dpr") }) };
    if (r.url !== undefined && r.url !== null && r.url !== "") out.url = webUrl(r.url);
    if (r.nav !== undefined && r.nav !== null) {
      if (typeof r.nav !== "boolean") throw bad("nav must be a boolean");
      if (r.nav && !out.url) throw bad("nav needs a url");
      if (r.nav) out.nav = true;
    }
    return out;
  },
  hide: () => ({}),
  focus: (r) => {
    if (typeof r.on !== "boolean") throw bad("on must be a boolean");
    return { on: r.on };
  },
  nav: (r) => ({ tab: tab(r), url: webUrl(r.url) }),
  back: (r) => ({ tab: tab(r) }),
  forward: (r) => ({ tab: tab(r) }),
  reload: (r) => ({ tab: tab(r) }),
  forget: (r) => ({ tab: tab(r) }),
  mouse: (r) => ({
    tab: tab(r),
    type: oneOf(r, "type", ["mousePressed", "mouseReleased", "mouseMoved"]),
    x: num(r, "x"),
    y: num(r, "y"),
    button: oneOf(r, "button", ["none", "left", "middle", "right"]),
    buttons: r.buttons === undefined ? 0 : num(r, "buttons"),
    clickCount: r.clickCount === undefined ? 0 : num(r, "clickCount"),
    modifiers: modifiers(r),
  }),
  wheel: (r) => ({ tab: tab(r), x: num(r, "x"), y: num(r, "y"), dx: num(r, "dx"), dy: num(r, "dy"), modifiers: modifiers(r) }),
  key: (r) => {
    const out = {
      tab: tab(r),
      type: oneOf(r, "type", ["keyDown", "rawKeyDown", "keyUp"]),
      key: str(r, "key"),
      code: str(r, "code"),
      keyCode: num(r, "keyCode"),
      modifiers: modifiers(r),
    };
    const text = optStr(r, "text");
    const unmodifiedText = optStr(r, "unmodifiedText");
    if (text !== undefined) out.text = text;
    if (unmodifiedText !== undefined) out.unmodifiedText = unmodifiedText;
    if (r.commands !== undefined && r.commands !== null) {
      if (!Array.isArray(r.commands) || r.commands.some((c) => typeof c !== "string")) throw bad("commands must be an array of strings");
      out.commands = r.commands;
    }
    return out;
  },
  text: (r) => ({ tab: tab(r), text: str(r, "text") }),
  copy: (r) => ({ tab: tab(r) }),
  dialog: (r) => {
    if (typeof r.accept !== "boolean") throw bad("accept must be a boolean");
    const out = { tab: tab(r), accept: r.accept };
    const text = optStr(r, "text");
    if (text !== undefined) out.text = text;
    return out;
  },
  select: (r) => ({ tab: tab(r), token: str(r, "token"), index: num(r, "index") }),
  files: (r) => {
    if (!Array.isArray(r.paths) || r.paths.some((p) => typeof p !== "string")) throw bad("paths must be an array of strings");
    return { tab: tab(r), token: str(r, "token"), paths: r.paths };
  },
  closePopup: (r) => ({ tab: tab(r) }),
};
const INPUT_OPS = new Set(["mouse", "wheel", "key", "text"]);

/** createServer(...) → {port, close()}. `pages` and `browserCtl` are the daemon's page registry and Chrome control. */
export async function createServer({ secret, allowExe, findPeerExe, expectedPid, pages, browserCtl, idleMs, onIdle, log = () => {} }) {
  if (typeof secret !== "string" || secret === "") throw new TypeError("createServer: secret is required");
  if (typeof allowExe !== "string" || allowExe === "") throw new TypeError("createServer: allowExe is required");
  if (typeof expectedPid !== "function") throw new TypeError("createServer: expectedPid is required");

  const conns = new Map(); // ws -> conn
  let port = 0;
  let idleTimer = null;
  let closed = false;
  const armIdle = () => {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      if (conns.size === 0 && !closed) onIdle?.();
    }, idleMs);
  };

  // Never logs the request path: it carries the secret.
  async function verify(req) {
    if (!secretMatches(req.url, secret)) {
      log("refused a connection: wrong path");
      return 401;
    }
    const exe = await findPeerExe(req.socket.remotePort, { ownPid: process.pid, serverPort: port, expectedPid });
    if (exe !== allowExe) {
      log(`refused a connection: peer ${exe ?? "not the expected process"}`);
      return 403;
    }
    return 0;
  }

  const wss = new WebSocketServer({
    host: "127.0.0.1",
    port: 0,
    maxPayload: MAX_REQUEST_BYTES,
    clientTracking: false,
    verifyClient: (info, cb) => {
      verify(info.req).then((s) => (s === 0 ? cb(true) : cb(false, s)), () => cb(false, 403));
    },
  });
  await new Promise((resolve, reject) => {
    wss.once("listening", resolve);
    wss.once("error", reject);
  });
  port = wss.address().port;
  wss.on("error", (e) => log(`server error: ${e.message}`));

  // Pages' own errors keep their code; anything else is a generic `browser` error (no stack, no paths).
  function errorBody(e) {
    if (e instanceof WebError) return { code: e.code, message: e.message };
    log(`unexpected error: ${e?.name ?? "Error"}`);
    return { code: "browser", message: "the browser failed" };
  }

  // Detaches a connection from the registry. Safe to call twice.
  async function release(conn) {
    if (conn.released) return;
    conn.released = true;
    conn.ready = false;
    pages.removeListener(conn.emit);
    try { await pages.release(conn); } catch (e) { log(`release failed: ${e?.name ?? "Error"}`); }
  }

  async function dispatch(conn, req) {
    if (conn.released) throw new WebError("not_ready", "this connection was closed");
    if (req.op !== "hello" && !conn.ready) throw new WebError("not_ready", "send hello first");
    const validate = Object.hasOwn(VALIDATE, req.op) ? VALIDATE[req.op] : null;
    if (!validate) throw bad("unknown op");
    const clean = validate(req);
    if (req.op === "hello") {
      for (const other of conns.values()) {
        if (other !== conn && other.view === clean.view) {
          await release(other);
          other.ws.close(CLOSE_REPLACED, "replaced");
        }
      }
      conn.view = clean.view;
      conn.ready = true;
      pages.addListener(conn.emit);
      const { profiles, lastUsed } = await browserCtl.profiles();
      return { profiles, lastUsed, profile: browserCtl.profile ?? null };
    }
    switch (req.op) {
      case "profile": return browserCtl.setProfile(clean.dir);
      case "refresh": return browserCtl.refresh();
      case "show": return pages.show(conn, clean);
      case "hide": return pages.hide(conn);
      case "focus": return pages.focus(conn, clean.on);
      default:
        if (INPUT_OPS.has(req.op)) return pages.input(conn, { op: req.op, ...clean });
        return pages[req.op](clean);
    }
  }

  wss.on("connection", (ws) => {
    const conn = {
      ws,
      view: null,
      ready: false,
      released: false,
      emit: (msg) => { if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg)); },
    };
    conns.set(ws, conn);
    clearTimeout(idleTimer);
    let chain = Promise.resolve(); // every op of one connection runs in arrival order
    ws.on("error", () => {});
    ws.on("close", () => {
      conns.delete(ws);
      chain = chain.then(() => release(conn));
      if (conns.size === 0 && !closed) armIdle();
    });
    ws.on("message", (data, isBinary) => {
      let req;
      try {
        if (isBinary) throw new Error("binary");
        req = JSON.parse(data.toString("utf8"));
        if (!req || typeof req !== "object" || Array.isArray(req)) throw new Error("shape");
      } catch {
        return;
      }
      const id = Number.isInteger(req.id) ? req.id : null;
      if (typeof req.op !== "string") {
        if (id !== null) conn.emit({ id, ok: false, error: { code: "bad_request", message: "a request needs a string op" } });
        return;
      }
      const run = async () => {
        try {
          const result = await dispatch(conn, req);
          if (id !== null) conn.emit({ ...result, id, ok: true });
        } catch (e) {
          if (id !== null) conn.emit({ id, ok: false, error: errorBody(e) });
          else if (!(e instanceof WebError)) log("an op without an id failed");
        }
      };
      chain = chain.then(run);
    });
  });

  armIdle();
  return {
    port,
    async close() {
      closed = true;
      clearTimeout(idleTimer);
      for (const ws of conns.keys()) ws.terminate();
      await new Promise((resolve) => wss.close(() => resolve()));
    },
  };
}
