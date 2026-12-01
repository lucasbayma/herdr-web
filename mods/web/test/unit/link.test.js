import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

// link.js imports `herdr`, which only exists inside Herdr: resolve it to the stand-in.
const FAKE = new URL("../helpers/fake-herdr.mjs", import.meta.url).href;
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "herdr") return { url: FAKE, shortCircuit: true };
    return next(specifier, context);
  },
});
const { handleLink } = await import("../../link.js");

const LAYOUT = { id: "root", children: [{ id: "panel", hidden: true, children: [{ id: "panel-body", active: "files", children: [{ id: "files" }, { id: "web" }] }] }] };

function herdr({ config = '{"exclude":["meet.google.com"]}', root = LAYOUT, runFails = false } = {}) {
  const h = { shared: [], runs: [], reads: [] };
  globalThis.fakeHerdr = {
    appHome: () => "/home/x/.config/herdr-app",
    readTextFile: async (path) => {
      h.reads.push(path);
      if (config instanceof Error) throw config;
      return config;
    },
    setShared: (key, value) => { h.shared.push([key, value]); },
    run: (name, args) => {
      if (runFails) throw new Error("no such node");
      h.runs.push([name, args]);
    },
    layout: () => root,
  };
  return h;
}

const click = (url, source = {}) => ({ link: { kind: "url", raw: url, url }, source: { terminal: "t7", machine: null, cwd: "/", pane: "p1", tab: "tab-1", space: "s1", ...source } });

test("an http link: web.nav for the clicked tab, the web panel shown, handled", async () => {
  const h = herdr();
  const before = Date.now();
  assert.equal(await handleLink(click("https://claude.ai/x")), "handled");
  assert.deepEqual(h.reads, ["/home/x/.config/herdr-app/mods/web/config.json"]);
  assert.equal(h.shared.length, 1);
  const [key, nav] = h.shared[0];
  assert.equal(key, "web.nav");
  assert.equal(nav.tab, "tab-1");
  assert.equal(nav.url, "https://claude.ai/x");
  assert.ok(nav.seq >= before && nav.seq <= Date.now());
  assert.deepEqual(h.runs, [["layout.select", { stack: "panel-body", child: "web" }], ["layout.show", { id: "panel" }]]);
});

test("an excluded link passes and touches nothing", async () => {
  const h = herdr();
  assert.equal(await handleLink(click("https://meet.google.com/abc")), "pass");
  assert.deepEqual(h.shared, []);
  assert.deepEqual(h.runs, []);
});

test("config.json missing, invalid or unreadable: the default exclusions", async () => {
  for (const config of [null, "{", new Error("EACCES")]) {
    const h = herdr({ config });
    assert.equal(await handleLink(click("https://zoom.us/j/1")), "pass");
    assert.equal(await handleLink(click("https://example.com/")), "handled");
    assert.equal(h.shared.length, 1);
  }
});

test("no web block in the layout, a remote machine's localhost, or a file link: pass", async () => {
  let h = herdr({ root: { id: "root", children: [] } });
  assert.equal(await handleLink(click("https://example.com/")), "pass");
  h = herdr();
  assert.equal(await handleLink(click("http://localhost:3000/", { machine: "dev-vm" })), "pass");
  assert.equal(await handleLink(click("http://localhost:3000/")), "handled");
  assert.equal(await handleLink({ link: { kind: "file", raw: "a.txt", path: "/a.txt" }, source: click("x").source }), "pass");
  assert.equal(h.shared.length, 1);
});

test("a thrown error passes", async () => {
  herdr({ runFails: true });
  assert.equal(await handleLink(click("https://example.com/")), "pass");
  globalThis.fakeHerdr.layout = () => { throw new Error("no layout"); };
  assert.equal(await handleLink(click("https://example.com/")), "pass");
});
