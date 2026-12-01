// Out-of-process iframes and dedicated workers are targets of their own. Left alone, a cross-site
// iframe's scripts see Chrome's own user agent (HeadlessChrome) while its requests say Chrome: a bot
// signal. So each surface (the page, its login popup) auto-attaches its children paused, and each
// child gets the surface's user agent override and the same auto-attach for its own children before
// it runs. New windows are the browser-level router's (popups.mjs): their attachedToTarget comes on
// the browser session, a child's on its parent's session, and each side ignores the other's.

const AUTO_ATTACH = { autoAttach: true, waitForDebuggerOnStart: true, flatten: true };
const STEP_MS = 2000; // the longest a paused child waits on one setup call

/**
 * The children of one page's surfaces, at any depth. `override()` is the user agent override to
 * send ({userAgent, userAgentMetadata}, or null for none); `log` gets one line per child whose setup
 * failed. The child runs either way.
 */
export function childTargets(browser, { override, log, stepMs = STEP_MS }) {
  const parents = new Map(); // session -> its parent session (null for a surface): the sessions whose children are ours

  async function onAttached({ sessionId, targetInfo }, parent) {
    if (!sessionId || !parent || !parents.has(parent)) return; // another page's child, or a window for the router
    parents.set(sessionId, parent);
    const failed = [];
    const step = (method, params) => bounded(browser.send(method, params, sessionId), method, stepMs).catch((e) => { failed.push(e.message); });
    const ua = override();
    if (ua) await step("Network.setUserAgentOverride", ua);
    await step("Target.setAutoAttach", AUTO_ATTACH);
    // Always: a child left waiting never loads, and an iframe's page never finishes loading.
    await browser.send("Runtime.runIfWaitingForDebugger", undefined, sessionId).catch((e) => { failed.push(e.message); });
    // A child that went away meanwhile failed for that reason only: not worth a line.
    if (failed.length && parents.has(sessionId)) log(`child ${targetInfo?.type ?? "target"}: ${failed.join("; ")}`);
  }

  function forget(sessionId) {
    if (!parents.delete(sessionId)) return;
    for (const [child, parent] of parents) if (parent === sessionId) forget(child);
  }

  const offs = [
    browser.on("Target.attachedToTarget", (p, parent) => { onAttached(p, parent).catch(() => {}); }),
    browser.on("Target.detachedFromTarget", ({ sessionId }) => forget(sessionId)),
  ];

  return {
    /** Auto-attaches the children of the surface on `sessionId`, paused. Resolves once Chrome has it. */
    watch(sessionId) {
      parents.set(sessionId, null); // first: a child may attach before Chrome's answer
      return browser.send("Target.setAutoAttach", AUTO_ATTACH, sessionId);
    },
    close() {
      for (const off of offs) off();
      parents.clear();
    },
  };
}

// `p`, or a rejection once it has taken longer than `ms`: a call Chrome is slow to answer never
// holds a paused child. The call itself still goes through, before the resume that follows it.
function bounded(p, method, ms) {
  let timer;
  return Promise.race([
    p,
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${method}: no answer within ${ms}ms`)), ms); }),
  ]).finally(() => clearTimeout(timer));
}
