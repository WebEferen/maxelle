import { defineConnector } from '../connector.js';

export default defineConnector({
  id: 'apple-calendar',
  name: 'Apple Calendar',
  description:
    'Read the calendars on this Mac, Google and iCloud ones too. Adds an event when you approve it.',
  category: 'mac',
  access: 'open',
  url: '',
  app: 'calendar',
  acts: {
    event: ({ title, start, end, place, about }) => ({
      name: 'add_event',
      arguments: { title, start, end, place, about },
    }),
  },
  icon: 'calendar',
});
