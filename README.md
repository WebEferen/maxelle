<p align="center">
  <img src="docs/brand/maxelle-avatar.png" alt="Maxelle" width="132">
</p>

<h1 align="center">Maxelle</h1>

<p align="center">
  <strong>Ready before you ask. You decide what happens next.</strong><br>
  Your own team of AI assistants. It learns when you need something,<br>
  gets it ready, and stays quiet until you want it.
</p>

<p align="center">
  <a href="https://maxelle.ai/#download"><strong>Download</strong></a> · <a href="https://maxelle.ai">Website</a> · <a href="docs/features.md">Features</a> · <a href="CONTRIBUTING.md">Contribute</a> · <a href="https://x.com/maxelle_ai">X</a>
</p>

<p align="center">
  <img src="docs/media/maxelle-demo.gif" alt="Maxelle asks once whether to prepare a brief before the Monday product sync, prepares it, then proposes a new time for two overlapping meetings and waits for approval" width="860">
</p>

<p align="center"><sub>Recorded in the app with sample data. <a href="apps/landing/media/trailer.mp4">Watch the 50 second film</a> (staged scenes).</sub></p>

## What it does

- **Gets things ready.** Before a flight or a meeting it gathers what you need in one place, each fact with its source.
- **Sorts out your day.** Two things at 17:00? It finds a free slot and shows you before and after. Nothing moves until you agree.
- **Writes the reply.** It reads the thread and prepares the mail. You read all of it, then you send it.
- **Learns your routines.** Groceries every Thursday? It asks once if you want the list ready next time. Say no and it leaves it.
- **Runs a team.** Give Maxelle something bigger and it splits the work between agents. They work at the same time where they can and ask each other when something is missing. Maxelle checks what comes back and hands you one result.
- **Works beside you.** Documents and spreadsheets you edit together, notes from meetings, voice, automations, and a browser it can use while you watch.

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
    <td width="50%"><img src="docs/media/team.png" alt="A conversation where Mira counts the costs of a cafe while Niko plans its first week, with their parts listed above the message field and a Pause button"></td>
    <td width="50%"><img src="docs/media/mail.png" alt="A prepared mail with its recipient, subject and full text, and the buttons Not now and Send mail"></td>
  </tr>
  <tr>
    <td>A team that shares the work</td>
    <td>You read the mail before it goes</td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/media/document.png" alt="A conversation beside the document Maxelle wrote in it: an opening plan with a list and a budget table"></td>
    <td width="50%"><img src="docs/media/mind.png" alt="A sphere of pixels with rays for each thing Maxelle knows, one of them selected and explained at the side"></td>
  </tr>
  <tr>
    <td>A document you write together</td>
    <td>What it knows about you, and why</td>
  </tr>
</table>

[Everything it can do](docs/features.md), including what is not ready yet.

## Get Maxelle

The first installers come with the first release. Until then the download links lead nowhere, and you can [build it yourself](CONTRIBUTING.md#build-the-desktop-app).

|                        | Where to get it                                             | What you need                                              |
| ---------------------- | ----------------------------------------------------------- | ---------------------------------------------------------- |
| **Mac**                | [Download for Mac](https://maxelle.ai/download/mac)         | Apple silicon, macOS 13.5 or newer                         |
| **Windows**            | [Download for Windows](https://maxelle.ai/download/windows) | 64-bit Windows                                             |
| **Linux**              | [Download for Linux](https://maxelle.ai/download/linux)     | 64-bit Debian or Ubuntu                                    |
| **iPhone and Android** | Works from source, not in the stores yet                    | See [Run the phone app](CONTRIBUTING.md#run-the-phone-app) |

1. **Install it.** On a Mac, open the file and drag Maxelle to Applications. On Windows, run the installer. On Linux, open the package.
2. **Choose who answers.** Sign in with ChatGPT or the Claude Console, paste an OpenAI or Gemini key, use the models of your Maxelle plan, or use a free model on your own computer with [Ollama](https://ollama.com).
3. **Say something.** _“Dentist on Friday at nine, and I still owe Ola the photos.”_ One lands in your calendar, the other on your list.

Everything else is optional. You can turn on learning, connections and control of your browser later, one by one. The Mac and Windows apps tell you about a new version and install it when you agree.

## You hold the leash

- **Learning is off until you turn it on**, and your activity stays on your computer.
- **You click before anything is sent, bought or deleted.** Everything it did is listed, with the reason.
- **Syncing is optional and end-to-end encrypted**, with a code only you have.

[More about your data and your say](docs/privacy.md).

## Use the model you like

The models included in Premium and Ultimate, ChatGPT with your own plan, Claude through the Claude Console, an OpenAI or Gemini key, or a free model on your own computer with [Ollama](https://ollama.com). Each agent can have a different one. [How to set up each of them](docs/models.md).

## Plans

|              | Price       | What you get                                                                            |
| ------------ | ----------- | --------------------------------------------------------------------------------------- |
| **Basic**    | Free        | Everything on your own devices, and syncing between them. Your own model or key.        |
| **Premium**  | $20 a month | 30 hours of a cloud computer: a browser that stays signed in. 2,000 credits for models. |
| **Ultimate** | $39 a month | 60 hours of the cloud computer. 7,000 credits for models.                               |

A short answer takes about 1 credit, work on a project a few, and the strong model about ten times as many. Premium and Ultimate are not on sale yet. On the cloud computer you watch the agent live, take over to sign in yourself, and give it back. What you type while you are in control does not reach the model.

## Join in

Maxelle is open source. If you like where it is going, leave a star, [report a problem](https://github.com/WebEferen/maxelle/issues) or send a pull request. [Contributing](CONTRIBUTING.md) shows how to run it, and [Architecture](docs/architecture.md) how it works inside.

Rather write to us? [contact@moxxylabs.com](mailto:contact@moxxylabs.com). Tell us your system, the version from Settings and what you did just before, and leave out keys, passwords and private conversations. See also the [privacy policy](https://maxelle.ai/privacy) and [terms](https://maxelle.ai/terms).

## License

Maxelle is open source under the [MIT License](LICENSE). The engine package in `vendor` is not part of it: you may use it and pass it on unchanged as a part of Maxelle, under [its own terms](vendor/LICENSE).
