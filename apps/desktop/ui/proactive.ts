import { otherAssistant } from '@maxelle/providers/catalog';
import * as engine from '@maxelle/emotion';
import {
  addEvent,
  assistantOf,
  briefExcerpt,
  logAction,
  modelFor,
  mutedKeys,
  mutedNow,
  newId,
  proactiveOf,
  updateTask,
  type ModelChoice,
  type Proactive,
  type Workspace,
} from '@maxelle/core';
import { dateKey, shiftDay } from './view-helpers.js';

export interface Offer {
  proposal: engine.Proposal;
  channel: 'card' | 'notification';
  load: engine.Load;
}

/** The engine builds new objects and knows nothing about what was muted. */
const keep = (before: Proactive, next: engine.ProactiveState): Proactive =>
  next === before ? before : { ...next, muted: before.muted };
const patch = (state: Workspace, next: Proactive): Workspace =>
  next === state.proactive ? state : { ...state, proactive: next };

export function mergeProactive(a: Proactive, b: Proactive): Proactive {
  const muted = new Map([...a.muted, ...b.muted].map((entry) => [entry.key, entry]));
  return { ...engine.mergeProactiveState(a, b), muted: [...muted.values()].slice(-200) };
}

/** Which "Learn from" switch covers each kind of signal. Conversations have a consent of their own. */
const coveredBy = { completions: 'tasks', connectors: 'connectors' } as const;
const sources = ['conversations', 'completions', 'connectors'] as const;
const consentOf = (state: Proactive, source: engine.Source) =>
  state.consents.find((entry) => entry.source === source && entry.on);

function learnedSignals(workspace: Workspace, state: Proactive): engine.SignalInput[] {
  const tasks = new Map(workspace.tasks.map((task) => [task.id, task]));
  const known = new Set([
    ...state.signals.map((signal) => signal.id),
    ...state.forgotten.filter((entry) => entry.scope === 'record').map((entry) => entry.key),
  ]);
  return assistantOf(workspace).activity.flatMap((record): engine.SignalInput[] => {
    const source =
      record.source === 'connectors'
        ? 'connectors'
        : record.source === 'tasks' && record.id.endsWith('.done')
          ? 'completions'
          : undefined;
    if (!source) return [];
    const taskId = record.id.replace(/\.(?:new|done)$/, '');
    const id = source + ':' + taskId;
    const since = consentOf(state, source)?.at;
    if (!since || record.at < since || known.has(id)) return [];
    // A task made from a message settles what was still open about that message.
    const ref = tasks.get(taskId)?.source?.messageId ?? taskId;
    return [{ id, at: record.at, source, ref }];
  });
}

/** Makes the engine's sources match the switches on this device. Returns the input when they do. */
export function followSources(workspace: Workspace, now: Date): Workspace {
  const { routines, consents } = assistantOf(workspace);
  const before = proactiveOf(workspace);
  let state = before;
  for (const source of sources) {
    const on =
      source === 'conversations'
        ? consents.openItems === true
        : routines.enabled && routines.sources.includes(coveredBy[source]);
    if (on !== Boolean(consentOf(state, source)))
      state = keep(state, engine.setSource(state, source, on, now));
  }
  const inputs = learnedSignals(workspace, state).slice(-200);
  if (inputs.length) state = keep(state, engine.recordSignals(state, inputs, now));
  const messages = new Set(
    workspace.rooms.flatMap((room) => room.messages.map((message) => message.id)),
  );
  for (const loop of state.loops)
    if (loop.source === 'conversations' && !messages.has(loop.ref))
      state = keep(state, engine.forget(state, { record: loop.id }, now));
  return state === before ? workspace : patch(workspace, state);
}

const never = new Date(0).toISOString();
/** An answer old enough to teach nothing, so the engine only passes over that one offer. */
const passOver = ({ id, kind }: engine.Proposal) => ({
  id,
  kind,
  at: never,
  day: never.slice(0, 10),
  context: { part: 'night' as const, weekend: false, place: '', busy: false },
  channel: 'card' as const,
  response: 'dismissed' as const,
  respondedAt: never,
});

export function planOffer(
  snapshot: engine.ContextSnapshot,
  workspace: Workspace,
  now: Date,
  available: engine.Availability,
): Offer | undefined {
  if (!snapshot.attention?.enabled) return;
  const stored = proactiveOf(workspace);
  const muted = mutedNow(stored);
  const isMuted = (item: engine.Proposal) =>
    mutedKeys(item.kind, item.subjects).some((key) => muted.has(key));
  const turnedDown = assistantOf(workspace).attention.history.filter(
    (entry) => entry.response === 'dismiss',
  );
  let proactive: Proactive = {
    ...stored,
    loops: stored.loops.filter(
      (loop) => !muted.has('reply:' + loop.id) && !muted.has('loop:' + loop.id),
    ),
  };
  for (let tries = 0; tries < 12; tries++) {
    const { next, channel, load } = engine.planHelp({ ...snapshot, proactive }, now, available);
    if (!next || channel === 'silence') return;
    const passed = (next.items ?? [next]).filter(
      (item) => isMuted(item) || turnedDown.some((entry) => item.id.endsWith(':' + entry.id)),
    );
    if (!passed.length) return { proposal: next, channel, load };
    const ids = new Set(passed.map((item) => item.id));
    proactive = {
      ...proactive,
      outcomes: [...proactive.outcomes.filter((o) => !ids.has(o.id)), ...passed.map(passOver)],
    };
  }
  return;
}

export function noteOffer(
  snapshot: engine.ContextSnapshot,
  workspace: Workspace,
  offer: Offer,
  now: Date,
): Workspace {
  const state = proactiveOf(workspace);
  const next = engine.recordOffer(
    { ...snapshot, proactive: state },
    offer.proposal,
    now,
    offer.channel,
  );
  return next === state ? workspace : patch(workspace, keep(state, next));
}

export function answerOffer(
  snapshot: engine.ContextSnapshot,
  workspace: Workspace,
  offer: Offer,
  response: 'accepted' | 'dismissed' | 'later',
  now: Date,
): Workspace {
  // A click can arrive before the record that the card was shown.
  const shown = noteOffer(snapshot, workspace, offer, now);
  const before = proactiveOf(shown);
  let state = keep(before, engine.respondToOffer(before, offer.proposal.id, response, now));
  if (response === 'dismissed') {
    const parts = offer.proposal.items ?? [offer.proposal];
    const at = now.toISOString();
    const keys = parts.flatMap((part) => mutedKeys(part.kind, part.subjects));
    for (const part of parts)
      for (const subject of part.subjects)
        state = keep(state, engine.dismissLoop(state, subject, now));
    state = {
      ...state,
      muted: [
        ...state.muted.filter((entry) => !keys.includes(entry.key)),
        ...keys.map((key) => ({ key, at })),
      ].slice(-200),
    };
  }
  return patch(shown, state);
}

export function pinHelp(
  workspace: Workspace,
  kind: engine.HelpKind,
  level: engine.Level | null,
  now: Date,
): Workspace {
  const state = proactiveOf(workspace);
  return patch(workspace, keep(state, engine.pinLevel(state, kind, level, now)));
}

export function forgetLearned(
  workspace: Workspace,
  target: engine.ForgetTarget,
  now: Date,
): Workspace {
  const state = proactiveOf(workspace);
  return patch(workspace, keep(state, engine.forget(state, target, now)));
}

export const learnedOf = (workspace: Workspace, now: Date): engine.Learned =>
  engine.describeLearned(proactiveOf(workspace), now);

const effects: Record<engine.ActionKind, 'read' | 'draft' | 'change'> = {
  'prepare-brief': 'read',
  'review-task': 'read',
  'draft-reply': 'draft',
  'close-loop': 'read',
  'remind-at-place': 'read',
  'move-task': 'change',
  'lighten-day': 'change',
  'protect-time': 'change',
  'create-automation': 'change',
  'review-digest': 'read',
};

/** The request "Do it" sends. It is not the person's own unfinished business. */
const draftRequest = /^Draft a (?:reply|follow-up) for me: /;

/** What the screen does after the workspace part of a step is done. */
export type Step =
  | { open: 'task' | 'event'; id: string }
  | { open: 'room'; id: string; messageId: string }
  | { draft: string; text: string }
  | { done: string };

export const clockOf = (minutes: number) =>
  String(Math.floor(minutes / 60) % 24).padStart(2, '0') +
  ':' +
  String(minutes % 60).padStart(2, '0');

export function sourceMessage(workspace: Workspace, loopId: string) {
  const loop = proactiveOf(workspace).loops.find((entry) => entry.id === loopId);
  for (const room of workspace.rooms) {
    const message = room.messages.find((entry) => entry.id === loop?.ref);
    if (loop && message) return { loop, room, message };
  }
  return;
}

/** What is already there for the person, gathered on this computer and changing nothing. */
export function prepared(workspace: Workspace, offer: Offer): string[] {
  const { proposal, load } = offer;
  if (!proposal.quiet || !engine.mayPerform(proposal.quiet, false)) return [];
  const [subject = ''] = proposal.subjects;
  if (proposal.action === 'move-task' || proposal.action === 'lighten-day') {
    const task = workspace.tasks.find((entry) => entry.id === subject);
    return task ? [`${task.title}: from today to tomorrow`] : [];
  }
  if (proposal.action === 'protect-time') {
    const gap = load.gaps[0];
    return gap ? [`Today, ${clockOf(gap.from)} to ${clockOf(gap.from + 60)}`] : [];
  }
  if (proposal.action === 'draft-reply' || proposal.action === 'close-loop') {
    const found = sourceMessage(workspace, subject);
    return found ? [`You wrote: “${briefExcerpt(found.message.text)}”`] : [];
  }
  if (proposal.action === 'prepare-brief')
    return workspace.tasks
      .filter((task) => !task.done && task.eventId === subject)
      .slice(0, 3)
      .map((task) => 'Open: ' + briefExcerpt(task.title));
  return [];
}

/** The only door to anything that acts. A change without the person's click is refused. */
export function carryOut(
  workspace: Workspace,
  offer: Offer,
  part: engine.Proposal,
  approved: boolean,
  now: Date,
): { state: Workspace; step: Step } {
  const effect = effects[part.action];
  if (!engine.mayPerform(effect, approved)) throw new Error('This needs your click first.');
  const [subject = ''] = part.subjects;
  const gone = () => new Error('This is no longer there.');
  const logged = (state: Workspace, title: string) =>
    logAction(state, {
      id: newId(),
      kind: 'moved',
      title: title.slice(0, 600),
      reason: part.why.what.slice(0, 1000),
      data: [],
      at: now.toISOString(),
    });
  switch (part.action) {
    case 'move-task':
    case 'lighten-day': {
      const task = workspace.tasks.find((entry) => entry.id === subject);
      if (!task || task.done) throw gone();
      const date = shiftDay(dateKey(now), 1);
      const moved = updateTask(workspace, task.id, { date });
      return {
        state: logged(moved, `Moved ${task.title} to tomorrow`),
        step: { done: 'Moved to tomorrow.' },
      };
    }
    case 'protect-time': {
      const gap = offer.load.gaps[0];
      if (!gap) throw gone();
      const [start, end] = [clockOf(gap.from), clockOf(gap.from + 60)];
      const event = { id: newId(), title: 'Focus time', date: dateKey(now), start, end };
      return {
        state: logged(addEvent(workspace, event), `Kept ${start} to ${end} free`),
        step: { done: `Kept ${start} to ${end} free in your calendar.` },
      };
    }
    case 'prepare-brief':
      return { state: workspace, step: { open: 'event', id: subject } };
    case 'review-task':
      return { state: workspace, step: { open: 'task', id: subject } };
    case 'draft-reply':
    case 'close-loop': {
      const found = sourceMessage(workspace, subject);
      if (!found) throw gone();
      const { loop, room, message } = found;
      return {
        state: workspace,
        step:
          part.action === 'draft-reply'
            ? {
                draft: room.id,
                text: `Draft a ${loop.kind === 'waiting' ? 'follow-up' : 'reply'} for me: ${loop.title}`,
              }
            : { open: 'room', id: room.id, messageId: message.id },
      };
    }
    default:
      throw gone();
  }
}

const unfence = (reply: string) =>
  reply
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '');

export interface ReaderHost {
  current(): Workspace;
  commit(change: (state: Workspace) => Workspace): Promise<void>;
  reply(
    choice: ModelChoice,
    messages: { role: 'system' | 'user'; content: string }[],
  ): Promise<string>;
  now?(): Date;
}

/** Looks for unfinished business in conversations, after replies and never in their way. */
export class LoopReader {
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly read = new Map<string, string>();
  private readonly host: ReaderHost;
  private readonly wait: number;

  constructor(host: ReaderHost, wait = 30_000) {
    this.host = host;
    this.wait = wait;
  }

  soon(roomId: string): void {
    clearTimeout(this.timers.get(roomId));
    this.timers.set(
      roomId,
      setTimeout(() => {
        this.timers.delete(roomId);
        this.run(roomId).catch((error: unknown) => console.warn('Open items:', error));
      }, this.wait),
    );
  }

  private consent(state: Workspace): string | undefined {
    const { attention, consents } = assistantOf(state);
    if (!attention.enabled || !consents.openItems) return;
    return consentOf(proactiveOf(state), 'conversations')?.at;
  }

  async run(roomId: string): Promise<void> {
    const state = this.host.current();
    const since = this.consent(state);
    const room = state.rooms.find((entry) => entry.id === roomId);
    if (!since || !room) return;
    const after = this.read.get(roomId) ?? since;
    const fresh = room.messages
      .filter(
        (message) =>
          message.role === 'user' &&
          !message.automated &&
          message.text.trim() &&
          !draftRequest.test(message.text) &&
          message.createdAt > after,
      )
      .slice(-12);
    // A model that already answers here sees nothing new. One on this computer comes first.
    const choices = room.messages
      .flatMap((message) =>
        message.role === 'assistant' ? [modelFor(state, message.agentId)] : [],
      )
      .filter((entry) => !otherAssistant(entry.provider))
      .reverse();
    const choice = choices.find((entry) => entry.provider === 'ollama') ?? choices[0];
    if (!fresh.length || !choice) return;
    const items = fresh.map((message) => ({
      id: message.id,
      text: message.text.trim().slice(0, 500),
      from: 'user' as const,
      day: dateKey(new Date(message.createdAt)),
    }));
    this.read.set(roomId, fresh.at(-1)!.createdAt);
    const found = engine.decodeLoopReply(
      items,
      unfence(await this.host.reply(choice, engine.prepareLoopRequest(items))),
    );
    if (!found.length) return;
    await this.host.commit((latest) => {
      if (this.consent(latest) !== since) return latest;
      const live = new Set(
        latest.rooms.find((entry) => entry.id === roomId)?.messages.map((message) => message.id),
      );
      const before = proactiveOf(latest);
      const next = engine.addLoops(
        before,
        found.filter((entry) => live.has(entry.ref)),
        'conversations',
        this.host.now?.() ?? new Date(),
      );
      return next === before ? latest : patch(latest, keep(before, next));
    });
  }
}
