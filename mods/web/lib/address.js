export function normalizeUrl(text) {
  const t = String(text ?? "").trim();
  if (!t) return null;
  if (/^https?:\/\//i.test(t)) return t;
  if (/^(localhost|[^\s/:]+:\d+)([/?#]\S*)?$/i.test(t)) return `http://${t}`;
  if (/^[^\s]+\.[^\s]+$/.test(t)) return `https://${t}`;
  return `https://www.google.com/search?q=${encodeURIComponent(t)}`;
}

export function pushRecent(list, url, max = 8) {
  if (!url || url === "about:blank") return list ?? [];
  return [url, ...(list ?? []).filter((u) => u !== url)].slice(0, max);
}
