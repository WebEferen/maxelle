import { defineConnector } from '../connector.js';

export default defineConnector({
  id: 'deepwiki',
  name: 'DeepWiki',
  description: 'Ask about public GitHub repositories.',
  category: 'developer',
  access: 'open',
  url: 'https://mcp.deepwiki.com/mcp',
});
