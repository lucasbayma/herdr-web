import test from "node:test";
import assert from "node:assert/strict";
import { splitFrames } from "../../daemon/pipe.mjs";

test("one complete frame", () => {
  const { frames, rest } = splitFrames(Buffer.from('{"a":1}\0'));
  assert.deepEqual(frames, ['{"a":1}']);
  assert.equal(rest.length, 0);
});

test("two frames in one buffer", () => {
  const { frames, rest } = splitFrames(Buffer.from('{"a":1}\0{"b":2}\0'));
  assert.deepEqual(frames, ['{"a":1}', '{"b":2}']);
  assert.equal(rest.length, 0);
});

test("frame split across two calls", () => {
  const first = splitFrames(Buffer.from('{"a":'));
  assert.deepEqual(first.frames, []);
  const second = splitFrames(Buffer.concat([first.rest, Buffer.from('1}\0{"b"')]));
  assert.deepEqual(second.frames, ['{"a":1}']);
  assert.equal(second.rest.toString(), '{"b"');
});

test("empty buffer", () => {
  const { frames, rest } = splitFrames(Buffer.alloc(0));
  assert.deepEqual(frames, []);
  assert.equal(rest.length, 0);
});
