# Maxelle integrations

Maxelle can call read-only MCP tools and receive signed webhooks. The desktop app launches a bundled Node runtime on `127.0.0.1:47831`. Open **Integrations** to configure a source, test the connection, inspect tools or review incoming events.

## Run from source

Use Node.js 24 or later. From the monorepo root, these commands start the standalone integration service with the lockfile dependencies and compiled TypeScript.

```sh
npm ci --include=optional
npm run compile
npm start --workspace @maxelle/integrations
```

The standalone service and the desktop runtime use the same port. Stop the standalone service before opening the desktop app. For a desktop development build, `npm run runtime:prepare` stages the model adapters, MCP SDK and Node executable for the build machine’s platform. Distributed installers contain this prepared runtime. `npm test` includes the signed webhook and Streamable HTTP protocol tests.

## Add an MCP service

**GitHub MCP** accepts a scoped GitHub bearer token. **Jira MCP** connects to the Atlassian v2 endpoint with `email:api_token` (sent as Basic auth) or a service account API key; an Atlassian admin must allow API tokens. **Linear MCP** uses Linear's read-only endpoint with an API key. **Microsoft Learn** supports anonymous documentation queries. Choose **Custom MCP** for a server with its own public HTTPS endpoint. Maxelle uses Streamable HTTP, requires port 443, pins each connection to a validated public DNS answer and rejects redirects, URL credentials, query strings and fragments. The bearer for an installed source stays in runtime memory and can be re-entered after restart. OAuth flows and local stdio transports require a new adapter.

For a reusable preset, point `MAXELLE_CONNECTORS_FILE` to an absolute JSON file and restart the process that launches the runtime. Replace the illustrative host and tool name with values supplied by the service operator.

```json
[
  {
    "id": "team-handbook",
    "name": "Team handbook",
    "kind": "mcp",
    "url": "https://handbook.example.org/mcp",
    "description": "Search the engineering handbook.",
    "requiresToken": true,
    "readOnlyTools": ["search_handbook"]
  }
]
```

A preset exposes only allowlisted tools and honors an explicit `readOnlyHint: false`. A custom URL requires `readOnlyHint: true` on each tool. Both paths reject an explicit destructive hint. These annotations come from the remote server, so give each integration only the access its job needs. The GitHub preset also sends `X-MCP-Readonly: true`. The manifest file can contain up to 100 MCP definitions in 64 KiB, with up to 250 read-tool names per definition. [Connector registry](./catalog.ts)

## Receive webhooks

1. Install **GitHub webhooks**. Copy the signing secret from the initial response and note the instance’s `/hooks/<id>` path.
2. Configure an HTTPS ingress that forwards only `POST /hooks/<id>` to the local runtime and preserves the exact request bytes and signature headers. The runtime binds to loopback. Receiving while the desktop is offline requires provider redelivery or a separately deployed relay.
3. Set GitHub’s webhook URL to the public ingress path, select `application/json`, enter the signing secret and choose the events. Send a test delivery. The inbox displays its normalized summary. [GitHub webhook validation](https://docs.github.com/en/webhooks/using-webhooks/validating-webhook-deliveries)

For another sender, register a trusted `WebhookDefinition` via `startServer({connectorManifests: [driver]})`. Its `verifyAndNormalize({raw, headers, signingSecret})` verifies the original bytes and returns a stable `deliveryId` plus `details` with `type`, `summary` and optional `action` and `repository` strings. Throw `new ApiError(401, safeMessage)` on failed verification. The JSON manifest file supports MCP descriptors only. [Driver contract](./contracts.ts) · [GitHub driver](./github-webhook.ts)

The SQLite inbox retains the newest 500 normalized events across sources. The runtime stores the signed-body digest and delivery ID to detect redelivery. Receipts expire after 30 days or after 50,000 newer receipts. A duplicate returns HTTP 200 with `accepted: false`. Deleting a source also deletes its events and receipts. Raw webhook bodies are not stored.

## Local control API

The desktop bridge reads `control-token` from the `integrations` directory inside Tauri’s app data directory. The standalone service defaults to `.maxelle/integrations` under the current user’s home directory and honors `MAXELLE_INTEGRATIONS_DIR`. Both keep `integrations.sqlite3` there. POSIX permissions are `0700` for the directory and `0600` for the token and database. On Windows, use a directory with a user-private ACL. Control requests require a local `Host`, no `Origin` header and `Authorization: Bearer <control-token>`. Webhooks authenticate separately. [Native bridge](../../apps/desktop/src-tauri/src/runtime.rs)

| Method and path                   | Request or result                                                                                                                                                                    |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `GET /v1/integrations`            | Catalog metadata and installed sources.                                                                                                                                              |
| `POST /v1/integrations`           | `{id, name, kind, provider, url?, token?}` installs an instance or edits its name or token. Supply `url` for a custom MCP endpoint. A different endpoint requires a new instance ID. |
| `DELETE /v1/integrations/:id`     | Remove the instance and its local data.                                                                                                                                              |
| `POST /v1/integrations/:id/test`  | Send `{}` to discover available MCP tools or check the most recent signed webhook delivery.                                                                                          |
| `POST /v1/integrations/:id/tools` | Send `{}` to list permitted tools and their input schemas when supplied.                                                                                                             |
| `POST /v1/integrations/:id/call`  | `{name, arguments}` invokes one permitted MCP tool.                                                                                                                                  |
| `POST /v1/assist`                 | `{provider, model, messages}` returns `{text, steps, question?}`. The model may call up to three read tools from installed MCP sources first.                                        |
| `GET /v1/inbox`                   | Newest normalized deliveries, with source and delivery IDs.                                                                                                                          |

[HTTP implementation](./server.ts) · [Protocol tests](./integrations.test.ts) · [GitHub MCP configuration](https://github.com/github/github-mcp-server/blob/main/docs/remote-server.md) · [Microsoft Learn MCP reference](https://learn.microsoft.com/en-us/training/support/mcp-developer-reference)
