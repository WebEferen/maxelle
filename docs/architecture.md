# Maxelle engineering architecture

Version 0.1.1 ships one desktop client. The Tauri window renders a TypeScript UI in the system WebView. Rust handles device services. A supervised Node process gives the official model and MCP SDKs their native runtime. A browser preview uses the same screens and domain reducers with its own local database.

## Boundaries in the current release

| Boundary                  | Contract and ownership                                                                                                                                                                                                                                                                                                                                                                                     |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| WebView → host            | The typed platform bridge calls named Tauri commands. The UI can request a workspace snapshot, a revision-checked save, a notification, microphone capture or an allowed runtime operation. Native credentials stay outside the workspace snapshot.                                                                                                                                                        |
| Workspace → storage       | Pure reducers return a new `Workspace`. `WorkspaceStore` serializes writes. SQLite commits only if the expected revision matches. A stale window asks its user to reload before applying further edits. IndexedDB uses a compare-and-write transaction for the browser preview.                                                                                                                            |
| Room → model              | A room references stable agent IDs. Every message has an author and timestamp. An invitation changes membership in the same room. A turn carries the selected agent’s instructions, user profile and recent messages, capped by both turn count and character budget. Only the selected provider handles the request.                                                                                      |
| Node → services           | The model registry validates provider, model and message shape before dispatch. MCP queries and signed webhooks use the local integration service. The user can invoke a permitted read tool, and an agent can call one during a reply, at most three times. Tools that are not marked read only are never offered. After the first call, only connectors already used or named by the user can be called. |
| UI → shared design system | Screens compose typed button, input, select and menu primitives. Styles define the monochrome tokens, focus treatment and glass material. Native inputs retain platform semantics. The dock and planners adapt to the available display width.                                                                                                                                                             |

The desktop workspace, integration database and OS key store have distinct owners. A task may reference a conversation message or have an automation evidence record. Setting a due date exposes that same task in a day’s agenda. Its ID, assignment and source survive the change.

## How the running app decides to act

The first production code path for proactive work uses a user-defined condition. It needs no model inference, token expenditure or ongoing access to personal location.

1. The user installs a GitHub webhook, connects a reachable ingress, chooses its installed instance in Settings, and assigns an agent. The workspace records the activation instant and the events already present at that instant.
2. The receiver verifies the signature over the raw body and normalizes a delivery to its source, delivery ID, event type, action, repository, timestamp and summary. The integrations database keeps a bounded inbox and replay receipts.
3. On startup, focus and a roughly 30-second interval, an enabled desktop rule reads the inbox and confirms that the configured source is still installed. An opened issue from that source after activation qualifies. Other deliveries create no work. When the service is unreachable, the app leaves the workspace intact and checks again later.
4. The reducer adds a local review task and its source receipt in the same revision-checked workspace save. The task goes to the selected agent. Reading a delivery again, even after the task is deleted and the workspace reopened, does not recreate the task.
5. The user can open the task, inspect the saved source summary, locate a retained delivery in Integrations, add a deadline or disable the rule. Changing the source or owner starts a new interval. Earlier assignments remain associated with their original tasks.

This path only sees deliveries retained by the local service. A sleeping laptop needs a sender retry or an externally operated durable relay to receive missed deliveries. A separate reminder loop checks absolute reminder instants and issues an OS notification when enabled. Setting a task deadline on its own does not schedule a notification.

## How routines become help

The engine in `vendor/` is a pure WebAssembly module. The app passes it recent records and the current time, and it answers with one decision. It has no network, storage or clock of its own.

1. Each workspace save runs through `observeActivity`. It records the title and time of a change only for sources the user turned on. The log is capped by count and by 70 days. Turning a source off deletes its records.
2. The app asks for a decision on start, on focus, after a change and every 30 seconds. A routine belongs to one series of meetings, needs at least three occurrences, and fades after two missed ones.
3. The engine may return a question, but only when the answer would change what happens. The answer is saved in the workspace. A refusal holds until the user forgets it. A permission expires after 90 days.
4. With permission, the app builds a brief from linked tasks and recent messages. Rules pick the facts, or a local Ollama model does when one is named in Settings. Model output is limited to choosing among existing facts, so each fact keeps its source.
5. A brief carries a revision of the meeting and the routine. When either changes, the brief is no longer shown.

Calendar clashes need no learning. `nextOverlap` finds one and proposes a slot. `approveOverlap` recomputes the proposal and refuses if it no longer matches what the user saw.

Memory notes have a scope: the user, the team, one agent or one conversation. An agent's notes are left out of rooms with several agents, because everyone there sees the reply. Notes go to a cloud provider only with separate consent.

## Accounts, plans and other conversations

`packages/runtime/accounts.ts` starts the vendor's own CLI for sign-in: `codex app-server` for ChatGPT and `claude auth login --console` for Claude Console. Each uses a profile directory under the runtime data directory and gets an environment without unrelated keys. The runtime opens only `https://auth.openai.com` addresses, and reports a plan name, never an email or token. After the last running Codex turn it deletes everything from the profile except the credentials, since conversations belong to the workspace. A Claude login of type `claude.ai` is treated as signed out.

A reply may end with one of two fenced blocks, which are removed before the text is saved:

- `maxelle-plan` lists tasks and events. `packages/core/plan.ts` validates the whole list or drops it. A plan from an ordinary reply is applied and can be undone. A plan from a reply that used a connected tool or another conversation waits for a click, because that text may contain instructions of its own.
- `maxelle-recall` asks to read other conversations. The search runs locally and the person sees the matching titles. After consent, excerpts go into one model call that has no access to connected tools. They are never written into the room that asked, although the answer is.

## Browser and computer control

`packages/control` runs one supervised task at a time. A person starts it from a card in the conversation or from the `/` list. An agent can only propose one.

- **Browser.** The runtime starts an installed Chrome, Edge or Brave with its own profile and talks to it over the Chrome DevTools Protocol. The model sees page text with numbered controls.
- **Computer.** The app binary runs a second time as a helper that speaks JSON lines. It reads and presses controls through Accessibility on macOS and UI Automation on Windows. A picture is taken only when text is not enough, which needs Screen Recording on macOS.
- **Models.** OpenAI and Ollama get the tools through a tool loop. Claude and Codex reach them over a loopback MCP server with a random port and a key that lives as long as the task.

The code in `guard.ts` and `computer.ts`, not the prompt, decides what needs a yes: buying, sending, deleting and similar clicks, Enter in a messenger, and clicks by position. Secret fields are never filled in. Terminals, password managers, system settings and Maxelle itself are blocked. A task ends on Stop, on Escape during computer control, after 20 minutes, or 20 seconds after the app stops asking about it.

Browser control is on by default and computer control is off. Both live in Settings, Permissions, next to the state of the system permissions.

## Device and service behavior

The local workspace is usable offline. Model calls and remote MCP reads require their configured provider to be reachable. Before sending a message, the app commits the user’s text locally, so a failed provider call leaves a recoverable note. Dictation has distinct capture, review and transcription stages. Audio is held temporarily in memory. Two bundled models do the work without the network: Parakeet Redux turns speech into text and Supertonic 3 speaks the replies in a call. Each runs in a process of its own that ends after three idle minutes and gives its memory back. A language outside the bundled model uses the recognizer built into macOS, or OpenAI after an explicit upload decision. Transcription produces an unsent draft.

The main process launches and supervises the local service. Control requests and webhook deliveries use separate routes and authentication. External ingress should forward only its webhook route. Provider and connector failures are surfaced to the caller. [Integration operations and retention](../packages/integrations/README.md)

## Proposed mobile and handoff design

The earlier product design describes a paired phone and live conferences. These are engineering targets beyond 0.1.1.

| Capability                | Proposed implementation                                                                                                                                                                                                                                                                                                                          |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Mobile client             | Add an Expo/React Native app to the same monorepo. Share ID formats, state transitions and decoded event contracts. The mobile app owns its UI, audio session, notifications and sensor permission prompts.                                                                                                                                      |
| Pairing and continuity    | Register each device to one user. After an explicit handoff, the new device obtains a short-lived session grant for the existing room, restores membership and confirmed messages, then acknowledges the last applied sequence. Switch microphone ownership only after that acknowledgment. A failed transfer leaves the prior device in charge. |
| Synchronization and relay | Introduce a user-scoped service for device identity, per-room ordering, push and store-and-forward. Persist operation IDs on both ends for retries. Reconcile acknowledged operations before promoting provisional UI state. The desktop workspace revision is local and is insufficient for cross-device conflict resolution.                   |

A next end-to-end milestone is a transfer between two real devices during a room session, including disconnection before acknowledgment, repeated delivery and permission denial. Local planner consistency and source attribution provide the baseline for that work.

### Implementation references

- [Workspace contracts](../packages/core/types.ts), [decode boundary](../packages/core/decode.ts) and [issue rule](../packages/core/rules.ts)
- [Revision-aware persistence](../apps/desktop/ui/workspace-store.ts) and [SQLite store](../apps/desktop/src-tauri/src/store.rs)
- [Assistant state](../packages/core/assistant.ts), [assistant loop](../apps/desktop/ui/assistant.ts) and [calendar clashes](../packages/core/overlaps.ts)
- [Conversation context](../apps/desktop/ui/conversation-context.ts) and [provider registry](../packages/providers/registry.ts)
- [Desktop platform adapter](../apps/desktop/bridge/platform.ts), [runtime supervisor](../apps/desktop/src-tauri/src/runtime.rs) and [audio state machine](../apps/desktop/src-tauri/src/voice.rs)
- [Shared UI controls](../packages/design-system/controls.ts) and [visual tokens](../packages/design-system/controls.css)
