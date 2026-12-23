# Integrations

Each integration is one file in [`connectors/`](connectors). To add one:

1. Create `connectors/<id>.ts`. The file name is the integration's `id`.
2. Add it to the list in `connectors/index.ts`. The order there is the order people see.
3. Run `npm test`.

```ts
import { defineConnector } from '../connector.js';

export default defineConnector({
  id: 'example',
  name: 'Example',
  description: 'Read your pages.',
  category: 'work',
  access: 'sign-in',
  url: 'https://mcp.example.com/mcp',
  logo: 'M0 0h24v24H0z',
});
```

| Field           | Meaning                                                                                                                                       |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `category`      | `mac`, `everyday`, `work`, `creative` or `developer`                                                                                          |
| `access`        | `open`: no account. `sign-in`: the service's own page. `key`: a token. `own-app`: the person registers an app and gives its ID and secret     |
| `url`           | The service's own MCP server: public HTTPS, without a query or credentials                                                                    |
| `logo`          | The `d` of a single SVG path on a 24 by 24 grid. Use `icon` for one of Maxelle's icons. With neither, people see the first letter of the name |
| `guide`         | Where to get a key: the field's label, a placeholder and the steps                                                                            |
| `tokenHelp`     | With `sign-in`, also lets people paste a key                                                                                                  |
| `scope`         | What to ask for when signing in                                                                                                               |
| `readOnlyTools` | The only tools agents may run. Without it, only tools the server marks as read-only                                                           |
| `acts`          | What a person can approve: `mail-draft`, `mail-send` or `event`, each turned into one tool call. Agents cannot run these by themselves        |
| `headers`       | Extra headers for every request                                                                                                               |
| `basicAuth`     | A token shaped like `email:token` goes as Basic auth                                                                                          |

Programs that run on this computer are not connector files. They come from the public MCP directory: npm or PyPI packages over stdio with an exact version and no arguments to fill in. See `directory.ts` for what is accepted and `local.ts` for how they run.

Services that send events implement `WebhookDefinition` instead, see `connectors/github-webhook.ts`.

Logos come from [Simple Icons](https://simpleicons.org) (CC0). They are trademarks of their owners and only identify the service.
