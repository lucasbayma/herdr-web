import { test } from "node:test";
import assert from "node:assert/strict";
import {
  secretMatches, parseLsofPids, parseLsofNames, parseLsappinfoPid, herdrPid, findPeerExe,
} from "../../daemon/auth.mjs";

const HERDR = "/Applications/Herdr.app/Contents/MacOS/Herdr";
const LSOF = "/usr/sbin/lsof";
const LSAPPINFO = "/usr/bin/lsappinfo";
const conn = (port) => [LSOF, "-nP", `-iTCP@127.0.0.1:${port}`, "-sTCP:ESTABLISHED", "-Fpn"].join(" ");
const txt = (pid) => [LSOF, "-nP", "-a", "-p", String(pid), "-d", "txt", "-Fn"].join(" ");
const APPINFO = [LSAPPINFO, "info", "-only", "pid", "-app", "Herdr"].join(" ");

// The connection under test: client 127.0.0.1:5555 (pid 200) -> server 127.0.0.1:9000 (pid 100).
const OWN = 100;
const PEER = 200;
const SERVER_END = "n127.0.0.1:9000->127.0.0.1:5555";
const CLIENT_END = "n127.0.0.1:5555->127.0.0.1:9000";
const HERDR_TXT = `p${PEER}\nftxt\nn${HERDR}\nftxt\nn/usr/lib/dyld\n`;
const lsofBoth = `p${OWN}\nf14\n${SERVER_END}\np${PEER}\nf9\n${CLIENT_END}\n`;

// A fake `run`: answers from a table keyed by the full command line, records every call.
function fakeRun(table) {
  const calls = [];
  const run = async (cmd, args) => {
    const key = [cmd, ...args].join(" ");
    calls.push(key);
    const out = table[key];
    if (out === undefined) throw new Error(`unexpected command: ${key}`);
    if (out instanceof Error) throw out;
    return out;
  };
  return { run, calls };
}

// findPeerExe on the fake table; `opts` overrides the defaults (an explicit undefined too).
async function find(table, opts = {}) {
  const { run, calls } = fakeRun(table);
  const { remotePort, ...rest } = { remotePort: 5555, ...opts };
  const exe = await findPeerExe(remotePort, { ownPid: OWN, serverPort: 9000, expectedPid: async () => PEER, run, ...rest });
  return { exe, calls };
}

test("secretMatches accepts exactly /<secret>", () => {
  assert.equal(secretMatches("/abc", "abc"), true);
  for (const url of ["/abcd", "/", "/abc/x", "/ab", "abc", "/abc?x=1", "/abc#", "//abc", "/ABC", ""]) {
    assert.equal(secretMatches(url, "abc"), false, url);
  }
  assert.equal(secretMatches("/", ""), false, "an empty secret never matches");
  assert.equal(secretMatches(undefined, "abc"), false);
  assert.equal(secretMatches("/abc", undefined), false);
});

test("parseLsofPids reads p lines only, once each", () => {
  assert.deepEqual(parseLsofPids("p123\nf5\np456\n"), [123, 456]);
  assert.deepEqual(parseLsofPids(""), []);
  assert.deepEqual(parseLsofPids("p12\nf3\np12\nf4\n"), [12]);
  assert.deepEqual(parseLsofPids("pabc\nf1\np0\nn/x\n"), []);
});

test("parseLsofNames groups n lines by pid", () => {
  assert.deepEqual(parseLsofNames(lsofBoth), new Map([[OWN, [SERVER_END.slice(1)]], [PEER, [CLIENT_END.slice(1)]]]));
  assert.deepEqual(parseLsofNames("n/orphan\np7\nf1\nna\nf2\nnb\npx\nnc\n"), new Map([[7, ["a", "b"]]]));
});

test("parseLsappinfoPid reads exactly one pid line", () => {
  assert.equal(parseLsappinfoPid('"pid"=21173\n'), 21173);
  for (const out of ["", "\n", '"pid"=0', '"pid"=1', '"pid"=abc', '"pid"=21173\n"pid"=5\n', 'pid=21173', '"LSBundlePath"="/x"']) {
    assert.equal(parseLsappinfoPid(out), null, JSON.stringify(out));
  }
});

test("herdrPid runs lsappinfo for the Herdr app and fails closed", async () => {
  const ok = fakeRun({ [APPINFO]: '"pid"=21173\n' });
  assert.equal(await herdrPid({ run: ok.run }), 21173);
  assert.deepEqual(ok.calls, [APPINFO]);
  assert.equal(await herdrPid({ run: fakeRun({ [APPINFO]: "" }).run }), null, "Herdr not running");
  assert.equal(await herdrPid({ run: fakeRun({ [APPINFO]: new Error("exit 1") }).run }), null);
});

test("findPeerExe returns the executable of the expected pid owning the client end", async () => {
  const { exe, calls } = await find({ [conn(5555)]: lsofBoth, [txt(PEER)]: HERDR_TXT });
  assert.equal(exe, HERDR);
  assert.deepEqual(calls, [conn(5555), txt(PEER)]);
});

test("findPeerExe ignores processes whose sockets merely mention the port", async () => {
  // pid 300 has another connection that touches port 5555, but not our 4-tuple.
  const out = `${lsofBoth}p300\nf3\nn127.0.0.1:7000->127.0.0.1:5555\nf4\nn127.0.0.1:5555->127.0.0.1:7000\n`;
  assert.equal((await find({ [conn(5555)]: out, [txt(PEER)]: HERDR_TXT })).exe, HERDR);
});

test("findPeerExe returns null when lsof lists only ownPid", async () => {
  const { exe, calls } = await find({ [conn(5555)]: `p${OWN}\nf14\n${SERVER_END}\n` });
  assert.equal(exe, null);
  assert.deepEqual(calls, [conn(5555)]);
});

test("findPeerExe fails closed", async (t) => {
  const cases = {
    "lsof fails": { [conn(5555)]: new Error("exit 1") },
    "no pid at all": { [conn(5555)]: "" },
    "ownPid not listed": { [conn(5555)]: `p${PEER}\nf9\n${CLIENT_END}\n` },
    "ownPid doesn't hold the server end": { [conn(5555)]: `p${OWN}\nf14\nn127.0.0.1:9001->127.0.0.1:5555\np${PEER}\nf9\n${CLIENT_END}\n` },
    "peer's socket goes to another server port": { [conn(5555)]: `p${OWN}\nf14\n${SERVER_END}\np${PEER}\nf9\nn127.0.0.1:5555->127.0.0.1:9001\n` },
    "two owners of the client end": { [conn(5555)]: `${lsofBoth}p300\nf5\n${CLIENT_END}\n` },
    "only ownPid owns the client end (self-connection)": { [conn(5555)]: `p${OWN}\nf13\n${CLIENT_END}\nf14\n${SERVER_END}\n` },
    "txt lookup fails": { [conn(5555)]: lsofBoth, [txt(PEER)]: new Error("exit 1") },
    "txt has no path": { [conn(5555)]: lsofBoth, [txt(PEER)]: `p${PEER}\n` },
    "txt is for another pid": { [conn(5555)]: lsofBoth, [txt(PEER)]: `p300\nftxt\nn${HERDR}\n` },
  };
  for (const [name, table] of Object.entries(cases)) {
    await t.test(name, async () => assert.equal((await find(table)).exe, null));
  }
  await t.test("owner isn't the expected pid", async () => {
    const { exe, calls } = await find({ [conn(5555)]: lsofBoth }, { expectedPid: async () => 999 });
    assert.equal(exe, null);
    assert.deepEqual(calls, [conn(5555)], "no txt lookup for the wrong pid");
  });
  for (const [name, expectedPid] of Object.entries({
    "expectedPid gives null (Herdr not running)": async () => null,
    "expectedPid throws": async () => { throw new Error("lsappinfo failed"); },
    "expectedPid gives ownPid": async () => OWN,
    "expectedPid gives a non-integer": async () => "200",
    "expectedPid missing": undefined,
  })) {
    await t.test(name, async () => {
      const { exe, calls } = await find({ [conn(5555)]: lsofBoth, [txt(PEER)]: HERDR_TXT }, { expectedPid });
      assert.equal(exe, null);
      assert.deepEqual(calls, [], "lsof never runs");
    });
  }
  await t.test("bad ports never run anything", async () => {
    for (const [remotePort, serverPort] of [[0, 9000], [-1, 9000], [65536, 9000], [1.5, 9000], ["5555", 9000], [undefined, 9000], [5555, undefined], [5555, 0], [5555, "9000"]]) {
      const { exe, calls } = await find({}, { remotePort, serverPort });
      assert.equal(exe, null, `${remotePort} ${serverPort}`);
      assert.deepEqual(calls, []);
    }
  });
});
