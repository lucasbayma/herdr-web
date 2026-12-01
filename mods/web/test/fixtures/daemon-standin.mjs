// Stands in for daemon/main.mjs (which only ever uses the real state dir): it starts the
// same way, hardenProcess() first, then answers each stdin line with its status.
// `--no-harden` skips the guard, for the control case.
import inspector from "node:inspector";
import { hardenProcess } from "../../daemon/harden.mjs";

if (!process.argv.includes("--no-harden")) {
  try {
    hardenProcess();
  } catch (e) {
    process.stderr.write(`${e.message}\n`);
    process.exit(1);
  }
}

const status = () => ({
  inspector: inspector.url() ?? null,
  envKeys: Object.keys(process.env).filter((k) => /^(NODE_|DYLD_)/i.test(k)),
  home: process.env.HOME ?? null,
  path: process.env.PATH ?? null,
  execArgv: process.execArgv,
});
process.stdin.setEncoding("utf8");
process.stdin.on("data", () => process.stdout.write(`${JSON.stringify(status())}\n`));
process.stdout.write("ready\n");
