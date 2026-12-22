import { defineConnector } from '../connector.js';

export default defineConnector({
  id: 'granola',
  name: 'Granola',
  description: 'Search your meeting notes.',
  category: 'work',
  access: 'sign-in',
  url: 'https://mcp.granola.ai/mcp',
});
