import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  addMessage,
  askComputer,
  createRoom,
  saveAutomation,
  type Workspace,
} from '../../../packages/core/index.js';
import { shift, type WindowPage } from '../../../packages/cloud-computer/worker-shift.js';
import { engine } from '../harness/app.js';
import { fakeCloud, type FakeCloud } from '../harness/cloud.js';
import { mailOrigin, mailUrl } from '../harness/mail.js';
import { fakeModel, planning } from '../harness/model.js';
import { phone } from '../harness/phone.js';
import { ready } from '../harness/seed.js';
import { waitFor, walk } from '../harness/walk.js';
import { go, openSettings, signIn, syncCode, synced } from './steps.js';

const root = new URL('../../../../', import.meta.url);

/** What the sandbox would run, on this computer and against the fakes. */
async function atWork(cloud: FakeCloud, model: string, routes: Record<string, string> = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'maxelle-worker-'));
  const errors: string[] = [];
  const context = await (await engine()).newContext({ reducedMotion: 'reduce', locale: 'en-US' });
  const running = await shift(cloud.state.order!, {
    dir,
    ui: fileURLToPath(new URL('apps/desktop/dist', root)),
    csp: "default-src 'self' 'unsafe-inline' data: blob:; script-src 'self' 'wasm-unsafe-eval'",
    runtime: {
      file: fileURLToPath(new URL('../../../packages/runtime/server.js', import.meta.url)),
      args: ['--import', new URL('../harness/preload.js', import.meta.url).href],
      env: {
        E2E_ROUTES: JSON.stringify({ 'https://api.openai.com': model, ...cloud.routes, ...routes }),
      },
    },
    async page() {
      const page = await context.newPage();
      page.on('pageerror', (error) => errors.push(error.message));
      return page as unknown as WindowPage;
    },
    report: async (_token, body) =>
      ((await cloud.worker('ann', body)) as { state?: string }).state === 'on',
    idleMs: 6000,
    lookMs: 500,
    usingMs: 2000,
  });
  return {
    dir,
    errors,
    ...running,
    async close() {
      running.stop();
      await running.done;
      await context.close();
      await rm(dir, { recursive: true, force: true });
    },
  };
}
const asking = (text: string) => (state: Workspace) => {
  const agent = state.agents[0]!.id;
  const next = createRoom(state, { id: 'trip', title: 'Trip', agentIds: [agent] });
  return askComputer(
    addMessage(next, 'trip', { id: 'q', role: 'user', text }),
    'trip',
    [agent],
    // As if it had waited for a computer long enough.
    new Date(Date.now() - 60_000),
  );
};

walk('Maxelle works in the cloud while the computer is off, and leaves nothing', async (open) => {
  const cloud = await fakeCloud();
  const model = await fakeModel();
  cloud.state.works = true;
  let worker: Awaited<ReturnType<typeof atWork>> | undefined;
  try {
    const laptop = await open({ workspace: ready(), cloud });
    const { page } = laptop;
    await signIn(laptop, 'ann');
    await synced(page);
    const code = await syncCode(page);
    await openSettings(page);
    const choice = page.getByRole('switch', { name: /Work in the cloud/ });
    assert.equal(await choice.isChecked(), false);
    await assert.rejects(cloud.worker('ann', { step: 'wake' }), { status: 409 });
    await page.getByText('Work in the cloud when my computer is off').click();
    await waitFor(
      async () => ((await cloud.worker('ann', { step: 'state' })) as { on: boolean }).on,
      'It was not turned on.',
    );
    // The laptop is closed: it neither syncs nor answers from here on.
    await page.goto('about:blank');

    const mine = await phone(cloud, 'ann', code, '');
    await mine.change(asking('Plan two days in Rome.'));
    await cloud.worker('ann', { step: 'wake' });
    assert.equal(cloud.state.order?.code, code);
    model.on((asked) =>
      asked.last.includes('Rome') ? { text: 'Day one is the old town.' } : undefined,
    );
    worker = await atWork(cloud, model.url);
    const answered = async () =>
      (await mine.sync()).rooms.find(({ id }) => id === 'trip')?.messages.at(-1);
    await waitFor(async () => (await answered())?.role === 'assistant', 'No answer came.');
    assert.equal((await answered())?.text, 'Day one is the old town.');

    // With nothing left it goes, and its memory with it.
    await worker.done;
    assert.equal(existsSync(worker.dir), false);
    const state = (await cloud.worker('ann', { step: 'state' })) as { on: boolean; state: string };
    assert.deepEqual([state.on, state.state], [true, 'off']);
    const used = new Set(cloud.state.byWorker);
    for (const path of ['/api/alerts', '/api/hooks', '/api/billing']) assert.ok(!used.has(path));
    assert.deepEqual(worker.errors, []);
  } finally {
    await worker?.close();
    await model.close();
    await cloud.close();
  }
});

walk('with a plan the cloud answers, and runs an automation moved there', async (open) => {
  const cloud = await fakeCloud();
  const model = await fakeModel();
  cloud.state.works = true;
  const text = 'Three headlines from the cloud.';
  const chunk = {
    choices: [{ delta: { content: text }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 50, completion_tokens: 5, gateway_cost: 0.001 },
  };
  cloud.state.gateway = {
    key: 'e2e',
    request: async () => new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`),
  };
  let worker: Awaited<ReturnType<typeof atWork>> | undefined;
  try {
    // Due every day at a minute that has just passed.
    const at = new Date(Date.now() - 60_000);
    const time = [at.getHours(), at.getMinutes()].map((n) => String(n).padStart(2, '0')).join(':');
    const workspace = saveAutomation(
      ready(),
      {
        id: 'news',
        title: 'Morning news',
        agentId: ready().agents[0]!.id,
        instruction: 'Write three headlines.',
        days: [0, 1, 2, 3, 4, 5, 6],
        time,
      },
      new Date(Date.now() - 3_600_000),
    );
    const laptop = await open({ workspace, cloud });
    const { page } = laptop;
    await signIn(laptop, 'ann');
    await synced(page);
    const code = await syncCode(page);
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    await cloud.worker('ann', { step: 'on', code, zone });
    const { device } = (await cloud.worker('ann', { step: 'state' })) as {
      device: { id: string; name: string };
    };
    await page.goto('about:blank');
    const mine = await phone(cloud, 'ann', code, '');
    await mine.change((state) => ({
      ...state,
      automations: state.automations!.map((item) => ({ ...item, runsOn: device, lastRun: '' })),
    }));
    await mine.change(asking('What is new?'));
    await cloud.worker('ann', { step: 'wake' });
    worker = await atWork(cloud, model.url);
    const said = async () =>
      (await mine.sync()).rooms.filter(({ messages }) => messages.at(-1)?.text === text).length;
    await waitFor(async () => (await said()) >= 2, 'The plan did not answer in the cloud.');
    await worker.done;
    assert.deepEqual(worker.errors, []);
  } finally {
    await worker?.close();
    await model.close();
    await cloud.close();
  }
});

walk('turning the work in the cloud off deletes the code and ends it', async (open) => {
  const cloud = await fakeCloud();
  const model = await fakeModel();
  cloud.state.works = true;
  let worker: Awaited<ReturnType<typeof atWork>> | undefined;
  try {
    const laptop = await open({ workspace: ready(), cloud });
    await signIn(laptop, 'ann');
    await synced(laptop.page);
    const code = await syncCode(laptop.page);
    await cloud.worker('ann', { step: 'on', code, zone: 'Europe/Warsaw' });
    await cloud.worker('ann', { step: 'wake' });
    worker = await atWork(cloud, model.url);
    await cloud.worker('ann', { step: 'off' });
    await worker.done;
    assert.equal(existsSync(worker.dir), false);
    await assert.rejects(cloud.worker('ann', { step: 'wake' }), { status: 409 });
  } finally {
    await worker?.close();
    await model.close();
    await cloud.close();
  }
});

walk('an integration connected once works on the computer and in the cloud', async (open) => {
  const cloud = await fakeCloud();
  const model = await fakeModel();
  cloud.state.works = true;
  let worker: Awaited<ReturnType<typeof atWork>> | undefined;
  try {
    const laptop = await open({ workspace: ready(), cloud, mail: true });
    const { page, api, mail } = laptop;
    await api('POST', '/v1/integrations', {
      id: 'mail',
      name: 'Mail',
      provider: 'custom',
      kind: 'mcp',
      url: mailUrl,
      token: 'only-key',
    });
    await signIn(laptop, 'ann');
    await synced(page);
    const code = await syncCode(page);
    const choice = page.getByRole('switch', { name: 'Works in the cloud too' });
    const look = async () => {
      await go(page, 'Integrations');
      await page.locator('[data-action="integration-open"]', { hasText: 'Mail' }).first().click();
      await choice.waitFor();
    };
    await look();
    assert.ok(await choice.isDisabled());
    await page.keyboard.press('Escape');
    await openSettings(page);
    await page.getByText('Work in the cloud when my computer is off', { exact: true }).click();
    await waitFor(
      async () => ((await cloud.worker('ann', { step: 'state' })) as { on: boolean }).on,
      'It was not turned on.',
    );
    await look();
    assert.equal(await choice.isChecked(), false);
    await page.getByText('Works in the cloud too').click();
    await page.getByText('Mail works in the cloud too.').waitFor();
    assert.ok(await choice.isChecked());
    if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
    await page.keyboard.press('Escape');
    const mine = await phone(cloud, 'ann', code, '');
    await waitFor(
      async () =>
        !!(await mine.sync()).services?.some(({ services }) =>
          services.some(({ name, cloud: there }) => name === 'Mail' && there),
        ),
      'The phone was not told.',
    );
    await page.goto('about:blank');

    const before = mail.searched.length;
    await mine.change((state) => {
      const agent = state.agents[0]!.id;
      const next = createRoom(state, { id: 'news', title: 'News', agentIds: [agent] });
      return askComputer(
        addMessage(next, 'news', { id: 'q', role: 'user', text: 'Use Mail: what is new?' }),
        'news',
        [agent],
        new Date(Date.now() - 60_000),
        '',
        { service: 'Mail' },
      );
    });
    let offered = '';
    model.on((asked) => {
      const all = JSON.stringify(asked);
      if (!all.includes('what is new?')) return undefined;
      if (!planning(asked)) return { text: 'Nothing new in your mail.' };
      offered += all;
      return {
        text: JSON.stringify(
          all.includes('Done.')
            ? { action: 'answer' }
            : { action: 'call', connector: 'mail', tool: 'search_mail', arguments: {} },
        ),
      };
    });
    await cloud.worker('ann', { step: 'wake' });
    worker = await atWork(cloud, model.url, { [mailOrigin]: mail.url });
    const last = async () =>
      (await mine.sync()).rooms.find(({ id }) => id === 'news')?.messages.at(-1);
    await waitFor(async () => (await last())?.role === 'assistant', 'No answer came.');
    assert.equal((await last())?.text, 'Nothing new in your mail.');
    assert.deepEqual(mail.searched.slice(before), ['Bearer only-key']);
    assert.ok(offered.includes('search_mail') && !offered.includes('send_mail'));
    await worker.done;
    assert.deepEqual(worker.errors, []);
  } finally {
    await worker?.close();
    await model.close();
    await cloud.close();
  }
});
