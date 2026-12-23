import { assistantOf, patchAssistant, type Workspace } from '@maxelle/core';

export type IntroStep = 'account' | 'name' | 'about' | 'how' | 'where' | 'notify';
export const introSteps: readonly IntroStep[] = [
  'account',
  'name',
  'about',
  'how',
  'where',
  'notify',
];

/** Where the person wants the agents to work when they write from this phone. */
export type Works = 'computer' | 'phone';

/** `onboardedAt` does not sync, so finishing is remembered on each phone by itself. */
export const needsIntro = (workspace: Workspace): boolean =>
  !assistantOf(workspace).onboardedAt && !workspace.profile.name && !workspace.rooms.length;

export const finishIntro = (workspace: Workspace, now = new Date()): Workspace =>
  patchAssistant(workspace, { onboardedAt: now.toISOString() });

/** What is left to ask once it is known what the account already holds. */
export const missingSteps = (workspace: Workspace): IntroStep[] => {
  const filled: Partial<Record<IntroStep, boolean>> = {
    name: !!workspace.profile.name,
    about: !!workspace.profile.about,
    notify: workspace.settings.notifications,
  };
  return introSteps.filter((step) => !filled[step]);
};

export interface FirstStep {
  id: 'key' | 'message' | 'plan' | 'sync';
  title: string;
  done: boolean;
}

export function firstSteps(
  workspace: Workspace,
  phone: { keys: readonly string[]; syncing: boolean; syncAvailable: boolean; works: Works },
): FirstStep[] {
  const sync: FirstStep[] = phone.syncAvailable
    ? [{ id: 'sync', title: 'Turn on syncing', done: phone.syncing }]
    : [];
  const own = phone.works === 'phone';
  return [
    ...(own
      ? [{ id: 'key' as const, title: 'Add a model key', done: phone.keys.length > 0 }]
      : sync),
    {
      id: 'message',
      title: 'Write your first message',
      done: workspace.rooms.some((room) => room.messages.some(({ role }) => role === 'user')),
    },
    {
      id: 'plan',
      title: 'Add something to your plan',
      done: workspace.tasks.length + workspace.events.length > 0,
    },
    ...(own ? sync : []),
  ];
}
