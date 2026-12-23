import { defineConnector } from '../connector.js';

export default defineConnector({
  id: 'x',
  name: 'X',
  description:
    'Your own posts, mentions and search. Posts when you approve them. X charges your own app for it.',
  category: 'work',
  access: 'own-app',
  url: 'https://api.x.com/',
  builtin: true,
  guide: {
    label: 'Client ID',
    placeholder: '',
    steps: [
      'Open console.x.com, sign in with the account that will post and create an app.',
      'Buy credits and set a spending limit per billing cycle. Reading and posting are paid from them.',
      'In the app, turn on OAuth 2.0 and choose Native App, so there is no client secret.',
      'Add this callback address exactly: http://127.0.0.1:47831/oauth/callback',
      'Copy the OAuth 2.0 Client ID from Keys and tokens and paste it here.',
    ],
  },
});
