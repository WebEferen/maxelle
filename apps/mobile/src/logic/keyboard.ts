/** The most of a window the keyboard may take. More than that is a wrong report. */
const most = 0.62;

/**
 * How much of the bottom of the window the keyboard covers. iOS at times reports a keyboard that
 * starts at the very top, and room made for that would push the whole screen under its header.
 */
export function keyboardRoom(
  frame: { screenY: number; height: number } | undefined,
  window: number,
): number {
  if (!frame || !(frame.height > 0) || frame.screenY >= window) return 0;
  const over = window - frame.screenY;
  const believable = over <= window * most;
  return Math.round(Math.min(believable ? over : frame.height, window * most));
}
