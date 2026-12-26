import { icon, type IconName } from '@maxelle/design-system';
import type { CloudComputerView } from '@maxelle/desktop-platform';
import type { Input } from '../../../../packages/cloud-computer/protocol.js';
import type { LiveControl } from '../control.js';
import { escapeText as e } from '../view-helpers.js';

export function hoursLeft(seconds: number): string {
  if (seconds < 0) return '';
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  return `${hours ? hours + ' h ' : ''}${minutes % 60} min left this month`;
}

/** Where a pointer is on the screen, as fractions, for a picture fitted inside its box. */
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

/** Turns a key press into what the computer gets. */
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

const watchedText = (phones: number) =>
  phones > 1 ? `${phones} phones are watching` : 'A phone is watching';

const stopPhone = (label: string, tip: string): string =>
  `<button type="button" class="dock-link dock-watched" data-action="phone-stop" aria-label="Stop phone. ${label}">
        <span class="dock-glyph">${icon('phone')}</span><span class="dock-label" aria-hidden="true">Stop phone</span>
        <span class="dock-tip" aria-hidden="true">${tip}. Stop</span></button>`;

/** In the sidebar while the pane is closed, so nobody watches without it showing. */
export const watchedButton = (phones: number): string =>
  phones ? stopPhone(watchedText(phones) + ' your cloud computer', watchedText(phones)) : '';

export interface WatchedBy {
  id: string;
  name: string;
  scope: 'window' | 'screen';
  controlling?: boolean;
}
export const watchedHere = ({ name, scope, controlling }: WatchedBy) =>
  `${name} ${controlling ? 'controls' : 'sees'} ${scope === 'screen' ? 'this screen' : 'the browser of Maxelle'}`;
/** The same while a phone sees this computer itself. */
export const watchedHereButton = (by: WatchedBy): string =>
  stopPhone(e(watchedHere(by)), e(watchedHere(by)));

export type Holder = 'you' | 'other' | 'agent' | '';
export const holderOf = (view: CloudComputerView, live: LiveControl | undefined): Holder =>
  view.held ? 'you' : view.elsewhere ? 'other' : live ? 'agent' : '';

/** Who is in control, what happens, and what the person can do about it. */
export function cloudStatusLine(view: CloudComputerView, live: LiveControl | undefined): string {
  const holder = holderOf(view, live);
  const badge = holder
    ? `<span class="cloud-holder" data-holder="${holder}" role="status"><i aria-hidden="true"></i>${{ you: 'You are in control', other: 'Another device is in control', agent: 'Maxelle is in control' }[holder]}</span>`
    : '';
  const ask = live?.status.ask;
  const signIn = ask?.kind === 'hand-over';
  const said = view.held
    ? ask
      ? ask.text
      : 'Agents do not see what you type into web pages. Shift+Escape leaves the screen.'
    : (ask?.text ??
      (live ? (live.status.steps.at(-1) ?? 'Thinking') : view.state === 'on' ? '' : view.error));
  const buttons = view.held
    ? answer('give', 'Give back', true)
    : view.elsewhere
      ? answer('take', 'Take over', true)
      : view.state !== 'on'
        ? (view.state === 'off' ? answer('start', 'Start', true) : '') +
          (live ? answer('stop', 'Stop') : '')
        : ask
          ? signIn
            ? answer('decline', 'I can’t') + answer('take', 'Sign in yourself', true)
            : answer('decline', 'Don’t') + answer('allow', 'Allow', true)
          : answer('take', 'Take over') + (live ? answer('stop', 'Stop') : '');
  const watched = view.phones
    ? `<span class="cloud-holder" data-holder="phone" role="status"><i aria-hidden="true"></i>${watchedText(view.phones)}</span>` +
      answer('disconnect', 'Stop phone')
    : '';
  return (
    watched +
    badge +
    `<span class="web-now"${ask ? ' role="alert"' : ''}>${e(said)}</span>` +
    `<span class="web-answers">${buttons}</span>`
  );
}

/** What stands in place of the picture. */
export const cloudWaiting = ({ state }: CloudComputerView): string =>
  state === 'starting'
    ? '<p>Starting your cloud computer. The first time takes about two minutes.</p>'
    : state === 'off'
      ? '<p>Your cloud computer is off.</p>'
      : '<p>Almost there…</p>';

export const cloudPane = () => `
  <header><strong>${icon('cloud')}<span>Cloud computer</span></strong>
    <span class="cloud-hours"></span>
    <button type="button" class="jx-button jx-button--ghost cloud-off" data-cloud="off">Turn off</button>
    ${tool('small', 'Make it small', 'minimize')}${tool('hide', 'Hide the cloud computer', 'close')}</header>
  <div class="cloud-screen"><img alt="The screen of your cloud computer" hidden draggable="false">
    <textarea class="cloud-keys" aria-label="Type on your cloud computer" autocomplete="off" autocapitalize="off" spellcheck="false" hidden></textarea>
    <div class="cloud-wait"><div class="home-art" aria-hidden="true"></div><div class="cloud-say" role="status"></div></div>
    <button type="button" class="web-expand" data-cloud="large" aria-label="Open the cloud computer"></button></div>
  <footer class="web-status"></footer>`;
