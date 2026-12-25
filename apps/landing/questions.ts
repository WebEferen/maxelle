export interface Question {
  ask: string;
  answer: string;
}

/** Shown on the page and in the structured data, so the two never disagree. */
export const questions: readonly Question[] = [
  {
    ask: 'What is Maxelle?',
    answer:
      'Maxelle is a desktop app with your own team of AI assistants. It keeps conversations, tasks and your calendar in one place, learns your routines, and prepares what you will need before you ask.',
  },
  {
    ask: 'Where does my data go?',
    answer:
      'Your workspace is stored on your computer and your routines are recognized there. If you choose a cloud model, the messages of that conversation go to its provider. With a local model from Ollama, replies are written on your machine.',
  },
  {
    ask: 'Which AI models can I use?',
    answer:
      'You can sign in with ChatGPT or the Claude Console, use your own OpenAI or Google Gemini API key, or run a local model with Ollama. Each agent can have its own model, and you can change it at any time.',
  },
  {
    ask: 'Can it act without asking me?',
    answer:
      'It never starts a task in your browser or apps on its own, unless you set up an automation for it. You watch each step and can stop it. It asks before it buys, sends or deletes something, and it does not type passwords.',
  },
  {
    ask: 'Can several agents work on one thing?',
    answer:
      'Yes. Ask for a team, and one agent splits the work, the others do their parts, at the same time where they can, and ask each other when something is missing. You see who is doing what, and one Stop ends it all.',
  },
  {
    ask: 'Does my computer have to stay on?',
    answer:
      'For work on your own files and apps, yes. Premium and Ultimate add a computer in the cloud with its own browser. You can also let your agents answer your phone from the cloud while your computer is off. That is off until you turn it on, and while it works our server can read what it needs for it.',
  },
  {
    ask: 'What does it connect to?',
    answer:
      'About 50 services, among them GitHub, Notion, Jira, Linear and the calendar, mail and notes on your Mac. More come from the public MCP directory. Agents read there. A mail goes out only after your click, and events of Maxelle go to your Apple or Google calendar only when you choose that. Keys are kept encrypted on your computer and are never shown to a model.',
  },
  {
    ask: 'Which computers does it run on?',
    answer:
      'Macs with Apple silicon and macOS 13.5 or newer, 64-bit Windows, and 64-bit Linux with Debian packages. Control of other apps works on Mac and Windows.',
  },
];
