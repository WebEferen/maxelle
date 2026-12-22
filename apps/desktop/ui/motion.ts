export const enterPage = 'motion-page';
export const enterItem = 'motion-item';

/**
 * Call after every innerHTML render with the content root and a key naming the page.
 * A new key animates the page. The same key animates only `[data-motion]` elements whose
 * value was not in the previous render, so background renders stay still.
 */
export function createMotion() {
  let page: string | undefined;
  let seen = new Set<string>();
  return (root: Element | null, key: string): void => {
    if (!root) return;
    const items = Array.from(root.querySelectorAll('[data-motion]'));
    if (key !== page) root.firstElementChild?.classList.add(enterPage);
    else
      for (const item of items)
        if (!seen.has(item.getAttribute('data-motion') ?? '')) item.classList.add(enterItem);
    page = key;
    seen = new Set(items.map((item) => item.getAttribute('data-motion') ?? ''));
  };
}
