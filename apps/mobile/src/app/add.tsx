import {
  addEvent,
  addTask,
  goesOf,
  markGoes,
  newId,
  removeEvent,
  removeTask,
  updateEvent,
  updateTask,
  type GoesService,
} from '@maxelle/core';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useState } from 'react';
import { View } from 'react-native';
import { useFollowed, useServices, useWorkspace } from '../services/context';
import { dayKey } from '../logic/views';
import { draftOf, inputOf } from '../logic/entry';
import { AlsoIn, offered } from '../ui/also-in';
import { followable } from '../logic/glance';
import { Button, Field, Notice, SwitchRow } from '../ui/controls';
import { Screen } from '../ui/screen';
import { DateField, TimeField } from '../ui/when';
import { useWhere, Where } from '../ui/where';

export default function Add() {
  const params = useLocalSearchParams<{ kind?: string; id?: string; date?: string }>();
  const workspace = useWorkspace();
  const services = useServices();
  const router = useRouter();
  const task = params.kind === 'task' ? workspace.tasks.find((t) => t.id === params.id) : undefined;
  const event =
    params.kind === 'event' ? workspace.events.find((e) => e.id === params.id) : undefined;
  const editing = task ?? event;

  const [isEvent, setEvent] = useState(params.kind === 'event');
  const [draft, setDraft] = useState(() => draftOf(task, event, params.date ?? dayKey(new Date())));
  const [error, setError] = useState('');
  const goes = event ? goesOf(workspace, event.id) : undefined;
  const usual = {
    apple: goes?.apple ?? (!!goes?.appleCopy || offered(workspace).adds),
    google: goes?.google ?? !!goes?.googleCopy,
  };
  const [turned, setTurned] = useState<Partial<Record<GoesService, boolean>>>({});
  const also = { ...usual, ...turned };
  const where = useWhere(event ? 'event' : 'task', editing?.id);
  const followed = useFollowed();
  const kind = event ? 'event' : 'task';
  const ahead =
    editing && services.glance.live
      ? followable(workspace, { kind, id: editing.id }, false)
      : undefined;
  const following = !!editing && followed?.id === editing.id && followed.kind === kind;
  const set = (patch: Partial<typeof draft>) => setDraft({ ...draft, ...patch });
  const close = () => (router.canGoBack() ? router.back() : router.replace('/plan'));

  const run = async (action: () => Promise<unknown>) => {
    setError('');
    try {
      await action();
      close();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'That did not work.');
    }
  };

  const save = () =>
    run(async () => {
      if (draft.remind && !services.store.view.workspace.settings.notifications)
        await services.setReminders(true).catch(() => {});
      // A new event says where it goes. An old one only what was changed here.
      const marks = event
        ? turned
        : {
            ...(also.apple || usual.apple ? { apple: also.apple } : {}),
            ...(also.google ? { google: true } : {}),
          };
      const id = editing?.id ?? newId();
      if (isEvent && Object.keys(marks).length) services.calendar?.made(id);
      await services.store.update((current) => {
        const input = inputOf(draft, isEvent, editing, new Date());
        if (isEvent) {
          const values = input as Parameters<typeof addEvent>[1];
          const next = event
            ? updateEvent(current, id, values)
            : addEvent(current, { ...values, id });
          return markGoes(next, id, marks, new Date().toISOString());
        }
        return task ? updateTask(current, task.id, input) : addTask(current, { ...input, id });
      });
      await where.save(isEvent ? 'event' : 'task', id);
    });

  if (params.id && !editing)
    return (
      <Screen back title="Gone">
        <Notice text="This entry no longer exists." />
      </Screen>
    );

  return (
    <Screen back title={editing ? (isEvent ? 'Event' : 'Task') : 'Add'}>
      {editing ? null : (
        <View style={{ flexDirection: 'row', gap: 8 }} accessibilityRole="radiogroup">
          {[false, true].map((value) => (
            <Button
              key={String(value)}
              label={value ? 'Event' : 'Task'}
              kind={isEvent === value ? 'primary' : 'secondary'}
              hint={isEvent === value ? 'Selected' : undefined}
              onPress={() => setEvent(value)}
              style={{ flex: 1 }}
            />
          ))}
        </View>
      )}
      <Field label="Title" value={draft.title} onChangeText={(title) => set({ title })} />
      <DateField value={draft.date} onChange={(date) => set({ date })} optional={!isEvent} />
      <TimeField
        label={isEvent ? 'Starts' : 'Time'}
        value={draft.time}
        onChange={(time) => set({ time })}
        optional={!isEvent}
      />
      {isEvent ? (
        <TimeField label="Ends" value={draft.end} onChange={(end) => set({ end })} optional />
      ) : null}
      {isEvent ? (
        <AlsoIn
          workspace={workspace}
          event={event?.id ?? ''}
          values={also}
          onChange={(service, value) => setTurned((now) => ({ ...now, [service]: value }))}
        />
      ) : null}
      {services.remindersAvailable ? (
        <SwitchRow
          title="Remind me"
          hint={isEvent || draft.time ? 'At that time' : 'Needs a time'}
          value={draft.remind}
          onChange={(remind) => set({ remind })}
        />
      ) : null}
      <Where where={where} onTime={() => set({ remind: true })} />
      <Notice text={error} />
      <Button label="Save" onPress={() => void save()} disabled={!draft.title.trim()} />
      {ahead && ahead.start > Date.now() ? (
        <Button
          label={following ? 'Stop showing on the lock screen' : 'Show on the lock screen'}
          kind="secondary"
          hint="Counts down to the start"
          onPress={() => {
            setError('');
            const change = following
              ? services.glance.unfollow()
              : services.glance.follow({ kind, id: editing!.id });
            void change.catch((reason: unknown) =>
              setError(reason instanceof Error ? reason.message : 'That did not work.'),
            );
          }}
        />
      ) : null}
      {editing ? (
        <Button
          label="Delete"
          kind="ghost"
          onPress={() =>
            void run(() =>
              services.store.update((current) =>
                event ? removeEvent(current, event.id) : removeTask(current, editing.id),
              ),
            )
          }
        />
      ) : null}
    </Screen>
  );
}
