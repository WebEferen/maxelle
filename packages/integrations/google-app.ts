import type { OwnApp } from './sign-in.js';

/**
 * Maxelle's own app at Google, of the type Desktop app. Google does not treat the secret of such an
 * app as confidential. Until both are filled in, people register an app of their own.
 */
export const googleApp: OwnApp = { clientId: '', clientSecret: '' };
export const hasGoogleApp = (app: OwnApp = googleApp): boolean =>
  app.clientId !== '' && app.clientSecret !== '';
