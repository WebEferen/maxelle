# Maxelle engineering architecture

Version 0.1.1 ships one desktop client. The Tauri window renders a TypeScript UI in the system WebView. Rust handles device services. A supervised Node process gives the official model and MCP SDKs their native runtime. A browser preview uses the same screens and domain reducers with its own local database.

## Boundaries in the current release

| Boundary | Contract and ownership |
| --- | --- |
| WebView → host | The typed platform bridge calls named Tauri commands. The UI can request a workspace snapshot, a revision-checked save, a notification, microphone capture or an allowed runtime operation. Native credentials stay outside the workspace snapshot. |
| Workspace → storage | Pure reducers return a new `Workspace`. `WorkspaceStore` serializes writes. SQLite commits only if the expected revision matches. A stale window asks its user to reload before applying further edits. IndexedDB uses a compare-and-write transaction for the browser preview. |
| Room → model | A room references stable agent IDs. Every message has an author and timestamp. An invitation changes membership in the same room. A turn carries the selected agent’s instructions, user profile and recent messages, capped by both turn count and character budget. Only the selected provider handles the request. |
| Node → services | The model registry validates provider, model and message shape before dispatch. MCP queries and signed webhooks use the local integration service. A user explicitly invokes a permitted read tool. Model text alone cannot execute that tool. |
| UI → shared design system | Screens compose typed button, input, select and menu primitives. Styles define the monochrome tokens, focus treatment and glass material. Native inputs retain platform semantics. The dock and planners adapt to the available display width. |

The desktop workspace, integration database and OS key store have distinct owners. A task may reference a conversation message or have an automation evidence record. Setting a due date exposes that same task in a day’s agenda. Its ID, assignment and source survive the change.

## How the running app decides to act

The first production code path for proactive work uses a user-defined condition. It needs no model inference, token expenditure or ongoing access to personal location.

1. The user installs a GitHub webhook, connects a reachable ingress, chooses its installed instance in Settings, and assigns an agent. The workspace records the activation instant and the events already present at that instant.
2. The receiver verifies the signature over the raw body and normalizes a delivery to its source, delivery ID, event type, action, repository, timestamp and summary. The integrations database keeps a bounded inbox and replay receipts.
3. On startup, focus and a roughly 30-second interval, an enabled desktop rule reads the inbox and confirms that the configured source is still installed. An opened issue from that source after activation qualifies. Other deliveries create no work. When the service is unreachable, the app leaves the workspace intact and checks again later.
4. The reducer adds a local review task and its source receipt in the same revision-checked workspace save. The task goes to the selected agent. Reading a delivery again, even after the task is deleted and the workspace reopened, does not recreate the task.
5. The user can open the task, inspect the saved source summary, locate a retained delivery in Integrations, add a deadline or disable the rule. Changing the source or owner starts a new interval. Earlier assignments remain associated with their original tasks.

This path only sees deliveries retained by the local service. A sleeping laptop needs a sender retry or an externally operated durable relay to receive missed deliveries. A separate reminder loop checks absolute reminder instants and issues an OS notification when enabled. Setting a task deadline on its own does not schedule a notification.

## Device and service behavior

The local workspace is usable offline. Model calls and remote MCP reads require their configured provider to be reachable. Before sending a message, the app commits the user’s text locally, so a failed provider call leaves a recoverable note. Dictation has distinct capture, review and transcription stages. Audio is held temporarily in memory. Transcription requires an explicit upload decision and produces an unsent draft.

The main process launches and supervises the local service. Control requests and webhook deliveries use separate routes and authentication. External ingress should forward only its webhook route. Provider and connector failures are surfaced to the caller. [Integration operations and retention](../packages/integrations/README.md)

## Proposed mobile and handoff design

The earlier product design describes a paired phone, live conferences, local telemetry and learned interruption timing. These are engineering targets beyond 0.1.1.

| Capability | Proposed implementation |
| --- | --- |
| Mobile client | Add an Expo/React Native app to the same monorepo. Share ID formats, state transitions and decoded event contracts. The mobile app owns its UI, audio session, notifications and sensor permission prompts. |
| Pairing and continuity | Register each device to one user. After an explicit handoff, the new device obtains a short-lived session grant for the existing room, restores membership and confirmed messages, then acknowledges the last applied sequence. Switch microphone ownership only after that acknowledgment. A failed transfer leaves the prior device in charge. |
| Synchronization and relay | Introduce a user-scoped service for device identity, per-room ordering, push and store-and-forward. Persist operation IDs on both ends for retries. Reconcile acknowledged operations before promoting provisional UI state. The desktop workspace revision is local and is insufficient for cross-device conflict resolution. |
| Learning situational preferences | Collect consented OS events locally and reduce fine-grained observations to coarse context. Join connector facts by entity and time, preserve provenance and expiry, and let the user correct inferred preferences. Require explicit permission before sending context beyond the device. |
| Choosing when to interrupt | Generate a candidate action from a typed event, check permission, freshness and intent, then decide among a silent draft, a queued suggestion or a notification. Use dismissals and deferrals to tune timing. Track duplicate prompts and irrelevant suggestions before expanding automation. |

A next end-to-end milestone is a transfer between two real devices during a room session, including disconnection before acknowledgment, repeated delivery and permission denial. Local planner consistency and source attribution provide the baseline for that work.

### Implementation references

- [Workspace contracts](../packages/core/types.ts), [decode boundary](../packages/core/decode.ts) and [issue rule](../packages/core/rules.ts)
- [Revision-aware persistence](../apps/desktop/ui/workspace-store.ts) and [SQLite store](../apps/desktop/src-tauri/src/store.rs)
- [Conversation context](../apps/desktop/ui/conversation-context.ts) and [provider registry](../packages/providers/registry.ts)
- [Desktop platform adapter](../apps/desktop/bridge/platform.ts), [runtime supervisor](../apps/desktop/src-tauri/src/runtime.rs) and [audio state machine](../apps/desktop/src-tauri/src/voice.rs)
- [Shared UI controls](../packages/design-system/controls.ts) and [visual tokens](../packages/design-system/controls.css)
