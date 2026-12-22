import { defineConnector } from '../connector.js';

export default defineConnector({
  id: 'exa',
  name: 'Exa',
  description: 'Search the web and read pages.',
  category: 'everyday',
  access: 'open',
  url: 'https://mcp.exa.ai/mcp',
});
