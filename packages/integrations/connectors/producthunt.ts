import { defineConnector } from '../connector.js';

export default defineConnector({
  id: 'producthunt',
  name: 'Product Hunt',
  description: 'Read launches, votes and comments. A launch is submitted on producthunt.com.',
  category: 'work',
  access: 'key',
  url: 'https://api.producthunt.com/v2/api/graphql',
  builtin: true,
  changes: false,
  guide: {
    label: 'Developer token',
    placeholder: '',
    steps: [
      'Open producthunt.com/v2/oauth/applications and add an application. Any redirect address will do.',
      'On that page create a developer token and paste it here.',
      'Product Hunt asks businesses to write to hello@producthunt.com before using its API.',
    ],
  },
});
