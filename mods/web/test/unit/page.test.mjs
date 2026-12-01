import test from "node:test";
import assert from "node:assert/strict";
import { openPage, READ_MS } from "../../daemon/page.mjs";

const memStore = () => ({ async write() { return "p"; }, async drop() {} });

// Answers the setup calls and never answers Input.*, like a Chrome that is busy.
function fakeBrowser() {
  const sent = [];
  return {
    sent,
    on: () => () => {},
    send(method, params, sessionId) {
      sent.push({ method, params, sessionId });
      if (method.startsWith("Input.")) return new Promise(() => {});
      if (method === "Target.createTarget") return Promise.resolve({ targetId: "T1" });
      if (method === "Target.attachToTarget") return Promise.resolve({ sessionId: "S1" });
      if (method === "Browser.getWindowForTarget") return Promise.resolve({ windowId: 1 });
      return Promise.resolve({});
    },
  };
}

async function open() {
  const fake = fakeBrowser();
  const page = await openPage(fake, { tab: "w1:t1", frames: memStore(), log() {} });
  return { fake, page };
}

test("input does not wait for Chrome's reply", async () => {
  const { fake, page } = await open();
  const t0 = Date.now();
  await page.input({ op: "wheel", tab: "w1:t1", x: 10, y: 10, dx: 0, dy: 100, modifiers: 0 });
  assert.ok(Date.now() - t0 < 50);
  assert.equal(fake.sent.at(-1).method, "Input.dispatchMouseEvent");
  assert.equal(fake.sent.at(-1).params.type, "mouseWheel");
  assert.equal(fake.sent.at(-1).sessionId, "S1");
});

test("input never sends NaN or Infinity to Chrome", async () => {
  const { fake, page } = await open();
  await page.input({ op: "wheel", x: NaN, y: Infinity, dx: "x", dy: undefined, modifiers: 0 });
  assert.deepEqual(
    { ...fake.sent.at(-1).params },
    { type: "mouseWheel", x: 0, y: 0, deltaX: 0, deltaY: 0, modifiers: 0 },
  );
  await page.input({ op: "mouse", type: "mouseMoved", x: -Infinity, y: 5 });
  const p = fake.sent.at(-1).params;
  assert.equal(p.x, 0);
  assert.equal(p.y, 5);
  assert.equal(p.button, "none");
});

test("key fills both virtual key codes and passes commands through", async () => {
  const { fake, page } = await open();
  await page.input({ op: "key", type: "rawKeyDown", key: "a", code: "KeyA", keyCode: 65, modifiers: 4, commands: ["selectAll"] });
  const p = fake.sent.at(-1).params;
  assert.equal(fake.sent.at(-1).method, "Input.dispatchKeyEvent");
  assert.equal(p.windowsVirtualKeyCode, 65);
  assert.equal(p.nativeVirtualKeyCode, 65);
  assert.deepEqual(p.commands, ["selectAll"]);
  await page.input({ op: "key", type: "keyDown", key: "a", commands: "selectAll" });
  assert.equal("commands" in fake.sent.at(-1).params, false);
});

test("text uses Input.insertText; an unknown op or a bad mouse type is bad_request", async () => {
  const { fake, page } = await open();
  await page.input({ op: "text", text: "ação" });
  assert.equal(fake.sent.at(-1).method, "Input.insertText");
  assert.deepEqual(fake.sent.at(-1).params, { text: "ação" });
  await assert.rejects(page.input({ op: "nope" }), { code: "bad_request" });
  await assert.rejects(page.input({ op: "mouse", type: "mouseTeleport" }), { code: "bad_request" });
});

test("navigate refuses anything but http(s) without calling Chrome", async () => {
  const { fake, page } = await open();
  const n = fake.sent.length;
  for (const url of ["file:///etc/hosts", "javascript:alert(1)", "about:blank", "not a url"]) {
    await assert.rejects(page.navigate(url), { code: "bad_request" });
  }
  assert.equal(fake.sent.length, n);
});

// fakeBrowser, plus the events it fires (fire(event, params, sessionId) reaches every listener)
// and methods that never answer (add them to `hang`).
function eventBrowser() {
  const fake = fakeBrowser();
  const listeners = new Map();
  const send = fake.send;
  fake.hang = new Set();
  fake.send = (method, params, sessionId) => {
    if (!fake.hang.has(method)) return send(method, params, sessionId);
    fake.sent.push({ method, params, sessionId });
    return new Promise(() => {});
  };
  fake.on = (event, fn) => {
    if (!listeners.has(event)) listeners.set(event, new Set());
    listeners.get(event).add(fn);
    return () => listeners.get(event).delete(fn);
  };
  fake.fire = (event, params, sessionId) => { for (const fn of listeners.get(event) ?? []) fn(params, sessionId); };
  return fake;
}

test("a page acks only its own screencast frames, on its own session", async () => {
  const fake = eventBrowser();
  const page = await openPage(fake, { tab: "t1", frames: memStore(), log() {} });
  const acks = () => fake.sent.filter((m) => m.method === "Page.screencastFrameAck");
  fake.fire("Page.screencastFrame", { sessionId: 7, data: "", metadata: {} }, "S-other-page");
  assert.deepEqual(acks(), [], "another page's frame is not this page's to ack");
  fake.fire("Page.screencastFrame", { sessionId: 8, data: "", metadata: {} }, "S1");
  assert.deepEqual(acks().map((m) => [m.params.sessionId, m.sessionId]), [[8, "S1"]]);
  await page.close();
});

test("navigate, back, forward and reload do not wait for Chrome's reply", async () => {
  const fake = eventBrowser();
  const page = await openPage(fake, { tab: "t1", frames: memStore(), log() {} });
  // A beforeunload dialog holds Page.navigate's reply until the person answers it.
  for (const m of ["Page.navigate", "Page.reload", "Page.getNavigationHistory", "Page.navigateToHistoryEntry"]) fake.hang.add(m);
  const quick = (p) => Promise.race([p.then(() => "resolved"), new Promise((r) => setTimeout(() => r("pending"), 200))]);
  assert.equal(await quick(page.navigate("https://x.test/next")), "resolved");
  assert.equal(await quick(page.back()), "resolved");
  assert.equal(await quick(page.forward()), "resolved");
  assert.equal(await quick(page.reload()), "resolved");
  assert.ok(fake.sent.some((m) => m.method === "Page.navigate" && m.params.url === "https://x.test/next"), "the navigation went out");
  assert.ok(fake.sent.some((m) => m.method === "Page.reload"), "the reload went out");
});

// eventBrowser, plus a user agent probe that answers (HeadlessChrome, as a headless Chrome says).
function uaBrowser() {
  const fake = eventBrowser();
  const send = fake.send;
  fake.send = (method, params, sessionId) => {
    if (method === "Runtime.evaluate" && params?.awaitPromise) {
      fake.sent.push({ method, params, sessionId });
      const he = { brands: [{ brand: "HeadlessChrome", version: "158" }], platform: "macOS", platformVersion: "15.0.0" };
      return Promise.resolve({ result: { value: { ua: "Mozilla/5.0 HeadlessChrome/158.0.0.0", he } } });
    }
    return send(method, params, sessionId);
  };
  return fake;
}
const settle = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r)); };
const AUTO = { autoAttach: true, waitForDebuggerOnStart: true, flatten: true };

test("a page auto-attaches its iframes and workers before its first load, and they get its own user agent override", async () => {
  const fake = uaBrowser();
  const page = await openPage(fake, { tab: "t1", frames: memStore(), log() {} });
  const at = (method, sid, pred = () => true) => fake.sent.findIndex((m) => m.method === method && m.sessionId === sid && pred(m.params));
  const own = fake.sent[at("Network.setUserAgentOverride", "S1")];
  assert.equal(own.params.userAgent, "Mozilla/5.0 Chrome/158.0.0.0");
  const watch = at("Target.setAutoAttach", "S1");
  assert.deepEqual(fake.sent[watch].params, AUTO);
  assert.ok(watch < at("Page.navigate", "S1", (p) => p.url === "about:blank"), "installed before the page's first load");
  fake.fire("Target.attachedToTarget", { sessionId: "C1", targetInfo: { type: "iframe", targetId: "F1" }, waitingForDebugger: true }, "S1");
  await settle();
  const toChild = fake.sent.filter((m) => m.sessionId === "C1");
  assert.deepEqual(toChild.map((m) => m.method), ["Network.setUserAgentOverride", "Target.setAutoAttach", "Runtime.runIfWaitingForDebugger"]);
  assert.deepEqual(toChild[0].params, own.params, "the page's own override object");
  await page.close();
});

test("a child page on the page's session is never taken for a login popup, and it runs once", async () => {
  const fake = uaBrowser();
  const page = await openPage(fake, { tab: "t1", frames: memStore(), log() {} });
  // Shaped like a login popup, but it comes on the page's session (a prerender, say): a child.
  const info = { type: "page", targetId: "TC", openerId: "T1", canAccessOpener: true, url: "https://x.test/" };
  fake.fire("Target.attachedToTarget", { sessionId: "C1", targetInfo: info, waitingForDebugger: true }, "S1");
  await settle();
  const toChild = fake.sent.filter((m) => m.sessionId === "C1").map((m) => m.method);
  assert.deepEqual(toChild, ["Network.setUserAgentOverride", "Target.setAutoAttach", "Runtime.runIfWaitingForDebugger"]);
  assert.equal(page.state().popup, false);
  await page.close();
});

test("a login popup auto-attaches its children while it is still paused, and they run", async () => {
  const fake = uaBrowser();
  const page = await openPage(fake, { tab: "t1", frames: memStore(), log() {} });
  const info = { type: "page", targetId: "TP", openerId: "T1", canAccessOpener: true, url: "https://x.test/login" };
  fake.fire("Target.attachedToTarget", { sessionId: "P1", targetInfo: info, waitingForDebugger: true }, undefined); // the router's
  await settle();
  assert.equal(page.state().popup, true);
  const toPopup = fake.sent.filter((m) => m.sessionId === "P1");
  const watch = toPopup.findIndex((m) => m.method === "Target.setAutoAttach");
  assert.deepEqual(toPopup[watch]?.params, AUTO);
  assert.ok(watch < toPopup.findIndex((m) => m.method === "Runtime.runIfWaitingForDebugger"), "installed before the popup runs");
  fake.fire("Target.attachedToTarget", { sessionId: "C1", targetInfo: { type: "iframe", targetId: "F1" }, waitingForDebugger: true }, "P1");
  await settle();
  assert.equal(fake.sent.filter((m) => m.sessionId === "C1").at(-1)?.method, "Runtime.runIfWaitingForDebugger");
  await page.close();
});

for (const [width, dpr] of [[700, 1.2], [368, 1.2], [800, 1.25], [500, 2], [901, 1.333]]) {
  test(`the screencast never limits below the surface: ${width} @ ${dpr}`, async () => {
    const { fake, page } = await open();
    await page.attach(() => {}, { width, height: 600, dpr });
    const start = fake.sent.filter((c) => c.method === "Page.startScreencast").at(-1).params;
    assert.ok(start.maxWidth >= Math.ceil(width * dpr) + 2, `maxWidth ${start.maxWidth}`);
    assert.ok(start.maxHeight >= Math.ceil(600 * dpr) + 2, `maxHeight ${start.maxHeight}`);
    assert.equal(start.quality, 80);
  });
}

// eventBrowser with a target and a session of its own per tab, and a fault `fail(method, sessionId)`
// can inject: a matching call rejects.
function tabsBrowser(fail = () => false) {
  const fake = eventBrowser();
  const send = fake.send;
  let n = 0;
  fake.send = (method, params, sessionId) => {
    if (method === "Target.createTarget") {
      fake.sent.push({ method, params, sessionId });
      return Promise.resolve({ targetId: params?.background ? "PARK" : `T${++n}` });
    }
    if (method === "Target.attachToTarget") {
      fake.sent.push({ method, params, sessionId });
      if (fail(method, sessionId)) return Promise.reject(new Error("injected"));
      return Promise.resolve({ sessionId: params.targetId.replace("T", "S") });
    }
    if (fail(method, sessionId)) {
      fake.sent.push({ method, params, sessionId });
      return Promise.reject(new Error("injected"));
    }
    return send(method, params, sessionId);
  };
  return fake;
}

// Chrome puts a new tab in front. When opening it fails and it is closed, Chrome activates a
// neighbour, which may be a hidden page: the tab in front goes back to the shown page, or to the
// parking tab when none is shown.
let failing = false;
for (const [what, fail] of [
  ["attach", (m) => m === "Target.attachToTarget" && failing],
  ["setup", (m, sid) => m === "Page.enable" && sid === "S2"],
]) {
  for (const shown of [true, false]) {
    test(`a page that fails at ${what} gives the front back to ${shown ? "the shown page" : "the parking tab"}`, async () => {
      failing = false;
      const fake = tabsBrowser(fail);
      const a = await openPage(fake, { tab: "A", frames: memStore(), log() {} });
      if (shown) await a.attach(() => {}, { width: 800, height: 600, dpr: 1 });
      failing = true;
      await assert.rejects(openPage(fake, { tab: "B", frames: memStore(), log() {} }), /injected/);
      const closed = fake.sent.findLastIndex((m) => m.method === "Target.closeTarget" && m.params.targetId === "T2");
      const front = fake.sent.findLastIndex((m) => m.method === "Target.activateTarget");
      assert.ok(closed >= 0, "the failed tab is closed");
      assert.ok(front > closed, "the front is put back after the failed tab closed");
      assert.equal(fake.sent[front].params.targetId, shown ? "T1" : "PARK");
      await a.close();
    });
  }
}

test("a page that fails because Chrome died does not touch the front, and logs no tab order trouble", async () => {
  const fake = tabsBrowser((m, sid) => m === "Page.enable" && sid === "S2");
  const logs = [];
  const a = await openPage(fake, { tab: "A", frames: memStore(), log: (m) => logs.push(m) });
  await a.attach(() => {}, { width: 800, height: 600, dpr: 1 });
  const n = fake.sent.length;
  const send = fake.send;
  fake.send = (method, params, sessionId) => {
    if (method === "Page.enable" && sessionId === "S2") fake.dead = true; // Chrome exits during setup
    return send(method, params, sessionId);
  };
  await assert.rejects(openPage(fake, { tab: "B", frames: memStore(), log: (m) => logs.push(m) }), /injected/);
  assert.deepEqual(fake.sent.slice(n).filter((m) => m.method === "Target.activateTarget"), []);
  assert.deepEqual(logs.filter((l) => l.startsWith("tab order")), []);
});

// A JPEG header with a SOF0 marker: enough for imageDims to read its pixel size.
function jpeg(w, h, salt = 0) {
  const b = Buffer.alloc(24);
  b.set([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08]);
  b.writeUInt16BE(h, 7);
  b.writeUInt16BE(w, 9);
  b.writeUInt32BE(salt, 16);
  return b.toString("base64");
}
const cast = (fake, sid, w, h, salt) => fake.fire("Page.screencastFrame", { sessionId: salt, data: jpeg(w, h, salt), metadata: { deviceWidth: w, deviceHeight: h } }, sid);

test("a late cast from the previous session never reaches a new attach before a sized one does", async () => {
  const fake = tabsBrowser();
  const page = await openPage(fake, { tab: "A", frames: memStore(), log() {} });
  page.setFocus(true); // every cast goes out at once
  const VP = { width: 800, height: 600, dpr: 1 };
  const first = [];
  await page.attach((e) => first.push(e), VP);
  cast(fake, "S1", 800, 600, 1);
  await settle();
  assert.equal(first.filter((e) => e.ev === "frame").length, 1, "the first session's sized cast");
  await page.detach();
  // The next attach is held in Chrome's tab activation while a cast of the old session comes in.
  let release;
  const held = new Promise((r) => { release = r; });
  const send = fake.send;
  fake.send = (method, params, sessionId) => (method === "Target.activateTarget" ? (fake.sent.push({ method, params, sessionId }), held) : send(method, params, sessionId));
  const got = [];
  const attached = page.attach((e) => got.push(e), VP);
  await settle();
  cast(fake, "S1", 401, 600, 2); // stale: a tab back from the background, before its resize
  await settle();
  release({});
  await attached;
  cast(fake, "S1", 800, 600, 3);
  await settle();
  assert.deepEqual(got.filter((e) => e.ev === "frame").map((e) => e.w), [800]);
  await page.close();
});

// A PNG header: enough for imageDims.
function png(w, h) {
  const b = Buffer.alloc(32);
  b.set([0x89, 0x50, 0x4e, 0x47]);
  b.writeUInt32BE(w, 16);
  b.writeUInt32BE(h, 20);
  return b.toString("base64");
}

// No cast ever fits (the viewer's dpr is not Chrome's): the 400 ms fallback re-sends the override
// and then takes a still. If the page is detached and attached again while that override is in
// flight, the old fallback's still must never reach the new viewer.
test("a fallback still started before a detach never reaches the next attach", async () => {
  const fake = tabsBrowser();
  const send = fake.send;
  let overrides = 0;
  let release;
  const held = new Promise((r) => { release = r; });
  fake.send = (method, params, sessionId) => {
    if (method === "Emulation.setDeviceMetricsOverride" && ++overrides === 2) { // the fallback's own
      fake.sent.push({ method, params, sessionId });
      return held;
    }
    if (method === "Page.captureScreenshot") {
      fake.sent.push({ method, params, sessionId });
      return Promise.resolve({ data: png(800, 600) });
    }
    return send(method, params, sessionId);
  };
  const page = await openPage(fake, { tab: "A", frames: memStore(), log() {} });
  const VP = { width: 800, height: 600, dpr: 2 };
  await page.attach(() => {}, VP);
  cast(fake, "S1", 800, 600, 1); // 400 CSS px at dpr 2: dropped
  await new Promise((r) => setTimeout(r, 450)); // the size timer has fired: its override is held
  assert.equal(overrides, 2, "the fallback re-sent the override");
  await page.detach();
  const got = [];
  await page.attach((e) => got.push(e), VP);
  const captures = () => fake.sent.filter((m) => m.method === "Page.captureScreenshot").length;
  const before = captures();
  release({});
  await settle();
  assert.equal(captures(), before, "no still for the old session");
  assert.deepEqual(got.filter((e) => e.ev === "frame"), []);
  await page.close();
});

// Opening another page puts its tab in front for a moment. When the shown page is activated again,
// Chrome sizes its surface from the window (casts of 403x602 px for an 800x600 viewport, for good):
// the page checks casts again, and sends its override and starts its screencast over.
test("a page opened while another is shown: the shown one drops stale casts and sizes itself again", async () => {
  const fake = tabsBrowser();
  const a = await openPage(fake, { tab: "A", frames: memStore(), log() {} });
  a.setFocus(true);
  const got = [];
  await a.attach((e) => got.push(e), { width: 800, height: 600, dpr: 1 });
  cast(fake, "S1", 800, 600, 1);
  const on = (method, sid, from) => fake.sent.slice(from).filter((m) => m.method === method && m.sessionId === sid).length;
  const n = fake.sent.length;
  const b = await openPage(fake, { tab: "B", frames: memStore(), log() {} });
  await settle();
  assert.equal(on("Emulation.setDeviceMetricsOverride", "S1", n), 1, "A's override went out again");
  assert.equal(on("Page.startScreencast", "S1", n), 1, "A's screencast started over");
  cast(fake, "S1", 403, 602, 2);
  cast(fake, "S1", 800, 600, 3);
  await settle();
  assert.deepEqual(got.filter((e) => e.ev === "frame").map((e) => `${e.w}x${e.h}`), ["800x600", "800x600"]);
  await b.close();
  await a.close();
});

test("a page opened while another is hidden leaves the hidden one alone", async () => {
  const fake = tabsBrowser();
  const a = await openPage(fake, { tab: "A", frames: memStore(), log() {} });
  await a.attach(() => {}, { width: 800, height: 600, dpr: 1 });
  await a.detach();
  const n = fake.sent.length;
  const b = await openPage(fake, { tab: "B", frames: memStore(), log() {} });
  await settle();
  assert.deepEqual(fake.sent.slice(n).filter((m) => m.sessionId === "S1").map((m) => m.method), []);
  await b.close();
  await a.close();
});

// Headless Chrome may refuse WebAuthn.enable: the surface opens anyway, and the daemon says so once,
// not once per page or popup (the daemon hands every page one log).
test("a WebAuthn.enable failure is logged once per daemon, and every surface still opens", async () => {
  const fake = tabsBrowser((m) => m === "WebAuthn.enable");
  const logs = [];
  const log = (m) => logs.push(m);
  const a = await openPage(fake, { tab: "A", frames: memStore(), log });
  const b = await openPage(fake, { tab: "B", frames: memStore(), log });
  const info = { type: "page", targetId: "TP", openerId: "T1", canAccessOpener: true, url: "https://x.test/login" };
  fake.fire("Target.attachedToTarget", { sessionId: "P1", targetInfo: info, waitingForDebugger: true }, undefined);
  await settle();
  assert.equal(a.state().popup, true, "the popup opened");
  assert.equal(fake.sent.filter((m) => m.method === "WebAuthn.enable").length, 3, "asked on every surface");
  assert.deepEqual(logs.filter((l) => l.startsWith("passkey sheet")), ["passkey sheet: injected"]);
  const other = [];
  await openPage(tabsBrowser((m) => m === "WebAuthn.enable"), { tab: "C", frames: memStore(), log: (m) => other.push(m) });
  assert.deepEqual(other.filter((l) => l.startsWith("passkey sheet")), ["passkey sheet: injected"], "another daemon's log says it too");
  await a.close();
  await b.close();
});

// The site may raise a JS dialog as its login popup closes: the page then answers no read until the
// dialog is answered, which comes in a later op of the same connection. closePopup is an op.
test("closing a login popup waits at most READ_MS for the page's reads", async () => {
  const fake = uaBrowser();
  const page = await openPage(fake, { tab: "t1", frames: memStore(), log() {} });
  await page.attach(() => {}, { width: 800, height: 600, dpr: 1 });
  const info = { type: "page", targetId: "TP", openerId: "T1", canAccessOpener: true, url: "https://x.test/login" };
  fake.fire("Target.attachedToTarget", { sessionId: "P1", targetInfo: info, waitingForDebugger: true }, undefined);
  await settle();
  assert.equal(page.state().popup, true);
  fake.hang.add("Runtime.evaluate").add("Page.getNavigationHistory");
  const t0 = Date.now();
  const r = await Promise.race([page.closePopup().then(() => "closed"), new Promise((res) => setTimeout(() => res("waiting"), READ_MS + 1000))]);
  assert.equal(r, "closed", `closePopup after ${Date.now() - t0} ms`);
  assert.equal(page.state().popup, false);
  await page.close();
});
