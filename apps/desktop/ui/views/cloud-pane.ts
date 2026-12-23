import { icon, type IconName } from '@maxelle/design-system';
import type { CloudComputerView } from '@maxelle/desktop-platform';
import type { Input } from '../../../../packages/cloud-computer/protocol.js';
import type { LiveControl } from '../control.js';
import { escapeText as e } from '../view-helpers.js';
import { siteOf } from './web-pane.js';

export function hoursLeft(seconds: number): string {
  if (seconds < 0) return '';
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  return `${hours ? hours + ' h ' : ''}${minutes % 60} min left this month`;
}

/** Where a pointer is on the page, as fractions, for a picture fitted inside its box. */
export function pointOn(
  box: { left: number; top: number; width: number; height: number },
  picture: { width: number; height: number },
  x: number,
  y: number,
): { x: number; y: number } | undefined {
  if (!picture.width || !picture.height || !box.width || !box.height) return undefined;
  const scale = Math.min(box.width / picture.width, box.height / picture.height);
  const width = picture.width * scale;
  const height = picture.height * scale;
  const at = {
    x: (x - box.left - (box.width - width) / 2) / width,
    y: (y - box.top - (box.height - height) / 2) / height,
  };
  return at.x < 0 || at.x > 1 || at.y < 0 || at.y > 1 ? undefined : at;
}

const modifiers = (event: KeyboardEvent | MouseEvent) =>
  // The computer runs Linux, where Control does what Command does on a Mac.
  (event.altKey ? 1 : 0) | (event.ctrlKey || event.metaKey ? 2 : 0) | (event.shiftKey ? 8 : 0);

/** Turns a key press into what the page on the computer gets. */
export function keyInput(event: KeyboardEvent, down: boolean): Input {
  const printable = event.key.length === 1 && !event.ctrlKey && !event.metaKey;
  const enter = event.key === 'Enter';
  return {
    kind: 'key',
    down,
    key: event.key,
    code: event.code,
    keyCode: event.keyCode,
    // A letter typed with Option or AltGr is that letter, not a shortcut.
    modifiers: printable ? (event.shiftKey ? 8 : 0) : modifiers(event),
    ...(down && (printable || enter) ? { text: enter ? '\r' : event.key } : {}),
  };
}

const tool = (action: string, label: string, pictogram: IconName) =>
  `<button type="button" class="web-tool" data-cloud="${action}" aria-label="${label}" title="${label}">${icon(pictogram)}</button>`;
const answer = (action: string, label: string, primary = false) =>
  `<button type="button" class="jx-button${primary ? ' primary' : ' jx-button--ghost'}" data-cloud="${action}">${label}</button>`;

export type Holder = 'you' | 'agent' | '';
export const holderOf = (view: CloudComputerView, live: LiveControl | undefined): Holder =>
  view.held ? 'you' : live ? 'agent' : '';

/** Who is in control, what happens, and what the person can do about it. */
export function cloudStatusLine(view: CloudComputerView, live: LiveControl | undefined): string {
  const holder = holderOf(view, live);
  const badge = holder
    ? `<span class="cloud-holder" data-holder="${holder}" role="status"><i aria-hidden="true"></i>${holder === 'you' ? 'You are in control' : 'Maxelle is in control'}</span>`
    : '';
  const ask = live?.status.ask;
  const signIn = ask?.kind === 'hand-over';
  const said = view.held
    ? ask
      ? ask.text
      : 'What you type goes only to the page. Shift+Escape leaves it.'
    : (ask?.text ??
      (live ? (live.status.steps.at(-1) ?? 'Thinking') : view.state === 'on' ? '' : view.error));
  const buttons = view.held
    ? answer('give', 'Give back', true)
    : view.state !== 'on'
      ? (view.state === 'off' ? answer('start', 'Start', true) : '') +
        (live ? answer('stop', 'Stop') : '')
      : ask
        ? signIn
          ? answer('decline', 'I can’t') + answer('take', 'Sign in yourself', true)
          : answer('decline', 'Don’t') + answer('allow', 'Allow', true)
        : answer('take', 'Take over') + (live ? answer('stop', 'Stop') : '');
  return (
    badge +
    `<span class="web-now"${ask ? ' role="alert"' : ''}>${e(said)}</span>` +
    `<span class="web-answers">${buttons}</span>`
  );
}

/** The browser there shows a tab nobody has opened anything in. */
export const onEmptyTab = ({ state, tabs, shown }: CloudComputerView): boolean =>
  state === 'on' && tabs.find((tab) => tab.id === shown)?.url === 'about:blank';

/** What stands in place of the picture. */
export const cloudWaiting = (
  view: CloudComputerView,
  working = false,
  empty = onEmptyTab(view),
): string => {
  if (view.state === 'starting')
    return '<p>Starting your cloud computer. The first time takes a minute.</p>';
  if (view.state === 'off') return '<p>Your cloud computer is off.</p>';
  if (working || !empty) return '<p>Opening the page…</p>';
  return (
    '<strong>What should we open?</strong>' +
    '<p>Type an address or a search above. Or ask Maxelle in a conversation, for example: “Use the cloud computer to compare train times to Gdańsk”.</p>'
  );
};

const across = 64;
const down = 40;
/** A browser that has drawn nothing yet sends plain bands: every row has one colour. */
export function isEmptyPicture(pixels: ArrayLike<number>, columns = across): boolean {
  for (let row = 0; row < pixels.length; row += columns * 4)
    for (let channel = 0; channel < 3; channel++) {
      let low = 255;
      let high = 0;
      for (let at = row + channel; at < row + columns * 4; at += 4) {
        low = Math.min(low, pixels[at]);
        high = Math.max(high, pixels[at]);
      }
      if (high - low > 8) return false;
    }
  return true;
}
export function looksEmpty(image: HTMLImageElement): boolean {
  const canvas = document.createElement('canvas');
  canvas.width = across;
  canvas.height = down;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) return false;
  context.drawImage(image, 0, 0, across, down);
  return isEmptyPicture(context.getImageData(0, 0, across, down).data);
}

export function cloudTabs({ tabs, shown }: CloudComputerView): string {
  if (!tabs.length) return '';
  return (
    tabs
      .map((tab) => {
        const blank = tab.url === 'about:blank' || !tab.url;
        const name = blank ? 'New tab' : tab.title || siteOf(tab.url);
        const at = `data-id="${e(tab.id)}"`;
        return (
          `<div class="web-tab"${tab.id === shown ? ' data-on' : ''}><button type="button" data-cloud="tab" ${at} aria-pressed="${tab.id === shown}" title="${e(name)}"><span>${e(name)}</span></button>` +
          `<button type="button" class="web-tool" data-cloud="close-tab" ${at} aria-label="${e('Close ' + name)}">${icon('close')}</button></div>`
        );
      })
      .join('') + tool('new-tab', 'New tab', 'plus')
  );
}
export const shownAddress = ({ tabs, shown }: CloudComputerView): string => {
  const url = tabs.find((tab) => tab.id === shown)?.url ?? '';
  return url === 'about:blank' ? '' : url;
};

export const cloudPane = () => `
  <header><strong>${icon('cloud')}<span>Cloud computer</span></strong>
    <div class="web-tabs" role="group" aria-label="Tabs on the cloud computer"></div><span class="cloud-hours"></span>
    <button type="button" class="jx-button jx-button--ghost cloud-off" data-cloud="off">Turn off</button>
    ${tool('small', 'Make it small', 'minimize')}${tool('hide', 'Hide the cloud computer', 'close')}</header>
  <div class="web-bar"><span class="web-tools">${tool('back', 'Back', 'left')}${tool('forward', 'Forward', 'right')}${tool('reload', 'Reload', 'reload')}</span>
    <form class="web-go"><input type="text" name="address" aria-label="Address or search on the cloud computer" placeholder="Search or type an address" autocomplete="off" spellcheck="false"></form></div>
  <div class="cloud-screen"><img alt="The page on your cloud computer" hidden draggable="false">
    <textarea class="cloud-keys" aria-label="Type into the page on your cloud computer" autocomplete="off" autocapitalize="off" spellcheck="false" hidden></textarea>
    <div class="cloud-wait"><div class="home-art" aria-hidden="true"></div><div class="cloud-say" role="status"></div></div>
    <button type="button" class="web-expand" data-cloud="large" aria-label="Open the cloud computer"></button></div>
  <footer class="web-status"></footer>`;
