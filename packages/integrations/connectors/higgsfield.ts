import { defineConnector } from '../connector.js';

export default defineConnector({
  id: 'higgsfield',
  name: 'Higgsfield',
  description: 'See your images, videos and projects.',
  category: 'creative',
  access: 'sign-in',
  url: 'https://mcp.higgsfield.ai/mcp',
});
