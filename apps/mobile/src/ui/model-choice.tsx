import { useState } from 'react';
import { View } from 'react-native';
import { planQuota, providers, type ProviderId } from '../logic/provider';
import { Button, Field } from './controls';
import { T } from './text';

export function ModelChoice({
  current,
  saved,
  onPlan,
  onChoose,
  onAddKey,
}: {
  current: { provider: string; model: string };
  /** Providers that can answer. */
  saved: readonly ProviderId[];
  /** Set when the plan can answer. */
  onPlan?: (() => void) | undefined;
  onChoose: (provider: ProviderId, model?: string) => void;
  onAddKey: () => void;
}) {
  const [model, setModel] = useState('');
  if (!saved.length && !onPlan)
    return (
      <>
        <T kind="note">No model can answer on this phone until a key is saved.</T>
        <Button label="Add a key in Settings" kind="secondary" onPress={onAddKey} />
      </>
    );
  const chosen = saved.find((id) => id === current.provider);
  return (
    <>
      <View accessibilityRole="radiogroup" style={{ gap: 8 }}>
        {onPlan ? (
          <Button
            label="Use plan quota"
            kind={current.provider === planQuota.id ? 'primary' : 'secondary'}
            hint={current.provider === planQuota.id ? 'Selected' : undefined}
            onPress={onPlan}
          />
        ) : null}
        {saved.map((id) => (
          <Button
            key={id}
            label={providers[id].label}
            kind={id === chosen ? 'primary' : 'secondary'}
            hint={id === chosen ? 'Selected' : undefined}
            onPress={() => {
              setModel('');
              onChoose(id);
            }}
          />
        ))}
      </View>
      {chosen ? (
        <Field
          label="Model name"
          value={model || current.model}
          onChangeText={setModel}
          autoCapitalize="none"
          autoCorrect={false}
          onEndEditing={() => model.trim() && onChoose(chosen, model.trim())}
        />
      ) : null}
    </>
  );
}
