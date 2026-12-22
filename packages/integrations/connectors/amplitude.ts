import { defineConnector } from '../connector.js';

export default defineConnector({
  id: 'amplitude',
  name: 'Amplitude',
  description: 'Read product analytics.',
  category: 'developer',
  access: 'sign-in',
  url: 'https://mcp.amplitude.com/mcp',
});
