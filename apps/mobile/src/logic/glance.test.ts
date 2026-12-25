import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addEvent, createWorkspace } from '@maxelle/core';
import { todayTimeline } from './glance.js';

// Here and not with the screens: Jest does not let a test change the time zone.
test('the moments of the widget move when the time zone changes', () => {
  const zone = process.env.TZ;
  const workspace = addEvent(createWorkspace(), {
    title: 'Dentist',
    date: '2026-03-05',
    start: '14:00',
    end: '15:00',
  });
  const moments = (name: string) => {
    process.env.TZ = name;
    return todayTimeline(workspace, new Date('2026-03-05T09:00:00Z'), {
      hidden: false,
      art: '',
      canTick: true,
    }).map(({ date }) => date.toISOString());
  };
  const warsaw = moments('Europe/Warsaw');
  const tokyo = moments('Asia/Tokyo');
  process.env.TZ = zone;
  assert.equal(warsaw[1], '2026-03-05T14:00:00.000Z');
  assert.equal(tokyo[1], '2026-03-05T15:00:00.000Z');
});
