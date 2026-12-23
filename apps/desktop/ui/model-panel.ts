import type { Effort, ModelChoice, Room, Workspace } from '@maxelle/core';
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
import { otherAssistant } from '@maxelle/providers/catalog';
import { onlyYourWords } from './assistants.js';
import { pickModel, type ModelList } from './accounts.js';
import { effortNames, modelLine, nameOf } from './model-line.js';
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
  hasKey(provider: string): boolean;
  modal(title: string, body: string): void;
  /** Without a choice the agent goes back to the default. */
  save(agentId: string, choice?: ModelChoice): Promise<void>;
  saveDefaultEffort(effort: Effort | undefined): Promise<void>;
}
/** Whose model the open dialog changes: an agent's, or a form's before it is saved. */
interface Target {
  own(): ModelChoice | undefined;
  save(choice?: ModelChoice): Promise<void>;
  form: boolean;
}

const useDefault = 'default';
const providers = ['codex-sdk', 'claude-sdk', 'openai', 'gemini', 'ollama'] as const;

export function createModelPanel(ctx: ModelPanelContext) {
  const lists = new Map<string, ModelList>();
  /** The model each provider had when it was last left. */
  const last = new Map<string, string>();
  let statuses: AccountStatuses | undefined;
  let limits: AccountLimits | undefined;
  let provider = '';
  let target: Target = { own: () => undefined, save: async () => {}, form: false };
  let draft: ModelChoice | undefined;
  const root = () => document.getElementById('model-panel');

  function reason(id: string): string {
    if (!native) return 'Models are available in the desktop app.';
    if (id === 'openai' && !ctx.hasKey(id)) return 'Add an OpenAI API key first.';
    if (id === 'gemini' && !ctx.hasKey(id)) return 'Add a Gemini API key first.';
    if (id !== 'codex-sdk' && id !== 'claude-sdk') return '';
    if (statuses && statuses[id].state !== 'signed-in')
      return `You are not signed in to ${nameOf(id)}.`;
    return '';
  }

  const shared = (): ModelChoice => ctx.getState().settings;
  function modelPart(): string {
    if (provider === useDefault)
      return `<p class="hint">Uses the default from Settings, now ${e(modelLine(ctx.getState(), ''))}.</p>`;
    const why = reason(provider);
    if (why)
      return `<p class="hint">${e(why)}</p>${native ? button({ label: 'Open Settings', attrs: { 'data-action': 'go', 'data-id': 'settings' } }) : ''}`;
    const list = lists.get(provider);
    if (!list || list.state === 'loading')
      return '<p class="hint" role="status">Loading models…</p>';
    if (list.state === 'failed')
      return `<p class="hint" role="alert">Could not load models: ${e(list.error)}</p>${button({ label: 'Retry', attrs: { 'data-action': 'panel-retry', 'data-id': provider } })}`;
    const choice = target.own();
    const own = provider === choice?.provider;
    const options = list.models.map((model) => ({ value: model.id, label: model.name }));
    if (own && !options.some((option) => option.value === choice.model))
      options.unshift({ value: choice.model, label: choice.model });
    if (!own) options.unshift({ value: '', label: 'Choose a model' });
    return field(
      'Model',
      select({ options, value: own ? choice.model : '', attrs: { id: 'panel-model' } }),
    );
  }

  function effortPart(): string {
    const choice = provider === useDefault && !target.form ? shared() : target.own();
    if (!choice || (provider !== useDefault && provider !== choice.provider)) return '';
    const list = lists.get(choice.provider);
    if (list?.state !== 'ready') return '';
    return (
      `<section><div class="panel-title"><h3 id="effort-title">Effort</h3><output for="effort">${effortNames[choice.effort ?? '']}</output></div>` +
      effortControl(
        list.models.find((model) => model.id === choice.model),
        choice.effort ?? '',
      ) +
      '</section>'
    );
  }

  function limitPart(): string {
    const paid = provider === useDefault ? shared().provider : provider;
    if (!native || target.form || reason(paid)) return '';
    if (paid === 'codex-sdk') return limitsView(limits);
    return paid === 'ollama'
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
    const part = box.querySelector('.panel-model');
    if (part) part.innerHTML = modelPart() + effortPart() + limitPart();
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

  function chooser(): string {
    provider = target.own()?.provider ?? useDefault;
    last.clear();
    for (const [id, list] of lists) if (list.state !== 'ready') lists.delete(id);
    const tabs = [useDefault, ...providers].map((id) =>
      button({
        label: id === useDefault ? 'Default' : nameOf(id),
        variant: 'ghost',
        attrs: { 'data-action': 'panel-provider', 'data-id': id, 'aria-pressed': id === provider },
      }),
    );
    return `<div class="segmented-control panel-providers" role="group" aria-label="Provider">${tabs.join('')}</div><div class="panel-model">${modelPart()}${effortPart()}${limitPart()}</div>`;
  }

  async function open() {
    const state = ctx.getState();
    const { room, agentId } = ctx.room();
    const agent = state.agents.find((item) => item.id === agentId) ?? state.agents[0];
    const outside = otherAssistant(agent.model?.provider ?? '');
    if (outside)
      return ctx.modal(
        'Model and context',
        `<p>${e(agent.name)} is ${e(outside.name)} on this computer and uses its own model.</p><p>${e(onlyYourWords(outside.name))}</p>`,
      );
    target = {
      own: () => ctx.getState().agents.find(({ id }) => id === agent.id)?.model,
      save: (choice) => ctx.save(agent.id, choice),
      form: false,
    };
    ctx.modal(
      'Model and context',
      `<div id="model-panel"><section><div class="panel-title"><h3>Model for ${e(agent.name)}</h3></div>${chooser()}</section><section><div class="panel-title"><h3>What ${e(agent.name)} gets</h3></div>${contextView(contextUsage(state, room, agent))}</section></div>`,
    );
    await fill();
  }

  async function fill() {
    if (!native) return;
    accountLimits()
      .catch(() => undefined)
      .then((value) => {
        limits = value;
        draw();
      });
    // Until this answers, an account counts as signed in and its list says otherwise.
    statuses = await accountStatuses().catch(() => statuses);
    await load(provider === useDefault ? shared().provider : provider);
  }

  return {
    open,
    /** The same choice inside a form. It counts once the form is saved. */
    field(agentId: string): string {
      draft = ctx.getState().agents.find(({ id }) => id === agentId)?.model;
      target = {
        own: () => draft,
        save: async (choice) => void (draft = choice),
        form: true,
      };
      return `<fieldset id="model-panel"><legend>Provider</legend>${chooser()}</fieldset>`;
    },
    fill,
    chosen: () => draft,
    async action(name: string, id: string): Promise<void> {
      if (name === 'panel-open') return open();
      if (name === 'panel-retry') return load(id, true);
      if (name === 'panel-provider') {
        const before = target.own();
        if (before) last.set(before.provider, before.model);
        provider = id;
        if (id === useDefault) {
          if (before) await target.save();
          draw();
          return load(shared().provider);
        }
        draw();
        await load(id);
        const list = lists.get(id);
        // The tab reads as chosen, so messages must really go there.
        if (provider !== id || id === target.own()?.provider) return;
        if (reason(id) || list?.state !== 'ready' || !list.models.length) return;
        const model =
          last.get(id) ??
          (id === shared().provider ? shared().model : pickModel(list.models, '', false).value);
        await target.save({ provider: id, model });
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
        if (provider === useDefault) return ctx.saveDefaultEffort(level || undefined);
        const choice = target.own();
        if (!choice) return;
        return target.save({
          provider: choice.provider,
          model: choice.model,
          ...(level ? { effort: level } : {}),
        });
      }
      if (input.id !== 'panel-model' || !input.value) return;
      await target.save({ provider, model: input.value });
      draw();
    },
  };
}
