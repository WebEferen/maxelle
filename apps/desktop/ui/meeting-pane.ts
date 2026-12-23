import { clock, meetingActions, meetingHead, meetingLines, meetingPane } from './views/meeting.js';
import type { MeetingStatus } from '@maxelle/desktop-platform';
import type { MeetingView } from './meetings.js';

const beside = 1000;

interface PaneContext {
  /** The meeting of the conversation on the screen. */
  view(): MeetingView | undefined;
  recording(): MeetingStatus | undefined;
  auto(on: boolean): void;
}

/** The panel of a meeting. It lives beside the page and changes in place, so focus stays. */
export class MeetingPane {
  readonly #context: PaneContext;
  readonly #root = document.createElement('section');
  /** Shown on every other page for as long as something is recorded. */
  readonly #mark = document.createElement('button');
  readonly #drawn = new Map<string, string>();
  #id = '';
  #open = false;

  constructor(context: PaneContext) {
    this.#context = context;
    const root = this.#root;
    root.id = 'meeting-pane';
    root.hidden = true;
    root.setAttribute('aria-label', 'Meeting');
    root.innerHTML = meetingPane();
    this.#mark.type = 'button';
    this.#mark.className = 'meet-mark';
    this.#mark.hidden = true;
    this.#mark.dataset.action = 'meeting-show';
    this.#mark.innerHTML = '<span class="meet-dot" aria-hidden="true"></span><span></span>';
    document.body.append(root, this.#mark);
    root.addEventListener('click', (event) => {
      if (event.target instanceof Element && event.target.closest('[data-meeting="fold"]')) {
        this.#open = !this.#open;
        this.rendered();
      }
    });
    root.addEventListener('change', (event) => {
      if (event.target instanceof HTMLInputElement && event.target.dataset.meeting === 'auto')
        this.#context.auto(event.target.checked);
    });
    addEventListener('resize', () => this.rendered());
  }

  #put(selector: string, html: string): boolean {
    if (this.#drawn.get(selector) === html) return false;
    const part = this.#root.querySelector<HTMLElement>(selector)!;
    const held = part.contains(document.activeElement)
      ? (document.activeElement as HTMLElement)
      : undefined;
    this.#drawn.set(selector, html);
    part.innerHTML = html;
    if (held) {
      const { action, id, meeting } = held.dataset;
      const again = action
        ? `[data-action="${action}"][data-id="${id ?? ''}"]`
        : `[data-meeting="${meeting}"]`;
      (part.querySelector<HTMLElement>(again) ?? part.querySelector('button'))?.focus();
    }
    return true;
  }

  mark(): void {
    const status = this.#context.recording();
    this.#mark.hidden = !status;
    if (!status) return;
    this.#mark.lastElementChild!.textContent = `${status.phase === 'paused' ? 'Paused' : 'Recording'} ${clock(status.seconds)}`;
  }

  rendered(): void {
    const covered = [
      ...document.querySelectorAll<HTMLElement>('#document-pane, #web-pane, #cloud-pane'),
    ];
    const view = covered.some((pane) => !pane.hidden) ? undefined : this.#context.view();
    const page = document.body;
    this.#root.hidden = !view;
    const split = !!view && innerWidth >= beside;
    page.toggleAttribute('data-meeting-beside', split);
    page.toggleAttribute('data-meeting-above', !!view && !split);
    if (!view) return;
    const dock = document.querySelector<HTMLElement>('.dock-slot');
    const side = dock && dock.offsetHeight > dock.offsetWidth ? dock.offsetWidth : 0;
    document.documentElement.style.setProperty('--meet-start', side + 8 + 'px');
    if (this.#id !== view.meeting.id) {
      this.#id = view.meeting.id;
      this.#drawn.clear();
      this.#open = false;
    }
    this.#root.toggleAttribute('data-open', this.#open || split);
    const fold = this.#root.querySelector<HTMLElement>('.meet-fold')!;
    fold.setAttribute('aria-expanded', String(this.#open || split));
    this.#put('.meet-head', meetingHead(view));
    this.#put('.meet-body', meetingActions(view));
    const list = this.#root.querySelector<HTMLElement>('.meet-lines')!;
    const atEnd = list.scrollHeight - list.scrollTop - list.clientHeight < 40;
    if (this.#put('.meet-lines', meetingLines(view)) && atEnd) list.scrollTop = list.scrollHeight;
    if (!split && !this.#open)
      document.documentElement.style.setProperty(
        '--meet-height',
        this.#root.offsetHeight + 16 + 'px',
      );
  }
}
