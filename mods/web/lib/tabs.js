// store: {[tab]: {url, title, at}}
export function rememberTab(store, tab, { url, title }, now) {
  return { ...store, [tab]: { url, title, at: now } };
}

export function pruneTabs(store, liveTabIds) {
  const live = new Set(liveTabIds);
  const kept = {};
  const gone = [];
  for (const [tab, v] of Object.entries(store ?? {})) {
    if (live.has(tab)) kept[tab] = v;
    else gone.push(tab);
  }
  return { store: kept, gone };
}
