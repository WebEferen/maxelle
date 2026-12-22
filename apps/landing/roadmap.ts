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
      'Browser and computer use',
      'Rescheduling with other people',
    ],
  },
];
