import assert from 'node:assert/strict';
import test from 'node:test';
import * as core from '@maxelle/core';
import type { Workspace } from '@maxelle/core';
import type { SocialPost, SocialView } from '@maxelle/integrations/social-types';
import { Social } from './social.js';
import { actCard } from './views/act-card.js';

const post = (extra: Partial<SocialPost>): SocialPost => ({
  id: 'm2',
  source: 'x',
  account: 'maxelle',
  action: 'post',
  parts: ['Hello'],
  pictures: [],
  target: '',
  due: '2026-05-10T12:00:00.000Z',
  scheduled: false,
  state: 'sent',
  sent: ['1'],
  url: 'https://x.com/maxelle/status/1',
  error: '',
  cost: 0.015,
  automation: '',
  created: '2026-05-10T12:00:00.000Z',
  ...extra,
});

function setup(answer: SocialPost, auto = false) {
  let state: Workspace = core.createRoom(core.createWorkspace(), {
    id: 'r',
    title: 'Growth',
    agentIds: [core.createWorkspace().agents[0].id],
  });
  state = core.addMessage(state, 'r', { id: 'm1', role: 'user', text: 'Write a post' });
  state = core.addMessage(state, 'r', {
    id: 'm2',
    role: 'assistant',
    agentId: state.agents[0].id,
    text: 'Ready.',
  });
  const view: SocialView = {
    callback: 'http://127.0.0.1:47831/oauth/callback',
    accounts: [{ source: 'x', username: 'maxelle', name: 'Maxelle' }],
    posts: [],
    autos: auto ? [{ automation: 'a1', perDay: 1, monthly: 5, paused: false, spent: 0 }] : [],
  };
  const asked: { path: string; body?: Record<string, unknown> }[] = [];
  const social = new Social({
    native: true,
    async request(method, path, body) {
      if (method === 'GET') return view;
      asked.push({ path, body });
      return answer;
    },
    current: () => state,
    async commit(change) {
      state = change(state);
    },
    changed() {},
    modal() {},
    close() {},
  });
  const last = () => state.rooms[0].messages.at(-1)!;
  async function prepare(tool = 'create_post', args: Record<string, unknown> = { text: 'Hello' }) {
    const offer = await social.offer(
      {
        kind: 'change',
        service: 'x',
        serviceName: 'X',
        tool,
        title: 'Create post',
        risky: false,
        args,
        verbs: ['change'],
      },
      'r',
    );
    state = core.setAct(state, 'r', 'm2', { state: 'asked', offer });
  }
  return { social, asked, prepare, last };
}

test('the card shows the text, the account, the length and the cost before anything is sent', async () => {
  const app = setup(post({}));
  await app.prepare('create_post', { text: 'See <b> maxelle.ai' });
  const card = actCard(app.last());
  assert.match(card, /@maxelle/);
  assert.match(card, /See &lt;b&gt; maxelle\.ai/);
  assert.match(card, /31 of 280/);
  assert.match(card, /\$0\.20/);
  assert.match(card, /data-action="act-x-post"/);
  assert.match(card, /data-action="act-x-later"/);
  assert.equal(app.asked.length, 0);
});

test('too long a text and a reply cannot be scheduled or sent as they are', async () => {
  const app = setup(post({}));
  await app.prepare('create_post', { text: 'x'.repeat(281) });
  assert.doesNotMatch(actCard(app.last()), /data-action="act-x-post"/);
  await app.prepare('reply_to_post', { post_id: '5', text: 'Thanks' });
  const card = actCard(app.last());
  assert.match(card, /Send reply/);
  assert.doesNotMatch(card, /act-x-later/);
});

test('a yes posts under the id of the message and the card keeps the address', async () => {
  const app = setup(post({}));
  await app.prepare();
  await app.social.publish('r', 'm2');
  assert.equal(app.asked[0].body?.id, 'm2');
  assert.deepEqual(app.asked[0].body?.parts, ['Hello']);
  assert.equal(app.last().act?.state, 'done');
  assert.equal(app.last().act?.url, 'https://x.com/maxelle/status/1');
});

test('a lost answer leaves a card that offers no second send', async () => {
  const lost = post({ state: 'unknown', sent: [], url: '', error: 'The answer from X was lost.' });
  const app = setup(lost);
  await app.prepare();
  await app.social.publish('r', 'm2');
  assert.equal(app.last().act?.state, 'working');
  assert.doesNotMatch(actCard(app.last(), undefined, { post: lost }), /act-x-post/);
});

test('a run posts by itself only for an automation that was switched on', async () => {
  const item = { id: 'a1', instruction: 'Write a post' } as core.Automation;
  const off = setup(post({}));
  await off.prepare();
  assert.equal(await off.social.afterRun(item, 'r'), false);
  assert.equal(off.asked.length, 0);
  assert.equal(off.last().act?.state, 'asked');

  const on = setup(post({}), true);
  await on.prepare();
  assert.equal(await on.social.afterRun(item, 'r'), true);
  assert.equal(on.asked[0].path, '/v1/social/auto-post');
  assert.equal(on.asked[0].body?.outside, false);
  assert.equal(on.last().act?.state, 'done');
});
