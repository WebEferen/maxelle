import { defineConnector } from '../connector.js';

export default defineConnector({
  id: 'apple-mail',
  name: 'Apple Mail',
  description: 'Search and read the inboxes in Mail, Gmail too if you added it there.',
  category: 'mac',
  access: 'open',
  url: '',
  app: 'mail',
  icon: 'mail',
});
