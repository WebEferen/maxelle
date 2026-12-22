import { defineConnector } from '../connector.js';

export default defineConnector({
  id: 'typeform',
  name: 'Typeform',
  description: 'Read forms and responses.',
  category: 'work',
  access: 'sign-in',
  url: 'https://api.typeform.com/mcp',
});
