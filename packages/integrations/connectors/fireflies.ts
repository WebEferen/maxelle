import { defineConnector } from '../connector.js';

export default defineConnector({
  id: 'fireflies',
  name: 'Fireflies',
  description: 'Search your meeting transcripts.',
  category: 'work',
  access: 'sign-in',
  url: 'https://api.fireflies.ai/mcp',
});
