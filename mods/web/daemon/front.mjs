// Which tab of Chrome's one window is in front. Chrome treats a page as visible, and never
// throttles it, while it is the tab in front or has focus emulation on. A page the panel hides must
// be a background tab (sound keeps playing, timers and animation frames slow down), so a hidden
// surface loses its focus emulation and a blank "parking" tab goes in front. A shown surface is
// activated and gets focus emulation back.
//
// A new tab comes in front (Chrome puts it there), and settle() activates the shown page again.
// Chrome then sizes that page's surface anew from its window, under the page's viewport override,
// so the page is called back (`back`) to send its override again.
//
// One Front per Browser, and its calls run one at a time, in order. The parking tab is never a
// page of any Herdr tab: it has no opener, so the popup router lets it run, and pages.mjs never
// hears of it.

const fronts = new WeakMap();

export function frontOf(browser) {
  let front = fronts.get(browser);
  if (!front) fronts.set(browser, (front = new Front(browser)));
  return front;
}

class Front {
  #b;
  #shown = new Map(); // key (a page) -> {targetId it wants in front, back: called when settle puts it back there}
  #parking = null; // targetId of the blank tab
  #queue = Promise.resolve();
  #warned = false;

  constructor(browser) {
    this.#b = browser;
    // The parking tab can go away: Chrome restarts are a new Browser, but its window may close.
    browser.on("Target.targetDestroyed", ({ targetId }) => {
      if (targetId === this.#parking) this.#parking = null;
    });
  }

  /** `key` shows `targetId`: activates it. `back()` must not throw. Never rejects. */
  show(key, targetId, log, back = null) {
    this.#shown.set(key, { targetId, back });
    return this.#run(async () => {
      if (this.#shown.get(key)?.targetId !== targetId) return; // hidden or switched again meanwhile
      await this.#b.send("Target.activateTarget", { targetId }).catch((e) => this.#warn(log, "activate", e));
    });
  }

  /**
   * `key` is hidden: parks the blank tab in front, unless some page is shown by now. A hide that
   * lands after the next show never takes the front back.
   */
  hide(key, log) {
    this.#shown.delete(key);
    return this.#run(async () => {
      if (this.#shown.size > 0) return;
      await this.#park().catch((e) => this.#warn(log, "park", e));
    });
  }

  /**
   * A new tab came to the front (Chrome puts it there): put things back as they were. The page
   * that is shown goes in front again and is called back, or the parking tab goes in front when
   * none is shown.
   */
  settle(log) {
    return this.#run(async () => {
      const [shown] = [...this.#shown.values()].reverse();
      if (!shown) {
        await this.#park().catch((e) => this.#warn(log, "park", e));
        return;
      }
      await this.#b.send("Target.activateTarget", { targetId: shown.targetId }).catch((e) => this.#warn(log, "activate", e));
      shown.back?.();
    });
  }

  forget(key) {
    this.#shown.delete(key);
  }

  #run(fn) {
    const next = this.#queue.then(fn, fn);
    this.#queue = next.catch(() => {});
    return next.catch(() => {});
  }

  async #park() {
    for (let tries = 0; ; tries++) {
      if (!this.#parking) {
        const { targetId } = await this.#b.send("Target.createTarget", { url: "about:blank", background: true });
        this.#parking = targetId;
      }
      try {
        await this.#b.send("Target.activateTarget", { targetId: this.#parking });
        return;
      } catch (e) {
        this.#parking = null; // gone: make another once
        if (tries > 0) throw e;
      }
    }
  }

  #warn(log, what, e) {
    if (this.#warned) return;
    this.#warned = true;
    log(`tab order (${what}): ${e?.message ?? e}`);
  }
}
