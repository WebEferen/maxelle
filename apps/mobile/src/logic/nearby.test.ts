import test from 'node:test';
import assert from 'node:assert/strict';
import { aboutThese, createNearby, distanceLabel, mapsSearch, searchesByItself } from './nearby.js';
import type { Access } from './permissions.js';
import type { Nearby, PlacesPlatform } from './places.js';

/** Point Nemo, the spot in the ocean farthest from anyone. */
const here = { latitude: -48.876667, longitude: -123.393333, accuracy: 10 };
const at = (name: string, north: number): Nearby => ({
  name,
  address: name + ' Street 1',
  latitude: here.latitude + north,
  longitude: here.longitude,
});

function phone(start: Access, answer: Access = 'on') {
  const calls = { asked: 0, searched: 0 };
  let access = start;
  const state = { results: [at('Far', 0.01), at('Near', 0.001)], broken: false };
  const platform = {
    system: 'ios',
    permission: async () => access,
    ask: async () => {
      calls.asked++;
      access = answer;
      return access === 'on';
    },
    here: async () => here,
    nearby: async () => {
      calls.searched++;
      if (state.broken) throw new Error('offline');
      return state.results;
    },
  } as unknown as PlacesPlatform;
  return { calls, state, search: createNearby(platform) };
}

test('it looks by itself only when permission is on already', async () => {
  const off = phone('ask');
  await off.search.look('m', 'cafe', false);
  assert.deepEqual(off.search.state('m'), { step: 'idle' });
  assert.equal(off.calls.asked, 0);
  await off.search.look('m', 'cafe', true);
  assert.equal(off.calls.asked, 1);
  assert.equal(off.search.state('m').step, 'found');
});

test('places come nearest first, and a second look by itself does nothing', async () => {
  const { search, calls } = phone('on');
  await search.look('m', 'cafe', false);
  const state = search.state('m');
  assert.ok(state.step === 'found');
  assert.deepEqual(
    state.places.map(({ name, meters }) => [name, distanceLabel(meters)]),
    [
      ['Near', '110 m'],
      ['Far', '1.1 km'],
    ],
  );
  await search.look('m', 'cafe', false);
  assert.equal(calls.searched, 1);
});

test('a refusal, nothing found and a failure are told apart', async () => {
  for (const [answer, step] of [
    ['off', 'denied'],
    ['ask', 'ask'],
  ] as const) {
    const { search } = phone('ask', answer);
    await search.look('m', 'cafe', true);
    assert.equal(search.state('m').step, step);
  }
  const { search, state } = phone('on');
  state.results = [];
  await search.look('m', 'cafe', true);
  assert.equal(search.state('m').step, 'nothing');
  state.broken = true;
  await search.look('m', 'cafe', true);
  assert.equal(search.state('m').step, 'failed');
});

test('only a new or a recent message searches without a tap', () => {
  const now = Date.parse('2030-05-06T09:00:00Z');
  const sent = (minutes: number) => ({
    createdAt: new Date(now - minutes * 60_000).toISOString(),
  });
  assert.ok(searchesByItself(sent(9), false, now));
  assert.ok(!searchesByItself(sent(11), false, now));
  assert.ok(searchesByItself(sent(60), true, now));
});

test('what leaves the phone names the places and no position', () => {
  assert.equal(
    aboutThese([at('Near', 0.001)]),
    'What do you know about these places?\n- Near, Near Street 1',
  );
  assert.equal(distanceLabel(3), '10 m');
  assert.equal(distanceLabel(996), '1.0 km');
  assert.equal(mapsSearch('android', 'a b'), 'geo:0,0?q=a%20b');
  assert.match(
    mapsSearch('web', 'a'),
    /^https:\/\/www\.google\.com\/maps\/search\/\?api=1&query=a$/,
  );
});
