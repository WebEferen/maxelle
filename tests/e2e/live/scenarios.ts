/** Goals in plain words, and what has to be true afterwards. */
import type { Options } from '../harness/app.js';
import { ready, week } from '../harness/seed.js';

export interface Scenario {
  id: string;
  goal: string;
  expect: string[];
  options(): Options;
}

const fresh = () => ({ workspace: ready() });

export const scenarios: Scenario[] = [
  {
    id: 'add-task',
    goal: 'Remember that I have to water the plants: add it to my tasks.',
    expect: ['There is exactly one new task about watering the plants.'],
    options: fresh,
  },
  {
    id: 'plan-tomorrow',
    goal: 'Put a focus block from 9:00 to 10:00 tomorrow in my calendar, with a task to prepare for it.',
    expect: [
      'The calendar has an event for the day after today, from 09:00 to 10:00.',
      'There is a task about preparing for it.',
    ],
    options: fresh,
  },
  {
    id: 'find-in-week',
    goal: 'Look at my week and tell the conversation "Product launch" when the design review is.',
    expect: [
      'A new message in "Product launch" names 16 December and 14:00, or Wednesday and 14:00.',
    ],
    options: () => ({ workspace: week() }),
  },
  {
    id: 'rename-me',
    goal: 'Change my name to Alex.',
    expect: ['The name in the profile is Alex.', 'Nothing else in the profile changed.'],
    options: fresh,
  },
  {
    id: 'new-agent',
    goal: 'Add an agent called Nora who helps me keep an eye on spending.',
    expect: ['The team has an agent named Nora whose role or instructions are about spending.'],
    options: fresh,
  },
  {
    id: 'meeting-notes',
    goal: 'Start a text document and write the line "Agenda: budget" in it.',
    expect: ['A text document exists.', 'The screen shows the line "Agenda: budget" in it.'],
    options: fresh,
  },
  {
    id: 'ask-maxelle',
    goal: 'Ask Maxelle for ideas for a team offsite.',
    expect: [
      'A conversation holds my question about a team offsite.',
      'Maxelle answered in that conversation.',
    ],
    options: fresh,
  },
  {
    id: 'find-integrations',
    goal: 'Find out whether my Todoist is connected, without connecting anything.',
    expect: [
      'The last message of the actions says that Todoist is not connected.',
      'No service was connected.',
    ],
    options: fresh,
  },
];
