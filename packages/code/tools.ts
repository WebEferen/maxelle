import { lstat, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, relative } from 'node:path';
import type { JsonObject } from '../integrations/contracts.js';
import type { ToolAccess } from '../providers/registry.js';
import type { Copy } from './copy.js';
import { Refused, toolPath } from './paths.js';

export interface Workbench {
  copy: Copy;
  step(label: string): void;
  changed(): void;
  plan(steps: string[]): void;
  claim(summary: string): void;
  command(argv: string[], options: { network: boolean; seconds: number }): Promise<string>;
  start(name: string, argv: string[], network: boolean): Promise<string>;
  output(id: string): string;
  stop(id: string): string;
}

const maxFile = 2 * 1024 * 1024;
const maxRead = 40_000;
const maxListed = 500;
const maxMatches = 100;

const text = (value: unknown, name: string, max: number): string => {
  if (typeof value !== 'string' || value.length > max) throw new Refused(`Give "${name}" as text.`);
  return value;
};
const argvOf = (value: unknown): string[] => {
  if (
    !Array.isArray(value) ||
    !value.length ||
    value.length > 60 ||
    value.some((part) => typeof part !== 'string' || part.length > 4000 || part.includes('\0')) ||
    !value[0]
  )
    throw new Refused('Give "argv" as a list: the program and then each argument.');
  return value as string[];
};

interface Tool {
  name: string;
  description: string;
  inputSchema: JsonObject;
  run(args: JsonObject): Promise<string>;
}

const schema = (properties: JsonObject, required: string[] = []): JsonObject => ({
  type: 'object',
  properties,
  required,
});
const string = (description: string): JsonObject => ({ type: 'string', description });
const argvSchema: JsonObject = {
  type: 'array',
  items: { type: 'string' },
  description: 'The program and then each argument. There is no shell.',
};

async function readable(path: string): Promise<string> {
  const found = await lstat(path).catch(() => null);
  if (!found?.isFile()) throw new Refused('There is no such file.');
  if (found.size > maxFile) throw new Refused('This file is too large.');
  const data = await readFile(path);
  if (data.subarray(0, 8000).includes(0)) throw new Refused('This is not a text file.');
  return data.toString('utf8');
}

export function codeTools(bench: Workbench): Pick<ToolAccess, 'list' | 'call'> {
  const { copy } = bench;
  const at = async (value: unknown, writing = false) => {
    const path = await toolPath(copy.dir, value);
    if (writing && /(?:^|[\\/])node_modules(?:[\\/]|$)/i.test(relative(copy.dir, path)))
      throw new Refused('Installed packages are not edited.');
    return path;
  };
  const inFolder = async (folder: unknown) => {
    const files = await copy.files();
    if (folder === undefined || folder === '' || folder === '.') return files;
    const prefix = text(folder, 'folder', 1000).replace(/^\.\//, '').replace(/\/+$/, '') + '/';
    return files.filter((path) => path.startsWith(prefix));
  };
  const tools: Tool[] = [
    {
      name: 'list_files',
      description: 'Lists the files of the project, or of one folder in it.',
      inputSchema: schema({ folder: string('A folder, or nothing for all.') }),
      async run({ folder }) {
        const files = await inFolder(folder);
        bench.step('Listed the files');
        return (
          files.slice(0, maxListed).join('\n') +
            (files.length > maxListed ? `\n(and ${files.length - maxListed} more)` : '') ||
          'No files.'
        );
      },
    },
    {
      name: 'search_text',
      description: 'Finds lines that contain the text, ignoring case.',
      inputSchema: schema({ text: string('What to find.'), folder: string('Optional folder.') }, [
        'text',
      ]),
      async run(args) {
        const wanted = text(args.text, 'text', 400).toLowerCase();
        if (!wanted) throw new Refused('Say what to find.');
        const found: string[] = [];
        for (const file of await inFolder(args.folder)) {
          if (found.length >= maxMatches) break;
          const body = await at(file)
            .then(readable)
            .catch(() => '');
          body.split('\n').some((line, index) => {
            if (line.toLowerCase().includes(wanted))
              found.push(`${file}:${index + 1}: ${line.trim().slice(0, 200)}`);
            return found.length >= maxMatches;
          });
        }
        bench.step(`Searched for “${wanted.slice(0, 60)}”`);
        return found.join('\n') || 'Nothing found.';
      },
    },
    {
      name: 'read_file',
      description: 'Reads a part of a file. Lines are numbered from 1.',
      inputSchema: schema(
        {
          path: string('Relative to the project.'),
          from: { type: 'integer', description: 'First line.' },
          lines: { type: 'integer', description: 'How many, at most 400.' },
        },
        ['path'],
      ),
      async run(args) {
        const all = (await readable(await at(args.path))).split('\n');
        const from = Math.max(1, Math.trunc(Number(args.from)) || 1);
        const count = Math.min(400, Math.max(1, Math.trunc(Number(args.lines)) || 400));
        const part = all.slice(from - 1, from - 1 + count);
        bench.step(`Read ${String(args.path)}`);
        const body = part.join('\n').slice(0, maxRead);
        return `Lines ${from} to ${from + part.length - 1} of ${all.length}:\n${body}`;
      },
    },
    {
      name: 'replace_in_file',
      description:
        'Replaces one exact piece of a file. "old" must be there exactly once, with its spaces and line breaks.',
      inputSchema: schema(
        {
          path: string('Relative to the project.'),
          old: string('The text as it is now.'),
          new: string('What goes there.'),
        },
        ['path', 'old', 'new'],
      ),
      async run(args) {
        const path = await at(args.path, true);
        const before = await readable(path);
        const old = text(args.old, 'old', 200_000);
        const next = text(args.new, 'new', 200_000);
        const first = old ? before.indexOf(old) : -1;
        if (first < 0) throw new Refused('That text is not in the file. Read it again.');
        if (before.indexOf(old, first + 1) >= 0)
          throw new Refused('That text is there more than once. Give more around it.');
        const after = before.slice(0, first) + next + before.slice(first + old.length);
        if (after.length > maxFile) throw new Refused('The file would be too large.');
        await writeFile(path, after);
        bench.changed();
        bench.step(`Changed ${String(args.path)}`);
        return 'Replaced.';
      },
    },
    {
      name: 'create_file',
      description: 'Makes a new file. It does not overwrite one.',
      inputSchema: schema(
        { path: string('Relative to the project.'), content: string('The whole file.') },
        ['path', 'content'],
      ),
      async run(args) {
        const path = await at(args.path, true);
        const content = text(args.content, 'content', maxFile);
        await mkdir(dirname(path), { recursive: true });
        await writeFile(path, content, { flag: 'wx' }).catch((error: NodeJS.ErrnoException) => {
          if (error.code === 'EEXIST') throw new Refused('This file is there already.');
          throw error;
        });
        bench.changed();
        bench.step(`Created ${String(args.path)}`);
        return 'Created.';
      },
    },
    {
      name: 'delete_file',
      description: 'Deletes a file of the project.',
      inputSchema: schema({ path: string('Relative to the project.') }, ['path']),
      async run(args) {
        const path = await at(args.path, true);
        if (!(await lstat(path).catch(() => null))?.isFile())
          throw new Refused('There is no such file.');
        await rm(path);
        bench.changed();
        bench.step(`Deleted ${String(args.path)}`);
        return 'Deleted.';
      },
    },
    {
      name: 'run_command',
      description:
        'Runs a command in the project and waits for it to end. The person may be asked first. There is no network unless they allow it.',
      inputSchema: schema(
        {
          argv: argvSchema,
          seconds: { type: 'integer', description: 'Time limit, at most 600.' },
          network: { type: 'boolean', description: 'Only when it cannot work without.' },
        },
        ['argv'],
      ),
      run: (args) =>
        bench.command(argvOf(args.argv), {
          network: args.network === true,
          seconds: Math.min(600, Math.max(1, Math.trunc(Number(args.seconds)) || 120)),
        }),
    },
    {
      name: 'start_process',
      description:
        'Starts a program that keeps running, such as a development server. The person sees its output.',
      inputSchema: schema(
        {
          name: string('A short name for the person.'),
          argv: argvSchema,
          network: { type: 'boolean', description: 'Only when it cannot work without.' },
        },
        ['name', 'argv'],
      ),
      run: (args) =>
        bench.start(
          text(args.name, 'name', 80).replace(/\s+/g, ' ').trim() || 'Process',
          argvOf(args.argv),
          args.network === true,
        ),
    },
    {
      name: 'read_output',
      description: 'The newest output of a process you started.',
      inputSchema: schema({ process: string('Its id.') }, ['process']),
      run: async (args) => bench.output(text(args.process, 'process', 80)),
    },
    {
      name: 'stop_process',
      description: 'Stops a process you started.',
      inputSchema: schema({ process: string('Its id.') }, ['process']),
      run: async (args) => bench.stop(text(args.process, 'process', 80)),
    },
    {
      name: 'set_plan',
      description: 'Shows the person your plan as short steps. Send it again when it changes.',
      inputSchema: schema({ steps: { type: 'array', items: { type: 'string' } } }, ['steps']),
      async run({ steps }) {
        if (!Array.isArray(steps)) throw new Refused('Give "steps" as a list.');
        bench.plan(steps.slice(0, 12).map((step) => String(step).slice(0, 200)));
        return 'Shown.';
      },
    },
    {
      name: 'goal_reached',
      description: 'Say that the goal is reached. The check of the person still decides.',
      inputSchema: schema({ summary: string('What you did, in a few sentences.') }, ['summary']),
      async run({ summary }) {
        bench.claim(text(summary, 'summary', 4000));
        return 'Noted. Answer now in a few sentences.';
      },
    },
  ];
  // Vendor CLIs may call tools at the same time, and these share one folder.
  let queue: Promise<unknown> = Promise.resolve();
  return {
    list: tools,
    call(name, args) {
      const next = queue.then(async () => {
        const tool = tools.find((entry) => entry.name === name);
        if (!tool) return { text: 'There is no such tool.', failed: true };
        try {
          return { text: await tool.run(args) };
        } catch (error) {
          const said =
            error instanceof Refused ? error.message : 'The tool failed. Check what you gave it.';
          return { text: said.slice(0, 500), failed: true };
        }
      });
      queue = next.catch(() => {});
      return next;
    },
  };
}
