import { native } from '@maxelle/desktop-platform';
import { chatTools } from './integrations.js';
import type { Choice } from './mentions.js';
import { slashChoices, type ChatConnector } from './slash-text.js';

const fresh = 60_000;
/** Tools are asked for when "/" is first typed, and again after a minute. */
export function createSlash(changed: () => void, hasCloud: () => boolean) {
  let connectors: ChatConnector[] = [];
  let loaded = -Infinity;
  document.addEventListener('maxelle:integrations', () => (loaded = -Infinity));
  return (query: string): Choice[] => {
    if (native && performance.now() - loaded > fresh) {
      loaded = performance.now();
      chatTools((next) => {
        connectors = next;
        changed();
      }).catch(() => (loaded = -Infinity));
    }
    return slashChoices(connectors, query, hasCloud());
  };
}
