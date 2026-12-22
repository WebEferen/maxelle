import { defineConnector } from '../connector.js';

export default defineConnector({
  id: 'apple-calendar',
  name: 'Apple Calendar',
  description: 'Read the calendars on this Mac, Google and iCloud ones too.',
  category: 'mac',
  access: 'open',
  url: '',
  app: 'calendar',
  icon: 'calendar',
});
