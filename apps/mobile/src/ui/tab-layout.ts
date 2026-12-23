/** The narrowest a tab may be, and the widest an open one grows. */
export const tabMin = 44;
export const tabOpen = 108;

/**
 * Widths of the tabs in a row `inner` points wide, with the `open` ones showing their names. They
 * depend on nothing that is measured, so no animation can feed back into them.
 */
export function tabWidths(inner: number, count: number, open: readonly number[]): number[] {
  'worklet';
  const shown = open.filter(
    (index, at) => index >= 0 && index < count && open.indexOf(index) === at,
  );
  const rest = count - shown.length;
  const wide = shown.length
    ? Math.max(tabMin, Math.min(tabOpen, (inner - rest * tabMin) / shown.length))
    : 0;
  const narrow = rest ? Math.max(tabMin, (inner - shown.length * wide) / rest) : 0;
  return Array.from({ length: count }, (_, index) => (shown.includes(index) ? wide : narrow));
}

/** The tab at `x` points from the left of the row, or -1. */
export function tabAt(widths: readonly number[], x: number): number {
  'worklet';
  let end = 0;
  for (let index = 0; index < widths.length; index++) {
    end += widths[index]!;
    if (x < end) return index;
  }
  return widths.length - 1;
}

/** How open the tab `index` is while the highlight is at `spot`. All shares add up to one. */
export function tabShare(spot: number, index: number): number {
  'worklet';
  return Math.max(0, 1 - Math.abs(spot - index));
}
