import { isObject, type JsonObject } from '../integrations/contracts.js';
import { ToolError, type ControlContext, type ControlTool, type ToolOutput } from './contracts.js';
import { isSecretField, lastingStep, type Step } from './guard.js';
import type { LiveTarget } from './live.js';
import { pause, text, type PageView } from './page.js';

interface Place {
  x: number;
  y: number;
  shown: boolean;
  covered: string;
  role: string;
  name: string;
  hint: string;
  submits: boolean;
  fields: number;
  method: string;
  url: string;
}
export function webAddress(value: string): string {
  const typed = value.trim();
  const url = URL.parse(
    /^[a-z][a-z0-9+.-]*:/i.test(typed) && !/^[\w.-]+:\d/.test(typed) ? typed : 'https://' + typed,
  );
  if (!url || !['http:', 'https:'].includes(url.protocol))
    throw new ToolError('Only http and https addresses can be opened.');
  if (url.username || url.password)
    throw new ToolError('Addresses with a password are not opened.');
  return url.href;
}

export class Browser {
  #view: PageView;
  constructor(view: PageView) {
    this.#view = view;
  }

  async #settle(calm = 120, limit = 2500): Promise<void> {
    await pause(30);
    const quiet = () => this.#view.evaluate(`__maxelle.quiet(${calm}, ${limit})`).catch(() => {});
    await quiet();
    if (!this.#view.loaded) return;
    await this.#view.loaded(6000);
    await quiet();
  }

  async look(): Promise<string> {
    const page = await this.#view.evaluate('__maxelle.look()');
    if (!isObject(page)) return 'The page is empty.';
    const lines = Array.isArray(page.lines) ? page.lines.map(String) : [];
    const notes = this.#view.notes?.() ?? [];
    const tabs = await this.#view.tabs();
    return [
      ...notes,
      ...(tabs.length > 1
        ? [
            'Tabs: ' +
              tabs
                .map((tab, i) => `${i + 1}${tab.current ? ' (current)' : ''} ${tab.title}`)
                .join(', '),
          ]
        : []),
      `Page: ${text(page.title)} (${text(page.url)})`,
      `Screen ${Number(page.screen).toFixed(1)} of ${Number(page.screens).toFixed(1)}`,
      ...lines,
      ...(page.cut ? ['(More here. Scroll to see the rest.)'] : []),
    ].join('\n');
  }

  screenshot = (width?: number) => this.#view.screenshot(width);
  text = async () => text(await this.#view.evaluate('__maxelle.text()'));

  async #placeOf(ref: number): Promise<Place> {
    const place = await this.#view.evaluate(`__maxelle.place(${ref})`);
    if (!isObject(place)) throw new ToolError(`Element ${ref} is not on the page.`);
    return place as unknown as Place;
  }

  async #permit(context: ControlContext, place: Place, enter = false): Promise<void> {
    if (!lastingStep(place, enter)) return;
    const host = URL.parse(place.url)?.host;
    const allowed = await context.ask({
      kind: 'approve',
      text: `${enter ? 'Send this form' : `Click "${place.name || 'this button'}"`}${host ? ' on ' + host : ''}?`,
    });
    if (!allowed)
      throw new ToolError('The person said no to this step. Do not try it another way.');
  }

  async act(action: JsonObject, context: ControlContext): Promise<void> {
    const ref = Number(action.ref ?? 0);
    switch (action.do) {
      case 'open': {
        const url = webAddress(text(action.url));
        context.step('Opening ' + new URL(url).host);
        await this.#view.open(url, action.tab === true);
        await this.#settle(200, 6000);
        return;
      }
      case 'click': {
        const place = await this.#placeOf(ref);
        if (!place.shown) throw new ToolError(`Element ${ref} is hidden.`);
        if (place.covered) throw new ToolError(`Element ${ref} is covered by "${place.covered}".`);
        if (place.role === 'file') throw new ToolError('Files are not uploaded.');
        await this.#permit(context, place);
        context.step(`Clicking "${place.name || place.role}"`);
        // Asking can take a while and the page may have moved.
        const now = await this.#placeOf(ref);
        await this.#view.click(now.x, now.y);
        await this.#settle();
        return;
      }
      case 'type': {
        const place = await this.#placeOf(ref);
        if (isSecretField(place.role, place.name, place.hint))
          throw new ToolError('Only the person fills in this field. Use hand_over.');
        context.step(`Typing into "${place.name || 'the field'}"`);
        await this.#view.click(place.x, place.y);
        await this.#view.evaluate(`__maxelle.clear(${ref})`);
        const value = text(action.text);
        if (value) await this.#view.insert(value);
        else await this.#view.press('delete');
        if (action.enter) {
          await this.#permit(context, place, true);
          await this.#view.press('enter');
        }
        await this.#settle();
        return;
      }
      case 'select':
        context.step('Choosing ' + text(action.option));
        await this.#view.evaluate(
          `__maxelle.choose(${ref}, ${JSON.stringify(text(action.option))})`,
        );
        await this.#settle();
        return;
      case 'key':
        if (/enter|space/i.test(text(action.key))) {
          const place = await this.#view.evaluate('__maxelle.place(0)').catch(() => undefined);
          if (isObject(place))
            await this.#permit(context, place as unknown as Place, /enter/i.test(text(action.key)));
        }
        await this.#view.press(text(action.key));
        await this.#settle();
        return;
      case 'scroll':
        await this.#view.evaluate(`__maxelle.scroll(${ref}, ${Number(action.screens ?? 1) || 1})`);
        await this.#settle(80, 900);
        return;
      case 'back':
        await this.#view.evaluate('void history.back()');
        await this.#settle(200, 5000);
        return;
      case 'wait':
        await pause(Math.min(10, Math.max(0, Number(action.seconds ?? 1))) * 1000);
        return;
      case 'tab':
        await this.#view.choose(Number(action.index) - 1);
        return;
      case 'close_tab':
        await this.#view.closeTab(Number(action.index) - 1);
        return;
      default:
        throw new ToolError('Unknown action.');
    }
  }

  /** What a phone of the person would touch, or what has the keyboard. */
  async target(at?: { x: number; y: number }): Promise<LiveTarget | undefined> {
    const found = await this.#view.evaluate(
      at ? `__maxelle.at(${Number(at.x)}, ${Number(at.y)})` : '__maxelle.focused(true)',
    );
    if (!isObject(found)) return undefined;
    const app = URL.parse(text(found.url))?.host || 'the browser';
    // A frame from elsewhere hides what is in it.
    if (found.blind)
      return { role: at ? '' : 'textbox', name: 'this part of the page', app, sends: true };
    const step = found as unknown as Step & { hint: string; editable: boolean };
    const secret = isSecretField(step.role, step.name, step.hint);
    return {
      role: secret ? 'password' : step.editable ? 'textbox' : step.role,
      name: step.name,
      app,
      sends: lastingStep(step, !at),
    };
  }
  async tap({ x, y }: { x: number; y: number }): Promise<void> {
    const point = await this.#view.evaluate(`__maxelle.point(${Number(x)}, ${Number(y)})`);
    if (isObject(point)) await this.#view.click(Number(point.x), Number(point.y));
  }
  async wheel({ x, y, dy }: { x: number; y: number; dy: number }): Promise<void> {
    await this.#view.evaluate(`__maxelle.wheel(${Number(x)}, ${Number(y)}, ${Number(dy)})`);
  }
  /** An agent sees that the person filled the field in, and not with what. */
  async write(value: string): Promise<void> {
    await this.#view.evaluate('__maxelle.hide()');
    await this.#view.insert(value);
  }
  key = (name: string) => this.#view.press(name);

  rest = () => this.#view.rest?.();
  close = () => this.#view.close();
}

const maxActions = 12;
export function browserTools(browser: Browser): ControlTool[] {
  return [
    {
      name: 'browser',
      description:
        'Acts in the web browser and returns what the page shows now, with a number for every control. ' +
        'Send several actions at once whenever the next ones do not depend on seeing the result: it is much faster. ' +
        'Send an empty list just to look.',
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
                  enum: [
                    'open',
                    'click',
                    'type',
                    'select',
                    'key',
                    'scroll',
                    'back',
                    'wait',
                    'tab',
                    'close_tab',
                  ],
                },
                url: { type: 'string', description: 'For open.' },
                ref: {
                  type: 'integer',
                  description:
                    'Number of the control. For click, type, select, and scroll inside a list.',
                },
                text: { type: 'string', description: 'For type. Replaces what is there.' },
                enter: { type: 'boolean', description: 'For type: press Enter afterwards.' },
                option: { type: 'string', description: 'For select: the visible option.' },
                key: { type: 'string', description: 'For key, such as Escape or ctrl+a.' },
                screens: { type: 'number', description: 'For scroll. Negative goes up.' },
                seconds: { type: 'number', description: 'For wait.' },
                index: { type: 'integer', description: 'For tab and close_tab.' },
                tab: {
                  type: 'boolean',
                  description: 'For open: in a new tab, to compare pages or keep this one.',
                },
              },
            },
          },
        },
      },
      async run(args, context): Promise<ToolOutput> {
        const actions = Array.isArray(args.actions) ? args.actions.slice(0, maxActions) : [];
        let done = 0;
        let problem = '';
        for (const action of actions) {
          context.signal.throwIfAborted();
          if (!isObject(action)) throw new ToolError('Every action is an object.');
          try {
            await browser.act(action, context);
            done++;
          } catch (error) {
            if (context.signal.aborted) throw error;
            problem = `Action ${done + 1} (${text(action.do)}) failed: ${error instanceof Error ? error.message : 'unknown error'} ${done} of ${actions.length} actions were done.\n`;
            break;
          }
        }
        return { text: problem + (await browser.look()) };
      },
    },
    {
      name: 'browser_text',
      description: 'Returns all readable text of the current page, for articles and long lists.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      async run(_args, context) {
        context.step('Reading the page');
        return { text: await browser.text() };
      },
    },
    {
      name: 'browser_screenshot',
      description:
        'A picture of the page. Slow. Only for things text cannot tell, such as charts, maps or photos.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      async run(_args, context) {
        context.step('Looking at the page');
        return { text: 'The page as a picture:', image: await browser.screenshot() };
      },
    },
  ];
}
