const line = 120;

/**
 * The section being read: the last one that starts above the line near the top. Towards the end of
 * the page the line moves down, because the last sections are too short to reach the top.
 */
export function sectionAt(tops: readonly number[], height: number, left: number): number {
  const reach = Math.max(line, height - left);
  return Math.max(
    0,
    tops.findLastIndex((top) => top <= reach),
  );
}
