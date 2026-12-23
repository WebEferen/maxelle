import assert from 'node:assert/strict';
import test from 'node:test';
import { OtherAssistants } from './assistants.js';
import { assistantDialog, assistantsSection } from './views/assistants.js';
import { modelList, shortName } from './views/model-list.js';
import type { ChooserState } from './views/models.js';
import { defaultReady, providersView } from './views/providers.js';

const out = { state: 'signed-out', label: '', error: '' } as const;
const signedIn = { state: 'signed-in', label: 'ChatGPT Pro', error: '' } as const;
const model = (id: string, name = id, description = '') => ({
  id,
  name,
  description,
  isDefault: false,
  efforts: [],
});
const state = (patch: Partial<ChooserState> = {}): ChooserState => ({
  native: true,
  statuses: { 'codex-sdk': out, 'claude-sdk': out },
  models: new Map(),
  hasKey: false,
  ...patch,
});
const local = { provider: 'ollama', model: 'llama3.2' };

test('with nothing connected the section lists what can be added', () => {
  const html = providersView(
    local,
    state({ models: new Map([['ollama', { state: 'failed', error: 'x' }]]) }),
  );
  assert.match(html, /ChatGPT[\s\S]*Claude[\s\S]*OpenAI API key[\s\S]*On this computer/);
  assert.match(html, /Claude Pro and Max plans cannot be used in other apps\./);
  assert.doesNotMatch(html, /panel-default|role="alert"/);
  assert.match(providersView(local, state({ statuses: undefined })), /Checking sign-in…/);
});

test('connected providers get one row each and the default one control', () => {
  const html = providersView(
    { provider: 'codex-sdk', model: 'gpt-b' },
    state({
      statuses: { 'codex-sdk': signedIn, 'claude-sdk': out },
      models: new Map([['codex-sdk', { state: 'ready', models: [model('gpt-b', 'GPT B')] }]]),
      hasKey: true,
    }),
  );
  assert.match(html, /data-action="panel-default"[^>]*>\s*<span>ChatGPT · GPT B<\/span>/);
  assert.match(html, /shares your profile and recent conversation with OpenAI through Codex\./);
  assert.match(html, /ChatGPT Pro[\s\S]*API key saved[\s\S]*Remove key/);
  assert.doesNotMatch(html, /data-provider="claude-sdk"/);
  assert.match(html, /data-action="provider-add"/);
});

test('a default whose provider is gone asks for another one', () => {
  const saved = { provider: 'claude-sdk', model: 'opus' };
  const html = providersView(saved, state({ hasKey: true }));
  assert.match(html, /Claude is not connected\. Choose another model, or connect it again\./);
  assert.match(html, /Choose a model/);
  assert.equal(defaultReady(saved, state()), false);
  const models = new Map([['ollama', { state: 'ready', models: [model('llama3.2:latest')] }]]);
  assert.equal(defaultReady(local, state({ models: models as ChooserState['models'] })), true);
});

test('a sign-in that waits or failed stays on the page', () => {
  const saved = { provider: 'openai', model: 'm' };
  const waiting = providersView(
    saved,
    state({
      hasKey: true,
      statuses: {
        'codex-sdk': { state: 'signing-in', label: '', error: '' },
        'claude-sdk': { state: 'signed-out', label: '', error: 'Browser would not open.' },
      },
    }),
  );
  assert.match(waiting, /Finish signing in in your browser[\s\S]*Cancel/);
  assert.match(waiting, /Browser would not open\.[\s\S]*Try again/);
  assert.match(waiting, /Replies keep coming from OpenAI API key/);
});

test('the list groups models, offers search when long and keeps a typed one', () => {
  const list = (count: number) => ({
    state: 'ready' as const,
    models: Array.from({ length: count }, (_, i) => model('m' + i, 'M' + i, 'About <it>')),
  });
  const groups = [{ provider: 'codex-sdk', name: 'ChatGPT', list: list(3) }];
  const short = modelList(groups, { provider: 'codex-sdk', model: 'mine' });
  assert.doesNotMatch(short, /model-search/);
  assert.match(short, /data-id="codex-sdk\|mine" aria-pressed="true"/);
  assert.match(short, /About &lt;it&gt;/);
  const long = modelList([{ ...groups[0]!, list: list(9) }], undefined, 'Claude · opus');
  assert.match(long, /model-search[\s\S]*Same as Settings[\s\S]*Claude · opus/);
  assert.equal(
    shortName({ name: 'Default (recommended)', description: 'Opus 5.6 · Most capable' }),
    'Default (Opus 5.6)',
  );
});

test('other assistants are one row each, and the dialog says what connecting means', async () => {
  let reachable = true;
  let changes = 0;
  const assistants = new OtherAssistants(
    {
      statuses: async () => [
        { id: 'hermes', address: 'http://127.0.0.1:8642', connected: true, reachable },
      ],
      connect: async () => {},
      disconnect: async () => {},
    },
    () => changes++,
  );
  assistants.load();
  await new Promise((resolve) => setImmediate(resolve));
  const html = assistantsSection(assistants.view);
  assert.match(html, /Connected · 127\.0\.0\.1:8642/);
  assert.match(html, /OpenClaw[\s\S]*Not connected/);
  assert.doesNotMatch(html, /<input/);
  reachable = false;
  await assistants.connect('hermes', 'a', 'b');
  assert.match(assistantsSection(assistants.view), /Cannot reach it/);
  assert.equal(changes, 2);
  const dialog = assistantDialog(assistants.view![1]!);
  for (const fact of [
    'only what you write in that conversation',
    'without your files, memory and connected services',
    'its own tools and permissions',
    'connect only one you trust',
    'never acts on them',
  ])
    assert.match(dialog, new RegExp(fact));
  assert.match(dialog, /data-action="copy-code"/);
});

test('Maxelle models are named only when the service offers them, and nothing takes their place', () => {
  const saved = { provider: 'maxelle', model: 'gemini-3.8-flash' };
  assert.doesNotMatch(providersView(local, state({ hasKey: true })), /Maxelle models/);
  const gone = providersView(saved, state({ hasKey: true }));
  assert.match(
    gone,
    /Maxelle models are not available to this account now\. Choose another model\./,
  );
  assert.equal(defaultReady(saved, state({ hasKey: true })), false);
  const on = providersView(saved, state({ maxelle: true }));
  assert.match(on, /with Google, through Maxelle’s server\./);
  assert.match(on, /Included in Ultimate\. Uses your model credits\./);
});
