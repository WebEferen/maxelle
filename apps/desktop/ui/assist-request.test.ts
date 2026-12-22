import assert from 'node:assert/strict';
import test from 'node:test';

test('a request to search the web reaches the runtime', async () => {
  const host = globalThis as { __TAURI__?: unknown };
  const before = host.__TAURI__;
  const sent: string[] = [];
  host.__TAURI__ = {
    core: {
      invoke: async (_command: string, args: unknown) => {
        sent.push(JSON.stringify(args));
        return { text: 'Hi.', steps: [] };
      },
    },
  };
  try {
    // The bridge looks for its host while it loads.
    const { assist } = await import('../bridge/platform.js');
    const turn = { provider: 'openai', model: 'm', messages: [] };
    await assist({ ...turn, search: true }, 'draft');
    await assist(turn, 'draft');
    assert.match(sent[0], /search\W+true/);
    assert.doesNotMatch(sent[1], /search/);
  } finally {
    host.__TAURI__ = before;
  }
});
