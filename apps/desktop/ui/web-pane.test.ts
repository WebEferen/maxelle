import assert from 'node:assert/strict';
import test from 'node:test';
import { addressOf, webStatus, webTabs } from './views/web-pane.js';

test('typed text becomes an address or a search', () => {
  for (const [typed, url] of [
    ['example.com', 'https://example.com/'],
    ['example.com:8080/a?b=1', 'https://example.com:8080/a?b=1'],
    ['localhost:3000', 'http://localhost:3000/'],
    ['http://a.pl/x', 'http://a.pl/x'],
    ['pogoda w Tatrach', 'https://duckduckgo.com/?q=pogoda%20w%20Tatrach'],
    ['javascript:alert(1)', 'https://duckduckgo.com/?q=javascript%3Aalert(1)'],
    ['file:///etc/passwd', 'https://duckduckgo.com/?q=file%3A%2F%2F%2Fetc%2Fpasswd'],
    ['  ', ''],
  ])
    assert.equal(addressOf(typed), url);
});

test('the name of a page and the words of an agent never become markup', () => {
  const evil = '"><img src=x onerror=alert(1)>';
  const tab = {
    id: 1,
    url: 'https://a.pl',
    title: evil,
    loading: false,
    back: true,
    forward: true,
  };
  assert.doesNotMatch(webTabs({ tabs: [tab], shown: 1, agent: 1 }), /<img/);
  const status = { id: 'r', state: 'waiting' as const, steps: [], work: [], text: '' };
  const ask = { id: 'q', kind: 'approve' as const, text: evil };
  const line = webStatus({ target: 'browser', status: { ...status, ask } }, '');
  assert.doesNotMatch(line, /<img/);
  assert.match(line, /Allow/);
});
