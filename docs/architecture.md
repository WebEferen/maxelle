# Maxelle engineering architecture

Version 0.1.1 ships one desktop client. The Tauri window renders a TypeScript UI in the system WebView. Rust handles device services. A supervised Node process gives the official model and MCP SDKs their native runtime. A browser preview uses the same screens and domain reducers with its own local database.

## Boundaries in the current release

| Boundary                  | Contract and ownership                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| WebView → host            | The typed platform bridge calls named Tauri commands. The UI can request a workspace snapshot, a revision-checked save, a notification, microphone capture or an allowed runtime operation. Native credentials stay outside the workspace snapshot.                                                                                                                                                                                                                                                                                                                                                                |
| Workspace → storage       | Pure reducers return a new `Workspace`. `WorkspaceStore` serializes writes. SQLite commits only if the expected revision matches. A stale window asks its user to reload before applying further edits. IndexedDB uses a compare-and-write transaction for the browser preview.                                                                                                                                                                                                                                                                                                                                    |
| Room → model              | A room references stable agent IDs. Every message has an author and timestamp. An invitation changes membership in the same room. A turn carries the selected agent’s instructions, user profile and recent messages, capped by both turn count and character budget. Only the selected provider handles the request.                                                                                                                                                                                                                                                                                              |
| Node → services           | The model registry validates provider, model and message shape before dispatch. MCP queries and signed webhooks use the local integration service. The user can invoke a permitted read tool, and an agent can call one during a reply, at most three times. A tool that changes something is only filled in: the reply carries it as a card with every argument, and `/act` runs it after the person clicks. It is never offered for payments, Google or the apps of the Mac, which have their own acts or stay read only. After the first call, only connectors already used or named by the user can be called. |
| UI → shared design system | Screens compose typed button, input, select and menu primitives. Styles define the monochrome tokens, focus treatment and glass material. Native inputs retain platform semantics. The dock and planners adapt to the available display width.                                                                                                                                                                                                                                                                                                                                                                     |

The desktop workspace, integration database and OS key store have distinct owners. A task may reference a conversation message or have an automation evidence record. Setting a due date exposes that same task in a day’s agenda. Its ID, assignment and source survive the change.

## How the running app decides to act

The first production code path for proactive work uses a user-defined condition. It needs no model inference, token expenditure or ongoing access to personal location.

1. The user installs a GitHub webhook, gives its address to GitHub, chooses its installed instance in Settings, and assigns an agent. The workspace records the activation instant and the events already present at that instant.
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

The same engine plans offers of help with overdue tasks, full days and unfinished business. `planOffer` in `apps/desktop/ui/proactive.ts` asks for the next one, and `carryOut` refuses to change anything without the user's click. The user's answers set how much is prepared in advance, and a level chosen under "How far I may go" overrides what was learned. Open promises and replies are looked for only with the separate `openItems` consent, which is off by default. The model already used in that conversation then reads the user's new messages there, with a model on this computer preferred. Between devices only the answers and chosen levels are merged. Titles of open items reach other devices in the encrypted copy of what Maxelle knows.

Calendar clashes need no learning. `nextOverlap` finds one and proposes a slot. `approveOverlap` recomputes the proposal and refuses if it no longer matches what the user saw.

Memory notes have a scope: the user, the team, one agent or one conversation. An agent's notes are left out of rooms with several agents, because everyone there sees the reply. Notes go to a cloud provider only with separate consent.

## Accounts, plans and other conversations

`packages/runtime/accounts.ts` starts the vendor's own CLI for sign-in: `codex app-server` for ChatGPT and `claude auth login --console` for Claude Console. Each uses a profile directory under the runtime data directory and gets an environment without unrelated keys. The runtime opens only `https://auth.openai.com` addresses, and reports a plan name, never an email or token. After the last running Codex turn it deletes everything from the profile except the credentials, since conversations belong to the workspace. A Claude login of type `claude.ai` is treated as signed out.

OpenAI and Gemini take a key instead. It stays in the system credential store and the host adds it to the request. Gemini is called with `store: false`, so Google keeps no conversation state. Google forbids other apps to use the sign-in of its consumer plans, so there is no Gemini sign-in. Web search is off for Gemini: Google requires its Search Suggestions to be shown with every grounded answer, which the app does not do.

A reply may end with one of two fenced blocks, which are removed before the text is saved:

- `maxelle-plan` lists tasks and events. `packages/core/plan.ts` validates the whole list or drops it. A plan from an ordinary reply is applied and can be undone. A plan from a reply that used a connected tool or another conversation waits for a click, because that text may contain instructions of its own.
- `maxelle-recall` asks to read other conversations. The search runs locally and the person sees the matching titles. After consent, excerpts go into one model call that has no access to connected tools. They are never written into the room that asked, although the answer is.

## X and Product Hunt

Both are connectors answered by the runtime itself over the services' web APIs (`x.ts`, `product-hunt.ts`), so their tools load on demand like the others. X uses the person's own app: OAuth 2.0 with PKCE, no secret, the tokens in the vault, revoked on removal. Product Hunt takes the person's developer token and only reads.

No tool call publishes. A tool of X that writes becomes a card with the text, account, pictures, length as X counts it and the expected price, and the card calls `/v1/social/post` under the id of its message. `social.ts` keeps a ledger in `social.sqlite3`: a row is claimed before X is asked, a lost answer leaves it `unknown`, a row found `sending` at start becomes `unknown`, and neither is sent again. Scheduled posts go out while the runtime runs; more than six hours late they wait for the person.

An automation may publish without a click only after the person turns that on for it, on this computer. The runtime holds the switch, the daily and monthly limits and the log; the model has no route to any of them. The app says whether the run held anything from outside (a tool result, a page, a mail, a file, another chat), and then the post waits for a click. Replies, mentions and pictures always wait. Likes, follows and direct messages do not exist.

## A folder in a conversation

`packages/code` gives the reply of a chat tools on a folder the person picked: list, search, read, edit, run, and look with git. The host adds the folder (on macOS through its own dialog), and nothing a model writes can. The work happens in a copy, secret files are left out, and the person's folder changes only when they apply, or by itself after they switch that on for the chat. `commands.ts` judges each command; without a sandbox every one asks. `question` in `folders.ts` is the one place where a command waits for a yes. An approved phone may answer it, once or not at all, unless the command names the home folder or looks like it holds a secret. Sending files to a provider needs a yes per chat and provider. Programs an agent leaves running (`start_process`, five per chat) belong to the runtime, run under the same walls, and end when stopped, when the folder is taken off or when Maxelle closes. When the person asks to work until a check passes, the model names the command with `work_until_passes` and the runtime runs it after each answer (12 rounds, 60 minutes, a question after 3 rounds without progress). The model does not decide that it passed. In such a chat connected services, web search and the reader of documents are off. Paths, file contents and diffs stay on this computer; the conversation keeps the reply and one line of what was done, and `ownWords` treats that reply as foreign.

## The list of a conversation

`Room.list` holds the steps an agent keeps for longer work; it syncs with the conversation and is not the person's tasks. In a folder chat the agent changes it with the `task_list` tool while it works. Elsewhere it ends a reply with a `maxelle-list` block, read by the same code (`checklist.ts`). The open list goes with each turn, marked as notes and not instructions.

## Browser and computer control

`packages/control` runs one supervised task at a time. A person starts it from a card in the conversation or from the `/` list. An agent can only propose one.

- **Browser.** The runtime starts an installed Chrome, Edge or Brave with its own profile and talks to it over the Chrome DevTools Protocol. The model sees page text with numbered controls.
- **Computer.** The app binary runs a second time as a helper that speaks JSON lines. It reads and presses controls through Accessibility on macOS and UI Automation on Windows. A picture is taken only when text is not enough, which needs Screen Recording on macOS.
- **Models.** OpenAI, Gemini and Ollama get the tools through a tool loop. Claude and Codex reach them over a loopback MCP server with a random port and a key that lives as long as the task.

The code in `guard.ts` and `computer.ts`, not the prompt, decides what needs a yes: buying, sending, deleting and similar clicks, Enter in a messenger, and clicks by position. Secret fields are never filled in. Terminals, password managers, system settings and Maxelle itself are blocked. A task ends on Stop, on Escape during computer control, after 20 minutes, or 20 seconds after the app stops asking about it.

Browser control is on by default and computer control is off. Both live in Settings, Permissions, next to the state of the system permissions.

## Other assistants

`packages/providers/assistants` holds one driver per assistant for the OpenAI-compatible chat that Hermes Agent and OpenClaw serve. The runtime accepts loopback addresses only, refuses redirects and keeps keys in the vault. Settings shows whether a connected one answers, and that check sends no key. A request carries the person's own messages since the last reply and a session id, never a system prompt, memory, files or connector results.

A reply is untrusted. It is stored in `Message.outside`, apart from `Message.text`, and only the screen reads it. Prompts, recall, memory, plans, offers, automations and control all work from `text`. The assistant itself still has whatever tools and permissions its owner gave it.

## Naming other chats with `#`

`#` in a message field names a conversation, a group or a document. The message stores `mentions`, id and title at that time; only what was picked from the list counts, never a typed title, and titles that repeat get a number. `packages/core/chat-mentions.ts` gives the agent the text of named chats inside a shared limit, marked as data, with the same caution as document text: no web, only services the person named, and anything proposed waits for a click. The mention is the permission. Text of chats whose agents all run on this computer goes to a cloud model only after one more question; a scheduled run leaves it out. A named document joins the knowledge reader for that one answer without changing its `access`. A `maxelle-post` block can offer one message to a chat named in that same message; the person sends it, and a reply asked for there cannot offer another. Meeting conversations name nothing. The phone shows the text and does not have the list.

A chat that fits its share is given whole. A longer one is given as the passages that match the question, its newest messages and an outline of stretches by date, with a few words that set each apart. `packages/core/message-search.ts` does the finding on this computer: BM25 over messages, accents folded, Polish and English endings tolerated, numbers, names, days and quoted phrases weighted up, and in a long message the part around the match. It uses no model and keeps a word index per message in memory only. The agent asks for more with the same `maxelle-read` block as for documents, at most five times for a long chat, out of the same 30,000 characters: words, narrowed by who, when and kind (decision, file, link, task, document, question), stretches of the outline, or a message by its id, which comes with the ones around it and what `message-links.ts` ties to it (the reply, the same file, link or rare words, a task made from it). The kinds and ties come from rules, without a model. Each line given carries an id; ids the answer repeats become links under it, and only for messages that were given. The index is built in memory when first needed (about 0.15 s for 20,000 messages), so nothing is written to disk. Only chats named in that message can be searched, checked again at each step. The same search picks the conversations and excerpts of `maxelle-recall`.

## Device and service behavior

An MCP server can also be a program on this computer: a package from npm or PyPI that the public directory lists with an exact version and fixed arguments. The person reads the package, the command and the settings it asks for, and installs it with a click. A model only names the service, and the runtime installs only what it found in the directory itself. The program starts with `npx` or `uvx` and an argument list, without a shell, with a short environment that holds none of the app's variables. It has the same access as the person's own programs, so the card says that nobody at Maxelle checked it. One process serves each program, starts when needed, ends after five idle minutes, on removal and with the runtime, and its tools follow the same rules as remote ones. Programs are not synced.

The local workspace is usable offline. Model calls and remote MCP reads require their configured provider to be reachable, and a local MCP program needs the network for its first download. Before sending a message, the app commits the user’s text locally, so a failed provider call leaves a recoverable note. Dictation has distinct capture, review and transcription stages. Audio is held temporarily in memory. Two bundled models do the work without the network: Parakeet Redux turns speech into text and Supertonic 3 speaks the replies in a call. Each runs in a process of its own that ends after three idle minutes and gives its memory back. A language outside the bundled model uses the recognizer built into macOS, or OpenAI after an explicit upload decision. Transcription produces an unsent draft.

The main process launches and supervises the local service. Control requests and webhook deliveries use separate routes and authentication. External ingress should forward only its webhook route. Provider and connector failures are surfaced to the caller. [Integration operations and retention](../packages/integrations/README.md)

## Meetings

The host captures two sources, never to disk: the microphone, and what the computer plays (a Core Audio process tap without this app's own process on macOS 14.2 and newer, loaded by name so 13.5 still starts; WASAPI loopback on Windows; nothing on Linux yet). Each is cut at pauses into pieces of at most 28 seconds, which the local speech model reads one at a time. Sound that waits is capped at 20 minutes, a crashed speech process gets the piece again, and the text is saved line by line in a table of the local database. It is not encrypted there, like the rest of the workspace, and it is not synced. The meeting record with its short notes is not synced either; the conversation with the summary syncs like any other.

A transcript is what other people said, so it reaches a model only as a JSON list marked as data. In the conversation of a meeting no connected tools, web search or computer control are offered, and tasks and events wait for a click. Lines come to the app through a `MeetingSource`; the bot below writes into the same table, with the speaker's name.

## A bot in a Google Meet or Zoom call

Closed by `meetingBotsOpen` in `packages/sync/plan.ts`: while it is false the service refuses to start one and no screen or text offers it. Local notes are in every plan; the bot is for Premium and Ultimate and uses the minutes of calls, a minute for each minute it writes.

The person asks for it, in the chat (a link, or an event of their calendar), at the event, or on the phone (a link). A card says what will happen and nothing starts without a click. A model never gives the link: the app takes it from the person's own message or calendar. The bot is called `Maxelle, notes for <first name>`, posts one message in the meeting's chat, and is run by Recall.ai in Frankfurt with zero data retention and the free captions of the meeting platform. Zoom needs our Zoom app approved before the bot can join meetings of other accounts, and Zoom asks the host for consent.

`/api/meeting` (`server/meeting.ts`) checks the plan, the minutes and the limits (one at once, 12 starts and 6 hours a day for a person, 100 hours a day for everyone, 3 hours for one meeting). It holds everything a meeting may use when it starts, because Recall's own time limit is fixed when the bot is made, and gives back what was not used. The provider's record decides what is charged: from the start of writing to leaving, nothing if it was never let in. The bot leaves when the person asks, when they leave the meeting (matched by first name), when they were not seen in 10 minutes, when nobody else is there, when the minutes are used and at the limit of time. `/api/meeting-hook` accepts only events with Recall's signature from the last five minutes, each once.

Who can read what:

- The meeting platform writes the captions. Recall.ai hears the call and has the link, the names and the sentences while it runs, and keeps none of it.
- Our service receives each sentence readable and seals it at once to a key only the computer that takes the notes has. The title is sealed the same way. It does not store the link. Until the meeting ends it stores the person's first name readable, with Recall's bot id, times and minutes; the minutes stay in the ledger. A changed service could copy sentences as they arrive or hand over another key, so this is not end-to-end encryption.
- The computer takes the sentences, then the service deletes them. What no computer took goes 3 days after the meeting ended, on the next request of any app (there is no timer).
- On the computer the lines are in the local database like local notes, not encrypted. The transcript is also saved as a document, which travels with the encrypted sync. The summary is written by the person's chosen model, which therefore reads the transcript.

A computer has to be on with syncing to read the notes. A meeting the phone starts is sealed to the computer that asked last.

`node .build/scripts/meeting-cost.js` compares an hour of the bot with minutes of a plan. `node .build/scripts/meeting-check.js --run` sends one real bot into an empty meeting of the owner. Tests use a fake provider (`server/meeting.testing.ts`).

Speaking when addressed is not built. It would join here: the webhook has each sentence, the cloud voice of calls (`packages/sync/voice.ts`) can make the answer and Recall can play sound from a bot. The rules above stay: text of a meeting never starts a tool.

## Calls

A call with agents uses one of two voices, chosen in Settings. The local one is free, is the default and works as described for the microphone above: the computer records a turn, turns it into text, the chat answers and a voice on this computer reads it. Maxelle voice is Gemini Live on our account, for people with minutes left.

`packages/sync/voice.ts` is the layer between a call and the cloud model (`VoiceSession`: start, sound in and out, text of both sides, interruption, tool call, end, minutes used), with the Gemini Live implementation and a fake for tests in `voice-testing.ts`. The phone can use the same file. In the app both voices are a `CallSession` behind one call window (`VoiceCall`, and `LiveCall` in `apps/desktop/ui/live-call.ts`).

The window's content security policy stays closed. The host takes the microphone in pieces (16 kHz PCM, stopped when nobody takes for three seconds, never stored), and the local service (`packages/runtime/calls.ts`) holds the connection to Google, so no token reaches the window. Only speech is sent, with a little before and after it (`SpeechGate`): sound is billed.

`/api/voice` answers with an ephemeral token of Google that is good for one session and at most two minutes. The token fixes the model, the response type, the context compression and the two tools. A call gets more time only in the last 15 seconds of its token; a token asked for earlier, for another agent's voice, ends when the running one does. The next connection is opened in the background and takes over in a quiet moment. It is a new session with the conversation in its instruction: resuming a session with an ephemeral token is not documented for a new token and is reported broken for the same one.

`end` charges whole minutes: the time the call took, at least one, and more when its tokens allowed more than that plus the slack. The slack covers the rest of the last token and the overlaps: at most 6 minutes a day and 60 a month per person between what tokens allowed and what was charged, whatever the app does (`voice.test.ts` plays a changed app for a month). A call that is never ended is charged what it held. One call at a time per person, and daily ceilings on the minutes that tokens allow (`VOICE_DAILY_MINUTES`, `VOICE_DAILY_MINUTES_ALL`). A token bounds time, not how many turns are sent within it, so a changed app can cost more a minute than a real call; a spending limit on the Google project covers that.

`node .build/scripts/voice-cost.js` works out what a minute costs from Google's price page, with its assumptions listed. Every turn is billed for the whole context, so the context, the instruction and the sound that is sent are kept small. While calls are closed (`callsOpen`), Settings has no Voice section.

There is no echo cancellation. While an agent speaks, only sound clearly above what comes back from the speakers is sent, and it cuts the agent off. The system's voice processing on macOS (`kAudioUnitSubType_VoiceProcessingIO`) cancels what is played through the same audio unit that records. Sound of the agent is played by the window, in another process, so turning it on for the microphone alone is not enough. It takes: a macOS-only unit in the host (`coreaudio-rs`, which `cpal` does not expose this through) that both records and plays; commands to hand it the agent's sound and to drop it on an interruption, instead of the window's `AudioContext`; resampling both ways; handling a change of device; checking that it does not quiet other apps too much; and the present gate as the fallback there and on Windows and Linux. It needs a real microphone and speakers to test.

Each agent has its own voice and its own session: addressing another one opens the next with the conversation in its instruction. The voice model has two tools. `ask_to_do` has the chat answer what was said, with the same tools and the same approval cards as a typed message, and takes nothing the voice model wrote. `hand_over` passes the turn to another participant. What was said is kept in the conversation, and after a call with more than one reply the agent writes a short summary and proposes tasks. When the cloud voice cannot start or go on, the window says why and the call goes on with the local voice. No sound is recorded or kept, by us; Google's terms for paid use apply to what it receives while the call lasts.

`node .build/scripts/voice-check.js --run` checks the protocol, the token and its expiry against Google with a real key.

## Kinds of documents

`apps/desktop/ui/kinds.ts` holds what the app knows about each kind: Word, spreadsheet, presentation, canvas, web page and Markdown text. A kind says which files it opens, how to make a new one, which editor to load, how to draw its card, which words search and agents read, how an agent is told to change it, and `document-export.ts` what it exports to. Editors load only when one is opened.

Presentations and canvases are JSON scenes (`packages/core/scene*.ts`, `apps/desktop/ui/scene/`). An agent writes a new one as a `maxelle-file` block holding a list of operations, and changes an open one with `maxelle-scene` blocks. What an operation could not do is written into the reply. Pictures are files of the same store, listed in `images` of the document, read only through that list, and removed with the document. The newest export is listed in `exports` and replaces the one before. SVG and ZIP can only be made by Export and, like HTML, are only ever shown in their folder.

A web page is hostile content. Its preview is a sandboxed frame under a policy that loads nothing. Scripts run only when the person turns them on, on a Mac, from the `maxelle-preview` scheme, after WebRTC and preconnect are switched off in the window. `scripts/preview-proof/run.ts` checks this in the WebKit of a Mac.

Earlier versions of the app refuse a whole workspace that names a kind of file they do not know. Saved and synced data therefore names `.html`, `.maxslides` and `.maxcanvas` files with `.maxelle.txt` at the end (`wireName` in `packages/core/files.ts`), and reading takes it off. An earlier version shows such a file as text and keeps it. The phone shows a card that says it opens on the computer.

## Documents as knowledge

A document is read outside its own conversation only when the person allows it: `access` on the document is `all` or a list of agents, and it stays on this computer. `packages/core/knowledge.ts` splits a long document by heading and then by size, and a spreadsheet by sheet and blocks of rows. A reply starts with a contents list of what the agent may read. It asks for parts with a `maxelle-read` block, the app adds their text to the same question and asks the model again, at most three times. A text block works with every provider, also those without tool calls. Access is checked each time text or a title is handed out.

The text is marked as data, and the name of the app's blocks is altered in it, so a document cannot forge one. Once a request holds document text it gets no web search, only connected services the person named, and what the reply proposes waits for a click. The message keeps only document ids, part titles and cell ranges, which the source chips open. Meetings, browser and computer tasks and other assistants get no documents.

A conversation made for a document is left out of lists of conversations (`ofDocument` in `packages/core/documents.ts`). One in which the file of the document was written or opened stays, as does a meeting's, so nothing needs marking in old workspaces. Documents are not synced, so another device still lists such a conversation.

## Hidden personal data

A person can make a copy of a document with personal data replaced. `packages/core/personal-data.ts` finds values by rules, with checksums where a number has one. A `Detector` is a function from a piece of text to the places in it. Without the model below, the rules do not find names, companies or streets, and the person marks those in the review. With it, `withModel` joins the two and the rules win wherever a checksum or a fixed shape decides. A found name is searched in its other Polish cases too.

`apps/desktop/ui/anonymise-files.ts` edits the zipped XML of Word files and workbooks. It reads and replaces text through one walk, so what is reviewed is what gets replaced, also across runs. The copy keeps only known parts: no properties, author names, change history, custom XML, attachments or cached formula results. The finished file is searched again, and when a hidden value is still found there, no copy is made. Pictures stay and their words are not read.

The table of replacements and real values is sealed by the vault of the local runtime under the id of the copy (`/v1/hidden/{id}`). It is not part of the workspace, is not synced, goes into no request to a model and is deleted with the copy. Showing the real data draws the text on the screen and writes nothing.

## Models on this computer

`packages/runtime/local-models.ts` downloads the files of a model from a list that pins the revision and the SHA-256 of each one. A download can be paused and resumed, is checked for free space first and verified before the model counts as there. Redirects are followed only within the listed host and Hugging Face's file hosts. Removing a model deletes its folder, which lies beside the runtime's data folder. The speech models are still packed into the app and do not use this.

`privacy.ts` runs `pii-worker.ts`, a process of its own, only while a document is read, and ends it afterwards. It uses `onnxruntime-node`, of which `scripts/prepare-runtime.ts` keeps the binaries of the system being built. `pii-decode.ts` tokenizes, cuts long texts into overlapping windows and turns labels into places. A word counts as nothing only when the model is at least 95% sure, because a person reviews the list.

`local-ollama.ts` lists, downloads and removes the models of an Ollama the person installed; Maxelle ships no language model engine. `local-routes.ts` answers `/v1/local/` in front of the control service, with the same token and the same refusal of browser requests.

## Phone, syncing and the service

| Part             | How it works                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Phone app        | An Expo app that shares the reducers, decoders and sync engine with the desktop. It has its own interface, storage and notifications. A question it cannot answer with its own key goes to the computer through the synced workspace.                                                                                                                                                                                                       |
| Syncing          | Each record is encrypted on the device with a key made from the sync code, under a name the service cannot read. Devices merge record by record against the last state both sides agreed on. The service sees sizes, counts and times. A file asked for from another device travels as encrypted parts that expire.                                                                                                                         |
| Webhook mailbox  | The computer registers a public key and an address nobody can guess. The service encrypts each event on arrival with ECDH and AES-GCM, and deletes it once the computer confirms it or after three days. The connector checks the sender's signature on the computer. A direct ingress still works.                                                                                                                                         |
| Approved actions | A model can only write down a mail or an event. The app shows it whole, and the click calls the one writing tool of the connector. Reading tools and writing tools never share a list.                                                                                                                                                                                                                                                      |
| Cloud computer   | A sandbox per paid account runs Chromium behind a filter that allows a short list of DevTools methods and refuses private addresses. Short-lived tokens open one socket for the viewer and one for the agent. While the person is in control, the agent's commands are refused and what was typed is taken out of what it reads. A phone a computer allowed can watch, take over and give back. A computer taking over goes before a phone. The program in the sandbox is the wall: a phone's socket shows nothing until it sends a request signed with a key derived from its pairing secret, short-lived and good once, and only the person's computers hand the program those keys, over their own connection. The service never gets them. Which connection is a computer's rests on the role of the token, so whoever can sign in to the account can also act as a computer. A phone's tap, Enter or Delete on a web page waits for a yes on the phone when the rules that hold an agent back call it lasting; apps there that are not the browser have no such check. While a phone is connected the desktop says so, in the pane or in the sidebar, with a button that ends it and keeps that phone out for ten minutes. For this a running desktop app looks for a session every 30 seconds and joins one without starting or prolonging it. |
| Plans            | Stripe holds the subscription, and its signed webhook writes the plan to the account. Credits are a ledger with one entry for each payment.                                                                                                                                                                                                                                                                                                 |

### Approving from a phone

A card that waits (a mail, an event, a change in a service, a post on X, a question of a service, a yes for the browser or computer) can be answered on a phone the person added on that computer. The computer shows a code with a secret, which the phone scans. The secret never goes through the sync service. The runtime keeps it in its vault (`packages/runtime/approvals.ts`), with the answers already used, and never returns it after showing it once. The phone signs each decision with it (`packages/core/decisions.ts`): the card, a hash of what was shown, the answer and the time. Decisions travel as sealed records like everything else.

What runs on the computer and stops to ask (a browser or computer task, later a command) puts a question in the synced workspace through `apps/desktop/ui/questions.ts`, which takes it out when the question or the task ends. It is answered and checked like a card, and only by the computer that asks. Nothing is published when no phone was added there.

A live view of the person's own computer is prepared and not reachable yet: the signed request a computer checks once (`packages/core/live.ts`), and the session with its sign, Stop, guard and endings (`packages/control/live.ts`), which waits for a transport (see `docs/live-view-transport.md`) and for a surface that films the window.

A phone that wants to hear of answers or of things that wait for it says so with names derived from the sync code. When a card or a question appears, or a computer has answered the phone, the computer calls `/api/notify` once after its sync. The service rings those phones with a fixed line and sealed text, one event once and at most 30 an hour, and the phone opens the seal when tapped. The route stays closed until `CRON_SECRET` and `EXPO_ACCESS_TOKEN` are set. A reply to a message written on the computer and a finished automation ring only when nobody is there: the window is behind others or saw no input for 3 minutes, and no call or focus mode is on. Nothing rings for a conversation the person is looking at. A reply to a message written on the computer and a finished automation ring only when nobody is there: the window is behind others or saw no input for 3 minutes, and no call or focus mode is on. Nothing rings for a conversation the person is looking at.

The computer (`apps/desktop/ui/approvals.ts`) claims a decision, syncs, and only then carries it out through the same code as a click, so a take back or a second computer that was faster wins. It refuses an unknown or removed phone, a card that changed, and an answer older than a day, and the phone shows why. The runtime writes each id down before the call, so an answer runs at most once.

## Synced documents

Premium and Ultimate. The app (`apps/desktop/ui/document-sync.ts`) runs a pass on open, after a change settles, every few minutes and on Sync now, through the account steps `documents` and `documents-keep`. What arrives is applied only to documents nothing changed meanwhile, and not under an open document with work not saved.

A document is sealed with the key of the sync code before it leaves, in chunks of 1 MiB, each bound to its document, content and place. Its name and title are sealed with the version, which is bound to the document and names its parents, so the service can neither swap two documents nor bring back an older version to a device that saw a newer one. It can still hold back changes, and a new device has nothing to compare with.

The bytes are in a private Storage bucket under random names. `api/documents.ts` checks the person, the plan and the room, then signs one address for an upload or a download. An upload counts once Storage confirms its size. Rows that go, also by cascade, leave their object names in `document_trash` until Storage has deleted them. The service keeps one version of a document. Without a plan it can be read and deleted.

A document missing from the list the app sends is never taken as deleted: the app names what the person deleted, until a pass confirms it. More than 5 deletions in one pass, and more than a quarter of all, wait for a yes, on both sides. A removal that arrives tells the app to keep the document for 30 days. Files made for an answer the app never kept are removed on the next pass, except those it says it holds.

Content the service already left behind, as after a restored backup, is never taken as a new edit unless the app names it: both are kept. A missing document can be fetched again. A change in two places keeps both: the later one becomes a copy. An edit beats a deletion. A document marked `stays` never goes up, and one synced before is withdrawn, which leaves the copies on other devices.

A document with pictures, readers or a link to its original travels as one content (`packages/sync/bundle.ts`). Older versions, conversations and exports stay on the computer that made them. The original of an anonymised copy and a document with the real data are marked `stays` by the app. For a copy made before the app remembered its original, every document that could be it stays until the person says otherwise.

The phone lists the documents and fetches one when it is opened, to read Word, sheets, Markdown and text. It writes nothing back.

## Accounts and the server database

Signing in is optional. Supabase Auth runs it: Google and GitHub in the system browser with PKCE, returning to the runtime's loopback address or to `maxelle://`, and a 6 digit code by email that stays hidden until `emailSignIn` in `packages/sync/cloud.ts` is true. Both apps speak its REST API with `fetch` (`packages/sync/auth.ts`). Tokens stay in the runtime's vault or the phone's key store. A refresh token works once, and sending the one before again returns the live session, so a lost answer costs nothing.

The API accepts an ES256 access token of a signed-in person, from the project's own address or `auth.maxelle.ai`. Tables use our own account id. `identities` maps a provider and its subject to it, so the sign-in can be replaced again. Two sign-ins are never joined by an email address. The plan is a column only the Stripe webhook and `scripts/set-plan.ts` write.

The schema is in `supabase/migrations`. Everything is in the private schema `maxelle`, with rights revoked from `anon` and `authenticated`, row level security without policies and the Data API off. Functions connect through the transaction pooler with a verified certificate (`DATABASE_CA`). Password sign-in cannot be switched off, so a hook refuses to issue a token for one, and the API refuses such a token too. Settings of the hosted project are in `supabase/config.jsonc`.

## Counting what the paid plans use

`maxelle.credits` is the record of money in millionths of a dollar, `maxelle.minutes` the same for calls, and `maxelle.usage` holds one row for each paid request. `apps/landing/server/ledger.ts` first reserves the most a request can cost, under an advisory lock per person and one for the ceilings, then settles what was used, never more. A reservation for money that nobody settles lapses: nothing is charged and it still counts against the daily ceilings. One for minutes is charged in full. Ultimate's monthly credits end with their period and are spent first; bought ones stay.

`/api/models` serves Maxelle models with our Gemini key (`GEMINI_API_KEY`, without it the route says it is not available). It accepts only the fields and models it knows, two requests at once and 30 a minute per person, and daily ceilings from `MODELS_DAILY_USD` and `MODELS_DAILY_USD_ALL`. Prices are in `server/prices.ts`. Contents are neither stored nor logged, and Google's error texts do not reach the app. In the app the provider is `maxelle`, shown only while the account answer says it is on; no other provider ever answers in its place.

Minutes are used by calls with Maxelle voice (above). `callsOpen` in `packages/sync/plan.ts` keeps them off the screen and closes `/api/voice` until the owner opens it. A top-up of 200 minutes is the Stripe price `maxelle_minutes_10`, made by `scripts/stripe-setup.ts`. `node scripts/usage-report.ts 2026-12` prints a month in totals.

### Implementation references

- [Workspace contracts](../packages/core/types.ts), [decode boundary](../packages/core/decode.ts) and [issue rule](../packages/core/rules.ts)
- [Revision-aware persistence](../apps/desktop/ui/workspace-store.ts) and [SQLite store](../apps/desktop/src-tauri/src/store.rs)
- [Assistant state](../packages/core/assistant.ts), [assistant loop](../apps/desktop/ui/assistant.ts) and [calendar clashes](../packages/core/overlaps.ts)
- [Conversation context](../apps/desktop/ui/conversation-context.ts) and [provider registry](../packages/providers/registry.ts)
- [Desktop platform adapter](../apps/desktop/bridge/platform.ts), [runtime supervisor](../apps/desktop/src-tauri/src/runtime.rs) and [audio state machine](../apps/desktop/src-tauri/src/voice.rs)
- [Shared UI controls](../packages/design-system/controls.ts) and [visual tokens](../packages/design-system/controls.css)
