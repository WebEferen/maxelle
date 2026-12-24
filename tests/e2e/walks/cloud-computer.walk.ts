import assert from 'node:assert/strict';
import { fakeCloud } from '../harness/cloud.js';
import { ready } from '../harness/seed.js';
import { waitFor, walk } from '../harness/walk.js';
import { openSettings, signIn, synced } from './steps.js';

/** One white pixel, which the pane stretches like any picture of the screen. */
const picture =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4//8/AAX+Av4N70a4AAAAAElFTkSuQmCC';

walk('the cloud computer is watched, taken over, typed into and turned off', async (open) => {
  const cloud = await fakeCloud();
  try {
    const app = await open({ workspace: ready(), cloud });
    const { page, host } = app;

    // The computer itself is not here: only what the service would answer about it.
    const computer = { state: 'off', held: false, seq: 0 };
    const typed: string[] = [];
    const view = (data = '') => ({
      ...computer,
      secondsLeft: 3600,
      error: '',
      width: 1280,
      height: 800,
      data,
    });
    const through = host.commands.runtime_request!;
    host.commands.runtime_request = async (args) => {
      const step = /^\/v1\/cloud\/(\w+)$/.exec(String(args.path))?.[1];
      if (!step) return through(args);
      if (step === 'start') computer.state = 'on';
      if (step === 'stop') computer.state = 'off';
      if (step === 'take' || step === 'give') computer.held = step === 'take';
      if (step === 'input')
        for (const input of (args.body as { inputs: { kind: string; key?: string }[] }).inputs)
          if (input.kind === 'key') typed.push(input.key!);
      if (step !== 'view') return view();
      // The service holds a request for a picture until there is a new one.
      await new Promise((resolve) => setTimeout(resolve, 100));
      return computer.state === 'on' && !computer.seq ? view(picture) : view();
    };

    await signIn(app, 'ann');
    await synced(page);
    await openSettings(page);
    await page.getByRole('button', { name: 'Open', exact: true }).click();
    const pane = page.getByRole('region', { name: 'Cloud computer' });
    await pane.getByRole('img', { name: 'The screen of your cloud computer' }).waitFor();
    await pane.getByText('1 h 0 min left this month').waitFor();

    await pane.getByRole('button', { name: 'Take over' }).click();
    await pane.getByText('You are in control').waitFor();
    await pane.getByRole('textbox', { name: 'Type on your cloud computer' }).focus();
    await page.keyboard.type('hi');
    await waitFor(() => typed.join('') === 'hhii', 'The keys did not arrive.');
    await pane.getByRole('button', { name: 'Give back' }).click();
    await pane.getByRole('button', { name: 'Take over' }).waitFor();

    await pane.getByRole('button', { name: 'Turn off' }).click();
    await pane.getByText('Your cloud computer is off.').waitFor();
    await pane.getByRole('button', { name: 'Make it small' }).click();
    await pane.getByRole('button', { name: 'Hide the cloud computer' }).click();
    await pane.waitFor({ state: 'hidden' });
    assert.equal(computer.held, false);
  } finally {
    await cloud.close();
  }
});
