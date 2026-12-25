import type { Place, Workspace } from '@maxelle/core';
import { placeNameLimit } from '@maxelle/core';
import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { mapApps, placeLimit } from '../logic/places';
import { useServices, useWorkspace } from '../services/context';
import { Button, Empty, Field, Line, Notice } from '../ui/controls';
import { Icon } from '../ui/icon';
import { MapSheet } from '../ui/map-sheet';
import { PlaceSheet } from '../ui/place-sheet';
import { Screen } from '../ui/screen';
import { Sheet, useSheet } from '../ui/sheet';
import { T } from '../ui/text';
import { colors } from '../ui/theme';
import { usePlaces } from '../ui/use-places';
import { useRun } from '../ui/use-run';

const count = (number: number, noun: string) =>
  number ? [`${number} ${noun}${number === 1 ? '' : 's'}`] : [];

/** What a place is used for, in one line. */
function uses(workspace: Workspace, place: Place): string {
  const links = (workspace.placeLinks ?? []).filter((link) => link.placeId === place.id);
  const reminds = links.filter((link) => link.remind).length;
  return (
    [
      ...count(links.filter((link) => link.kind === 'task').length, 'task'),
      ...count(links.filter((link) => link.kind === 'event').length, 'event'),
      ...count(reminds, 'reminder'),
    ].join(', ') || 'Not used'
  );
}

export default function Places() {
  const workspace = useWorkspace();
  const { places } = useServices();
  const { points, mapApp, waiting } = usePlaces();
  const [open, setOpen] = useState('');
  const [choosing, setChoosing] = useState(false);
  const [erasing, setErasing] = useState(false);
  const { error, run } = useRun();
  const { system } = places.platform;
  const list = workspace.places ?? [];
  const chosen = list.find((place) => place.id === open);

  return (
    <Screen back title="What this phone notices">
      <T kind="note">
        The places you named, and nothing about where you go. Exact points stay on this phone. Names
        sync with your tasks and events.
      </T>
      {system === 'android' ? (
        <T kind="small">Android cannot remind you at a place yet. Directions work.</T>
      ) : null}
      {waiting ? (
        <T kind="small">
          {`Your phone watches ${placeLimit} reminders at places at once. ${waiting} more wait for their turn, the soonest first.`}
        </T>
      ) : null}
      {list.length ? (
        <View>
          {list.map((place, index) => {
            const hint =
              uses(workspace, place) +
              (points[place.id] || system === 'web' ? '' : ' · Not set on this phone');
            return (
              <View key={place.id}>
                {index ? <Line /> : null}
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`${place.name}, ${hint}`}
                  onPress={() => setOpen(place.id)}
                  style={styles.row}
                >
                  <Icon name="pin" />
                  <View style={{ flex: 1 }}>
                    <T kind="item">{place.name}</T>
                    <T kind="small">{hint}</T>
                  </View>
                  <Icon name="right" size={16} color={colors.dim} />
                </Pressable>
              </View>
            );
          })}
        </View>
      ) : (
        <Empty title="No places yet" text="Add one from a task or an event, under Where." />
      )}
      {system === 'web' ? null : (
        <Button
          label={mapApp ? `Map app: ${mapApps[mapApp]}` : 'Choose a map app'}
          kind="secondary"
          onPress={() => setChoosing(true)}
        />
      )}
      <Notice text={error} />
      {list.length ? (
        <Button label="Delete all of it" kind="ghost" onPress={() => setErasing(true)} />
      ) : null}
      {chosen ? <Details key={chosen.id} place={chosen} onClose={() => setOpen('')} /> : null}
      {choosing ? (
        <MapSheet
          onClose={() => setChoosing(false)}
          onPick={(app) => void run(() => places.setMapApp(app))}
        />
      ) : null}
      {erasing ? (
        <Confirm
          title="Delete all of it?"
          text="Every place, its point on this phone and its reminders. The places go from your other devices too. Tasks and events stay."
          action="Yes, delete all"
          onAction={() => void run(places.eraseAll)}
          onClose={() => setErasing(false)}
        />
      ) : null}
    </Screen>
  );
}

function Confirm({
  title,
  text,
  action,
  onAction,
  onClose,
}: {
  title: string;
  text: string;
  action: string;
  onAction(): void;
  onClose(): void;
}) {
  const { ref, close } = useSheet(onClose);
  return (
    <Sheet ref={ref} onClose={onClose}>
      <T kind="heading" accessibilityRole="header">
        {title}
      </T>
      <T kind="note">{text}</T>
      <Button
        label={action}
        onPress={() => {
          onAction();
          close();
        }}
      />
      <Button label="Keep it" kind="secondary" onPress={close} />
    </Sheet>
  );
}

function Details({ place, onClose }: { place: Place; onClose(): void }) {
  const { places } = useServices();
  const { ref, close } = useSheet(onClose);
  const { error, run } = useRun();
  const [name, setName] = useState(place.name);
  const [page, setPage] = useState<'about' | 'point' | 'delete'>('about');

  if (page === 'point')
    return (
      <PlaceSheet
        name={place.name}
        onClose={() => setPage('about')}
        onDone={(_, point) => point && void run(() => places.setPoint(place.id, point))}
      />
    );
  if (page === 'delete')
    return (
      <Confirm
        title={`Delete ${place.name}?`}
        text="Its point and reminders go with it. Tasks and events stay."
        action="Delete place"
        onAction={() => {
          void places.remove(place.id);
          onClose();
        }}
        onClose={() => setPage('about')}
      />
    );
  return (
    <Sheet ref={ref} onClose={onClose}>
      <T kind="heading" accessibilityRole="header">
        {place.name}
      </T>
      <Field label="Name" value={name} onChangeText={setName} maxLength={placeNameLimit} />
      <Button
        label="Rename"
        kind="secondary"
        disabled={!name.trim() || name === place.name}
        onPress={() => void run(() => places.rename(place.id, name))}
      />
      {places.platform.system === 'web' ? null : (
        <Button label="Set where it is" kind="secondary" onPress={() => setPage('point')} />
      )}
      <Notice text={error} />
      <Button label="Delete place" kind="ghost" onPress={() => setPage('delete')} />
      <Button label="Close" kind="ghost" onPress={close} />
    </Sheet>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 48, paddingVertical: 8 },
});
