import { ToolError } from './contracts.js';
import type { PageView } from './page.js';

/** Who holds the page. The agent waits while the person does. */
export interface Turns {
  /** Resolves when nobody holds it. */
  free(): Promise<void>;
  /** Goes up each time the person takes over. */
  taken(): number;
}

/**
 * Keeps the agent still while the person is in control, and makes it look again afterwards,
 * because what it saw before is gone.
 */
export function inTurn(turns: Turns, used: string) {
  let seen = turns.taken();
  return async <T>(work: () => Promise<T>): Promise<T> => {
    await turns.free();
    if (seen !== turns.taken()) {
      seen = turns.taken();
      throw new ToolError(used);
    }
    return work();
  };
}

export function yielding(view: PageView, turns: Turns): PageView {
  const turn = inTurn(turns, 'The person used the browser. Look again before you go on.');
  return {
    evaluate: (expression) => turn(() => view.evaluate(expression)),
    open: (url, fresh) => turn(() => view.open(url, fresh)),
    click: (x, y) => turn(() => view.click(x, y)),
    insert: (value) => turn(() => view.insert(value)),
    press: (name) => turn(() => view.press(name)),
    screenshot: () => turn(() => view.screenshot()),
    tabs: () => turn(() => view.tabs()),
    choose: (index) => turn(() => view.choose(index)),
    closeTab: (index) => turn(() => view.closeTab(index)),
    notes: () => view.notes?.() ?? [],
    ...(view.loaded ? { loaded: (limit: number) => view.loaded!(limit) } : {}),
    ...(view.rest ? { rest: () => view.rest!() } : {}),
    close: () => view.close(),
  };
}
