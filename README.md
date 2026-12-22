<p align="center">
  <img src="docs/brand/maxelle-avatar.png" alt="Maxelle" width="132">
</p>

<h1 align="center">Maxelle</h1>

<p align="center">
  <strong>Ready before you ask. You decide what happens next.</strong><br>
  A desktop workspace for your own team of AI assistants. It learns when you need something,<br>
  gets it ready, and stays quiet until you want it.
</p>

<p align="center"><a href="https://maxelle.ai">maxelle.ai</a> · <a href="https://x.com/maxelle_ai">X</a></p>

<p align="center">
  <img src="docs/media/maxelle-demo.gif" alt="Maxelle asks once whether to prepare a brief before the Monday product sync, prepares it, then proposes a new time for two overlapping meetings and waits for approval" width="860">
</p>

<p align="center"><sub>Recorded in the app with sample data. <a href="apps/landing/media/trailer.mp4">Watch the 50 second film</a> (staged scenes).</sub></p>

## What it feels like

**Monday, 8:52.** You prepared notes before the last four product syncs. Maxelle noticed, and asks one question: _want a private brief ready next time?_ Say no and it never asks about that meeting again.

**You say yes.** The brief is waiting before the meeting: what was agreed, what is still open, and the next decision. Every line links to the message or task it came from. If the meeting moves or a source changes, the old brief is thrown away.

**Two meetings collide.** Maxelle finds a free slot and shows you before and after. Nothing moves until you press **Approve reschedule**. Then the linked reminder moves too.

<table>
  <tr>
    <td width="50%"><img src="docs/media/brief.png" alt="A brief with agreed, still open and next decision sections, each with a source link"></td>
    <td width="50%"><img src="docs/media/reschedule.png" alt="Product sync overlaps with Client call, with the current and the proposed time and an Approve reschedule button"></td>
  </tr>
  <tr>
    <td>A brief with its sources</td>
    <td>A proposal, and the button that decides</td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/media/browser.png" alt="An agent using the browser stops and asks whether it may click Buy now, with Don't, Allow and Stop buttons"></td>
    <td width="50%"><img src="docs/media/permissions.png" alt="Setup step with switches for browser and computer control and the state of each system permission"></td>
  </tr>
  <tr>
    <td>It stops before it buys</td>
    <td>You choose what it may touch</td>
  </tr>
</table>

**You hand it over.** Ask for something that lives on a website or in another app, and an agent offers to do it. You press **Start**, watch each step, and can stop it at any moment. Before it buys, sends or deletes anything it asks.

**You just say it.** Write _“I need to send the offer tomorrow at 2 pm”_ and it lands on your task list and in the calendar, with a reminder and an Undo button under the reply. Mention `@Name` to bring another agent into the conversation.

## You hold the leash

- **Learning is off until you turn it on**, source by source. Turning a source off deletes what was learned from it.
- **Your activity stays on your computer.** Routines are recognized by a compiled engine that runs inside the app, with no network access. A local Ollama model can help pick the facts for a brief. A cloud model never does.
- **Memory is yours to edit.** Notes show where they came from. Guesses are kept apart from what you confirmed. They reach a cloud model only if you allow it.
- **Conversations stay apart.** An agent that needs something from another chat asks first and shows which ones. Your answer covers that one reply.
- **Doing things for you is a permission of its own.** Agents start nothing by themselves. They never type passwords or card numbers, and stay out of password managers, terminals and system settings. Escape stops them.
- **Syncing is optional and end-to-end encrypted.** Sign in and your conversations, tasks, calendar, agents and profile follow you to another computer. The key is a code only you have. Memory, routines, automations and keys do not sync.
- **Everything it did is listed**, with the reason and the records it used.
- **It respects focus time and quiet hours**, and learns separately whether a brief was useful and whether it came at the right time.

## Try it

You need Node.js 24 or newer.

```sh
npm ci
npm run preview
```

Open <http://127.0.0.1:4173>, enter your name and look around. The browser preview keeps its data in IndexedDB. Models, dictation, notifications and live integrations need the desktop app.

### Run the desktop app

Install Rust and the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/) for your system, then:

```sh
cargo install tauri-cli --version "^2" --locked
npm ci
npm run runtime:prepare
npm run desktop
```

`npm run bundle` builds an installer for the machine you are on. [GitHub Actions](.github/workflows/desktop.yml) builds a DMG for Apple silicon, an EXE installer for Windows x64 and a DEB for Linux x64. Builds without a publisher certificate are for testing: macOS will ask you to confirm opening one.

[Releases](.github/workflows/release.yml) are set to go out every Monday from `main` when something changed, with a changelog made from the commits. They need the signing keys in the repository secrets.

## What works today

|                            |                                                                                                                                                                                                                                                                                          |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Team and conversations** | Agents with their own role and instructions, several in one room, called in with `@`. Group, mute and pick up threads where you left them.                                                                                                                                               |
| **Team**                   | Who does what: each agent with its tasks, routines and automations, and a form for adding a new one.                                                                                                                                                                                     |
| **Web search**             | Uses the search built into the model when it has one, with links to the sources. The browser is for the rest.                                                                                                                                                                            |
| **Voice calls**            | Talk with one agent or the whole team. Transcripts land in the conversation.                                                                                                                                                                                                             |
| **Activity**               | Routine questions, ready briefs, reminders and calendar clashes in one place, each with a reason.                                                                                                                                                                                        |
| **Calendar and tasks**     | Day, week and month, filled in by hand or by asking. Tasks link to the event or the message they came from, and reminders follow a meeting when it moves.                                                                                                                                |
| **Models**                 | Ollama on your computer, ChatGPT and Claude Console sign-in, or an OpenAI key. Model lists come from the provider.                                                                                                                                                                       |
| **Connections**            | About 40 services, among them GitHub, Notion, Jira, Linear and Google, plus Calendar, Mail, Notes, Reminders and Contacts on your Mac. Ask in chat and an agent finds the service and sets it up. Read only. You type keys into a box that no model sees, and they are stored encrypted. |
| **Automations**            | A question an agent answers on a schedule while the app is open, in a conversation of its own.                                                                                                                                                                                           |
| **Memory**                 | Agents save lasting preferences for everyone, one agent, one group or one chat. You see each note and can undo it.                                                                                                                                                                       |
| **Browser and computer**   | A separate browser window (Chrome, Edge or Brave), and the apps on your Mac or Windows PC through the system's accessibility tools.                                                                                                                                                      |
| **Updates**                | The app says when a new version is out and installs it when you agree (Mac and Windows).                                                                                                                                                                                                 |
| **Dictation**              | On your Mac for languages macOS can recognize offline, or through OpenAI when you choose it.                                                                                                                                                                                             |

**Not built yet:** a mobile app, automations and reminders while your computer is off, computer control on Linux, and rescheduling with other people.

## Choose a model

| Provider                | Setup                                                                                                                                                                                                                          |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **ChatGPT** (Codex SDK) | Sign in on OpenAI's page. Uses your ChatGPT plan.                                                                                                                                                                              |
| **Claude** (Agent SDK)  | Sign in on the Claude Console page. Billed as API usage. Anthropic [does not allow](https://code.claude.com/docs/en/legal-and-compliance) other apps to run on Claude Pro or Max plans, so Maxelle refuses that kind of login. |
| **OpenAI API**          | Save your key in Settings. It goes to the system credential store.                                                                                                                                                             |
| **Ollama**              | Start Ollama and download a model, for example `ollama pull llama3.2`. Only models stored on your computer are accepted.                                                                                                       |

Pick a model from the provider's own list, or type its name. Maxelle never sees your password: sign-in runs in the vendor's command line tool, in a profile separate from any other login on your computer.

A cloud provider receives your profile, the agent's instructions and the recent messages of that room. When an agent uses a connected tool, it also receives the result. While a task runs in the browser or another app, it receives the text on that page or window, and a picture when text is not enough.

## For developers

```sh
npm run check          # types, lint, formatting
npm test
npm run build:web
npm run build:landing
cargo test --locked --manifest-path apps/desktop/src-tauri/Cargo.toml   # after runtime:prepare
```

| Path                                                                                               | What lives there                                                |
| -------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| [`apps/desktop`](apps/desktop)                                                                     | The Tauri app: TypeScript interface, typed bridge and Rust host |
| [`apps/landing`](apps/landing)                                                                     | The website (`npm run preview:landing`)                         |
| [`packages/core`](packages/core)                                                                   | Workspace data and pure state changes                           |
| [`packages/design-system`](packages/design-system)                                                 | Glass surfaces, controls and icons                              |
| [`packages/providers`](packages/providers)                                                         | Model adapters                                                  |
| [`packages/control`](packages/control)                                                             | Browser and computer control, and the rules for asking first    |
| [`packages/integrations`](packages/integrations/README.md), [`packages/runtime`](packages/runtime) | MCP, webhooks and the local service                             |
| [`vendor`](vendor)                                                                                 | The routine engine as a versioned WebAssembly package           |

Every build, including one from a fork, uses the engine package in `vendor`. Its source is private and there is no substitute for it, so the app does not build without that file.

[Architecture](docs/architecture.md) explains storage, trust boundaries and how the app decides to act.
