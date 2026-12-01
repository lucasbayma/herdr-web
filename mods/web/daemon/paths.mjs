import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const HOME = os.homedir();
const SUPPORT = path.join(HOME, "Library", "Application Support");

export const CHROME_ROOT = path.join(SUPPORT, "Google", "Chrome");
export const CHROME_BIN = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
export const STATE_DIR = path.join(SUPPORT, "herdr-web");
export const CACHE_DIR = path.join(HOME, "Library", "Caches", "herdr-web");
export const FRAMES_DIR = path.join(HOME, ".config", "herdr-app", "mods", "web", ".frames");
export const FRAMES_PREFIX = "mods/web/.frames";
export const DOWNLOADS_DIR = path.join(HOME, "Downloads");

export async function ensurePrivateDir(dir) {
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  await fs.chmod(dir, 0o700);
}
