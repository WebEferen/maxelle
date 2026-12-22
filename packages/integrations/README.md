# Jinx integrations

Use Node.js 22.13 or later. The desktop runtime mounts this service alongside its model adapters. To run just the integration service for development, use `node packages/integrations/cli.js`. One process owns the fixed control port, `127.0.0.1:47831`.

## Add an MCP service

Set `JINX_CONNECTORS_FILE` to the absolute path of a JSON file and restart the runtime. Entries appear in the Integrations catalog and can be installed from the desktop UI. Replace the illustrative host and tool name below with the real service endpoint and its documented read operation.

```json
[
  {
    "id": "team-handbook",
    "name": "Team handbook",
    "kind": "mcp",
    "url": "https://handbook.example.org/mcp",
    "description": "Search internal policies on your authenticated public HTTPS endpoint.",
    "requiresToken": true,
    "readOnlyTools": ["search_handbook"]
  }
]
```

The manifest is supplied by the local operator. Treat its read-tool allowlist as reviewed configuration. A custom MCP server installed directly by URL must mark each offered tool `readOnlyHint: true`. These labels express the server operator’s promise. Install services you trust with least-privilege credentials. Jinx requires a separate user action to invoke a tool. Incoming events are stored as data and cannot run a tool. GitHub also receives the `X-MCP-Readonly: true` header.

The client supports Streamable HTTP over public HTTPS on port 443. It pins the connection to a checked DNS answer and rejects redirects, anonymous-to-private address changes, and credentials embedded in URLs. Unsupported transports and OAuth-only services require an adapter extension. The Microsoft Learn preset requires no credential. The GitHub MCP preset accepts a scoped bearer token. A supplied bearer lives in process memory until the runtime exits. Renew it by configuring the same integration ID and endpoint again.

## Add a webhook driver

Pass a trusted JavaScript manifest to `startServer({connectorManifests: [driver]})`. The built-in GitHub implementation in `github-webhook.js` is the reference. Give a driver a stable `id`, `name`, `kind: 'webhook'`, `description` and `verifyAndNormalize({raw, headers, signingSecret})`. This function verifies the provider’s signature over the original request bytes, then returns a `deliveryId` plus `details` containing `type`, `summary` and optional `repository` and `action` strings. Throw `ApiError(401, safeMessage)` on failed authentication. Registration makes the driver visible to every client using the catalog API.

On initial installation, `/v1/integrations` returns a `webhookSecret` once and an `integration.webhookPath`. Configure an HTTPS reverse proxy or tunnel on a host that can reach this runtime. Expose **only** `POST /hooks/<instance-id>`, preserve the raw body and signature headers, and keep the control endpoints private. For GitHub, set the repository webhook URL to the public HTTPS path, select `application/json`, paste the signing secret and select events. Send a test delivery to verify the complete path. The localhost service itself does not provide a public endpoint. A sleeping or disconnected laptop needs the provider’s redelivery mechanism or a separately deployed relay.

The SQLite inbox retains the newest 500 normalized events. Replay receipts retain the sender delivery ID and signed-body digest for up to 30 days or 50,000 deliveries across integrations, whichever bound is reached first. Removing an integration also removes its events and receipts. Duplicate deliveries within that window acknowledge successfully with `accepted: false`.

## Control API

The native bridge supplies the local `Bearer` secret from `~/.jinx/integrations/control-token`. `JINX_INTEGRATIONS_DIR` overrides the directory. The control file is created mode `0600` on POSIX. On Windows use the current user’s private profile directory with its native ACL. Browser origins are rejected. The public webhook path verifies its own provider-specific signing secret.

| Method and path | Request or result |
| --- | --- |
| `GET /v1/integrations` | Catalog manifest metadata and configured integrations. |
| `POST /v1/integrations` | `{id, name, kind, provider, url?, token?}` installs an instance or edits its name or token at the same endpoint. `url` is required for custom MCP. |
| `DELETE /v1/integrations/:id` | Remove the instance and its local data. |
| `POST /v1/integrations/:id/test` | Send `{}` to initialize/list a remote MCP service, or inspect whether a genuine webhook delivery has arrived. |
| `POST /v1/integrations/:id/tools` | Send `{}` to list permitted tools and JSON input schemas. |
| `POST /v1/integrations/:id/call` | `{name, arguments}` invokes one explicitly selected permitted tool. |
| `GET /v1/inbox` | Newest normalized deliveries, with immutable source and delivery IDs. |

Install optional dependencies to run the real MCP client and the wire-level transport test. The webhook path uses Node built-ins. Run `node --test packages/integrations/integrations.test.js` from the workspace root.

[GitHub MCP configuration](https://github.com/github/github-mcp-server/blob/main/docs/remote-server.md) · [GitHub webhook validation](https://docs.github.com/en/webhooks/using-webhooks/validating-webhook-deliveries) · [Microsoft Learn MCP reference](https://learn.microsoft.com/en-us/training/support/mcp-developer-reference)
