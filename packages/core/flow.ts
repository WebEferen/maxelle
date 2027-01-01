/**
 * Automations built from blocks. A flow is a list run from top to bottom. A condition holds two
 * more lists and ends its own, so every block has one parent and there are no cycles or joins.
 */
export const flowLimits = {
  blocks: 30,
  instruction: 4000,
  text: 500,
  value: 2000,
  args: 20,
  name: 100,
} as const;

export const conditionTests = ['contains', 'lacks', 'empty', 'filled', 'question'] as const;
export type ConditionTest = (typeof conditionTests)[number];

export interface AgentBlock {
  id: string;
  type: 'agent';
  agentId: string;
  instruction: string;
  web: '' | 'search' | 'browser';
}
export interface ServiceBlock {
  id: string;
  type: 'read' | 'change';
  connection: string;
  /** The name shown when the service is not at hand. */
  service: string;
  tool: string;
  /** One template for each argument. Earlier results only ever fill in values. */
  args: Record<string, string>;
}
export interface ConditionBlock {
  id: string;
  type: 'condition';
  test: ConditionTest;
  value: string;
  /** Answers a question test. */
  agentId: string;
  yes: Block[];
  no: Block[];
}
export interface TaskBlock {
  id: string;
  type: 'task';
  title: string;
}
export interface NotifyBlock {
  id: string;
  type: 'notify';
  text: string;
}
/** An agent works on the code of a project, in a copy and on a branch of its own. */
export interface SessionBlock {
  id: string;
  type: 'session';
  agentId: string;
  instruction: string;
}
/** An agent reads the changes of the pull request that started the workflow. */
export interface ReviewBlock {
  id: string;
  type: 'review';
  agentId: string;
}
/** Both stop the workflow until the person answers. */
export interface AskBlock {
  id: string;
  type: 'comment' | 'approve';
  text: string;
}
export type Block =
  | AgentBlock
  | ServiceBlock
  | ConditionBlock
  | TaskBlock
  | NotifyBlock
  | SessionBlock
  | ReviewBlock
  | AskBlock;
export type BlockType = Block['type'];
export type Branch = 'yes' | 'no';
/**
 * Blocks of a project. An ordinary automation never holds them: a Maxelle that does not know them
 * would refuse the whole workspace.
 */
export const projectBlocks: readonly BlockType[] = ['session', 'review', 'comment', 'approve'];
/** Stands for what started a workflow wherever an earlier result may stand. */
export const eventId = 'event';

export interface FlowTool {
  name: string;
  title: string;
  description: string;
  readOnly: boolean;
  risky: boolean;
  inputSchema?: Record<string, unknown>;
}
export interface FlowService {
  id: string;
  name: string;
  tools: FlowTool[];
  /** Its tools could not be listed now. */
  failed?: boolean;
}

/** A place where a block can go. An empty parent is the flow itself. */
export interface Spot {
  parent: string;
  branch: Branch;
  index: number;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const blockId = /^[a-z0-9-]{1,40}$/;
const unsafeKeys = new Set(['__proto__', 'constructor', 'prototype']);
/** A condition and a change have nothing after them in their list. */
export const endsList = (type: BlockType) => type === 'condition' || type === 'change';

/** Saved workspaces and synced data pass through here. Anything off refuses the whole flow. */
export function decodeFlow(value: unknown, project = false): Block[] | undefined {
  const seen = new Set<string>();
  const bad = Symbol();
  const text = (entry: unknown, most: number): string => {
    if (typeof entry !== 'string' || entry.length > most) throw bad;
    return entry;
  };
  const list = (entries: unknown): Block[] => {
    if (!Array.isArray(entries) || entries.length > flowLimits.blocks) throw bad;
    return entries.map((entry: unknown, index) => {
      const made = block(entry);
      if (endsList(made.type) && index < entries.length - 1) throw bad;
      return made;
    });
  };
  const args = (entry: unknown): Record<string, string> => {
    if (!isRecord(entry)) throw bad;
    const pairs = Object.entries(entry);
    if (pairs.length > flowLimits.args) throw bad;
    return Object.fromEntries(
      pairs.map(([key, item]) => {
        if (!key || key.length > flowLimits.name || unsafeKeys.has(key)) throw bad;
        return [key, text(item, flowLimits.value)];
      }),
    );
  };
  const block = (entry: unknown): Block => {
    if (!isRecord(entry)) throw bad;
    const id = text(entry.id, 40);
    if (!blockId.test(id) || id === eventId || seen.has(id) || seen.size >= flowLimits.blocks)
      throw bad;
    seen.add(id);
    switch (entry.type) {
      case 'agent': {
        const web = entry.web;
        if (web !== '' && web !== 'search' && web !== 'browser') throw bad;
        return {
          id,
          type: 'agent',
          agentId: text(entry.agentId, 128),
          instruction: text(entry.instruction, flowLimits.instruction),
          web,
        };
      }
      case 'read':
      case 'change':
        return {
          id,
          type: entry.type,
          connection: text(entry.connection, 63),
          service: text(entry.service, flowLimits.name),
          tool: text(entry.tool, 180),
          args: args(entry.args),
        };
      case 'condition': {
        const test = conditionTests.find((known) => known === entry.test);
        if (!test) throw bad;
        return {
          id,
          type: 'condition',
          test,
          value: text(entry.value, flowLimits.text),
          agentId: text(entry.agentId, 128),
          yes: list(entry.yes),
          no: list(entry.no),
        };
      }
      case 'task':
        return { id, type: 'task', title: text(entry.title, flowLimits.text) };
      case 'notify':
        return { id, type: 'notify', text: text(entry.text, flowLimits.text) };
      case 'session':
        if (!project) throw bad;
        return {
          id,
          type: 'session',
          agentId: text(entry.agentId, 128),
          instruction: text(entry.instruction, flowLimits.instruction),
        };
      case 'review':
        if (!project) throw bad;
        return { id, type: 'review', agentId: text(entry.agentId, 128) };
      case 'comment':
      case 'approve':
        if (!project) throw bad;
        return { id, type: entry.type, text: text(entry.text, flowLimits.instruction) };
      default:
        throw bad;
    }
  };
  try {
    return list(value);
  } catch (error) {
    if (error === bad) return undefined;
    throw error;
  }
}

/** Every block, top to bottom, the yes branch before the no branch. */
export function allBlocks(flow: readonly Block[]): Block[] {
  return flow.flatMap((block) =>
    block.type === 'condition' ? [block, ...allBlocks(block.yes), ...allBlocks(block.no)] : [block],
  );
}
export const findBlock = (flow: readonly Block[], id: string) =>
  allBlocks(flow).find((block) => block.id === id);
/** The number a person sees on each block. */
export const numbering = (flow: readonly Block[]): Map<string, number> =>
  new Map(allBlocks(flow).map((block, index) => [block.id, index + 1]));

export const givesResult = ({ type }: Block) =>
  type === 'agent' || type === 'read' || type === 'session' || type === 'review';

/** The blocks that run before this one, in the order they run. */
function blocksBefore(flow: readonly Block[], id: string): Block[] {
  const walk = (list: readonly Block[], before: Block[]): Block[] | undefined => {
    const seen = [...before];
    for (const block of list) {
      if (block.id === id) return seen;
      if (block.type === 'condition') {
        const found = walk(block.yes, seen) ?? walk(block.no, seen);
        if (found) return found;
      }
      seen.push(block);
    }
    return undefined;
  };
  return walk(flow, []) ?? [];
}
/** Those of them that have a result. */
export const earlierResults = (flow: readonly Block[], id: string): Block[] =>
  blocksBefore(flow, id).filter(givesResult);

/** Where a block is: its list and its place in it. */
export function placeOf(flow: readonly Block[], id: string): Spot | undefined {
  const walk = (list: readonly Block[], parent: string, branch: Branch): Spot | undefined => {
    for (const [index, block] of list.entries()) {
      if (block.id === id) return { parent, branch, index };
      if (block.type !== 'condition') continue;
      const found = walk(block.yes, block.id, 'yes') ?? walk(block.no, block.id, 'no');
      if (found) return found;
    }
    return undefined;
  };
  return walk(flow, '', 'yes');
}
export function listAt(flow: readonly Block[], { parent, branch }: Spot): readonly Block[] {
  if (!parent) return flow;
  const block = findBlock(flow, parent);
  return block?.type === 'condition' ? block[branch] : [];
}
function editList(flow: Block[], spot: Spot, change: (list: Block[]) => Block[]): Block[] {
  if (!spot.parent) return change(flow);
  return flow.map((block) => {
    if (block.type !== 'condition') return block;
    if (block.id === spot.parent) return { ...block, [spot.branch]: change(block[spot.branch]) };
    return {
      ...block,
      yes: editList(block.yes, spot, change),
      no: editList(block.no, spot, change),
    };
  });
}

/** What may go there: a change ends its branch, so nothing may follow it. */
export function canInsert(flow: readonly Block[], spot: Spot, type: BlockType): boolean {
  const list = listAt(flow, spot);
  if (spot.index < 0 || spot.index > list.length || allBlocks(flow).length >= flowLimits.blocks)
    return false;
  const before = list[spot.index - 1];
  if (before && endsList(before.type)) return false;
  return type !== 'change' || spot.index === list.length;
}

/** A condition put between two blocks takes what follows into its yes branch. */
export function insertBlock(flow: Block[], spot: Spot, block: Block): Block[] {
  if (!canInsert(flow, spot, block.type)) return flow;
  return editList(flow, spot, (list) => {
    const [head, tail] = [list.slice(0, spot.index), list.slice(spot.index)];
    if (block.type === 'condition') return [...head, { ...block, yes: [...block.yes, ...tail] }];
    return [...head, block, ...tail];
  });
}

/** `keep` puts the blocks of one branch in the place of a removed condition. */
export function removeBlock(flow: Block[], id: string, keep?: Branch): Block[] {
  const spot = placeOf(flow, id);
  if (!spot) return flow;
  return editList(flow, spot, (list) =>
    list.flatMap((block) => {
      if (block.id !== id) return [block];
      return block.type === 'condition' && keep ? block[keep] : [];
    }),
  );
}

export function canMove(flow: readonly Block[], id: string, step: -1 | 1): boolean {
  const spot = placeOf(flow, id);
  if (!spot) return false;
  const list = listAt(flow, spot);
  const [block, other] = [list[spot.index], list[spot.index + step]];
  return !!other && !endsList(block.type) && !endsList(other.type);
}
export function moveBlock(flow: Block[], id: string, step: -1 | 1): Block[] {
  if (!canMove(flow, id, step)) return flow;
  const spot = placeOf(flow, id)!;
  return editList(flow, spot, (list) => {
    const next = [...list];
    [next[spot.index], next[spot.index + step]] = [next[spot.index + step], next[spot.index]];
    return next;
  });
}

export function replaceBlock(flow: Block[], changed: Block): Block[] {
  const spot = placeOf(flow, changed.id);
  if (!spot) return flow;
  return editList(flow, spot, (list) =>
    list.map((block) => (block.id === changed.id ? changed : block)),
  );
}

export function emptyBlock(type: BlockType, id: string, agentId: string): Block {
  switch (type) {
    case 'agent':
      return { id, type, agentId, instruction: '', web: '' };
    case 'read':
    case 'change':
      return { id, type, connection: '', service: '', tool: '', args: {} };
    case 'condition':
      return { id, type, test: 'contains', value: '', agentId, yes: [], no: [] };
    case 'task':
      return { id, type, title: '' };
    case 'notify':
    case 'comment':
    case 'approve':
      return { id, type, text: '' };
    case 'session':
      return { id, type, agentId, instruction: '' };
    case 'review':
      return { id, type, agentId };
  }
}

/* References to earlier results: `{{blockId}}` in storage, `[Result 2]` on screen. */
const stored = /\{\{([a-z0-9-]{1,40})\}\}/g;
export const references = (text: string) => [...text.matchAll(stored)].map((match) => match[1]);
/** One pass, so a result that itself holds braces stays plain text. */
export const fillReferences = (text: string, value: (id: string) => string) =>
  text.replace(stored, (_, id: string) => value(id));
export const shownText = (text: string, numbers: ReadonlyMap<string, number>) =>
  fillReferences(text, (id) =>
    numbers.has(id)
      ? `[Result ${numbers.get(id)}]`
      : id === eventId
        ? '[Event]'
        : '[Missing result]',
  );
export function storedText(text: string, numbers: ReadonlyMap<string, number>): string {
  const ids = new Map([...numbers].map(([id, number]) => [number, id]));
  return text
    .replace(/\[Result (\d{1,3})\]/g, (whole, number: string) => {
      const id = ids.get(Number(number));
      return id ? `{{${id}}}` : whole;
    })
    .replaceAll('[Event]', `{{${eventId}}}`)
    .replaceAll('[Missing result]', '{{missing}}');
}

/** The texts of a block that may refer to earlier results. */
export function blockTexts(block: Block): string[] {
  switch (block.type) {
    case 'agent':
    case 'session':
      return [block.instruction];
    case 'review':
      return [];
    case 'read':
    case 'change':
      return Object.values(block.args);
    case 'condition':
      return [block.value];
    case 'task':
      return [block.title];
    case 'notify':
    case 'comment':
    case 'approve':
      return [block.text];
  }
}

export const readableName = (name: string) => {
  const words = name
    .replace(/([a-z\d])([A-Z])/g, '$1 $2')
    .replace(/[_.\-\s]+/g, ' ')
    .trim()
    .toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
};

export interface SchemaField {
  key: string;
  label: string;
  type: string;
  required: boolean;
  description: string;
  options?: string[];
}
export function schemaFields(schema: Record<string, unknown> | undefined): SchemaField[] {
  const properties = isRecord(schema?.properties) ? schema.properties : {};
  const required: unknown[] = Array.isArray(schema?.required) ? schema.required : [];
  return Object.entries(properties)
    .filter(([key]) => key.length <= flowLimits.name && !unsafeKeys.has(key))
    .slice(0, flowLimits.args)
    .map(([key, value]) => {
      const spec = isRecord(value) ? value : {};
      const types: unknown[] = Array.isArray(spec.type) ? spec.type : [spec.type];
      const type = types.find((entry) => typeof entry === 'string' && entry !== 'null');
      const options = Array.isArray(spec.enum)
        ? spec.enum.filter((entry): entry is string => typeof entry === 'string').slice(0, 100)
        : [];
      return {
        key,
        label: readableName(key),
        type: typeof type === 'string' ? type : 'string',
        required: required.includes(key),
        description: typeof spec.description === 'string' ? spec.description.slice(0, 300) : '',
        ...(options.length ? { options } : {}),
      };
    });
}

export interface FlowContext {
  agents: ReadonlySet<string>;
  /** Not loaded yet means nothing about services is checked. */
  services?: readonly FlowService[] | undefined;
  /** What starts a workflow of a project. Missing for an ordinary automation. */
  on?: 'issue' | 'pull' | 'label' | 'failed' | 'hand';
}

function problemOf(flow: readonly Block[], block: Block, context: FlowContext): string {
  const earlier = earlierResults(flow, block.id);
  const known = new Set(earlier.map((entry) => entry.id));
  const started = !!context.on && context.on !== 'hand';
  if (started) known.add(eventId);
  if (blockTexts(block).some((text) => references(text).some((id) => !known.has(id))))
    return 'It uses a result that does not come before it.';
  switch (block.type) {
    case 'agent':
      if (!context.agents.has(block.agentId)) return 'Pick an agent.';
      return block.instruction.trim() ? '' : 'Say what the agent should do.';
    case 'read':
    case 'change': {
      if (!block.connection) return 'Pick a service.';
      const service = context.services?.find((entry) => entry.id === block.connection);
      if (context.services && !service)
        return `${block.service || 'The service'} was removed. Pick another service.`;
      if (!block.tool) return 'Pick a tool.';
      if (!service || service.failed) return '';
      const tool = service.tools.find((entry) => entry.name === block.tool);
      if (!tool || tool.readOnly !== (block.type === 'read'))
        return 'This tool is not available any more. Pick another one.';
      const missing = schemaFields(tool.inputSchema).find(
        (field) => field.required && !block.args[field.key]?.trim(),
      );
      return missing ? `Fill in ${missing.label}.` : '';
    }
    case 'condition':
      if (!earlier.length && !started)
        return 'There is no earlier result to check. Put a read or agent block before it.';
      if (block.test === 'empty' || block.test === 'filled') return '';
      if (block.test === 'question' && !context.agents.has(block.agentId)) return 'Pick an agent.';
      if (block.value.trim()) return '';
      return block.test === 'question' ? 'Ask a question.' : 'Say what to look for.';
    case 'task':
      return block.title.trim() ? '' : 'Give the task a title.';
    case 'notify':
      return block.text.trim() ? '' : 'Write what the notification says.';
    case 'session':
      if (!context.agents.has(block.agentId)) return 'Pick an agent.';
      if (!block.instruction.trim()) return 'Say what the agent should do.';
      // Anybody can open those, and work on the code costs time and reads their words.
      return (context.on === 'issue' || context.on === 'pull') &&
        !blocksBefore(flow, block.id).some(({ type }) => type === 'approve')
        ? 'Anyone can open one. Put “Ask me first” before it, or start on a label.'
        : '';
    case 'review':
      if (context.on !== 'pull') return 'It works only when a pull request starts this.';
      return context.agents.has(block.agentId) ? '' : 'Pick an agent.';
    case 'comment':
      if (context.on === 'hand' || context.on === 'failed')
        return 'Nothing to comment on. Start with an issue or a pull request.';
      return block.text.trim() ? '' : 'Write the comment, or add a result to it.';
    case 'approve':
      return block.text.trim() ? '' : 'Write what you want to be asked.';
  }
}

/** What is missing, by block. The empty key stands for the flow as a whole. */
export function flowProblems(flow: readonly Block[], context: FlowContext): Map<string, string> {
  const found = new Map<string, string>();
  if (!flow.length) found.set('', 'Add at least one block.');
  for (const block of allBlocks(flow)) {
    const problem = problemOf(flow, block, context);
    if (problem) found.set(block.id, problem);
  }
  return found;
}

export const blockNames: Record<BlockType, string> = {
  agent: 'Ask an agent',
  read: 'Read from a service',
  change: 'Change in a service',
  condition: 'Condition',
  task: 'Add a task',
  notify: 'Notify me',
  session: 'Work on the code',
  review: 'Read the changes',
  comment: 'Comment on GitHub',
  approve: 'Ask me first',
};

export interface FlowNames {
  agents: readonly { id: string; name: string }[];
  services?: readonly FlowService[] | undefined;
}

/** One line about a block, built from what the person set and never from results. */
export function blockSummary(
  flow: readonly Block[],
  block: Block,
  { agents, services }: FlowNames,
): string {
  const numbers = numbering(flow);
  const short = (text: string) => {
    const line = shownText(text, numbers).replace(/\s+/g, ' ').trim();
    return line.length > 90 ? line.slice(0, 89) + '…' : line;
  };
  const agent = (id: string) => agents.find((entry) => entry.id === id)?.name ?? 'An agent';
  switch (block.type) {
    case 'agent':
      return `${agent(block.agentId)}: ${short(block.instruction) || 'nothing to do yet'}`;
    case 'read':
    case 'change': {
      const service = services?.find((entry) => entry.id === block.connection);
      const tool = service?.tools.find((entry) => entry.name === block.tool);
      const what = tool?.title || readableName(block.tool) || 'No tool yet';
      const where = service?.name ?? block.service;
      return short(where ? `${what} in ${where}` : what);
    }
    case 'condition':
      if (block.test === 'question') return `Is it so: ${short(block.value) || '?'}`;
      if (block.test === 'empty') return 'If the result is empty';
      if (block.test === 'filled') return 'If the result is not empty';
      return `If the result ${block.test === 'contains' ? 'contains' : 'does not contain'} “${short(block.value)}”`;
    case 'task':
      return `Add the task “${short(block.title)}”`;
    case 'notify':
      return `Notify: ${short(block.text)}`;
    case 'session':
      return `${agent(block.agentId)}: ${short(block.instruction) || 'nothing to do yet'}`;
    case 'review':
      return `${agent(block.agentId)} reads what the pull request changes`;
    case 'comment':
      return short(block.text) || 'Nothing to say yet';
    case 'approve':
      return short(block.text) || 'No question yet';
  }
}

export interface FlowLine {
  id: string;
  number: number;
  depth: number;
  /** Starts a branch of the condition above. */
  branch?: Branch;
  text: string;
}
/** The blocks as a flat list with their depth, for places that only show them. */
export function flowLines(flow: readonly Block[], names: FlowNames): FlowLine[] {
  const numbers = numbering(flow);
  const walk = (list: readonly Block[], depth: number, branch?: Branch): FlowLine[] =>
    list.flatMap((block, index) => [
      {
        id: block.id,
        number: numbers.get(block.id)!,
        depth,
        ...(branch && !index ? { branch } : {}),
        text: blockSummary(flow, block, names),
      },
      ...(block.type === 'condition'
        ? [...walk(block.yes, depth + 1, 'yes'), ...walk(block.no, depth + 1, 'no')]
        : []),
    ]);
  return walk(flow, 0);
}

/** Kept as the instruction of the automation, so whatever does not know blocks can still show it. */
export const flowSummary = (flow: readonly Block[], names: FlowNames) =>
  flowLines(flow, names)
    .map(
      ({ number, depth, branch, text }) =>
        `${'  '.repeat(Math.min(depth, 6))}${number}. ${branch ? (branch === 'yes' ? 'Yes: ' : 'No: ') : ''}${text}`,
    )
    .join('\n')
    .slice(0, flowLimits.instruction);

/**
 * The blocks an agent described. Services and tools it names must be in the list, otherwise the
 * block stays incomplete. Nothing is guessed.
 */
export function draftFlow(
  steps: unknown,
  {
    agentId,
    services = [],
    newId,
  }: { agentId: string; services?: readonly FlowService[] | undefined; newId: () => string },
): Block[] | undefined {
  const ids = new Map<string, string>();
  let count = 0;
  const text = (value: unknown, most: number) =>
    (typeof value === 'string' ? value : '')
      .trim()
      .replace(/\{\{([^{}]{0,60})\}\}/g, (_, name: string) => `{{${ids.get(name) ?? 'missing'}}}`)
      .slice(0, most);
  const bad = Symbol();
  const list = (entries: unknown): Block[] => {
    if (entries === undefined) return [];
    if (!Array.isArray(entries) || entries.length > flowLimits.blocks) throw bad;
    return entries.map((entry: unknown) => block(entry));
  };
  const block = (entry: unknown): Block => {
    if (!isRecord(entry) || ++count > flowLimits.blocks) throw bad;
    const id = newId();
    if (typeof entry.id === 'string' || typeof entry.id === 'number') ids.set(String(entry.id), id);
    switch (entry.type) {
      case 'agent':
        return {
          id,
          type: 'agent',
          agentId,
          instruction: text(entry.instruction, flowLimits.instruction),
          web: entry.browser === true ? 'browser' : entry.web === true ? 'search' : '',
        };
      case 'read':
      case 'change': {
        const service = services.find((item) => item.id === entry.service);
        const tool = service?.tools.find(
          (item) => item.name === entry.tool && item.readOnly === (entry.type === 'read'),
        );
        const given = isRecord(entry.args) ? entry.args : {};
        const known = schemaFields(tool?.inputSchema);
        const args = Object.entries(given)
          .filter(([key]) => known.some((field) => field.key === key))
          .map(([key, value]) => [
            key,
            text(typeof value === 'string' ? value : JSON.stringify(value), flowLimits.value),
          ]);
        return {
          id,
          type: entry.type,
          connection: service?.id ?? '',
          service: service?.name.slice(0, flowLimits.name) ?? '',
          tool: tool?.name.slice(0, 180) ?? '',
          args: Object.fromEntries(args),
        };
      }
      case 'if': {
        const test = conditionTests.find((known) => known === entry.test) ?? 'contains';
        const value = text(entry.value, flowLimits.text);
        return {
          id,
          type: 'condition',
          test,
          value,
          agentId,
          yes: list(entry.then),
          no: list(entry.else),
        };
      }
      case 'task':
        return { id, type: 'task', title: text(entry.title, flowLimits.text) };
      case 'notify':
        return { id, type: 'notify', text: text(entry.text, flowLimits.text) };
      default:
        throw bad;
    }
  };
  try {
    const flow = list(steps);
    return flow.length ? decodeFlow(flow) : undefined;
  } catch (error) {
    if (error === bad) return undefined;
    throw error;
  }
}

const catalogLimit = 4000;
/** The only services and tools a drafting agent may name. */
export function serviceList(services: readonly FlowService[]): string {
  const lines: string[] = [];
  let size = 0;
  for (const service of services) {
    for (const tool of service.tools) {
      const fields = schemaFields(tool.inputSchema)
        .map((field) => field.key + (field.required ? '*' : ''))
        .join(', ');
      const line = `- service "${service.id}" (${service.name}), type "${tool.readOnly ? 'read' : 'change'}", tool "${tool.name}", args: ${fields || 'none'}`;
      if (size + line.length > catalogLimit) return lines.join('\n');
      size += line.length + 1;
      lines.push(line);
    }
  }
  return lines.join('\n');
}
