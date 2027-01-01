import { Browser, browserTools } from './browser.js';
import { Chromium } from './chromium.js';
import { inTurn, yielding, type Turns } from './cloud.js';
import type { Cdp } from './cdp.js';
import { Computer, computerTools, type RemoteApps } from './computer.js';
import type { Surfaces } from './runs.js';

const system = process.platform === 'win32' ? 'Windows' : 'macOS';

/** The browser and the other apps on the person's cloud computer. */
export interface CloudBrowser {
  turns: Turns;
  agent(): Promise<Cdp>;
  apps(): Promise<RemoteApps>;
  working(on: boolean): void;
  /** Ends a take-over, if there is one. */
  give(): Promise<unknown>;
}

export function controlSurfaces(
  browser: Browser,
  helper: string | undefined,
  cloud: CloudBrowser,
  /** Of the person who uses this computer from a phone. */
  turns: Turns,
) {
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
      const apps = new Computer(
        () => cloud.apps(),
        () => {},
      );
      return {
        // A picture saved there would not reach the person.
        tools: [
          ...browserTools(hosted),
          ...computerTools(apps).filter(({ name }) => name !== 'save_screenshot'),
        ],
        guidance:
          'You work on the cloud computer of the user, a Linux desktop of their own, and they watch it. Use the browser tools for anything on the web. Use the computer tool for its other apps: files, a text editor, LibreOffice Writer, Calc and Impress, documents, a calculator. Save files in Documents. The user may already be signed in in the browser. When a site needs signing in, a code or a CAPTCHA, call hand_over: the user does it themselves in that browser. Never try to get past a check against bots. For a search, open the result page of a search engine directly.',
        async prepare() {
          cloud.working(true);
          // Fails here, before the model is asked, when there is no computer to work on.
          await apps.prepare();
        },
        resume: async () => void (await cloud.give()),
        finish() {
          cloud.working(false);
          void view.close();
          apps.close();
        },
      };
    },
    computer: ({ stop }) => {
      const computer = new Computer(
        helper,
        stop,
        undefined,
        inTurn(turns, 'The person used the computer. Look again before you go on.'),
      );
      return {
        tools: computerTools(computer),
        guidance: `You work in the apps of the user on ${system}, in their language. Begin by opening the app you need, with the first steps in the same call. Prefer refs over screenshots, and keyboard shortcuts over menus. For a screenshot call save_screenshot straight away.`,
        prepare: () => computer.prepare(),
        resume: () => computer.resume(),
        finish: () => computer.close(),
      };
    },
  } satisfies Surfaces;
}
