import { defineConnector } from '../connector.js';

export default defineConnector({
  id: 'apple-notes',
  name: 'Apple Notes',
  description: 'Search and read your notes. Locked ones stay closed.',
  category: 'mac',
  access: 'open',
  url: '',
  app: 'notes',
  icon: 'note',
});
