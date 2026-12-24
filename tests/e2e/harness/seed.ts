/** Workspaces the tests start from, built with the functions of the app. */
import { createWorkspace, type Workspace } from '../../../packages/core/index.js';

/** Someone who has set the app up and uses OpenAI with their own key. */
export function ready(): Workspace {
  const workspace = createWorkspace();
  workspace.profile = { name: 'Sam', about: '' };
  workspace.settings = { provider: 'openai', model: 'gpt-4o-mini', notifications: false };
  return workspace;
}

export const key = 'sk-e2e-not-a-real-key';

/** A working week on a fixed day, for the pictures. */
export const pictureDay = new Date('2026-12-15T10:00:00Z');

export function week(): Workspace {
  const at = (days: number, time: string) =>
    new Date(`2026-12-${15 + days}T${time}:00Z`).toISOString();
  const workspace = ready();
  const message = (id: string, role: 'user' | 'assistant', text: string, time: string) => ({
    id,
    role,
    agentId: role === 'user' ? '' : 'mira',
    text,
    createdAt: at(0, time),
  });
  workspace.rooms.push({
    id: 'launch',
    title: 'Product launch',
    agentIds: ['mira'],
    createdAt: at(-2, '09:00'),
    readAt: at(0, '10:00'),
    messages: [
      message('one', 'user', 'Should the beta be invite only?', '09:10'),
      message(
        'two',
        'assistant',
        'I would start **invite only**:\n\n- fewer reports at once\n- a list you can write to\n\nOpen it up after two quiet weeks.',
        '09:11',
      ),
      message('three', 'user', 'Good. Remind me to write the list on Friday.', '09:15'),
    ],
  });
  const task = (id: string, title: string, date: string, time: string, done = false) => ({
    id,
    title,
    agentId: 'mira',
    date,
    time,
    reminderAt: '',
    done,
    source: null,
  });
  workspace.tasks.push(
    task('list', 'Write the invite list', '2026-12-18', '09:00'),
    task('notes', 'Prepare sync notes', '2026-12-15', '12:00'),
    task('hotel', 'Book the offsite hotel', '', '', true),
  );
  const event = (id: string, title: string, date: string, start: string, end: string) => ({
    id,
    title,
    date,
    start,
    end,
    reminderAt: '',
  });
  workspace.events.push(
    event('sync', 'Product sync', '2026-12-15', '11:00', '11:30'),
    event('review', 'Design review', '2026-12-16', '14:00', '15:00'),
  );
  return workspace;
}
