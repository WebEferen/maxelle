import { Browser, browserTools } from './browser.js';
import { Chromium } from './chromium.js';
import { yielding, type Turns } from './cloud.js';
import type { Cdp } from './cdp.js';
import { Computer, computerTools } from './computer.js';
import type { Surfaces } from './runs.js';

const system = process.platform === 'win32' ? 'Windows' : 'macOS';

/** The browser on the person's cloud computer. */
export interface CloudBrowser {
  turns: Turns;
  agent(): Promise<Cdp>;
  working(on: boolean): void;
  /** Ends a take-over, if there is one. */
  give(): Promise<unknown>;
}

export function controlSurfaces(browser: Browser, helper: string | undefined, cloud: CloudBrowser) {
  return {
    browser: () => ({
      tools: browserTools(browser),
      guidance:
        'You work in a browser that belongs to you, and the user watches it. The user may already be signed in there. For a search, open the result page of a search engine directly.',
      finish: () => browser.rest(),
    }),
    cloud: () => {
      const remote = new Chromium({ connect: () => cloud.agent() });
      const view = yielding(remote, cloud.turns);
      const hosted = new Browser(view);
      return {
        tools: browserTools(hosted),
        guidance:
          'You work in a browser on the cloud computer of the user, and they watch it. The user may already be signed in there. When a site needs signing in, a code or a CAPTCHA, call hand_over: the user does it themselves in that browser. Never try to get past a check against bots. For a search, open the result page of a search engine directly.',
        async prepare() {
          cloud.working(true);
          // Fails here, before the model is asked, when there is no computer to work on.
          await view.evaluate('1');
        },
        resume: async () => void (await cloud.give()),
        finish() {
          cloud.working(false);
          void view.close();
        },
      };
    },
    computer: ({ stop }) => {
      const computer = new Computer(helper, stop);
      return {
        tools: computerTools(computer),
        guidance: `You work in the apps of the user on ${system}, in their language. Begin by opening the app you need. Prefer refs over screenshots, and keyboard shortcuts over menus. For a screenshot call save_screenshot straight away.`,
        prepare: () => computer.prepare(),
        resume: () => computer.resume(),
        finish: () => computer.close(),
      };
    },
  } satisfies Surfaces;
}
