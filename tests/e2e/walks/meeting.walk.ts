import assert from 'node:assert/strict';
import { ready } from '../harness/seed.js';
import { waitFor, walk } from '../harness/walk.js';

const lines = [
  { seq: 1, at: 1000, end: 4000, side: 'others', text: 'Can we ship the beta on Friday?' },
  { seq: 2, at: 5000, end: 9000, side: 'you', text: 'Yes, and I will send the invite list.' },
];
const notes = {
  summary: 'The beta ships on Friday.',
  decisions: [{ text: 'Ship the beta on Friday', at: '00:05' }],
  tasks: [{ text: 'Send the invite list', owner: 'You', date: '', at: '00:05' }],
  questions: [],
  events: [],
};

walk('notes of a meeting from what the recorder heard', async (open) => {
  const app = await open({ workspace: ready() });
  const { page, host, model } = app;
  let phase = '';
  const status = (id: unknown) => ({
    id,
    phase,
    seconds: 9,
    last: lines.length,
    behind: 0,
    quiet: 0,
    you: 'ok',
    others: 'ok',
    trouble: false,
  });
  let recorded: unknown;
  Object.assign(host.commands, {
    meeting_start: ({ id }: { id: string }) => ((phase = 'recording'), status((recorded = id))),
    meeting_stop: () => ((phase = 'done'), status(recorded)),
    meeting_state: () => (phase ? status(recorded) : null),
    meeting_lines: ({ after }: { after: number }) => lines.filter((line) => line.seq > after),
  });
  model.on((asked) =>
    asked.system.includes('maxelle-notes')
      ? { text: '```maxelle-notes\n' + JSON.stringify(notes) + '\n```' }
      : undefined,
  );

  await page.getByRole('button', { name: 'Add to message' }).click();
  await page.getByRole('menuitem', { name: 'Take notes of a meeting' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('textbox', { name: 'Title' }).fill('Beta call');
  await dialog.getByRole('checkbox', { name: /I told them/ }).check();
  await dialog.getByRole('checkbox', { name: /Write the summary/ }).check();
  await dialog.getByRole('button', { name: 'Start recording' }).click();
  await page.getByText('Can we ship the beta on Friday?').waitFor();
  await page.getByRole('button', { name: 'Stop recording' }).click();
  await page.getByText('The beta ships on Friday.').first().waitFor();
  await waitFor(
    () => app.workspace().meetings?.[0]?.notes?.tasks.length === 1,
    'The notes were not kept.',
  );
  // What was said adds nothing by itself.
  assert.equal(app.workspace().tasks.length, 0);
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await waitFor(
    () => app.workspace().tasks.some((task) => task.title === 'Send the invite list'),
    'The task from the meeting was not added.',
  );
});
