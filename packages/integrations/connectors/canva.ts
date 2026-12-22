import { defineConnector } from '../connector.js';

export default defineConnector({
  id: 'canva',
  name: 'Canva',
  description: 'Find and read your designs.',
  category: 'creative',
  access: 'sign-in',
  url: 'https://mcp.canva.com/mcp',
});
