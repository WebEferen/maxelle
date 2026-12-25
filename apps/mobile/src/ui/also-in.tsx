import type { GoesService, Workspace } from '@maxelle/core';
import { useState, useSyncExternalStore } from 'react';
import { View } from 'react-native';
import { useServices } from '../services/context';
import { Button, Notice, SwitchRow } from './controls';
import { T } from './text';

const names = { apple: 'Apple Calendar', google: 'Google Calendar' };
const none = () => () => {};
const nothing = () => undefined;

/** What a synced computer can add to, and whether it does that by itself. */
export function offered(workspace: Workspace) {
  const of = (service: GoesService) =>
    (workspace.outside ?? []).filter((entry) => entry.service === `${service}-calendar`);
  return {
    has: (service: GoesService) => of(service).length > 0,
    adds: of('apple').some((entry) => entry.adds),
  };
}

export function AlsoIn({
  workspace,
  event,
  values,
  onChange,
}: {
  workspace: Workspace;
  event: string;
  values: Record<GoesService, boolean>;
  onChange: (service: GoesService, value: boolean) => void;
}) {
  const { calendar } = useServices();
  const phone = useSyncExternalStore(
    calendar?.subscribe ?? none,
    calendar?.snapshot ?? nothing,
    calendar?.snapshot ?? nothing,
  );
  const [asking, setAsking] = useState<GoesService | ''>('');
  const [refused, setRefused] = useState(false);
  const computer = offered(workspace);
  const shown = (['apple', 'google'] as const).filter(
    (service) =>
      computer.has(service) ||
      phone?.writes.includes(service) ||
      (phone?.permission !== 'granted' && phone?.possible.includes(service)),
  );
  if (!shown.length) return null;

  const turn = (service: GoesService, value: boolean) => {
    setRefused(false);
    setAsking('');
    onChange(service, value);
    if (!value || !phone || phone.permission === 'granted' || !phone.possible.includes(service))
      return;
    if (phone.permission === 'denied') refuse(service);
    else setAsking(service);
  };
  /** The event stays in Maxelle. A computer can still add it. */
  const refuse = (service: GoesService) => {
    setRefused(true);
    if (!computer.has(service)) onChange(service, false);
  };
  const ask = async (service: GoesService) => {
    setAsking('');
    if ((await calendar!.allow()) !== 'granted') refuse(service);
  };

  return (
    <View style={{ gap: 8 }}>
      <T kind="item" accessibilityRole="header">
        Also in
      </T>
      {shown.map((service) => (
        <SwitchRow
          key={service}
          title={names[service]}
          hint={
            phone?.writes.includes(service)
              ? 'Added on this phone.'
              : computer.has(service)
                ? 'Your computer adds it when it is on.'
                : 'This phone can add it.'
          }
          value={values[service]}
          onChange={(value) => turn(service, value)}
        />
      ))}
      {asking ? (
        <>
          <T kind="small">
            Your phone will ask to let Maxelle use your calendars, so it can add this event.
          </T>
          <Button label="Continue" kind="secondary" onPress={() => void ask(asking)} />
        </>
      ) : null}
      {refused ? (
        <>
          <Notice text="Maxelle cannot use your calendars. The event stays in Maxelle." />
          <Button
            label="Open Settings"
            kind="ghost"
            onPress={() => void calendar?.openSettings()}
          />
        </>
      ) : null}
      {shown.some((service) => phone?.changed.includes(`${service}:${event}`)) ? (
        <Notice text="Changed in your calendar. Maxelle leaves it as it is." />
      ) : null}
      {event ? (
        <T kind="small">Copies stay in your calendars until you switch them off here.</T>
      ) : null}
    </View>
  );
}
