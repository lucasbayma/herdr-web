/** Collects emitted events; waitFor resolves with the first event (past or future) matching pred. */
export function recorder() {
  const events = [];
  const waiters = new Set();
  return {
    events,
    emit(ev) {
      events.push(ev);
      for (const w of [...waiters]) {
        if (w.pred(ev)) {
          waiters.delete(w);
          clearTimeout(w.timer);
          w.resolve(ev);
        }
      }
    },
    waitFor(pred, ms = 5000) {
      const hit = events.find(pred);
      if (hit) return Promise.resolve(hit);
      return new Promise((resolve, reject) => {
        const w = { pred, resolve };
        w.timer = setTimeout(() => {
          waiters.delete(w);
          reject(new Error(`no matching event within ${ms}ms (${events.length} seen)`));
        }, ms);
        waiters.add(w);
      });
    },
  };
}
