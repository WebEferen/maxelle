/** Waits for moving switch thumbs, so a redraw never cuts their transition short. */
export async function switchesSettled(): Promise<void> {
  const moving = document
    .getAnimations()
    .filter((animation) =>
      (animation.effect as KeyframeEffect | null)?.target?.matches('.jx-toggle__track'),
    );
  if (moving.length) await Promise.allSettled(moving.map((animation) => animation.finished));
}
