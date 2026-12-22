import { defineConnector } from '../connector.js';

export default defineConnector({
  id: 'tally',
  name: 'Tally',
  description: 'Read forms and responses.',
  category: 'work',
  access: 'sign-in',
  url: 'https://api.tally.so/mcp',
});
