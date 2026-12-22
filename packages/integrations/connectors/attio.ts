import { defineConnector } from '../connector.js';

export default defineConnector({
  id: 'attio',
  name: 'Attio',
  description: 'Read your CRM records.',
  category: 'work',
  access: 'sign-in',
  url: 'https://mcp.attio.com/mcp',
});
