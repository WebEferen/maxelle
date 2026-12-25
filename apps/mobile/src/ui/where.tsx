import {
  recordPlace,
  setPlaceOf,
  placeNamed,
  type PlaceKind,
  type PlaceRemind,
} from '@maxelle/core';
import { useCallback, useState } from 'react';
import { Linking, Pressable, StyleSheet, View } from 'react-native';
import type { Point } from '../logic/places';
import { useServices, useWorkspace } from '../services/context';
import { Button, Notice, SwitchRow } from './controls';
import { GoThere } from './go-there';
import { Icon } from './icon';
import { PlaceAsk } from './place-ask';
import { PlaceSheet } from './place-sheet';
import { T } from './text';
import { colors, target } from './theme';
import { useAccess } from './use-access';
import { usePlaces } from './use-places';

/** The place of the task or event being written. `save` puts it in once the record exists. */
export function useWhere(kind: PlaceKind, id: string | undefined) {
  const workspace = useWorkspace();
  const { store, places } = useServices();
  const now = id ? recordPlace(workspace, kind, id) : undefined;
  const [name, setName] = useState(now?.place.name ?? '');
  const [remind, setRemind] = useState(now?.link.remind);
  const [point, setPoint] = useState<Point>();
  const [touched, setTouched] = useState(false);
  return {
    name,
    remind,
    point,
    record: id ? { kind, id } : undefined,
    pick(next: string, at?: Point) {
      setName(next);
      setPoint(at);
      if (!next) setRemind(undefined);
      setTouched(true);
    },
    setRemind(next: PlaceRemind | undefined) {
      setRemind(next);
      setTouched(true);
    },
    async save(of: PlaceKind, recordId: string): Promise<void> {
      if (!touched) return;
      await store.update((current) =>
        setPlaceOf(current, of, recordId, name ? { name, remind } : undefined),
      );
      const place = recordPlace(store.view.workspace, of, recordId)?.place;
      if (place && point) await places.setPoint(place.id, point);
      else await places.replan();
    },
  };
}

export function Where({ where, onTime }: { where: ReturnType<typeof useWhere>; onTime(): void }) {
  const workspace = useWorkspace();
  const services = useServices();
  const { places } = services;
  const { points } = usePlaces();
  const { system, reminds } = places.platform;
  const [open, setOpen] = useState(false);
  const [asking, setAsking] = useState(false);
  const [refused, setRefused] = useState(false);
  const [error, setError] = useState('');
  const read = useCallback(() => places.platform.permission(), [places]);
  const [access, refresh] = useAccess(read);
  const { name, remind, point } = where;
  const place = name ? placeNamed(workspace, name) : undefined;
  const here = point ?? (place && points[place.id]);
  const canRemind = reminds && services.remindersAvailable;
  const off = access === 'off' || refused;

  const turnOn = async () => {
    setError('');
    try {
      // A reminder at a place is a notification, so those have to be allowed too.
      if (!services.store.view.workspace.settings.notifications) await services.setReminders(true);
      where.setRemind(remind ?? 'arrive');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'That did not work.');
    }
  };
  const toggle = async (on: boolean) => {
    setRefused(false);
    if (!on) return where.setRemind(undefined);
    // Read now, not from the screen: "Allow Once" runs out.
    const now = await refresh();
    if (now === 'on') return turnOn();
    if (now === 'ask') return setAsking(true);
    setRefused(true);
  };
  const asked = async () => {
    const ok = await places.platform.ask().catch(() => false);
    setAsking(false);
    await refresh();
    if (!ok) return setRefused(true);
    await turnOn();
    void places.replan();
  };
  const timed = (
    <Button
      label="Pick a time instead"
      kind="ghost"
      onPress={() => {
        where.setRemind(undefined);
        setRefused(false);
        onTime();
      }}
    />
  );

  return (
    <View style={{ gap: 10 }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={name ? `Where, ${name}` : 'Where, add a place'}
        onPress={() => setOpen(true)}
        style={styles.row}
      >
        <Icon name="pin" />
        <View style={{ flex: 1 }}>
          <T kind="small">Where</T>
          <T kind="item" style={name ? undefined : { color: colors.muted }}>
            {name || 'Add a place'}
          </T>
        </View>
        <Icon name="right" size={16} color={colors.dim} />
      </Pressable>
      {name && canRemind ? (
        <>
          <SwitchRow
            title="Remind me there"
            hint={remind === 'leave' ? 'When you leave' : 'When you arrive'}
            value={!!remind}
            onChange={(on) => void toggle(on)}
          />
          {remind ? (
            <View style={styles.pair} accessibilityRole="radiogroup">
              {(['arrive', 'leave'] as const).map((value) => (
                <Pressable
                  key={value}
                  accessibilityRole="radio"
                  accessibilityState={{ checked: remind === value }}
                  aria-checked={remind === value}
                  onPress={() => where.setRemind(value)}
                  style={[styles.choice, remind === value && styles.chosen]}
                >
                  <T kind="label" style={{ color: remind === value ? colors.inverse : colors.ink }}>
                    {value === 'arrive' ? 'When I arrive' : 'When I leave'}
                  </T>
                </Pressable>
              ))}
            </View>
          ) : null}
          {remind && !here ? (
            <>
              <Notice text={`Set where ${name} is, so this phone can remind you.`} />
              <Button label="Set where it is" kind="secondary" onPress={() => setOpen(true)} />
            </>
          ) : null}
          {remind && access === 'ask' ? (
            <>
              <Notice text="Your phone has to ask again before it can remind you there." />
              <Button label="Ask again" kind="secondary" onPress={() => setAsking(true)} />
            </>
          ) : null}
          {off ? (
            <>
              <Notice text="Location is off for Maxelle, so it cannot remind you there. You can turn it on in your phone’s settings." />
              <Button
                label="Open settings"
                kind="secondary"
                onPress={() => void Linking.openSettings()}
              />
            </>
          ) : null}
          {off || (access !== 'on' && remind) ? timed : null}
          <Notice text={error} />
        </>
      ) : null}
      {name && system === 'android' ? (
        <>
          <T kind="small">Android cannot remind you at a place yet. Pick a time instead.</T>
          {timed}
        </>
      ) : null}
      {name && here ? (
        <GoThere
          kind={where.record?.kind ?? 'task'}
          id={where.record?.id ?? ''}
          point={here}
          name={name}
        />
      ) : null}
      {open ? (
        <PlaceSheet
          name={name}
          choose
          onClose={() => setOpen(false)}
          onDone={where.pick}
          onTime={onTime}
        />
      ) : null}
      {asking ? <PlaceAsk about="remind" onContinue={() => void asked()} /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 48 },
  pair: { flexDirection: 'row', gap: 8 },
  choice: {
    flex: 1,
    minHeight: target,
    borderRadius: 22,
    borderWidth: 1,
    borderColor: colors.edge,
    alignItems: 'center',
    justifyContent: 'center',
  },
  chosen: { backgroundColor: colors.solid },
});
