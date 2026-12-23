import type { ActOffer, EventOffer, MailOffer, Message } from '@maxelle/core';
import { renderMarkdown } from '../markdown.js';
import { icon } from '@maxelle/design-system';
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

function head(offer: ActOffer): string {
  const title = offer.kind === 'mail' ? (offer.replyTo ? 'Answer' : 'Mail') : offer.title;
  return `<p class="act-head"><span class="plan-icon">${icon(offer.kind === 'mail' ? 'mail' : 'calendar')}</span><strong>${e(title)}</strong><small>${e(offer.serviceName)}</small></p>`;
}

function answers(id: string, offer: ActOffer): string {
  const quiet = btn('act-decline', 'Not now', { id, className: 'text-button' });
  if (offer.kind === 'event')
    return quiet + btn('act-event', 'Add to calendar', { id, className: 'primary' });
  const sends = offer.verbs.includes('mail-send') && offer.to.length > 0;
  return (
    quiet +
    (offer.verbs.includes('mail-draft')
      ? btn('act-mail-draft', 'Save as draft', { id, className: sends ? '' : 'primary' })
      : '') +
    (sends ? btn('act-mail-send', 'Send', { id, className: 'primary' }) : '')
  );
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
function asking(id: string, offer: ActOffer, question: ServiceQuestion): string {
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
export function actCard({ act, id }: Message, question?: ServiceQuestion): string {
  if (!act) return '';
  const { offer, state, verb } = act;
  if (state === 'declined') return '<p class="recall-done">You decided not to use this.</p>';
  const label = offer.kind === 'mail' ? 'Prepared mail' : 'Prepared event';
  if (question && state === 'asked')
    return `<section class="plan-card act-card" data-state="proposed" aria-label="${label}">${head(offer)}${asking(id, offer, question)}</section>`;
  const open = act.url ? btn('act-open', 'Open', { id }) : '';
  const problem =
    state === 'failed'
      ? `<p class="connect-problem" role="alert">${e(act.error ?? 'It did not work.')} Check in ${e(offer.serviceName)} before you try again.</p>`
      : '';
  const foot = {
    asked: () =>
      `<span>${offer.kind === 'event' && offer.guests.length ? 'Guests get an invitation' : ''}</span>${answers(id, offer)}`,
    working: () =>
      `<span role="status">Started. If this stays here, check in ${e(offer.serviceName)}.</span>`,
    done: () =>
      `<span role="status">${verb === 'mail-send' ? 'Sent' : verb === 'event' ? 'Added' : 'Saved as a draft'}</span>${open}`,
    failed: () => `<span></span>${answers(id, offer)}`,
  }[state]();
  return `<section class="plan-card act-card" data-state="${state === 'done' ? 'added' : 'proposed'}" aria-label="${label}">${head(offer)}${offer.kind === 'mail' ? mail(offer) : event(offer)}${problem}<div class="plan-foot">${foot}</div></section>`;
}
