// Wires the real Herdr APIs into the daemon client. Only imported by the view.
import { exec, appHome } from "herdr";
import { WebSocket } from "websocket";
import { createClient } from "./client.js";

function launchError(message) {
  const e = new Error(message);
  e.code = "browser";
  return e;
}

// Starts the daemon if needed; its last stdout line is {port, secret}. Never logged.
async function launch() {
  let res;
  try {
    res = await exec("node", [appHome() + "/mods/web/daemon/start.mjs"], { timeout: 20000 });
  } catch (_) {
    throw launchError("could not start daemon");
  }
  if (res.code !== 0) throw launchError("daemon failed to start");
  try {
    const info = JSON.parse(res.stdout.trim().split("\n").pop());
    return { port: info.port, secret: info.secret };
  } catch (_) {
    throw launchError("daemon printed no address");
  }
}

// cx: the view's init context; its timer stands in for setTimeout, which the shell lacks.
export function defaultClient(cx) {
  return createClient({
    launch,
    connect: (url) => WebSocket.connect(url),
    timer: { after: (ms, fn) => cx.timer.after(ms, () => fn()) },
    hello: () => ({ view: "panel" }),
  });
}
