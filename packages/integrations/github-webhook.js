import { createHmac, timingSafeEqual } from 'node:crypto';
import { ApiError } from './errors.js';

export function verifyGitHubWebhook({ raw, headers, signingSecret }) {
  const signature = headers['x-hub-signature-256'];
  const deliveryId = headers['x-github-delivery'];
  const event = headers['x-github-event'];
  if (typeof signature !== 'string' || !/^sha256=[a-f0-9]{64}$/i.test(signature))
    throw new ApiError(401, 'Invalid webhook signature.');
  const digest = createHmac('sha256', signingSecret).update(raw).digest();
  if (!timingSafeEqual(digest, Buffer.from(signature.slice(7), 'hex')))
    throw new ApiError(401, 'Invalid webhook signature.');
  if (
    typeof deliveryId !== 'string' ||
    !/^[\w.-]{1,100}$/.test(deliveryId) ||
    typeof event !== 'string' ||
    !/^[a-z_]{1,70}$/.test(event)
  )
    throw new ApiError(400, 'Missing or invalid event headers.');
  let payload;
  try {
    payload = JSON.parse(raw.toString('utf8'));
  } catch {
    throw new ApiError(400, 'Invalid JSON.');
  }
  if (!payload || Array.isArray(payload) || typeof payload !== 'object')
    throw new ApiError(400, 'Expected a JSON object.');
  const clean = (text, max) =>
    typeof text === 'string' ? text.replace(/[\x00-\x1f\x7f]+/g, ' ').slice(0, max) : '';
  const repository = clean(payload.repository?.full_name, 180);
  const action = clean(payload.action, 80);
  const number = payload.issue?.number ?? payload.pull_request?.number;
  const subject = Number.isSafeInteger(number) && number > 0 ? `#${number}` : '';
  const summary = [repository, event, action, subject].filter(Boolean).join(' · ');
  return { deliveryId, details: { type: event, action, repository, summary } };
}
