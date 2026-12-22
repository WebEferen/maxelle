export const dragThreshold = 6;

export const startsDrag = (dx: number, dy: number) => Math.hypot(dx, dy) >= dragThreshold;

/** Pixels to scroll per frame when the pointer is near the top or bottom edge. */
export function edgeScroll(y: number, height: number, edge = 56, fastest = 14): number {
  if (y < edge) return -Math.ceil((fastest * (edge - Math.max(y, 0))) / edge);
  if (y > height - edge) return Math.ceil((fastest * (Math.min(y, height) - height + edge)) / edge);
  return 0;
}
