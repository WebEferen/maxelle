import test from 'node:test';
import assert from 'node:assert/strict';
import { mediaFiles, renderLanding } from './render.js';

const template =
  '<!-- slot:film-background --><!-- slot:film-controls --><!-- slot:trailer-dialog --><!-- slot:roadmap -->';

test('without media the film section is a still with no video, buttons or dialog', () => {
  const html = renderLanding(template, new Set(), []);
  assert.match(html, /class="film-still"/);
  assert.doesNotMatch(html, /<video|<button|<dialog|\.\/media\//);
});

test('every media file is referenced once it exists', () => {
  const html = renderLanding(template, new Set(mediaFiles), []);
  for (const name of mediaFiles) assert.ok(html.includes('./media/' + name), name);
  assert.match(html, / muted loop playsinline /);
  assert.doesNotMatch(html, /autoplay/);
  assert.match(html, /id="film-toggle"/);
  assert.match(html, /id="trailer-open"/);
});

test('videos without posters omit the poster, and a poster alone stays a still image', () => {
  const videos = renderLanding(template, new Set(['background.mp4', 'trailer.mp4']), []);
  assert.doesNotMatch(videos, /poster/);
  const still = renderLanding(template, new Set(['background-poster.jpg']), []);
  assert.match(still, /<img class="film-video" src="\.\/media\/background-poster\.jpg"/);
  assert.doesNotMatch(still, /<video|<button/);
});

test('roadmap text is escaped and an unknown slot fails the build', () => {
  const html = renderLanding(template, new Set(), [{ title: '<b>', note: '&', items: ['"x"'] }]);
  assert.match(html, /<h3>&lt;b&gt;<\/h3><p>&amp;<\/p><ul><li>&quot;x&quot;<\/li>/);
  assert.throws(() => renderLanding('<!-- slot:nope -->', new Set(), []), /Unknown slot/);
});
