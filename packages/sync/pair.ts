/**
 * What the QR code on the computer says. No app answers to this scheme, so a phone's own camera
 * has nothing to open or search for, and the code stays out of browsers.
 */
const scheme = 'MAXELLE-SYNC:';

export const pairText = (code: string): string => scheme + code;

export function pairCode(text: string): string | undefined {
  return text.startsWith(scheme) ? text.slice(scheme.length) : undefined;
}
