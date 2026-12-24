import {
  webViewDo,
  webViewPicture,
  webViewPlace,
  webViewState,
  type WebArea,
  type WebViewState,
} from '@maxelle/desktop-platform';
import type { LiveControl } from './control.js';
import { movable } from './movable.js';
import { chatWidth, splitFrom } from './split.js';
import {
  addressOf,
  shownTab,
  siteOf,
  webPane,
  webStatus,
  webTabs,
  webTools,
} from './views/web-pane.js';

const beatMs = 420;
const smallPicture = 640;
/** Below this width the conversation and the page do not fit next to each other. */
const startPage = 'https://duckduckgo.com/';
const nothing: WebViewState = { tabs: [], shown: 0 };

interface PaneContext {
  live(): LiveControl | undefined;
  answer(answer: string): Promise<void>;
  /** Changes whenever the person goes somewhere else in the app. */
  place(): string;
  inRoom(): boolean;
  outside(url: string): Promise<void>;
  failed(error: unknown): void;
}

/**
 * The browser inside the app. The page is a native view that covers everything under it, so it is
 * put in place only while the pane is large and nothing lies on top. The rest of the time the pane
 * shows pictures of it, which is also what the small bubble is made of.
 */
export class WebPane {
  #context: PaneContext;
  #root = document.createElement('section');
  #state = nothing;
  #large = false;
  #placed = '';
  #opened = '';
  #asked = '';
  #moving = false;
  #beating = false;
  #timer: ReturnType<typeof setTimeout> | undefined;

  constructor(context: PaneContext) {
    this.#context = context;
    const root = this.#root;
    root.id = 'web-pane';
    root.hidden = true;
    root.setAttribute('aria-label', 'Browser');
    root.innerHTML = webPane();
    document.body.append(root);
    movable(root, () => !this.#large);
    root.addEventListener('click', (event) => {
      const target = event.target instanceof Element ? event.target.closest('[data-web]') : null;
      if (target instanceof HTMLElement)
        this.#act(target.dataset.web ?? '', target.dataset.id ?? '').catch(context.failed);
    });
    root.addEventListener('submit', (event) => {
      event.preventDefault();
      const url = addressOf(this.#address.value);
      if (!url) return;
      this.#address.blur();
      this.#do(this.#state.tabs.length ? 'go' : 'new', this.#state.shown, url).catch(
        context.failed,
      );
    });
    root.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape' || !this.#large) return;
      event.stopPropagation();
      void this.#resize(false);
    });
    addEventListener('resize', () => void this.#settle());
    const dialogs = new MutationObserver(() => void this.#settle());
    for (const dialog of document.querySelectorAll('dialog'))
      dialogs.observe(dialog, { attributes: true, attributeFilter: ['open'] });
  }

  get #slot() {
    return this.#find<HTMLElement>('.web-slot');
  }
  get #still() {
    return this.#find<HTMLImageElement>('.web-slot img');
  }
  get #address() {
    return this.#find<HTMLInputElement>('.web-go input');
  }
  #find<T extends Element>(selector: string): T {
    const found = this.#root.querySelector<T>(selector);
    if (!found) throw new Error('The browser pane is incomplete.');
    return found;
  }

  /** An agent starts to work in the browser. */
  follow(): void {
    this.#beat();
  }
  async open(url = startPage): Promise<void> {
    await this.#do('new', 0, url);
    await this.#resize(true);
  }
  /** The app was drawn again. */
  rendered(): void {
    if (this.#large && this.#opened !== this.#context.place()) void this.#resize(false);
    else if (this.#root.hasAttribute('data-ghost') && !this.#context.live()) this.#beat();
    else if (!this.#root.hidden) {
      this.#status();
      this.#settle().catch(this.#context.failed);
    }
  }

  async #do(action: string, tab = 0, url = ''): Promise<void> {
    await webViewDo(action, tab, url);
    await this.#look();
  }

  async #act(action: string, id: string): Promise<void> {
    const { shown } = this.#state;
    if (action === 'large' || action === 'small') return this.#resize(action === 'large');
    if (action === 'answer') return this.#context.answer(id);
    if (action === 'outside') return this.#context.outside(shownTab(this.#state)?.url ?? '');
    if (action === 'close-all') {
      if (this.#context.live()) await this.#context.answer('stop');
      return this.#do('close-all');
    }
    if (action === 'new') {
      await this.#do('new', 0, startPage);
      return this.#address.select();
    }
    return this.#do(action, id ? Number(id) : shown);
  }

  #beat(): void {
    if (this.#beating) return;
    this.#beating = true;
    clearTimeout(this.#timer);
    this.#look()
      .catch(() => {})
      .finally(() => {
        this.#beating = false;
        if (this.#state.tabs.length || this.#context.live())
          this.#timer = setTimeout(() => this.#beat(), beatMs);
      });
  }

  async #look(): Promise<void> {
    this.#state = await webViewState();
    const ghost = !this.#state.tabs.length && !!this.#context.live();
    const open = this.#state.tabs.length > 0 || ghost;
    this.#root.toggleAttribute('data-ghost', ghost);
    if (open !== !this.#root.hidden) {
      this.#root.hidden = !open;
      if (!open) {
        this.#large = false;
        this.#still.hidden = true;
        this.#still.removeAttribute('src');
      }
    }
    if (!open) return this.#settle();
    this.#paint();
    if (ghost) return this.#settle();
    const ask = this.#context.live()?.status.ask;
    // Signing in needs the real page, so it comes forward by itself.
    if (ask && ask.id !== this.#asked) {
      this.#asked = ask.id;
      if (ask.kind === 'hand-over') {
        const { agent, shown } = this.#state;
        if (agent && agent !== shown) await webViewDo('show', agent, '');
        await this.#resize(true);
      }
    }
    await this.#settle();
    if (!this.#large && !document.hidden) await this.#picture(smallPicture);
    this.#beatSoon();
  }
  #beatSoon(): void {
    if (this.#beating) return;
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => this.#beat(), beatMs);
  }

  #paint(): void {
    const tab = shownTab(this.#state);
    const name = tab?.title || siteOf(tab?.url ?? '');
    this.#replace('.web-tabs', webTabs(this.#state));
    this.#replace('.web-tools', webTools(this.#state));
    this.#find('.web-expand').setAttribute('aria-label', `Open the browser: ${name}`);
    this.#root.toggleAttribute('data-loading', tab?.loading === true);
    if (document.activeElement !== this.#address)
      this.#address.value = tab?.url === 'about:blank' ? '' : (tab?.url ?? '');
    this.#status();
  }
  #status(): void {
    const live = this.#context.live();
    const tab = shownTab(this.#state);
    const more = this.#state.tabs.length - 1;
    const idle = this.#large
      ? ''
      : (tab?.title || siteOf(tab?.url ?? '')) + (more ? `, and ${more} more` : '');
    this.#root.toggleAttribute('data-asks', !!live?.status.ask);
    this.#replace('.web-status', webStatus(live, idle));
  }
  /** Keeps the focus of the person when the markup around it changes. */
  #replace(selector: string, html: string): void {
    const element = this.#find<HTMLElement & { drawn?: string }>(selector);
    if (element.drawn === html) return;
    element.drawn = html;
    const focus = document.activeElement;
    const kept =
      focus instanceof HTMLElement && element.contains(focus)
        ? `[data-web="${focus.dataset.web}"][data-id="${focus.dataset.id}"]`
        : '';
    element.innerHTML = html;
    if (kept) element.querySelector<HTMLElement>(kept)?.focus();
  }

  async #picture(width: number): Promise<void> {
    const data = await webViewPicture(width).catch(() => '');
    if (!data) return;
    this.#still.src = 'data:image/jpeg;base64,' + data;
    await this.#still.decode().catch(() => {});
    this.#still.hidden = false;
  }

  #area(): WebArea {
    const { left, top, width, height } = this.#slot.getBoundingClientRect();
    return { x: left, y: top, width, height };
  }
  /** Something of the app lies over the page, such as a dialog or an open menu. */
  #covered({ x, y, width, height }: WebArea): boolean {
    // Too narrow a strip of the page for the points below to find.
    if (document.querySelector('.dock-more[data-open]')) return true;
    const points = [0.04, 0.5, 0.96].flatMap((across) =>
      [0.04, 0.5, 0.96].map((down) => [x + width * across, y + height * down] as const),
    );
    return points.some(([left, top]) => {
      const over = document.elementFromPoint(left, top);
      return !over || !this.#root.contains(over);
    });
  }
  #layOut(): void {
    const dock = document.querySelector<HTMLElement>('.dock-slot');
    const beside = this.#context.inRoom() && innerWidth >= splitFrom;
    const side = dock?.offsetWidth ?? 0;
    const start = side + (beside ? chatWidth(side) : 0);
    document.documentElement.style.setProperty('--web-start', start + 'px');
    document.body.toggleAttribute('data-web-beside', this.#large && beside);
  }
  async #settle(): Promise<void> {
    this.#root.toggleAttribute('data-large', this.#large);
    this.#layOut();
    if (this.#moving) return;
    const area = this.#large ? this.#area() : undefined;
    const covered = area ? this.#covered(area) : true;
    const next = area && !covered ? JSON.stringify(area) : '';
    if (next === this.#placed) return;
    this.#placed = next;
    if (area && covered) await this.#picture(area.width);
    if (this.#placed === next) await webViewPlace(next && area ? area : null);
  }

  async #resize(large: boolean): Promise<void> {
    if (large === this.#large || this.#moving) return;
    const root = this.#root;
    const from = root.getBoundingClientRect();
    this.#moving = true;
    try {
      if (!large) {
        await this.#picture(this.#area().width);
        this.#placed = '';
        await webViewPlace(null);
      }
      this.#large = large;
      this.#opened = this.#context.place();
      await this.#settle();
      this.#status();
      const to = root.getBoundingClientRect();
      if (from.width && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
        const frame = (box: DOMRect, radius: number) => ({
          left: box.left + 'px',
          top: box.top + 'px',
          right: 'auto',
          bottom: 'auto',
          translate: 'none',
          width: box.width + 'px',
          height: box.height + 'px',
          borderRadius: radius + 'px',
        });
        await root.animate([frame(from, large ? 18 : 24), frame(to, large ? 24 : 18)], {
          duration: 300,
          easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)',
        }).finished;
      }
    } finally {
      this.#moving = false;
    }
    await this.#settle();
    this.#find<HTMLElement>(large ? '[data-web="small"]' : '.web-expand').focus({
      preventScroll: true,
    });
    this.#beatSoon();
  }
}
