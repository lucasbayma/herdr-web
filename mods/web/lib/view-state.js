export function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const result = find(child, id);
    if (result) return result;
  }
  return null;
}

// The panel is open and shows the web block.
export function panelShown(root) {
  const panel = find(root, "panel");
  const body = find(root, "panel-body");
  return Boolean(panel && !panel.hidden && body?.active === "web");
}

export function hasWebBlock(root) {
  return Boolean(find(root, "panel-body")?.children?.some((c) => c?.id === "web"));
}

// The Herdr tab whose page should be live now, or null.
export function wantedTab({ root, focused, windowVisible }) {
  if (!windowVisible || !focused?.tab || !panelShown(root)) return null;
  return focused.tab;
}
