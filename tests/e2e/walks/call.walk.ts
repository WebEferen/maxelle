import assert from 'node:assert/strict';
import { callsOpen } from '../../../packages/sync/plan.js';
import { fakeCloud } from '../harness/cloud.js';
import { ready } from '../harness/seed.js';
import { waitFor, walk } from '../harness/walk.js';
import { go, openSettings, say, signIn, synced } from './steps.js';

/** A tenth of a second of silence, so that nothing sounds while the tests run. */
const quiet = Buffer.alloc(4800).toString('base64');

walk(
  'a call with Maxelle voice goes on with the local one',
  async (open) => {
    const cloud = await fakeCloud();
    cloud.state.minutes = { used: 10, included: 100 };
    try {
      const app = await open({ workspace: ready(), cloud });
      const { page, host, model } = app;
      // No voice of this computer either, or the Mac that runs this would speak.
      await page.addInitScript(() =>
        Object.defineProperty(window, 'speechSynthesis', { value: undefined }),
      );
      await page.reload();

      // Neither Google nor the microphone is here: only what they would answer.
      const events: object[] = [];
      const levels: number[] = [];
      let ended = false;
      let closed = false;
      const through = host.commands.runtime_request!;
      Object.assign(host.commands, {
        voice_on_device: () => true,
        voice_stream_take: () => ({ audio: quiet, level: 0 }),
        voice_level: () => ({ level: levels.shift() ?? 0.001, seconds: 1 }),
        voice_transcribe: () => 'And tomorrow?',
        runtime_request: (args: Record<string, unknown>) => {
          if (args.path !== '/v1/voice/live') return through(args);
          const step = (args.body as { do: string }).do;
          if (step === 'open') return { id: 'call-1' };
          if (step === 'close') return ((closed = true), {});
          return {
            events: events.splice(0),
            ms: 1000,
            left: 90,
            ...(ended ? { ended: 'minutes' } : {}),
          };
        },
      });
      model.on((asked) =>
        asked.last.includes('And tomorrow?') ? { text: 'Tomorrow is free.' } : undefined,
      );

      await signIn(app, 'ann');
      await synced(page);
      await openSettings(page);
      await page.getByRole('combobox', { name: 'Voice in calls' }).selectOption('maxelle');
      await go(page, 'Dashboard');
      await say(page, 'Hello');
      await page.getByRole('button', { name: /call/i }).click();
      const call = page.getByRole('dialog', { name: 'Voice call' });
      await call.getByText('Your voice goes to Google').waitFor();
      await call.getByText('Listening').waitFor();

      events.push(
        { type: 'heard', text: 'What is on today?' },
        { type: 'said', text: 'Two meetings.' },
        { type: 'turn' },
      );
      await waitFor(
        () =>
          app
            .workspace()
            .rooms.some((room) =>
              room.messages.some((message) => message.text === 'Two meetings.'),
            ),
        'What was said is not in the conversation.',
      );

      ended = true;
      await call.getByText('The call goes on with the voice on this computer.').waitFor();
      await call.getByText('Listening').waitFor();
      assert.equal(await call.getByText('Your voice goes to Google').count(), 0);
      await waitFor(() => closed, 'The cloud call was left open.');
      // Someone speaks, and pauses.
      levels.push(0.001, 0.001, 0.3, 0.3, 0.3, 0.3);
      await call.getByText('Tomorrow is free.').waitFor();
      await call.getByRole('button', { name: 'End call' }).click();
      await call.waitFor({ state: 'hidden' });
    } finally {
      await cloud.close();
    }
  },
  !callsOpen && 'Maxelle voice is closed.',
);
