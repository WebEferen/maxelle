import {
  changeLines,
  type ActOffer,
  type ChangeOffer,
  type EventOffer,
  type MailOffer,
  type Message,
} from '@maxelle/core';
import { renderMarkdown } from '../markdown.js';
import { icon } from '@maxelle/design-system';
import { xCard, type PostState } from './social.js';
import { action as btn, escapeText as e } from '../view-helpers.js';

const line = (label: string, value: string) =>
  value ? `<div><dt>${label}</dt><dd>${e(value)}</dd></div>` : '';

function when({ start, end }: EventOffer): string {
  const [from, to] = [new Date(start), new Date(end)];
  const day = from.toLocaleDateString('en', { weekday: 'long', day: 'numeric', month: 'long' });
  const time = (at: Date) => at.toLocaleTimeString('en', { hour: '2-digit', minute: '2-digit' });
  const last =
    from.toDateString() === to.toDateString()
      ? time(to)
      : to.toLocaleDateString('en', { day: 'numeric', month: 'long' }) + ', ' + time(to);
  return `${day}, ${time(from)} to ${last}`;
}
const mail = (offer: MailOffer) =>
  `<dl>${line('To', offer.to.join(', ') || 'Nobody yet')}${line('Cc', offer.cc.join(', '))}${line('Subject', offer.subject || 'No subject')}</dl><p class="act-text" tabindex="0" role="region" aria-label="Text of the mail">${e(offer.body)}</p>`;
const event = (offer: EventOffer) =>
  `<dl>${line('When', when(offer))}${line('Where', offer.place)}${line('Guests', offer.guests.join(', '))}${line('Notes', offer.about)}</dl>`;
const change = (offer: ChangeOffer) =>
  `<div class="act-change" tabindex="0" role="group" aria-label="What will be sent"><dl>${changeLines(
    offer,
  )
    .map(({ label, value }) => line(e(label), value))
    .join('')}</dl></div>`;
type Plain = Exclude<ActOffer, { kind: 'x' }>;
const whole = (offer: Plain) =>
  offer.kind === 'mail' ? mail(offer) : offer.kind === 'event' ? event(offer) : change(offer);
const glyphs = { mail: 'mail', event: 'calendar', change: 'edit' } as const;

function head(offer: Plain): string {
  const title = offer.kind === 'mail' ? (offer.replyTo ? 'Answer' : 'Mail') : offer.title;
  return `<p class="act-head"><span class="plan-icon">${icon(glyphs[offer.kind])}</span><strong>${e(title)}</strong><small>${e(offer.serviceName)}</small></p>`;
}

function answers(id: string, offer: Plain): string {
  const quiet = btn('act-decline', 'Not now', { id, className: 'text-button' });
  if (offer.kind === 'event')
    return quiet + btn('act-event', 'Add to calendar', { id, className: 'primary' });
  if (offer.kind === 'change')
    return quiet + btn('act-change', offer.title, { id, className: 'primary' });
  const sends = offer.verbs.includes('mail-send') && offer.to.length > 0;
  return (
    quiet +
    (offer.verbs.includes('mail-draft')
      ? btn('act-mail-draft', 'Save as draft', { id, className: sends ? '' : 'primary' })
      : '') +
    (sends ? btn('act-mail-send', 'Send', { id, className: 'primary' }) : '')
  );
}

function note(offer: Plain): string {
  if (offer.kind === 'event' && offer.guests.length) return 'Guests get an invitation';
  return offer.kind === 'change' && offer.risky ? 'This may not be possible to undo' : '';
}

/** What a service asks before it does something. Its words and its answers, not ours. */
export interface ServiceQuestion {
  id: string;
  title: string;
  text: string;
  choices: { value: string; label: string }[];
}
export function questionFrom(answer: unknown): ServiceQuestion | undefined {
  const { question } = (answer ?? {}) as { question?: Partial<ServiceQuestion> };
  if (typeof question?.id !== 'string' || !Array.isArray(question.choices)) return undefined;
  const { id, title = '', text = '', choices } = question;
  return { id, title, text, choices };
}
function asking(id: string, offer: Plain, question: ServiceQuestion): string {
  const refusing = question.choices.findIndex(({ value }) => value.startsWith('DENY'));
  const answer = (index: number, className: string) =>
    btn('act-answer-' + index, question.choices[index].label, { id, className });
  const allowing = question.choices.map((_, index) => index).filter((at) => at !== refusing);
  const no = refusing < 0 ? '' : answer(refusing, 'text-button');
  const yes = allowing.map((at, order) => answer(at, order ? '' : 'primary'));
  const many = question.choices.length > 3;
  return `<div class="act-asks" role="group" aria-label="${e(offer.serviceName)} asks you"><p>${e(question.title || offer.serviceName + ' asks you to confirm.')}</p><div class="act-question" tabindex="0" role="region" aria-label="What ${e(offer.serviceName)} will do">${renderMarkdown(question.text, 'act-' + id)}</div></div>
    <div class="plan-foot act-choices"${many ? ' data-many' : ''}>${(many ? [...yes, no] : [no, ...yes]).join('')}</div>`;
}

/** A mail or an event an agent prepared, whole, with the people who get it. */
export function actCard(
  message: Message,
  question?: ServiceQuestion,
  posting: PostState = {},
): string {
  const { act, id } = message;
  if (!act) return '';
  const { offer, state, verb } = act;
  if (state === 'declined') return '<p class="recall-done">You decided not to use this.</p>';
  if (offer.kind === 'x') return xCard(message, offer, posting);
  const label = e('Prepared ' + (offer.kind === 'change' ? 'change: ' + offer.title : offer.kind));
  if (question && state === 'asked')
    return `<section class="plan-card act-card" data-state="proposed" aria-label="${label}">${head(offer)}${asking(id, offer, question)}</section>`;
  const open = act.url ? btn('act-open', 'Open', { id }) : '';
  const problem =
    state === 'failed'
      ? `<p class="connect-problem" role="alert">${e(act.error ?? 'It did not work.')} Check in ${e(offer.serviceName)} before you try again.</p>`
      : '';
  const foot = {
    asked: () => `<span>${note(offer)}</span>${answers(id, offer)}`,
    working: () =>
      `<span role="status">Started. If this stays here, check in ${e(offer.serviceName)}.</span>`,
    done: () =>
      `<span role="status">${verb === 'mail-send' ? 'Sent' : verb === 'event' ? 'Added' : verb === 'change' ? 'Done' : 'Saved as a draft'}</span>${open}`,
    failed: () => `<span></span>${answers(id, offer)}`,
  }[state]();
  return `<section class="plan-card act-card" data-state="${state === 'done' ? 'added' : 'proposed'}" aria-label="${label}">${head(offer)}${whole(offer)}${problem}<div class="plan-foot">${foot}</div></section>`;
}
