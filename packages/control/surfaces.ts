import { browserTools, type Browser } from './browser.js';
import { Computer, computerTools } from './computer.js';
import type { ControlSurface, ControlTarget } from './runs.js';

const system = process.platform === 'win32' ? 'Windows' : 'macOS';

export function controlSurfaces(browser: Browser, helper: string | undefined) {
  return {
    browser: () => ({
      tools: browserTools(browser),
      guidance:
        'You work in a browser that belongs to you, and the user watches it. The user may already be signed in there. For a search, open the result page of a search engine directly.',
      finish: () => browser.rest(),
    }),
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
  } satisfies Record<ControlTarget, (run: { stop(): void }) => ControlSurface>;
}
