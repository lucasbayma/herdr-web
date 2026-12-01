import { test } from "node:test";
import assert from "node:assert/strict";
import { daemonCommand, daemonEnv } from "../../daemon/harden.mjs";

test("daemonEnv drops NODE_* and DYLD_*, keeps the rest", () => {
  const env = {
    HOME: "/h", PATH: "/p", LANG: "pt_BR.UTF-8", XNODE_OPTIONS: "kept",
    NODE_OPTIONS: "--inspect", NODE_PATH: "/x", NODE_DEBUG: "net", node_options: "--inspect",
    DYLD_INSERT_LIBRARIES: "/tmp/evil.dylib", DYLD_LIBRARY_PATH: "/tmp",
  };
  assert.deepEqual(daemonEnv(env), { HOME: "/h", PATH: "/p", LANG: "pt_BR.UTF-8", XNODE_OPTIONS: "kept" });
  assert.equal(env.NODE_OPTIONS, "--inspect", "the input env is not changed");
});

test("daemonCommand runs the entry with --disable-sigusr1 and a clean env", () => {
  assert.deepEqual(daemonCommand("/m/main.mjs", { PATH: "/p", NODE_OPTIONS: "--inspect=127.0.0.1:0" }), {
    file: process.execPath,
    args: ["--disable-sigusr1", "/m/main.mjs"],
    env: { PATH: "/p" },
  });
});
