// Keeps the Node inspector shut in the daemon. Node opens an unauthenticated inspector on
// SIGUSR1 (127.0.0.1:9229, its URL listed at /json/list), and `NODE_OPTIONS=--inspect…`
// opens one at startup. Whoever connects runs code in the daemon, and so drives the logged-in
// Chrome, past both the secret and the peer check.
import inspector from "node:inspector";

const NODE_ARGS = ["--disable-sigusr1"];
// NODE_* covers NODE_OPTIONS (and NODE_PATH etc.); DYLD_* would inject libraries into node.
const DROP = /^(NODE_|DYLD_)/i;

/** The launcher's env without NODE_* and DYLD_* variables. Returns a new object. */
export function daemonEnv(env) {
  return Object.fromEntries(Object.entries(env).filter(([k]) => !DROP.test(k)));
}

/** How start.mjs spawns the daemon entry: `node --disable-sigusr1 <entry>`, clean env. */
export function daemonCommand(entry, env = process.env) {
  return { file: process.execPath, args: [...NODE_ARGS, entry], env: daemonEnv(env) };
}

/**
 * Call first thing in the daemon. A SIGUSR1 listener stops Node from opening the
 * inspector even without --disable-sigusr1 (main.mjs run by hand). Throws when an
 * inspector is already open (--inspect in argv or env): the daemon must not run.
 */
export function hardenProcess() {
  process.on("SIGUSR1", () => {});
  if (inspector.url()) throw new Error("the Node inspector is open; refusing to run");
}
