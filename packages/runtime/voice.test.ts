import assert from 'node:assert/strict';
import test from 'node:test';
import { clearest, readWav, toModelRate, withLead, writeWav } from './sound.js';
import { createVoice } from './voice.js';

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
  const audio = writeWav(new Int16Array(10), 16000).toString('base64');
  await assert.rejects(voice.hear({ audio, language: '../x' }), { status: 400 });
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

test('the surest reading wins and the words of the lead are left out', () => {
  const plain = { tokens: [' Thank', ' you'], timestamps: [0, 1], ys_log_probs: [-0.5, -0.4] };
  const polish = {
    tokens: [' Dzień', ' dobry', '.', ' Dzię', 'ki'],
    timestamps: [0, 1, 2.9, 3.3, 3.5],
    ys_log_probs: [0, 0, -3, -0.1, -0.1],
  };
  const none = { tokens: ['.'], timestamps: [4], ys_log_probs: [0] };
  const readings = [
    { ...plain, from: 0, expected: false },
    { ...polish, from: 2.8, expected: true },
    { ...none, from: 3, expected: false },
  ];
  assert.equal(clearest(readings), 'Dzięki');
  assert.equal(clearest(readings.slice(0, 1)), 'Thank you');
  assert.equal(clearest([]), '');
});

test('clips of any microphone reach the model at its own rate, after the lead', () => {
  const clip = toModelRate(new Int16Array(48000).fill(16384), 48000);
  assert.equal(clip.length, 16000);
  assert.equal(clip[500], 0.5);
  assert.equal(toModelRate(new Int16Array(8000), 8000).length, 16000);
  const { sound, from } = withLead(clip, new Float32Array(32000).fill(1));
  assert.equal(sound.length, 32000 + 6400 + 16000);
  assert.deepEqual([sound[0], sound[33000], sound.at(-1), from], [0.5, 0, 0.5, 2.2]);
});
