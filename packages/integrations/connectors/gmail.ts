import type { Mail } from '../acts.js';
import { defineConnector } from '../connector.js';
import { googleAccess, googleGuide, googleScope } from '../google-app.js';

const message = ({ to, cc, subject, body, replyTo }: Mail) => ({
  to,
  ...(cc.length ? { cc } : {}),
  subject,
  body,
  ...(replyTo ? { replyToMessageId: replyTo } : {}),
});

export default defineConnector({
  id: 'gmail',
  name: 'Gmail',
  description: 'Search and read your Google mail. Writes a draft or sends when you approve it.',
  category: 'everyday',
  access: googleAccess(),
  url: 'https://gmailmcp.googleapis.com/mcp/v1',
  scope: googleScope('gmail.readonly', 'gmail.compose'),
  acts: {
    'mail-draft': (mail) => ({ name: 'create_draft', arguments: message(mail) }),
    'mail-send': (mail) => ({ name: 'send_message', arguments: message(mail) }),
  },
  guide: googleGuide('the Gmail API'),
  logo: 'M24 5.457v13.909c0 .904-.732 1.636-1.636 1.636h-3.819V11.73L12 16.64l-6.545-4.91v9.273H1.636A1.636 1.636 0 0 1 0 19.366V5.457c0-2.023 2.309-3.178 3.927-1.964L5.455 4.64 12 9.548l6.545-4.91 1.528-1.145C21.69 2.28 24 3.434 24 5.457z',
});
