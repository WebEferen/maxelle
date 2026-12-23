/** The preview of a web page: still by default, with scripts only when the person asks. */
import { previewAddress } from '../bridge/platform.js';
import { staticPage } from './web-frame.js';

export const widths = { desktop: 0, tablet: 768, phone: 390 } as const;
export type Width = keyof typeof widths;
/** Time the preview has to say it is there before it counts as not available. */
const answerMs = 3000;

export class WebPreview {
  readonly place = document.createElement('div');
  /** Never kept: each opening starts without scripts. */
  #scripts = false;
  #html = '';
  #frame: HTMLIFrameElement | undefined;
  #stop = () => {};
  readonly #unavailable: () => void;

  constructor(unavailable: () => void) {
    this.#unavailable = unavailable;
    this.place.className = 'tx-preview';
    // A preview wider than the pane scrolls by keyboard too.
    this.place.tabIndex = 0;
    this.place.setAttribute('role', 'region');
    this.place.setAttribute('aria-label', 'Preview');
  }

  static get canRunScripts(): boolean {
    return !!previewAddress();
  }
  get scripts(): boolean {
    return this.#scripts;
  }
  set scripts(on: boolean) {
    if (on === this.#scripts) return;
    this.#scripts = on;
    this.#draw();
  }
  set width(width: Width) {
    this.place.style.setProperty('--tx-page', widths[width] ? widths[width] + 'px' : '100%');
  }

  show(html: string): void {
    if (html === this.#html && this.#frame) return;
    this.#html = html;
    this.#draw();
  }

  /** A new frame each time, so nothing a page did is left over. */
  #draw(): void {
    this.#stop();
    const frame = document.createElement('iframe');
    frame.title = 'Preview of the page';
    frame.referrerPolicy = 'no-referrer';
    const address = this.#scripts ? previewAddress() : undefined;
    if (address) {
      frame.setAttribute('sandbox', 'allow-scripts');
      const html = this.#html;
      const heard = (event: MessageEvent) => {
        if (event.source !== frame.contentWindow || event.data !== 'maxelle-preview-ready') return;
        stop();
        // Its origin is opaque, so no narrower target can be named.
        frame.contentWindow?.postMessage(html, '*');
      };
      const late = setTimeout(() => {
        stop();
        this.scripts = false;
        this.#unavailable();
      }, answerMs);
      const stop = () => {
        clearTimeout(late);
        removeEventListener('message', heard);
      };
      addEventListener('message', heard);
      this.#stop = stop;
      frame.src = address;
    } else {
      frame.setAttribute('sandbox', '');
      frame.srcdoc = staticPage(this.#html);
    }
    this.#frame = frame;
    this.place.replaceChildren(frame);
  }

  destroy(): void {
    this.#stop();
    this.#frame = undefined;
    this.place.replaceChildren();
  }
}
