import {
  editOffer,
  emptyBlock,
  findBlock,
  flowProblems,
  insertBlock,
  moveBlock,
  newId,
  numbering,
  removeBlock,
  replaceBlock,
  runsHere,
  saveFlow,
  saveWorkflow,
  storedText,
  type AutomationOffer,
  type Block,
  type BlockType,
  type Branch,
  type FlowPatch,
  type StepState,
  type Workflow,
  type WorkflowStart,
  type Workspace,
  workflowProblems,
} from '@maxelle/core';
import { createFlowCanvas } from './flow-canvas.js';
import type { FlowServices } from './flow-services.js';
import { action as btn } from './view-helpers.js';
import { addDialog, flowPage, spotOf, type BlockRun, type FlowModel } from './views/flow.js';

export interface FlowHost {
  native: boolean;
  root: HTMLElement;
  state(): Workspace;
  commit(reduce: (state: Workspace) => Workspace): Promise<void>;
  render(background?: boolean): void;
  notice(message: string, openId?: undefined, kind?: 'info' | 'error'): void;
  modal(title: string, body: string): void;
  close(): void;
  fail(error: unknown): void;
  services: FlowServices;
  run(id: string): Promise<void>;
  running(id: string): boolean;
  draft(description: string): Promise<AutomationOffer>;
  device(): string | undefined;
}
type Target =
  | { kind: 'automation'; id: string }
  | { kind: 'workflow'; id: string }
  | { kind: 'offer'; roomId: string; messageId: string };
interface Subject {
  title: string;
  days: number[];
  time: string;
  blocks: Block[];
  /** Of a workflow only. */
  on?: WorkflowStart;
  label?: string;
  perDay?: number;
  tokens?: number;
}
type Patch = FlowPatch & Partial<Pick<Workflow, 'on' | 'label' | 'perDay' | 'tokens'>>;

const blockId = () =>
  'b' +
  newId()
    .replace(/[^a-z0-9]/g, '')
    .slice(-10);

export function createFlowEditor(host: FlowHost) {
  const canvas = createFlowCanvas(host.root);
  const runs = new Map<string, Map<string, BlockRun>>();
  let target: Target | undefined;
  let selected = '';
  let undo: Subject[] = [];
  let draft: FlowModel['draft'];
  let drafting = false;
  let servicesError = '';
  // One step of Undo for everything typed into one field.
  let editing = '';
  let waiting: HTMLInputElement | undefined;
  let saving = false;
  let redrawing = false;

  const idOf = (at: Target) => (at.kind === 'offer' ? at.messageId : at.id);
  const workflow = (at = target): Workflow | undefined =>
    at?.kind === 'workflow'
      ? host.state().workflows?.find((entry) => entry.id === at.id)
      : undefined;
  function subject(): Subject | undefined {
    if (!target) return undefined;
    const state = host.state();
    if (target.kind === 'workflow') {
      const item = workflow();
      return item && { ...item, days: [], time: '', blocks: item.flow };
    }
    if (target.kind === 'automation') {
      const item = state.automations?.find((entry) => entry.id === idOf(target!));
      return item?.flow && { ...item, blocks: item.flow };
    }
    const at = target;
    const automation = state.rooms
      .find((room) => room.id === at.roomId)
      ?.messages.find((message) => message.id === at.messageId)?.automation;
    if (automation?.state !== 'proposed' || !automation.offer.flow) return undefined;
    return { ...automation.offer, blocks: automation.offer.flow };
  }
  const agentSet = () => new Set(host.state().agents.map((agent) => agent.id));
  const problems = (blocks: Block[]) =>
    target?.kind === 'workflow'
      ? workflowProblems(host.state(), { ...workflow()!, flow: blocks }, host.services.list)
      : flowProblems(blocks, { agents: agentSet(), services: host.services.list });

  function loadServices(force = false) {
    servicesError = '';
    if (!host.native) {
      servicesError = 'Connected services work in the desktop app.';
      return;
    }
    host.services
      .load(force)
      .catch((error: unknown) => {
        servicesError = error instanceof Error ? error.message : String(error);
      })
      .then(() => {
        if (target) host.render(true);
      });
  }

  const focus = (selector: string) =>
    host.root.querySelector<HTMLElement>(selector)?.focus({ preventScroll: true });
  const focusNode = (id: string) => focus(`.flow-node[data-id="${CSS.escape(id)}"]`);
  function focusPanel(field: boolean) {
    const panel = host.root.querySelector<HTMLElement>('.flow-panel');
    const first = field
      ? panel?.querySelector<HTMLElement>('form :is(input, select, textarea, button)')
      : undefined;
    (first ?? panel?.querySelector<HTMLElement>('h2'))?.focus({ preventScroll: true });
    if (window.matchMedia('(max-width: 860px)').matches)
      panel?.scrollIntoView({ block: 'nearest' });
  }

  const isOn = (at: Target) =>
    at.kind === 'automation'
      ? host.state().automations?.find((item) => item.id === at.id)?.enabled
      : workflow(at)?.enabled;

  async function save(patch: Patch, keep = true): Promise<void> {
    const before = subject();
    const at = target;
    if (!before || !at) return;
    const changed = (Object.keys(patch) as (keyof Patch)[]).some((key) => {
      const old = key === 'flow' ? before.blocks : before[key];
      return JSON.stringify(patch[key]) !== JSON.stringify(old);
    });
    if (!changed) return;
    const wasOn = isOn(at);
    await host.commit((state) => {
      if (at.kind === 'offer') return editOffer(state, at.roomId, at.messageId, patch);
      if (at.kind === 'workflow') {
        return saveWorkflow(state, at.id, patch);
      }
      const next = saveFlow(state, at.id, patch);
      // Missing services are only known here, so they switch it off here too.
      const item = next.automations?.find((entry) => entry.id === at.id);
      if (!item?.enabled || !problems(item.flow ?? []).size) return next;
      return {
        ...next,
        automations: next.automations?.map((entry) =>
          entry === item ? { ...entry, enabled: false } : entry,
        ),
      };
    });
    if (keep) undo = [...undo.slice(-29), before];
    if (wasOn && !isOn(at))
      host.notice(
        patch.on !== undefined || patch.label !== undefined
          ? 'Turned off, because it starts on something else now.'
          : 'Turned off until every block is complete.',
        undefined,
        'info',
      );
  }
  async function changeBlocks(blocks: Block[], keep = true) {
    runs.delete(target ? idOf(target) : '');
    await save({ flow: blocks }, keep);
  }

  async function changedField(key: string, element: HTMLInputElement, keep = true) {
    const current = subject();
    if (!current) return;
    const { value } = element;
    if (selected === 'start') {
      if (key === 'name') return save({ title: value }, keep);
      if (key === 'time') return save({ time: value });
      if (key === 'on') return save({ on: value as WorkflowStart });
      if (key === 'label') return save({ label: value }, keep);
      if (key === 'perDay') return save({ perDay: Number(value) }, keep);
      if (key === 'tokens') return save({ tokens: Number(value) || 0 }, keep);
      if (key === 'schedule')
        return save({ days: value === 'hand' ? [] : [1, 2, 3, 4, 5] }).then(() =>
          host.render(true),
        );
      if (key === 'day') {
        const days = [...host.root.querySelectorAll<HTMLInputElement>('[data-flow="day"]:checked')]
          .map((input) => Number(input.value))
          .sort();
        if (days.length) return save({ days });
        element.checked = true;
        host.notice('Pick at least one day, or start it only by hand.', undefined, 'info');
      }
      return;
    }
    const block = findBlock(current.blocks, selected);
    if (!block) return;
    const numbers = numbering(current.blocks);
    const text = storedText(value, numbers);
    let next: Block = block;
    if (key.startsWith('insert:')) {
      if (!value) return;
      const field = key.slice('insert:'.length);
      const add = (old: string) => `${old}${old && !/\s$/.test(old) ? ' ' : ''}{{${value}}}`;
      if (field.startsWith('arg:') && 'args' in block)
        next = {
          ...block,
          args: { ...block.args, [field.slice(4)]: add(block.args[field.slice(4)] ?? '') },
        };
      else if (field === 'instruction' && (block.type === 'agent' || block.type === 'session'))
        next = { ...block, instruction: add(block.instruction) };
      else if (field === 'value' && block.type === 'condition')
        next = { ...block, value: add(block.value) };
      else if (field === 'title' && block.type === 'task')
        next = { ...block, title: add(block.title) };
      else if (field === 'text' && 'text' in block) next = { ...block, text: add(block.text) };
    } else if (key.startsWith('arg:') && 'args' in block)
      next = { ...block, args: { ...block.args, [key.slice(4)]: text } };
    else if (key === 'agentId' && 'agentId' in block) next = { ...block, agentId: value };
    else if (key === 'instruction' && (block.type === 'agent' || block.type === 'session'))
      next = { ...block, instruction: text };
    else if (key === 'web' && block.type === 'agent')
      next = { ...block, web: value === 'search' || value === 'browser' ? value : '' };
    else if (key === 'connection' && (block.type === 'read' || block.type === 'change'))
      next = {
        ...block,
        connection: value,
        service: host.services.list?.find((service) => service.id === value)?.name ?? '',
        tool: '',
        args: {},
      };
    else if (key === 'tool' && (block.type === 'read' || block.type === 'change'))
      next = { ...block, tool: value, args: {} };
    else if (key === 'test' && block.type === 'condition')
      next = { ...block, test: value as typeof block.test };
    else if (key === 'value' && block.type === 'condition') next = { ...block, value: text };
    else if (key === 'title' && block.type === 'task') next = { ...block, title: text };
    else if (key === 'text' && 'text' in block) next = { ...block, text };
    if (next === block) return;
    await changeBlocks(replaceBlock(current.blocks, next), keep);
    if (key.startsWith('insert:')) element.value = '';
  }

  /** Draws around the field being typed in, which keeps its caret, scroll and own undo. */
  function redrawAround(field: HTMLInputElement) {
    const focused = document.activeElement === field;
    const { selectionStart, selectionEnd, scrollTop } = field;
    redrawing = true;
    try {
      host.render(true);
    } finally {
      redrawing = false;
    }
    const drawn = host.root.querySelector('#' + CSS.escape(field.id));
    if (!drawn || drawn === field) return;
    drawn.replaceWith(field);
    field.scrollTop = scrollTop;
    if (!focused) return;
    field.focus({ preventScroll: true });
    field.setSelectionRange(selectionStart, selectionEnd);
  }

  async function takeTyping(field: HTMLInputElement) {
    waiting = field;
    if (saving) return;
    saving = true;
    try {
      while (waiting) {
        const next: HTMLInputElement = waiting;
        waiting = undefined;
        const key = next.dataset.flow!;
        const item =
          target?.kind === 'automation'
            ? host.state().automations?.find((entry) => entry.id === idOf(target!))
            : workflow();
        // Emptied on the way to other words: that is judged when the field is left.
        if (!next.isConnected || (!next.value.trim() && (key === 'name' || item?.enabled)))
          continue;
        const now = `${selected} ${key}`;
        const keep = editing !== now;
        editing = now;
        await changedField(key, next, keep);
        redrawAround(next);
      }
    } finally {
      saving = false;
    }
  }

  async function add(type: BlockType, spot: string) {
    const current = subject();
    if (!current) return;
    const block = emptyBlock(type, blockId(), host.state().agents[0].id);
    const blocks = insertBlock(current.blocks, spotOf(spot), block);
    host.close();
    if (blocks === current.blocks) return;
    selected = block.id;
    await changeBlocks(blocks);
    host.render();
    focusPanel(true);
    canvas.reveal(block.id);
  }

  async function remove(id: string, keep?: Branch) {
    const current = subject();
    const block = current && findBlock(current.blocks, id);
    if (!current || !block) return;
    if (!keep && block.type === 'condition' && (block.yes.length || block.no.length)) {
      const choice = (branch: Branch, label: string) =>
        block[branch].length
          ? btn('flow-delete-keep', label, { id: id + '|' + branch, className: 'soft' })
          : '';
      host.modal(
        'Delete the condition?',
        `<p>Its branches hold blocks. What stays?</p><div class="actions">${choice('yes', 'Keep the Yes blocks')}${choice('no', 'Keep the No blocks')}${btn('flow-delete-keep', 'Delete everything', { id: id + '|none', className: 'text-button' })}</div>`,
      );
      return;
    }
    host.close();
    selected = '';
    await changeBlocks(removeBlock(current.blocks, id, keep));
    host.render();
    focusNode('start');
    host.notice('Block deleted. Undo brings it back.');
  }

  async function move(id: string, step: -1 | 1) {
    const current = subject();
    if (!current) return;
    await changeBlocks(moveBlock(current.blocks, id, step));
    host.render();
    focus(`[data-action="flow-${step < 0 ? 'up' : 'down'}"]:not(:disabled)`);
    if (!host.root.contains(document.activeElement)) focusNode(id);
  }

  async function back() {
    editing = '';
    const last = undo.pop();
    if (!last) return;
    const { title, days, time, blocks: flow, on, label, perDay, tokens = 0 } = last;
    await save({ title, days, time, flow, ...(on ? { on, label, perDay, tokens } : {}) }, false);
    if (selected !== 'start' && !findBlock(last.blocks, selected)) selected = '';
    host.render();
  }

  function open(at: Target) {
    target = at;
    selected = '';
    undo = [];
    editing = '';
    draft = undefined;
    canvas.reset();
    // A service may have been removed since the list was last read.
    loadServices(true);
  }

  return {
    get isOpen() {
      return !!target && !!subject();
    },
    /** A workflow of a project is open, which belongs to Code. */
    get project() {
      return workflow()?.projectId ?? '';
    },
    openAutomation: (id: string) => open({ kind: 'automation', id }),
    openWorkflow: (id: string) => open({ kind: 'workflow', id }),
    openOffer: (roomId: string, messageId: string) => open({ kind: 'offer', roomId, messageId }),
    leave() {
      target = undefined;
    },
    view(): string {
      const current = subject()!;
      const state = host.state();
      const at = target!;
      const item =
        at.kind === 'automation'
          ? state.automations?.find((entry) => entry.id === at.id)
          : undefined;
      const flow = workflow();
      const on = flow ?? item;
      const away = on?.runsOn && !runsHere(on, host.device()) ? on.runsOn.name : '';
      return flowPage({
        kind: at.kind,
        project: flow && {
          ...flow,
          name: state.projects?.find(({ id }) => id === flow.projectId)?.name ?? 'the project',
        },
        id: idOf(at),
        title: current.title,
        days: current.days,
        time: current.time,
        enabled: on?.enabled ?? false,
        blocks: current.blocks,
        agents: state.agents,
        services: host.services.list,
        servicesError,
        selected,
        problems: problems(current.blocks),
        run: runs.get(idOf(at)),
        running: host.running(idOf(at)),
        canUndo: undo.length > 0,
        elsewhere: away,
        drafting,
        draft,
      });
    },
    rendered: () => canvas.rendered(),

    async action(action: string, id: string, byKeyboard: boolean): Promise<void> {
      const current = subject();
      editing = '';
      switch (action) {
        case 'flow-select':
          selected = id;
          draft = undefined;
          host.render();
          if (byKeyboard) focusPanel(true);
          else if (window.matchMedia('(max-width: 860px)').matches)
            host.root.querySelector('.flow-panel')?.scrollIntoView({ block: 'nearest' });
          return;
        case 'flow-close': {
          const last = selected;
          selected = '';
          host.render();
          return focusNode(last);
        }
        case 'flow-add':
          if (current)
            host.modal(
              'Add a block',
              addDialog(current.blocks, spotOf(id), target?.kind === 'workflow'),
            );
          return;
        case 'flow-pick': {
          const [type, ...spot] = id.split('|');
          return add(type as BlockType, spot.join('|'));
        }
        case 'flow-up':
        case 'flow-down':
          return move(id, action === 'flow-up' ? -1 : 1);
        case 'flow-delete':
          return remove(id);
        case 'flow-delete-keep': {
          const [block, keep] = id.split('|');
          if (keep === 'yes' || keep === 'no') return remove(block, keep);
          const found = current && findBlock(current.blocks, block);
          if (found?.type !== 'condition') return;
          host.close();
          selected = '';
          await changeBlocks(removeBlock(current!.blocks, block));
          host.render();
          return focusNode('start');
        }
        case 'flow-undo':
          return back();
        case 'flow-reload':
          loadServices(true);
          return host.render();
        case 'flow-zoom-in':
          return canvas.zoomIn();
        case 'flow-zoom-out':
          return canvas.zoomOut();
        case 'flow-fit':
          return canvas.fit();
        case 'flow-run':
          return host.run(id);
        case 'flow-use':
          if (!draft) return;
          await save({
            flow: draft.blocks,
            days: draft.days,
            time: draft.time,
            ...(current?.title === 'New automation' ? { title: draft.title } : {}),
          });
          draft = undefined;
          selected = '';
          canvas.reset();
          // The words have done their job.
          host.root.querySelector<HTMLInputElement>('#flow-description')!.value = '';
          host.render();
          return focusNode('start');
        case 'flow-discard':
          draft = undefined;
          host.render();
          return focus('#flow-description');
      }
    },

    changed(element: HTMLElement) {
      const key = element.dataset.flow;
      if (!key) return false;
      // Chromium reports a change when a redraw takes the field out, but the person still types.
      if (redrawing) return true;
      // A redraw before the focus has moved on would remove the field it goes to.
      setTimeout(() => {
        const keep = editing !== `${selected} ${key}`;
        editing = '';
        changedField(key, element as HTMLInputElement, keep)
          .then(() => host.render(true))
          .catch((error) => host.fail(error));
      });
      return true;
    },

    typed(element: HTMLElement) {
      const text =
        element instanceof HTMLTextAreaElement ||
        (element instanceof HTMLInputElement && element.type === 'text');
      if (!text || !element.dataset.flow) return false;
      takeTyping(element as HTMLInputElement).catch((error) => host.fail(error));
      return true;
    },

    async describe(description: string): Promise<void> {
      if (drafting || !target) return;
      if (!description.trim()) throw new Error('Say what should happen first.');
      const at = target;
      drafting = true;
      host.render();
      try {
        const offer = await host.draft(description.trim());
        if (target !== at) return;
        draft = {
          title: offer.title,
          days: offer.days,
          time: offer.time,
          blocks: offer.flow!,
        };
      } finally {
        drafting = false;
        host.render();
        if (draft) focusPanel(false);
      }
    },

    /** Keys on the canvas and in the panel. */
    keydown(event: KeyboardEvent): boolean {
      if (!target || !(event.target instanceof HTMLElement)) return false;
      const element = event.target;
      if (!element.closest('.flow-page')) return false;
      const typing = element.matches('input, textarea, select');
      const node = element.closest<HTMLElement>('.flow-node')?.dataset.id;
      const run = (work: Promise<unknown>) => {
        event.preventDefault();
        work.catch((error) => host.fail(error));
        return true;
      };
      if (event.key === 'Escape' && selected && element.closest('.flow-panel, .flow-node'))
        return run(this.action('flow-close', '', true));
      if (!typing && event.key === 'z' && (event.metaKey || event.ctrlKey)) return run(back());
      if (!node || node === 'start') return false;
      if (event.key === 'Delete' || event.key === 'Backspace') return run(remove(node));
      if (event.altKey && (event.key === 'ArrowUp' || event.key === 'ArrowDown'))
        return run(move(node, event.key === 'ArrowUp' ? -1 : 1));
      return false;
    },

    /** A run has begun: what the last one showed goes away. */
    started(id: string) {
      runs.set(id, new Map());
    },
    step(id: string, block: string, state: StepState, result: string) {
      const run = runs.get(id) ?? new Map<string, BlockRun>();
      run.set(block, { state, result: result.slice(0, 4000) });
      runs.set(id, run);
      if (!target || idOf(target) !== id) return;
      host.render(true);
      if (state === 'running') canvas.reveal(block);
      const number = numbering(subject()?.blocks ?? []).get(block);
      const said = {
        running: 'is working',
        done: 'is done',
        failed: 'did not work',
        waiting: 'waits for you',
      };
      const region = document.querySelector('#announce');
      if (region && number) region.textContent = `Step ${number} ${said[state]}.`;
    },
  };
}
