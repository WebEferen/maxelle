import { announcement, speakerOf, stamp, withoutEcho, type Message } from '@maxelle/core';
import { botEndNames, botStateNames, type BotEnd } from '../../../../packages/sync/meeting.js';
import { action as btn, escapeText as e, field, input, icon } from '@maxelle/design-system';
import type { MeetingStatus } from '@maxelle/desktop-platform';
import type { MeetingView } from '../meetings.js';

export const hintQuestions = ['What did they just ask?', 'What should I answer?', 'Catch me up'];
const shownLines = 30;

export const clock = (seconds: number) => stamp(seconds * 1000);

export function meetingLines(view: MeetingView, limit = shownLines): string {
  return withoutEcho(view.lines)
    .slice(-limit)
    .map(
      (line) =>
        `<li data-side="${line.side}"><time>${stamp(line.at)}</time><b>${e(speakerOf(line))}</b><span>${e(line.text)}</span></li>`,
    )
    .join('');
}

/** What is wrong or waiting, in words, or nothing. */
export function meetingNote(view: MeetingView): { text: string; screen?: boolean } | undefined {
  const status = view.status;
  if (!status) return;
  if (status.trouble) return { text: 'Writing down stopped for a moment. Trying again.' };
  if (status.others === 'missing')
    return { text: 'Only your microphone is heard. This computer cannot capture the other side.' };
  if (status.others === 'silent')
    return {
      text: 'Nothing has come from the computer yet. If others are talking, allow Maxelle to record system audio.',
      screen: true,
    };
  if (status.you === 'silent' || status.you === 'missing')
    return { text: 'Your microphone sends no sound. Check that it is not muted.' };
  if (status.behind > 45)
    return { text: `Writing down is ${clock(status.behind)} behind and will catch up.` };
}

const phaseText: Record<MeetingStatus['phase'], string> = {
  recording: 'Recording',
  paused: 'Paused',
  finishing: 'Writing down the rest',
  done: 'Stopped',
};

/** The part of the panel that changes while the person reads or types. */
export function meetingHead(view: MeetingView): string {
  const { status, meeting, bot } = view;
  if (bot && bot.state !== 'ended')
    return (
      `<span class="meet-dot" data-phase="${bot.state === 'notes' ? 'recording' : 'paused'}" aria-hidden="true"></span>` +
      `<span class="meet-state"><strong>${botStateNames[bot.state]}</strong><span class="meet-time">${bot.minutes} of ${bot.most} min</span></span>` +
      btn('meeting-bot-leave', 'Leave', { id: meeting.id, className: 'studio-text' })
    );
  const live = status?.phase === 'recording' || status?.phase === 'paused';
  const length =
    status?.seconds ??
    (meeting.endedAt
      ? Math.max(0, (Date.parse(meeting.endedAt) - Date.parse(meeting.startedAt)) / 1000)
      : 0);
  const state = status ? phaseText[status.phase] : 'Meeting ended';
  return (
    `<span class="meet-dot" data-phase="${status?.phase ?? 'done'}" aria-hidden="true"></span>` +
    `<span class="meet-state"><strong>${state}</strong><span class="meet-time">${clock(Math.floor(length))}</span></span>` +
    (live
      ? btn(status.phase === 'paused' ? 'meeting-resume' : 'meeting-pause', '', {
          aria: status.phase === 'paused' ? 'Resume recording' : 'Pause recording',
          pictogram: status.phase === 'paused' ? 'play' : 'pause',
          className: 'icon-button',
        }) +
        btn('meeting-stop', '', {
          aria: 'Stop recording',
          pictogram: 'stop',
          className: 'icon-button',
        })
      : '')
  );
}

const botNotes = {
  joining: 'Maxelle is on its way to the meeting.',
  waiting: 'Let Maxelle in from the meeting.',
  notes: 'What is said arrives here sentence by sentence. It leaves when you do.',
};

export function meetingActions(view: MeetingView): string {
  const { status, meeting, writing, lines, bot } = view;
  if (bot && bot.state !== 'ended')
    return `<p class="meet-note" role="status"><span>${botNotes[bot.state]}</span></p>`;
  const ended = bot?.why ? botEndNames[bot.why as BotEnd] : '';
  const note = meetingNote(view);
  const notice =
    (view.quiet
      ? `<p class="meet-note" role="status"><span>Nobody has spoken for a while. Stop recording?</span>${btn('meeting-stop', 'Stop', { className: 'studio-text' })}${btn('meeting-go-on', 'Keep going', { className: 'studio-text' })}</p>`
      : '') +
    (note
      ? `<p class="meet-note" role="status"><span>${e(note.text)}</span>${note.screen ? btn('access-open', 'Open settings', { id: 'screen', className: 'studio-text' }) : ''}</p>`
      : '');
  if (status && status.phase !== 'done' && status.phase !== 'finishing')
    return (
      notice +
      `<div class="meet-hints" role="group" aria-label="Ask for help">${hintQuestions.map((text, index) => btn('meeting-hint', text, { id: String(index), className: 'meet-hint' })).join('')}</div>` +
      `<label class="meet-auto"><input type="checkbox" data-meeting="auto"${view.auto ? ' checked' : ''}><span>Hint by itself when they ask something. Uses your model limit.</span></label>`
    );
  if (status) return notice;
  if (writing) return '<p class="meet-note" role="status"><span>Writing the summary…</span></p>';
  return (
    (ended ? `<p class="meet-note"><span>${e(ended)}</span></p>` : '') +
    '<div class="meet-after">' +
    (lines.length
      ? btn('meeting-summary', meeting.notes ? 'Write the summary again' : 'Write the summary', {
          id: meeting.id,
          className: 'studio-text',
        }) +
        (meeting.notes
          ? btn('meeting-document', 'Open as a document', {
              id: meeting.id,
              className: 'studio-text',
            })
          : '') +
        btn('meeting-transcript', 'Transcript', { id: meeting.id, className: 'studio-text' }) +
        btn('meeting-delete', 'Delete transcript', { id: meeting.id, className: 'studio-text' })
      : '<p class="meet-note"><span>Nothing was written down.</span></p>') +
    '</div>'
  );
}

/** The empty pane. Its parts are filled in place, so focus and reading position stay. */
export function meetingPane(): string {
  return `<header class="meet-head"></header><div class="meet-body"></div><div class="meet-more"><button type="button" class="meet-fold" data-meeting="fold" aria-expanded="false" aria-controls="meet-lines">${icon('right')}<span>Transcript</span></button><ol class="meet-lines" id="meet-lines" aria-label="Newest lines of the transcript" tabindex="0"></ol></div>`;
}

export function transcriptDialog(view: MeetingView): string {
  return `<ol class="meet-lines meet-all" tabindex="0" aria-label="Transcript">${meetingLines(view, view.lines.length)}</ol><div class="actions">${btn('meeting-copy', 'Copy', { id: view.meeting.id })}${btn('close', 'Close', { className: 'primary' })}</div>`;
}

export interface StartDraft {
  title: string;
  eventId: string;
  link: string;
  /** The message whose offer this answers. */
  offer: string;
  first: boolean;
  language: string;
  /** A bot can join this event instead. */
  bot?: boolean;
}

export function startDialog(draft: StartDraft): string {
  const message = announcement(draft.language);
  return (
    `<form id="meeting-form" class="stack" data-event="${e(draft.eventId)}" data-link="${e(draft.link)}" data-offer="${e(draft.offer)}">` +
    (draft.first
      ? '<p class="meet-explain">Maxelle listens to your microphone and to the sound of this computer, and writes down on this computer what is said. No audio is kept. The text stays here; the summary is written by your agent’s model when you ask for it, and hints send it the newest lines.</p>'
      : '') +
    field(
      'Title',
      input({
        name: 'title',
        value: draft.title,
        attrs: { autocomplete: 'off', maxlength: 120, required: true },
      }),
    ) +
    `<div class="meet-tell"><p>Tell the others before you start. In many places it is required.</p><blockquote>${e(message)}</blockquote>${btn('meeting-announce', 'Copy the message', { className: 'studio-text' })}</div>` +
    '<label class="thread-check"><input type="checkbox" name="told" required><span>I told them, or I will as it starts</span></label>' +
    '<label class="thread-check"><input type="checkbox" name="summarize"><span>Write the summary when I stop</span></label>' +
    '<div class="actions form-actions">' +
    (draft.link ? btn('meeting-link', 'Open the meeting link', { id: draft.link }) : '') +
    (draft.bot ? btn('meeting-bot-event', 'Send Maxelle in instead', { id: draft.eventId }) : '') +
    btn('close', 'Cancel') +
    '<button type="submit" class="jx-button jx-button--primary">Start recording</button></div></form>'
  );
}

export function meetingCard(message: Message): string {
  const offer = message.meeting;
  if (!offer || offer.state === 'dismissed') return '';
  const about = [
    offer.time,
    offer.state === 'started' ? 'Recorded' : 'Nothing is recorded yet',
    ...(offer.state === 'offered' && offer.link ? [new URL(offer.link).hostname] : []),
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    `<section class="plan-card meet-card" aria-label="Meeting notes"><ul><li><span class="plan-icon">${icon('mic')}</span><span class="plan-copy"><strong>${e(offer.title || 'Meeting')}</strong><small>${e(about)}</small></span></li></ul>` +
    (offer.state === 'offered'
      ? (offer.link
          ? '<p class="meet-explain">Sent in, “Maxelle, notes for you” joins the call, says in its chat that it takes notes and keeps no audio or video. It uses your minutes and leaves when you do.</p>'
          : '') +
        `<div class="plan-foot"><span>${offer.link ? 'Take notes how?' : 'Take notes on this computer?'}</span>${btn('meeting-dismiss', 'Not now', { id: message.id, className: 'studio-text' })}${btn('meeting-offer', offer.link ? 'On this computer' : 'Take notes', { id: message.id, className: offer.link ? 'studio-text' : 'primary' })}${offer.link ? btn('meeting-bot', 'Send Maxelle in', { id: message.id, className: 'primary' }) : ''}</div>`
      : '') +
    '</section>'
  );
}
