import { defineConnector } from '../connector.js';

export default defineConnector({
  id: 'context7',
  name: 'Context7',
  description: 'Look up current library documentation.',
  category: 'developer',
  access: 'open',
  url: 'https://mcp.context7.com/mcp',
});
