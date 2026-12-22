<img src="docs/brand/jinx-avatar.png" alt="Jinx" width="104">

# Jinx

Jinx is a desktop workspace for your personal team of AI assistants. Start a conversation with one agent, invite another when you need a second perspective, and turn a useful line from the conversation into a dated task. Your calendar, notes and conversation history live on your computer.

![Jinx desktop interface. A conversation with Mira becomes a task and appears on the calendar, followed by the integrations catalog.](docs/media/jinx-desktop.gif)

*Recorded in the native Linux desktop app. A walking-tour note becomes a dated task, with the original conversation one click away. The flow works offline.*

## Try it in a minute

Use Node.js 24 LTS. The preview has no external runtime dependencies.

```sh
npm run preview
```

Open [127.0.0.1:4173](http://127.0.0.1:4173), create your profile and select **Mira**. Type “Plan the first three stops for our city walk” and choose **Save note**. Open the message actions, create a task and give it a date. The same task appears on the calendar and keeps a link to the conversation. The preview saves changes in this browser.

## Use the desktop application

The native application adds SQLite storage, the OS credential store, model access, microphone dictation, system notifications and a local integration service. Install the [Tauri platform prerequisites](https://v2.tauri.app/start/prerequisites/), Rust, Node.js 24 and the Tauri CLI. Linux builds also need ALSA and D-Bus development headers.

```sh
cargo install tauri-cli --version "^2" --locked
npm ci
npm run runtime:prepare
npm run desktop
```

Run `npm run bundle` to build an installer for the current machine. The **Build desktop installers** workflow builds development installers on macOS, Windows and Linux and attaches them to its workflow run. Distribution signing and notarization require the publisher's credentials. The embedded Node runtime and the two vendors' agent runtimes account for most of the package size.

## Work with your team

| In Jinx | What you can do |
| --- | --- |
| **Team & conversations** | Give an agent a role and instructions. Invite colleagues into an existing conversation, select the replying agent and keep the shared history. |
| **Voice** | Dictate a draft for up to 45 seconds. Stop to review the recording status, explicitly choose transcription with OpenAI Whisper and edit the returned text before sending. |
| **To do & calendar** | Create standalone tasks or save them from messages. Set an owner, deadline and reminder. Add calendar events and keep undated work in To do. |
| **Integrations** | Install an MCP preset, enter a custom HTTPS endpoint, inspect a server's tools or connect signed webhook deliveries. GitHub offers both connection types. |
| **Automation** | After installing a GitHub webhook, open **Settings → Agent automation**, choose a source and owner, and enable the issue rule. Newly received `issues.opened` deliveries can create local tasks while Jinx runs. |

### Choose a provider

Settings lets you select the provider and model. All four adapters implement the same message contract. A group conversation calls the selected speaker once per turn.

| Provider | Setup |
| --- | --- |
| Ollama | Start Ollama on this computer and download a model, for example `ollama pull llama3.2`. Jinx queries the loopback server and checks its model metadata before sending the conversation. |
| OpenAI API | Save an API key in Settings and select a Chat Completions–compatible model. The native app uses the system credential store. |
| Claude Agent SDK | Set `ANTHROPIC_API_KEY` in the environment that launches Jinx and select your Claude model or alias. |
| Codex SDK | Use the OpenAI key in Settings or supply `CODEX_API_KEY` to Jinx. Select a model available to that API account. |

A cloud request includes your profile, the selected agent's instructions and recent conversation turns. Notes, scheduling and the calendar work offline. Agent SDKs run in temporary working directories. Dictation sends audio only when you choose transcription. Microphone capture stops at the recording limit and unsent audio expires. Reminders depend on the desktop application running and on OS notification permissions.

### Connect GitHub or another service

1. Open **Integrations** and select **GitHub**. Choose **MCP** to read repository information using a scoped token. Choose **Webhook** to receive events. You can install both.
2. For MCP, test the connection, list the offered tools, inspect the arguments and run a read-only tool explicitly. Microsoft Learn works without a token. A custom MCP server uses public HTTPS and declares its read tools. A custom server's annotations are supplied by its operator.
3. For a webhook, copy the signing secret at creation. Route only `POST /hooks/<id>` from your HTTPS ingress to the local listener at `127.0.0.1:47831`. In GitHub's webhook settings use the public URL, the same secret and `application/json`. Send a ping and inspect the inbox. The separate `/v1/` control API stays local. Incoming payloads are signature-checked before processing, duplicate deliveries are suppressed, and Jinx retains bounded event summaries.

The desktop can receive webhooks while it is running and reachable through your ingress. For delivery while a laptop is asleep, a durable hosted relay is a separate deployment. MCP access tokens supplied in the app remain in the integration service's memory for the session.

## Extend Jinx

| Module | Responsibility |
| --- | --- |
| `apps/desktop/ui` | Responsive desktop UI, including the browser preview. |
| `apps/desktop/src-tauri` | Native window, SQLite, OS secrets, microphone, notifications and supervision of the Node runtime. |
| `packages/core` | Portable workspace state, agents, messages, tasks, calendar and reminder rules. This is the boundary for a future mobile client. |
| `packages/providers` | Provider descriptors, the common request contract, official SDK adapters and provider contract tests. |
| `packages/integrations` | Connector manifests, Streamable HTTP MCP clients, webhook verification, receipts and the event inbox. |
| `packages/runtime` | The composition root and the locked provider runtime dependencies shipped with the native application. |

**Add a model.** Implement `{ id, generate(turn, context) }`, add its descriptor to `packages/providers/catalog.js` and register the adapter in `packages/runtime/server.js`. An adapter accepts ordered `{role, content}` messages and returns final text. Credentials and cancellation travel separately in the host context. The same request is exposed to authorized local clients as `POST /v1/models/reply`.

```json
{
  "provider": "ollama",
  "model": "llama3.2",
  "messages": [{ "role": "user", "content": "Help me plan tomorrow." }]
}
```

The response is `{"text":"…"}`. Use the owner-only `control-token` from the integration data directory in an HTTP Bearer header. Never include it in a web page. The desktop bridge obtains it automatically. See [the adapter contract](packages/providers/index.d.ts) and [fixture-based adapter tests](packages/providers/registry.test.js).

**Add an MCP preset.** Set `JINX_CONNECTORS_FILE` to the absolute path of a JSON file containing an array of descriptors. Each entry supplies `id`, `name`, `kind: "mcp"`, an HTTPS `url`, a description, `requiresToken` and an explicit `readOnlyTools` list. The runtime exposes the catalog to the UI. To add a webhook format, inject a driver with `verifyAndNormalize` when creating the service. Test the signature over the original request bytes and supply a stable delivery ID. See [the connector registry](packages/integrations/catalog.js) and [integration tests](packages/integrations/integrations.test.js).

## Verify and build

```sh
npm ci
npm test
npm run build:web
npm run runtime:prepare
cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml
npm run bundle
```

The test suite covers provider mapping, room membership, message-to-task references, reminder scheduling, signed webhook delivery, replay suppression, and the MCP protocol using a test server. Local protocol tests do not require a live account. UI preview records live separately from the native SQLite workspace.

**Current scope.** This is a desktop development build. The mobile app, cross-device call handoff, continuous multi-party voice, subscription billing and passive habit learning are planned. The mobile direction is an Expo client in this monorepo, sharing the domain and event contracts with desktop while owning its audio session, notifications and OS permissions.
