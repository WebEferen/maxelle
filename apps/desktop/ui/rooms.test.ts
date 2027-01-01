import assert from 'node:assert/strict';
import test from 'node:test';
import { replyError } from './views/rooms.js';

test('Choose model opens Settings on the Model section', () => {
  const html = replyError(
    'Could not get a reply. Check the provider, model, credentials and connection. (503)',
  );
  assert.match(html, /data-action="choose-model"/);
  assert.match(html, />Choose model</);
  assert.doesNotMatch(html, /data-action="go"[^>]*data-id="settings"/);
});
