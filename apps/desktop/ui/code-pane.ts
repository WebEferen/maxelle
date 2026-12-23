import type { WebArea } from '@maxelle/desktop-platform';
import type { CodeChat, CodeDiff } from '../../../packages/code/types.js';
import * as view from './views/code-pane.js';
import { confirmBody } from './views/code.js';

export interface PaneContext {
  step<T>(name: string, body: object): Promise<T>;
  chat(): CodeChat | undefined;
  /** The Code page is on screen. */
  here(): boolean;
  root: HTMLElement;
  render(): void;
  /** Draws the parts that changed. */
  patch(): void;
  refresh(): Promise<void>;
  modal(title: string, body: string): void;
  close(): void;
  notice(message: string, openId?: undefined, kind?: 'info' | 'error'): void;
  announce(message: string): void;
  fail(error: unknown): void;
}

export interface PreviewHost {
  native: boolean;
  show(
    action: 'show' | 'go' | 'reload' | 'close',
    url: string,
    area: WebArea | null,
  ): Promise<string>;
  outside(url: string): Promise<void>;
}

/** From this width the pane fits beside the chat. */
const beside = 1100;
const widthKey = 'maxelle.code.pane';

interface State {
  open: boolean;
  tab: view.PaneTab;
  /** The person picked a tab, so the pane keeps it. */
  chosen: boolean;
  /** The person closed it, so it does not come back by itself. */
  closed: boolean;
  diffOf: string;
  folders: Set<string>;
  file: string;
  address: string;
  news: boolean;
  /** Addresses already offered. */
  offered: Set<string>;
  state: string;
}

/** An address on this computer from what the person typed, or nothing. */
export function localPage(typed: string): string {
  let text = typed.trim();
  if (/^\d{2,5}$/.test(text)) text = 'localhost:' + text;
  if (!/^https?:\/\//i.test(text)) text = 'http://' + text;
  const url = URL.parse(text);
  if (!url || !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) || url.username)
    return '';
  return ['47831', '11434'].includes(url.port) ? '' : url.href;
}

/** The pane beside a chat: its changes, its page, its files and what runs. */
export class CodePane {
  #context: PaneContext;
  #host: PreviewHost;
  #states = new Map<string, State>();
  #diff: CodeDiff | undefined;
  #files: { files: string[]; more?: boolean } | undefined;
  #filesOf = '';
  #file: { path: string; text: string; binary: boolean } | undefined;
  #width: view.PreviewWidth = 'full';
  /** What the native view was last told, and the page it holds. */
  #placed = '';
  #loaded = '';
  size: number;

  constructor(context: PaneContext, preview: PreviewHost) {
    this.#context = context;
    this.#host = preview;
    this.size = Number(globalThis.localStorage?.getItem(widthKey)) || 440;
    if (typeof document === 'undefined' || !document.body) return;
    this.#listen(context.root);
    const later = () => requestAnimationFrame(() => this.place());
    addEventListener('resize', () => {
      this.resize(this.size);
      later();
    });
    // Menus and dialogs would be hidden under the page.
    document.addEventListener('toggle', later, true);
    document.addEventListener('click', later, true);
    document.addEventListener('keyup', (event) => event.key === 'Escape' && later(), true);
    const dialogs = new MutationObserver(later);
    for (const dialog of document.querySelectorAll('dialog'))
      dialogs.observe(dialog, { attributes: true, attributeFilter: ['open'] });
  }

  /** The edge between the chat and the pane, and the arrows between its tabs. */
  #listen(root: HTMLElement): void {
    root.addEventListener('pointerdown', (event) => {
      const edge = event.target instanceof Element && event.target.closest('.code-resize');
      const work = root.querySelector('.code-work');
      if (!edge || !work) return;
      event.preventDefault();
      const { right } = work.getBoundingClientRect();
      // The native view would take the pointer while it passes over it.
      const covered = root.querySelector('.code-slot');
      covered?.classList.add('is-moving');
      const move = (at: PointerEvent) => {
        this.resize(right - at.clientX);
        if (this.#host.native) this.#host.show('show', '', null).catch(this.#context.fail);
        this.#placed = '';
      };
      const done = () => {
        removeEventListener('pointermove', move);
        removeEventListener('pointerup', done);
        covered?.classList.remove('is-moving');
        this.place();
      };
      addEventListener('pointermove', move);
      addEventListener('pointerup', done);
    });
    root.addEventListener('keydown', (event) => {
      const { target, key } = event;
      const step = key === 'ArrowLeft' ? 1 : key === 'ArrowRight' ? -1 : 0;
      if (!step || !(target instanceof HTMLElement)) return;
      if (target.classList.contains('code-resize')) {
        event.preventDefault();
        this.resize(this.size + step * 24);
        this.place();
      } else if (target.classList.contains('code-tab')) {
        event.preventDefault();
        const all = [...target.parentElement!.querySelectorAll<HTMLElement>('.code-tab')];
        const next = all[(all.indexOf(target) - step + all.length) % all.length];
        next.focus();
        next.click();
      }
    });
  }

  #state(id: string): State {
    let state = this.#states.get(id);
    if (!state) {
      state = {
        open: false,
        tab: 'changes',
        chosen: false,
        closed: false,
        diffOf: '',
        folders: new Set(),
        file: '',
        address: '',
        news: false,
        offered: new Set(),
        state: '',
      };
      this.#states.set(id, state);
    }
    return state;
  }

  #now(): { chat: CodeChat; state: State } | undefined {
    const chat = this.#context.chat();
    return chat ? { chat, state: this.#state(chat.id) } : undefined;
  }

  open(chat: string): boolean {
    return this.#states.get(chat)?.open === true;
  }

  html(chat: CodeChat): string {
    const state = this.#state(chat.id);
    return view.pane(chat, {
      tab: state.tab,
      diffOf: state.diffOf,
      diff: this.#diff,
      files: this.#filesOf.startsWith(chat.id + ':') ? this.#files : undefined,
      folders: state.folders,
      file: state.file && this.#file?.path === state.file ? this.#file : undefined,
      address: state.address,
      width: this.#width,
      native: this.#host.native,
      news: state.news,
    });
  }

  /** New data of the open chat. Returns whether the pane opened or closed. */
  async update(chat: CodeChat): Promise<boolean> {
    const state = this.#state(chat.id);
    const before = state.open;
    const wide = globalThis.innerWidth >= beside;
    if (chat.state === 'review' && state.state !== 'review' && wide && !state.closed) {
      state.open = true;
      if (!state.chosen) state.tab = 'changes';
    }
    // A script the person ran is looked at, so its output shows.
    if (chat.script && chat.processes.length && !state.state && wide && !state.closed) {
      state.open = true;
      state.tab = 'processes';
    }
    state.state = chat.state;
    for (const process of chat.processes) {
      const { url } = process;
      if (!url || process.state !== 'running' || state.offered.has(process.id)) continue;
      state.offered.add(process.id);
      state.address = url;
      if (!state.chosen) {
        state.tab = 'preview';
        if (wide && !state.closed) state.open = true;
      } else if (state.tab !== 'preview') state.news = true;
      this.#context.announce(`${process.name} runs at ${url}. It can be previewed.`);
    }
    if (state.open) await this.#load(chat, state);
    return before !== state.open;
  }

  /** What the tab in front needs beyond the chat itself. */
  async #load(chat: CodeChat, state: State): Promise<void> {
    const { step } = this.#context;
    if (state.tab === 'changes' && state.diffOf) {
      if (!chat.changes.some((change) => change.path === state.diffOf)) state.diffOf = '';
      else this.#diff = await step<CodeDiff>('diff', { chat: chat.id, path: state.diffOf });
    }
    if (state.tab !== 'files') return;
    const stamp = `${chat.id}:${chat.updatedAt}`;
    if (this.#filesOf !== stamp) {
      this.#files = await step('tree', { chat: chat.id });
      this.#filesOf = stamp;
    }
    if (state.file) {
      const read = await step<{ text: string; binary: boolean }>('file', {
        chat: chat.id,
        path: state.file,
      }).catch(() => undefined);
      if (read) this.#file = { path: state.file, ...read };
      else state.file = '';
    }
  }

  #area(): WebArea | null {
    const { root } = this.#context;
    const slot = this.#context.here() ? root.querySelector<HTMLElement>('.code-slot') : null;
    if (!slot || document.querySelector('dialog[open]')) return null;
    const { left: x, top: y, width, height } = slot.getBoundingClientRect();
    if (width < 80 || height < 80) return null;
    // Something of the app lies over it, such as an open menu or the small browser.
    for (const across of [0.04, 0.5, 0.96])
      for (const down of [0.04, 0.5, 0.96]) {
        const over = document.elementFromPoint(x + width * across, y + height * down);
        if (!over || !slot.contains(over)) return null;
      }
    return { x, y, width, height };
  }

  /** Puts the page where the pane keeps a place for it, or aside. */
  place(): void {
    if (!this.#host.native) return;
    const state = this.#now()?.state;
    const url = state?.open && state.tab === 'preview' ? state.address : '';
    const area = url ? this.#area() : null;
    const next = area ? `${url} ${JSON.stringify(area)}` : '';
    if (next === this.#placed) return;
    this.#placed = next;
    const load = area && url !== this.#loaded;
    if (load) this.#loaded = url;
    this.#host.show(load ? 'go' : 'show', load ? url : '', area).catch(this.#context.fail);
  }

  /** The page goes, with everything it kept running in it. */
  drop(): void {
    this.#placed = this.#loaded = '';
    if (this.#host.native) this.#host.show('close', '', null).catch(() => {});
  }

  resize(size: number): void {
    const work = this.#context.root.querySelector<HTMLElement>('.code-work');
    const most = work ? Math.max(340, work.clientWidth - 640) : 900;
    this.size = Math.round(Math.min(Math.max(size, 340), 1000));
    work?.style.setProperty('--code-pane', Math.min(this.size, most) + 'px');
    work?.querySelector('.code-resize')?.setAttribute('aria-valuenow', String(this.size));
    globalThis.localStorage?.setItem(widthKey, String(this.size));
  }

  #show(tab: view.PaneTab): Promise<void> {
    const now = this.#now();
    if (!now) return Promise.resolve();
    const { state } = now;
    const opens = !state.open;
    Object.assign(state, { open: true, tab, chosen: true, closed: false });
    if (tab === 'preview') state.news = false;
    return this.#draw(opens);
  }

  async #draw(shape = false): Promise<void> {
    const now = this.#now();
    if (!now) return;
    if (now.state.open) await this.#load(now.chat, now.state);
    if (shape) this.#context.render();
    else this.#context.patch();
    this.place();
  }

  async action(action: string, id: string): Promise<boolean> {
    const now = this.#now();
    if (!now) return false;
    const { chat, state } = now;
    const step = <T>(name: string, body: object = {}) =>
      this.#context.step<T>(name, { chat: chat.id, ...body });
    switch (action) {
      case 'code-pane':
        state.open = id === 'close' ? false : !state.open;
        state.closed = !state.open;
        await this.#draw(true);
        break;
      case 'code-changes':
        await this.#show('changes');
        break;
      case 'code-tab':
        await this.#show(id as view.PaneTab);
        break;
      case 'code-preview':
        state.address = id;
        await this.#show('preview');
        break;
      case 'code-width':
        this.#width = id as view.PreviewWidth;
        await this.#draw();
        break;
      case 'code-reload':
        if (this.#host.native) await this.#host.show('reload', '', this.#area());
        break;
      case 'code-outside':
        if (state.address) await this.#host.outside(state.address);
        break;
      case 'code-diff':
        state.diffOf = state.diffOf === id ? '' : id;
        this.#diff = undefined;
        this.#context.patch();
        await this.#draw();
        break;
      case 'code-whole': {
        const file = await step<{ text: string; binary: boolean }>('file', { path: id });
        this.#context.modal(id, view.wholeFile(file));
        break;
      }
      case 'code-accept': {
        const { conflicts } = await step<{ conflicts: string[] }>('accept', id ? { path: id } : {});
        if (conflicts.length)
          this.#context.notice(
            `${conflicts.length === 1 ? conflicts[0] + ' was' : conflicts.length + ' files were'} changed by you since, so left as it was.`,
            undefined,
            'info',
          );
        else this.#context.announce('Accepted.');
        await this.#context.refresh();
        break;
      }
      case 'code-undo':
      case 'code-discard':
        await step(action.slice(5), { path: id });
        await this.#context.refresh();
        break;
      case 'code-discard-all':
        this.#context.modal(
          'Discard all changes?',
          confirmBody(
            'The copy goes back to how your files were. Your folder is not touched.',
            'code-discard-yes',
            '',
            'Discard',
          ),
        );
        break;
      case 'code-discard-yes':
        await step('discard');
        this.#context.close();
        await this.#context.refresh();
        break;
      case 'code-folder':
        if (!state.folders.delete(id)) state.folders.add(id);
        this.#context.patch();
        break;
      case 'code-open':
        state.file = id;
        await this.#draw();
        break;
      case 'code-file-close':
        state.file = '';
        await this.#draw();
        break;
      case 'code-process-stop':
      case 'code-process-again':
        if (action === 'code-process-again') state.offered.delete(id);
        await this.#context.step(
          action === 'code-process-stop' ? 'stop-process' : 'restart-process',
          { process: id },
        );
        await this.#context.refresh();
        break;
      default:
        return false;
    }
    return true;
  }

  /** The person typed an address. */
  async go(typed: string): Promise<void> {
    const state = this.#now()?.state;
    const url = localPage(typed);
    if (!state) return;
    if (!url)
      return this.#context.notice(
        'The preview shows only pages on this computer.',
        undefined,
        'info',
      );
    state.address = url;
    this.#loaded = this.#placed = '';
    await this.#show('preview');
  }
}
