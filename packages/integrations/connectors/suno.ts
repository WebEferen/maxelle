import { defineConnector } from '../connector.js';

export default defineConnector({
  id: 'suno',
  name: 'Suno',
  description: 'See your songs and playlists.',
  category: 'creative',
  access: 'sign-in',
  url: 'https://api.suno.com/mcp',
  logo: 'M16.5 0C20.642 0 24 5.373 24 12h-9c0 6.627-3.358 12-7.5 12C3.358 24 0 18.627 0 12h9c0-6.627 3.358-12 7.5-12Z',
});
