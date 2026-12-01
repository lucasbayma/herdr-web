// Runs createServer in its own process, so the test process is a real peer with a different pid.
// Config comes as one JSON line on stdin (never argv). Events go to stdout as JSON lines:
// `listening`, `idle`, and one `call` per call that reaches the fake `pages` or `browserCtl`.
import { createServer } from "../../daemon/server.mjs";
import { findPeerExe } from "../../daemon/auth.mjs";
import { WebError } from "../../daemon/errors.mjs";

const emit = (o) => process.stdout.write(`${JSON.stringify(o)}\n`);

const config = await new Promise((resolve) => {
  let buf = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", function onData(d) {
    buf += d;
    const nl = buf.indexOf("\n");
    if (nl === -1) return;
    process.stdin.off("data", onData);
    resolve(JSON.parse(buf.slice(0, nl)));
  });
});
const { secret, allowExe, idleMs, peerPid } = config;
// The expected peer is the test process (our parent), unless the test asks for another pid.
const expectedPid = async () => (peerPid === "other" ? 999999 : process.ppid);

// Connections get numbered in the order the fake sees them, so the test can tell them apart.
const ids = new Map();
const connId = (conn) => {
  if (!ids.has(conn)) ids.set(conn, ids.size + 1);
  return ids.get(conn);
};
const call = (name, conn, req) => emit({ event: "call", name, conn: conn ? connId(conn) : undefined, req });

const pages = new Proxy({}, {
  get: (_t, name) => {
    if (name === "addListener" || name === "removeListener") return (fn) => emit({ event: "call", name, hasEmit: typeof fn === "function" });
    if (name === "release") return async (conn) => call("release", conn);
    if (name === "show" || name === "hide" || name === "focus" || name === "input") {
      return async (conn, req) => {
        call(name, conn, req);
        if (name === "show") return { url: "", title: "", loading: false, canBack: false, canForward: false, maxY: 0, popup: false };
        return {};
      };
    }
    return async (req) => {
      call(name, null, req);
      if (req?.url?.includes("slow")) {
        await new Promise((r) => setTimeout(r, 100));
        emit({ event: "call", name: "done", req });
      }
      if (req?.url?.includes("boom")) throw new Error("secret stack /tmp/leak");
      if (req?.url?.includes("denied")) throw new WebError("browser", "chrome said no");
      return name === "copy" ? { text: "x" } : {};
    };
  },
});
const browserCtl = {
  profile: "Default",
  async profiles() { return { profiles: [{ dir: "Default", name: "Pessoa" }], lastUsed: "Default" }; },
  async setProfile(dir) { emit({ event: "call", name: "setProfile", req: dir }); return { restarted: false }; },
  async refresh() { emit({ event: "call", name: "refresh" }); return { copied: false }; },
};

const server = await createServer({
  secret, allowExe, findPeerExe, expectedPid, pages, browserCtl, idleMs, onIdle: () => emit({ event: "idle" }), log: (m) => emit({ event: "log", m }),
});
emit({ event: "listening", port: server.port });
process.stdin.on("end", async () => {
  await server.close();
  process.exit(0);
});
