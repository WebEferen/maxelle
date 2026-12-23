/** Public addresses and names. None of them is a secret. */
export const cloud = {
  origin: 'https://maxelle.ai',
  /** Where every request for signing in goes, and where the keys of the tokens are. */
  auth: 'https://auth.maxelle.ai/auth/v1',
  /** What a token may name as its issuer: the project's own address now, or `auth` later. */
  issuers: ['https://bfmsnvgupfcwrlibhkre.supabase.co/auth/v1', 'https://auth.maxelle.ai/auth/v1'],
  publishableKey: 'sb_publishable_2u2noQ9op0Tbn1IALnjOTA_11yxzfMi',
  /** The sign-in being replaced. It goes once every installed app has signed in again. */
  clerk: {
    issuer: 'https://clerk.maxelle.ai',
    desktopClient: 'GGn5Z3klmvdPTMXP',
    mobileClient: 'MFD2C4HYWMcuTZXp',
  },
} as const;

/**
 * The sign-in with a code from an email waits for a working mail server. While this is false the apps
 * offer only Google and GitHub and refuse the email steps. The desktop host reads this line too.
 */
export const emailSignIn: boolean = false;
