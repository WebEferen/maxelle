# Your data and your say

[Back to the README](../README.md)

How Maxelle treats what it knows and what it may do. The [privacy policy](https://maxelle.ai/privacy) is the legal text, and [Architecture](architecture.md) has the technical side.

- **Learning is off until you turn it on**, source by source. Turning a source off deletes what was learned from it.
- **Your activity stays on your computer.** Routines are recognized by a compiled engine that runs inside the app, with no network access. A local Ollama model can help pick the facts for a brief. A cloud model never does.
- **Looking for open promises and replies is a switch of its own**, and it starts off. When it is on, the model that answers in a conversation also reads your new messages there. With a cloud model that is one more request on your key.
- **Memory is yours to edit.** Notes show where they came from. Guesses are kept apart from what you confirmed. They reach a cloud model only if you allow it.
- **Conversations stay apart.** An agent that needs something from another chat asks first and shows which ones. Your answer covers that one reply. Name a chat, group, document or code task with `#` and that message is the permission; an agent writes into another chat only when you send it.
- **Doing things for you is a permission of its own.** Agents start nothing by themselves. They never type passwords or card numbers, and stay out of password managers, terminals and system settings. Escape stops them.
- **Syncing is optional and end-to-end encrypted.** Sign in and your conversations, tasks, calendar, agents, automations and profile follow you to another computer. An automation runs on one computer, and you choose which. The key is a code only you have. API keys for models travel in the same encrypted copy, and a switch in Settings keeps them out. Memory and learned routines are used only where they were learned. Your phone gets a copy in the same encrypted form, so it can show you what Maxelle knows. Connections do not sync. While Maxelle is open and syncing, our provider can see that a device is connected, not what it does.
- **Outside calendars are a switch.** While one is on, Maxelle keeps the title, time, calendar name, place and meeting link of events from a week back to 60 days ahead, never notes or guests. They sync to your other devices like your own events, and the coming week goes to the model that answers you. Turning the switch off removes them. On the computer and on the phone, Maxelle changes and deletes only the events it added itself, the phone asks for calendar access only when you turn a calendar on for an event, and copies stay in your calendars until you switch them off for the event.
- **Places are names you give.** A place's name, what it belongs to, whether to remind you there, and a mark that a phone knows the point sync with your tasks and events. The exact point stays on that phone. We add no address to a place, but a name you type yourself syncs as you wrote it, also when it is an address. An address you search for goes to the system's map service (Apple on iPhone), and a destination goes to the map app you pick. Maxelle keeps no record of where you go, and no model is told the name of a place unless you write it in a message.
- **The lock screen of your phone can follow work done elsewhere.** For that our service reads, only to pass it to Apple: the phase, how many parts are done out of how many, when it started, which of nine agent pictures to draw, a random-looking name of the activity and the address Apple gave your phone. Never a name, a title or a word you or an agent wrote. It is kept for up to 12 hours, and the address that lets an activity start for up to 30 days.
- **Everything it did is listed**, with the reason and the records it used.
- **It respects focus time and quiet hours**, and learns separately whether a brief was useful and whether it came at the right time.

## What a cloud model receives

A cloud provider receives your profile, the agent's instructions and the recent messages of that room. When an agent uses a connected tool, it also receives the result. While a task runs in the browser or another app, it receives the text on that page or window, and a picture when text is not enough.
