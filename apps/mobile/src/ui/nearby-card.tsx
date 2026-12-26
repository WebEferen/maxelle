import type { Message } from '@maxelle/core';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { Linking, Pressable, StyleSheet, View } from 'react-native';
import {
  aboutThese,
  distanceLabel,
  mapsSearch,
  searchesByItself,
  type NearbyPlace,
} from '../logic/nearby';
import { directions, type MapApp } from '../logic/places';
import { useServices, useWorkspace } from '../services/context';
import { Button, Card, Line } from './controls';
import { MapSheet } from './map-sheet';
import { T } from './text';
import { colors, target } from './theme';
import { usePlaces } from './use-places';
import { useSay } from './use-say';

const firstShown = 5;
const notes = {
  idle: '',
  ask: 'Allow location to look around.',
  denied: 'Location is off for Maxelle. You can turn it on in your phone’s settings.',
  looking: 'Looking around you…',
  found: '',
  nothing: 'Nothing found near you.',
  failed: 'The search did not work.',
};

export function NearbyCard({
  roomId,
  message,
  arrived,
}: {
  roomId: string;
  message: Message;
  /** It came while the chat was open. */
  arrived: boolean;
}) {
  const workspace = useWorkspace();
  const { nearby, places } = useServices();
  const { mapApp } = usePlaces();
  const say = useSay();
  const read = () => nearby.state(message.id);
  const state = useSyncExternalStore(nearby.subscribe, read, read);
  const [all, setAll] = useState(false);
  const [going, setGoing] = useState<NearbyPlace>();
  const query = message.nearby!.query;
  const searches = !!nearby.platform.nearby;

  useEffect(() => {
    if (searchesByItself(message, arrived)) void nearby.look(message.id, query, false);
  }, [message.id]);

  const look = () => void nearby.look(message.id, query, true);
  const open = (url: string) => void places.platform.open(url).catch(() => {});
  const route = (app: MapApp, place: NearbyPlace) => open(directions(app, { ...place, radius: 0 }));
  const found = state.step === 'found' ? state.places : [];
  const shown = all ? found : found.slice(0, firstShown);
  const last = workspace.rooms
    .find((room) => room.id === roomId)
    ?.messages.findLast((entry) => entry.role === 'assistant')?.agentId;
  const agent = workspace.agents.find((entry) => entry.id === last)?.name ?? 'the agent';

  return (
    <Card>
      <T kind="label" accessibilityRole="header">
        Near you: {query}
      </T>
      {searches ? (
        <View accessibilityLiveRegion="polite">
          {notes[state.step] ? <T kind="small">{notes[state.step]}</T> : null}
        </View>
      ) : null}
      {!searches ? (
        <Button
          label="Open in Maps"
          kind="secondary"
          onPress={() => open(mapsSearch(places.platform.system, query))}
        />
      ) : state.step === 'idle' || state.step === 'ask' ? (
        <Button label="Look around me" kind="secondary" onPress={look} />
      ) : state.step === 'denied' ? (
        <>
          <Button
            label="Open settings"
            kind="secondary"
            onPress={() => void Linking.openSettings()}
          />
          <Button label="Try again" kind="ghost" onPress={look} />
        </>
      ) : state.step === 'failed' || state.step === 'nothing' ? (
        <Button label="Try again" kind="secondary" onPress={look} />
      ) : null}
      {shown.map((place, index) => {
        const about = [distanceLabel(place.meters), place.address].filter(Boolean).join(' · ');
        return (
          <View key={index}>
            {index ? <Line /> : null}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`${place.name}, ${about}`}
              accessibilityHint="Opens directions"
              onPress={() => (mapApp ? route(mapApp, place) : setGoing(place))}
              style={({ pressed }) => [styles.row, pressed && { opacity: 0.75 }]}
            >
              <T kind="item">{place.name}</T>
              <T kind="small">{about}</T>
            </Pressable>
          </View>
        );
      })}
      {found.length > shown.length ? (
        <Button label="Show more" kind="ghost" onPress={() => setAll(true)} />
      ) : null}
      {found.length ? (
        <>
          <Button
            label={`Ask ${agent} about these`}
            kind="ghost"
            onPress={() => void say(roomId, aboutThese(shown))}
          />
          <T kind="small" style={styles.note}>
            Sends the names and addresses, not where you are.
          </T>
        </>
      ) : null}
      {going ? (
        <MapSheet
          onClose={() => setGoing(undefined)}
          onPick={(app) => {
            void places.setMapApp(app);
            route(app, going);
          }}
        />
      ) : null}
    </Card>
  );
}

const styles = StyleSheet.create({
  row: { minHeight: target, justifyContent: 'center', paddingVertical: 8 },
  note: { textAlign: 'center', color: colors.dim },
});
