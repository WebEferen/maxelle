import { hasGoogleApp } from './google-app.js';
import type { Access, AppleApp, Category, McpDefinition } from './contracts.js';

type Row = readonly [
  id: string,
  name: string,
  url: string,
  category: Category,
  description: string,
];

/** The vendors' own servers. Each opens its own sign-in page and needs no key. */
const signIn: readonly Row[] = [
  [
    'notion',
    'Notion',
    'https://mcp.notion.com/mcp',
    'everyday',
    'Search and read your pages and databases.',
  ],
  ['todoist', 'Todoist', 'https://ai.todoist.net/mcp', 'everyday', 'Read your tasks and projects.'],
  [
    'ticktick',
    'TickTick',
    'https://mcp.ticktick.com/',
    'everyday',
    'Read your tasks, lists and habits.',
  ],
  [
    'evernote',
    'Evernote',
    'https://mcp.evernote.com/mcp',
    'everyday',
    'Search and read your notes.',
  ],
  ['dropbox', 'Dropbox', 'https://mcp.dropbox.com/mcp', 'everyday', 'Find and read your files.'],
  [
    'calendly',
    'Calendly',
    'https://mcp.calendly.com/',
    'everyday',
    'See your bookings and event types.',
  ],
  [
    'cal-com',
    'Cal.com',
    'https://mcp.cal.com/mcp',
    'everyday',
    'See your bookings and availability.',
  ],
  [
    'readwise',
    'Readwise',
    'https://mcp2.readwise.io/mcp',
    'everyday',
    'Search your highlights and saved articles.',
  ],
  [
    'ifttt',
    'IFTTT',
    'https://ifttt.com/mcp',
    'everyday',
    'See your applets and connected services.',
  ],
  [
    'airtable',
    'Airtable',
    'https://mcp.airtable.com/mcp',
    'work',
    'Read your bases, tables and records.',
  ],
  ['clickup', 'ClickUp', 'https://mcp.clickup.com/mcp', 'work', 'Read tasks, lists and docs.'],
  ['monday', 'monday.com', 'https://mcp.monday.com/mcp', 'work', 'Read boards and items.'],
  ['miro', 'Miro', 'https://mcp.miro.com/', 'work', 'Read your boards.'],
  ['granola', 'Granola', 'https://mcp.granola.ai/mcp', 'work', 'Search your meeting notes.'],
  [
    'fireflies',
    'Fireflies',
    'https://api.fireflies.ai/mcp',
    'work',
    'Search your meeting transcripts.',
  ],
  ['intercom', 'Intercom', 'https://mcp.intercom.com/mcp', 'work', 'Read customer conversations.'],
  ['attio', 'Attio', 'https://mcp.attio.com/mcp', 'work', 'Read your CRM records.'],
  [
    'zapier',
    'Zapier',
    'https://mcp.zapier.com/api/mcp/mcp',
    'work',
    'Reach the apps you connected in Zapier.',
  ],
  ['typeform', 'Typeform', 'https://api.typeform.com/mcp', 'work', 'Read forms and responses.'],
  ['tally', 'Tally', 'https://api.tally.so/mcp', 'work', 'Read forms and responses.'],
  ['paypal', 'PayPal', 'https://mcp.paypal.com/mcp', 'work', 'Read invoices and transactions.'],
  ['square', 'Square', 'https://mcp.squareup.com/mcp', 'work', 'Read orders, items and customers.'],
  [
    'higgsfield',
    'Higgsfield',
    'https://mcp.higgsfield.ai/mcp',
    'creative',
    'See your images, videos and projects.',
  ],
  ['suno', 'Suno', 'https://api.suno.com/mcp', 'creative', 'See your songs and playlists.'],
  ['canva', 'Canva', 'https://mcp.canva.com/mcp', 'creative', 'Find and read your designs.'],
  [
    'gamma',
    'Gamma',
    'https://mcp.gamma.app/mcp',
    'creative',
    'Read your presentations and documents.',
  ],
  ['webflow', 'Webflow', 'https://mcp.webflow.com/mcp', 'creative', 'Read your sites and content.'],
  ['wix', 'Wix', 'https://mcp.wix.com/mcp', 'creative', 'Read your sites and their data.'],
  [
    'gitlab',
    'GitLab',
    'https://gitlab.com/api/v4/mcp',
    'developer',
    'Read projects, issues and merge requests.',
  ],
  ['sentry', 'Sentry', 'https://mcp.sentry.dev/mcp', 'developer', 'Read errors and issues.'],
  [
    'vercel',
    'Vercel',
    'https://mcp.vercel.com/',
    'developer',
    'Read projects, deployments and logs.',
  ],
  [
    'netlify',
    'Netlify',
    'https://netlify-mcp.netlify.app/mcp',
    'developer',
    'Read sites and deployments.',
  ],
  [
    'supabase',
    'Supabase',
    'https://mcp.supabase.com/mcp',
    'developer',
    'Read projects and database structure.',
  ],
  ['posthog', 'PostHog', 'https://mcp.posthog.com/mcp', 'developer', 'Read product analytics.'],
  [
    'amplitude',
    'Amplitude',
    'https://mcp.amplitude.com/mcp',
    'developer',
    'Read product analytics.',
  ],
];
const open: readonly Row[] = [
  [
    'hugging-face',
    'Hugging Face',
    'https://huggingface.co/mcp',
    'developer',
    'Search models, datasets and papers.',
  ],
  [
    'context7',
    'Context7',
    'https://mcp.context7.com/mcp',
    'developer',
    'Look up current library documentation.',
  ],
  [
    'deepwiki',
    'DeepWiki',
    'https://mcp.deepwiki.com/mcp',
    'developer',
    'Ask about public GitHub repositories.',
  ],
  ['exa', 'Exa', 'https://mcp.exa.ai/mcp', 'everyday', 'Search the web and read pages.'],
];
/** Google lets only registered apps in: ours, or one the person registers. */
const google = [
  [
    'gmail',
    'Gmail',
    'https://gmailmcp.googleapis.com/mcp/v1',
    'Search and read your Google mail.',
    'gmail.readonly',
  ],
  [
    'google-calendar',
    'Google Calendar',
    'https://calendarmcp.googleapis.com/mcp/v1',
    'Read your calendars and events.',
    'calendar.calendarlist.readonly calendar.events.freebusy calendar.events.readonly',
  ],
  [
    'google-drive',
    'Google Drive',
    'https://drivemcp.googleapis.com/mcp/v1',
    'Find and read your files.',
    'drive.readonly',
  ],
] as const;

const define = (
  [id, name, url, category, description]: Row,
  access: Access,
  scope?: string,
): McpDefinition => ({
  id,
  name,
  kind: 'mcp',
  url,
  category,
  description,
  access,
  requiresToken: access !== 'open',
  readOnlyTools: [],
  readOnlyHinted: true,
  ...(scope ? { scope } : {}),
});

export const signInServices: readonly McpDefinition[] = [
  ...google.map(([id, name, url, description, scope]) =>
    define(
      [id, name, url, 'everyday', description],
      hasGoogleApp() ? 'sign-in' : 'own-app',
      scope
        .split(' ')
        .map((name) => 'https://www.googleapis.com/auth/' + name)
        .join(' '),
    ),
  ),
  ...signIn.map((row) => define(row, 'sign-in')),
  ...open.map((row) => define(row, 'open')),
];

const apps: readonly [app: AppleApp, name: string, description: string][] = [
  ['calendar', 'Apple Calendar', 'Read the calendars on this Mac, Google and iCloud ones too.'],
  ['mail', 'Apple Mail', 'Search and read the inboxes in Mail, Gmail too if you added it there.'],
  ['notes', 'Apple Notes', 'Search and read your notes. Locked ones stay closed.'],
  ['reminders', 'Apple Reminders', 'Read your reminder lists.'],
  ['contacts', 'Apple Contacts', 'Find a phone number or an email address.'],
];
export const appleServices: readonly McpDefinition[] = apps.map(([app, name, description]) => ({
  id: 'apple-' + app,
  name,
  kind: 'mcp',
  url: '',
  app,
  category: 'mac',
  description,
  access: 'open',
  readOnlyTools: [],
  readOnlyHinted: true,
}));
