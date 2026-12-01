import { test } from "node:test";
import assert from "node:assert/strict";
import {
  NAV_MAX_AGE_MS, RETRY_MS, Panel, pendingNav, viewport, sameViewport, tabMachine, keptTabIds, settleNav, nextOps,
} from "../../lib/panel.js";
import { INNER_MS } from "../../lib/scroll.js";
import { REFRESH_NOTHING } from "../../ui/copy.js";

const VP = { width: 400, height: 600, dpr: 2 };
const HELLO = { profiles: [{ dir: "Default", name: "Pessoal" }, { dir: "Profile 1", name: "Trabalho" }], lastUsed: "Profile 1", profile: null };

test("pendingNav: newer than the last handled, younger than NAV_MAX_AGE_MS, well formed", () => {
  const now = 1_000_000;
  const nav = { seq: now - 10, tab: "t1", url: "https://a.test/" };
  assert.equal(NAV_MAX_AGE_MS, 60000);
  assert.deepEqual(pendingNav(nav, 0, now), nav);
  assert.equal(pendingNav(nav, now - 10, now), null);
  assert.equal(pendingNav(nav, now, now), null);
  assert.equal(pendingNav({ ...nav, seq: now - NAV_MAX_AGE_MS }, 0, now), null);
  assert.deepEqual(pendingNav({ ...nav, seq: now - NAV_MAX_AGE_MS + 1 }, 0, now)?.seq, now - NAV_MAX_AGE_MS + 1);
  assert.equal(pendingNav(null, 0, now), null);
  assert.equal(pendingNav({ seq: "1", tab: "t1", url: "https://a.test/" }, 0, now), null);
  assert.equal(pendingNav({ seq: now, tab: "", url: "https://a.test/" }, 0, now), null);
  assert.equal(pendingNav({ seq: now, tab: "t1", url: "" }, 0, now), null);
});

test("viewport: CSS px are size / zoom, dpr is backing × zoom; nothing before a size and a backing", () => {
  assert.deepEqual(viewport({ width: 801, height: 1199 }, 1, 2), { width: 801, height: 1199, dpr: 2 });
  assert.deepEqual(viewport({ width: 600, height: 300 }, 1.5, 2), { width: 400, height: 200, dpr: 3 });
  assert.deepEqual(viewport({ width: 401, height: 301 }, 2, 1), { width: 201, height: 151, dpr: 2 });
  assert.equal(viewport(null, 1, 2), null);
  assert.equal(viewport({ width: 0, height: 10 }, 1, 2), null);
  assert.equal(viewport({ width: 10, height: 10 }, 1, null), null);
  assert.deepEqual(viewport({ width: 10, height: 10 }, 0, 1), { width: 10, height: 10, dpr: 1 });
});

test("sameViewport", () => {
  assert.equal(sameViewport(null, null), true);
  assert.equal(sameViewport(VP, { ...VP }), true);
  assert.equal(sameViewport(VP, null), false);
  assert.equal(sameViewport(VP, { ...VP, dpr: 1 }), false);
  assert.equal(sameViewport(VP, { ...VP, width: 401 }), false);
});

test("tabMachine: the machine/ prefix of a remote tab id, null for this computer's", () => {
  assert.equal(tabMachine("tb244c35f8"), null);
  assert.equal(tabMachine("dev-vm/tb5d7b5"), "dev-vm");
});

test("keptTabIds: the live tabs, plus stored ones whose machine is not known to be ready", () => {
  const spaces = [{ tabs: [{ id: "t1" }, { id: "t2" }] }, { tabs: [{ id: "vm/t3" }] }];
  const stored = ["t1", "old", "vm/t3", "vm/old", "off/x", "nobody/y"];
  const ready = { name: null, layout: "ready" };
  const machines = [ready, { name: "vm", layout: "ready" }, { name: "off", layout: "unavailable" }];
  assert.deepEqual(keptTabIds(spaces, machines, stored), ["t1", "t2", "vm/t3", "off/x", "nobody/y"]);
  // This computer loading: its stored tabs stay too.
  assert.deepEqual(keptTabIds(spaces, [{ name: null, layout: "loading" }], ["old"]), ["t1", "t2", "vm/t3", "old"]);
  // This computer not listed (or no list at all) counts as ready; remote machines then do not.
  assert.deepEqual(keptTabIds(spaces, undefined, ["old", "vm/old"]), ["t1", "t2", "vm/t3", "vm/old"]);
  assert.deepEqual(keptTabIds(spaces, [{ name: "vm", layout: "ready" }], ["old", "vm/old"]), ["t1", "t2", "vm/t3"]);
  // Nothing before spaces() lists anything.
  assert.equal(keptTabIds([], [ready], stored), null);
  assert.equal(keptTabIds(undefined, [ready], stored), null);
});

test("settleNav: the asked address shows until the page has moved away from where it was", () => {
  const nav = { url: "https://b.test/", from: "https://a.test/" };
  assert.equal(settleNav(nav, { url: "https://a.test/", loading: true }), nav);
  assert.equal(settleNav(nav, { url: "", loading: true }), nav);
  assert.equal(settleNav(nav, { url: "https://b.test/" }), null);
  assert.equal(settleNav(nav, { url: "https://c.test/" }), null); // a redirect
  assert.equal(settleNav(null, { url: "https://b.test/" }), null);
});

const show = (tab, vp, url) => ({ kind: "show", op: "show", vp, args: { tab, width: vp.width, height: vp.height, dpr: vp.dpr, ...(url ? { url } : {}) } });

test("nextOps: show what is wanted once per tab and viewport, hide when nothing is", () => {
  const wanted = { tab: "t1", vp: VP };
  assert.deepEqual(nextOps({ wanted, sent: null, remembered: "https://a.test/" }), [show("t1", VP, "https://a.test/")]);
  assert.deepEqual(nextOps({ wanted, sent: { tab: "t1", vp: { ...VP } } }), []);
  assert.deepEqual(nextOps({ wanted, sent: { tab: "t1", vp: { ...VP, width: 300 } } }), [show("t1", VP)]);
  assert.deepEqual(nextOps({ wanted, sent: { tab: "t2", vp: VP } }), [show("t1", VP)]);
  assert.deepEqual(nextOps({ wanted: { tab: null, vp: VP }, sent: { tab: "t1", vp: VP } }), [{ kind: "hide", op: "hide", args: {} }]);
  assert.deepEqual(nextOps({ wanted: { tab: null, vp: VP }, sent: { tab: null, vp: null } }), []);
  assert.deepEqual(nextOps({ wanted: { tab: null, vp: VP }, sent: null }), []);
  assert.deepEqual(nextOps({ wanted: { tab: "t1", vp: null }, sent: null }), []); // no size yet
  // Only http(s) is remembered into a show: anything else is a bad_request.
  assert.deepEqual(nextOps({ wanted, sent: null, remembered: "data:text/html,x" }), [show("t1", VP)]);
});

test("nextOps: a link for the visible tab rides on its show (nav), so a reopened page loads only the link", () => {
  const link = { seq: 5, tab: "t1", url: "https://b.test/" };
  const nav = { kind: "link", op: "nav", seq: 5, args: { tab: "t1", url: "https://b.test/" } };
  const wanted = { tab: "t1", vp: VP };
  const linkShow = { ...show("t1", VP, "https://b.test/"), seq: 5 };
  linkShow.args.nav = true;
  assert.deepEqual(nextOps({ wanted, sent: null, link, remembered: "https://a.test/" }), [linkShow]);
  assert.deepEqual(nextOps({ wanted, sent: { tab: "t2", vp: VP }, link }), [linkShow]);
  // Already shown at this size: just nav.
  assert.deepEqual(nextOps({ wanted, sent: { tab: "t1", vp: VP }, link }), [nav]);
  // A link that is not http(s) never rides on a show: its nav is refused alone.
  const odd = { seq: 6, tab: "t1", url: "file:///x" };
  assert.deepEqual(nextOps({ wanted, sent: null, link: odd, remembered: "https://a.test/" }), [
    show("t1", VP, "https://a.test/"), { kind: "link", op: "nav", seq: 6, args: { tab: "t1", url: "file:///x" } },
  ]);
  // Another tab's link, or no visible tab: just nav.
  assert.deepEqual(nextOps({ wanted: { tab: "t2", vp: VP }, sent: { tab: "t2", vp: VP }, link }), [nav]);
  assert.deepEqual(nextOps({ wanted: { tab: null, vp: null }, sent: null, link }), [nav]);
  // The visible tab has no size yet: its link waits (a nav first would start Chrome at scale 1).
  assert.deepEqual(nextOps({ wanted: { tab: "t1", vp: null }, sent: null, link }), []);
});

test("nextOps: queued user ops follow, the visible tab's waiting for its show", () => {
  const item = { op: "back", args: { tab: "t1" } };
  const go = { op: "nav", args: { tab: "t1", url: "https://c.test/" } };
  const wanted = { tab: "t1", vp: VP };
  assert.deepEqual(nextOps({ wanted, sent: { tab: "t1", vp: VP }, queue: [item, go] }), [
    { kind: "queue", op: "back", args: { tab: "t1" }, item },
    { kind: "queue", op: "nav", args: { tab: "t1", url: "https://c.test/" }, item: go },
  ]);
  assert.deepEqual(nextOps({ wanted: { tab: "t1", vp: null }, sent: null, queue: [item] }), []);
});

// --- the controller, against a fake client ---

function storage(init = {}) {
  const m = new Map(Object.entries(init));
  return {
    m,
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => { m.set(k, String(v)); },
    json: (k) => JSON.parse(m.get(k)),
  };
}

function fakeClient(answer = () => ({})) {
  const c = {
    log: [],
    opens: 0,
    closed: false,
    openError: null,
    async open() {
      c.opens++;
      if (c.openError) throw c.openError;
    },
    async request(op, args) {
      c.log.push([op, args]);
      return answer(op, args);
    },
    sends: [],
    send(op, args) { c.sends.push([op, args]); },
    async close() { c.closed = true; },
  };
  return c;
}

function err(code, extra = {}) {
  return Object.assign(new Error(code), { code }, extra);
}

function setup({ answer, store, sharedInit = {}, now = 1_000_000, log, notify } = {}) {
  const sh = { ...sharedInit };
  const clock = { now };
  const client = fakeClient(answer);
  const st = storage(store);
  const pins = [];
  const panel = new Panel({
    client,
    storage: st,
    shared: (k) => sh[k],
    setShared: (k, v) => { sh[k] = v; if (k === "web.profile") pins.push(v); },
    now: () => clock.now,
    log,
    notify,
  });
  return { panel, client, st, sh, pins, clock };
}

const ops = (client) => client.log.map(([op]) => op);

// Runs the pump while it has work, as main.js's loop does (without the wait for holdMs). Nobody
// waits on next() between calls, so a wake leaves `dirty` set.
async function settle(panel) {
  for (let i = 0; i < 20; i++) {
    if (!panel.dirty) return;
    await panel.next();
    await panel.pump();
  }
  throw new Error("the pump never settled");
}

const visible = (tab = "t1", vp = VP) => ({ tab, vp, panelShown: true });

test("startup: the pump connects; on connected it pins Chrome's last used profile, sends it, then shows", async () => {
  const { panel, client, pins, st } = setup({
    store: { tabs: JSON.stringify({ t1: { url: "https://a.test/", title: "A", at: 1 } }) },
    answer: (op) => (op === "show" ? { url: "https://a.test/", title: "A", loading: false, canBack: true, canForward: false, maxY: 900, popup: false } : {}),
  });
  panel.want(visible());
  assert.equal(panel.address, "https://a.test/"); // the remembered address shows at once
  await settle(panel);
  assert.equal(client.opens, 1);
  assert.deepEqual(client.log, []);
  panel.onEvent({ ev: "connected", hello: HELLO });
  await settle(panel);
  assert.deepEqual(pins, ["Profile 1"]);
  assert.deepEqual(client.log, [
    ["profile", { dir: "Profile 1" }],
    ["show", { tab: "t1", width: 400, height: 600, dpr: 2, url: "https://a.test/" }],
  ]);
  assert.equal(panel.page.canBack, true);
  assert.equal(panel.empty, false);
  assert.deepEqual(panel.profiles, HELLO.profiles);
  assert.equal(st.json("recent")[0], "https://a.test/");
});

test("a chosen profile is sent as it is; a change seen later is sent too", async () => {
  const { panel, client, pins, sh } = setup({ sharedInit: { "web.profile": "Default" } });
  panel.want(visible());
  await settle(panel);
  panel.onEvent({ ev: "connected", hello: HELLO });
  await settle(panel);
  assert.deepEqual(pins, []);
  assert.deepEqual(ops(client), ["profile", "show"]);
  assert.deepEqual(client.log[0][1], { dir: "Default" });
  sh["web.profile"] = "Profile 1";
  panel.want(visible());
  await settle(panel);
  assert.deepEqual(client.log.slice(2), [["profile", { dir: "Profile 1" }]]);
});

test("a profile the daemon no longer knows: pin the fallback and send it once more", async () => {
  const { panel, client, pins } = setup({
    sharedInit: { "web.profile": "Gone" },
    answer: (op, args) => { if (op === "profile" && args.dir === "Gone") throw err("profile"); return {}; },
  });
  panel.want(visible());
  await settle(panel);
  panel.onEvent({ ev: "connected", hello: HELLO });
  await settle(panel);
  assert.deepEqual(pins, ["Profile 1"]);
  assert.deepEqual(client.log.map(([op, a]) => [op, a.dir ?? a.tab]), [["profile", "Gone"], ["profile", "Profile 1"], ["show", "t1"]]);
  assert.equal(panel.failure, null);
});

test("a profile that fails again shows FAILED_PROFILE and nothing is shown", async () => {
  const { panel, client } = setup({
    sharedInit: { "web.profile": "Gone" },
    answer: (op) => { if (op === "profile") throw err("profile"); return {}; },
  });
  panel.want(visible());
  await settle(panel);
  panel.onEvent({ ev: "connected", hello: HELLO });
  await settle(panel);
  assert.deepEqual(ops(client), ["profile", "profile"]);
  assert.deepEqual(panel.failure, { code: "profile" });
  // Retry starts over from the profile, now the pinned fallback (which has nothing left to fall to).
  panel.act("retry");
  await settle(panel);
  assert.deepEqual(client.log.map(([op, a]) => [op, a.dir]), [["profile", "Gone"], ["profile", "Profile 1"], ["profile", "Profile 1"]]);
  assert.deepEqual(panel.failure, { code: "profile" });
});

async function connected(opts) {
  const s = setup({ sharedInit: { "web.profile": "Default" }, ...opts });
  s.panel.want(visible());
  await settle(s.panel);
  s.panel.onEvent({ ev: "connected", hello: HELLO });
  await settle(s.panel);
  s.client.log.length = 0;
  return s;
}

test("nothing is sent again while the tab and viewport stay; a resize or another tab shows again", async () => {
  const { panel, client } = await connected();
  panel.want(visible());
  await settle(panel);
  assert.deepEqual(client.log, []);
  panel.want(visible("t1", { ...VP, width: 500 }));
  await settle(panel);
  panel.want(visible("t2", { ...VP, width: 500 }));
  await settle(panel);
  assert.deepEqual(client.log.map(([op, a]) => [op, a.tab, a.width]), [["show", "t1", 500], ["show", "t2", 500]]);
});

test("the panel going away hides the page; coming back shows it", async () => {
  const { panel, client } = await connected();
  panel.want({ tab: null, vp: VP, panelShown: false });
  await settle(panel);
  panel.want(visible());
  await settle(panel);
  assert.deepEqual(ops(client), ["hide", "show"]);
});

test("a web.nav for the visible tab goes as one show with the link (nav), and stores navSeq", async () => {
  const now = 2_000_000;
  const { panel, client, st, sh } = setup({
    now,
    sharedInit: { "web.profile": "Default", "web.nav": { seq: now - 100, tab: "t1", url: "https://b.test/" } },
    store: { tabs: JSON.stringify({ t1: { url: "https://a.test/", title: "A", at: 1 } }) },
    answer: (op) => (op === "show" ? { url: "https://a.test/", title: "A" } : {}),
  });
  panel.want(visible());
  assert.equal(panel.address, "https://b.test/");
  await settle(panel);
  panel.onEvent({ ev: "connected", hello: HELLO });
  await settle(panel);
  assert.deepEqual(client.log, [
    ["profile", { dir: "Default" }],
    ["show", { tab: "t1", width: 400, height: 600, dpr: 2, url: "https://b.test/", nav: true }],
  ]);
  assert.equal(st.getItem("navSeq"), String(now - 100));
  assert.equal(panel.link, null);
  assert.equal(panel.address, "https://b.test/");
  // The page reports the old address while the new one loads, then the new one.
  panel.onEvent({ ev: "state", tab: "t1", url: "https://a.test/", title: "A", loading: true });
  assert.equal(panel.address, "https://b.test/");
  panel.onEvent({ ev: "state", tab: "t1", url: "https://b.test/", title: "", loading: true });
  assert.equal(panel.address, "https://b.test/");
  panel.onEvent({ ev: "state", tab: "t1", url: "https://b.test/x", title: "B", loading: false });
  assert.equal(panel.address, "https://b.test/x");
  // The same web.nav again is not run twice.
  client.log.length = 0;
  panel.want(visible());
  await settle(panel);
  assert.deepEqual(client.log, []);
  sh["web.nav"] = { seq: now - 50, tab: "t1", url: "https://c.test/" };
  panel.want(visible());
  await settle(panel);
  assert.deepEqual(client.log, [["nav", { tab: "t1", url: "https://c.test/" }]]);
});

test("web.nav already handled (navSeq) or too old is ignored", async () => {
  const now = 3_000_000;
  for (const [nav, navSeq] of [
    [{ seq: now - 10, tab: "t1", url: "https://b.test/" }, String(now - 10)],
    [{ seq: now - NAV_MAX_AGE_MS - 1, tab: "t1", url: "https://b.test/" }, null],
  ]) {
    const { panel, client } = setup({ now, sharedInit: { "web.profile": "Default", "web.nav": nav }, store: navSeq ? { navSeq } : {} });
    panel.want(visible());
    await settle(panel);
    panel.onEvent({ ev: "connected", hello: HELLO });
    await settle(panel);
    assert.deepEqual(ops(client), ["profile", "show"]);
  }
});

test("a web.nav for a tab that is not visible is sent as nav alone", async () => {
  const { panel, client, sh, clock } = await connected();
  sh["web.nav"] = { seq: clock.now, tab: "t9", url: "https://b.test/" };
  panel.want(visible());
  await settle(panel);
  assert.deepEqual(client.log, [["nav", { tab: "t9", url: "https://b.test/" }]]);
});

test("a nav the daemon refuses (bad_request) is dropped, not retried", async () => {
  const { panel, client, sh, clock, st } = await connected({ answer: (op) => { if (op === "nav") throw err("bad_request"); return {}; } });
  sh["web.nav"] = { seq: clock.now, tab: "t1", url: "https://b.test/" };
  panel.want(visible());
  await settle(panel);
  assert.deepEqual(ops(client), ["nav"]);
  assert.equal(panel.failure, null);
  assert.equal(st.getItem("navSeq"), String(clock.now));
  assert.equal(panel.address, "");
});

test("state: only the shown tab's; it is remembered (http only, never a login popup) and pushed to recent", async () => {
  const { panel, st, clock } = await connected();
  panel.onEvent({ ev: "state", tab: "t2", url: "https://other.test/", title: "O" });
  assert.equal(panel.page.url, "");
  panel.onEvent({ ev: "state", tab: "t1", url: "https://a.test/", title: "A", loading: true, canBack: false, canForward: true, maxY: 10, popup: false });
  assert.deepEqual(panel.page, { url: "https://a.test/", title: "A", loading: true, canBack: false, canForward: true, maxY: 10, popup: false });
  assert.deepEqual(st.json("tabs"), { t1: { url: "https://a.test/", title: "A", at: clock.now } });
  assert.deepEqual(st.json("recent"), ["https://a.test/"]);
  panel.onEvent({ ev: "state", tab: "t1", url: "https://accounts.test/login", title: "Login", popup: true });
  panel.onEvent({ ev: "state", tab: "t1", url: "data:text/html,x", title: "" });
  assert.deepEqual(st.json("tabs").t1.url, "https://a.test/");
  assert.deepEqual(st.json("recent"), ["https://a.test/"]);
  for (let i = 0; i < 10; i++) panel.onEvent({ ev: "state", tab: "t1", url: `https://p${i}.test/`, title: "" });
  assert.equal(st.json("recent").length, 8);
  assert.equal(panel.recent[0], "https://p9.test/");
});

test("frames: only the shown tab's, stacked three deep, and a new size starts over", async () => {
  const { panel } = await connected();
  const f = (seq, extra = {}) => ({ ev: "frame", tab: "t1", path: `mods/web/.frames/${seq}.jpg`, seq, w: 400, h: 600, sy: 0, still: false, ...extra });
  panel.onEvent(f(1, { tab: "t2" }));
  assert.equal(panel.layers.length, 0);
  for (let i = 1; i <= 4; i++) panel.onEvent(f(i));
  assert.deepEqual(panel.layers.map((l) => l.seq), [2, 3, 4]);
  assert.equal(panel.layers[2].path, "mods/web/.frames/4.jpg");
  panel.onEvent(f(5, { w: 300 }));
  assert.deepEqual(panel.layers.map((l) => l.seq), [5]);
});

test("switching tabs drops the old frames and shows the new tab's remembered address at once", async () => {
  const { panel } = await connected({ store: { tabs: JSON.stringify({ t2: { url: "https://two.test/", title: "Two", at: 1 } }) } });
  panel.onEvent({ ev: "frame", tab: "t1", path: "p", seq: 1, w: 400, h: 600, sy: 0 });
  panel.want(visible("t2"));
  assert.equal(panel.layers.length, 0);
  assert.equal(panel.address, "https://two.test/");
  panel.onEvent({ ev: "frame", tab: "t1", path: "p2", seq: 2, w: 400, h: 600, sy: 0 });
  assert.equal(panel.layers.length, 0);
});

test("a Chrome crash shows the restart message until a frame, and the next show brings Chrome back", async () => {
  const { panel, client } = await connected();
  panel.onEvent({ ev: "chrome", state: "restarting", reason: "crash" });
  assert.equal(panel.restarting, "crash");
  await settle(panel);
  assert.deepEqual(ops(client), ["show"]);
  panel.onEvent({ ev: "chrome", state: "up" });
  await settle(panel);
  assert.deepEqual(ops(client), ["show", "show"]);
  assert.equal(panel.restarting, "crash");
  panel.onEvent({ ev: "frame", tab: "t1", path: "p", seq: 1, w: 400, h: 600, sy: 0 });
  assert.equal(panel.restarting, null);
});

test("restarts for a profile, a refresh or the scale show their reason until the next frame; up shows again", async () => {
  const { panel, client } = await connected();
  for (const [i, reason] of ["profile", "refresh", "scale"].entries()) {
    panel.onEvent({ ev: "chrome", state: "restarting", reason });
    assert.equal(panel.restarting, reason);
    await settle(panel);
    assert.deepEqual(client.log.slice(i), []); // nothing to send: the daemon reloads the pages itself
    panel.onEvent({ ev: "chrome", state: "up" });
    await settle(panel);
    assert.deepEqual(ops(client).slice(i), ["show"]);
    assert.equal(panel.restarting, reason);
    panel.onEvent({ ev: "frame", tab: "t1", path: `p${i}`, seq: i + 1, w: 400, h: 600, sy: 0 });
    assert.equal(panel.restarting, null);
  }
  panel.onEvent({ ev: "chrome", state: "restarting", reason: "other" });
  assert.equal(panel.restarting, null);
  panel.onEvent({ ev: "chrome", state: "restarting", reason: "profile" });
  panel.onEvent({ ev: "chrome", state: "failed", code: "browser" });
  assert.equal(panel.restarting, null);
});

test("a crash while nobody looks restarts nothing until the panel shows again", async () => {
  const { panel, client } = await connected();
  panel.want({ tab: null, vp: VP, panelShown: false });
  await settle(panel);
  client.log.length = 0;
  panel.onEvent({ ev: "chrome", state: "restarting", reason: "crash" });
  await settle(panel);
  assert.deepEqual(client.log, []);
});

test("chrome failed shows the failure; only the pause is sent until Retry, which shows again", async () => {
  const { panel, client } = await connected();
  panel.onEvent({ ev: "chrome", state: "failed", code: "profile" });
  assert.deepEqual(panel.failure, { code: "profile" });
  panel.want(visible("t1", { ...VP, width: 300 }));
  await settle(panel);
  assert.deepEqual(ops(client), ["hide"]);
  panel.act("retry");
  assert.equal(panel.failure, null);
  await settle(panel);
  assert.deepEqual(ops(client), ["hide", "show"]);
});

test("a failed show is FAILED (FAILED_PROFILE for code profile); Retry re-sends show", async () => {
  let fail = err("browser");
  const { panel, client } = setup({ sharedInit: { "web.profile": "Default" }, answer: (op) => { if (op === "show" && fail) throw fail; return {}; } });
  panel.want(visible());
  await settle(panel);
  panel.onEvent({ ev: "connected", hello: HELLO });
  await settle(panel);
  assert.deepEqual(panel.failure, { code: "browser" });
  fail = err("profile");
  panel.act("retry");
  await settle(panel);
  assert.deepEqual(panel.failure, { code: "profile" });
  fail = null;
  panel.act("retry");
  await settle(panel);
  assert.equal(panel.failure, null);
  assert.deepEqual(ops(client), ["profile", "show", "show", "show"]);
});

test("disconnected: the pump waits RETRY_MS, then reconnects once; a failed reconnect is FAILED", async () => {
  const { panel, client, clock } = await connected();
  panel.onEvent({ ev: "disconnected" });
  assert.equal(RETRY_MS, 1000);
  assert.equal(panel.holdMs(), 1000);
  clock.now += 400;
  assert.equal(panel.holdMs(), 600);
  clock.now += 600;
  assert.equal(panel.holdMs(), 0);
  client.openError = err("browser");
  await settle(panel);
  assert.equal(client.opens, 2);
  assert.deepEqual(panel.failure, { code: "browser" });
  await settle(panel);
  assert.equal(client.opens, 2); // no reconnect loop: Retry asks again
  client.openError = null;
  panel.act("retry");
  await settle(panel);
  assert.equal(client.opens, 3);
  panel.onEvent({ ev: "connected", hello: HELLO });
  assert.equal(panel.holdMs(), 0);
  await settle(panel);
  assert.deepEqual(ops(client), ["profile", "show"]);
});

test("a request lost with its connection is not a failure: the disconnected event retries", async () => {
  const { panel } = await connected({ answer: (op) => { if (op === "show") throw err("browser", { dropped: true }); return {}; } });
  panel.want(visible("t2"));
  await settle(panel);
  assert.equal(panel.failure, null);
});

test("closed tabs leave the store and are forgotten once connected", async () => {
  const store = { tabs: JSON.stringify({ t1: { url: "https://a.test/", title: "A", at: 1 }, gone: { url: "https://g.test/", title: "G", at: 1 } }) };
  const { panel, client, st } = setup({ store, sharedInit: { "web.profile": "Default" } });
  panel.want(visible());
  panel.prune({ spaces: [], machines: [] });
  assert.deepEqual(Object.keys(st.json("tabs")), ["t1", "gone"]);
  const spaces = [{ tabs: [{ id: "t1" }, { id: "t2" }] }];
  const machines = [{ name: null, layout: "ready" }];
  // render's want() never prunes (it runs on every frame): only prune(), from the 1 s timer.
  panel.want({ ...visible(), spaces, machines });
  assert.deepEqual(Object.keys(JSON.parse(st.m.get("tabs"))), ["t1", "gone"]);
  panel.prune({ spaces, machines });
  assert.deepEqual(Object.keys(st.json("tabs")), ["t1"]);
  await settle(panel);
  assert.deepEqual(client.log, []); // not connected: nothing to forget yet
  panel.onEvent({ ev: "connected", hello: HELLO });
  await settle(panel);
  assert.deepEqual(client.log.at(-1), ["forget", { tab: "gone" }]);
  client.log.length = 0;
  panel.prune({ spaces, machines });
  await settle(panel);
  assert.deepEqual(client.log, []);
});

test("user ops: the address bar navigates the visible tab; back, forward and reload go to it", async () => {
  const { panel, client } = await connected();
  panel.act("nav", "https://typed.test/");
  assert.equal(panel.address, "https://typed.test/");
  panel.act("back");
  panel.act("forward");
  panel.act("reload");
  panel.act("nav", "javascript:alert(1)");
  await settle(panel);
  assert.deepEqual(client.log, [
    ["nav", { tab: "t1", url: "https://typed.test/" }],
    ["back", { tab: "t1" }],
    ["forward", { tab: "t1" }],
    ["reload", { tab: "t1" }],
  ]);
  // With no visible tab nothing is queued.
  panel.want({ tab: null, vp: VP, panelShown: false });
  await settle(panel);
  client.log.length = 0;
  panel.act("reload");
  await settle(panel);
  assert.deepEqual(client.log, []);
});

test("empty: no address for the tab; opening the panel on it asks for the address input's focus once", async () => {
  const { panel } = setup({ sharedInit: { "web.profile": "Default" }, answer: (op) => (op === "show" ? { url: "", title: "" } : {}) });
  assert.equal(panel.empty, false); // no tab yet
  panel.want(visible());
  assert.equal(panel.empty, true);
  await settle(panel);
  panel.onEvent({ ev: "connected", hello: HELLO });
  await settle(panel);
  assert.equal(panel.takeFocus(), true);
  assert.equal(panel.takeFocus(), false);
  // A tab switch with the panel open does not take the keyboard.
  panel.want(visible("t2"));
  await settle(panel);
  assert.equal(panel.takeFocus(), false);
});

test("opening the panel on a pending link does not ask for focus", async () => {
  const now = 4_000_000;
  const { panel } = setup({
    now,
    sharedInit: { "web.profile": "Default", "web.nav": { seq: now, tab: "t1", url: "https://b.test/" } },
    answer: (op) => (op === "show" ? { url: "", title: "" } : {}),
  });
  panel.want(visible());
  assert.equal(panel.empty, false);
  await settle(panel);
  panel.onEvent({ ev: "connected", hello: HELLO });
  await settle(panel);
  assert.equal(panel.takeFocus(), false);
});

test("reopening the panel clears a failure and tries again", async () => {
  const { panel, client } = await connected();
  panel.onEvent({ ev: "chrome", state: "failed", code: "browser" });
  panel.want({ tab: null, vp: VP, panelShown: false });
  await settle(panel);
  assert.deepEqual(ops(client), ["hide"]); // the failure's pause; closing the panel adds nothing
  panel.want(visible());
  assert.equal(panel.failure, null);
  await settle(panel);
  assert.deepEqual(ops(client), ["hide", "show"]);
});

test("close() closes the client; the pump does nothing afterwards", async () => {
  const { panel, client } = await connected();
  await panel.close();
  assert.equal(client.closed, true);
  panel.want(visible("t2"));
  await panel.pump();
  assert.deepEqual(client.log, []);
});

test("without a client (herdr-app check) nothing is sent and nothing throws", async () => {
  const panel = new Panel({ client: null, storage: storage(), shared: () => undefined, setShared: () => {} });
  panel.want(visible());
  await panel.pump();
  assert.equal(panel.empty, true);
});

test("a corrupt store reads as empty", () => {
  const { panel } = setup({ store: { tabs: "{", recent: "[1, \"https://a.test/\"]", navSeq: "x" } });
  assert.deepEqual(panel.recent, ["https://a.test/"]);
  panel.want(visible());
  assert.equal(panel.address, "");
});

test("next() resolves a waiting pump on wake, and at once when work is already there", async () => {
  const { panel } = setup();
  let woke = false;
  panel.next().then(() => { woke = true; });
  await Promise.resolve();
  assert.equal(woke, false);
  panel.act("retry");
  await Promise.resolve();
  assert.equal(woke, true);
  assert.equal(panel.dirty, false);
  panel.act("retry");
  await panel.next();
});

// --- fix round 1 ---

test("a failed op pauses the shown page (hide), nothing more while hidden; Retry shows it again", async () => {
  let broken = true;
  const { panel, client } = await connected({ answer: (op) => { if (op === "back" && broken) { broken = false; throw err("browser"); } return {}; } });
  panel.act("back");
  await settle(panel);
  assert.deepEqual(panel.failure, { code: "browser" });
  assert.deepEqual(ops(client), ["back", "hide"]);
  panel.want({ tab: null, vp: VP, panelShown: false });
  await settle(panel);
  assert.deepEqual(ops(client), ["back", "hide"]);
  panel.want(visible()); // reopening is a retry: the page again, then the back that failed
  await settle(panel);
  assert.deepEqual(ops(client), ["back", "hide", "show", "back"]);
  assert.equal(panel.failure, null);
});

test("chrome failed, or a profile change that fails twice, pauses the shown page too", async () => {
  let s = await connected();
  s.panel.onEvent({ ev: "chrome", state: "failed", code: "browser" });
  await settle(s.panel);
  assert.deepEqual(ops(s.client), ["hide"]);
  s = await connected({ answer: (op, a) => { if (op === "profile" && a.dir !== "Default") throw err("profile"); return {}; } });
  s.sh["web.profile"] = "Gone";
  s.panel.want(visible());
  await settle(s.panel);
  assert.deepEqual(s.panel.failure, { code: "profile" });
  assert.deepEqual(ops(s.client), ["profile", "profile", "hide"]);
});

test("a daemon that drops every connection before a show lands: one reconnect, then FAILED", async () => {
  let drop = true;
  const { panel, client } = setup({ sharedInit: { "web.profile": "Default" }, answer: (op) => { if (op === "show" && drop) throw err("browser", { dropped: true }); return {}; } });
  panel.want(visible());
  for (let i = 0; i < 5; i++) {
    const before = client.opens;
    await settle(panel);
    if (client.opens === before) break; // nothing asked to connect
    panel.onEvent({ ev: "connected", hello: HELLO });
    await settle(panel); // profile, then the show that loses the connection
    panel.onEvent({ ev: "disconnected" });
  }
  assert.equal(client.opens, 2);
  assert.deepEqual(panel.failure, { code: "browser" });
  // Retry is one more attempt; a show that lands renews the reconnect.
  drop = false;
  panel.act("retry");
  await settle(panel);
  assert.equal(client.opens, 3);
  panel.onEvent({ ev: "connected", hello: HELLO });
  await settle(panel);
  assert.equal(panel.failure, null);
  panel.onEvent({ ev: "disconnected" });
  assert.equal(panel.failure, null);
  assert.equal(panel.holdMs(), RETRY_MS);
});

test("each drop after a show that landed gets its own reconnect", async () => {
  const { panel, client } = await connected();
  for (let i = 0; i < 3; i++) {
    panel.onEvent({ ev: "disconnected" });
    await settle(panel);
    panel.onEvent({ ev: "connected", hello: HELLO });
    await settle(panel);
  }
  assert.equal(client.opens, 4);
  assert.equal(panel.failure, null);
});

test("closed tabs are forgotten per machine: an offline machine keeps only its own tabs", async () => {
  const at = { title: "", at: 1 };
  const store = {
    tabs: JSON.stringify({
      tb1: { url: "https://a.test/", ...at }, // local, live
      tbgone: { url: "https://g.test/", ...at }, // local, closed
      "dev-vm/tb3": { url: "https://vm.test/", ...at }, // its machine is offline: maybe still open
      "vm2/tb4": { url: "https://vm2.test/", ...at }, // its machine is ready and lists no such tab
      "nobody/tb5": { url: "https://n.test/", ...at }, // a prefix no machine has: kept
    }),
  };
  const { panel, client, st } = setup({ store, sharedInit: { "web.profile": "Default" } });
  const spaces = [{ machine: null, tabs: [{ id: "tb1" }] }, { machine: "vm2", tabs: [{ id: "vm2/tb9" }] }];
  const machines = [{ name: null, layout: "ready" }, { name: "dev-vm", layout: "unavailable" }, { name: "vm2", layout: "ready" }];
  panel.want({ tab: "tb1", vp: VP, panelShown: true });
  panel.prune({ spaces, machines });
  assert.deepEqual(Object.keys(st.json("tabs")).sort(), ["dev-vm/tb3", "nobody/tb5", "tb1"]);
  await settle(panel);
  panel.onEvent({ ev: "connected", hello: HELLO });
  await settle(panel);
  assert.deepEqual(client.log.filter(([op]) => op === "forget").map(([, a]) => a.tab).sort(), ["tbgone", "vm2/tb4"]);
});

// --- page input (Task 12) ---

const PAGE = (op) => (op === "show" ? { url: "https://a.test/", title: "A", maxY: 900 } : {});

test("inputTab: the shown tab once its show landed, with a page and nothing over it", async () => {
  const { panel, client } = setup({ sharedInit: { "web.profile": "Default" }, answer: PAGE });
  panel.want(visible());
  assert.equal(panel.inputTab, null); // not connected yet
  await settle(panel);
  panel.onEvent({ ev: "connected", hello: HELLO });
  assert.equal(panel.inputTab, null); // its show has not landed
  await settle(panel);
  assert.equal(panel.inputTab, "t1");
  // Another tab: once its show lands.
  panel.want(visible("t2"));
  assert.equal(panel.inputTab, null);
  await settle(panel);
  assert.equal(panel.inputTab, "t2");
  // A failure over the page.
  panel.onEvent({ ev: "chrome", state: "failed", code: "browser" });
  assert.equal(panel.inputTab, null);
  panel.act("retry");
  await settle(panel);
  assert.equal(panel.inputTab, "t2");
  // A lost connection.
  panel.onEvent({ ev: "disconnected" });
  assert.equal(panel.inputTab, null);
});

test("inputTab: none in the empty state (no page for the tab)", async () => {
  const { panel } = await connected();
  assert.equal(panel.empty, true);
  assert.equal(panel.inputTab, null);
});

test("input and ask reach the client only for inputTab; ask resolves null otherwise", async () => {
  const { panel, client } = await connected({ answer: (op) => (op === "copy" ? { text: "x" } : PAGE(op)) });
  panel.input("key", { tab: "t1", type: "keyDown" });
  panel.input("key", { tab: "t2", type: "keyDown" });
  panel.input("key", {});
  assert.deepEqual(client.sends, [["key", { tab: "t1", type: "keyDown" }]]);
  assert.deepEqual(await panel.ask("copy", { tab: "t1" }), { text: "x" });
  assert.equal(await panel.ask("copy", { tab: "t2" }), null);
  assert.deepEqual(client.log, [["copy", { tab: "t1" }]]);
  panel.onEvent({ ev: "disconnected" });
  panel.input("key", { tab: "t1" });
  assert.equal(await panel.ask("copy", { tab: "t1" }), null);
  assert.equal(client.sends.length, 1);
  assert.equal(client.log.length, 1);
});

test("pressedAt: when this panel last sent a press to a tab (a select list opens only right after one)", async () => {
  const { panel, clock } = await connected({ answer: PAGE });
  const press = { tab: "t1", type: "mousePressed", x: 1, y: 2, button: "left", buttons: 1, clickCount: 1 };
  assert.equal(panel.pressedAt("t1"), null);
  panel.input("mouse", { ...press, type: "mouseMoved" });
  panel.input("mouse", { ...press, tab: "t2" }); // not the input tab: not sent, not a press
  assert.equal(panel.pressedAt("t1"), null);
  assert.equal(panel.pressedAt("t2"), null);
  panel.input("mouse", press);
  assert.equal(panel.pressedAt("t1"), clock.now);
  clock.now += 500;
  panel.input("mouse", { ...press, type: "mouseReleased" });
  assert.equal(panel.pressedAt("t1"), clock.now - 500);
});

test("activatedAt: when this panel last sent the tab a mouse press or a key down (a page's copy reaches the clipboard only then)", async () => {
  const { panel, clock } = await connected({ answer: PAGE });
  const press = { tab: "t1", type: "mousePressed", x: 1, y: 2, button: "left", buttons: 1, clickCount: 1 };
  assert.equal(panel.activatedAt("t1"), null);
  panel.input("mouse", { ...press, type: "mouseMoved", button: "none", buttons: 0 });
  panel.input("mouse", { ...press, type: "mouseReleased" });
  panel.input("wheel", { tab: "t1", x: 1, y: 2, dx: 0, dy: 10 });
  panel.input("key", { tab: "t1", type: "keyUp", key: "a" });
  panel.input("text", { tab: "t1", text: "pasted" });
  assert.equal(panel.activatedAt("t1"), null);
  panel.input("mouse", press);
  assert.equal(panel.activatedAt("t1"), clock.now);
  clock.now += 100;
  panel.input("key", { tab: "t1", type: "keyDown", key: "a" });
  assert.equal(panel.activatedAt("t1"), clock.now);
  clock.now += 100;
  panel.input("key", { tab: "t1", type: "rawKeyDown", key: "Enter" });
  assert.equal(panel.activatedAt("t1"), clock.now);
  clock.now += 100;
  panel.input("mouse", { ...press, type: "mouseMoved", button: "none", buttons: 0 });
  assert.equal(panel.activatedAt("t1"), clock.now - 100);
  // Not the input tab: not sent, so no activation there.
  panel.input("key", { tab: "t2", type: "keyDown", key: "a" });
  assert.equal(panel.activatedAt("t2"), null);
  // The select guard stays the last mouse press.
  assert.equal(panel.pressedAt("t1"), clock.now - 300);
});

test("lastPress: the last press's tab, time, button and page point (where the right-click menu opens)", async () => {
  const { panel, clock } = await connected({ answer: PAGE });
  assert.equal(panel.lastPress("t1"), null);
  panel.input("mouse", { tab: "t1", type: "mousePressed", x: 30.5, y: 40, button: "right", buttons: 2, clickCount: 1 });
  assert.deepEqual(panel.lastPress("t1"), { at: clock.now, button: "right", x: 30.5, y: 40 });
  assert.equal(panel.lastPress("t2"), null);
  clock.now += 10;
  panel.input("mouse", { tab: "t1", type: "mouseReleased", x: 31, y: 41, button: "right", buttons: 0, clickCount: 1 });
  panel.input("key", { tab: "t1", type: "keyDown", key: "a" });
  assert.equal(panel.lastPress("t1").button, "right");
  panel.input("mouse", { tab: "t1", type: "mousePressed", x: 5, y: 6, button: "left", buttons: 1, clickCount: 1 });
  assert.deepEqual(panel.lastPress("t1"), { at: clock.now, button: "left", x: 5, y: 6 });
});

test("focus: the page area holding the keyboard is sent once per change, and again on a new connection", async () => {
  const { panel, client } = await connected();
  panel.setFocus(true);
  panel.setFocus(true);
  await settle(panel);
  panel.setFocus(false);
  await settle(panel);
  assert.deepEqual(client.log, [["focus", { on: true }], ["focus", { on: false }]]);
  panel.setFocus(true);
  await settle(panel);
  client.log.length = 0;
  // A new connection starts unfocused in the daemon.
  panel.onEvent({ ev: "disconnected" });
  await settle(panel);
  panel.onEvent({ ev: "connected", hello: HELLO });
  await settle(panel);
  assert.deepEqual(ops(client), ["profile", "focus", "show"]);
  assert.deepEqual(client.log[1], ["focus", { on: true }]);
  // Unfocused on a new connection: nothing to say.
  panel.setFocus(false);
  await settle(panel);
  client.log.length = 0;
  panel.onEvent({ ev: "disconnected" });
  await settle(panel);
  panel.onEvent({ ev: "connected", hello: HELLO });
  await settle(panel);
  assert.deepEqual(ops(client), ["profile", "show"]);
});

test("focus alone never connects", async () => {
  const { panel, client } = setup({ sharedInit: { "web.profile": "Default" } });
  panel.setFocus(true);
  await settle(panel);
  assert.equal(client.opens, 0);
  assert.deepEqual(client.log, []);
});

test("the optimistic scroll starts over on a tab switch, a resize and a navigation", async () => {
  const { panel } = await connected({ answer: PAGE });
  const predict = () => {
    panel.scroll.wheel(100, 0, 900, 0);
    return panel.scroll.offset(0);
  };
  assert.equal(predict(), -100);
  panel.want(visible("t1", { ...VP, width: 500 }));
  assert.equal(panel.scroll.offset(0), 0);
  for (const kind of ["nav", "back", "forward", "reload"]) {
    predict();
    panel.act(kind, "https://b.test/");
    assert.equal(panel.scroll.offset(0), 0, kind);
  }
  // The same tab and viewport again keep it.
  predict();
  panel.want(visible("t1", { ...VP, width: 500 }));
  assert.equal(panel.scroll.offset(0), -100);
  panel.want(visible("t2", { ...VP, width: 500 }));
  assert.equal(panel.scroll.offset(0), 0);
});

// --- fix round 1 ---

test("a focus the daemon refuses is logged, does not hold up the show, and is asked again", async () => {
  const logs = [];
  let refuse = true;
  const { panel, client } = await connected({
    log: (where, e) => logs.push([where, e?.code]),
    answer: (op) => {
      if (op === "focus" && refuse) throw err("bad_request");
      return PAGE(op);
    },
  });
  panel.setFocus(true);
  panel.want(visible("t1", { ...VP, width: 500 }));
  await settle(panel);
  assert.deepEqual(ops(client), ["focus", "show"]);
  assert.deepEqual(logs, [["focus", "bad_request"]]);
  refuse = false;
  client.log.length = 0;
  panel.act("reload");
  await settle(panel);
  assert.deepEqual(ops(client), ["focus", "reload"]);
  client.log.length = 0;
  panel.act("reload");
  await settle(panel);
  assert.deepEqual(ops(client), ["reload"]); // told now
  assert.equal(logs.length, 1);
});

test("a focus lost with its connection is not logged", async () => {
  const logs = [];
  const { panel } = await connected({
    log: (where, e) => logs.push([where, e?.code]),
    answer: (op) => {
      if (op === "focus") throw err("browser", { dropped: true });
      return {};
    },
  });
  panel.setFocus(true);
  await settle(panel);
  assert.deepEqual(logs, []);
});

test("frames tell the optimistic scroll where the root is: one that stays put turns it off (an inner scroller)", async () => {
  const { panel, clock } = await connected({ answer: PAGE });
  const f = (seq, sy) => ({ ev: "frame", tab: "t1", path: `p${seq}`, seq, w: 400, h: 600, sy });
  panel.onEvent(f(1, 0));
  panel.scroll.wheel(40, 0, 900, clock.now);
  clock.now += INNER_MS;
  panel.onEvent(f(2, 0));
  assert.equal(panel.scroll.offset(0), 0);
  // The root scrolling keeps it.
  clock.now += 1000;
  panel.scroll.settle(clock.now);
  panel.scroll.wheel(40, 0, 900, clock.now);
  clock.now += INNER_MS;
  panel.onEvent(f(3, 25));
  assert.equal(panel.scroll.offset(25), -15);
  // Another tab's frame says nothing about this page.
  clock.now += 1000;
  panel.scroll.settle(clock.now);
  panel.scroll.wheel(40, 25, 900, clock.now);
  clock.now += INNER_MS;
  panel.onEvent({ ...f(4, 25), tab: "t2" });
  assert.equal(panel.scroll.offset(25), -40);
});

// --- fix round 2 ---

test("a still frame repeats the last screencast sy: it says nothing about the wheel", async () => {
  const { panel, clock } = await connected({ answer: PAGE });
  const f = (seq, sy, still) => ({ ev: "frame", tab: "t1", path: `p${seq}`, seq, w: 400, h: 600, sy, still });
  panel.onEvent(f(1, 0, false));
  panel.scroll.wheel(40, 0, 900, clock.now);
  clock.now += INNER_MS + 50; // a late still (its ~85 ms capture), with the old sy
  panel.onEvent(f(2, 0, true));
  assert.equal(panel.scroll.offset(0), -40);
  assert.equal(panel.layers.length, 2); // it is still drawn
  // A screencast frame with the old sy that late does turn it off.
  panel.onEvent(f(3, 0, false));
  assert.equal(panel.scroll.offset(0), 0);
});

test("post: page answers and popup closes go out in order on the pump, connecting if needed", async () => {
  const { panel, client } = setup({ sharedInit: { "web.profile": "Default" } });
  panel.post("dialog", { tab: "t1", accept: true });
  await settle(panel);
  assert.equal(client.opens, 1); // nothing wanted on screen, but the page waits for its answer
  panel.onEvent({ ev: "connected", hello: HELLO });
  panel.post("closePopup", { tab: "t1" });
  await settle(panel);
  assert.deepEqual(client.log, [["profile", { dir: "Default" }], ["dialog", { tab: "t1", accept: true }], ["closePopup", { tab: "t1" }]]);
  // A refused answer (bad_request) is dropped, not retried, and is no failure.
  client.log.length = 0;
  const s = await connected({ answer: (op) => { if (op === "files") throw err("bad_request"); return {}; } });
  s.panel.post("files", { tab: "t1", token: "f", paths: ["rel"] });
  await settle(s.panel);
  await settle(s.panel);
  assert.deepEqual(ops(s.client), ["files"]);
  assert.equal(s.panel.failure, null);
});

test("web.refresh: sent once per new seq; {copied:false} says there is nothing new yet", async () => {
  const notes = [];
  let copied = false;
  const { panel, client, sh } = await connected({
    sharedInit: { "web.profile": "Default", "web.refresh": { seq: 50 } }, // from before this panel: never sent
    answer: (op) => (op === "refresh" ? { copied } : {}),
    notify: (n) => notes.push(n),
  });
  assert.deepEqual(client.log, []);
  sh["web.refresh"] = { seq: 60 };
  panel.want(visible());
  panel.want(visible());
  await settle(panel);
  assert.deepEqual(client.log, [["refresh", {}]]);
  assert.deepEqual(notes, [{ title: REFRESH_NOTHING, level: "info" }]);
  copied = true;
  sh["web.refresh"] = { seq: 61 };
  panel.want(visible());
  await settle(panel);
  assert.deepEqual(ops(client), ["refresh", "refresh"]);
  assert.equal(notes.length, 1);
  sh["web.refresh"] = { seq: "62" };
  panel.want(visible());
  await settle(panel);
  assert.equal(client.log.length, 2);
});

test("web.refresh counts as the person acting: it clears a failure and is sent", async () => {
  const { panel, client, sh } = await connected();
  panel.onEvent({ ev: "chrome", state: "failed", code: "profile" });
  await settle(panel);
  client.log.length = 0;
  sh["web.refresh"] = { seq: 2_000_000 };
  panel.want(visible());
  assert.equal(panel.failure, null);
  await settle(panel);
  assert.deepEqual(ops(client), ["show", "refresh"]);
});
