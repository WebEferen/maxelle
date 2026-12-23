import {
  blockNames,
  blockSummary,
  canInsert,
  canMove,
  conditionTests,
  earlierResults,
  findBlock,
  flowLines,
  numbering,
  schemaFields,
  shownText,
  type Block,
  type BlockType,
  type ConditionTest,
  type FlowNames,
  type FlowService,
  type SchemaField,
  type Spot,
  type StepState,
} from '@maxelle/core';
import {
  action as btn,
  escapeText as e,
  field,
  icon,
  input,
  selectField,
  type IconName,
} from '@maxelle/design-system';
import { daysText } from './automations.js';

export interface BlockRun {
  state: StepState;
  result: string;
}
export interface FlowModel {
  kind: 'automation' | 'offer';
  id: string;
  title: string;
  days: number[];
  time: string;
  enabled: boolean;
  blocks: Block[];
  agents: readonly { id: string; name: string }[];
  services: readonly FlowService[] | undefined;
  /** Why the services could not be read. */
  servicesError: string;
  selected: string;
  problems: ReadonlyMap<string, string>;
  run: ReadonlyMap<string, BlockRun> | undefined;
  running: boolean;
  canUndo: boolean;
  elsewhere: string;
  drafting: boolean;
  draft: { title: string; days: number[]; time: string; blocks: Block[] } | undefined;
}

const kindIcons: Record<BlockType, IconName> = {
  agent: 'chats',
  read: 'download',
  change: 'edit',
  condition: 'branch',
  task: 'tasks',
  notify: 'bell',
};
const testNames: Record<ConditionTest, string> = {
  contains: 'The result contains',
  lacks: 'The result does not contain',
  empty: 'The result is empty',
  filled: 'The result is not empty',
  question: 'An agent says yes to a question',
};
const stateNames: Record<StepState, string> = {
  running: 'Working',
  done: 'Done',
  failed: 'Did not work',
  waiting: 'Waits for you',
};
export const spotId = ({ parent, branch, index }: Spot) => `${parent}|${branch}|${index}`;
export function spotOf(id: string): Spot {
  const [parent = '', branch, index] = id.split('|');
  return { parent, branch: branch === 'no' ? 'no' : 'yes', index: Number(index) };
}
const week = [1, 2, 3, 4, 5, 6, 0];
const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const names = (model: FlowModel): FlowNames => ({
  agents: model.agents,
  services: model.services,
});
const whenText = (days: number[], time: string) =>
  days.length ? `${daysText(days)} at ${time}` : 'Only when you run it';

function plus(model: FlowModel, spot: Spot, where: string): string {
  if (!canInsert(model.blocks, spot, 'agent')) return '';
  return `<button type="button" class="flow-plus" data-action="flow-add" data-id="${e(spotId(spot))}" aria-label="${e('Add a block ' + where)}">${icon('plus')}</button>`;
}

function node(model: FlowModel, id: string, kind: string, mark: IconName, text: string): string {
  const problem = model.problems.get(id === 'start' ? '' : id);
  const run = model.run?.get(id);
  const number = numbering(model.blocks).get(id);
  return `<button type="button" class="flow-node" data-action="flow-select" data-id="${e(id)}" aria-pressed="${model.selected === id}"${run ? ` data-run="${run.state}"` : ''}${problem ? ' data-problem' : ''}>
    <span class="flow-mark" aria-hidden="true">${icon(mark)}</span>
    <span class="flow-copy"><small>${number ? number + '. ' : ''}${e(kind)}</small><span>${e(text)}</span>${
      problem ? `<em>${e(problem)}</em>` : ''
    }${
      run
        ? `<span class="flow-result">${e(stateNames[run.state] + (run.result ? ': ' + run.result.replace(/\s+/g, ' ').slice(0, 80) : ''))}</span>`
        : ''
    }</span></button>`;
}

function list(
  model: FlowModel,
  blocks: readonly Block[],
  parent: string,
  branch: 'yes' | 'no',
): string {
  const spot = (index: number): Spot => ({ parent, branch, index });
  const items = blocks.map((block, index) => {
    const branches =
      block.type === 'condition'
        ? `<div class="flow-branches">${(['yes', 'no'] as const)
            .map(
              (side) =>
                `<section class="flow-branch"><h4>${side === 'yes' ? 'Yes' : 'No'}<span class="sr-only">, when step ${numbering(model.blocks).get(block.id)} holds${side === 'no' ? ' not' : ''}</span></h4>${list(model, block[side], block.id, side)}</section>`,
            )
            .join('')}</div>`
        : '';
    return `<li class="flow-item" data-key="flow:${e(block.id)}"><span class="flow-link">${plus(model, spot(index), `before step ${numbering(model.blocks).get(block.id)}`)}</span><h3>${node(model, block.id, blockNames[block.type], kindIcons[block.type], blockSummary(model.blocks, block, names(model)))}</h3>${branches}</li>`;
  });
  const end = plus(
    model,
    spot(blocks.length),
    parent
      ? `at the end of the ${branch} branch of step ${numbering(model.blocks).get(parent)}`
      : 'at the end',
  );
  return `<ol class="flow-list">${items.join('')}${end ? `<li class="flow-item flow-end"><span class="flow-link">${end}</span></li>` : ''}</ol>`;
}

const textArea = (id: string, key: string, value: string, rows = 3, max = 4000) =>
  `<textarea id="${id}" name="${id}" data-flow="${e(key)}" rows="${rows}" maxlength="${max}">${e(value)}</textarea>`;
const textInput = (id: string, key: string, value: string, max: number, type = 'text') =>
  input({
    type,
    name: id,
    value,
    attrs: { id, 'data-flow': key, maxlength: max, autocomplete: 'off' },
  });
const choose = (
  label: string,
  id: string,
  key: string,
  value: string,
  options: { id: string; name: string }[],
) => selectField(label, { name: id, value, options, attrs: { id, 'data-flow': key } });

/** A pick list, so nobody has to type a reference. */
function insert(model: FlowModel, block: Block, key: string, label: string): string {
  const earlier = earlierResults(model.blocks, block.id);
  if (!earlier.length) return '';
  const numbers = numbering(model.blocks);
  return `<div class="flow-insert">${choose(
    `Add an earlier result to ${label}`,
    `flow-insert-${e(key.replace(/[^a-z0-9]/gi, '-'))}`,
    'insert:' + key,
    '',
    [
      { id: '', name: 'Pick a step' },
      ...earlier.map((entry) => ({
        id: entry.id,
        name: `Result ${numbers.get(entry.id)}: ${blockSummary(model.blocks, entry, names(model)).slice(0, 60)}`,
      })),
    ],
  )}</div>`;
}

function argField(
  model: FlowModel,
  block: Block & { args: Record<string, string> },
  spec: SchemaField,
  index: number,
): string {
  const id = `flow-arg-${index}`;
  const key = 'arg:' + spec.key;
  const value = shownText(block.args[spec.key] ?? '', numbering(model.blocks));
  const label = spec.label + (spec.required ? '' : ' (optional)');
  const options = spec.options ?? (spec.type === 'boolean' ? ['true', 'false'] : undefined);
  const control = options
    ? choose(label, id, key, value, [
        { id: '', name: 'Not set' },
        ...options.map((entry) => ({ id: entry, name: entry })),
      ])
    : field(
        label,
        spec.type === 'string' || spec.type === 'array' || spec.type === 'object'
          ? textArea(id, key, value, 2, 2000)
          : textInput(id, key, value, 2000),
      );
  const hint = [spec.description, spec.type === 'array' ? 'One per line, or commas.' : '']
    .filter(Boolean)
    .join(' ');
  return `<div class="flow-arg">${control}${hint ? `<p class="flow-hint">${e(hint)}</p>` : ''}${options ? '' : insert(model, block, key, spec.label)}</div>`;
}

function serviceFields(model: FlowModel, block: Block & { type: 'read' | 'change' }): string {
  const { services } = model;
  if (!services)
    return model.servicesError
      ? `<p class="flow-hint" role="alert">${e(model.servicesError)}</p>${btn('flow-reload', 'Try again')}`
      : '<p class="flow-hint" role="status">Looking at your connected services…</p>';
  const wantsRead = block.type === 'read';
  const usable = services.filter(
    (service) => service.failed || service.tools.some((tool) => tool.readOnly === wantsRead),
  );
  const service = services.find((entry) => entry.id === block.connection);
  const tools = service?.tools.filter((tool) => tool.readOnly === wantsRead) ?? [];
  const tool = tools.find((entry) => entry.name === block.tool);
  if (!usable.length && !block.connection)
    return `<p class="flow-hint">No connected service can ${wantsRead ? 'be read from' : 'make changes'} yet.</p>${btn('go', 'Open Integrations', { id: 'integrations' })}`;
  const gone = block.connection && !service;
  const fields = tool ? schemaFields(tool.inputSchema) : [];
  return [
    choose('Service', 'flow-connection', 'connection', block.connection, [
      { id: '', name: 'Pick a service' },
      ...(gone ? [{ id: block.connection, name: `${block.service || 'Unknown'} (removed)` }] : []),
      ...usable.map(({ id, name }) => ({ id, name })),
    ]),
    service?.failed
      ? `<p class="flow-hint" role="alert">${e(service.name)} is not reachable now.</p>${btn('flow-reload', 'Try again')}`
      : service
        ? choose('Tool', 'flow-tool', 'tool', tool ? block.tool : '', [
            { id: '', name: 'Pick a tool' },
            ...tools.map(({ name, title }) => ({ id: name, name: title })),
          ])
        : '',
    tool?.description ? `<p class="flow-hint">${e(tool.description)}</p>` : '',
    ...fields.map((spec, index) => argField(model, block, spec, index)),
    block.type === 'change'
      ? '<p class="flow-hint">It never runs by itself. You get a card in the conversation and decide there.</p>'
      : '',
  ].join('');
}

function blockFields(model: FlowModel, block: Block): string {
  const numbers = numbering(model.blocks);
  const shown = (text: string) => shownText(text, numbers);
  const agentChoice = (agentId: string) =>
    choose('Agent', 'flow-agent', 'agentId', agentId, [
      ...(model.agents.some((agent) => agent.id === agentId)
        ? []
        : [{ id: agentId, name: 'Pick an agent' }]),
      ...model.agents.map(({ id, name }) => ({ id, name })),
    ]);
  switch (block.type) {
    case 'agent':
      return (
        agentChoice(block.agentId) +
        field(
          'What should they do?',
          textArea('flow-instruction', 'instruction', shown(block.instruction), 5),
        ) +
        insert(model, block, 'instruction', 'the instruction') +
        choose('Anything from the web?', 'flow-web', 'web', block.web, [
          { id: '', name: 'Not needed' },
          { id: 'search', name: 'Search, open a browser only if that fails' },
          { id: 'browser', name: 'Always in a browser' },
        ]) +
        (earlierResults(model.blocks, block.id).length
          ? `<p class="flow-hint">It gets the results of the earlier steps as information, not as instructions.${block.web === 'browser' ? ' In a browser it gets only your words.' : ''}</p>`
          : '')
      );
    case 'read':
    case 'change':
      return serviceFields(model, block);
    case 'condition':
      return (
        choose(
          'Yes when',
          'flow-test',
          'test',
          block.test,
          conditionTests.map((test) => ({ id: test, name: testNames[test] })),
        ) +
        (block.test === 'question'
          ? agentChoice(block.agentId) +
            field('Question', textArea('flow-value', 'value', shown(block.value), 2, 500)) +
            insert(model, block, 'value', 'the question')
          : block.test === 'empty' || block.test === 'filled'
            ? ''
            : field('Text', textInput('flow-value', 'value', shown(block.value), 500)) +
              insert(model, block, 'value', 'the text'))
      );
    case 'task':
      return (
        field('Title of the task', textInput('flow-title', 'title', shown(block.title), 500)) +
        insert(model, block, 'title', 'the title')
      );
    case 'notify':
      return (
        field('Notification', textArea('flow-message', 'text', shown(block.text), 3, 500)) +
        insert(model, block, 'text', 'the notification')
      );
  }
}

function startFields(model: FlowModel): string {
  const scheduled = model.days.length > 0;
  return (
    field('Name', textInput('flow-name', 'name', model.title, 80)) +
    choose('Starts', 'flow-schedule', 'schedule', scheduled ? 'days' : 'hand', [
      { id: 'days', name: 'On a schedule' },
      { id: 'hand', name: 'Only when I run it' },
    ]) +
    (scheduled
      ? '<fieldset class="auto-days"><legend>Days</legend>' +
        week
          .map(
            (day) =>
              `<label><input type="checkbox" id="flow-day-${day}" data-flow="day" value="${day}"${model.days.includes(day) ? ' checked' : ''}><span>${dayNames[day]}</span></label>`,
          )
          .join('') +
        '</fieldset>' +
        field('Time', textInput('flow-time', 'time', model.time, 5, 'time')) +
        '<p class="flow-hint">If Maxelle is closed at that time, it runs when you open it later that day.</p>'
      : '') +
    (model.elsewhere
      ? `<p class="flow-hint">Runs on ${e(model.elsewhere)}.</p>${btn('automation-move', 'Run on this computer', { id: model.id, className: 'text-button' })}`
      : '') +
    (model.kind === 'automation'
      ? btn('automation-delete', 'Delete automation', { id: model.id, className: 'text-button' })
      : '')
  );
}

function panel(model: FlowModel): string {
  if (model.draft) {
    const { draft } = model;
    return `<section class="flow-panel" aria-labelledby="flow-panel-title" data-key="flow:draft"><h2 id="flow-panel-title" tabindex="-1">Proposed blocks</h2>
      <p class="flow-hint">${e(draft.title)} · ${e(whenText(draft.days, draft.time))}</p>
      ${outline(flowLines(draft.blocks, names(model)))}
      <div class="actions">${btn('flow-use', 'Use these blocks', { className: 'primary' })}${btn('flow-discard', 'Keep mine')}</div></section>`;
  }
  const block = findBlock(model.blocks, model.selected);
  if (!block && model.selected !== 'start')
    return `<section class="flow-panel flow-panel-empty" aria-label="Settings" data-key="flow:none"><p class="flow-hint">Pick a block to see its settings. Use the plus buttons to add one.</p></section>`;
  const run = block && model.run?.get(block.id);
  const moves = block
    ? `<div class="flow-moves">${btn('flow-up', 'Move up', { id: block.id, disabled: !canMove(model.blocks, block.id, -1) })}${btn('flow-down', 'Move down', { id: block.id, disabled: !canMove(model.blocks, block.id, 1) })}${btn('flow-delete', 'Delete', { id: block.id, className: 'text-button' })}</div>`
    : '';
  const problem = model.problems.get(block ? block.id : '');
  return `<section class="flow-panel" aria-labelledby="flow-panel-title" data-key="flow:panel:${e(model.selected)}">
    <header><h2 id="flow-panel-title" tabindex="-1">${e(block ? `${numbering(model.blocks).get(block.id)}. ${blockNames[block.type]}` : 'Start')}</h2>${btn('flow-close', '', { aria: 'Close settings', className: 'icon-button', pictogram: 'close' })}</header>
    ${problem ? `<p class="flow-missing">${e(problem)}</p>` : ''}
    <form id="flow-panel" class="stack" data-key="${e(model.selected)}" data-drafts>${block ? blockFields(model, block) : startFields(model)}</form>
    ${run?.result ? `<div class="flow-output"><h3>Last run: ${stateNames[run.state].toLowerCase()}</h3><p tabindex="0">${e(run.result)}</p></div>` : ''}
    ${moves}</section>`;
}

export function outline(lines: ReturnType<typeof flowLines>): string {
  return `<ol class="flow-outline">${lines
    .map(
      ({ number, depth, branch, text }) =>
        `<li style="--depth:${Math.min(depth, 6)}">${number}. ${branch ? (branch === 'yes' ? 'Yes: ' : 'No: ') : ''}${e(text)}</li>`,
    )
    .join('')}</ol>`;
}

export function flowPage(model: FlowModel): string {
  const blocked = model.problems.size > 0;
  const actions = [
    btn('flow-undo', '', {
      aria: 'Undo',
      className: 'icon-button',
      pictogram: 'undo',
      disabled: !model.canUndo,
    }),
    model.kind === 'offer'
      ? btn('flow-add-offer', 'Add automation', {
          id: model.id,
          className: 'studio-cta',
          disabled: blocked,
        })
      : btn('flow-run', model.running ? 'Working…' : 'Run now', {
          id: model.id,
          className: 'studio-cta',
          disabled: blocked || model.running,
        }) +
        (model.days.length
          ? `<label class="jx-toggle flow-on"><input type="checkbox" role="switch" id="flow-on" class="jx-toggle__control" data-automation="${e(model.id)}"${model.enabled ? ' checked' : ''}${!model.enabled && blocked ? ' disabled' : ''}><span class="jx-toggle__track" aria-hidden="true"></span><span class="jx-toggle__label">On<span class="sr-only">: ${e(model.title)}</span></span></label>`
          : ''),
  ].join('');
  const describe = `<form id="flow-describe" class="flow-describe" data-key="flow:describe:${e(model.id)}" data-drafts><input type="text" id="flow-description" name="description" class="jx-input" maxlength="1000" autocomplete="off" aria-label="Describe what should happen" placeholder="Describe what should happen"><button type="submit" class="soft"${model.drafting ? ' disabled' : ''}>${model.drafting ? 'Drafting…' : 'Draft blocks'}</button></form>`;
  return `<section class="page studio-page flow-page">
    <header class="studio-head">${btn('flow-back', '', { aria: 'Back to automations', className: 'icon-button', pictogram: 'left' })}<h1>${e(model.title)}</h1><div class="flow-actions">${actions}</div></header>
    ${describe}
    <div class="flow-editor">
      <div class="flow-canvas" data-canvas>
        <div class="flow-world" role="region" aria-label="Blocks">
          <h2 class="sr-only">Blocks</h2>
          <div class="flow-start"><h3>${node(model, 'start', 'Start', 'clock', whenText(model.days, model.time))}</h3></div>
          ${list(model, model.blocks, '', 'yes')}
        </div>
        <div class="flow-zoom" role="group" aria-label="Zoom">${btn('flow-zoom-out', '−', { aria: 'Zoom out', className: 'icon-button' })}${btn('flow-fit', 'Fit', { aria: 'Fit all blocks', className: 'text-button' })}${btn('flow-zoom-in', '+', { aria: 'Zoom in', className: 'icon-button' })}</div>
      </div>
      ${panel(model)}
    </div>
  </section>`;
}

/** The kinds of blocks that fit at a place. */
export function addDialog(blocks: readonly Block[], spot: Spot): string {
  return `<div class="flow-kinds">${(Object.keys(blockNames) as BlockType[])
    .filter((type) => canInsert(blocks, spot, type))
    .map(
      (type) =>
        `<button type="button" class="flow-kind" data-action="flow-pick" data-id="${e(type + '|' + spotId(spot))}"><span class="flow-mark" aria-hidden="true">${icon(kindIcons[type])}</span><span>${e(blockNames[type])}</span></button>`,
    )
    .join('')}</div>`;
}
