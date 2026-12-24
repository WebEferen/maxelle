import {
  controlNames,
  type MessageAct,
  type MessageControl,
  type TaskQuestion,
} from '@maxelle/core';
import { dollars, xCost, xLength, xLimits, xPrice } from '@maxelle/integrations/x-text';

/** The words of the cards that wait, the same as on the computer. */
export interface CardAnswer {
  answer: string;
  label: string;
  kind: 'primary' | 'secondary' | 'ghost';
}
type Offer = MessageAct['offer'];

export function cardTitle(offer: Offer): string {
  if (offer.kind === 'mail') return offer.replyTo ? 'Answer' : 'Mail';
  if (offer.kind !== 'x') return offer.title;
  if (offer.action === 'post') return offer.parts.length > 1 ? 'Thread on X' : 'Post on X';
  return offer.action === 'reply' ? 'Reply on X' : 'Delete a post on X';
}

export function xCounts(offer: Extract<Offer, { kind: 'x' }>): string[] {
  return offer.parts.map((part, index) => {
    if (offer.action === 'delete') return '';
    const place = offer.parts.length > 1 ? `${index + 1} of ${offer.parts.length} · ` : '';
    const link = xPrice(part) > 0.1 ? ' · has a link' : '';
    return `${place}${xLength(part)} of ${xLimits.length}${link}`;
  });
}

function blocked(offer: Offer): string {
  if (offer.kind !== 'x' || offer.action === 'delete') return '';
  if (offer.parts.some((part) => xLength(part) > xLimits.length))
    return 'Too long for X. Ask for a shorter one.';
  if (offer.missing.length) return `Not in this conversation: ${offer.missing.join(', ')}`;
  return offer.pictures.length > xLimits.pictures
    ? `X takes at most ${xLimits.pictures} pictures.`
    : '';
}

export function cardHint(offer: Offer): string {
  if (offer.kind === 'x') {
    const cost = offer.action === 'delete' ? 0.01 : xCost(offer.parts);
    return blocked(offer) || `Expected cost ${dollars(cost)}, paid to X`;
  }
  if (offer.kind === 'event' && offer.guests.length) return 'Guests get an invitation';
  return offer.kind === 'change' && offer.risky ? 'This may not be possible to undo' : '';
}

const quiet: CardAnswer = { answer: 'decline', label: 'Not now', kind: 'ghost' };
const yes = (answer: string, label: string): CardAnswer => ({ answer, label, kind: 'primary' });

export function actAnswers({ offer, question }: MessageAct): CardAnswer[] {
  if (question)
    return question.choices.map(({ value, label }, index) => ({
      answer: 'choice:' + value,
      label,
      kind: value.startsWith('DENY') ? 'ghost' : index ? 'secondary' : 'primary',
    }));
  if (offer.kind === 'event') return [yes('event', 'Add to calendar'), quiet];
  if (offer.kind === 'change') return [yes('change', offer.title), quiet];
  if (offer.kind === 'x') {
    const label =
      offer.action === 'delete' ? 'Delete' : offer.action === 'reply' ? 'Send reply' : 'Post';
    return blocked(offer) ? [quiet] : [yes('x-post', label), quiet];
  }
  const sends = offer.verbs.includes('mail-send') && offer.to.length > 0;
  const draft: CardAnswer = {
    answer: 'mail-draft',
    label: 'Save as draft',
    kind: sends ? 'secondary' : 'primary',
  };
  return [
    ...(sends ? [yes('mail-send', 'Send')] : []),
    ...(offer.verbs.includes('mail-draft') ? [draft] : []),
    quiet,
  ];
}

export const questionAnswers = ({ choices }: TaskQuestion): CardAnswer[] =>
  choices.map(({ value, label }) => ({
    answer: value,
    label,
    kind: value === 'decline' ? 'ghost' : 'primary',
  }));

export const controlAnswers: CardAnswer[] = [yes('allow', 'Start'), quiet];
export const controlTitle = (agent: string, { target }: MessageControl) =>
  `${agent} wants to use ${controlNames[target]}`;
export const controlAbout =
  'It runs on your computer, where you can watch and stop it. It asks there before it buys, sends or deletes.';
