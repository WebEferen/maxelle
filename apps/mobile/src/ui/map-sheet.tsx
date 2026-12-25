import { mapApps, type MapApp } from '../logic/places';
import { useServices } from '../services/context';
import { MenuRow } from './menu-row';
import { Sheet, useSheet } from './sheet';
import { T } from './text';

export function MapSheet({ onClose, onPick }: { onClose(): void; onPick(app: MapApp): void }) {
  const { places } = useServices();
  const { ref, close } = useSheet(onClose);
  const offered = (Object.keys(mapApps) as MapApp[]).filter(
    (app) => app !== 'apple' || places.platform.system === 'ios',
  );
  return (
    <Sheet ref={ref} onClose={onClose}>
      <T kind="heading" accessibilityRole="header">
        Which map app do you use?
      </T>
      <T kind="small">It gets the destination. You can change this in What this phone notices.</T>
      {offered.map((app) => (
        <MenuRow
          key={app}
          icon="pin"
          title={mapApps[app]}
          onPress={() => {
            onPick(app);
            close();
          }}
        />
      ))}
    </Sheet>
  );
}
