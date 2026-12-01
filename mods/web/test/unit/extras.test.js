import test from "node:test";
import assert from "node:assert/strict";
import { STRIP_MS, restartMessage, downloadNotice, revealable, chromeUrl, storedPx, profileMenu, profileActions, MAX_PROFILES } from "../../lib/extras.js";
import {
  RESTART_CRASH, RESTART_PROFILE, RESTART_REFRESH, RESTART_SCALE, DOWNLOAD_DONE, DOWNLOAD_FAILED,
} from "../../ui/copy.js";

test("STRIP_MS", () => {
  assert.equal(STRIP_MS, 10000);
});

test("restartMessage: one per restart reason, none otherwise", () => {
  assert.equal(restartMessage("crash"), RESTART_CRASH);
  assert.equal(restartMessage("profile"), RESTART_PROFILE);
  assert.equal(restartMessage("refresh"), RESTART_REFRESH);
  assert.equal(restartMessage("scale"), RESTART_SCALE);
  assert.equal(restartMessage(null), null);
  assert.equal(restartMessage("toString"), null);
});

test("downloadNotice: done is a success, failed an error, with the file's name", () => {
  assert.deepEqual(downloadNotice({ name: "a.pdf", path: "/u/Downloads/a.pdf", state: "done" }), { title: DOWNLOAD_DONE, body: "a.pdf", level: "success" });
  assert.deepEqual(downloadNotice({ name: "a.pdf", path: "", state: "failed" }), { title: DOWNLOAD_FAILED, body: "a.pdf", level: "error" });
  assert.deepEqual(downloadNotice({ name: 7, state: "failed" }), { title: DOWNLOAD_FAILED, body: "", level: "error" });
  assert.equal(downloadNotice({ name: "a.pdf", state: "progress" }), null);
  assert.equal(downloadNotice(null), null);
});

test("revealable: only a file inside ~/Downloads", () => {
  const home = "/home/x";
  assert.equal(revealable("/home/x/Downloads/a.pdf", home), true);
  assert.equal(revealable("/home/x/Downloads/sub/a.pdf", home), true);
  assert.equal(revealable("/home/x/Downloads/a.pdf", "/home/x/"), true);
  assert.equal(revealable("/home/x/Downloads", home), false);
  assert.equal(revealable("/home/x/Downloads/", home), false);
  assert.equal(revealable("/home/x/DownloadsX/a.pdf", home), false);
  assert.equal(revealable("/home/x/Downloads/../.ssh/id_rsa", home), false);
  assert.equal(revealable("/home/x/Downloads/./a.pdf", home), false);
  assert.equal(revealable("/home/y/Downloads/a.pdf", home), false);
  assert.equal(revealable("Downloads/a.pdf", home), false);
  assert.equal(revealable("/home/x/Downloads/a\npdf", home), false);
  assert.equal(revealable(null, home), false);
  assert.equal(revealable("/home/x/Downloads/a.pdf", ""), false);
  assert.equal(revealable("/home/x/Downloads/a.pdf", null), false);
});

test("chromeUrl: the page's http(s) address; under a login popup, the tab's own", () => {
  assert.equal(chromeUrl({ url: "https://a.test/x", popup: false }, "https://old.test/"), "https://a.test/x");
  assert.equal(chromeUrl({ url: "https://accounts.test/o", popup: true }, "https://a.test/x"), "https://a.test/x");
  assert.equal(chromeUrl({ url: "https://accounts.test/o", popup: true }, null), null);
  assert.equal(chromeUrl({ url: "", popup: false }, "https://a.test/"), null);
  assert.equal(chromeUrl({ url: "file:///etc/passwd", popup: false }, null), null);
  assert.equal(chromeUrl({ url: "javascript:alert(1)", popup: false }, null), null);
  assert.equal(chromeUrl(null, null), null);
});

test("storedPx: a positive width, or null", () => {
  assert.equal(storedPx("420"), 420);
  assert.equal(storedPx(368), 368);
  assert.equal(storedPx(null), null);
  assert.equal(storedPx("wide"), null);
  assert.equal(storedPx("0"), null);
  assert.equal(storedPx("-5"), null);
  assert.equal(storedPx("Infinity"), null);
});

test("profileMenu: lists the profiles with names, the dir as the fallback name, and marks the current one", () => {
  const profiles = [{ dir: "Default", name: "Pessoal" }, { dir: "Profile 1", name: "Trabalho" }, { dir: "P2" }];
  assert.deepEqual(profileMenu({ profiles, current: "Profile 1" }), { items: [
    { dir: "Default", name: "Pessoal", detail: null, current: false },
    { dir: "Profile 1", name: "Trabalho", detail: null, current: true },
    { dir: "P2", name: "P2", detail: null, current: false },
  ] });
  assert.deepEqual(profileMenu({ profiles: [{ dir: "A", name: "" }], current: null }).items, [{ dir: "A", name: "A", detail: null, current: false }]);
});

test("profileMenu: drops bad entries", () => {
  const menu = profileMenu({ profiles: [{ dir: "" }, null, { dir: "P2" }, { dir: 3, name: "x" }], current: null });
  assert.deepEqual(menu.items, [{ dir: "P2", name: "P2", detail: null, current: false }]);
});

test("profileMenu: rows that share a name show a second key, the account email or else the dir", () => {
  const profiles = [
    { dir: "Default", name: "Casa", email: "eu@casa.example" },
    { dir: "Profile 3", name: "Acme", email: "ana@acme.example" },
    { dir: "Profile 5", name: "Acme" },
    { dir: "Profile 6", name: "Acme", email: "" },
    { dir: "Profile 7", name: "Acme", email: 7 },
  ];
  assert.deepEqual(profileMenu({ profiles, current: "Profile 5" }).items, [
    { dir: "Default", name: "Casa", detail: null, current: false },
    { dir: "Profile 3", name: "Acme", detail: "ana@acme.example", current: false },
    { dir: "Profile 5", name: "Acme", detail: "Profile 5", current: true },
    { dir: "Profile 6", name: "Acme", detail: "Profile 6", current: false },
    { dir: "Profile 7", name: "Acme", detail: "Profile 7", current: false },
  ]);
});

test("profileMenu: an email the rows sharing a name also share tells nothing apart: the dir does", () => {
  const profiles = [
    { dir: "Profile 1", name: "Acme", email: "ana@acme.example" },
    { dir: "Profile 2", name: "Acme", email: "ana@acme.example" },
    { dir: "Profile 4", name: "Acme", email: "bia@acme.example" },
  ];
  assert.deepEqual(profileMenu({ profiles, current: null }).items.map((p) => p.detail), ["Profile 1", "Profile 2", "bia@acme.example"]);
});

test("profileMenu: a dir standing in for a missing name can share it with another row", () => {
  const menu = profileMenu({ profiles: [{ dir: "Work" }, { dir: "Profile 2", name: "Work", email: "ana@acme.example" }], current: null });
  assert.deepEqual(menu.items.map((p) => [p.name, p.detail]), [["Work", "Work"], ["Work", "ana@acme.example"]]);
});

test("profileMenu: caps the list at MAX_PROFILES", () => {
  const profiles = Array.from({ length: MAX_PROFILES + 5 }, (_, i) => ({ dir: `P${i}`, name: `n${i}` }));
  const menu = profileMenu({ profiles, current: null });
  assert.equal(menu.items.length, MAX_PROFILES);
  assert.equal(menu.items.at(-1).dir, `P${MAX_PROFILES - 1}`);
});

test("profileMenu: null for an empty or missing list", () => {
  assert.equal(profileMenu({ profiles: [], current: null }), null);
  assert.equal(profileMenu({ profiles: null, current: null }), null);
  assert.equal(profileMenu({ profiles: [null, { dir: "" }], current: null }), null);
});

function writes(over = {}) {
  const log = [];
  const sh = { ...(over.sh ?? {}) };
  const actions = profileActions({
    shared: (k) => sh[k],
    setShared: (k, v) => { log.push([k, v]); sh[k] = v; },
    checking: () => Boolean(over.checking),
    now: () => 5000,
  });
  return { actions, log };
}

test("profileActions.pick: writes web.profile when the dir differs from the current one", () => {
  const { actions, log } = writes({ sh: { "web.profile": "Default" } });
  actions.pick("Profile 1");
  assert.deepEqual(log, [["web.profile", "Profile 1"]]);
});

test("profileActions.pick: the current dir, an empty one or a non-string writes nothing", () => {
  const { actions, log } = writes({ sh: { "web.profile": "Default" } });
  actions.pick("Default");
  actions.pick("");
  actions.pick(null);
  assert.deepEqual(log, []);
});

test("profileActions.refresh: writes a new seq above the last one", () => {
  const { actions, log } = writes({ sh: { "web.refresh": { seq: 9000 } } });
  actions.refresh();
  assert.deepEqual(log, [["web.refresh", { seq: 9001 }]]);
  assert.deepEqual(writes().actions.refresh(), undefined);
});

test("profileActions: no write while the mod is only being checked", () => {
  const { actions, log } = writes({ checking: true });
  actions.pick("P");
  actions.refresh();
  assert.deepEqual(log, []);
});
