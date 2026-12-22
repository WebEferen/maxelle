import { defineConnector } from '../connector.js';

export default defineConnector({
  id: 'gamma',
  name: 'Gamma',
  description: 'Read your presentations and documents.',
  category: 'creative',
  access: 'sign-in',
  url: 'https://mcp.gamma.app/mcp',
});
