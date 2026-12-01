import fs from "node:fs/promises";
import path from "node:path";

/** Pixel size from a PNG IHDR or a JPEG SOFn marker; null if neither. */
export function imageDims(buf) {
  if (buf.length > 24 && buf[0] === 0x89 && buf[1] === 0x50) return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
  if (buf.length > 4 && buf[0] === 0xff && buf[1] === 0xd8) {
    let i = 2;
    while (i + 9 < buf.length) {
      if (buf[i] !== 0xff) { i++; continue; }
      const m = buf[i + 1];
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { h: buf.readUInt16BE(i + 5), w: buf.readUInt16BE(i + 7) };
      i += 2 + buf.readUInt16BE(i + 2);
    }
  }
  return null;
}

/**
 * Frame files `${tag}-${n}.${ext}` in `dir`, mode 600, newest `keep` per tag. Herdr's image()
 * caches by path, so every frame gets a path of its own. `write` resolves with `${prefix}/${file}`.
 */
export function createFrameStore({ dir, prefix, keep = 16 }) {
  const tags = new Map(); // tag -> {n, files, removals}
  let ready = null;
  const ensureDir = () => (ready ??= fs.mkdir(dir, { recursive: true, mode: 0o700 }));

  return {
    async write(tag, ext, buf) {
      let s = tags.get(tag);
      if (!s) tags.set(tag, (s = { n: 0, files: [], removals: [] }));
      const file = `${tag}-${++s.n}.${ext}`;
      s.files.push(file);
      while (s.files.length > keep) {
        const old = s.files.shift();
        s.removals.push(fs.rm(path.join(dir, old), { force: true }).catch(() => {}));
      }
      await ensureDir();
      await fs.writeFile(path.join(dir, file), buf, { mode: 0o600 });
      return `${prefix}/${file}`;
    },
    async drop(tag) {
      const s = tags.get(tag);
      if (!s) return;
      tags.delete(tag);
      await Promise.all(s.removals);
      await Promise.all(s.files.map((f) => fs.rm(path.join(dir, f), { force: true }).catch(() => {})));
    },
  };
}

/**
 * After a still, Chrome sends one more cast frame with the same pixels as before. Delivered as a
 * JPEG it would cover the sharp still. Each call answers "deliver this one?".
 */
export function createEchoFilter() {
  let stillOnTop = false;
  let stillHash = null;
  let castHash = null;
  return {
    cast(hash) {
      if (stillOnTop && hash === castHash) return false;
      castHash = hash;
      stillOnTop = false;
      return true;
    },
    still(hash) {
      if (stillOnTop && hash === stillHash) return false;
      stillOnTop = true;
      stillHash = hash;
      return true;
    },
  };
}

/** Unfocused and with no input for `after` ms: at most `fps` frames/s; else deliver now. */
export function slowGate({ now, focused, lastInputAt, lastDeliveredAt, fps = 10, after = 1000 }) {
  if (focused || now - lastInputAt < after) return { deliver: true };
  const gap = 1000 / fps;
  const elapsed = now - lastDeliveredAt;
  if (elapsed >= gap) return { deliver: true };
  return { deliver: false, waitMs: Math.ceil(gap - elapsed) };
}
