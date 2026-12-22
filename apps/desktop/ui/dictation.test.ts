import test from 'node:test';
import assert from 'node:assert/strict';
import {
  Dictation,
  elapsed,
  insertAt,
  needsKey,
  type DictationBridge,
  type DictationHost,
} from './dictation.js';

const tick = () => new Promise((resolve) => setTimeout(resolve, 10));
function harness(
  { onDevice = true, hasKey = false, maxSeconds = 45 } = {},
  overrides: Partial<DictationBridge> = {},
) {
  const calls: string[] = [];
  const inserted: string[] = [];
  const bridge: DictationBridge = {
    onDevice: async () => onDevice,
    start: async () => (calls.push('start'), { maxSeconds }),
    stop: async () => (calls.push('stop'), { durationMs: 1200 }),
    discard: async () => void calls.push('discard'),
    transcribe: async (engine, language) => (
      calls.push(`transcribe ${engine} ${language}`),
      ' hello '
    ),
    ...overrides,
  };
  const host: DictationHost = {
    language: () => 'pl-PL',
    hasKey: () => hasKey,
    changed: () => {},
    insert: (key, text) => void inserted.push(`${key}:${text}`),
    confirm: () => void calls.push('confirm'),
    closeConfirm: () => void calls.push('close'),
  };
  return { dictation: new Dictation(bridge, host), calls, inserted };
}

test('on-device speech is transcribed straight after stopping, with no question', async () => {
  const { dictation, calls, inserted } = harness();
  await dictation.toggle('home');
  assert.equal(dictation.state.message, 'Listening');
  await dictation.toggle('home');
  assert.deepEqual(calls, ['start', 'stop', 'transcribe device pl-PL']);
  assert.deepEqual(inserted, ['home:hello']);
  assert.equal(dictation.state.phase, 'idle');
});

test('audio leaves the computer only after an explicit yes', async () => {
  const { dictation, calls, inserted } = harness({ onDevice: false, hasKey: true });
  await dictation.toggle('home');
  await dictation.toggle('home');
  assert.deepEqual(calls, ['start', 'stop', 'confirm']);
  await dictation.send();
  assert.deepEqual(calls.slice(3), ['transcribe openai pl-PL', 'close']);
  assert.deepEqual(inserted, ['home:hello']);
});

test('without on-device support or a key nothing is recorded', async () => {
  const { dictation, calls } = harness({ onDevice: false });
  await dictation.toggle('home');
  assert.deepEqual(calls, []);
  assert.equal(dictation.state.message, needsKey);
});

test('an abandoned recording is discarded and its late result dropped', async () => {
  let finish = (_: string) => {};
  const { dictation, calls, inserted } = harness(
    {},
    { transcribe: () => new Promise<string>((resolve) => (finish = resolve)) },
  );
  await dictation.toggle('setup:0');
  const stopping = dictation.toggle('setup:0');
  await tick();
  await dictation.discard();
  finish('late');
  await stopping;
  assert.deepEqual(calls, ['start', 'stop', 'discard']);
  assert.deepEqual(inserted, []);
});

test('the time limit stops by itself and errors discard the audio', async () => {
  const limited = harness({ maxSeconds: 0.001 });
  await limited.dictation.toggle('home');
  await tick();
  assert.deepEqual(limited.inserted, ['home:hello']);

  const broken = harness({}, { stop: async () => Promise.reject(new Error('Microphone lost.')) });
  await broken.dictation.toggle('home');
  await broken.dictation.toggle('home');
  assert.deepEqual(broken.calls, ['start', 'discard']);
  assert.equal(broken.dictation.state.message, 'Microphone lost.');
});

test('text lands at the caret with sensible spacing', () => {
  assert.deepEqual(insertAt('ab cd', 'x', 2, 2), { value: 'ab x cd', caret: 4 });
  assert.deepEqual(insertAt('', 'x', 0, 0), { value: 'x', caret: 1 });
  assert.equal(insertAt('one two', 'x', 4, 7).value, 'one x');
  assert.equal(elapsed(65_400), '1:05');
});
