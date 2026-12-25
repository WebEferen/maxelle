import { recordPlace, type PlaceKind } from '@maxelle/core';
import { useState } from 'react';
import { directions, type MapApp, type Point } from '../logic/places';
import { useServices, useWorkspace } from '../services/context';
import { Button, Round } from './controls';
import { MapSheet } from './map-sheet';
import { usePlaces } from './use-places';

/** ` · Shop`, for the line under a title in the plan. */
export const atPlace = (
  workspace: Parameters<typeof recordPlace>[0],
  kind: PlaceKind,
  id: string,
) => {
  const name = recordPlace(workspace, kind, id)?.place.name;
  return name ? ` · ${name}` : '';
};

/** Opens a route in the person's map app. Nothing where this phone has no point. */
export function GoThere({
  kind,
  id,
  round = false,
  point: draft,
  name,
}: {
  kind: PlaceKind;
  id: string;
  /** An icon alone, for a row of a list. */
  round?: boolean;
  /** A point that is picked and not saved yet. */
  point?: Point | undefined;
  name?: string | undefined;
}) {
  const workspace = useWorkspace();
  const { places } = useServices();
  const { points, mapApp } = usePlaces();
  const [choosing, setChoosing] = useState(false);
  const place = recordPlace(workspace, kind, id)?.place;
  const point = draft ?? (place && points[place.id]);
  if (!point) return null;
  const open = (app: MapApp) => void places.platform.open(directions(app, point)).catch(() => {});
  const press = () => (mapApp ? open(mapApp) : setChoosing(true));
  const to = `Take me there, ${name ?? place?.name}`;
  return (
    <>
      {round ? (
        <Round icon="pin" label={to} plain onPress={press} />
      ) : (
        <Button label="Take me there" name={to} kind="secondary" onPress={press} />
      )}
      {choosing ? (
        <MapSheet
          onClose={() => setChoosing(false)}
          onPick={(app) => {
            void places.setMapApp(app);
            open(app);
          }}
        />
      ) : null}
    </>
  );
}
