import type { ActOffer, Automation, Message, XOffer } from '@maxelle/core';
import type { SocialPost, SocialView } from '@maxelle/integrations/social-types';
import { dollars, xCost, xLength, xLimits, xPrice } from '@maxelle/integrations/x-text';
import { icon } from '@maxelle/design-system';
import { action as btn, escapeText as e, field, input } from '../view-helpers.js';

export interface PostState {
  post?: SocialPost | undefined;
  look?(fileId: string): { thumb: string; missing?: boolean } | undefined;
}

export const moment = (iso: string): string =>
  new Date(iso).toLocaleString('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });

const titles = { reply: 'Reply on X', delete: 'Delete a post on X' } as const;
const titleOf = ({ action, parts }: XOffer) =>
  action === 'post' ? (parts.length > 1 ? 'Thread on X' : 'Post on X') : titles[action];

const price = (offer: XOffer) => (offer.action === 'delete' ? 0.01 : xCost(offer.parts));

function body(offer: XOffer, look: PostState['look']): string {
  const parts = offer.parts
    .map((part, index) => {
      const length = xLength(part);
      const count =
        offer.action === 'delete'
          ? ''
          : `<p class="x-count"${length > xLimits.length ? ' data-over' : ''}>${offer.parts.length > 1 ? `${index + 1} of ${offer.parts.length} · ` : ''}${length} of ${xLimits.length}${xPrice(part) > 0.1 ? ' · has a link' : ''}</p>`;
      return `<p class="act-text" tabindex="0" role="group" aria-label="Text of post ${index + 1}">${e(part)}</p>${count}`;
    })
    .join('');
  const pictures = offer.pictures
    .map(({ id, name }) => {
      const thumb = look?.(id)?.thumb;
      return `<li>${thumb ? `<img src="data:image/jpeg;base64,${thumb}" alt="">` : ''}<span>${e(name)}</span></li>`;
    })
    .join('');
  return parts + (pictures ? `<ul class="x-pictures" aria-label="Pictures">${pictures}</ul>` : '');
}

function blocked({ parts, missing, pictures, action }: XOffer): string {
  if (action === 'delete') return '';
  if (parts.some((part) => xLength(part) > xLimits.length))
    return 'Too long for X. Ask for a shorter one.';
  if (missing.length) return `Not in this conversation: ${missing.join(', ')}`;
  return pictures.length > xLimits.pictures ? `X takes at most ${xLimits.pictures} pictures.` : '';
}

/** A post waiting for a yes, and what became of it. */
export function xCard(
  { act, id }: Message,
  offer: XOffer & ActOffer,
  { post, look }: PostState,
): string {
  if (!act) return '';
  const state =
    post && post.state !== 'held'
      ? post.state
      : act.state === 'asked'
        ? 'asked'
        : act.state === 'working'
          ? 'sending'
          : act.state === 'failed'
            ? 'failed'
            : act.when
              ? 'waiting'
              : 'sent';
  const url = post?.url || act.url;
  const when = post?.scheduled ? post.due : act.when;
  const problem =
    post?.state === 'held'
      ? `Not posted on its own. ${post.error}`
      : state === 'failed' || state === 'missed' || state === 'unknown'
        ? post?.error || act.error || 'It did not work.'
        : '';
  const stop = blocked(offer);
  const label =
    offer.action === 'delete' ? 'Delete' : offer.action === 'reply' ? 'Send reply' : 'Post';
  const yes = (text: string) =>
    stop
      ? `<button type="button" class="primary" disabled>${text}</button>`
      : btn('act-x-post', text, { id, className: 'primary' });
  const quiet = btn('act-decline', 'Not now', { id, className: 'text-button' });
  const later =
    offer.action === 'post' && !stop ? btn('act-x-later', 'Schedule', { id, className: '' }) : '';
  const open = url ? btn('act-open', 'Open', { id }) : '';
  const status = (text: string, rest = '') => `<span role="status">${e(text)}</span>${rest}`;
  const foot =
    state === 'asked'
      ? `<span>${e(stop || `Expected cost ${dollars(price(offer))}, paid to X`)}</span>${quiet}${later}${yes(label)}`
      : state === 'failed' || state === 'missed'
        ? `<span></span>${quiet}${yes('Try again')}`
        : state === 'waiting'
          ? status(
              when ? `Scheduled for ${moment(when)}. Keep Maxelle open.` : 'Waiting to go out',
              btn('act-x-cancel', 'Cancel', { id, className: 'text-button' }),
            )
          : state === 'sending'
            ? status('Sending. If this stays here, check your profile on X.')
            : state === 'unknown'
              ? status('Check your profile on X.')
              : state === 'cancelled'
                ? status('Cancelled. Nothing was posted.')
                : status(offer.action === 'delete' ? 'Deleted' : 'Posted', open);
  const reply =
    offer.action === 'reply'
      ? '<p class="x-note">X accepts it only when that author mentioned or quoted you.</p>'
      : '';
  return `<section class="plan-card act-card x-card" data-state="${state === 'sent' ? 'added' : 'proposed'}" aria-label="${e(`${titleOf(offer)}: ${offer.parts[0]?.slice(0, 40) ?? ''}`)}"><p class="act-head"><span class="plan-icon">${icon('edit')}</span><strong>${titleOf(offer)}</strong><small>@${e(offer.account)}</small></p>${body(offer, look)}${reply}${problem ? `<p class="connect-problem" role="alert">${e(problem)}</p>` : ''}<div class="plan-foot">${foot}</div></section>`;
}

export function laterForm(id: string, now = new Date()): string {
  const local = new Date(now.getTime() + 3_600_000 - now.getTimezoneOffset() * 60_000)
    .toISOString()
    .slice(0, 16);
  return `<form class="stack" id="social-later-form" data-id="${e(id)}">${field(
    'When',
    input({ type: 'datetime-local', name: 'when', value: local, attrs: { required: true } }),
  )}<p class="small muted">It goes out while Maxelle is open. More than 6 hours late, it waits for you instead.</p><div class="actions form-actions"><button type="submit" class="primary">Schedule</button></div></form>`;
}

const stateNames: Record<SocialPost['state'], string> = {
  waiting: 'Waiting',
  sending: 'Sending',
  sent: 'Posted',
  failed: 'Failed',
  unknown: 'Unknown, check X',
  cancelled: 'Cancelled',
  missed: 'Missed',
  held: 'Waited for you',
};

export function postLog(posts: readonly SocialPost[]): string {
  return `<ul class="x-log">${posts
    .slice(0, 20)
    .map(
      (post) =>
        `<li><div><strong>${e(post.action === 'delete' ? 'Removal of a post' : (post.parts[0] ?? ''))}</strong><small>${e(
          [
            post.action !== 'delete' && post.state === 'sent' && post.action === 'reply'
              ? 'Reply sent'
              : stateNames[post.state],
            moment(post.state === 'waiting' ? post.due : post.created),
            post.error,
          ]
            .filter(Boolean)
            .join(' · '),
        )}</small></div>${post.state === 'waiting' ? btn('social-cancel', 'Cancel', { id: post.id, className: 'text-button' }) : ''}</li>`,
    )
    .join('')}</ul>`;
}

/** The switch of one automation. Off until the person turns it on here. */
export function autoSection(item: Automation, view: SocialView): string {
  if (item.flow || !view.accounts.length) return '';
  const auto = view.autos.find((entry) => entry.automation === item.id);
  const log = view.posts.filter((post) => post.automation === item.id);
  const account = view.accounts[0].username;
  const number = (label: string, name: string, value: number, min: number, max: number) =>
    field(
      label,
      input({
        type: 'number',
        name,
        value: String(value),
        attrs: { required: true, min, max, step: name === 'perDay' ? 1 : 0.1 },
      }),
    );
  const about = `<p class="small muted">Only new posts of your own from @${e(account)}, never replies, mentions or pictures. A run that read a page, a mail or a post waits for you instead. Turn it on again after changing the instruction.</p>`;
  const controls = auto
    ? `<p role="status">${auto.paused ? 'Paused' : 'On'}. Up to ${auto.perDay} a day. ${dollars(auto.spent)} of ${dollars(auto.monthly)} used this month.</p><div class="actions">${btn('social-pause', auto.paused ? 'Resume' : 'Pause', { id: item.id, className: 'soft' })}${btn('social-off', 'Turn off', { id: item.id, className: 'text-button' })}</div>`
    : '<p role="status">Off. Every post waits for your yes.</p>';
  return `<section class="x-auto" aria-label="Publish on its own"><h3>Publish to X on its own</h3>${controls}${about}<form class="stack" id="social-auto-form" data-id="${e(item.id)}">${number('Posts a day, at most', 'perDay', auto?.perDay ?? 1, 1, 10)}${number('Spending a month, at most (USD)', 'monthly', auto?.monthly ?? 5, 0.1, 100)}<div class="actions form-actions"><button type="submit" class="soft">${auto ? 'Save and turn on' : 'Turn on'}</button></div></form>${log.length ? postLog(log) : ''}</section>`;
}
