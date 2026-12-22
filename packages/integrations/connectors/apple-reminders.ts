import { defineConnector } from '../connector.js';

export default defineConnector({
  id: 'apple-reminders',
  name: 'Apple Reminders',
  description: 'Read your reminder lists.',
  category: 'mac',
  access: 'open',
  url: '',
  app: 'reminders',
  icon: 'tasks',
});
