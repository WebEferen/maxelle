// Taps and keys of a phone. A finger on a small screen easily hits the wrong thing, so a step that
// buys, sends or deletes waits for a second yes, by the same rules that hold an agent back.
import { isSecretField, lastingStep, type Step } from '../control/guard.js';
import type { ComputerMessage, Input } from './protocol.js';

/** What a tap or a key would reach in the browser. `blind`: the page does not let it be seen. */
export type Target =
  | (Step & { hint: string; editable: boolean; url: string; blind?: undefined })
  | { blind: true; url: string };

const askedMs = 60_000;
/** Pages where Enter in a text field sends. */
const messengers = /mail|outlook|slack|discord|whatsapp|telegram|signal|messenger|messages|teams/i;

type Point = { x: number; y: number };
type Action = { kind: 'tap'; at: Point } | { kind: 'Enter' | 'Backspace' } | { text: string };

const host = (url: string) => URL.parse(url)?.host ?? '';

/** The question a step needs first, or nothing when it may just happen. */
export function question(action: Action, target: Target): string | undefined {
  const on = host(target.url) ? ' on ' + host(target.url) : '';
  if (target.blind)
    // A frame from elsewhere is usually a field, so Delete passes there. Not when nothing answered.
    return 'kind' in action && (action.kind !== 'Backspace' || !target.url)
      ? `This part of the page${on} cannot be checked. Go on?`
      : undefined;
  const called = `"${target.name || 'this button'}"`;
  const writes = target.editable || isSecretField(target.role, target.name, target.hint);
  if ('text' in action) {
    if (writes) return undefined;
    return `No text field is selected${on}, so the letters act as shortcuts. Go on?`;
  }
  if (action.kind === 'tap') return lastingStep(target) ? `Click ${called}${on}?` : undefined;
  if (action.kind === 'Backspace')
    return writes ? undefined : `Press Delete${on}? It can remove what is selected.`;
  if (writes && messengers.test(host(target.url))) return `This sends the message${on}. Go on?`;
  if (!lastingStep(target, true)) return undefined;
  return writes ? `This sends the form${on}. Go on?` : `Press ${called}${on}?`;
}

const press = (name: 'Enter' | 'Backspace', down: boolean): Input => ({
  kind: 'key',
  down,
  key: name,
  code: name,
  keyCode: name === 'Enter' ? 13 : 8,
  modifiers: 0,
  ...(down && name === 'Enter' ? { text: '\r' } : {}),
});

export interface PhoneInputParts {
  /** What is under the point, or has the keyboard. Nothing when that is not a web page. */
  look(at?: Point): Promise<Target[]>;
  act(input: Input): Promise<void>;
  say(message: ComputerMessage): void;
}

/** A phone taps, scrolls, types and presses Enter or Delete. Everything else is dropped. */
export function createPhoneInput({ look, act, say }: PhoneInputParts) {
  let count = 0;
  let waiting: { id: number; action: Action; seen: string; until: number } | undefined;

  async function carryOut(action: Action): Promise<void> {
    if ('text' in action) return act({ kind: 'text', text: action.text });
    if (action.kind === 'tap') {
      const click = { ...action.at, button: 'left', count: 1 } as const;
      await act({ kind: 'down', ...click });
      return act({ kind: 'up', ...click });
    }
    await act(press(action.kind, true));
    await act(press(action.kind, false));
  }

  /** The first target that needs a yes decides. */
  async function judge(action: Action) {
    const found = await look('kind' in action && action.kind === 'tap' ? action.at : undefined);
    const text = found.map((target) => question(action, target)).find(Boolean);
    return { text, seen: JSON.stringify(found) };
  }

  async function step(action: Action): Promise<void> {
    waiting = undefined;
    const { text, seen } = await judge(action);
    if (!text) return carryOut(action);
    waiting = { id: ++count, action, seen, until: Date.now() + askedMs };
    say({ t: 'ask', id: waiting.id, text });
  }

  return {
    async input(input: Input): Promise<void> {
      if (input.kind === 'wheel') return act(input);
      // A tap is one thing, so nothing can be dragged onto something else.
      if (input.kind === 'up')
        return step({ kind: 'tap', at: { x: Number(input.x), y: Number(input.y) } });
      // A line break would press Enter past the question it needs.
      if (input.kind === 'text')
        return step({ text: String(input.text).replace(/[\u0000-\u001f\u007f]+/g, ' ') });
      if (
        input.kind === 'key' &&
        input.down &&
        (input.key === 'Enter' || input.key === 'Backspace')
      )
        return step({ kind: input.key });
    },
    async answer(id: number, yes: boolean): Promise<void> {
      const asked = waiting;
      if (!asked || asked.id !== id) return;
      waiting = undefined;
      if (!yes) return;
      // What was asked about has to be what is still there.
      const { seen } = await judge(asked.action);
      if (seen !== asked.seen || Date.now() > asked.until)
        return say({ t: 'note', text: 'The page changed, so nothing was done. Try again.' });
      await carryOut(asked.action);
    },
  };
}
