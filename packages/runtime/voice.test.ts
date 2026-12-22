import assert from 'node:assert/strict';
import test from 'node:test';
import { createVoice, readWav, writeWav } from './voice.js';

test('a recording survives the way through a WAV file, and other files are refused', () => {
  const samples = Int16Array.from([0, 1, -1, 32767, -32768]);
  assert.deepEqual(readWav(writeWav(samples, 44100)), { samples, rate: 44100 });
  assert.throws(() => readWav(Buffer.from('not a recording')), /Invalid recording/);
  const stereo = writeWav(samples, 44100);
  stereo.writeUInt16LE(2, 22);
  assert.throws(() => readWav(stereo), /Invalid recording/);
});

test('without the models nothing starts and the app hears so', async () => {
  const voice = createVoice('/nowhere');
  assert.deepEqual(await voice.wake({ task: 'hear' }), { ready: false });
  assert.deepEqual(await voice.wake({ task: 'say', language: 'pl-PL' }), { ready: false });
  const audio = writeWav(new Int16Array(10), 16000).toString('base64');
  await assert.rejects(voice.hear({ audio }), { status: 503 });
  await assert.rejects(voice.say({ text: 'Hi', language: 'en', voice: 1 }), { status: 503 });
});

test('a request outside what the voice can do is refused', async () => {
  const voice = createVoice('/nowhere');
  await assert.rejects(voice.wake({ task: 'sing' }), { status: 400 });
  await assert.rejects(voice.hear({}), { status: 400 });
  for (const wrong of [
    { text: '' },
    { text: 'a'.repeat(601) },
    { language: 'xx' },
    { voice: 10 },
    { voice: 1.5 },
    { voice: '1' },
  ])
    await assert.rejects(voice.say({ text: 'Hi', language: 'en', voice: 1, ...wrong }), {
      status: 400,
    });
});
