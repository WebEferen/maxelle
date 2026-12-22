import type { Effort, Room, Workspace } from '@maxelle/core';
import { button, escapeText as e, field, select } from '@maxelle/design-system';
import {
  accountLimits,
  accountStatuses,
  listModels,
  native,
  type AccountLimits,
  type AccountStatuses,
  type ModelOption,
} from '@maxelle/desktop-platform';
import { pickModel, type ModelList } from './accounts.js';
import { effortNames, nameOf } from './model-line.js';
import { limitsView } from './views/limits.js';
import { contextUsage, type ContextUsage } from './conversation-context.js';

/** Dots that grow to the right. The bright copy is cut at the chosen level. */
function effortDots(): string {
  const columns = 40;
  const rows = 5;
  let dots = '';
  for (let x = 0; x < columns; x++)
    for (let y = 0; y < rows; y++) {
      const size = 0.7 + 3 * (x / (columns - 1)) ** 1.25;
      const shift = y % 2 ? 4.5 : 0;
      dots += `<circle cx="${x * 9 + 4 + shift}" cy="${y * 8 + 5}" r="${size.toFixed(2)}"/>`;
    }
  const layer = (name: string) =>
    `<svg class="${name}" viewBox="0 0 364 42" preserveAspectRatio="none" aria-hidden="true">${dots}</svg>`;
  return layer('effort-base') + layer('effort-lit');
}

function effortControl(model: ModelOption | undefined, current: Effort | ''): string {
  if (!model?.efforts.length)
    return '<p class="hint">This model has no effort setting. It decides on its own.</p>';
  const levels: (Effort | '')[] = ['', ...model.efforts];
  const at = Math.max(0, levels.indexOf(current));
  return (
    `<div class="effort" style="--at:${at / (levels.length - 1)}">${effortDots()}` +
    `<input type="range" id="effort" min="0" max="${levels.length - 1}" step="1" value="${at}" data-levels="${levels.join(',')}" aria-labelledby="effort-title" aria-valuetext="${effortNames[levels[at]]}"></div>` +
    '<p class="effort-ends" aria-hidden="true"><span>Quick</span><span>Thorough</span></p>'
  );
}

const count = (value: number) => value.toLocaleString('en-US');
const cells = 160;

/** Each dot is the same share of what one message may carry. */
export function contextView(usage: ContextUsage): string {
  const parts = [
    ['base', 'Instructions and profile', usage.base],
    ['notes', usage.notes === 1 ? '1 note' : usage.notes + ' notes', usage.noteSize],
    [
      'talk',
      usage.total
        ? usage.sent === usage.total
          ? `${usage.total} ${usage.total === 1 ? 'message' : 'messages'}`
          : `Last ${usage.sent} of ${usage.total} messages`
        : 'No messages yet',
      usage.messages,
    ],
  ] as const;
  const limit = usage.base + usage.noteSize + usage.limit;
  let dots = '';
  let used = 0;
  let filled = 0;
  for (const [kind, , size] of parts) {
    used += size;
    const end = size ? Math.max(filled + 1, Math.round((used / limit) * cells)) : filled;
    dots += `<i class="${kind}"></i>`.repeat(end - filled);
    filled = end;
  }
  dots += '<i></i>'.repeat(Math.max(0, cells - filled));
  return (
    `<div class="context-dots" aria-hidden="true">${dots}</div><ul class="context-parts">` +
    parts
      .map(
        ([kind, label, size]) =>
          `<li class="${kind}"><i aria-hidden="true"></i><span>${e(label)}</span><small>${count(size)}</small></li>`,
      )
      .join('') +
    `</ul><p class="hint">${count(used)} of ${count(limit)} characters. When it fills up, the oldest messages stay in the conversation but are no longer sent.</p>`
  );
}

export interface ModelPanelContext {
  getState(): Workspace;
  room(): { room: Room | undefined; agentId: string };
  hasKey(): boolean;
  modal(title: string, body: string): void;
  save(patch: { provider?: string; model?: string; effort?: Effort | undefined }): Promise<void>;
}

const providers = ['codex-sdk', 'claude-sdk', 'openai', 'ollama'] as const;

export function createModelPanel(ctx: ModelPanelContext) {
  const lists = new Map<string, ModelList>();
  /** The model each provider had when it was last left. */
  const last = new Map<string, string>();
  let statuses: AccountStatuses | undefined;
  let limits: AccountLimits | undefined;
  let provider = '';
  const root = () => document.getElementById('model-panel');

  function reason(id: string): string {
    if (!native) return 'Models are available in the desktop app.';
    if (id === 'openai' && !ctx.hasKey()) return 'Add an OpenAI API key first.';
    if (id !== 'codex-sdk' && id !== 'claude-sdk') return '';
    if (statuses && statuses[id].state !== 'signed-in')
      return `You are not signed in to ${nameOf(id)}.`;
    return '';
  }

  function modelPart(): string {
    const { settings } = ctx.getState();
    const why = reason(provider);
    if (why)
      return `<p class="hint">${e(why)}</p>${native ? button({ label: 'Open Settings', attrs: { 'data-action': 'go', 'data-id': 'settings' } }) : ''}`;
    const list = lists.get(provider);
    if (!list || list.state === 'loading')
      return '<p class="hint" role="status">Loading models…</p>';
    if (list.state === 'failed')
      return `<p class="hint" role="alert">Could not load models: ${e(list.error)}</p>${button({ label: 'Retry', attrs: { 'data-action': 'panel-retry', 'data-id': provider } })}`;
    const own = provider === settings.provider;
    const options = list.models.map((model) => ({ value: model.id, label: model.name }));
    if (own && !options.some((option) => option.value === settings.model))
      options.unshift({ value: settings.model, label: settings.model });
    if (!own) options.unshift({ value: '', label: 'Choose a model' });
    return field(
      'Model',
      select({ options, value: own ? settings.model : '', attrs: { id: 'panel-model' } }),
    );
  }

  function effortPart(): string {
    const { settings } = ctx.getState();
    if (provider !== settings.provider) return '';
    const list = lists.get(provider);
    if (list?.state !== 'ready') return '';
    return (
      `<section><div class="panel-title"><h3 id="effort-title">Effort</h3><output for="effort">${effortNames[settings.effort ?? '']}</output></div>` +
      effortControl(
        list.models.find((model) => model.id === settings.model),
        settings.effort ?? '',
      ) +
      '</section>'
    );
  }

  function limitPart(): string {
    if (!native || reason(provider)) return '';
    if (provider === 'codex-sdk') return limitsView(limits);
    return provider === 'ollama'
      ? ''
      : '<p class="hint">You pay for what you use, so there is no plan limit to show.</p>';
  }

  function draw() {
    const box = root();
    if (!box) return;
    for (const tab of box.querySelectorAll<HTMLElement>('[data-action="panel-provider"]'))
      tab.setAttribute('aria-pressed', String(tab.dataset.id === provider));
    // Moving the slider changes the page but must not replace the slider itself.
    const focused = document.activeElement?.id;
    const target = box.querySelector('.panel-model');
    if (target) target.innerHTML = modelPart() + effortPart() + limitPart();
    if (focused === 'effort' || focused === 'panel-model')
      document.getElementById(focused)?.focus();
  }

  async function load(id: string, again = false) {
    if (reason(id) || (!again && lists.has(id))) return draw();
    lists.set(id, { state: 'loading' });
    draw();
    try {
      lists.set(id, { state: 'ready', models: await listModels(id) });
    } catch (error) {
      lists.set(id, {
        state: 'failed',
        error: (error instanceof Error ? error.message : String(error)).slice(0, 200),
      });
    }
    draw();
  }

  async function open() {
    const state = ctx.getState();
    provider = state.settings.provider;
    const { room, agentId } = ctx.room();
    const agent = state.agents.find((item) => item.id === agentId) ?? state.agents[0];
    for (const [id, list] of lists) if (list.state !== 'ready') lists.delete(id);
    ctx.modal(
      'Model and context',
      `<div id="model-panel"><section><div class="segmented-control panel-providers" role="group" aria-label="Provider">${providers
        .map((id) =>
          button({
            label: nameOf(id),
            variant: 'ghost',
            attrs: {
              'data-action': 'panel-provider',
              'data-id': id,
              'aria-pressed': id === provider,
            },
          }),
        )
        .join(
          '',
        )}</div><div class="panel-model">${modelPart()}${effortPart()}${limitPart()}</div></section><section><div class="panel-title"><h3>What ${e(agent.name)} gets</h3></div>${contextView(contextUsage(state, room, agent))}</section></div>`,
    );
    if (!native) return;
    accountLimits()
      .catch(() => undefined)
      .then((value) => {
        limits = value;
        draw();
      });
    // Until this answers, an account counts as signed in and its list says otherwise.
    statuses = await accountStatuses().catch(() => statuses);
    await load(provider);
  }

  return {
    open,
    async action(name: string, id: string): Promise<void> {
      if (name === 'panel-open') return open();
      if (name === 'panel-retry') return load(id, true);
      if (name === 'panel-provider') {
        provider = id;
        draw();
        await load(id);
        const list = lists.get(id);
        // The tab reads as chosen, so messages must really go there.
        if (provider !== id || id === ctx.getState().settings.provider) return;
        if (reason(id) || list?.state !== 'ready' || !list.models.length) return;
        const { settings } = ctx.getState();
        last.set(settings.provider, settings.model);
        const model = last.get(id) ?? pickModel(list.models, '', false).value;
        await ctx.save({ provider: id, model });
        draw();
      }
    },
    /** While dragging: only the picture and the words follow. */
    slide(input: HTMLInputElement) {
      const levels = (input.dataset.levels ?? '').split(',') as (Effort | '')[];
      const at = Number(input.value);
      const label = effortNames[levels[at] ?? ''];
      input.parentElement?.style.setProperty('--at', String(at / (levels.length - 1)));
      input.setAttribute('aria-valuetext', label);
      const output = root()?.querySelector('output');
      if (output) output.textContent = label;
    },
    async changed(input: HTMLInputElement | HTMLSelectElement): Promise<void> {
      if (input.id === 'effort' && input instanceof HTMLInputElement) {
        const level = (input.dataset.levels ?? '').split(',')[Number(input.value)] as Effort | '';
        return ctx.save({ effort: level || undefined });
      }
      if (input.id !== 'panel-model' || !input.value) return;
      await ctx.save({ provider, model: input.value });
      draw();
    },
  };
}
