import assert from 'node:assert/strict';
import test from 'node:test';
import {
  addMessage,
  createRoom,
  createWorkspace,
  extractMeeting,
  type MeetingLine,
  type Workspace,
} from '@maxelle/core';
import type { BotReport } from '@maxelle/desktop-platform';
import { BotMeetings } from './bot-meetings.js';
import { meetingCard } from './views/meeting.js';

const line = (seq: number, text: string): MeetingLine => ({
  seq,
  at: seq * 1000,
  end: seq * 1000 + 500,
  side: 'others',
  speaker: 'Bo',
  text,
});

function held() {
  let workspace: Workspace = createWorkspace();
  const asked: Record<string, unknown>[] = [];
  const answers: BotReport[][] = [];
  const kept = new Map<string, MeetingLine[]>();
  const documents: string[] = [];
  const summarized: string[] = [];
  const bots = new BotMeetings({
    call: async (request) => {
      asked.push(request);
      return answers.shift() ?? [];
    },
    keep: async (id, lines) => void kept.set(id, [...(kept.get(id) ?? []), ...lines]),
    lines: async (id) => kept.get(id) ?? [],
    current: () => workspace,
    commit: async (change) => void (workspace = change(workspace)),
    language: () => 'pl-PL',
    available: () => true,
    summarize: async (id) => void summarized.push(id),
    keepDocument: async (_meeting, text) => void documents.push(text),
    changed() {},
    failed: (error) => assert.fail(String(error)),
  });
  const report = (over: Partial<BotReport> = {}): BotReport => ({
    id: 'b1',
    state: 'joining',
    startedAt: '2026-01-10T12:00:00.000Z',
    minutes: 0,
    most: 100,
    lines: [],
    ...over,
  });
  return { bots, asked, answers, kept, documents, summarized, report, now: () => workspace };
}

test('lines are kept here before the service is told to drop them, then the notes follow', async () => {
  const { bots, asked, answers, kept, documents, summarized, report, now } = held();
  answers.push([report()]);
  const roomId = await bots.send({ title: 'Weekly', link: 'https://meet.google.com/abc-defg-hij' });
  assert.equal(asked[0]!.do, 'start');
  assert.equal(now().meetings![0]!.roomId, roomId);
  answers.push([report({ state: 'notes', minutes: 1, lines: [line(4, 'Hello **all**')] })]);
  await bots.poll();
  assert.equal(kept.get('b1')!.length, 1);
  assert.equal(bots.view('b1')!.state, 'notes');
  answers.push([report({ state: 'ended', minutes: 12, why: 'over' })]);
  await bots.poll();
  assert.deepEqual(asked.at(-1)!.got, [{ id: 'b1', seq: 4, done: false }]);
  assert.equal(now().meetings![0]!.endedAt, '2026-01-10T12:12:00.000Z');
  assert.match(documents[0]!, /\*\*Bo:\*\* Hello \\\*\\\*all/);
  assert.deepEqual(summarized, ['b1']);
  await bots.poll();
  assert.deepEqual(asked.at(-1)!.got, [{ id: 'b1', seq: 0, done: true }]);
});

test('a meeting the phone started is taken here, one of another computer is left alone', async () => {
  const { bots, answers, report, now } = held();
  const other = report({ id: 'b2' });
  delete other.lines;
  answers.push([report({ title: 'From the phone' }), other]);
  await bots.poll();
  assert.deepEqual(
    now().meetings!.map((meeting) => [meeting.id, meeting.title]),
    [['b1', 'From the phone']],
  );
});

test('a deleted transcript takes the bot out and nothing of it comes back', async () => {
  const { bots, asked, answers, kept, report } = held();
  answers.push([report()]);
  await bots.send({ title: 'Weekly', link: 'https://meet.google.com/abc-defg-hij' });
  await bots.drop('b1');
  assert.equal(asked.at(-1)!.do, 'leave');
  answers.push([report({ state: 'ended', lines: [line(1, 'late')] })]);
  await bots.poll();
  assert.equal(kept.size, 0);
});

test('a card offers the bot only with a link, and a reply cannot give one', () => {
  const reply = extractMeeting(
    'Ready.\n```maxelle-meeting\n{"title":"X","time":"15:00","link":"https://meet.google.com/abc-defg-hij"}\n```',
  );
  assert.deepEqual(reply.meeting, { title: 'X', time: '15:00' });
  let state = createRoom(createWorkspace(), { id: 'r', title: 'r', agentIds: ['maxelle'] });
  const card = (link?: string) => {
    const offer = { state: 'offered' as const, title: 'X', time: '', ...(link ? { link } : {}) };
    state = addMessage(state, 'r', {
      id: link ? 'a' : 'b',
      role: 'assistant',
      agentId: 'maxelle',
      text: 'ok',
    });
    return meetingCard({ ...state.rooms.at(-1)!.messages.at(-1)!, meeting: offer });
  };
  assert.doesNotMatch(card(), /Send Maxelle in|meeting-bot/);
  assert.match(card('https://meet.google.com/abc-defg-hij'), /Send Maxelle in/);
});
