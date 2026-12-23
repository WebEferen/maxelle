import { changeLines } from './act-offer.js';
import { patchAssistant } from './assistant.js';
import { controlNames } from './control.js';
import type { Message, Room, Workspace } from './types.js';

export const auditKinds = ['file', 'action', 'change', 'answer'] as const;
export type AuditKind = (typeof auditKinds)[number];
/** One thing an agent did or the person decided. It outlives the conversation it came from. */
export interface AuditEntry {
  id: string;
  at: string;
  kind: AuditKind;
  agentId: string;
  text: string;
  detail: string;
  roomId: string;
  failed?: boolean;
}
type Fact = Pick<AuditEntry, 'kind' | 'text'> & Partial<Pick<AuditEntry, 'detail' | 'failed'>>;
export const auditLimits = { entries: 2000, text: 300, detail: 2000 } as const;

export function addAudit(
  state: Workspace,
  about: Pick<AuditEntry, 'agentId' | 'roomId'>,
  facts: readonly Fact[],
  now = new Date(),
): Workspace {
  if (!facts.length) return state;
  const entries = facts.map(
    ({ kind, text, detail = '', failed }): AuditEntry => ({
      id: crypto.randomUUID(),
      at: now.toISOString(),
      kind,
      ...about,
      text: text.replace(/\s+/g, ' ').trim().slice(0, auditLimits.text),
      detail: detail.trim().slice(0, auditLimits.detail),
      ...(failed ? { failed } : {}),
    }),
  );
  return { ...state, audit: [...(state.audit ?? []), ...entries].slice(-auditLimits.entries) };
}
export const clearAudit = (state: Workspace): Workspace =>
  patchAssistant({ ...state, audit: [] }, { actions: [] });

/** Compares two versions of the workspace, so no feature has to remember to report itself. */
export function observeAudit(before: Workspace, after: Workspace, now = new Date()): Workspace {
  if (before.rooms === after.rooms) return after;
  const rooms = new Map(before.rooms.map((room) => [room.id, room]));
  let next = after;
  for (const room of after.rooms) {
    const old = rooms.get(room.id);
    if (old === room || old?.messages === room.messages) continue;
    const known = new Map(old?.messages.map((message) => [message.id, message]));
    for (const message of room.messages) {
      const earlier = known.get(message.id);
      if (earlier === message) continue;
      const agentId = message.agentId || (room.agentIds[0] ?? '');
      next = addAudit(next, { agentId, roomId: room.id }, facts(room, message, earlier), now);
    }
  }
  return next;
}

function facts(room: Room, message: Message, earlier: Message | undefined): Fact[] {
  const found: Fact[] = [];
  const add = (kind: AuditKind, text: string, detail = '', failed = false) =>
    found.push({ kind, text, detail, ...(failed ? { failed } : {}) });
  if (!earlier) {
    if (message.automated) add('action', `Ran the automation “${room.title}”`, message.text);
    if (message.role === 'user') return found;
    for (const step of message.steps ?? [])
      add('action', `${step.connectorName}: ${step.tool}`, step.detail, step.status === 'error');
    const { work } = message;
    if (work?.target) {
      const steps = work.items.filter((item) => item.kind === 'step');
      const count = `${steps.length} ${steps.length === 1 ? 'step' : 'steps'}`;
      add(
        'action',
        `Used ${controlNames[work.target]}, ${count}`,
        steps.map((item) => item.text).join('\n'),
      );
      for (const item of work.items) if (item.kind === 'answer') add('answer', item.text);
    }
    for (const { name, change } of message.files ?? [])
      add(
        'file',
        `${change ? 'Changed' : 'Made'} ${name}`,
        change ? `Lines added: ${change.added}, removed: ${change.removed}` : '',
      );
  }
  const { plan, automation, memory, connect, recall, control, act } = message;
  if (plan && plan.state !== earlier?.plan?.state) {
    const titles = plan.items.map((item) => item.title).join('\n');
    if (plan.state === 'added') add('change', 'Added to your tasks and calendar', titles);
    if (plan.state === 'undone') add('answer', 'You took back what was added', titles);
  }
  if (automation && automation.state !== earlier?.automation?.state) {
    const { title, instruction } = automation.offer;
    if (automation.state === 'added')
      add('change', `Set up the automation “${title}”`, instruction);
    if (automation.state === 'undone') add('answer', `You removed the automation “${title}”`);
  }
  if (memory && memory.state !== earlier?.memory?.state) {
    const notes = memory.items.map((item) => item.text).join('\n');
    if (memory.state === 'saved') add('change', 'Remembered something', notes);
    if (memory.state === 'undone') add('answer', 'You made it forget', notes);
  }
  if (connect && connect.state !== earlier?.connect?.state && connect.state === 'connected')
    add('change', `Connected ${connect.service}`, connect.url);
  if (recall && recall.state !== earlier?.recall?.state) {
    if (recall.state === 'allowed')
      add('answer', 'You let it read other conversations', recall.query);
    if (recall.state === 'declined')
      add('answer', 'You did not let it read other conversations', recall.query);
  }
  if (control && control.state !== earlier?.control?.state) {
    const name = controlNames[control.target];
    if (control.state === 'allowed') add('answer', `You let it use ${name}`, control.task);
    if (control.state === 'declined') add('answer', `You did not let it use ${name}`, control.task);
  }
  if (act && act.state !== earlier?.act?.state) {
    const { offer, verb, state } = act;
    const who =
      offer.kind === 'mail'
        ? offer.to.join(', ') || 'nobody yet'
        : offer.kind === 'x'
          ? '@' + offer.account
          : offer.title;
    const detail =
      offer.kind === 'mail'
        ? `${offer.subject}\n${offer.body}`
        : offer.kind === 'event'
          ? offer.start
          : offer.kind === 'x'
            ? offer.parts.join('\n\n')
            : changeLines(offer)
                .map(({ label, value }) => `${label}: ${value}`)
                .join('\n');
    const done =
      verb === 'mail-send'
        ? 'Sent a mail to'
        : verb === 'event'
          ? 'Added the event'
          : verb === 'change'
            ? 'Did what you approved:'
            : verb === 'x-post'
              ? act.when
                ? 'Scheduled for X from'
                : offer.kind === 'x' && offer.action === 'delete'
                  ? 'Deleted on X from'
                  : 'Posted on X from'
              : 'Drafted a mail to';
    if (state === 'done') add('change', `${done} ${who}, in ${offer.serviceName}`, detail);
    if (state === 'failed') add('change', `Did not manage: ${offer.serviceName}`, act.error, true);
    if (state === 'declined')
      add('answer', `You turned down what it prepared in ${offer.serviceName}`);
  }
  return found;
}

/** Reads the log leniently: a damaged entry must not keep the workspace from opening. */
export function decodeAudit(value: unknown): AuditEntry[] {
  return (Array.isArray(value) ? (value as unknown[]) : [])
    .flatMap((item) => {
      if (typeof item !== 'object' || item === null) return [];
      const { id, at, kind, agentId, text, detail, roomId, failed } = item as Record<
        string,
        unknown
      >;
      const known = auditKinds.find((entry) => entry === kind);
      if (!known || typeof at !== 'string' || Number.isNaN(Date.parse(at))) return [];
      if (typeof id !== 'string' || typeof text !== 'string' || typeof detail !== 'string')
        return [];
      if (typeof agentId !== 'string' || typeof roomId !== 'string') return [];
      return [
        {
          id,
          at,
          kind: known,
          agentId,
          text: text.slice(0, auditLimits.text),
          detail: detail.slice(0, auditLimits.detail),
          roomId,
          ...(failed === true ? { failed } : {}),
        },
      ];
    })
    .slice(-auditLimits.entries);
}
