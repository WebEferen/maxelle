/** Scrolling goes through the three situations. Without motion or room only the buttons do. */
export function showComputers(section: HTMLElement, still: MediaQueryList): void {
  const pin = section.querySelector<HTMLElement>('.places')!;
  const buttons = [...section.querySelectorAll<HTMLButtonElement>('.places-list button')];
  const fits = matchMedia('(min-height: 800px), (min-width: 861px) and (min-height: 600px)');
  const pinned = () => fits.matches && !still.matches;
  let mode = -1;

  function set(next: number): void {
    if (next === mode) return;
    mode = next;
    section.dataset.mode = String(next + 1);
    buttons.forEach((button, index) => button.setAttribute('aria-pressed', String(index === next)));
  }
  const room = () => section.offsetHeight - pin.offsetHeight;
  const start = () =>
    section.getBoundingClientRect().top + scrollY - parseFloat(getComputedStyle(pin).top || '0');
  function follow(): void {
    if (!pinned()) return;
    const part = (scrollY - start()) / room();
    set(Math.min(Math.max(Math.floor(part * buttons.length), 0), buttons.length - 1));
  }
  let queued = false;
  addEventListener(
    'scroll',
    () => {
      if (queued) return;
      queued = true;
      requestAnimationFrame(() => {
        queued = false;
        follow();
      });
    },
    { passive: true },
  );
  buttons.forEach((button, index) =>
    button.addEventListener('click', () => {
      if (!pinned()) return set(index);
      scrollTo({ top: start() + (room() * (index + 0.5)) / buttons.length, behavior: 'smooth' });
    }),
  );
  const settle = () => {
    section.toggleAttribute('data-pinned', pinned());
    set(Math.max(mode, 0));
    follow();
  };
  still.addEventListener('change', settle);
  fits.addEventListener('change', settle);
  settle();
}
