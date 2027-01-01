import assert from 'node:assert/strict';
import test from 'node:test';
import {
  latestTag,
  nextVersion,
  noted,
  releaseNotes,
  updateFeed,
  writtenNotes,
} from './release.js';

test('versions count up from the newest tag, and a higher one in the code wins', () => {
  assert.equal(latestTag(['v0.9.0', 'v0.10.0', 'vnext', '1.0.0', '']), 'v0.10.0');
  assert.equal(latestTag([]), '');
  assert.equal(nextVersion('0.1.1', '', 'patch'), '0.1.1');
  assert.equal(nextVersion('0.1.1', 'v0.1.1', 'patch'), '0.1.2');
  assert.equal(nextVersion('0.1.1', 'v0.3.4', 'minor'), '0.4.0');
  assert.equal(nextVersion('0.1.1', 'v0.3.4', 'major'), '1.0.0');
  assert.equal(nextVersion('0.5.0', 'v0.3.4', 'patch'), '0.5.0');
});

test('the changelog groups what people notice and leaves out the rest', () => {
  assert.equal(
    releaseNotes([
      'Add voice calls (#12)',
      'Fix a menu that opened twice',
      'Loosen reply spacing',
      'add voice calls',
      'Merge branch main',
      'Refresh the README pictures',
      'Stop CI from hanging',
      '',
    ]),
    '### New\n\n- Add voice calls\n\n### Improved\n\n- Loosen reply spacing\n\n### Fixed\n\n- Fix a menu that opened twice',
  );
  assert.equal(releaseNotes(['Bump the lock file']), '');
});

test('a commit can say what people read about it, or that they read nothing', () => {
  assert.equal(noted('Rework the queue\0Answers arrive in order'), 'Answers arrive in order');
  assert.equal(noted('Split a module\0Skip'), '');
  assert.equal(noted('Add voice calls\0'), 'Add voice calls');
});

test('notes written by hand stand as they are, and later commits are added below', () => {
  const written = '### New\n\n- Voice calls\n';
  assert.equal(writtenNotes(written, []), '### New\n\n- Voice calls');
  assert.equal(writtenNotes(written, ['', 'Bump the lock file']), '### New\n\n- Voice calls');
  assert.equal(
    writtenNotes(written, ['Fix a menu that opened twice', 'Add themes']),
    '### New\n\n- Voice calls\n\n### Also in this version\n\n- Add themes\n- Fix a menu that opened twice',
  );
});

test('the update feed names its version in every address and refuses unsigned files', () => {
  const signatures = { mac: 'm\n', windows: 'w' };
  const feed = JSON.parse(updateFeed('a/b', '1.2.3', 'Notes', signatures));
  assert.equal(feed.version, '1.2.3');
  assert.equal(feed.platforms['darwin-aarch64'].signature, 'm');
  for (const { url } of Object.values<{ url: string }>(feed.platforms))
    assert.ok(url.startsWith('https://github.com/a/b/releases/download/v1.2.3/Maxelle-'));
  assert.throws(() => updateFeed('a/b', '1.2.3', '', { mac: '', windows: 'w' }), /signed/);
});
