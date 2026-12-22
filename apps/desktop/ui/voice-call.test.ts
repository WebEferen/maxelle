import assert from 'node:assert/strict';
import test from 'node:test';
import { addAgent, createWorkspace } from '@maxelle/core';
import {
  answerers,
  bundledVoice,
  chooseVoices,
  sentences,
  Silence,
  speakable,
  VoiceCall,
  type CallPhase,
  type CallState,
  type Voice,
} from './voice-call.js';

/** Feeds levels at 100 ms and returns when the detector first says the given thing. */
function until(silence: Silence, levels: number[], wanted: string, from = 0) {
  for (const [index, level] of levels.entries())
    if (silence.push(level, from + index * 100) === wanted) return from + index * 100;
  return -1;
}
const times = (count: number, level: number): number[] => Array<number>(count).fill(level);

test('speech starts after two loud moments and a single click does not', () => {
  const silence = new Silence();
  assert.equal(until(silence, [0.002, 0.3, 0.002, 0.002], 'speech'), -1);
  assert.equal(until(silence, [0.2, 0.2], 'speech', 400), 500);
});

test('a short pause does not end the turn, a long one does', () => {
  const silence = new Silence();
  const talk = [...times(5, 0.002), ...times(10, 0.2), ...times(8, 0.003), ...times(10, 0.2)];
  assert.equal(until(silence, talk, 'end'), -1);
  assert.equal(until(silence, times(20, 0.003), 'end', 3300), 4400);
});

test('the noise floor follows a loud room', () => {
  const room = new Silence();
  assert.equal(until(room, times(100, 0.03), 'speech'), -1);
  assert.equal(until(room, times(5, 0.3), 'speech', 10_000), 10_100);
  assert.ok(until(room, times(20, 0.035), 'end', 10_500) > 0);
  // A noise that starts in the middle of speech and stays.
  const fan = new Silence();
  until(fan, [0.002, 0.2, 0.2], 'speech');
  const ended = until(fan, times(400, 0.05), 'end', 300);
  assert.ok(ended > 0 && ended < 30_000);
});

test('nothing said is reported after twenty seconds, and pure silence is told apart', () => {
  const quiet = new Silence();
  assert.equal(until(quiet, times(250, 0.001), 'idle'), 20_000);
  assert.equal(quiet.silent, false);
  const dead = new Silence();
  until(dead, times(5, 0), 'idle');
  assert.equal(dead.silent, true);
});

test('markdown, code and addresses are not read aloud', () => {
  assert.equal(
    speakable(
      '## Plan\n- **Call** [Ana](https://a.example/x) today\n- Run `npm test`\n\n```js\nsecret()\n```\nSee https://example.com/page. snake_case stays (www.x.org)',
    ),
    'Plan. Call Ana today. Run npm test. See. snake_case stays',
  );
  assert.equal(speakable('Here:\n```sh\nrm -rf'), 'Here:');
  assert.equal(speakable('| a | b |\n|---|---|\n| 1 | 2 |'), 'a b. 1 2');
});

test('long text is cut into short sentences', () => {
  assert.deepEqual(sentences('Hi there. Is 3.5 enough? Yes!'), [
    'Hi there.',
    'Is 3.5 enough?',
    'Yes!',
  ]);
  const long = 'word, '.repeat(120);
  assert.ok(sentences(long).every((part) => part.length <= 200));
  assert.equal(sentences(long).join(' '), long.trim());
});

test('names, @mentions and everyone decide who answers', () => {
  const workspace = addAgent(createWorkspace(), { name: 'Ola', role: 'Cook', instructions: '' });
  const ola = workspace.agents.at(-1)!.id;
  const present = ['maxelle', 'mira'];
  const ask = (text: string, last = 'maxelle') => answerers(text, workspace, present, last);
  assert.deepEqual(ask('Mira, what do you think?'), { ids: ['mira'], invite: [] });
  assert.deepEqual(ask('mira and Maxelle, go').ids, ['mira', 'maxelle']);
  assert.deepEqual(ask('@Ola help'), { ids: [ola], invite: [ola] });
  // Without @ a name outside the conversation is only a word.
  assert.deepEqual(ask('Ola, help', 'mira').ids, ['mira']);
  assert.deepEqual(ask('A co wy na to, wszyscy?').ids, present);
  assert.deepEqual(ask('Everyone, ideas?').ids, present);
  assert.deepEqual(ask('admirable work', 'mira').ids, ['mira']);
  assert.deepEqual(ask('and then?', 'gone').ids, ['maxelle']);
});

const voice = (voiceURI: string, lang: string, localService = true): Voice => ({
  voiceURI,
  name: voiceURI,
  lang,
  localService,
  default: false,
});

test('every agent gets its own local voice of the language, the best first', () => {
  const voices = [
    voice('com.apple.voice.compact.en-US.Samantha', 'en-US'),
    voice('com.apple.voice.premium.en-GB.Jamie', 'en-GB'),
    voice('com.apple.speech.synthesis.voice.Bells', 'en-US'),
    voice('Cloud Natural', 'en-US', false),
    voice('com.apple.voice.compact.pl-PL.Zosia', 'pl_PL'),
  ];
  const chosen = chooseVoices(voices, 'en-US', ['maxelle', 'mira', 'niko']);
  assert.equal(chosen.get('maxelle')!.voice.voiceURI, voices[1]!.voiceURI);
  assert.equal(chosen.get('mira')!.voice.voiceURI, voices[0]!.voiceURI);
  // Two voices for three agents: the third one differs by pitch.
  assert.equal(chosen.get('niko')!.voice.voiceURI, voices[1]!.voiceURI);
  assert.notEqual(chosen.get('niko')!.pitch, chosen.get('maxelle')!.pitch);
  assert.deepEqual(
    chooseVoices([...voices].reverse(), 'en-US', ['maxelle', 'mira', 'niko']),
    chosen,
  );
  assert.equal(chooseVoices(voices, 'pl-PL', ['mira']).get('mira')!.voice.lang, 'pl_PL');
  assert.equal(chooseVoices(voices, 'de-DE', ['mira']).size, 0);
  assert.equal(chooseVoices([voices[3]!], 'en-US', ['mira']).size, 0);
});

test('Maxelle keeps her bundled voice and the other agents get different ones', () => {
  const ids = ['maxelle', 'mira', 'niko', 'ola'];
  assert.deepEqual(
    ids.map((id) => bundledVoice(id, ids)),
    [1, 0, 2, 3],
  );
  const many = Array.from({ length: 30 }, (_, index) => 'agent' + index);
  assert.ok(many.every((id) => bundledVoice(id, many) !== 1 && bundledVoice(id, many) < 10));
});

const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

function harness({ local = true, key = false, voiced = true } = {}) {
  const log: string[] = [];
  let now = 0;
  const script = { levels: [] as number[], heard: 'Mira, hello', fail: '', draft: '' };
  const holds: (() => void)[] = [];
  const ahead: string[] = [];
  let hold = false;
  const call: VoiceCall = new VoiceCall(
    {
      onDevice: async () => local,
      start: async () => (log.push('start'), { maxSeconds: 45 }),
      stop: async () => log.push('stop'),
      discard: async () => void log.push('discard'),
      transcribe: async (engine) => (log.push('transcribe ' + engine), script.heard),
      level: async () => ({ level: script.levels.shift() ?? 0.001, seconds: now / 1000 }),
    },
    { now: () => now, sleep: (ms) => ((now += ms), tick()) },
    {
      prepare: async () => voiced,
      ahead: (text) => void ahead.push(text),
      close: () => {},
      speak: (text, agentId) => {
        log.push(`speak ${agentId} ${text}`);
        return new Promise<void>((resolve) => (hold ? holds.push(resolve) : resolve()));
      },
      stop: () => holds.splice(0).forEach((resolve) => resolve()),
    },
    {
      language: () => 'en-US',
      hasKey: () => key,
      agents: () => ({ all: createWorkspace(), present: ['maxelle', 'mira'] }),
      say: async (text) => void log.push('say ' + text),
      reply: async (agentId) => {
        log.push('reply ' + agentId);
        if (script.fail) throw new Error(script.fail);
        return 'Sure. **Done**.';
      },
      draft: () => script.draft,
      changed: (state: CallState) => {
        phases.push(state.phase);
      },
      level: () => {},
    },
    'maxelle',
  );
  const phases: CallPhase[] = [];
  const talk = () => (script.levels = [0.001, ...times(6, 0.2), ...times(14, 0.001)]);
  const wait = async (done: () => boolean) => {
    for (let i = 0; i < 2000 && !done(); i++) await tick();
    assert.ok(done(), log.join('\n'));
  };
  const count = (entry: string) => log.filter((line) => line === entry).length;
  return { call, log, ahead, script, phases, talk, wait, count, holdSpeech: () => (hold = true) };
}

test('a turn is heard, posted, answered aloud and then the call listens again', async () => {
  const { call, log, talk, wait, count, phases } = harness();
  talk();
  void call.start();
  await wait(() => count('start') === 2);
  const turn = log.filter((line) => !['discard', 'start', 'stop'].includes(line));
  assert.deepEqual(turn, [
    'transcribe device',
    'say Mira, hello',
    'reply mira',
    'speak mira Sure.',
    'speak mira Done.',
  ]);
  assert.ok(phases.includes('speaking'));
  assert.equal(call.state.phase, 'listening');
  assert.equal(call.state.reply.text, 'Sure. Done.');
  call.end();
  assert.equal(call.state.phase, 'ended');
});

test('one sentence at a time is made ready ahead of its turn', async () => {
  const { call, ahead, talk, wait, count, holdSpeech } = harness();
  holdSpeech();
  talk();
  void call.start();
  await wait(() => count('speak mira Sure.') === 1);
  assert.deepEqual(ahead, ['Sure.', 'Done.']);
  call.end();
});

test('the microphone stays off while an agent speaks, and stop talking cuts it short', async () => {
  const { call, log, talk, wait, count, holdSpeech } = harness();
  holdSpeech();
  talk();
  void call.start();
  await wait(() => count('speak mira Sure.') === 1);
  for (let i = 0; i < 20; i++) await tick();
  assert.equal(count('start'), 1);
  assert.equal(log.lastIndexOf('start') < log.indexOf('stop'), true);
  call.stopTalking();
  await wait(() => count('start') === 2);
  assert.equal(count('speak mira Done.'), 0);
  call.end();
});

test('audio goes to OpenAI only after the person agreed', async () => {
  const none = harness({ local: false });
  await none.call.start();
  assert.equal(none.call.state.phase, 'blocked');
  assert.deepEqual(none.log, []);

  const asked = harness({ local: false, key: true });
  asked.talk();
  await asked.call.start();
  assert.equal(asked.call.state.phase, 'consent');
  assert.deepEqual(asked.log, []);
  void asked.call.consent();
  await asked.wait(() => asked.count('transcribe openai') === 1);
  asked.call.end();
});

test('mute stops listening and end stops everything at once', async () => {
  const { call, log, wait, count } = harness();
  void call.start();
  await wait(() => count('start') === 1);
  call.mute();
  assert.equal(call.state.phase, 'muted');
  for (let i = 0; i < 20; i++) await tick();
  assert.equal(log.at(-1), 'discard');
  call.mute();
  await wait(() => count('start') === 2);
  call.end();
  for (let i = 0; i < 20; i++) await tick();
  assert.equal(log.at(-1), 'discard');
  assert.equal(count('transcribe device'), 0);
});

test('nothing said restarts the capture quietly', async () => {
  const { call, wait, count } = harness();
  void call.start();
  await wait(() => count('start') === 3);
  assert.equal(call.state.phase, 'listening');
  assert.equal(count('transcribe device'), 0);
  call.end();
});

test('a failed reply can be asked again without repeating the words', async () => {
  const { call, script, talk, wait, count } = harness({ voiced: false });
  script.fail = 'No reply came back.';
  talk();
  void call.start();
  await wait(() => call.state.phase === 'error');
  assert.equal(call.state.message, 'No reply came back.');
  script.fail = '';
  call.retry();
  await wait(() => count('start') === 2);
  assert.equal(count('reply mira'), 2);
  assert.equal(count('say Mira, hello'), 1);
  assert.equal(count('speak mira Sure.'), 0);
  call.end();
});
