import type { WebViewState } from '@maxelle/desktop-platform';
import { icon, type IconName } from '@maxelle/design-system';
import type { LiveControl } from '../control.js';
import { escapeText as e } from '../view-helpers.js';

const tool = (action: string, label: string, pictogram: IconName, disabled = false, id = '') =>
  `<button type="button" class="web-tool" data-web="${action}" data-id="${e(id)}" aria-label="${e(label)}" title="${e(label)}"${disabled ? ' disabled' : ''}>${icon(pictogram)}</button>`;

export const siteOf = (url: string) =>
  (URL.parse(url)?.hostname ?? '').replace(/^www\./, '') || 'New tab';

/** What somebody typed, as an address or as a search. */
export function addressOf(typed: string): string {
  const text = typed.trim();
  if (!text) return '';
  if (/^https?:\/\//i.test(text)) return URL.parse(text)?.href ?? '';
  const site = /^(localhost|[\w-]+(\.[\w-]+)*\.[a-z]{2,}|\d+(\.\d+){3})(:\d+)?([/?#]|$)/i;
  if (!/\s/.test(text) && site.test(text))
    return URL.parse((/^(localhost|\d)/i.test(text) ? 'http://' : 'https://') + text)?.href ?? '';
  return 'https://duckduckgo.com/?q=' + encodeURIComponent(text);
}

export const shownTab = (state: WebViewState) =>
  state.tabs.find((tab) => tab.id === state.shown) ?? state.tabs[0];

export function webTabs(state: WebViewState): string {
  return (
    state.tabs
      .map((tab) => {
        const on = tab.id === state.shown;
        const name = tab.title || siteOf(tab.url);
        const agent = tab.id === state.agent;
        return `<div class="web-tab"${on ? ' data-on' : ''}>
          <button type="button" data-web="show" data-id="${tab.id}" aria-pressed="${on}" title="${e(name)}">${agent ? '<i aria-hidden="true"></i><span class="sr-only">The agent works here: </span>' : ''}<span>${e(name)}</span></button>
          ${tool('close', 'Close ' + name, 'close', false, String(tab.id))}</div>`;
      })
      .join('') + tool('new', 'New tab', 'plus')
  );
}

export function webTools(state: WebViewState): string {
  const tab = shownTab(state);
  return (
    tool('back', 'Back', 'left', !tab?.back) +
    tool('forward', 'Forward', 'right', !tab?.forward) +
    tool('reload', 'Reload', 'reload', !tab)
  );
}

/** The line under the page: what the agent does, or what it asks. */
export function webStatus(live: LiveControl | undefined, idle: string): string {
  if (!live) return idle ? `<span class="web-now">${e(idle)}</span>` : '';
  const { ask, steps } = live.status;
  const answer = (id: string, label: string, primary = false) =>
    `<button type="button" class="jx-button${primary ? ' primary' : ' jx-button--ghost'}" data-web="answer" data-id="${id}">${label}</button>`;
  if (ask) {
    const yours = ask.kind === 'hand-over';
    return `<span class="web-now" role="alert">${e(ask.text)}</span><span class="web-answers">${answer('decline', yours ? 'I can’t' : 'Don’t')}${answer('allow', yours ? 'Done, go on' : 'Allow', true)}</span>`;
  }
  return `<i class="web-pulse" aria-hidden="true"></i><span class="web-now">${e(steps.at(-1) ?? 'Thinking')}</span><span class="web-answers">${answer('stop', 'Stop')}</span>`;
}

export const webPane = () => `
  <div class="web-large">
    <header><div class="web-tabs" role="group" aria-label="Tabs"></div>
      ${tool('small', 'Make the browser small', 'minimize')}${tool('close-all', 'Close the browser', 'close')}</header>
    <div class="web-bar"><span class="web-tools"></span>
      <form class="web-go"><input type="text" name="address" aria-label="Address or search" placeholder="Search or type an address" autocomplete="off" spellcheck="false"></form>
      ${tool('outside', 'Open in your browser', 'open')}</div>
  </div>
  <div class="web-slot"><img alt="" hidden>
    <button type="button" class="web-expand" data-web="large"></button>
    ${tool('close-all', 'Close the browser', 'close')}</div>
  <footer class="web-status"></footer>`;
