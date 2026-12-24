import { openQuestions, waitingCards, type Workspace } from '@maxelle/core';

/** Something to tell the person about right away, unlike a reminder that was planned. */
export interface Note {
  id: string;
  title: string;
  body: string;
  kind: 'answer' | 'waiting';
  roomId: string;
}
export interface Wanted {
  answers: boolean;
  waiting: boolean;
  hideTitles: boolean;
  /** The conversation on the screen needs no notification. */
  viewing: string;
}

const recent = 10 * 60_000;

export function arrived(
  before: Workspace,
  after: Workspace,
  { answers, waiting, hideTitles, viewing }: Wanted,
  now = new Date(),
): Note[] {
  // A first sync brings everything at once. None of it is news.
  const known = new Map(before.rooms.map((room) => [room.id, room]));
  const notes: Note[] = [];
  if (waiting && known.size) {
    const had = new Set(waitingCards(before).map(({ message }) => message.id));
    for (const { roomId, title, message } of waitingCards(after))
      if (!had.has(message.id) && roomId !== viewing)
        notes.push({
          id: 'waiting:' + message.id,
          kind: 'waiting',
          roomId,
          title: 'Something waits for you',
          body: hideTitles ? 'Open Maxelle to see it.' : title,
        });
    const asked = new Set((before.questions ?? []).map(({ id }) => id));
    for (const { id, roomId } of openQuestions(after, now))
      if (!asked.has(id) && roomId !== viewing)
        notes.push({
          id: 'waiting:' + id,
          kind: 'waiting',
          roomId,
          title: 'Something waits for you',
          body: hideTitles ? 'Open Maxelle to see it.' : (known.get(roomId)?.title ?? ''),
        });
  }
  if (answers)
    for (const room of after.rooms) {
      const old = known.get(room.id);
      if (!old || old === room || room.id === viewing) continue;
      const last = room.messages.at(-1);
      if (
        last?.role !== 'assistant' ||
        old.messages.some(({ id }) => id === last.id) ||
        now.getTime() - Date.parse(last.createdAt) > recent ||
        notes.some(({ roomId }) => roomId === room.id)
      )
        continue;
      notes.push({
        id: 'answer:' + last.id,
        kind: 'answer',
        roomId: room.id,
        title: 'An answer is here',
        body: hideTitles ? 'Open Maxelle to see it.' : room.title,
      });
    }
  return notes.slice(0, 3);
}
