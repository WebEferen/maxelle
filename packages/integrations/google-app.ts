import type { Access, ConnectorGuide } from './contracts.js';
import type { OwnApp } from './sign-in.js';

/**
 * Maxelle's own app at Google, of the type Desktop app. Google does not treat the secret of such an
 * app as confidential. Until both are filled in, people register an app of their own.
 */
export const googleApp: OwnApp = { clientId: '', clientSecret: '' };
export const hasGoogleApp = (app: OwnApp = googleApp): boolean =>
  app.clientId !== '' && app.clientSecret !== '';

/** Google lets only registered apps in: ours, or one the person registers. */
export const googleAccess = (): Access => (hasGoogleApp() ? 'sign-in' : 'own-app');
export const googleScope = (...names: string[]): string =>
  names.map((name) => 'https://www.googleapis.com/auth/' + name).join(' ');
export const googleGuide = (api: string): ConnectorGuide => ({
  label: 'Client ID',
  placeholder: '',
  steps: [
    `At console.cloud.google.com create a project, then enable ${api} and the MCP service next to it in the API Library.`,
    'Open Google Auth Platform, fill in the consent screen and add yourself as a test user.',
    'Under Clients create an OAuth client of the type Desktop app, and turn on the option for an AI-powered agent.',
    'Copy the client ID and the client secret here, then sign in with your Google account.',
  ],
});
