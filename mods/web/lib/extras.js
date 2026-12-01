// The panel's extras, apart from Herdr: restart messages, download notices and the Finder strip,
// ⤢'s stored width, ⤴'s address and the profile menu's rows and writes. main.js and ui/ act on these.
// Imports nothing from herdr or gpui.
import { isHttp } from "./panel.js";
import { nextSeq } from "./reply.js";
import {
  RESTART_CRASH, RESTART_PROFILE, RESTART_REFRESH, RESTART_SCALE, DOWNLOAD_DONE, DOWNLOAD_FAILED,
} from "../ui/copy.js";

export const STRIP_MS = 10000; // the download strip stays this long
export const MAX_PROFILES = 50;

const RESTARTS = new Map([
  ["crash", RESTART_CRASH],
  ["profile", RESTART_PROFILE],
  ["refresh", RESTART_REFRESH],
  ["scale", RESTART_SCALE],
]);

// What the page area says while Chrome restarts for `reason`, or null.
export function restartMessage(reason) {
  return RESTARTS.get(reason) ?? null;
}

// A `download` event -> the notify() it gets, or null.
export function downloadNotice(ev) {
  const body = typeof ev?.name === "string" ? ev.name : "";
  if (ev?.state === "done") return { title: DOWNLOAD_DONE, body, level: "success" };
  if (ev?.state === "failed") return { title: DOWNLOAD_FAILED, body, level: "error" };
  return null;
}

// Whether "Show in Finder" may reveal `path`: a file inside ~/Downloads, by its absolute path
// (no `.` or `..` steps, no control characters).
export function revealable(path, home) {
  if (typeof path !== "string" || typeof home !== "string" || !home.startsWith("/")) return false;
  const dir = `${home.replace(/\/+$/, "")}/Downloads/`;
  if (!path.startsWith(dir) || path.length === dir.length) return false;
  if (/[\u0000-\u001f\u007f]/.test(path)) return false;
  return path.slice(dir.length).split("/").every((step) => step !== "" && step !== "." && step !== "..");
}

// The address ⤴ opens in Chrome: the page's, or under a login popup the tab's own; http(s) only.
export function chromeUrl(page, remembered) {
  const url = page?.popup ? remembered : page?.url;
  return isHttp(url) ? url : null;
}

// localStorage's narrowPx -> a width in px, or null.
export function storedPx(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : null;
}

// The profile menu's rows: the listed profiles (bad rows dropped, the dir standing in for a
// missing name, the current one marked), or null when none is listed. Rows that share a name get a
// second key, `detail`: the account's email, or the dir when the row has none or shares it too.
export function profileMenu({ profiles, current }) {
  const text = (v) => (typeof v === "string" && v !== "" ? v : null);
  const rows = (Array.isArray(profiles) ? profiles : [])
    .filter((p) => typeof p?.dir === "string" && p.dir !== "")
    .slice(0, MAX_PROFILES)
    .map((p) => ({ dir: p.dir, name: text(p.name) ?? p.dir, email: text(p.email), current: p.dir === current }));
  const items = rows.map((r) => {
    const namesakes = rows.filter((o) => o !== r && o.name === r.name);
    const detail = !namesakes.length ? null : r.email && !namesakes.some((o) => o.email === r.email) ? r.email : r.dir;
    return { dir: r.dir, name: r.name, detail, current: r.current };
  });
  return items.length ? { items } : null;
}

// What the profile menu's rows write to Herdr's shared state (the panel takes them from there):
// a profile other than the chosen one, and "Trazer logins do Chrome". Nothing is written while
// the mod is only being checked.
export function profileActions({ shared, setShared, checking, now = Date.now }) {
  return {
    pick(dir) {
      if (checking() || typeof dir !== "string" || dir === "") return;
      const chosen = shared("web.profile");
      if (dir !== chosen) setShared("web.profile", dir);
    },
    refresh() {
      if (checking()) return;
      setShared("web.refresh", { seq: nextSeq(shared("web.refresh"), now()) });
    },
  };
}
