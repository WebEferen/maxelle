import assert from 'node:assert/strict';
import test from 'node:test';
import { desktopShell, menuRoom } from './navigation.js';
import type { Page } from './types.js';

test('exactly one tab is marked on every page, Dashboard first', () => {
  const marked = (page: Page) =>
    [...desktopShell(page, false, '').matchAll(/data-id="(\w+)"[^>]*aria-current="page"/g)].map(
      ([, id]) => id,
    );
  assert.deepEqual(marked('home'), ['home']);
  assert.deepEqual(marked('team'), ['team']);
  assert.deepEqual(marked('room'), ['chats']);
  assert.match(desktopShell('home', false, ''), /<nav[^>]*><div[^>]*><button[^>]*data-id="home"/);
});

test('a paid plan shows as a named gem on the logo and Basic shows nothing', () => {
  assert.doesNotMatch(desktopShell('home', false, ''), /dock-plan/);
  const paid = desktopShell('home', false, '', '', 'ultimate');
  assert.match(paid, /class="dock-plan" data-plan="ultimate"/);
  assert.match(paid, /aria-label="Maxelle Ultimate, go to Dashboard"/);
});

test('what does not fit moves behind one button, and the open page is named there', () => {
  assert.equal(menuRoom(1440, 1000) >= 11, true);
  assert.equal(menuRoom(1440, 700), 9);
  assert.equal(menuRoom(1440, 700, true), 8);
  assert.equal(menuRoom(1440, 100), 4);
  const all = desktopShell('home', false, '', '', 'premium', 'on', 11);
  assert.doesNotMatch(all, /dock-tray/);
  const ids = (html: string) => [...html.matchAll(/data-id="(\w+)"/g)].map(([, id]) => id);
  const small = desktopShell('documents', false, '', '', 'premium', 'on', 9);
  const apart = (html: string) => {
    const [, tray = ''] = /id="dock-tray"(.*?)<\/div>/s.exec(html) ?? [];
    return [html.replace(tray, ''), tray] as const;
  };
  const [menu, tray] = apart(small);
  assert.equal([...menu.matchAll(/class="dock-link"/g)].length, 9);
  for (const id of ['documents', 'code', 'integrations']) {
    assert.ok(!ids(menu).includes(id), id);
    assert.ok(ids(tray).includes(id), id);
  }
  assert.match(menu, /data-id="chats"(?:(?!data-id).)*id="dock-more-button"/s);
  assert.match(menu, /aria-label="More, Documents is open"[^>]*aria-current="true"/);
  const [least] = apart(desktopShell('home', false, '', '', 'premium', 'on', 4));
  assert.deepEqual(ids(least), ['home', 'home', 'chats', 'settings']);
});

test('Code opens the plans for people who do not have it', () => {
  const offer = desktopShell('home', false, '', '', 'basic', 'offer');
  assert.match(
    offer,
    /data-action="premium" data-focus="offer-code" aria-label="Code, comes with Premium"/,
  );
  assert.doesNotMatch(offer, /data-id="code"/);
  assert.doesNotMatch(desktopShell('home', false, ''), /Code/);
});
