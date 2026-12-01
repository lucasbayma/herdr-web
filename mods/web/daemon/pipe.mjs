/** Split a buffer of NUL-terminated frames. `rest` is a trailing partial frame. */
export function splitFrames(buf) {
  const frames = [];
  let start = 0;
  for (let i = buf.indexOf(0); i !== -1; i = buf.indexOf(0, start)) {
    frames.push(buf.subarray(start, i).toString("utf8"));
    start = i + 1;
  }
  return { frames, rest: buf.subarray(start) };
}
