import * as core from '@maxelle/core';
import type { HelpKind, RoutineTiming } from '@maxelle/emotion';
import { learnedOf } from './proactive.js';
import { markDock } from './navigation.js';
import type { Brief, Workspace } from '@maxelle/core';
import type { Assistant } from './assistant.js';
import type { DialogContext, Page } from './types.js';
import { forYouItems, itemHeadline, newsKeys, type MovedMeeting } from './activity-model.js';
import { sectionAt } from './section-spy.js';
import { settingAction, settingSubmit } from './settings-actions.js';
import { activityPage, briefDialog } from './views/activity.js';
import { levelRows, mindPage, mindSlice, type MindFilter, type MindOptions } from './views/mind.js';
import { logFilters, logPage, logView, type LogFilter } from './views/log.js';
import {
  memoryFilters,
  memoryPage,
  noteDialog,
  parseScope,
  type MemoryFilter,
} from './views/memory.js';

export interface ActivityContext extends DialogContext {
  assistant: Assistant;
  getState(): Workspace;
  commit(reduce: (state: Workspace) => Workspace): Promise<void>;
  go(page: Page): void;
  openRoom(id: string, messageId?: string): void;
  /** Sends the person's request into a conversation. A prepared mail still waits for a click. */
  askForDraft(roomId: string, text: string): Promise<void>;
  editRecord(kind: 'task' | 'event', id: string): void;
  /** Asks the system to let agents work in other apps. */
  allowControl?(): Promise<void>;
  requestNotifications?(): Promise<string>;
}

const expanded = new Set<string>();
let filter: MemoryFilter = 'all';
let logFilter: LogFilter = 'all';
let logShown = logPage;
let movedMeetings: MovedMeeting[] = [];
const mind: MindOptions = { filter: 'all', selected: '', from: 'activity' };
let mindMap: core.MindMap = { nodes: [], links: [] };

export function activityView(state: Workspace, assistant: Assistant, now = new Date()): string {
  return activityPage(state, assistant, {
    now,
    open: expanded,
    moved: movedMeetings,
  });
}
export const auditView = (state: Workspace) => logView(state, logFilter, logShown);
export const memoryView = (state: Workspace) => memoryPage(state, filter);
export function mindView(state: Workspace, assistant: Assistant): string {
  const now = new Date();
  mindMap = core.mindOf(state, { routines: assistant.view.routines }, now);
  if (!mindSlice(mindMap, mind.filter, mind.selected).chosen) mind.selected = '';
  return mindPage(mindMap, mind, levelRows(state, learnedOf(state, now)));
}
export function mindShown() {
  const { points, links } = mindSlice(mindMap, mind.filter, mind.selected);
  return { nodes: points, links, selected: mind.selected };
}

const find = (selector: string) => globalThis.document?.querySelector<HTMLElement>(selector);
const escape = (value: string) => value.replace(/["\\]/g, '\\$&');

/** After an item is answered, focus lands on the next one instead of the top of the page. */
function focusAfter(ctx: ActivityContext, index: number) {
  ctx.assistant.refresh(true);
  ctx.render();
  const items = globalThis.document?.querySelectorAll<HTMLElement>('.for-item');
  const next = items?.[Math.min(index, items.length - 1)];
  const target =
    next?.querySelector<HTMLElement>('.for-actions button') ??
    find('#for-you, #home-compose textarea');
  target?.focus({ preventScroll: true });
}
const indexOfItem = (key: string) =>
  Array.from(globalThis.document?.querySelectorAll<HTMLElement>('.for-item') ?? []).findIndex(
    (item) => item.dataset.key === key,
  );

function briefById(ctx: ActivityContext, id: string): Brief {
  const brief = core.assistantOf(ctx.getState()).briefs.find((entry) => entry.id === id);
  if (!brief) throw new Error('This brief is no longer available.');
  return brief;
}
function noteById(ctx: ActivityContext, id: string) {
  const note = core.assistantOf(ctx.getState()).memory.find((entry) => entry.id === id);
  if (!note) throw new Error('This note no longer exists.');
  return note;
}

function toggle(id: string) {
  const open = !expanded.delete(id);
  if (open) expanded.add(id);
  const button = find(`[data-action="assist-why"][data-id="${escape(id)}"]`);
  button?.setAttribute('aria-expanded', String(open));
  const body = button?.nextElementSibling;
  if (!(body instanceof HTMLElement)) return;
  body.hidden = !open;
  body.toggleAttribute('data-enter', open);
}

function openMessage(ctx: ActivityContext, id: string) {
  const [roomId = '', messageId = ''] = id.split('|');
  ctx.close();
  ctx.openRoom(roomId, messageId);
  const turn = find(`[data-action="extract-task"][data-id="${escape(messageId)}"]`)?.closest(
    'article',
  );
  if (!turn) return;
  turn.classList.add('source-turn');
  turn.scrollIntoView({ block: 'center' });
}

async function rate(ctx: ActivityContext, id: string, field: 'useful' | 'timing') {
  const [briefId = '', value = ''] = id.split('|');
  const brief = briefById(ctx, briefId);
  await ctx.assistant.rateBrief(
    brief,
    field === 'useful' ? { useful: value === 'yes' } : { timing: value as RoutineTiming },
  );
  const pressed = find(`[data-action="assist-${field}"][data-id="${escape(id)}"]`);
  for (const button of pressed?.parentElement?.querySelectorAll('button') ?? [])
    button.setAttribute('aria-pressed', String(button === pressed));
}

async function doOffer(ctx: ActivityContext, id: string) {
  const { offer } = ctx.assistant.view;
  const part = offer?.proposal.items?.find((item) => item.id === id) ?? offer?.proposal;
  if (!offer || part?.id !== id) return;
  const index = indexOfItem('offer:' + offer.proposal.id);
  const step = await ctx.assistant.doOffer(offer, part, true);
  focusAfter(ctx, index);
  if ('done' in step) ctx.notice(step.done);
  else if ('draft' in step) await ctx.askForDraft(step.draft, step.text);
  else if (step.open === 'room') openMessage(ctx, step.id + '|' + step.messageId);
  else ctx.editRecord(step.open, step.id);
}

async function approveClash(ctx: ActivityContext, id: string) {
  // Exactly what was on screen: the reducer refuses anything that no longer matches.
  const shown = JSON.parse(id) as { key: string; slot: core.Slot };
  const before = ctx.getState();
  const eventId = core.nextOverlap(before, new Date())?.event.id;
  try {
    await ctx.commit((state) => core.approveOverlap(state, shown, new Date()));
  } catch (error) {
    ctx.render();
    ctx.notice(
      error instanceof Error ? error.message : 'This meeting could not be moved.',
      undefined,
      'error',
    );
    return;
  }
  if (eventId)
    movedMeetings.push({
      key: shown.key,
      eventId,
      reminders: core.movedReminders(before, ctx.getState()),
    });
  ctx.assistant.refresh(true);
  ctx.render();
  find(`.for-item[data-key="${escape('clash:' + shown.key)}"] h3`)?.focus({ preventScroll: true });
}

export async function activityAction(action: string, id: string, ctx: ActivityContext) {
  switch (action) {
    case 'assist-why':
      toggle(id);
      break;
    case 'assist-clash-approve':
      await approveClash(ctx, id);
      break;
    case 'assist-clash-keep': {
      const index = indexOfItem('clash:' + id);
      await ctx.commit((state) => core.keepOverlap(state, id));
      focusAfter(ctx, index);
      ctx.notice('Both stay where they are.');
      break;
    }
    case 'assist-habit-no': {
      const index = indexOfItem('habit:' + id);
      await ctx.commit((state) => core.quietHabit(state, id));
      focusAfter(ctx, index);
      ctx.notice('Okay. I won’t suggest this again.');
      break;
    }
    case 'assist-yes':
    case 'assist-no': {
      const routine = ctx.assistant.view.ask?.routine;
      if (routine?.id !== id) return;
      const index = indexOfItem('ask:' + id);
      const allow = action === 'assist-yes';
      await ctx.assistant.answer(id, routine.title, allow ? 'allow' : 'decline');
      focusAfter(ctx, index);
      ctx.notice(
        allow
          ? 'I’ll have a private brief ready before it.'
          : 'Okay. I won’t ask about this again.',
      );
      break;
    }
    case 'assist-brief': {
      const brief = briefById(ctx, id);
      await ctx.assistant.openBrief(brief);
      ctx.assistant.refresh(true);
      ctx.render();
      ctx.modal(brief.title, briefDialog(ctx.getState(), brief));
      break;
    }
    case 'assist-useful':
      await rate(ctx, id, 'useful');
      break;
    case 'assist-timing':
      await rate(ctx, id, 'timing');
      break;
    case 'assist-offer-do':
      await doOffer(ctx, id);
      break;
    case 'assist-offer-later':
    case 'assist-offer-never': {
      const { offer } = ctx.assistant.view;
      if (offer?.proposal.id !== id) return;
      const index = indexOfItem('offer:' + id);
      const never = action === 'assist-offer-never';
      await ctx.assistant.answerOffer(offer, never ? 'dismissed' : 'later');
      focusAfter(ctx, index);
      ctx.notice(never ? 'Okay. I won’t ask about this again.' : 'Okay. Later.');
      break;
    }
    case 'assist-help-forget':
    case 'assist-loop-forget':
      await ctx.assistant.forgetLearned(
        action === 'assist-help-forget' ? { kind: id as HelpKind } : { record: id },
      );
      ctx.assistant.refresh(true);
      ctx.render();
      ctx.notice('Forgotten.');
      find('.mind-page h1')?.focus({ preventScroll: true });
      break;
    case 'assist-done': {
      const index = indexOfItem(
        find(`[data-action="assist-done"][data-id="${escape(id)}"]`)?.closest<HTMLElement>(
          '.for-item',
        )?.dataset.key ?? '',
      );
      await ctx.commit((state) =>
        state.tasks.some((task) => task.id === id)
          ? core.updateTask(state, id, { done: true })
          : state,
      );
      focusAfter(ctx, index);
      break;
    }
    case 'assist-remind-later':
    case 'assist-remind-dismiss': {
      const reminder = core.dueReminders(ctx.getState()).find((item) => item.id === id);
      if (!reminder) return;
      const index = indexOfItem('due:' + id);
      const later = new Date(Date.now() + 3_600_000).toISOString();
      await ctx.commit((state) => {
        if (action === 'assist-remind-dismiss') return core.markReminderDelivered(state, id);
        return reminder.kind === 'task'
          ? core.updateTask(state, reminder.recordId, { reminderAt: later })
          : core.updateEvent(state, reminder.recordId, { reminderAt: later });
      });
      focusAfter(ctx, index);
      break;
    }
    case 'assist-open-task':
      ctx.editRecord('task', id);
      break;
    case 'assist-open-event':
      ctx.editRecord('event', id);
      break;
    case 'assist-open-room':
      ctx.close();
      ctx.openRoom(id);
      break;
    case 'assist-open-message':
      openMessage(ctx, id);
      break;
    case 'assist-memory':
      filter = 'all';
      ctx.go('memory');
      find('.memory-page h1')?.setAttribute('tabindex', '-1');
      find('.memory-page h1')?.focus({ preventScroll: true });
      break;
    case 'assist-log':
      logFilter = 'all';
      logShown = logPage;
      ctx.go('log');
      find('.log-page h1')?.setAttribute('tabindex', '-1');
      find('.log-page h1')?.focus({ preventScroll: true });
      break;
    case 'assist-log-filter':
      logFilter = logFilters.find((entry) => entry === id) ?? 'all';
      logShown = logPage;
      ctx.render();
      break;
    case 'assist-log-more':
      logShown += logPage;
      ctx.render();
      break;
    case 'assist-log-clear':
      ctx.modal(
        'Clear the log?',
        '<p>This removes every record of what agents did on this computer. It cannot be undone.</p>' +
          '<div class="actions"><button type="button" class="jx-button jx-button--ghost act" data-action="close" data-id="">Cancel</button>' +
          '<button type="button" class="jx-button jx-button--primary act" data-action="assist-log-clear-confirm" data-id="">Clear</button></div>',
      );
      break;
    case 'assist-log-clear-confirm':
      await ctx.commit(core.clearAudit);
      ctx.close();
      ctx.render();
      find('[data-action="assist-back"]')?.focus();
      break;
    case 'assist-mind':
      mind.from = find('.memory-page') ? 'memory' : 'activity';
      mind.filter = 'all';
      mind.selected = '';
      ctx.go('mind');
      find('.mind-page h1')?.setAttribute('tabindex', '-1');
      find('.mind-page h1')?.focus({ preventScroll: true });
      break;
    case 'assist-mind-back':
      ctx.go(mind.from);
      find('[data-action="assist-mind"]')?.focus({ preventScroll: true });
      break;
    case 'assist-mind-filter':
      mind.filter = core.mindGroups.find((entry) => entry === id) ?? ('all' as MindFilter);
      ctx.render();
      break;
    case 'assist-mind-select':
      mind.selected = id;
      ctx.render();
      find('#mind-title')?.focus({ preventScroll: true });
      find('.mind-panel')?.scrollIntoView({ block: 'nearest' });
      break;
    case 'assist-mind-close': {
      const row = `.mind-item[data-id="${escape(mind.selected)}"]`;
      mind.selected = '';
      ctx.render();
      find(row)?.focus();
      break;
    }
    case 'assist-mind-delete-automation': {
      const item = ctx.getState().automations?.find((entry) => entry.id === id);
      if (!item) return;
      ctx.modal(
        'Delete this automation?',
        '<p class="note-preview"></p><p class="small muted">Its conversation stays.</p>' +
          '<div class="actions"><button type="button" class="jx-button jx-button--ghost act" data-action="close" data-id="">Cancel</button>' +
          '<button type="button" class="jx-button jx-button--primary act" data-action="automation-delete">Delete</button></div>',
      );
      const preview = find('.note-preview');
      if (preview) preview.textContent = item.title;
      find('dialog [data-action="automation-delete"]')?.setAttribute('data-id', id);
      break;
    }
    case 'assist-back': {
      const from = find('.log-page') ? 'assist-log' : 'assist-memory';
      ctx.go('activity');
      find(`[data-action="${from}"]`)?.focus({ preventScroll: true });
      break;
    }
    case 'assist-sources':
      ctx.go('settings');
      showSection('permissions');
      break;
    case 'assist-section':
      showSection(id);
      break;
    case 'assist-note-filter':
      filter = memoryFilters.find((entry) => entry === id) ?? 'all';
      ctx.render();
      break;
    case 'assist-note-add':
      ctx.modal('Add note', noteDialog(ctx.getState()));
      break;
    case 'assist-note-edit':
      ctx.modal('Edit note', noteDialog(ctx.getState(), noteById(ctx, id)));
      break;
    case 'assist-note-confirm': {
      const note = noteById(ctx, id);
      await ctx.commit((state) =>
        core.saveMemory(state, { id, text: note.text, scope: note.scope, status: 'confirmed' }),
      );
      ctx.render();
      find(`[data-action="assist-note-edit"][data-id="${escape(id)}"]`)?.focus();
      break;
    }
    case 'assist-note-delete': {
      const note = noteById(ctx, id);
      const learned = note.origin.kind === 'routine' || note.origin.kind === 'answer';
      ctx.modal(
        'Delete this note?',
        `<p class="note-preview"></p>` +
          (learned
            ? '<p class="small muted">Maxelle also forgets the routine behind it and what was recorded about it.</p>'
            : '') +
          '<div class="actions"><button type="button" class="jx-button jx-button--ghost act" data-action="close" data-id="">Cancel</button>' +
          '<button type="button" class="jx-button jx-button--primary act" data-action="assist-note-delete-confirm">Delete</button></div>',
      );
      const preview = find('.note-preview');
      if (preview) preview.textContent = note.text;
      find('[data-action="assist-note-delete-confirm"]')?.setAttribute('data-id', id);
      break;
    }
    case 'assist-note-delete-confirm':
      await ctx.assistant.forget(id);
      ctx.close();
      ctx.assistant.refresh(true);
      ctx.render();
      find('[data-action="assist-note-add"], .mind-page .mind-item')?.focus();
      break;
    default:
      await settingAction(action, id, ctx);
  }
}

export async function activitySubmit(form: HTMLFormElement, ctx: ActivityContext) {
  if (form.id !== 'assist-note-form') return settingSubmit(form, ctx);
  const data = new FormData(form);
  const id = form.dataset.id || core.newId();
  const text = String(data.get('note') ?? '');
  const scope = parseScope(String(data.get('scope') ?? ''));
  await ctx.commit((state) => core.saveMemory(state, { id, text, scope }));
  ctx.close();
  ctx.render();
  find(`[data-action="assist-note-edit"][data-id="${escape(id)}"]`)?.focus();
}

let openSection = '';
let settling = 0;
let settledAt = 0;
function markSection() {
  for (const link of globalThis.document.querySelectorAll<HTMLElement>('.set-nav button'))
    if (link.dataset.id === openSection) link.setAttribute('aria-current', 'true');
    else link.removeAttribute('aria-current');
}
/** The section that was asked for stays marked until the page has come to rest there. */
function settle() {
  clearTimeout(settling);
  settling = window.setTimeout(() => {
    settling = 0;
    settledAt = window.scrollY;
  }, 200);
}
export function settingsScrolled() {
  if (settling) return settle();
  const sections = [...document.querySelectorAll<HTMLElement>('.set-section[id^="set-"]')];
  // A redraw puts the page back where it was and also counts as scrolling.
  if (!sections.length || Math.abs(window.scrollY - settledAt) < 2) return;
  settledAt = -9;
  const { scrollHeight } = document.documentElement;
  const at = sectionAt(
    sections.map((section) => section.getBoundingClientRect().top),
    window.innerHeight,
    scrollHeight - window.innerHeight - window.scrollY,
  );
  const id = sections[at]!.id.slice(4);
  if (id === openSection) return;
  openSection = id;
  markSection();
}
export function showSection(id: string) {
  const section = find('#set-' + id);
  if (!section) return;
  openSection = id;
  markSection();
  settle();
  const calm = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  section.querySelector<HTMLElement>('h2')?.focus({ preventScroll: true });
  section.scrollIntoView({ block: 'start', behavior: calm ? 'auto' : 'smooth' });
}

const seenKey = 'maxelle.activity.seen';
const announced = new Set<string>();
const shownOffers = new Set<string>();
function readSeen(): string[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(seenKey) ?? '[]');
    return Array.isArray(value) ? value.filter((key) => typeof key === 'string') : [];
  } catch {
    return [];
  }
}

/**
 * Runs after every draw: dock dot, polite announcement of new items, and the record that an
 * offer actually reached the person on Home or the Activity page.
 */
export function activityRendered(ctx: ActivityContext, page: Page) {
  if (page !== 'activity') movedMeetings = [];
  // The markup always starts at the first section, so a redraw needs the mark back.
  if (page !== 'settings') openSection = '';
  else if (openSection) markSection();
  const state = ctx.getState();
  const items = forYouItems(state, ctx.assistant, new Date());
  const keys = newsKeys(items);
  const foreground = document.visibilityState === 'visible' && document.hasFocus();
  const seen = new Set(readSeen());
  if (page === 'activity' && foreground) {
    for (const key of keys) seen.add(key);
    try {
      localStorage.setItem(seenKey, JSON.stringify([...seen].slice(-100)));
    } catch {
      /* The dot then returns after a restart. */
    }
  }
  if (foreground && (page === 'activity' || page === 'home')) recordShown(ctx);
  const unseen = keys.some((key) => !seen.has(key));
  markDock('activity', unseen, unseen ? 'Activity, something new' : 'Activity');
  const fresh = items.filter((item) => keys.includes(item.key) && !announced.has(item.key));
  for (const item of fresh) announced.add(item.key);
  const region = document.getElementById('announce');
  if (region && fresh.length) region.textContent = fresh.map(itemHeadline).join('. ');
}

function recordShown(ctx: ActivityContext) {
  const { offer } = ctx.assistant.view;
  if (!offer) return;
  const { id } = offer.proposal;
  if (shownOffers.has(id)) return;
  if (!find(`.for-item[data-key="${escape('offer:' + id)}"]`)) return;
  shownOffers.add(id);
  ctx.assistant.offerShown({ ...offer, channel: 'card' }).catch((error: unknown) => {
    shownOffers.delete(id);
    console.warn('Offer:', error);
  });
}
