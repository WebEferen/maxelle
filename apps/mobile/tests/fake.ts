import { createWorkspace, type Workspace } from '@maxelle/core';
import type { SpeechEvent } from '../src/logic/dictation';
import type { Access } from '../src/logic/permissions';
import type { PlaceAlarm, PlacesPlatform } from '../src/logic/places';
import { finishIntro } from '../src/logic/onboarding';
import { createServices, type Platform } from '../src/services/services';
import type { Alarm } from '../src/logic/reminders';

export function fakePlatform({
  workspace,
  keys = {},
  reply = 'Done.',
  calendar,
}: {
  workspace?: Workspace;
  keys?: Record<string, string>;
  reply?: string;
  calendar?: Platform['calendar'];
} = {}) {
  const stored = new Map<string, string>();
  if (workspace) stored.set('workspace', JSON.stringify(workspace));
  const secrets = new Map(Object.entries(keys));
  const alarms: Alarm[][] = [];
  const event = (data: unknown) => `data: ${JSON.stringify(data)}\n\n`;
  const fetch = jest.fn(async () => {
    const bytes = new TextEncoder().encode(
      event({ type: 'content_block_delta', delta: { type: 'text_delta', text: reply } }) +
        event({ type: 'message_stop' }),
    );
    let sent = false;
    return {
      ok: true,
      status: 200,
      body: {
        getReader: () => ({
          read: async () =>
            sent ? { done: true } : ((sent = true), { done: false, value: bytes }),
          cancel: async () => {},
          releaseLock: () => {},
        }),
      },
    };
  });
  const bytes = new Map<string, string>();
  const names = new Map<string, { id: string; name: string; size: number }>();
  let ids = 0;
  /** What a test says into the phone, and what the app asked of it. */
  const mic = {
    hear: (_event: SpeechEvent) => {},
    allow: jest.fn(async (_language: string) => ''),
    start: jest.fn(),
    stop: jest.fn(),
    cancel: jest.fn(),
  };
  /** Where the pretend phone is, far from anyone, and what it was asked to do. */
  const system = {
    location: 'ask' as Access,
    notifications: 'ask' as Access,
    microphone: 'ask' as Access,
    accuracy: 30,
    vault: null as string | null,
    watched: new Map<string, PlaceAlarm>(),
    delivered: new Set<string>(),
  };
  const places = {
    system: 'ios' as PlacesPlatform['system'],
    reminds: true,
    vault: {
      read: async () => system.vault,
      write: async (value: string) => void (system.vault = value),
      erase: jest.fn(async () => void (system.vault = null)),
    },
    permission: async () => system.location,
    ask: jest.fn(async () => {
      system.location = 'on';
      return true;
    }),
    here: jest.fn(async () => ({
      latitude: -48.876667,
      longitude: -123.393333,
      accuracy: system.accuracy,
    })),
    find: jest.fn(async (address: string) =>
      address.includes('nowhere')
        ? undefined
        : { latitude: -48.876667, longitude: -123.393333, label: '1 Ocean Way, Point Nemo' },
    ),
    pending: async () => [...system.watched.keys()],
    add: jest.fn(async (alarm: PlaceAlarm) => void system.watched.set(alarm.id, alarm)),
    cancel: jest.fn(async (ids: string[]) => {
      for (const id of ids) system.watched.delete(id);
    }),
    open: jest.fn(async (_url: string) => {}),
  };
  const platform: Platform = {
    places,
    access: {
      notifications: async () => system.notifications,
      microphone: async () => system.microphone,
    },
    files: {
      id: () => `00000000-0000-4000-8000-${String(++ids).padStart(12, '0')}`,
      keep: async (file, uri) => void bytes.set(file.id, uri),
      base64: async (file) =>
        bytes.get(file.id)?.split('#')[1] ?? (bytes.has(file.id) ? 'QUJD' : null),
      text: async (file) => (bytes.has(file.id) ? 'the text' : null),
      uri: (file) => bytes.get(file.id) ?? null,
      find: (id) => names.get(id) ?? null,
      write: async (file, data) => {
        names.set(file.id, file);
        bytes.set(file.id, `file:///kept/${file.name}#${data}`);
      },
      share: jest.fn(async () => {}),
      remove: (gone) => gone.forEach((id) => bytes.delete(id)),
    },
    speech: {
      available: true,
      allow: mic.allow,
      start: (language, on) => {
        mic.start(language);
        mic.hear = on;
        return { stop: mic.stop, cancel: mic.cancel };
      },
    },
    storage: {
      read: async (key) => stored.get(key) ?? null,
      write: async (entries) => {
        for (const [key, value] of Object.entries(entries))
          if (value === null) stored.delete(key);
          else stored.set(key, value);
      },
    },
    encrypted: () => true,
    calendar,
    secrets: {
      get: async (name) => secrets.get(name) ?? null,
      set: async (name, value) => void secrets.set(name, value),
      delete: async (name) => void secrets.delete(name),
    },
    notifier: {
      available: true,
      allow: async () => true,
      replace: async (next) => void alarms.push(next),
      pushToken: jest.fn(async () => undefined),
      stopPushes: jest.fn(async () => {}),
      onPushToken: () => {},
      show: jest.fn(async () => {}),
    },
    glance: {
      available: false,
      live: false,
      canTick: false,
      art: async () => '',
      ticked: async () => [],
      show: () => {},
      activities: {
        start: () => undefined,
        update: async () => false,
        end: async () => {},
        ids: () => [],
      },
    },
    authorize: async () => undefined,
    random: (length) => new Uint8Array(length).fill(1),
    fetch: fetch as unknown as Platform['fetch'],
    syncAvailable: false,
    redirectUri: 'maxelle://sign-in',
    visible: () => true,
  };
  return {
    platform,
    services: createServices(platform),
    stored,
    secrets,
    alarms,
    fetch,
    bytes,
    mic,
    system,
    places,
  };
}

const two = (value: number) => String(value).padStart(2, '0');
export const day = (offset: number) => {
  const date = new Date();
  date.setDate(date.getDate() + offset);
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
};

/** A phone that has been through the introduction and holds nothing. */
export const used = () => finishIntro(createWorkspace());

export function sample(): Workspace {
  const now = new Date().toISOString();
  return {
    ...createWorkspace(),
    rooms: [
      {
        id: 'r1',
        title: 'This week',
        agentIds: ['maxelle'],
        createdAt: now,
        messages: [
          { id: 'm1', role: 'user', agentId: '', text: 'Bread today', createdAt: now },
          {
            id: 'm2',
            role: 'assistant',
            agentId: 'maxelle',
            text: 'On your list.',
            createdAt: now,
          },
        ],
      },
    ],
    tasks: [
      {
        id: 't1',
        title: 'Water the plants',
        agentId: '',
        date: day(0),
        time: '',
        reminderAt: '',
        done: false,
        source: null,
      },
    ],
    events: [
      { id: 'e1', title: 'Vet', date: day(1), start: '17:00', end: '17:45', reminderAt: '' },
      {
        id: 'e2',
        title: 'Landlord call',
        date: day(1),
        start: '17:00',
        end: '17:30',
        reminderAt: '',
      },
    ],
  };
}
