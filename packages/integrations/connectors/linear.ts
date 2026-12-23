import { defineConnector } from '../connector.js';

export default defineConnector({
  id: 'linear',
  name: 'Linear MCP',
  description: 'Read issues and projects. Creates or changes them when you approve it.',
  category: 'work',
  access: 'sign-in',
  url: 'https://mcp.linear.app/mcp',
  tokenHelp:
    'Use a Linear API key with the Read permission, and Write if agents may prepare changes.',
  guide: {
    label: 'Linear API key',
    placeholder: 'lin_api_…',
    steps: [
      'In Linear open Settings, then Security & access.',
      'Under Personal API keys choose New API key.',
      'Give it the Read permission. Add Write if your agents may prepare changes for you to approve.',
      'Create the key and paste it below.',
    ],
  },
  logo: 'M2.886 4.18A11.982 11.982 0 0 1 11.99 0C18.624 0 24 5.376 24 12.009c0 3.64-1.62 6.903-4.18 9.105L2.887 4.18ZM1.817 5.626l16.556 16.556c-.524.33-1.075.62-1.65.866L.951 7.277c.247-.575.537-1.126.866-1.65ZM.322 9.163l14.515 14.515c-.71.172-1.443.282-2.195.322L0 11.358a12 12 0 0 1 .322-2.195Zm-.17 4.862 9.823 9.824a12.02 12.02 0 0 1-9.824-9.824Z',
});
