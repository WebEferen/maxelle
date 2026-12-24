# Models

[Back to the README](../README.md)

| Provider                | Setup                                                                                                                                                                                                                          |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Plan quota**          | Included in Premium and Ultimate. Nothing to set up: sign in to your Maxelle account. Automatic uses a fast model and moves hard work to a stronger one. When the month's quota runs out, credits you bought are used.         |
| **ChatGPT** (Codex SDK) | Sign in on OpenAI's page. Uses your ChatGPT plan.                                                                                                                                                                              |
| **Claude** (Agent SDK)  | Sign in on the Claude Console page. Billed as API usage. Anthropic [does not allow](https://code.claude.com/docs/en/legal-and-compliance) other apps to run on Claude Pro or Max plans, so Maxelle refuses that kind of login. |
| **OpenAI API**          | Save your key in Settings. It goes to the system credential store.                                                                                                                                                             |
| **Google Gemini**       | Save your key from Google AI Studio in Settings. It goes to the system credential store. A Google AI Pro or Ultra plan cannot be used.                                                                                         |
| **Ollama**              | Start Ollama and download a model, for example `ollama pull llama3.2`. Only models stored on your computer are accepted.                                                                                                       |

Pick a model from the provider's own list, or type its name. Maxelle never sees your password: sign-in runs in the vendor's command line tool, in a profile separate from any other login on your computer.

What a provider receives is described in [Your data and your say](privacy.md#what-a-cloud-model-receives).

## Bring your own assistant

If you run [Hermes Agent](https://hermes-agent.nousresearch.com) or [OpenClaw](https://openclaw.ai) on the same computer, connect it under Settings, Other assistants, and mention it like an agent. It gets only what you write in that conversation. Maxelle shows its replies and never acts on them, and your own agents do not read them.
