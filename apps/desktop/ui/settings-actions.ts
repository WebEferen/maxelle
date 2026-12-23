import * as core from '@maxelle/core';
import type { RoutineSource } from '@maxelle/emotion';
import type { ActivityContext } from './activity.js';
import { followSources } from './proactive.js';
import { learnableSources } from './views/switches.js';

function refreshed(ctx: ActivityContext, message = '') {
  ctx.assistant.refresh(true);
  ctx.render();
  if (message) ctx.notice(message);
}

async function setSource(ctx: ActivityContext, source: RoutineSource, on: boolean) {
  await ctx.commit((state) => {
    const { routines } = core.assistantOf(state);
    const current = routines.enabled ? routines.sources : [];
    const sources = current.filter((entry) => entry !== source);
    if (on) sources.push(source);
    return followSources(core.setRoutineSources(state, sources.length > 0, sources), new Date());
  });
  refreshed(ctx);
}

export async function settingChange(key: string, on: boolean, ctx: ActivityContext) {
  const source = learnableSources.find(([id]) => 'source:' + id === key)?.[0];
  if (source) return setSource(ctx, source, on);
  if (key === 'suggestions') {
    await ctx.assistant.configureAttention(
      on ? { enabled: true } : { enabled: false, notifications: false },
    );
  } else if (key === 'suggestion-notifications') {
    if (on && (await ctx.requestNotifications?.()) !== 'granted') {
      throw new Error(
        'Notifications are unavailable or permission was denied. Check system settings.',
      );
    }
    await ctx.assistant.configureAttention({ notifications: on });
  } else if (key === 'cloud-memory') {
    await ctx.commit((state) => core.setConsent(state, { cloudMemory: on }));
  } else if (key === 'agent-memory') {
    await ctx.commit((state) => core.setConsent(state, { agentMemory: on }));
  } else if (key === 'open-items') {
    await ctx.commit((state) =>
      followSources(core.setConsent(state, { openItems: on }), new Date()),
    );
  } else if (key === 'control:browser') {
    await ctx.commit((state) => core.setConsent(state, { browserControl: on }));
  } else if (key === 'control:cloud') {
    await ctx.commit((state) => core.setConsent(state, { cloudControl: on }));
  } else if (key === 'control:computer') {
    await ctx.commit((state) => core.setConsent(state, { computerControl: on }));
    if (on) await ctx.allowControl?.();
  } else return;
  refreshed(ctx);
}

export async function settingAction(action: string, id: string, ctx: ActivityContext) {
  if (action === 'assist-focus' || action === 'assist-focus-end') {
    const focusUntil =
      action === 'assist-focus' ? new Date(Date.now() + 3_600_000).toISOString() : '';
    await ctx.assistant.configureAttention({ focusUntil });
    return refreshed(ctx);
  }
  const answer = core
    .assistantOf(ctx.getState())
    .routines.answers.find((entry) => entry.routineId === id);
  if (!answer) return;
  if (action === 'assist-revoke') {
    await ctx.assistant.answer(id, answer.label, 'decline');
    refreshed(ctx, 'Revoked. Maxelle stops preparing for it.');
  } else if (action === 'assist-routine-forget') {
    // Forgetting goes through the routine's note, which may already be deleted.
    await ctx.assistant.answer(id, answer.label, 'decline');
    await ctx.assistant.forget('routine-' + id);
    refreshed(ctx, 'Forgotten.');
  }
}

export async function settingSubmit(form: HTMLFormElement, ctx: ActivityContext) {
  const data = new FormData(form);
  const get = (key: string) => String(data.get(key) ?? '').trim();
  if (form.id === 'assist-local-form') {
    const localModel = get('localModel').slice(0, 160);
    await ctx.commit((state) => core.patchAssistant(state, { localModel }));
    return refreshed(ctx, localModel ? 'Local model saved.' : 'Briefs will use rules.');
  }
  if (form.id === 'assist-quiet-form') {
    const quietStart = get('quietStart');
    const quietEnd = get('quietEnd');
    if (!quietStart !== !quietEnd) throw new Error('Set both times, or leave both empty.');
    await ctx.assistant.configureAttention({ quietStart, quietEnd });
    return refreshed(ctx, quietStart ? 'Quiet hours saved.' : 'Quiet hours off.');
  }
}
