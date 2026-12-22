/** Public addresses and names. None of them is a secret. */
export const cloud = {
  origin: 'https://maxelle.ai',
  issuer: 'https://clerk.maxelle.ai',
  desktopClient: 'GGn5Z3klmvdPTMXP',
  /** The Clerk OAuth client of the phone app. Empty until it exists, and then refused. */
  mobileClient: '' as string,
} as const;
