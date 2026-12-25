import { addEvent, addTask, removeTask, updateTask, type Workspace } from '@maxelle/core';
import { fireEvent, screen } from 'expo-router/testing-library';
import { TextInput } from 'react-native';
import { applyTicks, jobOf, stampsOf, todayTimeline } from '../src/logic/glance';
import { createGlanceKeeper } from '../src/services/glance-keeper';
import { PhoneStore } from '../src/logic/store';
import type { Glance } from '../src/services/services';
import { createServices } from '../src/services/services';
import { open, settle } from './app';
import { day, fakePlatform, used } from './fake';

const noon = () => new Date(`${day(0)}T12:00`);
const options = { hidden: false, art: 'file:///art/', canTick: true };
const planned = () => {
  let workspace = used();
  workspace = addEvent(workspace, { title: 'Dentist', date: day(0), start: '14:00', end: '15:00' });
  workspace = addEvent(workspace, { title: 'Standup', date: day(1), start: '09:00', end: '09:30' });
  workspace = addTask(workspace, { title: 'Water the plants', date: day(0) });
  return addTask(workspace, { title: 'Post the parcel', date: day(1) });
};
const titles = (workspace: Workspace, at = noon()) =>
  todayTimeline(workspace, at, options).map(({ props }) => [
    ...props.events.map(({ title }) => title),
    ...props.tasks.map(({ title }) => title),
  ]);

describe('what the Today widget is given', () => {
  test('drops passed events and turns the day over without the app', () => {
    const entries = todayTimeline(planned(), noon(), options);
    const at = (date: string) => entries.find((entry) => entry.date >= new Date(date))!;
    expect(titles(planned())[0]).toEqual(['Dentist', 'Water the plants']);
    expect(at(`${day(0)}T15:00`).props.events).toEqual([]);
    expect(at(`${day(1)}T00:00`).props.events[0]!.title).toBe('Standup');
    expect(at(`${day(1)}T00:00`).props.tasks[0]!.title).toBe('Post the parcel');
    expect(entries.at(-1)!.props.old).toBe(true);
  });

  test('writes no title when titles are hidden', () => {
    const entries = todayTimeline(planned(), noon(), { ...options, hidden: true });
    const written = JSON.stringify(entries);
    for (const title of ['Dentist', 'Standup', 'Water', 'parcel'])
      expect(written).not.toContain(title);
    expect(entries[0]!.props.events[0]!.time).toBe('14:00');
    expect(entries[0]!.props.canTick).toBe(false);
  });

  test('never writes more than 3 events and 5 tasks', () => {
    let workspace = used();
    for (let index = 0; index < 12; index++) {
      workspace = addEvent(workspace, {
        title: `Event ${index}`,
        date: day(index % 4),
        start: '18:00',
        end: '19:00',
      });
      workspace = addTask(workspace, { title: `Task ${index}`, date: day(index % 4) });
    }
    const entries = todayTimeline(workspace, noon(), options);
    const ids = (of: 'events' | 'tasks') =>
      new Set(entries.flatMap(({ props }) => props[of].map(({ id }) => id))).size;
    expect(ids('events')).toBe(3);
    expect(ids('tasks')).toBe(5);
    expect(entries[0]!.props.moreTasks).toBe(0);
    expect(entries.find(({ date }) => date >= new Date(`${day(1)}T00:00`))!.props.moreTasks).toBe(
      1,
    );
  });

  test('cuts a very long title and says nothing of a deleted record', () => {
    let workspace = addTask(used(), { title: 'x'.repeat(180), date: day(0) });
    expect(titles(workspace)[0]![0]!.length).toBeLessThanOrEqual(80);
    workspace = removeTask(workspace, workspace.tasks[0]!.id);
    expect(titles(workspace)[0]).toEqual([]);
  });

  test('has an empty state with nothing at all', () => {
    const [first] = todayTimeline(used(), noon(), options);
    expect(first!.props).toMatchObject({ events: [], tasks: [], waiting: 0, old: false });
    expect(first!.props.waitingLine).toBe('');
  });

  test('ticks a task off only as it was drawn', () => {
    const workspace = planned();
    const task = workspace.tasks[0]!;
    const stamps = stampsOf(workspace, todayTimeline(workspace, noon(), options));
    expect(applyTicks(workspace, [task.id], stamps).tasks[0]!.done).toBe(true);
    const changed = updateTask(workspace, task.id, { title: 'Water the cactus' });
    expect(applyTicks(changed, [task.id], stamps)).toBe(changed);
    expect(applyTicks(workspace, ['gone'], stamps)).toBe(workspace);
  });
});

function fakeGlance() {
  const running = new Map<string, unknown>();
  let ids = 0;
  const glance = {
    available: true,
    live: true,
    canTick: true,
    art: async () => 'file:///art/',
    ticked: jest.fn(async (): Promise<string[]> => []),
    show: jest.fn(),
    activities: {
      start: jest.fn((_kind, props) => {
        const id = `a${++ids}`;
        running.set(id, props);
        return id;
      }),
      update: jest.fn(async (id: string, props: unknown) => {
        if (!running.has(id)) return false;
        running.set(id, props);
        return true;
      }),
      end: jest.fn(async (id: string) => void running.delete(id)),
      ids: () => [...running.keys()],
    },
  } satisfies Glance;
  return { glance, running };
}

async function phone(workspace: Workspace, ticked: string[] = []) {
  const fake = fakeGlance();
  const made = fakePlatform({ workspace });
  made.platform.glance = fake.glance;
  const services = createServices(made.platform);
  fake.glance.ticked.mockResolvedValueOnce(ticked);
  return { ...made, ...fake, services };
}

const teamAtWork = (): Workspace => {
  const now = new Date().toISOString();
  return {
    ...used(),
    rooms: [
      {
        id: 'r1',
        title: 'Trip',
        agentIds: ['maxelle', 'mira'],
        createdAt: now,
        messages: [{ id: 'm1', role: 'user', agentId: '', text: 'secret words', createdAt: now }],
        team: {
          id: 't1',
          lead: 'maxelle',
          goal: 'secret words',
          state: 'working',
          replies: 1,
          limit: 200,
          heard: 'm1',
          by: 'another-device',
          parts: [
            { id: 1, agentId: 'mira', text: 'Find trains', state: 'doing' },
            { id: 2, agentId: 'maxelle', text: 'Plan days', state: 'done' },
          ],
        },
      },
    ],
  };
};

describe('keeping the phone right', () => {
  beforeEach(() => jest.useFakeTimers({ now: noon() }));

  test('takes a tick from the widget at the next start, once', async () => {
    const workspace = planned();
    const first = await phone(workspace);
    await first.services.start();
    await settle();
    const id = workspace.tasks[0]!.id;

    const again = createServices(first.platform);
    first.glance.ticked.mockResolvedValueOnce([id]);
    await again.start();
    await settle();
    expect(again.store.view.workspace.tasks[0]!.done).toBe(true);
    await again.store.update((next) => updateTask(next, id, { done: false }));
    await settle();

    const third = createServices(first.platform);
    await third.start();
    await settle();
    expect(third.store.view.workspace.tasks[0]!.done).toBe(false);
  });

  test('writes the widget again only when what it shows changed', async () => {
    const { services, glance } = await phone(planned());
    await services.start();
    await settle();
    const written = glance.show.mock.calls.length;
    await services.store.update((next) => ({ ...next, profile: { ...next.profile, name: 'A' } }));
    await settle();
    expect(glance.show).toHaveBeenCalledTimes(written);
    await services.setHideTitles(true);
    await settle();
    expect(glance.show).toHaveBeenCalledTimes(written + 1);
  });

  test('follows a team on the lock screen until it pauses', async () => {
    const { glance, running } = fakeGlance();
    const { platform } = fakePlatform({ workspace: teamAtWork() });
    const store = new PhoneStore(platform.storage);
    await store.load();
    let followWork = true;
    const keeper = createGlanceKeeper({
      glance,
      store,
      storage: platform.storage,
      hideTitles: () => false,
      followWork: () => followWork,
      visible: () => true,
      random: platform.random,
    });
    await keeper.refresh(true);
    // Nothing is followed that the person did not ask for here.
    expect(glance.activities.start).not.toHaveBeenCalled();
    keeper.sent('r1');
    await settle();
    expect([...running.values()][0]).toMatchObject({ who: 'Mira', done: 1, total: 2 });
    expect(JSON.stringify([...running.values()])).not.toContain('secret');
    await store.update((next) => ({
      ...next,
      rooms: next.rooms.map((room) => ({ ...room, team: { ...room.team!, state: 'paused' } })),
    }));
    await keeper.refresh();
    expect(running.size).toBe(0);

    await store.update(() => teamAtWork());
    keeper.sent('r1');
    await settle();
    expect(running.size).toBe(1);
    followWork = false;
    await keeper.refresh();
    expect(running.size).toBe(0);

    await keeper.signedOut();
    expect(glance.show.mock.lastCall![0]).toMatchObject([{ props: { events: [], tasks: [] } }]);
  });

  test('says who is waited for and never more than the job', () => {
    const job = jobOf(teamAtWork(), 'r1', new Date(), true);
    expect(job).toMatchObject({ state: 'going', props: { phase: 'working', doing: '' } });
    expect(jobOf(teamAtWork(), 'none', new Date(), false)).toEqual({ state: 'gone' });
  });

  test('counts down to an event that was asked for, and ends when it moves away', async () => {
    const workspace = planned();
    const { services, running } = await phone(workspace);
    await open(services, `/add?kind=event&id=${workspace.events[0]!.id}`);
    await fireEvent.press(screen.getByRole('button', { name: 'Show on the lock screen' }));
    await settle();
    expect([...running.values()][0]).toMatchObject({ title: 'Dentist', time: '14:00' });
    expect(screen.getByRole('button', { name: 'Stop showing on the lock screen' })).toBeTruthy();
    await services.store.update((next) => ({ ...next, events: [] }));
    await settle();
    expect(running.size).toBe(0);
  });

  test('offers the settings only where there are widgets', async () => {
    const { services } = await phone(used());
    await open(services, '/settings');
    expect(screen.getByText('Widgets and lock screen')).toBeTruthy();
    expect(screen.getByRole('switch', { name: 'Follow work on the lock screen' })).toBeTruthy();
  });
});

describe('links of the Ask Maxelle widget', () => {
  /** A first run writes the widget, then the app is closed. */
  async function closed() {
    const made = await phone(used());
    await made.services.start();
    await settle();
    const code = made.glance.show.mock.lastCall![1];
    return { ...made, code, again: createServices(made.platform) };
  }

  test('with the code of the widget dictation starts, also from a closed app', async () => {
    const { again, code, mic } = await closed();
    expect(code).toMatch(/^[0-9a-f]{32}$/);
    await open(again, `/?do=dictate&code=${code}`);
    await settle();
    expect(mic.start).toHaveBeenCalledTimes(1);
  });

  test.each(['', '&code=wrong'])('with "%s" it only puts the cursor in', async (tail) => {
    const { again, mic } = await closed();
    // The Jest stand-in of React Native gives every text input this one mock.
    const focused = (TextInput as unknown as { prototype: { focus: jest.Mock } }).prototype.focus;
    focused.mockClear();
    await open(again, `/?do=dictate${tail}`);
    await settle();
    expect(mic.allow).not.toHaveBeenCalled();
    expect(mic.start).not.toHaveBeenCalled();
    expect(focused).toHaveBeenCalled();
  });

  test('signing out makes a new code', async () => {
    const { glance, platform, code } = await closed();
    const store = new PhoneStore(platform.storage);
    await store.load();
    const keeper = createGlanceKeeper({
      glance,
      store,
      storage: platform.storage,
      hideTitles: () => false,
      followWork: () => true,
      visible: () => true,
      random: (size) => new Uint8Array(size).fill(2),
    });
    await keeper.signedOut();
    expect(glance.show.mock.lastCall![1]).not.toBe(code);
    expect(await keeper.allows(code)).toBe(false);
  });
});
