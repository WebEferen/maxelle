import { readFileSync } from 'node:fs';
import type { Access, ConnectorGuide } from './contracts.js';
import type { OwnApp } from './sign-in.js';

/**
 * Maxelle's own app at Google, of the type Desktop app. The packaging script writes the file when it
 * is given the credentials, so they are not in this repository. Without it people register their own.
 */
export function readGoogleApp(
  file: string | URL = new URL('./google-app.json', import.meta.url),
): OwnApp {
  try {
    const { clientId, clientSecret } = JSON.parse(readFileSync(file, 'utf8')) as Partial<OwnApp>;
    if (typeof clientId === 'string' && typeof clientSecret === 'string')
      return { clientId, clientSecret };
  } catch {
    // No file in this build.
  }
  return { clientId: '', clientSecret: '' };
}
export const googleApp: OwnApp = readGoogleApp();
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
