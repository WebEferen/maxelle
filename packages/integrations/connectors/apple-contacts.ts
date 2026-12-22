import { defineConnector } from '../connector.js';

export default defineConnector({
  id: 'apple-contacts',
  name: 'Apple Contacts',
  description: 'Find a phone number or an email address.',
  category: 'mac',
  access: 'open',
  url: '',
  app: 'contacts',
  icon: 'user',
});
