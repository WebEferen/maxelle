import type { Effort, ModelChoice, Room, Workspace } from '@maxelle/core';
import { button, escapeText as e } from '@maxelle/design-system';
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
import type { ModelList } from './accounts.js';
import { effortNames, modelLine, nameOf } from './model-line.js';
import { limitsView } from './views/limits.js';
import { modelList, shortName } from './views/model-list.js';
import { providerIds } from './views/models.js';
import { focusSelector, restoreFocus } from './focus.js';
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
  saveDefault(choice: ModelChoice): Promise<void>;
  saveDefaultEffort(effort: Effort | undefined): Promise<void>;
}
/** Whose model the open dialog changes: the default, an agent's, or a form's before it is saved. */
interface Target {
  own(): ModelChoice | undefined;
  save(choice?: ModelChoice): Promise<void>;
  form: boolean;
  main?: boolean;
}

export function createModelPanel(ctx: ModelPanelContext) {
  const lists = new Map<string, ModelList>();
  let statuses: AccountStatuses | undefined;
  let limits: AccountLimits | undefined;
  /** Until the accounts were asked, nothing is known to be ready. */
  let asked = false;
  let target: Target = { own: () => undefined, save: async () => {}, form: false };
  let draft: ModelChoice | undefined;
  const root = () => document.getElementById('model-panel');

  function reason(id: string): string {
    if (!native) return 'Models are available in the desktop app.';
    if (id === 'openai' && !ctx.hasKey(id)) return 'Add an OpenAI API key first.';
    if (id === 'gemini' && !ctx.hasKey(id)) return 'Add a Gemini API key first.';
    if (id === 'maxelle' && !ctx.hasKey(id))
      return 'The plan quota is part of Premium and Ultimate.';
    if (id !== 'codex-sdk' && id !== 'claude-sdk') return '';
    if (statuses && statuses[id].state !== 'signed-in')
      return `You are not signed in to ${nameOf(id)}.`;
    return '';
  }

  const shared = (): ModelChoice => ctx.getState().settings;

  /** A local model is offered only when there is one, or when it is the choice already made. */
  function groups() {
    return providerIds
      .filter((id) => !reason(id))
      .filter((id) => {
        const list = lists.get(id);
        if (id !== 'ollama' || list?.state === 'loading') return true;
        return (list?.state === 'ready' && list.models.length > 0) || target.own()?.provider === id;
      })
      .map((id) => ({ provider: id, name: nameOf(id), list: lists.get(id) }));
  }

  const openSettings = () =>
    target.main
      ? ''
      : button({ label: 'Open Settings', attrs: { 'data-action': 'go', 'data-id': 'settings' } });

  /** The default with the name from its list, once that is here. */
  function defaultLine(): string {
    const { provider, model } = shared();
    const list = lists.get(provider);
    const known = list?.state === 'ready' ? list.models.find(({ id }) => id === model) : undefined;
    return known ? `${nameOf(provider)} · ${shortName(known)}` : modelLine(ctx.getState(), '');
  }

  /** What the closed list of a form shows. */
  function choiceLine(): string {
    const own = target.own();
    if (!own) return 'Same as Settings, ' + defaultLine();
    const list = lists.get(own.provider);
    const known = list?.state === 'ready' && list.models.find(({ id }) => id === own.model);
    return `${nameOf(own.provider)} · ${known ? shortName(known) : own.model || 'Default'}`;
  }

  function modelPart(): string {
    if (!native) return `<p class="hint">${reason('')}</p>`;
    if (!asked) return '<p class="hint" role="status">Loading models…</p>';
    const own = target.own();
    const why = own ? reason(own.provider) : '';
    const ready = groups();
    const note = why ? `<p class="hint">${e(why)}</p>${openSettings()}` : '';
    if (!ready.length)
      return note || `<p class="hint">No provider is connected yet.</p>${openSettings()}`;
    return note + modelList(ready, own, target.main ? '' : defaultLine());
  }

  function effortPart(): string {
    const choice = target.own() ?? (target.form ? undefined : shared());
    if (!choice) return '';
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
    const paid = (target.own() ?? shared()).provider;
    if (!native || !asked || target.form || reason(paid)) return '';
    if (paid === 'codex-sdk') return limitsView(limits);
    if (paid === 'maxelle')
      return '<p class="hint">Replies use your Maxelle plan. Usage in Settings shows what is left.</p>';
    return paid === 'ollama'
      ? ''
      : '<p class="hint">You pay for what you use, so there is no plan limit to show.</p>';
  }

  const inner = () => modelPart() + effortPart() + limitPart();
  const valueOf = (id: string) =>
    root()?.querySelector<HTMLInputElement | HTMLSelectElement>('#' + id)?.value;

  /** Hides what does not match, so typing never redraws the list. */
  function filter(query: string) {
    const box = root();
    if (!box) return;
    const wanted = query.trim().toLowerCase();
    let found = false;
    for (const item of box.querySelectorAll<HTMLElement>('.model-option')) {
      const group = item.closest('.model-group')?.querySelector('p')?.textContent ?? '';
      item.hidden = !`${group} ${item.textContent}`.toLowerCase().includes(wanted);
      found ||= !item.hidden;
    }
    for (const group of box.querySelectorAll<HTMLElement>('.model-group'))
      group.hidden = !!wanted && !group.querySelector('.model-option:not([hidden])');
    const none = box.querySelector<HTMLElement>('.model-none');
    if (none) none.hidden = !wanted || found;
  }

  function draw() {
    const part = root()?.querySelector('.panel-model');
    if (!part) return;
    // What the person typed, opened, scrolled to and focused stays through a redraw.
    const held = part.contains(document.activeElement) ? focusSelector(document.activeElement) : '';
    const query = valueOf('model-search') ?? '';
    const name = valueOf('model-other-name') ?? '';
    const from = valueOf('model-other-provider');
    const opened = part.querySelector<HTMLDetailsElement>('.model-other')?.open;
    const scrolled = part.querySelector('.model-options')?.scrollTop ?? 0;
    const chosen = !!part.querySelector('.model-option[aria-pressed="true"]');
    part.innerHTML = inner();
    const now = root()?.querySelector('.model-now');
    if (now) now.textContent = choiceLine();
    const search = part.querySelector<HTMLInputElement>('#model-search');
    if (search) search.value = query;
    const typed = part.querySelector<HTMLInputElement>('#model-other-name');
    if (typed) typed.value = name;
    const select = part.querySelector<HTMLSelectElement>('#model-other-provider');
    if (select && from) select.value = from;
    const other = part.querySelector<HTMLDetailsElement>('.model-other');
    if (other) other.open = !!opened;
    filter(query);
    const options = part.querySelector('.model-options');
    if (options) options.scrollTop = scrolled;
    // The list of the choice already made can arrive after the others.
    if (!chosen)
      options?.querySelector('[aria-pressed="true"]')?.scrollIntoView({ block: 'nearest' });
    restoreFocus(part, held);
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
    asked = false;
    for (const [id, list] of lists) if (list.state !== 'ready') lists.delete(id);
    return `<div class="panel-model">${inner()}</div>`;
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

  async function openDefault() {
    target = {
      own: () => {
        const { provider, model, effort } = ctx.getState().settings;
        return { provider, model, ...(effort ? { effort } : {}) };
      },
      save: async (choice) => {
        if (choice) await ctx.saveDefault(choice);
      },
      form: false,
      main: true,
    };
    ctx.modal('Default model', `<div id="model-panel">${chooser()}</div>`);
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
    asked = true;
    draw();
    await Promise.all(providerIds.map((id) => load(id)));
  }

  async function pick(choice?: ModelChoice) {
    const own = target.own();
    if (own?.provider === choice?.provider && own?.model === choice?.model) return;
    await target.save(choice);
    draw();
  }

  async function use() {
    const provider = valueOf('model-other-provider');
    const model = valueOf('model-other-name')?.trim();
    if (!provider || !model) throw new Error('Enter a model name.');
    await pick({ provider, model });
  }

  const visible = () => [
    ...(root()?.querySelectorAll<HTMLElement>('.model-option:not([hidden])') ?? []),
  ];

  return {
    open,
    openDefault,
    /** The same choice inside a form. It counts once the form is saved. */
    field(agentId: string): string {
      draft = ctx.getState().agents.find(({ id }) => id === agentId)?.model;
      target = {
        own: () => draft,
        save: async (choice) => void (draft = choice),
        form: true,
      };
      return `<details id="model-panel"><summary id="model-toggle"><span>Model</span><span class="model-now">${e(choiceLine())}</span></summary>${chooser()}</details>`;
    },
    fill,
    chosen: () => draft,
    async action(name: string, id: string): Promise<void> {
      if (name === 'panel-open') return open();
      if (name === 'panel-default') return openDefault();
      if (name === 'panel-retry') return load(id, true);
      if (name === 'panel-use') return use();
      if (name !== 'panel-pick') return;
      const [provider, ...model] = id.split('|');
      await pick(id ? { provider, model: model.join('|') } : undefined);
    },
    typed(input: HTMLInputElement) {
      if (input.id === 'model-search') filter(input.value);
    },
    /** Enter must not send the form around the list, and arrows walk the list. */
    keydown(event: KeyboardEvent): boolean {
      const from = event.target;
      if (!(from instanceof HTMLElement) || !from.closest('#model-panel')) return false;
      const search = from.id === 'model-search';
      if (event.key === 'Enter' && (search || from.id === 'model-other-name')) {
        event.preventDefault();
        if (search) visible()[0]?.click();
        else root()?.querySelector<HTMLElement>('[data-action="panel-use"]')?.click();
        return true;
      }
      if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return false;
      if (!search && !from.classList.contains('model-option')) return false;
      const items = visible();
      const at = items.indexOf(from);
      event.preventDefault();
      items[event.key === 'ArrowDown' ? at + 1 : Math.max(0, at - 1)]?.focus();
      return true;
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
        const choice = target.own();
        if (target.main || (!choice && !target.form))
          return ctx.saveDefaultEffort(level || undefined);
        if (!choice) return;
        return target.save({
          provider: choice.provider,
          model: choice.model,
          ...(level ? { effort: level } : {}),
        });
      }
    },
  };
}
