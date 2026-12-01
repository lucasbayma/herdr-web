// Within 1 CSS px is the same size: at a fractional scale casts say 368.333 where a still says 368.
const sameSize = (a, b) => Math.abs(a.w - b.w) <= 1 && Math.abs(a.h - b.h) <= 1;

// Newest last, at most `max`. A frame of another size starts a fresh stack.
export function pushLayer(layers, frame, max = 3) {
  const top = layers[layers.length - 1];
  if (top && !sameSize(top, frame)) return [frame];
  return [...layers, frame].slice(-max);
}

export function acceptFrame(frame, { tab }) {
  return frame?.tab === tab;
}
