import assert from 'node:assert/strict';
import test from 'node:test';
import { closeEnvelope, envelopeKeys } from '../sync/envelope.js';
import { openMeetings } from './meeting.js';

test('only what was sealed for this computer and this meeting is read', async () => {
  const mine = await envelopeKeys();
  const other = await envelopeKeys();
  const line = (open: string, id: string, text: string) =>
    closeEnvelope(open, id, { at: 1000, end: 2000, speaker: ' Bo\n', text });
  const { meetings } = await openMeetings(mine.secret, {
    meetings: [
      {
        id: 'b1',
        about: await closeEnvelope(mine.open, 'b1', { title: 'Weekly' }),
        lines: [
          { seq: 1, sealed: await line(mine.open, 'b1', 'Hello') },
          { seq: 2, sealed: await line(mine.open, 'b2', 'Moved from another meeting') },
          { seq: 3, sealed: await line(other.open, 'b1', 'For another computer') },
        ],
      },
    ],
  });
  assert.equal(meetings[0]!.title, 'Weekly');
  assert.deepEqual(
    meetings[0]!.lines!.map(({ speaker, text }) => [speaker, text]),
    [
      ['Bo', 'Hello'],
      ['Someone', ''],
      ['Someone', ''],
    ],
  );
});
