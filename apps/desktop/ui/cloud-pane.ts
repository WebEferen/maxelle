import { cloudComputer, type CloudComputerView } from '@maxelle/desktop-platform';
import type { Input } from '../../../packages/cloud-computer/protocol.js';
import type { LiveControl } from './control.js';
import { addressOf } from './views/web-pane.js';
import { createHomeArt } from './home-art.js';
import { movable } from './movable.js';
import {
  cloudPane,
  cloudStatusLine,
  cloudTabs,
  cloudWaiting,
  holderOf,
  hoursLeft,
  keyInput,
  looksEmpty,
  onEmptyTab,
  pointOn,
  shownAddress,
} from './views/cloud-pane.js';

const smallWidth = 576;
const chatWidth = 400;
const splitFrom = 1080;
const cloudArt =
  '<div class="art-body"><span class="art-piece"><img src="./assets/maxelle.svg" alt=""></span></div>';
/** Apart and together again without a rest, so it reads as something going on. */
const loading = (seconds: number) => (1 - Math.cos(seconds * 1.6)) / 2;
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

interface PaneContext {
  live(): LiveControl | undefined;
  answer(answer: string): Promise<void>;
  inRoom(): boolean;
  failed(error: unknown): void;
}

/** The live view of the cloud computer, in the place where the browser of the app sits. */
export class CloudPane {
  #context: PaneContext;
  #root = document.createElement('section');
  #view: CloudComputerView = {
    state: 'off',
    held: false,
    secondsLeft: -1,
    error: '',
    tabs: [],
    shown: '',
    seq: 0,
    width: 0,
    height: 0,
    data: '',
  };
  #picture = { width: 0, height: 0 };
  /** Something real has been on the screen since the computer started. */
  #drawn = false;
  /** The screen is empty and the computer has not said which tabs are open. */
  #blank = false;
  #art = createHomeArt(loading);
  #large = false;
  #polling = false;
  #seen = 0;
  #inputs: Input[] = [];
  #sending = false;

  constructor(context: PaneContext) {
    this.#context = context;
    const root = this.#root;
    root.id = 'cloud-pane';
    root.hidden = true;
    root.setAttribute('aria-label', 'Cloud computer');
    root.innerHTML = cloudPane();
    document.body.append(root);
    movable(root, () => !this.#large);
    root.addEventListener('click', (event) => {
      const button =
        event.target instanceof Element ? event.target.closest<HTMLElement>('[data-cloud]') : null;
      if (button) this.#act(button.dataset.cloud ?? '', button.dataset.id).catch(context.failed);
    });
    this.#find('.web-go').addEventListener('submit', (event) => {
      event.preventDefault();
      this.#open().catch(context.failed);
    });
    this.#listen();
    addEventListener('resize', () => this.#paint());
    document.addEventListener('visibilitychange', () => void this.#poll());
  }

  get shown() {
    return !this.#root.hidden;
  }
  #find<T extends HTMLElement>(selector: string): T {
    const found = this.#root.querySelector<T>(selector);
    if (!found) throw new Error('The cloud computer pane is incomplete.');
    return found;
  }

  get #address() {
    return this.#find<HTMLInputElement>('.web-go input');
  }

  /** An agent starts to work there, or the person opens it. */
  follow(): void {
    if (this.#root.hidden) {
      this.#root.hidden = false;
      this.#seen = 0;
    }
    this.#paint();
    void this.#poll();
  }
  async open(): Promise<void> {
    this.follow();
    this.#large = true;
    await this.#start();
  }
  async takeOver(): Promise<void> {
    this.follow();
    this.#large = true;
    this.#update(await cloudComputer('take'));
    this.#find('.cloud-keys').focus();
  }
  /** The app was drawn again. */
  rendered(): void {
    if (!this.#root.hidden) this.#paint();
  }
  /** The person signed out or removed the computer. */
  hide(): void {
    this.#large = false;
    this.#root.hidden = true;
    this.#paint();
  }

  async #start(): Promise<void> {
    this.#update(await cloudComputer('start'));
  }
  async #giveBack(): Promise<void> {
    this.#inputs = [];
    this.#update(await cloudComputer('give'));
  }

  async #open(): Promise<void> {
    const url = addressOf(this.#address.value);
    if (url) await this.#browse({ kind: 'open', url });
  }

  /** Using the browser there by hand is taking over. */
  async #browse(input: Input): Promise<void> {
    if (this.#view.state !== 'on') return;
    if (!this.#view.held) await this.takeOver();
    this.#send(input);
    this.#find('.cloud-keys').focus();
  }

  async #act(action: string, id = ''): Promise<void> {
    if (action === 'back' || action === 'forward' || action === 'reload')
      return this.#browse({ kind: 'go', where: action });
    if (action === 'new-tab') {
      await this.#browse({ kind: 'new-tab' });
      return this.#address.focus();
    }
    if (action === 'tab' || action === 'close-tab')
      return this.#browse({ kind: 'tab', id, what: action === 'tab' ? 'show' : 'close' });
    if (action === 'large' || action === 'small') {
      // Somebody in control keeps the large view, where the keys and the pointer work.
      this.#large = action === 'large';
      if (!this.#large && this.#view.held) await this.#giveBack();
      return this.#paint();
    }
    if (action === 'hide') {
      if (this.#view.held) await this.#giveBack();
      return this.hide();
    }
    if (action === 'start') return this.#start();
    if (action === 'take') return this.takeOver();
    if (action === 'give') {
      await this.#giveBack();
      if (this.#context.live()?.status.ask?.kind === 'hand-over')
        await this.#context.answer('allow');
      return;
    }
    if (action === 'off') {
      if (this.#context.live()) await this.#context.answer('stop');
      this.#update(await cloudComputer('stop'));
      return;
    }
    if (action === 'stop' && this.#view.held) await this.#giveBack();
    await this.#context.answer(action);
  }

  #update(view: CloudComputerView): void {
    const { data } = view;
    this.#view = view;
    if (view.seq) this.#seen = view.seq;
    const image = this.#find<HTMLImageElement>('.cloud-screen > img');
    if (data) {
      this.#picture = { width: view.width, height: view.height };
      image.src = 'data:image/jpeg;base64,' + data;
      if (!this.#drawn)
        image
          .decode()
          .then(() => {
            if (this.#view.state !== 'on' || onEmptyTab(this.#view)) return;
            this.#blank = looksEmpty(image);
            this.#drawn = !this.#blank;
            this.#paint();
          })
          .catch(() => {});
    } else if (view.state !== 'on') {
      this.#drawn = this.#blank = false;
      this.#picture = { width: 0, height: 0 };
      image.removeAttribute('src');
    }
    this.#paint();
  }

  /** Asks for pictures while the pane can be seen. Without that the computer sends none. */
  async #poll(): Promise<void> {
    if (this.#polling) return;
    this.#polling = true;
    try {
      while (!this.#root.hidden && !document.hidden) {
        const slot = this.#find('.cloud-screen');
        const width = this.#large
          ? Math.min(1280, Math.round(slot.clientWidth * Math.min(2, devicePixelRatio)))
          : smallWidth;
        const view = await cloudComputer('view', { after: this.#seen, width }).catch(
          () => undefined,
        );
        if (view) this.#update(view);
        // While it runs the runtime waits for a picture, so there is no need to wait here.
        if (view?.state !== 'on') await pause(800);
      }
    } finally {
      this.#polling = false;
    }
  }

  #paint(): void {
    const root = this.#root;
    const view = this.#view;
    const live = this.#context.live();
    const beside = this.#context.inRoom() && innerWidth >= splitFrom;
    const large = this.#large && !root.hidden;
    if (large) {
      const dock = document.querySelector<HTMLElement>('.dock-slot');
      // On a narrow window the dock lies along the bottom and takes no width.
      const side = dock && dock.offsetHeight > dock.offsetWidth ? dock.offsetWidth : 12;
      const start = side + (beside ? chatWidth : 0);
      document.documentElement.style.setProperty('--cloud-start', start + 'px');
    }
    document.body.toggleAttribute('data-cloud-beside', large && beside);
    root.toggleAttribute('data-large', this.#large);
    root.dataset.holder = holderOf(view, live);
    this.#replace('.cloud-hours', hoursLeft(view.secondsLeft));
    this.#replace('.web-status', cloudStatusLine(view, live));
    const empty = onEmptyTab(view) || (this.#blank && !view.tabs.length && !view.held);
    if (empty) this.#drawn = false;
    // Somebody in control sees the page as it is, even while it is white.
    const waiting = empty || !(this.#picture.width && (this.#drawn || view.held));
    this.#find('.cloud-screen > img').hidden = waiting;
    this.#find('.cloud-wait').hidden = !waiting;
    if (waiting) this.#replace('.cloud-say', cloudWaiting(view, !!live, empty));
    // Without its picture the art stops drawing.
    this.#replace(
      '.cloud-wait .home-art',
      waiting && view.state !== 'off' && !root.hidden ? cloudArt : '',
    );
    this.#art(this.#find('.cloud-wait .home-art'));
    this.#replace('.web-tabs', cloudTabs(view));
    if (document.activeElement !== this.#address) this.#address.value = shownAddress(view);
    for (const control of root.querySelectorAll<HTMLInputElement | HTMLButtonElement>(
      '.web-bar :is(input, button)',
    ))
      control.disabled = view.state !== 'on';
    this.#find('.cloud-off').hidden = view.state === 'off';
    this.#find('.cloud-keys').hidden = !view.held;
  }
  /** Keeps the focus of the person when the markup around it changes. */
  #replace(selector: string, html: string): void {
    const element = this.#find<HTMLElement & { drawn?: string }>(selector);
    if (element.drawn === html) return;
    element.drawn = html;
    const focus = document.activeElement;
    const kept =
      focus instanceof HTMLElement && element.contains(focus) ? focus.dataset.cloud : undefined;
    element.innerHTML = html;
    if (kept) element.querySelector<HTMLElement>(`[data-cloud="${kept}"]`)?.focus();
  }

  #send(input: Input): void {
    if (!this.#view.held) return;
    const last = this.#inputs.at(-1);
    if (input.kind === 'move' && last?.kind === 'move') this.#inputs.pop();
    this.#inputs.push(input);
    void this.#flush();
  }
  /** One request at a time, so everything arrives in the order it happened. */
  async #flush(): Promise<void> {
    if (this.#sending) return;
    this.#sending = true;
    try {
      while (this.#inputs.length)
        await cloudComputer('input', { inputs: this.#inputs.splice(0, 100) });
    } catch (error) {
      this.#inputs = [];
      this.#context.failed(error);
    } finally {
      this.#sending = false;
    }
  }

  #listen(): void {
    const screen = this.#find('.cloud-screen');
    const keys = this.#find<HTMLTextAreaElement>('.cloud-keys');
    const at = (event: MouseEvent) =>
      pointOn(screen.getBoundingClientRect(), this.#picture, event.clientX, event.clientY);
    const pointer = (kind: 'move' | 'down' | 'up') => (event: PointerEvent) => {
      const point = this.#view.held ? at(event) : undefined;
      if (!point) return;
      event.preventDefault();
      if (kind === 'down') {
        keys.focus();
        screen.setPointerCapture(event.pointerId);
      }
      this.#send({
        kind,
        ...point,
        button: event.button === 2 ? 'right' : 'left',
        ...(kind === 'move' ? {} : { count: Math.max(1, event.detail) }),
      });
    };
    screen.addEventListener('pointerdown', pointer('down'));
    screen.addEventListener('pointerup', pointer('up'));
    screen.addEventListener('pointermove', pointer('move'));
    screen.addEventListener('contextmenu', (event) => this.#view.held && event.preventDefault());
    screen.addEventListener(
      'wheel',
      (event) => {
        const point = this.#view.held ? at(event) : undefined;
        if (!point) return;
        event.preventDefault();
        this.#send({ kind: 'wheel', ...point, dx: event.deltaX, dy: event.deltaY });
      },
      { passive: false },
    );
    const key = (down: boolean) => (event: KeyboardEvent) => {
      if (event.isComposing || event.key === 'Process' || event.key === 'Dead') return;
      // The keyboard must not be trapped here.
      if (event.key === 'Escape' && event.shiftKey) {
        event.preventDefault();
        return this.#find('[data-cloud="give"]').focus();
      }
      // Pasting arrives as its own event, with the text of this computer's clipboard.
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'v') return;
      event.preventDefault();
      event.stopPropagation();
      this.#send(keyInput(event, down));
    };
    keys.addEventListener('keydown', key(true));
    keys.addEventListener('keyup', key(false));
    const typed = (text: string) => {
      if (text) this.#send({ kind: 'text', text: text.slice(0, 4000) });
      keys.value = '';
    };
    keys.addEventListener('paste', (event) => {
      event.preventDefault();
      typed(event.clipboardData?.getData('text') ?? '');
    });
    keys.addEventListener('compositionend', (event) => typed(event.data));
    keys.addEventListener('input', (event) => {
      if (!(event as InputEvent).isComposing) typed(keys.value);
    });
  }
}
