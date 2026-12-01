const DEFAULT_NARROW = 368;

export function widthToggle(panelNode, narrowPx) {
  const size = panelNode?.size ?? {};
  if (size.weight) return { resize: { id: "panel", px: narrowPx ?? DEFAULT_NARROW } };
  return { resize: { id: "panel", weight: 3 }, saveNarrowPx: size.px ?? DEFAULT_NARROW };
}
