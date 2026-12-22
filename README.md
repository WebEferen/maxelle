<img src="docs/brand/maxelle-avatar.png" alt="Maxelle" width="104">

# Maxelle

Maxelle 0.1.1 is a desktop app for a personal team of AI assistants. Start a conversation with Mira, invite Maxelle or Niko into the same room, and turn a message into a task. Give the task a date and it appears on the calendar with a link back to its source. Rooms, profiles and the planner are stored on your computer.

![Maxelle desktop workspace and agent, conversation, planner and integration controls](docs/media/maxelle-desktop.gif)

## Try the workspace

From the repository root, use Node.js 24 and npm.

```sh
npm ci
npm run preview
```

Open [the local preview](http://127.0.0.1:4173). Enter your name, open Mira’s profile and start a conversation. Type an idea and choose **Save note**. Choose **Create task** under that message, give it a due date and open **Calendar**. The browser keeps this workspace in IndexedDB. Native model access, microphone capture and live integrations are available in the desktop app.

## Run the desktop app

Install Rust, the Tauri v2 CLI and the native build prerequisites for your platform. Linux also requires ALSA and D-Bus development headers. The CI workflow lists the packages used on Ubuntu. [Platform prerequisites](https://v2.tauri.app/start/prerequisites/) · [Build workflow](.github/workflows/desktop.yml)

```sh
cargo install tauri-cli --version "^2" --locked
npm ci
npm run runtime:prepare
npm run desktop
```

Prepare the runtime on the target OS and architecture. This step stages Node, the SDK dependencies and the vendor agent CLIs. Run `npm run bundle` to produce the installer for the current machine. GitHub Actions defines DMG builds for Apple silicon, NSIS installers for Windows x64 and DEB packages for Linux x64. The workflow uploads artifacts to its run. Public distribution signing and notarization require publisher credentials.

## Use the team

| Feature | How it works |
| --- | --- |
| Conversations | Create an agent with a name, role and instructions. Invite agents into an existing room and select one speaker per turn. Messages keep their author and shared history. |
| Dictation | Choose **Dictate** with an OpenAI key configured. Record up to 45 seconds. After you stop, choose whether to send the recording to OpenAI for transcription. The transcript opens as an editable draft. |
| Tasks and calendar | Create tasks directly or from messages. Assign an owner, deadline and reminder. Add events with start and end times. Notifications require permission and an open app. |
| Integrations | Connect GitHub or Microsoft Learn through MCP, register a custom HTTPS MCP endpoint, or install a signed GitHub webhook. Inspect a read tool and its arguments before invoking it. |
| Agent automation | Install the GitHub webhook and subscribe it to Issues events. Under **Settings → Agent automation → Configure**, choose the source and owner. Each eligible new `issues.opened` delivery produces a local review task. Open the task to see its source. |

The webhook receiver listens on loopback. GitHub needs an HTTPS ingress that forwards only the selected hook path while the desktop is reachable. MCP bearer tokens supplied in the UI live in the service’s memory for the session. [Integration setup and API](packages/integrations/README.md)

### Select a conversation provider

| Settings option | Configuration |
| --- | --- |
| **Ollama** | Start Ollama locally and download a model, such as `ollama pull llama3.2`. Maxelle verifies that the local daemon reports model weights. |
| **OpenAI API** | Save an OpenAI key in Settings and select a Chat Completions–compatible model. The desktop stores the key in the OS credential store. |
| **Claude Agent SDK** | Set `ANTHROPIC_API_KEY` in the environment that launches Maxelle. Select an available Claude model or alias. |
| **Codex SDK** | Use the saved OpenAI key or supply `CODEX_API_KEY` to the process. Select a model available to that API account. |

When you send a cloud turn, the service receives the profile, instructions for the selected agent and recent room history. Saving a note makes no immediate model request. The note becomes part of the room history for subsequent turns.

## Development

```sh
npm ci
npm run check
npm test
npm run build:web
```

The workspace uses strict TypeScript for application code, shared packages and their contracts. The Tauri host is Rust. Run native tests after preparing the runtime with `cargo test --locked --manifest-path apps/desktop/src-tauri/Cargo.toml`.

| Code | Responsibility |
| --- | --- |
| [Desktop UI](apps/desktop/ui) and [platform bridge](apps/desktop/bridge) | Screens, device-local application state and typed entry points to the host. |
| [Design system](packages/design-system) | Glass surfaces, shared buttons, native inputs and selects, menus, icons and keyboard interaction. |
| [Core](packages/core) | Serializable workspace, room membership, task and event records, reminder receipts and issue automation. |
| [Providers](packages/providers) | Provider descriptors, validated turn contract and adapters for the four supported providers. |
| [Integrations](packages/integrations) and [runtime](packages/runtime) | MCP discovery and calls, signed webhooks, local event storage and runtime composition. |
| [Native host](apps/desktop/src-tauri) | Window, SQLite, OS credentials, audio capture, notifications and child-process lifecycle. |

[Engineering architecture](docs/architecture.md) covers persistence, ongoing event decisions, the mobile boundary and the proposed handoff protocol. The 0.1.1 release implements one opt-in event rule. Mobile pairing, continuous voice conferences, subscription billing and passive habit learning remain on the roadmap.
