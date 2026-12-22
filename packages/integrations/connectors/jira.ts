import { defineConnector } from '../connector.js';

export default defineConnector({
  id: 'jira',
  name: 'Jira MCP',
  description: 'Search and read Jira work items.',
  category: 'work',
  access: 'sign-in',
  url: 'https://mcp.atlassian.com/v2/mcp',
  tokenHelp:
    'Paste email:api_token for a personal token, or a service account API key. Give it only the read and search Jira scopes. Your Atlassian admin must allow API tokens.',
  basicAuth: true,
  // The generic executeRead router is left out because its target tool cannot be checked here.
  readOnlyTools: [
    'atlassianUserInfo',
    'getAccessibleAtlassianResources',
    'getJiraIssue',
    'searchJiraIssuesUsingJql',
  ],
  guide: {
    label: 'Email and API token, or service account key',
    placeholder: 'you@company.com:api_token',
    steps: [
      'Open id.atlassian.com/manage-profile/security/api-tokens and choose Create API token with scopes.',
      'Select only the Jira read and search scopes.',
      'Paste your account email, a colon and the token, like you@company.com:token. A service account key goes in on its own.',
      'If it is rejected, ask your Atlassian admin to allow API tokens for the Atlassian MCP server.',
    ],
  },
  logo: 'M11.571 11.513H0a5.218 5.218 0 0 0 5.232 5.215h2.13v2.057A5.215 5.215 0 0 0 12.575 24V12.518a1.005 1.005 0 0 0-1.005-1.005zm5.723-5.756H5.736a5.215 5.215 0 0 0 5.215 5.214h2.129v2.058a5.218 5.218 0 0 0 5.215 5.214V6.758a1.001 1.001 0 0 0-1.001-1.001zM23.013 0H11.455a5.215 5.215 0 0 0 5.215 5.215h2.129v2.057A5.215 5.215 0 0 0 24 12.483V1.005A1.001 1.001 0 0 0 23.013 0Z',
});
