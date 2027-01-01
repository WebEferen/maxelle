import assert from 'node:assert/strict';
import test from 'node:test';
import { composer } from './composer.js';

test('Send keeps an accessible name and a hover title', () => {
  const html = composer({
    id: 'home-compose',
    placeholder: 'Message Maxelle…',
    maxLength: 16000,
    who: '',
    members: ['maxelle'],
    model: 'Local · llama3.2',
    value: 'Hello',
  });
  assert.match(html, /aria-label="Send"/);
  assert.match(html, /title="Send"/);
  assert.match(html, /class="[^"]*composer-send/);
});
