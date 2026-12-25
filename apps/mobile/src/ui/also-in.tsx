import type { GoesService, Workspace } from '@maxelle/core';
import { View } from 'react-native';
import { SwitchRow } from './controls';
import { T } from './text';

const names = { apple: 'Apple Calendar', google: 'Google Calendar' };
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
  values,
  onChange,
}: {
  workspace: Workspace;
  values: Record<GoesService, boolean>;
  onChange: (service: GoesService, value: boolean) => void;
}) {
  const computer = offered(workspace);
  const shown = (['apple', 'google'] as const).filter(computer.has);
  if (!shown.length) return null;
  return (
    <View style={{ gap: 8 }}>
      <T kind="item" accessibilityRole="header">
        Also in
      </T>
      {shown.map((service) => (
        <SwitchRow
          key={service}
          title={names[service]}
          hint="Your computer adds it when it is on."
          value={values[service]}
          onChange={(value) => onChange(service, value)}
        />
      ))}
    </View>
  );
}
