// The slides on the whole screen.
import { pageSvg, type Scene, type SvgOptions } from '@maxelle/core';

export function present(
  host: HTMLElement,
  scene: Scene,
  start: number,
  options: SvgOptions,
  closed: (at: number) => void,
): () => void {
  const dialog = document.createElement('dialog');
  dialog.className = 'scn-show';
  dialog.setAttribute('aria-label', 'Presentation. Arrows move between slides, Escape ends.');
  dialog.innerHTML =
    '<div class="scn-show-screen" tabindex="0"><div class="scn-show-page" role="img"></div><p class="scn-show-count" role="status"></p><button type="button" class="scn-show-close">End</button></div>';
  host.append(dialog);
  const screen = dialog.querySelector<HTMLElement>('.scn-show-screen')!;
  const stage = dialog.querySelector<HTMLElement>('.scn-show-page')!;
  let at = start;
  const show = (next: number) => {
    at = Math.max(0, Math.min(scene.pages.length - 1, next));
    const page = scene.pages[at]!;
    stage.innerHTML = pageSvg(page, options);
    stage.setAttribute(
      'aria-label',
      page.items.flatMap((item) => (item.type === 'text' ? [item.text] : [])).join('. ') ||
        page.name,
    );
    dialog.querySelector('.scn-show-count')!.textContent = `${at + 1} / ${scene.pages.length}`;
  };
  let done = false;
  const end = () => {
    if (done) return;
    done = true;
    if (document.fullscreenElement === screen) void document.exitFullscreen().catch(() => {});
    dialog.remove();
    closed(at);
  };
  dialog.addEventListener('close', end);
  dialog.addEventListener('keydown', (event) => {
    event.stopPropagation();
    const next = {
      ArrowRight: at + 1,
      ArrowDown: at + 1,
      PageDown: at + 1,
      ' ': at + 1,
      Enter: at + 1,
      ArrowLeft: at - 1,
      ArrowUp: at - 1,
      PageUp: at - 1,
      Backspace: at - 1,
      Home: 0,
      End: scene.pages.length - 1,
    }[event.key];
    if (event.key === 'Escape') end();
    else if (next === undefined || (event.target as Element).closest('button')) return;
    else show(next);
    event.preventDefault();
  });
  dialog.addEventListener('click', (event) => {
    if ((event.target as Element).closest('.scn-show-close')) end();
    else show(at + (event.clientX < window.innerWidth / 4 ? -1 : 1));
  });
  screen.addEventListener('fullscreenchange', () => {
    if (!document.fullscreenElement) end();
  });
  dialog.showModal();
  screen.focus();
  show(at);
  // Where the window cannot go full screen the dialog still covers it.
  void screen.requestFullscreen?.().catch(() => {});
  return end;
}
