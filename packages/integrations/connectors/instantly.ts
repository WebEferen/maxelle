import { defineConnector } from '../connector.js';

export default defineConnector({
  id: 'instantly',
  name: 'Instantly',
  description: 'Read campaigns, leads and replies. Changes them when you approve it.',
  category: 'work',
  access: 'sign-in',
  url: 'https://mcp.instantly.ai',
  icon: 'mail',
});
