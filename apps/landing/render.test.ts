import test from 'node:test';
import assert from 'node:assert/strict';
import { mediaFiles, renderChangelog, renderLanding, renderPage, siteFiles } from './render.js';
import { threadBox, threadPoints } from './thread.js';
import { createConnectorRegistry } from '../../packages/integrations/catalog.js';
import { pages } from './pages.js';
import { answer } from './api/releases.js';
import { readReleases } from './releases.js';

const template =
  '<!-- slot:film-background --><!-- slot:film-controls --><!-- slot:trailer-dialog -->';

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

test('the page names only services the app has, and an unknown slot fails the build', () => {
  const slot = '<!-- slot:integrations -->';
  const { catalog } = createConnectorRegistry([], '');
  const html = renderLanding(slot, new Set(), catalog);
  assert.match(
    html,
    new RegExp(`${catalog.filter(({ category }) => category !== 'mac').length} are ready to add`),
  );
  assert.match(html, /<\/svg>Linear<\/li>/);
  assert.throws(() => renderLanding(slot, new Set(), []), /Unknown service/);
  assert.throws(() => renderLanding('<!-- slot:nope -->', new Set(), []), /Unknown slot/);
});

const published = {
  tag_name: 'v1.2.0',
  published_at: '2027-01-04T07:00:00Z',
  body: '### New\n\n- Add <b>calls</b>\n\n[All](https://github.com/a/b) [x](javascript:1)',
  assets: [{ name: 'Maxelle-macOS-arm64.dmg', size: 120_000_000 }],
};

test('only files that exist publicly get a download link', () => {
  const slot = '<!-- slot:download --><!-- slot:footer -->';
  const before = renderLanding(slot, new Set(), []);
  assert.doesNotMatch(before, /\/download\/|\/changelog|releases/);
  const [release] = readReleases([{ ...published, draft: true }, published]);
  const after = renderLanding(slot, new Set(), [], release);
  assert.match(after, /href="\/download\/mac">Download<\/a><small>120 MB/);
  assert.doesNotMatch(after, /download\/windows/);
  assert.match(after, /Version 1\.2\.0, January 4, 2027/);
});

test('the changelog escapes notes and links only to GitHub', () => {
  const html = renderChangelog(readReleases([published]));
  assert.match(html, /<li>Add &lt;b&gt;calls&lt;\/b&gt;<\/li>/);
  assert.match(html, /<a href="https:\/\/github\.com\/a\/b">All<\/a>/);
  assert.doesNotMatch(html, /href="javascript/);
});

test('the newest release reaches a page that was built before it', async () => {
  const ask = (view: string, load: () => Promise<ReturnType<typeof readReleases>>) =>
    answer('https://maxelle.ai/api/releases' + view, load);
  const newest = async () => readReleases([published]);
  const cards = await ask('', newest);
  assert.match(cards.headers.get('cache-control')!, /s-maxage=600/);
  assert.match(await cards.text(), /Version 1\.2\.0.*href="\/download\/mac"/);
  assert.match(await (await ask('?view=changelog', newest)).text(), /<h2>1\.2\.0<\/h2>/);
  assert.equal((await ask('', async () => [])).status, 204);
  assert.equal(
    (await ask('?view=changelog', async () => [])).headers.get('location'),
    '/#download',
  );
  const failed = await ask('', () => Promise.reject(new Error('limit')));
  assert.equal(failed.status, 502);
  assert.equal(failed.headers.get('cache-control'), 'no-store');
});

test('structured data parses and the sitemap lists only pages that exist', () => {
  const html = renderLanding('<!-- slot:structured-data -->', new Set(mediaFiles), []);
  const data = JSON.parse(/<script[^>]*>(.*)<\/script>/.exec(html)![1]!);
  assert.equal(data['@graph'].length, 5);
  assert.doesNotMatch(siteFiles(false, '2027-01-04')['sitemap.xml']!, /changelog/);
  assert.match(siteFiles(true, '2027-01-04')['sitemap.xml']!, /maxelle\.ai\/changelog/);
  assert.doesNotMatch(siteFiles(false, '2027-01-04')['llms.txt']!, /changelog/);
  assert.match(siteFiles(true, '2027-01-04')['llms.txt']!, /\(https:\/\/maxelle\.ai\/privacy\)/);
});

test('the policy and the terms wait until it is known who runs Maxelle', () => {
  assert.deepEqual(
    pages({ name: '', email: '', address: '', numbers: '' }).map(({ path }) => path),
    ['contact'],
  );
  const all = pages({
    name: 'A & B',
    email: 'hi@example.com',
    address: 'Street 1',
    numbers: 'No. 1',
  });
  assert.deepEqual(
    all.map(({ path }) => path),
    ['contact', 'privacy', 'terms'],
  );
  for (const page of all) {
    const html = renderPage(page, false);
    assert.match(html, /<a href="mailto:hi@example\.com">hi@example\.com<\/a>/);
    assert.doesNotMatch(html, /A & B/);
  }
});

test('the line is in the page before any script and only ever moves forward', () => {
  assert.match(renderLanding('<!-- slot:thread -->', new Set(), []), /<path d="M40\.0 /);
  const points = threadPoints();
  for (let at = 1; at < points.length; at++)
    assert.ok(points[at]!.centre >= points[at - 1]!.centre, `point ${at}`);
  for (const { x, y } of points)
    assert.ok(x > 0 && x < threadBox.width && y > 0 && y < threadBox.height, `${x} ${y}`);
});

test('every link to the code opens in a new tab and keeps the page out of its reach', () => {
  const html = renderLanding(
    '<!-- slot:source-button --><!-- slot:source --><!-- slot:footer -->',
    new Set(),
    [],
  );
  const links = html.match(/<a href="https:\/\/github\.com[^>]*>/g)!;
  assert.equal(links.length, 7);
  for (const link of links) assert.match(link, /target="_blank" rel="noopener"/);
});
