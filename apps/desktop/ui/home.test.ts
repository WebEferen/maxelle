import assert from 'node:assert/strict';
import test from 'node:test';
import * as core from '@maxelle/core';
import { homeView, nextToday } from './home.js';

test('the next line names the earliest timed thing still ahead today', () => {
  const at = (hour: number, minute = 0) => new Date(2026, 11, 22, hour, minute);
  let state = core.createWorkspace();
  assert.equal(nextToday(state, at(10)), '');
  const day = '2026-12-22';
  state = core.addEvent(state, { title: 'Standup', date: day, start: '09:00', end: '09:15' });
  state = core.addEvent(state, { title: 'Review', date: day, start: '14:00', end: '15:00' });
  state = core.addEvent(state, {
    title: 'Later',
    date: '2026-12-23',
    start: '08:00',
    end: '09:00',
  });
  state = core.addTask(state, { title: 'Call Anna', date: day, time: '11:30' });
  assert.equal(nextToday(state, at(10)), 'Next: Call Anna, 11:30');
  assert.equal(nextToday(state, at(14, 30)), 'Next: Review, 14:00');
  assert.equal(nextToday(state, at(18)), '');
});

test('home offers every agent and a new agent from one menu, with names escaped', () => {
  const state = core.addAgent(core.createWorkspace(), {
    name: '<Zoë>',
    role: 'Helper',
    instructions: 'Help.',
  });
  const html = homeView(state, 'maxelle');
  for (const agent of state.agents) assert.ok(html.includes(`data-id="${agent.id}"`));
  assert.ok(html.includes('data-action="new-agent"'));
  assert.ok(html.includes('&lt;Zoë&gt;') && !html.includes('<Zoë>'));
  assert.ok(!html.includes('Whole team'));
  assert.ok(homeView(state, 'mira').includes('data-action="team-profile" data-id="mira"'));
  assert.match(html, /title="Who to talk to"/);
  assert.match(html, /aria-label="Who to talk to: Maxelle"/);
  assert.match(html, /id="home-recipient"/);
});

test('the microphone appears in the composer only where the app can record', () => {
  const state = core.createWorkspace();
  assert.ok(!homeView(state, 'maxelle').includes('voice-toggle'));
  assert.ok(
    homeView(state, 'maxelle', '', true).includes('data-action="voice-toggle" data-id="home"'),
  );
});
