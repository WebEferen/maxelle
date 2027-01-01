import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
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

test('the desktop version is the same in every file and not behind the phone', async () => {
  const read = (path: string) => readFile(new URL('../../' + path, import.meta.url), 'utf8');
  const json = async (path: string) => JSON.parse(await read(path));
  const desktop: string = (await json('apps/desktop/src-tauri/tauri.conf.json')).version;
  const lock = await json('package-lock.json');
  const found = (text: string, pattern: RegExp) => pattern.exec(text)?.[1];
  const carried = {
    'package.json': (await json('package.json')).version,
    'apps/desktop/package.json': (await json('apps/desktop/package.json')).version,
    'package-lock.json': lock.version,
    'package-lock.json, root': lock.packages[''].version,
    'package-lock.json, desktop': lock.packages['apps/desktop'].version,
    'Cargo.toml': found(
      await read('apps/desktop/src-tauri/Cargo.toml'),
      /^\[package\][^[]*?^version = "(.+)"$/m,
    ),
    'Cargo.lock': found(
      await read('apps/desktop/src-tauri/Cargo.lock'),
      /^name = "maxelle-desktop"\r?\nversion = "(.+)"$/m,
    ),
    'packages/runtime/accounts.ts': found(
      await read('packages/runtime/accounts.ts'),
      /title: 'Maxelle', version: '(.+?)'/,
    ),
  };
  for (const [file, version] of Object.entries(carried)) assert.equal(version, desktop, file);

  // A release never goes below the version in the code, so this holds for releases too. Patches
  // are left out: a fix for one app alone needs no release of the other.
  const phone: string = (await json('apps/mobile/app.json')).expo.version;
  const series = (version: string) => version.split('.').slice(0, 2).map(Number);
  const [major = 0, minor = 0] = series(desktop);
  const [phoneMajor = 0, phoneMinor = 0] = series(phone);
  assert.ok(
    major > phoneMajor || (major === phoneMajor && minor >= phoneMinor),
    `The desktop is ${desktop} and the phone ${phone}. Raise the desktop version too.`,
  );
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
