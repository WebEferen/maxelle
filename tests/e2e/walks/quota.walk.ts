import assert from 'node:assert/strict';
import { fakeCloud } from '../harness/cloud.js';
import { ready } from '../harness/seed.js';
import { waitFor, walk } from '../harness/walk.js';
import { go, say, signIn, synced, syncNow } from './steps.js';

const stream = (...chunks: object[]) =>
  new Response(
    chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join('') + 'data: [DONE]\n\n',
  );
const chunk = (delta: object, finish: string) => ({
  choices: [{ delta, finish_reason: finish }],
  usage: { prompt_tokens: 50, completion_tokens: 5, gateway_cost: 0.5 },
});

walk('a plan answers without a key, hands hard work over and counts it', async (open) => {
  const cloud = await fakeCloud();
  const asked: string[] = [];
  cloud.state.gateway = {
    key: 'e2e',
    request: async (_url, init) => {
      const { model } = JSON.parse(String(init!.body)) as { model: string };
      asked.push(model);
      if (asked.length > 1) return stream(chunk({ content: 'Solved with care.' }, 'stop'));
      const name = 'use_stronger_model';
      const call = { index: 0, id: 'c1', function: { name, arguments: '{}' } };
      return stream(chunk({ tool_calls: [call] }, 'tool_calls'));
    },
  };
  try {
    const workspace = ready();
    workspace.settings = { ...workspace.settings, provider: 'ollama', model: 'llama3.2' };
    const app = await open({ workspace, cloud });
    const { page } = app;
    await signIn(app, 'ann');
    await synced(page);
    await waitFor(
      () => app.workspace().settings.provider === 'maxelle',
      'The plan did not become the default.',
    );
    await go(page, 'Dashboard');
    await say(page, 'Prove that there are infinitely many primes');
    await page.getByRole('log').getByText('Solved with care.').waitFor();
    assert.deepEqual(asked, ['openai/gpt-6-luna', 'openai/gpt-6.1-terra']);

    await syncNow(page);
    await go(page, 'Settings');
    await page.getByRole('button', { name: 'Usage', exact: true }).click();
    // No reply may take more than was set aside for it, so a price that is wrong costs little.
    await page.getByText(/[\d,]+ of 2,000 left for models\. New on/).waitFor();
    await page.locator('#set-usage').getByRole('button', { name: 'Add credits' }).waitFor();
  } finally {
    await cloud.close();
  }
});
