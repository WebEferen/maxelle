/**
 * Runs inside the page, in an isolated world the page cannot see. Kept as one self-contained
 * function, because its source text is what gets sent.
 */
export function pageAgent(): unknown {
  interface Agent {
    look(): unknown;
    text(): string;
    place(ref: number): unknown;
    clear(ref: number): unknown;
    choose(ref: number, option: string): string;
    scroll(ref: number, screens: number): void;
    /** What a tap at this point of the screen reaches, or null when it is not on this page. */
    under(screenPointX: number, screenPointY: number): unknown;
    /** What has the keyboard, or null when this page does not. `behind`: also while it is not in front. */
    focused(behind?: boolean): unknown;
    /** What is at this part of the view, given as fractions of it. */
    at(x: number, y: number): unknown;
    point(x: number, y: number): { x: number; y: number };
    wheel(x: number, y: number, down: number): void;
    /** Marks what has the keyboard, so nobody reads what the person writes there. */
    hide(): void;
    quiet(calm: number, limit: number): Promise<void>;
  }
  const world = globalThis as unknown as { __maxelle?: Agent };
  if (world.__maxelle) return true;

  const refs = new WeakMap<Element, number>();
  const elements = new Map<number, WeakRef<Element>>();
  let last = 0;
  const refOf = (el: Element) => {
    let ref = refs.get(el);
    if (!ref) {
      ref = ++last;
      refs.set(el, ref);
      elements.set(ref, new WeakRef(el));
    }
    return ref;
  };
  const byRef = (ref: number): Element => {
    // Zero stands for whatever has focus.
    if (!ref) return document.activeElement ?? document.body;
    const el = elements.get(ref)?.deref();
    if (!el?.isConnected) throw new Error(`Element ${ref} is no longer on the page.`);
    return el;
  };
  const clean = (value: string | null | undefined, most = 120) => {
    const text = (value ?? '').replace(/\s+/g, ' ').trim();
    return text.length > most ? text.slice(0, most - 1) + '…' : text;
  };
  const roles: Record<string, string> = {
    A: 'link',
    BUTTON: 'button',
    SELECT: 'select',
    TEXTAREA: 'textbox',
    SUMMARY: 'button',
  };
  const active =
    /^(button|link|checkbox|radio|switch|tab|menuitem|menuitemcheckbox|menuitemradio|option|combobox|textbox|searchbox|slider|spinbutton|treeitem)$/;
  const roleOf = (el: Element): string => {
    const given = el.getAttribute('role');
    if (given && active.test(given)) return given;
    if (el instanceof HTMLInputElement) {
      if (el.type === 'hidden') return '';
      if (['checkbox', 'radio'].includes(el.type)) return el.type;
      if (['button', 'submit', 'reset', 'image'].includes(el.type)) return 'button';
      return el.type === 'password' ? 'password' : el.type === 'file' ? 'file' : 'textbox';
    }
    if (el.tagName === 'A' && !el.hasAttribute('href')) return '';
    if (roles[el.tagName]) return roles[el.tagName];
    if (el instanceof HTMLElement && el.isContentEditable && !el.parentElement?.isContentEditable)
      return 'textbox';
    return el.hasAttribute('onclick') || el.getAttribute('tabindex') === '0' ? 'button' : '';
  };
  const nameOf = (el: Element): string => {
    const root = el.getRootNode() as Document | ShadowRoot;
    const labelled = (el.getAttribute('aria-labelledby') ?? '')
      .split(/\s+/)
      .map((id) => (id ? root.getElementById(id)?.textContent : ''))
      .join(' ');
    const labels =
      'labels' in el ? [...((el as HTMLInputElement).labels ?? [])].map((l) => l.textContent) : [];
    const field =
      /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || el.hasAttribute('data-maxelle-private');
    return (
      clean(labelled) ||
      clean(el.getAttribute('aria-label')) ||
      clean(labels.join(' ')) ||
      clean(el.getAttribute('placeholder')) ||
      (field ? '' : clean((el as HTMLElement).innerText)) ||
      clean(el.getAttribute('title')) ||
      clean(el.querySelector('img[alt]')?.getAttribute('alt')) ||
      clean(el.querySelector('svg title')?.textContent) ||
      (el instanceof HTMLInputElement && roleOf(el) === 'button' ? clean(el.value) : '') ||
      clean(el.getAttribute('name'))
    );
  };
  const shown = (el: Element) =>
    el.checkVisibility?.({ checkOpacity: true, checkVisibilityCSS: true }) ?? true;
  const offsetOf = (el: Element) => {
    let x = 0;
    let y = 0;
    for (let view = el.ownerDocument.defaultView; view && view !== window; ) {
      const frame = view.frameElement;
      if (!frame) break;
      const box = frame.getBoundingClientRect();
      x += box.left + (frame as HTMLElement).clientLeft;
      y += box.top + (frame as HTMLElement).clientTop;
      view = frame.ownerDocument.defaultView;
    }
    return { x, y };
  };

  function describe(el: Element, role: string): string {
    const parts = [`[${refOf(el)}] ${role} "${nameOf(el)}"`];
    if (role === 'textbox' || role === 'combobox' || role === 'searchbox') {
      const value = 'value' in el ? String(el.value) : (el as HTMLElement).innerText;
      // Set on the cloud computer for fields the person typed in during take-over.
      if (el.hasAttribute('data-maxelle-private')) parts.push('(filled in by the person)');
      else if (value) parts.push(`= "${clean(value, 200)}"`);
    }
    if (el instanceof HTMLSelectElement) {
      parts.push(`= "${clean(el.selectedOptions[0]?.text)}"`);
      const options = [...el.options].slice(0, 30).map((option) => clean(option.text, 40));
      parts.push(`(options: ${options.join(' | ')})`);
    }
    const checked =
      el instanceof HTMLInputElement && ['checkbox', 'radio'].includes(el.type)
        ? String(el.checked)
        : (el.getAttribute('aria-checked') ?? el.getAttribute('aria-selected'));
    if (checked === 'true') parts.push('(on)');
    if (el.getAttribute('aria-expanded') === 'false') parts.push('(closed)');
    if ((el as HTMLButtonElement).disabled || el.getAttribute('aria-disabled') === 'true')
      parts.push('(disabled)');
    return parts.join(' ');
  }

  function look() {
    const lines: string[] = [];
    let size = 0;
    let cut = false;
    let text = '';
    const add = (line: string) => {
      if (size > 15_000) {
        cut = true;
        return;
      }
      size += line.length + 1;
      lines.push(line);
    };
    const flush = () => {
      const line = clean(text, 400);
      text = '';
      if (line) add(line);
    };
    const inReach = (el: Element, y: number) => {
      const box = el.getBoundingClientRect();
      if (!box.width && !box.height) return true;
      return box.bottom + y > -40 && box.top + y < innerHeight * 1.6;
    };
    const walk = (node: Node, y: number): void => {
      if (cut) return;
      if (node.nodeType === Node.TEXT_NODE) {
        text += node.textContent ?? '';
        return;
      }
      if (!(node.nodeType === Node.ELEMENT_NODE)) {
        for (const child of node.childNodes) walk(child, y);
        return;
      }
      const el = node as Element;
      if (/^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|HEAD|SVG|svg)$/.test(el.tagName)) return;
      if (el.getAttribute('aria-hidden') === 'true' || !shown(el)) return;
      const style = getComputedStyle(el);
      const block = !/^(inline|contents)/.test(style.display);
      const role = roleOf(el);
      if (block || role) flush();
      if (role) {
        if (inReach(el, y)) add(describe(el, role));
        // A card that is itself clickable may hold its own buttons.
        if (el.querySelector('a[href],button,input,select,textarea,[role=button]'))
          for (const inner of el.querySelectorAll(
            'a[href],button,input,select,textarea,[role=button]',
          ))
            if (shown(inner) && inReach(inner, y) && roleOf(inner))
              add('  ' + describe(inner, roleOf(inner)));
        return;
      }
      if (el instanceof HTMLIFrameElement) {
        const inner = el.contentDocument;
        if (inner?.body) walk(inner.body, y + el.getBoundingClientRect().top);
        else if (inReach(el, y)) add(`(embedded page from ${clean(el.src, 80)}, not readable)`);
        return;
      }
      if (block && !inReach(el, y) && !el.shadowRoot && style.position !== 'fixed') {
        const box = el.getBoundingClientRect();
        // Skip whole branches that are off screen; overflowing content is rare and scrolls in.
        if (box.height > 0 && style.overflow !== 'visible') return;
        if (box.height > 0 && !el.children.length) return;
      }
      if (/^H[1-6]$/.test(el.tagName)) {
        if (inReach(el, y)) add('# ' + clean((el as HTMLElement).innerText));
        return;
      }
      if (el instanceof HTMLImageElement && el.alt) text += ` (image: ${clean(el.alt, 80)}) `;
      for (const child of (el.shadowRoot ?? el).childNodes) walk(child, y);
      if (el.shadowRoot) for (const child of el.childNodes) walk(child, y);
      if (block) flush();
    };
    if (document.body) walk(document.body, 0);
    flush();
    const root = document.scrollingElement ?? document.documentElement;
    return {
      url: location.href,
      title: clean(document.title),
      screen: root.scrollTop / innerHeight + 1,
      screens: Math.max(1, root.scrollHeight / innerHeight),
      cut,
      lines,
    };
  }

  /** The element inside shadow trees and frames. A frame from elsewhere cannot be looked into. */
  function about(el: Element) {
    let at: Element | null = el;
    // A tap on a part of a button is a tap on the button.
    while (at && !roleOf(at))
      at = at.parentElement ?? (at.getRootNode() as Partial<ShadowRoot>).host ?? null;
    const found = at ?? el;
    // A bare element with a few words is often a button in all but markup.
    const text = el.children.length ? '' : clean((el as HTMLElement).innerText, 60);
    const field = found as HTMLInputElement;
    return {
      role: roleOf(found),
      name: at ? nameOf(found) : text.length < 40 ? text : '',
      hint: found.getAttribute('autocomplete') ?? '',
      submits:
        (found.tagName === 'BUTTON' || found.tagName === 'INPUT') &&
        field.type === 'submit' &&
        !!field.form,
      fields: field.form?.querySelectorAll('input:not([type=hidden]),textarea').length ?? 0,
      method: field.form?.method ?? '',
      editable:
        found.matches(
          'textarea,input:not([type=checkbox],[type=radio],[type=button],[type=submit])',
        ) || !!(found as HTMLElement).isContentEditable,
      url: location.href,
    };
  }
  const blind = () => ({ blind: true, url: location.href });
  const framed = (el: Element) => el.tagName === 'IFRAME' || el.tagName === 'FRAME';

  function under(screenPointX: number, screenPointY: number) {
    if (document.visibilityState !== 'visible') return null;
    const zoom = devicePixelRatio || 1;
    const edge = Math.max(0, (outerWidth - innerWidth * zoom) / 2);
    const x = (screenPointX - screenX - edge) / zoom;
    const y =
      (screenPointY - screenY - Math.max(0, outerHeight - innerHeight * zoom - edge)) / zoom;
    if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) return null;
    const el = deepest(x, y);
    return el === undefined ? blind() : el && about(el);
  }

  /** Through shadow trees and frames. Undefined inside a frame that cannot be looked into. */
  function deepest(x: number, y: number): Element | null | undefined {
    let el = document.elementFromPoint(x, y);
    while (el) {
      const inner: Element | null = el.shadowRoot?.elementFromPoint(x, y) ?? null;
      if (inner && inner !== el) el = inner;
      else if (framed(el)) {
        const page = (el as HTMLIFrameElement).contentDocument;
        if (!page) return undefined;
        const box = el.getBoundingClientRect();
        x -= box.left + (el as HTMLElement).clientLeft;
        y -= box.top + (el as HTMLElement).clientTop;
        el = page.elementFromPoint(x, y);
      } else break;
    }
    return el;
  }

  function keyboardAt() {
    let el = document.activeElement ?? document.body;
    for (;;) {
      const inner =
        el.shadowRoot?.activeElement ??
        (framed(el) ? (el as HTMLIFrameElement).contentDocument?.activeElement : null);
      if (!inner) break;
      el = inner;
    }
    return el;
  }
  function focused(behind = false) {
    if (!behind && !document.hasFocus()) return null;
    const el = keyboardAt();
    return framed(el) ? blind() : about(el);
  }
  const point = (x: number, y: number) => ({
    x: Math.min(x * innerWidth, innerWidth - 1),
    y: Math.min(y * innerHeight, innerHeight - 1),
  });

  world.__maxelle = {
    under,
    focused,
    point,
    at(x, y) {
      const spot = point(x, y);
      const el = deepest(spot.x, spot.y);
      return el === undefined ? blind() : el && about(el);
    },
    wheel(x, y, down) {
      const spot = point(x, y);
      let el: Element | null = deepest(spot.x, spot.y) ?? null;
      const scrolls = (one: Element) =>
        one.scrollHeight > one.clientHeight + 4 &&
        /auto|scroll/.test(getComputedStyle(one).overflowY) &&
        (down > 0 ? one.scrollTop + one.clientHeight < one.scrollHeight - 1 : one.scrollTop > 0);
      while (el && !scrolls(el)) el = el.parentElement;
      (el ?? document.scrollingElement ?? document.documentElement).scrollBy({
        top: down,
        behavior: 'instant',
      });
    },
    hide: () => keyboardAt().setAttribute('data-maxelle-private', ''),
    look,
    text: () => document.body?.innerText.replace(/\n{3,}/g, '\n\n').slice(0, 24_000) ?? '',
    place(ref) {
      const el = byRef(ref);
      if (ref) el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
      const box =
        [...el.getClientRects()].find((r) => r.width && r.height) ?? el.getBoundingClientRect();
      const { x, y } = offsetOf(el);
      const at = { x: box.left + box.width / 2, y: box.top + box.height / 2 };
      const root = el.getRootNode() as Document | ShadowRoot;
      const top = root.elementFromPoint(at.x, at.y);
      const label = (el as HTMLInputElement).labels?.[0];
      const covered =
        !!top && top !== el && !el.contains(top) && !top.contains(el) && !label?.contains(top);
      return {
        x: at.x + x,
        y: at.y + y,
        shown: box.width > 0 && box.height > 0,
        covered: covered ? clean(nameOf(top) || top.tagName.toLowerCase(), 60) : '',
        role: roleOf(el),
        name: nameOf(el),
        hint: el.getAttribute('autocomplete') ?? '',
        submits:
          (el instanceof HTMLButtonElement || el instanceof HTMLInputElement) &&
          el.type === 'submit' &&
          !!el.form,
        fields:
          (el as HTMLInputElement).form?.querySelectorAll('input:not([type=hidden]),textarea')
            .length ?? 0,
        method: (el as HTMLInputElement).form?.method ?? '',
        url: location.href,
      };
    },
    clear(ref) {
      const el = byRef(ref) as HTMLInputElement;
      el.focus();
      if ('select' in el) el.select();
      else {
        const range = document.createRange();
        range.selectNodeContents(el);
        getSelection()?.removeAllRanges();
        getSelection()?.addRange(range);
      }
      return { role: roleOf(el), name: nameOf(el) };
    },
    choose(ref, option) {
      const el = byRef(ref);
      if (!(el instanceof HTMLSelectElement))
        throw new Error(`Element ${ref} is not a list. Click it instead.`);
      const wanted = option.trim().toLowerCase();
      const options = [...el.options];
      const found =
        options.find((o) => o.text.trim().toLowerCase() === wanted) ??
        options.find((o) => o.value.toLowerCase() === wanted) ??
        options.find((o) => o.text.toLowerCase().includes(wanted));
      if (!found) throw new Error(`"${option}" is not in the list.`);
      el.value = found.value;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return found.text;
    },
    scroll(ref, screens) {
      let target: Element | null = ref ? byRef(ref) : null;
      while (
        target &&
        !(
          target.scrollHeight > target.clientHeight + 4 &&
          /auto|scroll/.test(getComputedStyle(target).overflowY)
        )
      )
        target = target.parentElement;
      (target ?? document.scrollingElement ?? document.documentElement).scrollBy({
        top: screens * (target ? target.clientHeight : innerHeight) * 0.85,
        behavior: 'instant',
      });
    },
    quiet: (calm, limit) =>
      new Promise((resolve) => {
        let timer = 0;
        const done = () => {
          clearTimeout(timer);
          clearTimeout(end);
          watcher.disconnect();
          resolve();
        };
        const again = () => {
          clearTimeout(timer);
          timer = window.setTimeout(
            () => (document.readyState === 'loading' ? again() : done()),
            calm,
          );
        };
        const watcher = new MutationObserver(again);
        const end = window.setTimeout(done, limit);
        watcher.observe(document, {
          childList: true,
          subtree: true,
          attributes: true,
          characterData: true,
        });
        again();
      }),
  };
  return true;
}
