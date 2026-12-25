import assert from 'node:assert/strict';
import test from 'node:test';
import {
  addEvent,
  addWeeklyEvents,
  createWorkspace,
  decodeGoes,
  markGoes,
  markNewEvents,
  noteCopy,
  outsideEvents,
  parseWorkspace,
  removeEvent,
  setOutside,
  unmarkedComing,
} from './index.js';

const at = '2026-01-05T08:00:00.000Z';
const lunch = { title: 'Lunch', date: '2026-01-05', start: '12:00', end: '13:00' };
const copy = { by: 'mac', was: '2026-01-05 12:00-13:00 Lunch', ref: 'g1' };

test('broken marks are left out and the workspace opens', () => {
  assert.deepEqual(
    decodeGoes([null, { id: '' }, { id: 'a' }, { id: 'b', at, google: 'yes', appleCopy: {} }]),
    [{ id: 'b', at }],
  );
  const state = parseWorkspace({ ...createWorkspace(), goes: 'nonsense' });
  assert.deepEqual(state.goes, []);
});

test('a removed event keeps the record only while a copy is still out there', () => {
  let state = addEvent(createWorkspace(), { ...lunch, id: 'a' });
  state = markGoes(state, 'a', { google: true }, at);
  assert.deepEqual(removeEvent(state, 'a').goes, []);
  state = noteCopy(state, 'a', 'google', copy);
  assert.equal(noteCopy(state, 'a', 'google', copy), state);
  const gone = removeEvent(state, 'a');
  assert.deepEqual(gone.goes, [{ id: 'a', at, apple: false, google: false, googleCopy: copy }]);
  assert.deepEqual(noteCopy(gone, 'a', 'google', null).goes, []);
});

test('new events of this device get its marks, a said choice stays, and a series gets each', () => {
  const empty = createWorkspace();
  const series = addWeeklyEvents(empty, lunch, 3);
  const marked = markNewEvents(empty, series, { google: true }, at);
  assert.equal(marked.goes!.filter(({ google }) => google).length, 3);
  const one = addEvent(empty, { ...lunch, id: 'a' });
  const said = markGoes(one, 'a', { google: false }, at);
  assert.equal(markNewEvents(empty, said, { google: true }, at), said);
  assert.equal(unmarkedComing(one, 'google', '2026-01-05').length, 1);
  assert.equal(unmarkedComing(said, 'google', '2026-01-05').length, 0);
});

test('a copy in Google Calendar is not shown again, also after a change there', () => {
  let state = addEvent(createWorkspace(), { ...lunch, id: 'a' });
  state = noteCopy(state, 'a', 'google', copy);
  state = setOutside(state, {
    id: '',
    device: { id: 'other', name: 'Mac' },
    service: 'google-calendar',
    at,
    events: [
      {
        ...lunch,
        id: 'g1@5#2026-01-05',
        title: 'Lunch moved',
        start: '14:00',
        end: '15:00',
        calendar: 'G',
      },
    ],
  });
  assert.deepEqual(outsideEvents(state), []);
});
