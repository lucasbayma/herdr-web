import test from "node:test";
import assert from "node:assert/strict";
import { childTargets } from "../../daemon/children.mjs";

const AUTO = { autoAttach: true, waitForDebuggerOnStart: true, flatten: true };
const UA = { userAgent: "Mozilla/5.0 Chrome/158", userAgentMetadata: { brands: [{ brand: "Google Chrome", version: "158" }] } };
const child = (sessionId, type = "iframe") => ({
  sessionId, targetInfo: { type, targetId: `F-${sessionId}`, url: "https://x.test/frame?token=abc" }, waitingForDebugger: true,
});
// Lets every pending promise chain run to its end.
const settle = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r)); };

// Records what is sent; `fail(method, sessionId)` rejects a call, `hang(method, sessionId)` never answers it.
function fakeBrowser({ fail = () => false, hang = () => false } = {}) {
  const sent = [];
  const listeners = new Map();
  return {
    sent,
    on(event, fn) {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event).add(fn);
      return () => listeners.get(event).delete(fn);
    },
    send(method, params, sessionId) {
      sent.push({ method, params, sessionId });
      if (hang(method, sessionId)) return new Promise(() => {});
      if (fail(method, sessionId)) return Promise.reject(new Error(`${method}: Session with given id not found.`));
      return Promise.resolve({});
    },
    fire(event, params, sessionId) { for (const fn of listeners.get(event) ?? []) fn(params, sessionId); },
    to(sessionId) { return sent.filter((m) => m.sessionId === sessionId); },
  };
}

test("a surface's child gets the user agent override and the same auto-attach, then runs", async () => {
  const b = fakeBrowser();
  const logs = [];
  const kids = childTargets(b, { override: () => UA, log: (m) => logs.push(m) });
  await kids.watch("S1");
  assert.deepEqual(b.sent, [{ method: "Target.setAutoAttach", params: AUTO, sessionId: "S1" }]);
  b.fire("Target.attachedToTarget", child("C1"), "S1");
  await settle();
  assert.deepEqual(b.to("C1"), [
    { method: "Network.setUserAgentOverride", params: UA, sessionId: "C1" },
    { method: "Target.setAutoAttach", params: AUTO, sessionId: "C1" },
    { method: "Runtime.runIfWaitingForDebugger", params: undefined, sessionId: "C1" },
  ]);
  assert.deepEqual(logs, []);
});

test("without an override (the probe failed) a child still gets the auto-attach and runs", async () => {
  const b = fakeBrowser();
  const kids = childTargets(b, { override: () => null, log: () => {} });
  await kids.watch("S1");
  b.fire("Target.attachedToTarget", child("C1", "worker"), "S1");
  await settle();
  assert.deepEqual(b.to("C1").map((m) => m.method), ["Target.setAutoAttach", "Runtime.runIfWaitingForDebugger"]);
});

test("a child whose override and auto-attach fail still runs, and one log line says why, without its address", async () => {
  const b = fakeBrowser({ fail: (m, s) => s === "C1" && m !== "Runtime.runIfWaitingForDebugger" });
  const logs = [];
  const kids = childTargets(b, { override: () => UA, log: (m) => logs.push(m) });
  await kids.watch("S1");
  b.fire("Target.attachedToTarget", child("C1"), "S1");
  await settle();
  assert.equal(b.to("C1").at(-1).method, "Runtime.runIfWaitingForDebugger");
  assert.deepEqual(logs, [
    "child iframe: Network.setUserAgentOverride: Session with given id not found.; Target.setAutoAttach: Session with given id not found.",
  ]);
  assert.doesNotMatch(logs.join(), /x\.test|token/);
});

test("a setup call Chrome never answers does not hold the child: it runs after the step limit", async () => {
  const b = fakeBrowser({ hang: (m, s) => s === "C1" && m === "Network.setUserAgentOverride" });
  const logs = [];
  const kids = childTargets(b, { override: () => UA, log: (m) => logs.push(m), stepMs: 20 });
  await kids.watch("S1");
  b.fire("Target.attachedToTarget", child("C1"), "S1");
  await settle();
  assert.ok(!b.to("C1").some((m) => m.method === "Runtime.runIfWaitingForDebugger"), "it waits for the override first");
  await new Promise((r) => setTimeout(r, 60));
  await settle();
  assert.deepEqual(b.to("C1").map((m) => m.method), ["Network.setUserAgentOverride", "Target.setAutoAttach", "Runtime.runIfWaitingForDebugger"]);
  assert.deepEqual(logs, ["child iframe: Network.setUserAgentOverride: no answer within 20ms"]);
});

test("a child's own children are handled at any depth; children of other sessions and new windows are not", async () => {
  const b = fakeBrowser();
  const kids = childTargets(b, { override: () => UA, log: () => {} });
  await kids.watch("S1");
  b.fire("Target.attachedToTarget", child("C1"), "S1");
  await settle();
  b.fire("Target.attachedToTarget", child("C2"), "C1");
  await settle();
  b.fire("Target.attachedToTarget", child("C3", "worker"), "C2");
  await settle();
  for (const s of ["C2", "C3"]) assert.equal(b.to(s).at(-1)?.method, "Runtime.runIfWaitingForDebugger", s);
  b.fire("Target.attachedToTarget", child("X1"), "S-another-page");
  b.fire("Target.attachedToTarget", child("X2", "page"), undefined); // a new window, on the browser session: the router's
  await settle();
  assert.deepEqual([...b.to("X1"), ...b.to("X2")], []);
});

test("a detached session is forgotten with its children", async () => {
  const b = fakeBrowser();
  const kids = childTargets(b, { override: () => UA, log: () => {} });
  await kids.watch("S1");
  b.fire("Target.attachedToTarget", child("C1"), "S1");
  await settle();
  b.fire("Target.attachedToTarget", child("C2"), "C1");
  await settle();
  b.fire("Target.detachedFromTarget", { sessionId: "C1", targetId: "F-C1" }, "S1");
  b.fire("Target.attachedToTarget", child("C3"), "C1");
  b.fire("Target.attachedToTarget", child("C4"), "C2");
  b.fire("Target.attachedToTarget", child("C5"), "S1"); // the surface is still watched
  await settle();
  assert.deepEqual([...b.to("C3"), ...b.to("C4")], []);
  assert.equal(b.to("C5").at(-1)?.method, "Runtime.runIfWaitingForDebugger");
});

test("a child that goes away during its setup is still resumed, and its failure is not logged", async () => {
  const b = fakeBrowser({ fail: (_m, s) => s === "C1" });
  const logs = [];
  const kids = childTargets(b, { override: () => UA, log: (m) => logs.push(m) });
  await kids.watch("S1");
  b.fire("Target.attachedToTarget", child("C1"), "S1");
  b.fire("Target.detachedFromTarget", { sessionId: "C1", targetId: "F-C1" }, "S1");
  await settle();
  assert.equal(b.to("C1").at(-1).method, "Runtime.runIfWaitingForDebugger");
  assert.deepEqual(logs, []);
});

test("close stops handling children", async () => {
  const b = fakeBrowser();
  const kids = childTargets(b, { override: () => UA, log: () => {} });
  await kids.watch("S1");
  kids.close();
  b.fire("Target.attachedToTarget", child("C1"), "S1");
  await settle();
  assert.deepEqual(b.to("C1"), []);
});
