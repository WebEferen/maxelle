export type RoadmapColumn = { title: string; note: string; items: string[] };

export const roadmap: RoadmapColumn[] = [
  {
    title: 'What works today',
    note: 'In the desktop app, run from source.',
    items: [
      'Agent conversations with four providers',
      'Tasks and events added from a sentence',
      'Reading another conversation only with consent',
      'Thread groups',
      'Tasks and calendar',
      'Reminders',
      'Routine learning and private briefs',
      'Activity view',
      'Calendar clashes, moved only when you approve',
      'Browser and computer tasks you watch and can stop',
      'Scheduled automations and agent memory',
      'Read-only MCP connections',
      'Signed GitHub webhook',
      'On-device dictation on macOS',
    ],
  },
  {
    title: 'What is next',
    note: 'Planned. Not built yet.',
    items: [
      'Mobile app and handoff',
      'Live voice conferences',
      'Signed public installers',
      'Rescheduling with other people',
    ],
  },
];
