import { defineConnector } from '../connector.js';

export default defineConnector({
  id: 'monday',
  name: 'monday.com',
  description: 'Read boards and items.',
  category: 'work',
  access: 'sign-in',
  url: 'https://mcp.monday.com/mcp',
});
