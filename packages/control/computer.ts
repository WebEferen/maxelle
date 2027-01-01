import { spawn, type ChildProcess } from 'node:child_process';
import { createInterface } from 'node:readline';
import { setTimeout as pause } from 'node:timers/promises';
import { ApiError } from '../integrations/errors.js';
import { isObject, type JsonObject } from '../integrations/contracts.js';
import { ToolError, type ControlContext, type ControlTool } from './contracts.js';
import { isSecretField, looksLasting } from './guard.js';
import { pictureFile } from './picture-file.js';
import type { Input } from '../cloud-computer/protocol.js';
import type { LiveTarget, LiveVideo } from './live.js';
import type { VideoFrame } from '../sync/live-wire.js';

const maxActions = 12;
/** The app asks for the state several times a second and then needs a moment to hide. */
const clearMs = 900;
/** How long a press may take to show. Asking the model again takes longer. */
const showsMs = 800;
const text = (value: unknown): string => (typeof value === 'string' ? value : '');

interface Item {
  ref: number;
  role: string;
  name: string;
}
const permissionErrors: Record<string, string> = {
  'permission:film':
    'Maxelle may not record the screen yet. On your computer, turn on Screen Recording in Settings, Permissions.',
  'permission:accessibility':
    'Maxelle needs access to Accessibility first. Turn it on in Settings, Permissions.',
  'permission:screen':
    'There is no access to Screen Recording. Work with the text of the screen instead.',
};
/** In these apps Enter sends what was written. */
const messengers =
  /mail|outlook|slack|discord|whatsapp|telegram|signal|messenger|messages|wiadomo[sś]ci|teams|thunderbird|spark/i;

/** The helper of a computer somewhere else. */
export interface RemoteApps {
  call(op: string, args: JsonObject): Promise<unknown>;
  close(): void;
}

export class Computer {
  #child?: ChildProcess;
  #waiting = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>();
  #next = 0;
  #items = new Map<number, Item>();
  #app = '';
  #seen = '';
  #pointed = new Set<string>();
  #touched = () => {};
  #video?: { frame(frame: VideoFrame): void; ended(why: string): void };

  #remote?: Promise<RemoteApps>;

  readonly #executable: string | (() => Promise<RemoteApps>) | undefined;
  readonly #escape: () => void;
  readonly #launch: string[];
  readonly #turn: <T>(work: () => Promise<T>) => Promise<T>;

  constructor(
    executable: string | (() => Promise<RemoteApps>) | undefined,
    escape: () => void,
    launch: string[] = ['--maxelle-control'],
    /** Waits while the person is in control from a phone. */
    turn: <T>(work: () => Promise<T>) => Promise<T> = (work) => work(),
  ) {
    this.#turn = turn;
    this.#executable = executable;
    this.#escape = escape;
    this.#launch = launch;
  }

  #process(): ChildProcess {
    if (this.#child && this.#child.exitCode === null) return this.#child;
    if (typeof this.#executable !== 'string')
      throw new ApiError(503, 'Controlling this computer works in the desktop app.');
    const child = spawn(this.#executable, this.#launch, {
      stdio: ['pipe', 'pipe', 'ignore'],
      windowsHide: true,
    });
    const gone = () => {
      for (const { reject } of this.#waiting.values())
        reject(new ToolError('Control of this computer stopped.'));
      this.#waiting.clear();
      if (this.#child === child) this.#child = undefined;
      this.#videoEnded('The picture of the screen stopped.');
    };
    child.once('error', gone);
    child.once('exit', gone);
    child.stdin.on('error', gone);
    createInterface({ input: child.stdout }).on('line', (line) => {
      let message: unknown;
      try {
        message = JSON.parse(line);
      } catch {
        return;
      }
      if (!isObject(message)) return;
      if (message.event === 'escape') return this.#escape();
      if (message.event === 'touched') return this.#touched();
      if (message.event === 'video')
        return this.#video?.frame({
          n: Number(message.n),
          width: Number(message.width),
          height: Number(message.height),
          key: message.key === true,
          data: Buffer.from(text(message.data), 'base64'),
        });
      if (message.event === 'video-end') return this.#videoEnded(text(message.error));
      const waiter = this.#waiting.get(Number(message.id));
      this.#waiting.delete(Number(message.id));
      const problem = text(message.error);
      if (problem) waiter?.reject(new ToolError(permissionErrors[problem] ?? problem));
      else waiter?.resolve(message.ok);
    });
    return (this.#child = child);
  }

  #call(op: string, args: JsonObject = {}): Promise<unknown> {
    return this.#turn(() => this.#ask(op, args));
  }
  async #ask(op: string, args: JsonObject): Promise<unknown> {
    if (typeof this.#executable === 'function')
      return (await (this.#remote ??= this.#executable())).call(op, args);
    const { stdin } = this.#process();
    const id = ++this.#next;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#waiting.delete(id);
        reject(new ToolError('The computer did not answer in time.'));
      }, 20_000);
      const settle =
        <T>(next: (value: T) => void) =>
        (value: T) => {
          clearTimeout(timer);
          next(value);
        };
      this.#waiting.set(id, { resolve: settle(resolve), reject: settle(reject) });
      stdin?.write(JSON.stringify({ ...args, id, op }) + '\n');
    });
  }

  /** Fails early with words the person understands when the system has not allowed control. */
  async prepare(): Promise<void> {
    try {
      await this.#call('apps');
    } catch (error) {
      if (error instanceof ApiError) throw error;
      throw new ApiError(403, error instanceof Error ? error.message : 'Control is unavailable.');
    }
  }

  async look(): Promise<string> {
    return (this.#seen = await this.#read());
  }
  /** The same once what was done shows. A window that has just opened is still filling up. */
  async lookAfter(opened: boolean): Promise<string> {
    const before = this.#seen;
    const end = Date.now() + showsMs;
    for (let last = ''; ; ) {
      await pause(90);
      const now = await this.look();
      if ((now !== before && (!opened || now === last)) || Date.now() > end) return now;
      last = now;
    }
  }
  async #read(): Promise<string> {
    const seen = await this.#call('look');
    this.#items.clear();
    if (!isObject(seen)) return 'The screen could not be read.';
    this.#app = text(seen.app);
    if (seen.closed) {
      const apps = await this.#call('apps').catch(() => []);
      return `${this.#app} is in front and is off limits. Open the app you need.\nRunning apps: ${Array.isArray(apps) ? apps.join(', ') : ''}`;
    }
    const lines = (Array.isArray(seen.items) ? seen.items : []).filter(isObject).map((item) => {
      if (!item.ref) return text(item.text);
      const [ref, role, name] = [Number(item.ref), text(item.role), text(item.name)];
      this.#items.set(ref, { ref, role, name });
      const state = [item.off ? 'off' : '', item.focused ? 'focused' : ''].filter(Boolean);
      return (
        `[${ref}] ${role} "${name}"` +
        (item.value ? ` = ${text(item.value)}` : '') +
        (state.length ? ` (${state.join(', ')})` : '')
      );
    });
    return [
      `App: ${this.#app}`,
      `Window: ${text(seen.window)}`,
      ...lines,
      ...(seen.cut ? ['(More here. Scroll or use the search of the app.)'] : []),
    ].join('\n');
  }

  async #permit(context: ControlContext, question: string, minor = false): Promise<void> {
    const allowed = await context.ask({
      kind: 'approve',
      text: question,
      ...(minor ? { minor } : {}),
    });
    if (!allowed)
      throw new ToolError('The person said no to this step. Do not try it another way.');
    await this.resume();
  }
  /** Answering happens in a window of Maxelle, so the app has to come back. */
  async resume(): Promise<void> {
    await this.#call('resume').catch(() => {});
    await pause(150);
  }

  async act(action: JsonObject, context: ControlContext): Promise<void> {
    const ref = Number(action.ref ?? 0);
    const item = this.#items.get(ref);
    if (ref && !item) throw new ToolError(`There is no element ${ref}. Look again.`);
    const label = item?.name || item?.role || '';
    switch (action.do) {
      case 'open':
        context.step('Opening ' + text(action.app));
        await this.#call('open', { name: text(action.app) });
        this.#items.clear();
        return;
      case 'click':
        if (!item) {
          const { x, y } = action;
          if (typeof x !== 'number' || typeof y !== 'number')
            throw new ToolError('Give ref, or x and y from the last screenshot.');
          if (!this.#pointed.has(this.#app))
            await this.#permit(context, `Click by position in ${this.#app || 'this app'}?`, true);
          this.#pointed.add(this.#app);
          context.step(`Clicking in ${this.#app}`);
          await this.#call('point', { x, y, double: action.double === true });
          return;
        }
        if (looksLasting(item.name) && item.role !== 'row')
          await this.#permit(context, `Click "${label}" in ${this.#app}?`);
        context.step(`Clicking "${label}"`);
        await this.#call('press', { ref, double: action.double === true });
        return;
      case 'type':
        if (item && isSecretField(item.role, item.name))
          throw new ToolError('Only the person fills in this field. Use hand_over.');
        if (item && !/^(?:textbox|combobox|stepper|row)$/.test(item.role))
          throw new ToolError(`Element ${ref} is a ${item.role}, not a text field.`);
        context.step(label ? `Typing into "${label}"` : 'Typing');
        await this.#call('type', { ref, text: text(action.text), add: action.add === true });
        if (action.enter) await this.#key('enter', context);
        return;
      case 'key':
        await this.#key(text(action.key), context);
        return;
      case 'scroll':
        await this.#call('scroll', { ref, screens: Number(action.screens ?? 1) || 1 });
        return;
      case 'wait':
        await pause(Math.min(10, Math.max(0, Number(action.seconds ?? 1))) * 1000);
        return;
      default:
        throw new ToolError('Unknown action.');
    }
  }
  async #key(key: string, context: ControlContext): Promise<void> {
    const sends = /enter|return/i.test(key) && messengers.test(this.#app);
    const deletes = /delete|backspace/i.test(key) && /cmd|ctrl|shift/i.test(key);
    if (sends) await this.#permit(context, `Send this in ${this.#app}?`);
    else if (deletes) await this.#permit(context, `Press ${key} in ${this.#app}? It can delete.`);
    context.step(`Pressing ${key}`);
    await this.#call('key', { key });
  }

  async screenshot(): Promise<string> {
    const taken = await this.#call('screenshot');
    return isObject(taken) ? text(taken.image) : '';
  }
  /** The whole screen for the person, whatever app is in front. No agent gets it. */
  async film(width: number): Promise<string> {
    const taken = await this.#call('film', { width });
    return isObject(taken) ? text(taken.image) : '';
  }
  #videoEnded(why: string): void {
    const video = this.#video;
    this.#video = undefined;
    video?.ended(why);
  }
  /** The same as a video, for the person alone. Nothing when this system cannot make one. */
  async video(
    width: number,
    frame: (frame: VideoFrame) => void,
    ended: (why: string) => void,
  ): Promise<LiveVideo | undefined> {
    const mine = { frame, ended };
    this.#video = mine;
    const tell = (op: string, args: JsonObject = {}) => {
      if (this.#video === mine) void this.#call(op, args).catch(() => {});
    };
    try {
      await this.#call('video_start', { width });
    } catch (error) {
      if (this.#video === mine) this.#video = undefined;
      if (error instanceof Error && error.message === 'video:none') return undefined;
      throw error;
    }
    return {
      seen: (n) => tell('video_seen', { n }),
      renew: () => tell('video_renew'),
      stop: () => {
        tell('video_stop');
        if (this.#video === mine) this.#video = undefined;
      },
    };
  }
  /** `touched`: the person at the computer did something. */
  async phoneStarts(touched: () => void): Promise<void> {
    this.#touched = touched;
    await this.#call('phone_start');
  }
  async phoneStops(): Promise<void> {
    this.#touched = () => {};
    if (this.#child) await this.#call('phone_stop');
  }
  /** What is at this point, or has the keyboard. */
  async phoneTarget(at?: { x: number; y: number }): Promise<LiveTarget | undefined> {
    const found = await this.#call(at ? 'phone_at' : 'phone_focused', { ...at });
    if (!isObject(found)) return undefined;
    const app = text(found.app);
    if (found.closed) throw new ToolError(`${app || 'This'} can be used only at the computer.`);
    return { role: text(found.role), name: text(found.name), app };
  }
  async phoneInput(input: Input): Promise<void> {
    await this.#call('phone_input', { input });
  }
  async saveScreenshot(path: string): Promise<void> {
    await this.#call('save_screenshot', { path });
  }
  close(): void {
    void this.#remote?.then((remote) => remote.close()).catch(() => {});
    this.#remote = undefined;
    this.#child?.stdin?.end();
    this.#child = undefined;
    this.#pointed.clear();
  }
}

export function computerTools(computer: Computer): ControlTool[] {
  return [
    {
      name: 'computer',
      description:
        'Acts in the apps of this computer and returns what the front window shows now, with a number for every control. ' +
        'Send everything you can foresee in one call, and never open alone: {"actions":[{"do":"open","app":"Notes"},{"do":"key","key":"cmd+n"},{"do":"type","text":"Hello"}]}. ' +
        'Without ref, type writes where the cursor is. ' +
        'Every call waits for the window and shows it once it has come to rest, so do not add a wait. Send an empty list just to look.',
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        required: ['actions'],
        properties: {
          actions: {
            type: 'array',
            maxItems: maxActions,
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['do'],
              properties: {
                do: {
                  type: 'string',
                  enum: ['open', 'click', 'type', 'key', 'scroll', 'wait'],
                },
                app: { type: 'string', description: 'For open: the name of the app.' },
                ref: { type: 'integer', description: 'Number of the control.' },
                double: { type: 'boolean', description: 'For click.' },
                x: { type: 'number', description: 'For click without ref, from a screenshot.' },
                y: { type: 'number', description: 'For click without ref, from a screenshot.' },
                text: { type: 'string', description: 'For type. Replaces what is there.' },
                add: { type: 'boolean', description: 'For type: add at the end instead.' },
                enter: { type: 'boolean', description: 'For type: press Enter afterwards.' },
                key: { type: 'string', description: 'For key, such as cmd+n, escape or down.' },
                screens: { type: 'number', description: 'For scroll. Negative goes up.' },
                seconds: { type: 'number', description: 'For wait.' },
              },
            },
          },
        },
      },
      async run(args, context) {
        const actions = Array.isArray(args.actions) ? args.actions.slice(0, maxActions) : [];
        let done = 0;
        let opened = false;
        let problem = '';
        for (const action of actions) {
          context.signal.throwIfAborted();
          if (!isObject(action)) throw new ToolError('Every action is an object.');
          try {
            await computer.act(action, context);
            opened ||= action.do === 'open';
            done++;
          } catch (error) {
            if (context.signal.aborted) throw error;
            problem = `Action ${done + 1} (${text(action.do)}) failed: ${error instanceof Error ? error.message : 'unknown error'} ${done} of ${actions.length} actions were done.\n`;
            break;
          }
        }
        context.signal.throwIfAborted();
        return { text: problem + (await (done ? computer.lookAfter(opened) : computer.look())) };
      },
    },
    {
      name: 'computer_screenshot',
      description:
        'A picture of the screen. Slow. Only when the list of controls does not show what you need.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      async run(_args, context) {
        context.step('Looking at the screen');
        return { text: 'The screen as a picture:', image: await computer.screenshot() };
      },
    },
    {
      name: 'save_screenshot',
      description:
        'Saves a picture of the whole screen as a PNG file for the user and returns where it is. Use it when they ask for a screenshot. Nothing has to be opened first, so the screen stays as they left it.',
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          folder: {
            type: 'string',
            description:
              'Folder inside the home folder, such as "Desktop" or "Documents/Reports". Desktop when left out.',
          },
          name: { type: 'string', description: 'File name without the ending.' },
        },
      },
      async run(args, context) {
        const path = await pictureFile(text(args.folder), text(args.name));
        context.step('Saving a picture of the screen');
        context.clear(true);
        try {
          await pause(clearMs);
          context.signal.throwIfAborted();
          await computer.saveScreenshot(path);
        } finally {
          context.clear(false);
        }
        return { text: 'Saved as ' + path };
      },
    },
  ];
}
