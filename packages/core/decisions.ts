import { questionLife, type TaskQuestion } from './questions.js';
import type { Device, Message, Workspace } from './types.js';

/** An answer given on a phone, for a computer to carry out. */
type Card = 'act' | 'control' | 'question';

export interface Decision {
  id: string;
  roomId: string;
  /** Of the message with the card, or the id of the question. */
  messageId: string;
  card: Card;
  /** Of the card as the person saw it. */
  hash: string;
  /** A verb of the card, "decline", "allow" or "choice:" and a value of the question. */
  answer: string;
  at: string;
  /** One for each computer the phone may approve on. */
  signs: { computer: string; mac: string }[];
  state: 'waiting' | 'claimed' | 'refused' | 'withdrawn';
  by?: Device;
  reason?: string;
}
/** What a phone holds after the person turned approving on at a computer. */
export interface ApprovalKey {
  computer: Device;
  secret: string;
}

export const decisionLife = 24 * 60 * 60_000;
const ahead = 10 * 60_000;
const kept = 2 * decisionLife;

/** The card of a message that waits for the person, if it has one. */
export function openCard(message: Message): 'act' | 'control' | undefined {
  if (message.act?.state === 'asked') return 'act';
  return message.control?.state === 'asked' ? 'control' : undefined;
}

export interface WaitingCard {
  roomId: string;
  title: string;
  message: Message;
}
export const waitingCards = (state: Workspace): WaitingCard[] =>
  state.rooms
    .flatMap((room) =>
      room.messages
        .filter((message) => openCard(message))
        .map((message) => ({ roomId: room.id, title: room.title, message })),
    )
    .sort((a, b) => b.message.createdAt.localeCompare(a.message.createdAt));

/** The same text for the same content, whatever order syncing left the keys in. */
function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (typeof value !== 'object' || value === null) return JSON.stringify(value) ?? 'null';
  const fields = Object.entries(value)
    .filter(([, entry]) => entry !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : 1));
  return `{${fields.map(([key, entry]) => JSON.stringify(key) + ':' + stable(entry)).join(',')}}`;
}

const text = new TextEncoder();
const hex = (bytes: ArrayBuffer) =>
  [...new Uint8Array(bytes)].map((byte) => byte.toString(16).padStart(2, '0')).join('');

const questionOf = (state: Workspace, roomId: string, id: string) =>
  state.questions?.find((entry) => entry.id === id && entry.roomId === roomId);

/** Of what the person was shown. */
async function hashOf(roomId: string, id: string, card: Card, content: unknown): Promise<string> {
  const value = stable({ roomId, messageId: id, card, content });
  return hex(await crypto.subtle.digest('SHA-256', text.encode(value)));
}
const contentOf = (message: Message, card: Card) =>
  card === 'act'
    ? { offer: message.act?.offer, question: message.act?.question }
    : { target: message.control?.target, task: message.control?.task, agent: message.agentId };
const asked = ({ title, text, choices, agentId, by }: TaskQuestion) => ({
  title,
  text,
  choices,
  agent: agentId,
  computer: by.id,
});

export async function macOf(secret: string, value: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    text.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  return hex(await crypto.subtle.sign('HMAC', key, text.encode(value)));
}

function sign(secret: string, computer: string, decision: Decision): Promise<string> {
  const { id, roomId, messageId, card, hash, answer, at } = decision;
  return macOf(secret, stable({ id, roomId, messageId, card, hash, answer, at, computer }));
}

/** Whether the holder of this secret signed the decision for this computer. */
export async function signedBy(
  secret: string,
  computer: string,
  decision: Decision,
): Promise<boolean> {
  const mine = decision.signs.find((entry) => entry.computer === computer);
  return !!mine && (await sign(secret, computer, decision)) === mine.mac;
}

const scheme = 'MAXELLE-APPROVE:';
/** What the computer shows for one phone. The secret never goes through the sync service. */
export const approvalText = ({ computer, secret }: ApprovalKey): string =>
  `${scheme}${computer.id}.${secret}.${encodeURIComponent(computer.name)}`;
export function approvalKey(value: string): ApprovalKey | undefined {
  const found = /^MAXELLE-APPROVE:([\w-]{1,128})\.([\w-]{32,128})\.([^.\s]{1,240})$/.exec(
    value.trim(),
  );
  if (!found) return undefined;
  const [, id, secret, name] = found;
  try {
    return { computer: { id: id!, name: decodeURIComponent(name!).slice(0, 80) }, secret: secret! };
  } catch {
    return undefined;
  }
}

export const decisionFor = (state: Workspace, messageId: string): Decision | undefined =>
  state.decisions?.findLast((entry) => entry.messageId === messageId);

const live = (decision: Decision | undefined) =>
  decision?.state === 'waiting' || decision?.state === 'claimed';

const find = (state: Workspace, roomId: string, messageId: string) =>
  state.rooms.find((room) => room.id === roomId)?.messages.find((entry) => entry.id === messageId);

/** A decision about the card exactly as it is in `state`. Nothing when it no longer waits. */
export async function makeDecision(
  state: Workspace,
  roomId: string,
  messageId: string,
  answer: string,
  keys: readonly ApprovalKey[],
  now = new Date(),
): Promise<Decision | undefined> {
  const question = questionOf(state, roomId, messageId);
  const message = find(state, roomId, messageId);
  const card: Card | undefined = question ? 'question' : message && openCard(message);
  // A question is answered by the computer that asks it.
  const signers = question ? keys.filter(({ computer }) => computer.id === question.by.id) : keys;
  if (!card || !signers.length) return undefined;
  const decision: Decision = {
    id: crypto.randomUUID(),
    roomId,
    messageId,
    card,
    hash: await hashOf(
      roomId,
      messageId,
      card,
      question ? asked(question) : contentOf(message!, card),
    ),
    answer,
    at: now.toISOString(),
    signs: [],
    state: 'waiting',
  };
  for (const { computer, secret } of signers)
    decision.signs.push({ computer: computer.id, mac: await sign(secret, computer.id, decision) });
  return decision;
}

/** A second tap on the same card changes nothing. */
export function addDecision(state: Workspace, decision: Decision): Workspace {
  if (live(decisionFor(state, decision.messageId))) return state;
  const others = (state.decisions ?? []).filter((entry) => entry.messageId !== decision.messageId);
  return { ...state, decisions: [...others, decision] };
}

const patch = (state: Workspace, id: string, change: (entry: Decision) => Decision): Workspace => ({
  ...state,
  decisions: state.decisions?.map((entry) => (entry.id === id ? change(entry) : entry)),
});

/** Possible until a computer took it. A computer that was faster keeps it. */
export const withdrawDecision = (state: Workspace, id: string): Workspace =>
  state.decisions?.some((entry) => entry.id === id && entry.state === 'waiting')
    ? patch(state, id, (entry) => ({ ...entry, state: 'withdrawn' }))
    : state;

export const claimDecision = (state: Workspace, id: string, by: Device): Workspace =>
  patch(state, id, (entry) =>
    entry.state === 'waiting' ? { ...entry, state: 'claimed', by } : entry,
  );

export const refuseDecision = (state: Workspace, id: string, reason: string): Workspace =>
  patch(state, id, (entry) => ({ ...entry, state: 'refused', reason: reason.slice(0, 300) }));

export const dropDecision = (state: Workspace, id: string): Workspace => ({
  ...state,
  decisions: state.decisions?.filter((entry) => entry.id !== id),
});

export const dropStaleDecisions = (state: Workspace, now = new Date()): Workspace => {
  const decisions = state.decisions?.filter((entry) => now.getTime() - Date.parse(entry.at) < kept);
  return decisions?.length === state.decisions?.length ? state : { ...state, decisions };
};

export type Verdict =
  /** Not for this computer to judge. */
  | { kind: 'leave' }
  /** Answered some other way already, so there is nothing to say. */
  | { kind: 'drop' }
  | { kind: 'refuse'; reason: string }
  | { kind: 'carry' };

export interface Judge {
  computer: Device;
  /** Whether a phone that may approve on this computer now signed it. */
  known: boolean;
  /** Whether the service of a prepared change is connected here. */
  has(service: string): boolean;
  now?: Date;
}

/** Whether a decision may be carried out. Nothing about it is taken on trust from the record. */
export async function judgeDecision(
  state: Workspace,
  decision: Decision,
  { computer, known, has, now = new Date() }: Judge,
): Promise<Verdict> {
  if (
    !decision.signs.some((entry) => entry.computer === computer.id) ||
    decision.state === 'refused' ||
    decision.state === 'withdrawn'
  )
    return { kind: 'leave' };
  const refuse = (reason: string): Verdict => ({ kind: 'refuse', reason });
  // Another computer the phone signed for may still take it.
  const alone = decision.signs.length === 1;
  if (!known)
    return alone
      ? refuse(`${computer.name} does not accept approvals from this phone. Turn it on there.`)
      : { kind: 'leave' };
  const age = now.getTime() - Date.parse(decision.at);
  if (!(age <= decisionLife && age >= -ahead))
    return refuse('This answer is more than a day old, so nothing was done. Answer again.');
  const changed = () =>
    refuse('The card changed after you answered, so nothing was done. Look at it again.');
  if (decision.card === 'question') {
    const question = questionOf(state, decision.roomId, decision.messageId);
    if (!question || now.getTime() - Date.parse(question.at) >= questionLife)
      return { kind: 'drop' };
    if (question.by.id !== computer.id) return { kind: 'leave' };
    const { roomId, messageId, card } = decision;
    if ((await hashOf(roomId, messageId, card, asked(question))) !== decision.hash)
      return changed();
    return question.choices.some(({ value }) => value === decision.answer)
      ? { kind: 'carry' }
      : refuse('That answer does not fit this card.');
  }
  const message = find(state, decision.roomId, decision.messageId);
  if (!message || openCard(message) !== decision.card) return { kind: 'drop' };
  const offer = decision.card === 'act' ? message.act!.offer : undefined;
  if (offer && decision.answer !== 'decline' && !has(offer.service))
    return alone
      ? refuse(`${offer.serviceName} is not connected on ${computer.name}.`)
      : { kind: 'leave' };
  const { roomId, messageId, card } = decision;
  if ((await hashOf(roomId, messageId, card, contentOf(message, card))) !== decision.hash)
    return changed();
  const allowed =
    decision.answer === 'decline' ||
    (decision.card === 'control'
      ? decision.answer === 'allow'
      : message.act!.question
        ? message.act!.question.choices.some(({ value }) => 'choice:' + value === decision.answer)
        : (offer!.verbs as string[]).includes(decision.answer));
  return allowed ? { kind: 'carry' } : refuse('That answer does not fit this card.');
}

const isId = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-zA-Z0-9._-]{1,128}$/.test(value);
const short = (value: unknown, max: number) =>
  typeof value === 'string' ? value.slice(0, max) : '';

/** One that cannot be read is left out, and the workspace still opens. */
export function decodeDecisions(value: unknown): Decision[] {
  if (!Array.isArray(value)) return [];
  return value.slice(-200).flatMap((entry) => {
    const v = (entry ?? {}) as Record<string, unknown>;
    const card = (['act', 'control', 'question'] as const).find((name) => name === v.card);
    const state = (['waiting', 'claimed', 'refused', 'withdrawn'] as const).find(
      (name) => name === v.state,
    );
    const answer = short(v.answer, 500);
    const at = short(v.at, 40);
    if (!card || !state || !answer || Number.isNaN(Date.parse(at))) return [];
    const { id, roomId, messageId } = v;
    if (!isId(id) || !isId(roomId) || !isId(messageId)) return [];
    const signs = (Array.isArray(v.signs) ? v.signs : []).slice(0, 10).flatMap((sign) => {
      const { computer, mac } = (sign ?? {}) as Record<string, unknown>;
      return isId(computer) && typeof mac === 'string' ? [{ computer, mac: short(mac, 64) }] : [];
    });
    const by = (v.by ?? {}) as Record<string, unknown>;
    const reason = short(v.reason, 300);
    return [
      {
        id,
        roomId,
        messageId,
        card,
        hash: short(v.hash, 64),
        answer,
        at,
        signs,
        state,
        ...(isId(by.id) ? { by: { id: by.id, name: short(by.name, 80) } } : {}),
        ...(reason ? { reason } : {}),
      },
    ];
  });
}
