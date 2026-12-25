import { icon } from '@maxelle/design-system';
import type { Choice } from './mentions.js';

/** The "/word" being typed right before the caret, if any. Paths and dates are left alone. */
export function slashQuery(value: string, caret: number) {
  const found = /(?:^|\s)\/([\p{L}\p{N}_-]{0,60})$/u.exec(value.slice(0, caret));
  return found ? { start: caret - found[1].length - 1, query: found[1] } : null;
}

export interface ChatConnector {
  name: string;
  tools: { name: string; description: string }[];
  problem: string;
}

const surfaces = [
  ['browser', 'Use the browser', 'Find or do something on a website'],
  ['computer', 'Use this computer', 'Do something in your apps'],
  ['cloud', 'Use the cloud computer', 'Do something there while you work here'],
] as const;

const actions: (Omit<Choice, 'art'> & { words: string })[] = [
  { title: 'Model and context', detail: 'Provider, model and effort', command: 'panel-open' },
  { title: 'Memory', detail: 'What your agents remember', command: 'open-memory' },
  { title: 'Save as note', detail: 'Keep the draft without a reply', command: 'keep-note' },
  { title: 'Create task', detail: 'Turn the draft into a task', command: 'composer-task' },
  {
    title: 'Take notes of a meeting',
    detail: 'Write down a call on this computer',
    command: 'meeting-new',
  },
].map((item) => ({ ...item, words: item.title }));

const teamwork = {
  title: 'Work as a team',
  detail: 'One agent splits the work, they ask each other, you get one result',
  insert: 'Work on this as a team: ',
};

/** Work of a team first, then control, then integrations, then their tools, then what the "+" menu offers. */
export function slashChoices(
  connectors: readonly ChatConnector[],
  query: string,
  hasCloud = false,
): Choice[] {
  const wanted = query.toLocaleLowerCase();
  const fits = (...texts: string[]) =>
    texts.some((text) => text.toLocaleLowerCase().includes(wanted));
  const found: Choice[] = [];
  if (fits(teamwork.title, 'coordinate agents')) found.push({ ...teamwork, art: icon('team') });
  for (const [art, title, detail] of surfaces)
    if (fits(title) && (art !== 'cloud' || hasCloud))
      found.push({ title, detail, insert: title + ': ', art: icon(art) });
  for (const { name, problem } of connectors)
    if (fits(name))
      found.push({
        title: name,
        detail: problem || 'Ask it anything it can read',
        insert: `Use ${name}: `,
        art: icon('mcp'),
      });
  for (const { name, tools } of connectors)
    for (const tool of tools)
      if (fits(name, tool.name, tool.name.replace(/[_-]/g, ' ')))
        found.push({
          title: tool.name,
          detail: tool.description || name,
          hint: name,
          insert: `Use ${name} ${tool.name}: `,
          art: icon('custom'),
        });
  for (const { words, ...item } of actions)
    if (fits(words)) found.push({ ...item, art: icon('activity') });
  if (!connectors.length && fits('connect an integration'))
    found.push({
      title: 'Connect an integration',
      detail: 'Give your agents something to look things up in',
      command: 'open-integrations',
      art: icon('integrations'),
    });
  return found.slice(0, 40);
}
