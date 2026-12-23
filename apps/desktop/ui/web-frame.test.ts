import assert from 'node:assert/strict';
import test from 'node:test';
import { staticPage, webText } from './web-frame.js';

test('a still page has its policy first and no way to write a link element', () => {
  const page = staticPage(
    '<!DOCTYPE html><LiNk rel=preconnect href="//a"><link/rel=dns-prefetch><iframe SRCDOC = "&lt;link rel=preconnect>"></iframe><p>link</p>',
  );
  assert.match(page, /^<!DOCTYPE html><meta http-equiv="Content-Security-Policy"/);
  assert.doesNotMatch(page, /<link[\s/>]/i);
  assert.doesNotMatch(page, /\ssrcdoc\s*=/i);
  assert.match(page, /<p>link<\/p>/);
  assert.match(staticPage('<p>x</p>'), /^<meta http-equiv/);
});

test('the words of a page come without its code', () => {
  assert.equal(
    webText(
      '<head><style>p{}</style><title>T</title></head><h2>Head &amp; more</h2><p>One</p><ul><li>a</li></ul><script>secret()</script>',
    ),
    'T\n\n## Head & more\n\nOne\n\n- a',
  );
});
