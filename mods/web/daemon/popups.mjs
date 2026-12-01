// Windows a page opens start paused, so a login popup gets its user agent override before its first
// request. Chrome pauses new pages only for a browser-level auto-attach, and the browser session is
// shared by every Page: one router per Browser hands each paused window to the page that opened
// it, and lets everything else (the pages `openPage` creates, `_blank` windows) run at once.
const routers = new WeakMap();

export function popupRouter(browser) {
  let router = routers.get(browser);
  if (!router) routers.set(browser, (router = createRouter(browser)));
  return router;
}

function createRouter(browser) {
  const pages = new Map(); // targetId -> Page with adoptPopup(sessionId, info, resume) -> Promise<boolean>
  const quiet = () => {};

  browser.on("Target.attachedToTarget", async ({ sessionId, targetInfo, waitingForDebugger }, parent) => {
    if (parent || !sessionId || targetInfo?.type !== "page") return;
    const page = pages.get(targetInfo.openerId);
    let adopted = false;
    if (page && waitingForDebugger && targetInfo.canAccessOpener === true) {
      adopted = await page.adoptPopup(sessionId, targetInfo, () => browser.send("Runtime.runIfWaitingForDebugger", undefined, sessionId)).catch(quiet) === true;
    }
    if (adopted) return;
    // Not detached: attachToTarget on a page that is already auto-attached returns this very session.
    if (waitingForDebugger) await browser.send("Runtime.runIfWaitingForDebugger", undefined, sessionId).catch(quiet);
  });

  return {
    ready: browser.send("Target.setAutoAttach", {
      autoAttach: true, waitForDebuggerOnStart: true, flatten: true, filter: [{ type: "page" }],
    }),
    add(targetId, page) { pages.set(targetId, page); },
    remove(targetId) { pages.delete(targetId); },
  };
}
