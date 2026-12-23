import { useState } from 'react';
import { View } from 'react-native';
import { usePhone, useServices, useWorkspace } from '../services/context';
import { isProvider, providers, type ProviderId } from '../logic/provider';
import { Button, Card, Field, Notice, Row } from './controls';
import { T } from './text';

export function Model() {
  const services = useServices();
  const { settings } = useWorkspace();
  const { keys } = usePhone();
  const [provider, setProvider] = useState<ProviderId>(
    isProvider(settings.provider) ? settings.provider : 'anthropic',
  );
  const [key, setKey] = useState('');
  const [model, setModel] = useState('');
  const [error, setError] = useState('');
  const saved = keys.includes(provider);
  const { label, keyHint, defaultModel } = providers[provider];
  const current = settings.provider === provider ? settings.model : defaultModel;

  const run = async (action: () => Promise<unknown>) => {
    setError('');
    try {
      await action();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'That did not work.');
    }
  };

  return (
    <Card>
      <View style={{ flexDirection: 'row', gap: 8 }} accessibilityRole="radiogroup">
        {(Object.keys(providers) as ProviderId[]).map((id) => (
          <Button
            key={id}
            label={providers[id].label}
            kind={id === provider ? 'primary' : 'secondary'}
            hint={id === provider ? 'Selected' : undefined}
            style={{ flex: 1 }}
            onPress={() => {
              setProvider(id);
              setKey('');
              setModel('');
              setError('');
              if (keys.includes(id)) void run(() => services.useProvider(id));
            }}
          />
        ))}
      </View>
      {saved ? (
        <>
          <Row title="A key is saved" hint="It is never shown again.">
            <Button
              label="Remove key"
              kind="ghost"
              onPress={() => void run(() => services.removeKey(provider))}
            />
          </Row>
          <Field
            label="Model"
            value={model || current}
            onChangeText={setModel}
            autoCapitalize="none"
            autoCorrect={false}
            onEndEditing={() => void run(() => services.useProvider(provider, model))}
          />
        </>
      ) : (
        <>
          <Field
            label={label + ' API key'}
            placeholder={keyHint}
            value={key}
            onChangeText={setKey}
            secureTextEntry
            autoCapitalize="none"
            autoCorrect={false}
            autoComplete="off"
          />
          <T kind="small">
            When you write to an agent, this phone sends your message, the recent messages of that
            conversation, the instructions of the agent and your profile to {label}. {label} bills
            your key.
          </T>
          <Button
            label={`Save and allow sending to ${label}`}
            disabled={!key.trim()}
            onPress={() => void run(() => services.saveKey(provider, key).then(() => setKey('')))}
          />
        </>
      )}
      <Notice text={error} />
    </Card>
  );
}
