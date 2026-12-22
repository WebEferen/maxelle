import { defineConnector } from '../connector.js';

export default defineConnector({
  id: 'microsoft-learn',
  name: 'Microsoft Learn',
  description: 'Search and read Microsoft technical documentation.',
  category: 'developer',
  access: 'open',
  url: 'https://learn.microsoft.com/api/mcp',
  readOnlyTools: ['microsoft_docs_search', 'microsoft_docs_fetch', 'microsoft_code_sample_search'],
  icon: 'learn',
});
