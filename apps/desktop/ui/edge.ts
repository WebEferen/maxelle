/** The light around the screen while an agent works in the apps of this computer. */
const edge = document.querySelector<HTMLElement>('#edge');
const shine = (light: unknown) => {
  if (edge && typeof light === 'string') edge.dataset.light = light;
};
// It opens only when work begins. The first state is drawn once so that it can fade in.
requestAnimationFrame(() => edge?.dataset.light ?? shine('works'));
void globalThis.__TAURI__?.event?.listen?.('edge-light', ({ payload }) => shine(payload));

export {};
