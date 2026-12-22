import { defineConnector } from '../connector.js';

export default defineConnector({
  id: 'readwise',
  name: 'Readwise',
  description: 'Search your highlights and saved articles.',
  category: 'everyday',
  access: 'sign-in',
  url: 'https://mcp2.readwise.io/mcp',
});
