import assert from 'node:assert/strict';
import { fakeCloud } from '../harness/cloud.js';
import { phone } from '../harness/phone.js';
import { ready } from '../harness/seed.js';
import { waitFor, walk } from '../harness/walk.js';
import { addPhone, go, say, signIn, synced } from './steps.js';

walk('a phone answers what a running browser task asks', async (open) => {
  const cloud = await fakeCloud();
  try {
    const app = await open({ workspace: ready(), cloud });
    const { page, host } = app;
    await signIn(app, 'ann');
    await synced(page);
    const { code, approval } = await addPhone(page);

    // The browser itself is not here: only the task the window watches.
    const ask = { id: 'ask-1', kind: 'approve', text: 'Send the booking form?' };
    const answers: unknown[] = [];
    const status = () => ({
      id: 'task-1',
      steps: ['Opened the page'],
      work: [],
      ...(answers.length
        ? { state: 'done', text: 'The table is booked.' }
        : { state: 'waiting', text: '', ask }),
    });
    const through = host.commands.runtime_request!;
    host.commands.runtime_request = (args) => {
      const path = String(args.path);
      if (path === '/v1/control') return { id: 'task-1' };
      if (path === '/v1/control/task-1') return status();
      if (path === '/v1/control/task-1/answer') return (answers.push(args.body), status());
      return through(args);
    };

    await go(page, 'Dashboard');
    await say(page, 'Use the browser: book a table for two');
    await page.getByText(ask.text).first().waitFor();
    const mobile = await phone(cloud, 'ann', code, approval);
    await waitFor(
      async () => (await mobile.questions()).length === 1,
      'The question did not reach the phone.',
    );
    assert.equal(await mobile.answerQuestion('allow'), ask.text);
    await page.getByText('The table is booked.').waitFor();
    assert.deepEqual(answers, [{ ask: 'ask-1', allowed: true }]);
    await waitFor(
      async () => !(await mobile.questions()).length,
      'The question stayed on the phone.',
    );
  } finally {
    await cloud.close();
  }
});
