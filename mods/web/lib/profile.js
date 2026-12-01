const isSet = (chosen) => typeof chosen === "string" && chosen !== "";

// The profile to pin when none is chosen yet: Chrome's last used one if listed, else the first.
export function profileToPin({ chosen, lastUsed, profiles }) {
  if (isSet(chosen)) return null;
  const dirs = (profiles ?? []).map((p) => p.dir);
  if (typeof lastUsed === "string" && dirs.includes(lastUsed)) return lastUsed;
  return dirs[0] ?? null;
}

export function profileName(profiles, dir) {
  return (profiles ?? []).find((p) => p.dir === dir)?.name ?? dir;
}
