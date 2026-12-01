export const SETTLE_MS = 250;
// A gesture whose frames still show the root where it started this long after the wheel that
// first moved the prediction is scrolling something inside the page: no shift for it. Past the
// study's input-to-frame latency (p95 75-124 ms to onEvent on an animated page, whose frames keep
// the old position until Chrome applies the wheel), and under SETTLE_MS.
export const INNER_MS = 150;

// Predicted scroll position while the real frame catches up. Only when the root scrolls
// (maxY > 0), and not for a gesture an inner scroller takes. A gesture ends SETTLE_MS after its
// last wheel (settle), or at reset.
export function createOptimistic() {
  let predY = null;
  let last = 0; // the gesture's last wheel
  let startSy = null; // the root's position when the gesture began
  let movedAt = null; // when the prediction first left startSy
  let rootMoved = false; // a frame showed the root away from startSy: the root is scrolling
  let off = false; // an inner scroller has this gesture

  const end = () => {
    predY = null;
    startSy = null;
    movedAt = null;
    rootMoved = false;
    off = false;
  };

  return {
    // -> whether the predicted position moved (the view redraws only then).
    wheel(dy, topSy, maxY, nowMs) {
      if (off) {
        last = nowMs;
        return false;
      }
      if (!(maxY > 0) || typeof topSy !== "number") return false;
      if (predY === null) startSy = topSy;
      const before = predY ?? topSy;
      predY = Math.min(Math.max(before + dy, 0), maxY);
      last = nowMs;
      if (movedAt === null && predY !== startSy) movedAt = nowMs;
      return predY !== before;
    },
    // A frame of this page, its root at `sy`. -> true when it turned the shift off (redraw).
    frame(sy, nowMs) {
      if (off || predY === null || rootMoved || movedAt === null || typeof sy !== "number") return false;
      if (sy !== startSy) {
        rootMoved = true;
        return false;
      }
      if (nowMs - movedAt < INNER_MS || predY === startSy) return false;
      predY = null;
      off = true;
      return true;
    },
    offset(layerSy) {
      return predY === null ? 0 : layerSy - predY;
    },
    // ms until settle can end the gesture, or null when there is none.
    wait(nowMs) {
      if (predY === null && !off) return null;
      return Math.max(0, SETTLE_MS - (nowMs - last));
    },
    // -> whether it snapped back to the frames (redraw).
    settle(nowMs) {
      if ((predY === null && !off) || nowMs - last < SETTLE_MS) return false;
      const snapped = predY !== null;
      end();
      return snapped;
    },
    reset() {
      end();
    },
  };
}
