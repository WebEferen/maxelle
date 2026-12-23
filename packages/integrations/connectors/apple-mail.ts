import { defineConnector } from '../connector.js';

export default defineConnector({
  id: 'apple-mail',
  name: 'Apple Mail',
  description:
    'Search and read the inboxes in Mail, Gmail too if you added it there. Opens a ready message when you approve it.',
  category: 'mac',
  access: 'open',
  url: '',
  app: 'mail',
  acts: {
    'mail-draft': ({ to, cc, subject, body }) => ({
      name: 'write_mail',
      arguments: { to: to.join('\n'), cc: cc.join('\n'), subject, body },
    }),
  },
  icon: 'mail',
});
