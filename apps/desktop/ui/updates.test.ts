import assert from 'node:assert/strict';
import test from 'node:test';
import { Updates } from './updates.js';

function setup({ version = '0.2.0', installs = true, automatic = true, fail = '' } = {}) {
  const calls: string[] = [];
  const step = (name: string) => async () => {
    calls.push(name);
    if (fail === name) throw new Error(name + ' failed');
  };
  const updates = new Updates({
    version: async () => '0.1.0',
    async check() {
      await step('check')();
      return { current: '0.1.0', version, notes: '', installs };
    },
    download: step('download'),
    install: step('install'),
    openPage: step('page'),
    automatic: () => automatic,
    changed() {},
    announce: (text) => calls.push(text),
  });
  return { updates, calls };
}

test('a new version is downloaded quietly and installed only on a click', async () => {
  const { updates, calls } = setup();
  await updates.check(false);
  await updates.check(false);
  assert.deepEqual(calls, [
    'check',
    'download',
    'Maxelle 0.2.0 is ready. Restart when it suits you.',
  ]);
  await updates.act();
  assert.equal(calls.at(-1), 'install');
});

test('without automatic downloads, or in a build that cannot install, it only tells once', async () => {
  const manual = setup({ automatic: false });
  await manual.updates.check(false);
  await manual.updates.check(false);
  assert.deepEqual(manual.calls, ['check', 'Maxelle 0.2.0 is available.', 'check']);
  await manual.updates.act();
  assert.equal(manual.updates.state.phase, 'ready');
  const linux = setup({ installs: false });
  await linux.updates.check(false);
  await linux.updates.act();
  assert.equal(linux.calls.at(-1), 'page');
});

test('a failed check is shown only to someone who asked, and a failed download can be repeated', async () => {
  const offline = setup({ fail: 'check' });
  await offline.updates.check(false);
  assert.equal(offline.updates.state.phase, 'idle');
  await offline.updates.check(true);
  assert.equal(offline.updates.state.phase, 'failed');
  const broken = setup({ fail: 'download' });
  await broken.updates.check(false);
  assert.equal(broken.updates.state.phase, 'available');
  assert.match(broken.updates.state.message, /download failed/);
});
