import { defineConnector } from '../connector.js';

export default defineConnector({
  id: 'vercel',
  name: 'Vercel',
  description: 'Read projects, deployments and logs.',
  category: 'developer',
  access: 'sign-in',
  url: 'https://mcp.vercel.com/',
  logo: 'm12 1.608 12 20.784H0Z',
});
