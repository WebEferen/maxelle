import { placeNamed, placeNameLimit } from '@maxelle/core';
import { useState } from 'react';
import { View } from 'react-native';
import {
  defaultRadius,
  directions,
  radiusFor,
  roughest,
  type Found,
  type Point,
} from '../logic/places';
import { useServices, useWorkspace } from '../services/context';
import { Button, Field, Line, Notice } from './controls';
import { MenuRow } from './menu-row';
import { PlaceAsk } from './place-ask';
import { Sheet, useSheet } from './sheet';
import { T } from './text';
import { usePlaces } from './use-places';

const off = 'Location is off for Maxelle. Type an address instead.';

/** Says which place, and where it is as far as this phone should know. */
export function PlaceSheet({
  name: first,
  choose = false,
  onClose,
  onDone,
  onTime,
}: {
  name: string;
  /** Picking a place for a task or event, not only saying where one is. */
  choose?: boolean;
  onClose(): void;
  onDone(name: string, point?: Point): void;
  /** Leaves the place out of reminding and asks for a time. */
  onTime?: (() => void) | undefined;
}) {
  const workspace = useWorkspace();
  const { places } = useServices();
  const { points, mapApp } = usePlaces();
  const { ref, close } = useSheet(onClose);
  const [name, setName] = useState(first);
  const [address, setAddress] = useState('');
  const [found, setFound] = useState<Found>();
  const [chosen, setChosen] = useState<{ point: Point; text: string }>();
  const [problem, setProblem] = useState('');
  const [refused, setRefused] = useState(false);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const { system } = places.platform;
  const known = placeNamed(workspace, name);
  const saved = !!known && !!points[known.id];

  const attempt = async (work: () => Promise<void>, failed: string) => {
    setBusy(true);
    setProblem('');
    try {
      await work();
    } catch {
      setProblem(failed);
    }
    setBusy(false);
  };
  const find = () =>
    void attempt(async () => {
      setChosen(undefined);
      const next = await places.platform.find(address.trim());
      setFound(next);
      if (!next) setProblem('No place was found for this address.');
    }, 'The address could not be looked up. Check your connection.');
  const locate = () =>
    attempt(async () => {
      const { latitude, longitude, accuracy } = await places.platform.here();
      if (accuracy > roughest)
        return setProblem(
          'Your phone shares only a rough location here, too rough to save a place. Type an address instead.',
        );
      setFound(undefined);
      setChosen({
        point: { latitude, longitude, radius: radiusFor(accuracy) },
        text: 'Where you are now',
      });
    }, 'Your phone could not tell where you are. Type an address instead.');
  const here = async () => {
    setRefused(false);
    const access = await places.platform.permission();
    if (access === 'on') return locate();
    if (access === 'ask') return setAsking(true);
    setRefused(true);
  };
  const granted = async () => {
    const ok = await places.platform.ask().catch(() => false);
    setAsking(false);
    if (ok) await locate();
    else setRefused(true);
  };

  return (
    <Sheet ref={ref} onClose={onClose}>
      <T kind="heading" accessibilityRole="header">
        {choose ? 'Where' : `Where is ${first}?`}
      </T>
      {choose ? (
        <>
          {(workspace.places ?? []).map((place) => (
            <MenuRow
              key={place.id}
              icon={place.id === known?.id ? 'check' : undefined}
              title={place.name}
              note={points[place.id] || system === 'web' ? undefined : 'Not set on this phone'}
              selected={place.id === known?.id}
              onPress={() => {
                setName(place.name);
                setFound(undefined);
                setChosen(undefined);
                if (points[place.id] || system === 'web') {
                  onDone(place.name);
                  close();
                }
              }}
            />
          ))}
          <Field
            label="Name of the place"
            placeholder="Shop, office, gym"
            value={name}
            onChangeText={setName}
            maxLength={placeNameLimit}
          />
        </>
      ) : null}
      {system === 'web' ? null : (
        <>
          {saved ? <T kind="small">This phone knows where it is. You can change it.</T> : null}
          <Field
            label="Address"
            placeholder="Street and city"
            value={address}
            onChangeText={setAddress}
            onSubmitEditing={() => (address.trim() ? find() : undefined)}
            returnKeyType="search"
          />
          <T kind="small">
            {system === 'ios'
              ? 'The address goes to Apple to be found.'
              : 'The address goes to the address search of your phone to be found.'}
          </T>
          <Button
            label="Find this address"
            kind="secondary"
            disabled={!address.trim() || busy}
            onPress={find}
          />
          {found ? (
            <View style={{ gap: 6 }}>
              <T accessibilityLiveRegion="polite">Found: {found.label}</T>
              <Button
                label="Check it on the map"
                kind="ghost"
                onPress={() =>
                  void places.platform.open(
                    directions(mapApp ?? (system === 'ios' ? 'apple' : 'google'), {
                      ...found,
                      radius: defaultRadius,
                    }),
                  )
                }
              />
              <Button
                label="Use this point"
                kind="secondary"
                onPress={() => {
                  const { latitude, longitude, label } = found;
                  setChosen({
                    point: { latitude, longitude, radius: defaultRadius },
                    text: label,
                  });
                  setFound(undefined);
                }}
              />
            </View>
          ) : null}
          <Button
            label="Use where I am now"
            kind="secondary"
            disabled={busy}
            onPress={() => void here()}
          />
          {chosen ? <T accessibilityLiveRegion="polite">Point: {chosen.text}</T> : null}
          <Notice text={refused ? off : problem} />
          {refused && onTime ? (
            <Button
              label="Pick a time instead"
              kind="ghost"
              onPress={() => {
                onTime();
                close();
              }}
            />
          ) : null}
        </>
      )}
      <Line />
      <Button
        label="Done"
        disabled={!name.trim() || (!choose && !chosen)}
        onPress={() => {
          onDone(name.replace(/\s+/g, ' ').trim(), chosen?.point);
          close();
        }}
      />
      {choose && first ? (
        <Button
          label="No place"
          kind="ghost"
          onPress={() => {
            onDone('');
            close();
          }}
        />
      ) : null}
      {asking ? <PlaceAsk about="here" onContinue={() => void granted()} /> : null}
    </Sheet>
  );
}
