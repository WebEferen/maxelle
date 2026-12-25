import { reminders, type Workspace } from '@maxelle/core';

export interface Alarm {
  id: string;
  title: string;
  body: string;
  at: Date;
  kind: 'task' | 'event';
  recordId: string;
}

/** iOS keeps at most 64 planned notifications for an app, and places take 15 of them. */
export const alarmLimit = 44;

/** The next reminders to plan on this phone. With hidden titles nothing of the record shows. */
export function alarms(workspace: Workspace, now: Date, hideTitles: boolean): Alarm[] {
  if (!workspace.settings.notifications) return [];
  const from = now.toISOString();
  return reminders(workspace)
    .filter(({ at }) => at > from)
    .sort((a, b) => a.at.localeCompare(b.at))
    .slice(0, alarmLimit)
    .map(({ id, kind, recordId, title, at }) => ({
      id,
      kind,
      recordId,
      at: new Date(at),
      title: hideTitles ? 'Reminder' : title,
      body: hideTitles
        ? 'Open Maxelle to see it.'
        : kind === 'task'
          ? 'A task is due.'
          : 'Coming up in your calendar.',
    }));
}
