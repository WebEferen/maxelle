export type RoadmapNote = { title: string; items: string[] };

export const roadmap: RoadmapNote[] = [
  {
    title: 'Also in the app today:',
    items: [
      'replies from Claude, ChatGPT, OpenAI or a local model',
      'automations',
      'calendar clashes solved with your approval',
      'browser and computer tasks you watch and can stop',
      'a floating helper above other apps',
      'read-only connections to your tools',
      'dictation',
    ],
  },
  {
    title: 'Not built yet:',
    items: ['a mobile app', 'public installers', 'rescheduling with other people'],
  },
];
