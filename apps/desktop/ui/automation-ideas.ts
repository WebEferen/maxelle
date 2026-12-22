import type { IconName } from '@maxelle/design-system';

export interface Idea {
  title: string;
  hint: string;
  days: readonly number[];
  time: string;
  instruction: string;
  agentId?: string;
}
export interface ToolIdea extends Idea {
  /** The connector the idea reads from. */
  provider: string;
  icon: IconName;
}

const workdays = [1, 2, 3, 4, 5];
const general: readonly Idea[] = [
  {
    title: 'Morning plan',
    hint: 'Weekdays at 08:00',
    days: [1, 2, 3, 4, 5],
    time: '08:00',
    instruction: 'Help me plan today. Ask what matters most and suggest an order for the day.',
  },
  {
    title: 'End of day',
    hint: 'Weekdays at 17:00',
    days: [1, 2, 3, 4, 5],
    time: '17:00',
    instruction: 'Ask me what got done today and what should move to tomorrow. Keep it short.',
  },
  {
    title: 'Weekly review',
    hint: 'Fridays at 15:00',
    days: [5],
    time: '15:00',
    instruction: 'Guide me through a short review of this week and help me pick next week’s goals.',
  },
];

const fromTools: readonly ToolIdea[] = [
  {
    provider: 'github',
    icon: 'github',
    title: 'Pull requests to look at',
    hint: 'GitHub, weekdays at 09:00',
    days: workdays,
    time: '09:00',
    instruction:
      'Look in GitHub for open pull requests that wait for my review and for my own that got comments. List them with links, most urgent first.',
  },
  {
    provider: 'github',
    icon: 'github',
    title: 'What was merged this week',
    hint: 'GitHub, Fridays at 15:30',
    days: [5],
    time: '15:30',
    instruction:
      'Summarize what was merged in my GitHub repositories this week in a few plain sentences I can share with the team.',
  },
  {
    provider: 'jira',
    icon: 'jira',
    title: 'My Jira day',
    hint: 'Jira, weekdays at 08:30',
    days: workdays,
    time: '08:30',
    instruction:
      'Check Jira for work items assigned to me that are in progress or due this week. Say what changed since yesterday and what I should start with.',
  },
  {
    provider: 'jira',
    icon: 'jira',
    title: 'Blocked in Jira',
    hint: 'Jira, weekdays at 14:00',
    days: workdays,
    time: '14:00',
    instruction: 'Find blocked Jira work items in my projects and say who or what each waits for.',
  },
  {
    provider: 'linear',
    icon: 'linear',
    title: 'My Linear day',
    hint: 'Linear, weekdays at 08:30',
    days: workdays,
    time: '08:30',
    instruction:
      'Check Linear for issues assigned to me in the current cycle. Say what changed since yesterday and what I should start with.',
  },
  {
    provider: 'linear',
    icon: 'linear',
    title: 'Cycle check',
    hint: 'Linear, Wednesdays at 15:00',
    days: [3],
    time: '15:00',
    instruction: 'Look at the current Linear cycle and say what is at risk of not being finished.',
  },
];

export const toolIdeas = (connected: ReadonlySet<string>): readonly ToolIdea[] =>
  fromTools.filter((idea) => connected.has(idea.provider));
export const generalIdeas = general;
export const findIdea = (title: string): Idea | undefined =>
  [...general, ...fromTools].find((idea) => idea.title === title);
