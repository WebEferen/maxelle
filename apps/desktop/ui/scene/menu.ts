import { escapeText } from '@maxelle/design-system';

export interface Choice {
  label: string;
  pick(): void;
}

/** A small menu under a button. Arrows move, Escape returns to the button. */
export function openMenu(button: HTMLElement, host: HTMLElement, choices: readonly Choice[]): void {
  host.querySelector('.scn-menu')?.remove();
  const menu = document.createElement('div');
  menu.className = 'scn-menu';
  menu.role = 'menu';
  menu.setAttribute('aria-label', button.getAttribute('aria-label') ?? button.textContent ?? '');
  menu.innerHTML = choices
    .map(
      ({ label }, index) =>
        `<button type="button" role="menuitem" tabindex="-1" data-choice="${index}">${escapeText(label)}</button>`,
    )
    .join('');
  host.append(menu);
  const at = button.getBoundingClientRect();
  const frame = host.getBoundingClientRect();
  menu.style.left = `${Math.max(4, Math.min(at.left - frame.left, frame.width - menu.offsetWidth - 4))}px`;
  menu.style.top = `${at.bottom - frame.top + 4}px`;
  button.setAttribute('aria-expanded', 'true');
  const items = [...menu.querySelectorAll('button')];
  const close = (focus: boolean) => {
    menu.remove();
    button.setAttribute('aria-expanded', 'false');
    document.removeEventListener('pointerdown', outside, true);
    if (focus) button.focus();
  };
  const outside = (event: Event) => {
    if (!menu.contains(event.target as Node)) close(false);
  };
  document.addEventListener('pointerdown', outside, true);
  menu.addEventListener('click', (event) => {
    const item = (event.target as Element).closest<HTMLElement>('[data-choice]');
    if (!item) return;
    close(true);
    choices[Number(item.dataset.choice)]!.pick();
  });
  menu.addEventListener('keydown', (event) => {
    const now = items.indexOf(document.activeElement as HTMLButtonElement);
    const next = {
      ArrowDown: (now + 1) % items.length,
      ArrowUp: (now - 1 + items.length) % items.length,
      Home: 0,
      End: items.length - 1,
    }[event.key];
    if (next !== undefined) items[next]!.focus();
    else if (event.key === 'Escape' || event.key === 'Tab') close(event.key === 'Escape');
    event.stopPropagation();
    if (event.key !== 'Tab' && event.key !== 'Enter' && event.key !== ' ') event.preventDefault();
  });
  items[0]?.focus();
}
