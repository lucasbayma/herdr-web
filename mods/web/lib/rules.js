export const DEFAULT_EXCLUDE = ["meet.google.com", "zoom.us", "teams.microsoft.com"];
export const LOCAL_HOSTS = ["localhost", "127.0.0.1", "0.0.0.0", "*.local"];

// "a.b" matches host a.b and any *.a.b; "*.x" matches only subdomains of x.
// Invalid or non-http(s) URLs count as excluded.
export function isExcluded(url, patterns) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return true;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return true;
  const host = u.hostname.toLowerCase();
  return patterns.some((raw) => {
    const p = String(raw).trim().toLowerCase();
    if (!p) return false;
    if (p.startsWith("*.")) return host.endsWith(p.slice(1));
    return host === p || host.endsWith("." + p);
  });
}

// An http(s) URL whose host is this computer's (or a .local name).
export function isLocal(url) {
  try {
    const u = new URL(url);
    if (u.protocol !== "http:" && u.protocol !== "https:") return false;
  } catch {
    return false;
  }
  return isExcluded(url, LOCAL_HOSTS);
}
