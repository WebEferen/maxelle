/**
 * Replacing a button between press and release would lose the click, so redraws wait for the
 * release. Only the primary button counts, and a release the web view never delivers (a native
 * context menu, a scrollbar or link drag, a popup) must not hold redraws for good.
 */
export interface PressHold {
  /** True while a primary press is down and its release has not been seen. */
  readonly pressed: boolean;
  /**
   * Call before drawing. Returns true when the draw must wait; it is replayed after the release.
   * `whilePressed` draws that are meant to happen during a press, such as a drag unfolding a group.
   */
  hold(background: boolean, whilePressed?: boolean): boolean;
}

export function installPressHold(
  redraw: (background: boolean) => void,
  doc: Document = document,
  win: Window = window,
): PressHold {
  let pressed = false;
  let postponed = false;
  // A held foreground draw is replayed as one, so identical markup is still redrawn.
  let foreground = false;

  function release() {
    pressed = false;
    if (!postponed) return;
    postponed = false;
    const background = !foreground;
    foreground = false;
    // After the click that follows this release, so the button is still there for it.
    setTimeout(() => redraw(background));
  }

  doc.addEventListener(
    'pointerdown',
    (event) => {
      if (event.isPrimary && event.button === 0) pressed = true;
    },
    true,
  );
  for (const type of ['pointerup', 'pointercancel'])
    doc.addEventListener(
      type,
      (event) => {
        const pointer = event as PointerEvent;
        // Another button coming up while the primary one is still held is not the release.
        if (type === 'pointerup' && pointer.button !== 0 && pointer.buttons & 1) return;
        release();
      },
      true,
    );
  for (const type of ['contextmenu', 'dragstart', 'keydown'])
    doc.addEventListener(type, release, true);
  win.addEventListener('blur', release);
  // The button is up, so its release was missed.
  doc.addEventListener(
    'pointermove',
    (event) => {
      if (pressed && !event.buttons) release();
    },
    true,
  );

  return {
    get pressed() {
      return pressed;
    },
    hold(background, whilePressed = false) {
      if (!pressed) return false;
      if (whilePressed) {
        // This draw shows everything postponed so far.
        postponed = false;
        foreground = false;
        return false;
      }
      postponed = true;
      if (!background) foreground = true;
      return true;
    },
  };
}
