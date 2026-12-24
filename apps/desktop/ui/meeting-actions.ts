import * as core from '@maxelle/core';
import type { Workspace } from '@maxelle/core';
import { escapeText as e, action as btn } from '@maxelle/design-system';
import type { BotMeetings } from './bot-meetings.js';
import type { Meetings } from './meetings.js';
import { botLink } from '../../../packages/sync/meeting.js';
import { hintQuestions, startDialog, transcriptDialog } from './views/meeting.js';

interface ActionContext {
  meetings: Meetings | undefined;
  current(): Workspace;
  commit(change: (workspace: Workspace) => Workspace): Promise<void>;
  language(): string;
  modal(title: string, body: string): void;
  close(): void;
  notice(text: string, openId?: undefined, kind?: 'info' | 'error'): void;
  render(): void;
  openRoom(roomId: string): void;
  openLink(url: string): Promise<void>;
  copy(text: string): Promise<void>;
  /** A call with an agent would end up in the recording of the others. */
  endCalls(): void;
  ask(roomId: string, text: string): Promise<void>;
  openNotes(meeting: core.Meeting, text: string): Promise<void>;
  /** Only when a bot can be sent. */
  bots?: BotMeetings | undefined;
}

const explained = 'maxelle.meetings.explained';
function firstTime(): boolean {
  try {
    return localStorage.getItem(explained) !== 'true';
  } catch {
    return true;
  }
}

export const eventLink = (event: core.CalendarEvent): string =>
  event.link ?? core.meetingLink(event.title);

/** The event an offer is about: one of today that starts at the time the person named. */
export function offeredEvent(
  state: Workspace,
  time: string,
  today: string,
): core.CalendarEvent | undefined {
  return time
    ? state.events.find((event) => event.date === today && event.start === time)
    : undefined;
}

export function localDay(now: Date): string {
  return [now.getFullYear(), now.getMonth() + 1, now.getDate()]
    .map((part) => String(part).padStart(2, '0'))
    .join('-');
}

const roomOf = (state: Workspace, messageId: string) =>
  state.rooms.find((room) => room.messages.some((message) => message.id === messageId));

export async function meetingAction(
  action: string,
  id: string,
  context: ActionContext,
): Promise<void> {
  const { meetings } = context;
  if (!meetings)
    return context.notice('Open the desktop app to take notes of a meeting.', undefined, 'info');
  const start = (title: string, event?: core.CalendarEvent, offer = '') => {
    const running = meetings.recording;
    if (running) {
      context.openRoom(running.meeting.roomId);
      return context.notice('A meeting is being recorded already.', undefined, 'info');
    }
    context.modal(
      'Take notes of a meeting',
      startDialog({
        title: title || (event?.title.replace(/https:\/\/\S+/g, '').trim() ?? ''),
        eventId: event?.id ?? '',
        link: event ? eventLink(event) : '',
        offer,
        first: firstTime(),
        language: context.language(),
        bot: !!context.bots && !!event && !!botLink(eventLink(event)),
      }),
    );
  };
  const found = () => context.current().meetings?.find((meeting) => meeting.id === id);
  switch (action) {
    case 'meeting-new':
      return start('');
    case 'meeting-event':
      return start(
        '',
        context.current().events.find((event) => event.id === id),
      );
    case 'meeting-offer': {
      const message = roomOf(context.current(), id)?.messages.find((entry) => entry.id === id);
      const offer = message?.meeting;
      if (!offer) return;
      return start(
        offer.title,
        offeredEvent(context.current(), offer.time, localDay(new Date())),
        id,
      );
    }
    case 'meeting-bot': {
      // The button of a card in the chat.
      const room = roomOf(context.current(), id);
      const offer = room?.messages.find((entry) => entry.id === id)?.meeting;
      if (!room || !offer?.link || !context.bots) return;
      const event = offeredEvent(context.current(), offer.time, localDay(new Date()));
      const roomId = await context.bots.send({
        title: offer.title || event?.title || 'Meeting',
        link: offer.link,
        ...(event ? { eventId: event.id } : {}),
      });
      await context.commit((s) =>
        core.setMeetingOffer(s, room.id, id, { ...offer, state: 'started' }),
      );
      return context.openRoom(roomId);
    }
    case 'meeting-bot-event': {
      const event = context.current().events.find((entry) => entry.id === id);
      const link = event && botLink(eventLink(event));
      if (!event || !link || !context.bots) return;
      const roomId = await context.bots.send({
        title: event.title.replace(/https:\/\/\S+/g, '').trim(),
        link,
        eventId: event.id,
      });
      context.close();
      return context.openRoom(roomId);
    }
    case 'meeting-bot-leave':
      return context.bots?.leave(id);
    case 'meeting-dismiss': {
      const room = roomOf(context.current(), id);
      const offer = room?.messages.find((entry) => entry.id === id)?.meeting;
      if (!room || !offer) return;
      await context.commit((s) =>
        core.setMeetingOffer(s, room.id, id, { ...offer, state: 'dismissed' }),
      );
      return context.render();
    }
    case 'meeting-announce':
      await context.copy(core.announcement(context.language()));
      return context.notice('Copied. Paste it in the meeting chat or say it.');
    case 'meeting-link': {
      const link = core.meetingLink(id);
      if (link) await context.openLink(link);
      return;
    }
    case 'meeting-pause':
      return meetings.pause();
    case 'meeting-resume':
      return meetings.resume();
    case 'meeting-stop':
      return meetings.stop();
    case 'meeting-go-on':
      return meetings.goOn();
    case 'meeting-show': {
      const running = meetings.recording;
      if (running) context.openRoom(running.meeting.roomId);
      return;
    }
    case 'meeting-hint': {
      const running = meetings.recording;
      const text = hintQuestions[Number(id)];
      if (running && text) await context.ask(running.meeting.roomId, text);
      return;
    }
    case 'meeting-summary':
      return meetings.summarize(id);
    case 'meeting-document': {
      const meeting = found();
      if (meeting?.notes)
        await context.openNotes(meeting, core.notesText(meeting.title, meeting.notes));
      return;
    }
    case 'meeting-transcript':
    case 'meeting-copy': {
      const meeting = found();
      const view = meeting && meetings.view(meeting.roomId);
      if (!meeting || !view) return;
      const lines = await meetings.lines(meeting.id);
      if (action === 'meeting-transcript')
        return context.modal(meeting.title, transcriptDialog({ ...view, lines }));
      await context.copy(
        core
          .withoutEcho(lines)
          .map((line) => `${core.stamp(line.at)} ${core.speakerOf(line)}: ${line.text}`)
          .join('\n'),
      );
      return context.notice('Transcript copied.');
    }
    case 'meeting-delete': {
      const meeting = found();
      if (!meeting) return;
      return context.modal(
        'Delete this transcript?',
        `<p>The transcript of “${e(meeting.title)}” goes away for good. The conversation and its notes stay.</p><div class="actions">${btn('close', 'Cancel')}${btn('meeting-delete-yes', 'Delete', { id, className: 'primary' })}</div>`,
      );
    }
    case 'meeting-delete-yes':
      await meetings.forget(id);
      context.close();
      return context.render();
  }
}

export async function meetingSubmit(form: HTMLFormElement, context: ActionContext): Promise<void> {
  const { meetings } = context;
  if (!meetings) return;
  const data = new FormData(form);
  if (!data.get('told')) throw new Error('Confirm that the others know.');
  const { event = '', link = '', offer = '' } = form.dataset;
  context.endCalls();
  const roomId = await meetings.start({
    title: String(data.get('title') ?? ''),
    summarize: !!data.get('summarize'),
    ...(event ? { eventId: event } : {}),
    ...(link ? { link } : {}),
  });
  try {
    localStorage.setItem(explained, 'true');
  } catch {
    /* It is explained once more. */
  }
  const room = offer ? roomOf(context.current(), offer) : undefined;
  const offered = room?.messages.find((entry) => entry.id === offer)?.meeting;
  if (room && offered)
    await context.commit((s) =>
      core.setMeetingOffer(s, room.id, offer, { ...offered, state: 'started' }),
    );
  context.close();
  context.openRoom(roomId);
}
