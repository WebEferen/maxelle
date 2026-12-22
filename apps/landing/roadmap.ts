export type RoadmapNote = { title: string; items: string[] };

export const roadmap: RoadmapNote[] = [
  {
    title: 'Also in the app today:',
    items: [
      'replies from Claude, ChatGPT, OpenAI or a local model',
      'web search with links to the sources',
      'voice calls with one agent or the whole team',
      'automations',
      'calendar clashes solved with your approval',
      'browser and computer tasks you watch and can stop',
      'a floating helper above other apps',
      'read-only connections to about 40 services, with keys no model ever sees',
      'dictation',
    ],
  },
  {
    title: 'Not built yet:',
    items: ['a mobile app', 'rescheduling with other people'],
  },
];
