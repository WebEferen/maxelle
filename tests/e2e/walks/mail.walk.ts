import assert from 'node:assert/strict';
import { planning } from '../harness/model.js';
import { ready } from '../harness/seed.js';
import { waitFor, walk } from '../harness/walk.js';
import { say } from './steps.js';

const letter = (subject: string) => ({ to: 'bob@example.com', subject, body: 'See you there.' });

walk('an agent asks before it sends a mail, and the person allows or declines', async (open) => {
  const app = await open({ workspace: ready(), mail: true });
  const { page, model, mail } = app;
  model.on((asked) => {
    const subject = /Mail Bob about (\w+)/.exec(asked.last)?.[1];
    if (!subject) return planning(asked) ? { text: '{"action":"answer"}' } : undefined;
    return planning(asked)
      ? {
          text: JSON.stringify({
            action: 'prepare',
            connector: 'mail',
            tool: 'send_mail',
            arguments: letter(subject),
          }),
        }
      : { text: `I prepared the mail about ${subject}.` };
  });

  await say(page, 'Mail Bob about lunch');
  await page.getByText('I prepared the mail about lunch.').waitFor();
  assert.equal(mail.sent.length, 0, 'Nothing is sent without a yes.');
  await page.getByRole('button', { name: 'Send mail', exact: true }).click();
  await waitFor(() => mail.sent.length === 1, 'The mail was not sent.');
  assert.deepEqual(mail.sent[0], letter('lunch'));

  await say(page, 'Mail Bob about dinner');
  await page.getByText('I prepared the mail about dinner.').waitFor();
  await page
    .getByRole('button', { name: /^(Don.t|Decline|Not now|Cancel)/ })
    .last()
    .click();
  await waitFor(
    () => app.workspace().rooms[0]!.messages.at(-1)!.act?.state === 'declined',
    'The refusal was not kept.',
  );
  assert.equal(mail.sent.length, 1);
});
