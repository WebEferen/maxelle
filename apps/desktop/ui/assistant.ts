import * as engine from '@maxelle/emotion';
import {
  assistantOf,
  briefCandidates,
  logAction,
  newId,
  patchAssistant,
  removeMemory,
  saveBrief,
  saveMemory,
  type AssistantState,
  type Brief,
  type BriefCandidate,
  type BriefFact,
  type Workspace,
} from '@maxelle/core';
import {
  answerOffer,
  carryOut,
  followSources,
  forgetLearned,
  noteOffer,
  pinHelp,
  planOffer,
  prepared,
  type Offer,
  type Step,
} from './proactive.js';

export interface AssistantHost {
  current(): Workspace;
  commit(change: (state: Workspace) => Workspace): Promise<void>;
  /** Runs a model on this computer. Never route this to a cloud provider. */
  localReply?(
    model: string,
    messages: { role: 'system' | 'user'; content: string }[],
  ): Promise<string>;
  now?(): Date;
}
export interface AssistantView {
  routines: engine.Routine[];
  ask?: engine.RoutineDecision;
  offer?: Offer & { ready: string[] };
  status: string;
}

export function routineContext(state: Workspace, now: Date): engine.RoutineContext {
  const { routines, activity, attention } = assistantOf(state);
  const oldest = new Date(now.getTime() - 70 * 86_400_000).toISOString().slice(0, 10);
  const newest = new Date(now.getTime() + 15 * 86_400_000).toISOString().slice(0, 10);
  return {
    events: state.events
      .filter((event) => event.date >= oldest && event.date <= newest)
      .map(({ id, title, date, start, end }) => ({ id, title, date, start, end })),
    signals: activity,
    state: routines,
    focusUntil: attention.focusUntil,
    quietStart: attention.quietStart,
    quietEnd: attention.quietEnd,
  };
}
export function attentionSnapshot(state: Workspace): engine.ContextSnapshot {
  return {
    tasks: state.tasks.map(({ id, title, date, time, done, eventId }) => ({
      id,
      title,
      date,
      time,
      done,
      ...(eventId ? { eventId } : {}),
    })),
    events: state.events,
    receipts: (state.issueAutomation?.receipts ?? []).map(
      ({ taskId, sourceId, deliveryId, receivedAt, summary }) => ({
        taskId,
        sourceId,
        deliveryId,
        receivedAt,
        summary,
      }),
    ),
    attention: assistantOf(state).attention,
  };
}
const withRoutines = (state: Workspace, routines: engine.RoutineState) =>
  routines === assistantOf(state).routines ? state : patchAssistant(state, { routines });
const withAttention = (state: Workspace, next: engine.ContextSnapshot) =>
  next.attention && next.attention !== assistantOf(state).attention
    ? patchAssistant(state, { attention: next.attention as AssistantState['attention'] })
    : state;

export const routineNoteId = (routineId: string) => 'routine-' + routineId;

const generic =
  /(?<!\p{L})(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|weekly|daily|meeting|sync|call|poniedziałek|wtorek|środa|czwartek|piątek|spotkanie)(?!\p{L})/giu;

function rankFacts(state: Workspace, eventId: string, title: string, now: Date): BriefCandidate[] {
  const all = briefCandidates(state, eventId, now);
  const byKey = new Map(all.map((fact) => [fact.key, fact]));
  const rooms = new Map(state.rooms.map((room) => [room.id, room.title]));
  const query = title.replace(generic, ' ').trim() || title;
  const ranked = engine
    .selectRecall(
      query,
      all.map((fact) => ({
        key: fact.key,
        kind: fact.source.kind === 'task' ? ('task' as const) : ('memory' as const),
        text:
          (fact.source.kind === 'message' ? (rooms.get(fact.source.roomId) ?? '') + ' ' : '') +
          fact.text,
        profile: false,
        updatedAt: fact.updatedAt,
      })),
    )
    .flatMap((key) => byKey.get(key) ?? []);
  return [...new Set([...all.filter((fact) => fact.linked), ...ranked])].slice(0, 12);
}
function chooseByRules(facts: BriefCandidate[]): BriefCandidate[] {
  const limits = { agreed: 3, open: 3, next: 2 };
  return facts.filter((fact) => limits[fact.section]-- > 0);
}

/** Deleting a routine note also deletes the answer and the signals behind it. */
export function forgetNote(state: Workspace, noteId: string, now: Date): Workspace {
  const routineId = assistantOf(state).memory.find((note) => note.id === noteId)?.origin.ref;
  const next = removeMemory(state, noteId);
  if (!routineId) return next;
  const assistant = assistantOf(next);
  const evidence = new Set(
    engine
      .detectRoutines(routineContext(state, now), now)
      .find((routine) => routine.id === routineId)?.evidence,
  );
  return patchAssistant(next, {
    routines: engine.forgetRoutine(assistant.routines, routineId),
    briefs: assistant.briefs.filter((brief) => brief.routineId !== routineId),
    activity: assistant.activity.filter((record) => !evidence.has(record.id)),
  });
}

export class Assistant {
  view: AssistantView = { routines: [], status: 'Learning from routines is off.' };
  private running: Promise<void> | undefined;
  private readonly host: AssistantHost;

  constructor(host: AssistantHost) {
    this.host = host;
  }
  private now() {
    return this.host.now?.() ?? new Date();
  }

  /** Ticks do not overlap, so one meeting never gets two briefs in flight. */
  tick(foreground: boolean): Promise<void> {
    this.running ??= this.evaluate(foreground).finally(() => {
      this.running = undefined;
    });
    return this.running;
  }

  private async evaluate(foreground: boolean): Promise<void> {
    const now = this.now();
    await this.host.commit((state) => followSources(state, now));
    const decision = engine.decideRoutine(routineContext(this.host.current(), now), now, {
      foreground,
    });
    if (decision.action === 'prepare') await this.prepare(decision, now);
    if (decision.action === 'ask') await this.ask(decision, now);
    this.refresh(foreground);
  }

  refresh(foreground: boolean): void {
    const now = this.now();
    const state = this.host.current();
    const context = routineContext(state, now);
    const decision = engine.decideRoutine(context, now, { foreground });
    const offer = this.plan(now, { foreground: true });
    this.view = {
      routines: engine.detectRoutines(context, now),
      status: decision.reason,
      ...(decision.action === 'ask' ? { ask: decision } : {}),
      ...(offer ? { offer: { ...offer, ready: prepared(state, offer) } } : {}),
    };
  }

  /** Meetings that already have a question or a brief get no second card. */
  private plan(now: Date, available: engine.Availability): Offer | undefined {
    const state = this.host.current();
    const { ask } = this.asking(now, available.foreground);
    const covered = new Set([
      ...(ask ? [ask] : []),
      ...this.currentBriefs(now).map((brief) => brief.eventId),
    ]);
    const snapshot = attentionSnapshot(state);
    const tasks = snapshot.tasks.filter((task) => !task.eventId || !covered.has(task.eventId));
    return planOffer({ ...snapshot, tasks }, state, now, available);
  }
  private asking(now: Date, foreground: boolean) {
    const context = routineContext(this.host.current(), now);
    const decision = engine.decideRoutine(context, now, { foreground });
    return { ask: decision.action === 'ask' ? decision.event?.id : undefined };
  }

  /** What may be shown as a system notification while the app is in the background. */
  notification(): Offer | undefined {
    const offer = this.plan(this.now(), { foreground: false, allowNotification: true });
    return offer?.channel === 'notification' ? offer : undefined;
  }

  currentBriefs(now = this.now()): Brief[] {
    const state = this.host.current();
    const { briefs } = assistantOf(state);
    if (!briefs.length) return [];
    const context = routineContext(state, now);
    return briefs.filter(
      (brief) =>
        brief.startsAt > now.toISOString() &&
        engine.isRoutineBriefCurrent(context, brief.routineId, brief.eventId, now),
    );
  }

  private async ask(decision: engine.RoutineDecision, now: Date): Promise<void> {
    const { routine } = decision;
    if (!routine) return;
    await this.host.commit((state) => {
      const next = withRoutines(
        state,
        engine.recordRoutineAsk(routineContext(state, now), decision, now),
      );
      if (next === state) return state;
      const noted = saveMemory(
        next,
        {
          id: routineNoteId(routine.id),
          scope: { kind: 'user' },
          text: `Usually prepares before “${routine.title.slice(0, 400)}”.`,
          status: 'inferred',
          origin: {
            kind: 'routine',
            label: `Seen before ${routine.seen} of the last ${routine.occurrences} meetings`,
            ref: routine.id,
          },
        },
        now,
      );
      return logAction(noted, {
        id: newId(),
        kind: 'asked',
        title: `Asked about preparing for ${routine.title}`.slice(0, 600),
        reason: decision.reason,
        data: routine.steps.slice(0, 8).map((step) => `${step.title} (${step.times} times)`),
        at: now.toISOString(),
      });
    });
  }

  private async prepare(decision: engine.RoutineDecision, now: Date): Promise<void> {
    const { routine, event } = decision;
    if (!routine || !event) return;
    const state = this.host.current();
    const ranked = rankFacts(state, event.id, event.title, now);
    if (!ranked.length) return;
    let chosen = chooseByRules(ranked);
    let method: Brief['method'] = 'rules';
    const model = assistantOf(state).localModel;
    if (model && this.host.localReply) {
      const facts = ranked.map(({ key, text }) => ({ id: key, text }));
      try {
        const reply = await this.host.localReply(
          model,
          engine.prepareBriefSelection(event.title.slice(0, 500), facts),
        );
        const ids = engine.decodeBriefSelection(facts, reply);
        if (ids.length) {
          chosen = ranked.filter((fact) => ids.includes(fact.key));
          method = 'local-model';
        }
      } catch {
        // The rules above need no model, so an unavailable one only changes ranking.
      }
    }
    const finished = this.now();
    await this.host.commit((latest) => {
      const live = new Map(
        briefCandidates(latest, event.id, finished).map((fact) => [fact.key, fact]),
      );
      const facts = chosen
        .filter((fact) => live.get(fact.key)?.text === fact.text)
        .map(({ section, text, source }): BriefFact => ({ section, text, source }));
      if (!facts.length) return latest;
      const context = routineContext(latest, finished);
      const routines = engine.recordRoutineBrief(context, decision, finished);
      const record = routines.prepared.find(
        (entry) => entry.routineId === routine.id && entry.eventId === event.id,
      );
      if (routines === context.state || !record) return latest;
      const brief: Brief = {
        id: newId(),
        routineId: routine.id,
        eventId: event.id,
        title: event.title,
        startsAt: record.startsAt,
        createdAt: finished.toISOString(),
        reason: decision.reason,
        method,
        facts,
      };
      return logAction(saveBrief(withRoutines(latest, routines), brief), {
        id: newId(),
        kind: 'prepared',
        title: `Prepared a private brief for ${event.title}`.slice(0, 600),
        reason: decision.reason,
        data: facts.map((fact) => fact.text),
        at: finished.toISOString(),
      });
    });
  }

  answer(routineId: string, label: string, answer: 'allow' | 'decline'): Promise<void> {
    const now = this.now();
    return this.host.commit((state) => {
      const assistant = assistantOf(state);
      const next = patchAssistant(state, {
        routines: engine.answerRoutine(assistant.routines, routineId, label, answer, now),
        briefs:
          answer === 'allow'
            ? assistant.briefs
            : assistant.briefs.filter((brief) => brief.routineId !== routineId),
      });
      return saveMemory(
        next,
        {
          id: routineNoteId(routineId),
          scope: { kind: 'user' },
          text:
            answer === 'allow'
              ? `Wants a private brief before “${label.slice(0, 400)}”.`
              : `Does not want briefs before “${label.slice(0, 400)}”.`,
          status: 'confirmed',
          origin: { kind: 'answer', label: 'Your answer to a question', ref: routineId },
        },
        now,
      );
    });
  }

  forget(noteId: string): Promise<void> {
    const now = this.now();
    return this.host.commit((state) => forgetNote(state, noteId, now));
  }

  openBrief(brief: Brief): Promise<void> {
    const now = this.now();
    return this.host.commit((state) =>
      withRoutines(
        state,
        engine.openRoutineBrief(assistantOf(state).routines, brief.routineId, brief.eventId, now),
      ),
    );
  }
  rateBrief(
    brief: Brief,
    feedback: { useful?: boolean; timing?: engine.RoutineTiming },
  ): Promise<void> {
    const now = this.now();
    return this.host.commit((state) =>
      withRoutines(
        state,
        engine.rateRoutine(
          assistantOf(state).routines,
          brief.routineId,
          brief.eventId,
          feedback,
          now,
        ),
      ),
    );
  }

  configureAttention(patch: Partial<engine.AttentionPreferences>): Promise<void> {
    return this.host.commit((state) =>
      withAttention(state, engine.configureAttention(attentionSnapshot(state), patch)),
    );
  }
  /** Call after the card or notification actually reached the user. */
  offerShown(offer: Offer): Promise<void> {
    const now = this.now();
    return this.host.commit((state) => noteOffer(attentionSnapshot(state), state, offer, now));
  }
  answerOffer(offer: Offer, response: 'dismissed' | 'later'): Promise<void> {
    const now = this.now();
    return this.host.commit((state) =>
      answerOffer(attentionSnapshot(state), state, offer, response, now),
    );
  }
  /** The person's click on "Do it". Without it nothing that changes their data happens. */
  async doOffer(offer: Offer, part: engine.Proposal, approved: boolean): Promise<Step> {
    const now = this.now();
    let step: Step | undefined;
    await this.host.commit((state) => {
      const done = carryOut(state, offer, part, approved, now);
      step = done.step;
      return answerOffer(attentionSnapshot(done.state), done.state, offer, 'accepted', now);
    });
    return step!;
  }
  pinHelp(kind: engine.HelpKind, level: engine.Level | null): Promise<void> {
    const now = this.now();
    return this.host.commit((state) => pinHelp(state, kind, level, now));
  }
  forgetLearned(target: engine.ForgetTarget): Promise<void> {
    const now = this.now();
    return this.host.commit((state) => forgetLearned(state, target, now));
  }
}
