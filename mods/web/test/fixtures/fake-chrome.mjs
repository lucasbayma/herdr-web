#!/usr/bin/env node
// A stand-in for Chrome's binary on the CDP pipe (fd 3 in, fd 4 out, NUL-terminated JSON), for
// daemon/chrome.mjs's Browser. It answers every call at once with {}, except:
// - Test.hold: never answered, as a call to a target that went away;
// - Test.detach {sessionId}: answered, then Target.detachedFromTarget for that session, at browser
//   level, or on `parent` when given (a child session's detach comes on its parent's session);
// - Browser.close: answered, then the process exits.
import fs from "node:fs";

const write = (msg) => fs.writeSync(4, JSON.stringify(msg) + "\0");
let buf = "";
fs.createReadStream(null, { fd: 3, encoding: "utf8" }).on("data", (chunk) => {
  buf += chunk;
  for (let i = buf.indexOf("\0"); i !== -1; i = buf.indexOf("\0")) {
    const msg = JSON.parse(buf.slice(0, i));
    buf = buf.slice(i + 1);
    if (msg.method === "Test.hold") continue;
    write({ id: msg.id, result: {}, ...(msg.sessionId ? { sessionId: msg.sessionId } : {}) });
    if (msg.method === "Test.detach") {
      const ev = { method: "Target.detachedFromTarget", params: { sessionId: msg.params.sessionId, targetId: "T" } };
      if (msg.params.parent) ev.sessionId = msg.params.parent;
      write(ev);
    }
    if (msg.method === "Browser.close") process.exit(0);
  }
});
