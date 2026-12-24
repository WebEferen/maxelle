import type { Workspace } from '../../../packages/core/index.js';
import { ready } from '../harness/seed.js';
import { walk } from '../harness/walk.js';

const needle = 'The hall costs 4200 zloty for the weekend.';

/** A chat far longer than a model is given at once. */
function offsite(): Workspace {
  const workspace = ready();
  const began = Date.parse('2026-11-02T09:00:00Z');
  workspace.rooms.push({
    id: 'offsite',
    title: 'Offsite',
    agentIds: ['maxelle'],
    createdAt: new Date(began).toISOString(),
    messages: Array.from({ length: 600 }, (_, at) => ({
      id: 'm' + at,
      role: 'user' as const,
      agentId: '',
      text: at === 40 ? needle : `Note ${at}: we went on talking about the plan of the day.`,
      createdAt: new Date(began + at * 60_000).toISOString(),
    })),
  });
  return workspace;
}

walk('"#" reads a long chat and links the message an answer came from', async (open) => {
  const app = await open({ workspace: offsite() });
  const { page, model } = app;
  model.on((asked) => {
    if (!asked.messages.some((m) => m.content.includes('what does the hall cost'))) return;
    const seen = asked.messages.map((m) => m.content).join('\n');
    const ref = new RegExp(`\\[(c\\d+#\\d+)\\][^\\n]*${needle}`).exec(seen)?.[1];
    return { text: ref ? `4200 zloty [${ref}]` : 'I do not see it.' };
  });
  const box = page.getByRole('textbox', { name: 'Message' });
  await box.pressSequentially('#Off');
  await page.getByRole('option', { name: /Offsite/ }).waitFor();
  await box.press('Enter');
  await box.pressSequentially('what does the hall cost?');
  await box.press('Enter');
  await page.getByRole('log').getByText('4200 zloty').waitFor();
  await page.locator('.msg.is-agent .msg-source, .msg.is-agent .msg-cited button').first().click();
  await page.getByRole('log').getByText(needle).waitFor();
});
