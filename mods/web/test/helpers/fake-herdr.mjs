// A stand-in for Herdr's `herdr` module, for Node tests of mod files (link.js). Each export calls
// the test's own function from globalThis.fakeHerdr; see test/unit/link.test.js.
const call = (name) => (...args) => globalThis.fakeHerdr[name](...args);
export const readTextFile = call("readTextFile");
export const appHome = call("appHome");
export const setShared = call("setShared");
export const run = call("run");
export const layout = call("layout");
