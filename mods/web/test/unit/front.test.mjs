import test from "node:test";
import assert from "node:assert/strict";
import { frontOf } from "../../daemon/front.mjs";

// A Chrome that records every call. createTarget makes parking tabs PARK1, PARK2, ...;
// activateTarget fails for the ids in `gone`; with `held`, every call waits until the test
// answers it (`answer()` answers the oldest one waiting).
function fakeBrowser() {
  const listeners = new Map();
  let parks = 0;
  const waiting = [];
  const b = {
    calls: [],
    gone: new Set(),
    held: false,
    on(event, fn) {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event).add(fn);
      return () => listeners.get(event).delete(fn);
    },
    fire(event, params) {
      for (const fn of listeners.get(event) ?? []) fn(params);
    },
    send(method, params) {
      b.calls.push({ method, params });
      const reply = () => {
        if (method === "Target.createTarget") return Promise.resolve({ targetId: `PARK${++parks}` });
        if (method === "Target.activateTarget" && b.gone.has(params.targetId)) {
          return Promise.reject(new Error("No target with given id found"));
        }
        return Promise.resolve({});
      };
      if (!b.held) return reply();
      return new Promise((resolve, reject) => waiting.push(() => reply().then(resolve, reject)));
    },
    answer() {
      waiting.shift()?.();
    },
    get waiting() {
      return waiting.length;
    },
    // What Chrome was asked, in order: "T1" for an activation, "new" for a parking tab made.
    get order() {
      return b.calls.map((c) => (c.method === "Target.createTarget" ? "new" : c.params.targetId));
    },
  };
  return b;
}

const ticks = async () => { for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r)); };

test("a shown page is activated; hidden, the parking tab is made and goes in front", async () => {
  const b = fakeBrowser();
  const front = frontOf(b);
  await front.show("A", "T1", () => {});
  await front.hide("A", () => {});
  assert.deepEqual(b.order, ["T1", "new", "PARK1"]);
  assert.deepEqual(b.calls[1].params, { url: "about:blank", background: true });
  await front.show("A", "T1", () => {});
  await front.hide("A", () => {});
  assert.deepEqual(b.order, ["T1", "new", "PARK1", "T1", "PARK1"], "the parking tab is made once");
});

test("one Front per browser", () => {
  const b = fakeBrowser();
  assert.equal(frontOf(b), frontOf(b));
  assert.notEqual(frontOf(b), frontOf(fakeBrowser()));
});

// The mod switches from page A to page B: it hides A and shows B, in either order or at once.
for (const [name, steps] of [
  ["hide A, then show B", (f) => [f.hide("A", () => {}), f.show("B", "T2", () => {})]],
  ["show B, then hide A", (f) => [f.show("B", "T2", () => {}), f.hide("A", () => {})]],
]) {
  test(`switching pages (${name}): B ends in front and the parking tab never does`, async () => {
    const b = fakeBrowser();
    const front = frontOf(b);
    await front.show("A", "T1", () => {});
    await Promise.all(steps(front));
    assert.deepEqual(b.order, ["T1", "T2"]);
  });
}

test("a late hide of the old page never takes the front from the next one", async () => {
  const b = fakeBrowser();
  const front = frontOf(b);
  await front.show("A", "T1", () => {});
  await front.show("B", "T2", () => {});
  await front.hide("A", () => {}); // lands long after B's show
  assert.deepEqual(b.order, ["T1", "T2"]);
});

test("Chrome is asked one call at a time, in the order the calls came", async () => {
  const b = fakeBrowser();
  const front = frontOf(b);
  b.held = true;
  const done = [front.show("A", "T1", () => {}), front.show("B", "T2", () => {})];
  await ticks();
  assert.deepEqual([b.order, b.waiting], [["T1"], 1], "the second waits for the first's answer");
  b.answer();
  await ticks();
  assert.deepEqual(b.order, ["T1", "T2"]);
  b.answer();
  await Promise.all(done);
});

test("a show hidden again before its turn asks Chrome nothing; the hide parks", async () => {
  const b = fakeBrowser();
  const front = frontOf(b);
  b.held = true;
  const busy = front.hide("X", () => {}); // nothing is shown: it parks
  await ticks(); // its call is in flight
  const shown = front.show("A", "T1", () => {});
  const hidden = front.hide("A", () => {});
  b.held = false;
  b.answer();
  await Promise.all([busy, shown, hidden]);
  assert.deepEqual(b.order, ["new", "PARK1", "PARK1"]);
});

test("a show switched to another target before its turn activates only the newer one", async () => {
  const b = fakeBrowser();
  const front = frontOf(b);
  b.held = true;
  const busy = front.hide("X", () => {});
  await ticks();
  const first = front.show("A", "T1", () => {});
  const second = front.show("A", "T1b", () => {}); // a login popup closed, say: same key, another target
  b.held = false;
  b.answer();
  await Promise.all([busy, first, second]);
  assert.deepEqual(b.order, ["new", "PARK1", "T1b"]);
});

test("settle follows what is shown when its turn comes, in either order", async () => {
  const b = fakeBrowser();
  const front = frontOf(b);
  // Nothing shown when settle is asked, A shown by its turn: A is activated, nothing parks.
  await Promise.all([front.settle(() => {}), front.show("A", "T1", () => {})]);
  assert.deepEqual(b.order, ["T1", "T1"]);
  // A shown when settle is asked, hidden by its turn: the parking tab goes in front.
  await Promise.all([front.settle(() => {}), front.hide("A", () => {})]);
  assert.deepEqual(b.order.slice(2), ["new", "PARK1", "PARK1"]);
});

test("settle puts the shown page back in front, or the parking tab when none is shown", async () => {
  const b = fakeBrowser();
  const front = frontOf(b);
  await front.settle(() => {});
  assert.deepEqual(b.order, ["new", "PARK1"]);
  await front.show("A", "T1", () => {});
  await front.settle(() => {});
  assert.deepEqual(b.order.slice(2), ["T1", "T1"]);
});

test("forget drops a page without asking Chrome anything", async () => {
  const b = fakeBrowser();
  const front = frontOf(b);
  await front.show("A", "T1", () => {});
  front.forget("A");
  assert.deepEqual(b.order, ["T1"]);
  await front.settle(() => {});
  assert.deepEqual(b.order, ["T1", "new", "PARK1"], "A is no longer shown");
});

test("a parking tab that is gone is made again once, and nothing is logged", async () => {
  const b = fakeBrowser();
  const front = frontOf(b);
  const logs = [];
  await front.hide("A", (m) => logs.push(m));
  b.gone.add("PARK1"); // closed behind the Front's back, with no targetDestroyed seen
  await front.hide("A", (m) => logs.push(m));
  assert.deepEqual(b.order, ["new", "PARK1", "PARK1", "new", "PARK2"]);
  assert.deepEqual(logs, []);
});

test("a parking tab Chrome reports destroyed is made again without a failed activation", async () => {
  const b = fakeBrowser();
  const front = frontOf(b);
  await front.hide("A", () => {});
  b.fire("Target.targetDestroyed", { targetId: "PARK1" });
  b.fire("Target.targetDestroyed", { targetId: "T7" }); // another tab: the parking tab is kept track of
  await front.hide("A", () => {});
  assert.deepEqual(b.order, ["new", "PARK1", "new", "PARK2"]);
});

test("parking is tried twice at most; the failure is logged once per Front, and nothing rejects", async () => {
  const b = fakeBrowser();
  const front = frontOf(b);
  const logs = [];
  const log = (m) => logs.push(m);
  b.gone.add("PARK1").add("PARK2").add("PARK3").add("PARK4").add("T1");
  await front.hide("A", log);
  assert.deepEqual(b.order, ["new", "PARK1", "new", "PARK2"], "one retry");
  await front.settle(log);
  await front.show("A", "T1", log);
  assert.deepEqual(logs, ["tab order (park): No target with given id found"]);
  const other = fakeBrowser();
  other.gone.add("T1");
  await frontOf(other).show("A", "T1", log);
  assert.deepEqual(logs.slice(1), ["tab order (activate): No target with given id found"], "another Chrome logs its own");
});

// A new tab was in front: Chrome sizes the shown page's surface anew when settle activates it again,
// so the page is called back to put its own size back.
test("settle calls the shown page back after activating it; show, hide and parking never do", async () => {
  const b = fakeBrowser();
  const front = frontOf(b);
  const backs = [];
  await front.show("A", "T1", () => {}, () => backs.push(["A", b.order.length]));
  await front.hide("A", () => {});
  await front.settle(() => {});
  assert.deepEqual(backs, [], "not shown: not called");
  await front.show("A", "T1", () => {}, () => backs.push(["A", b.order.length]));
  assert.deepEqual(backs, []);
  await front.settle(() => {});
  assert.deepEqual(backs, [["A", b.order.length]], "once, after its activation went out");
  assert.equal(b.order.at(-1), "T1");
});

test("settle calls back the page shown when its turn comes, with its newest callback", async () => {
  const b = fakeBrowser();
  const front = frontOf(b);
  const backs = [];
  await front.show("A", "T1", () => {}, () => backs.push("A old"));
  await Promise.all([front.settle(() => {}), front.show("A", "T1", () => {}, () => backs.push("A new"))]);
  await Promise.all([front.settle(() => {}), front.hide("A", () => {}), front.show("B", "T2", () => {}, () => backs.push("B"))]);
  assert.deepEqual(backs, ["A new", "B"]);
});

test("settle calls the page back even when its activation failed", async () => {
  const b = fakeBrowser();
  const front = frontOf(b);
  let backs = 0;
  await front.show("A", "T1", () => {}, () => backs++);
  b.gone.add("T1");
  await front.settle(() => {});
  assert.equal(backs, 1);
});
