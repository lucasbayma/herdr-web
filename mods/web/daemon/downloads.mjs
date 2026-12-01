import fs from "node:fs/promises";
import path from "node:path";

const MAX_NAME = 200;

/** A file name that is safe to create in the downloads folder: no path, no `:`, no control chars, no leading dots. */
export function safeName(name) {
  const base = String(name ?? "").split(/[/\\]/).pop();
  let n = base.replace(/[:\u0000-\u001f\u007f]/g, "").replace(/^\.+/, "").trim();
  if (n.length > MAX_NAME) {
    const ext = path.extname(n).slice(0, 20);
    n = n.slice(0, MAX_NAME - ext.length) + ext;
  }
  return n || "download";
}

/** `a.pdf`, then `a (1).pdf`, `a (2).pdf`...: the first name `taken` does not claim. */
export function uniqueName(name, taken) {
  if (!taken(name)) return name;
  const ext = path.extname(name);
  const stem = name.slice(0, name.length - ext.length);
  for (let i = 1; ; i++) {
    const n = `${stem} (${i})${ext}`;
    if (!taken(n)) return n;
  }
}

// Moves src into destDir under a name nobody has, never replacing a file: a hard link fails with
// EEXIST where a rename would overwrite. Across file systems (EXDEV) it copies with COPYFILE_EXCL.
async function place(src, destDir, name) {
  const claimed = new Set();
  for (;;) {
    const exists = await fs.readdir(destDir).then((l) => new Set(l), () => new Set());
    const final = uniqueName(name, (n) => exists.has(n) || claimed.has(n));
    const dest = path.join(destDir, final);
    try {
      try {
        await fs.link(src, dest);
      } catch (e) {
        if (e.code !== "EXDEV") throw e;
        await fs.copyFile(src, dest, fs.constants.COPYFILE_EXCL);
      }
    } catch (e) {
      if (e.code === "EEXIST") { claimed.add(final); continue; }
      throw e;
    }
    await fs.unlink(src);
    return { name: final, path: dest };
  }
}

/**
 * Chrome's downloads: Chrome writes each to tmpDir/<guid>; when one completes it moves to destDir
 * under a unique name and `emit` gets {ev:"download", name, path, state:"done"} (or "failed").
 * `ready` resolves when Chrome has been told where to put them.
 */
export function createDownloads({ browser, tmpDir, destDir, emit, log = () => {} }) {
  const names = new Map(); // guid -> the name the server suggested
  const ready = (async () => {
    await fs.mkdir(tmpDir, { recursive: true, mode: 0o700 });
    await fs.mkdir(destDir, { recursive: true });
    await browser.send("Browser.setDownloadBehavior", { behavior: "allowAndName", downloadPath: tmpDir, eventsEnabled: true });
  })();
  ready.catch((e) => log(`downloads: ${e.message}`));

  const finish = async (guid, state) => {
    const name = safeName(names.get(guid));
    names.delete(guid);
    const src = path.join(tmpDir, guid);
    if (state === "canceled") {
      await fs.rm(src, { force: true });
      emit({ ev: "download", name, path: "", state: "failed" });
      return;
    }
    try {
      const placed = await place(src, destDir, name);
      emit({ ev: "download", name: placed.name, path: placed.path, state: "done" });
    } catch (e) {
      log(`download not moved: ${e.code ?? e.message}`);
      await fs.rm(src, { force: true }).catch(() => {});
      emit({ ev: "download", name, path: "", state: "failed" });
    }
  };

  const offs = [
    browser.on("Browser.downloadWillBegin", ({ guid, suggestedFilename }) => {
      if (typeof guid === "string") names.set(guid, suggestedFilename);
    }),
    browser.on("Browser.downloadProgress", ({ guid, state }) => {
      if (typeof guid !== "string" || (state !== "completed" && state !== "canceled")) return;
      finish(guid, state).catch((e) => log(`download: ${e.message}`));
    }),
  ];

  return {
    ready,
    close() {
      for (const off of offs) off();
    },
  };
}
