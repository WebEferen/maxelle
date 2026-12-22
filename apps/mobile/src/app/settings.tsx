import { useState } from 'react';
import { View } from 'react-native';
import { usePhone, useServices, useWorkspace } from '../services/context';
import { isProvider, providers, type ProviderId } from '../logic/provider';
import { Button, Card, Field, Line, Notice, Row, SwitchRow } from '../ui/controls';
import { Screen } from '../ui/screen';
import { SyncPanel } from '../ui/sync-panel';
import { T } from '../ui/text';

export default function Settings() {
  const services = useServices();
  const workspace = useWorkspace();
  const { keys, hideTitles } = usePhone();
  const [error, setError] = useState('');

  const run = async (action: () => Promise<unknown>) => {
    setError('');
    try {
      await action();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'That did not work.');
    }
  };

  return (
    <Screen back title="Settings">
      <T kind="label" accessibilityRole="header">
        Model
      </T>
      <Model />
      <T kind="label" accessibilityRole="header">
        Account and sync
      </T>
      <Card>
        <SyncPanel />
      </Card>
      <T kind="label" accessibilityRole="header">
        Notifications
      </T>
      <Card>
        {services.remindersAvailable ? (
          <>
            <SwitchRow
              title="Reminders"
              hint="They arrive even when your computer is off"
              value={workspace.settings.notifications}
              onChange={(on) => void run(() => services.setReminders(on))}
            />
            <Line />
            <SwitchRow
              title="Hide titles in reminders"
              hint={
                hideTitles
                  ? 'Reminders say only that something is due'
                  : 'Titles show on the lock screen'
              }
              value={hideTitles}
              onChange={(on) => void run(() => services.setHideTitles(on))}
            />
          </>
        ) : (
          <Row title="Reminders work in the phone app" hint="This preview cannot show them." />
        )}
      </Card>
      <Notice text={error} />
      <T kind="small">
        {keys.length ? 'Keys are in the key store of this phone. ' : ''}
        {services.encrypted()
          ? 'Your data on this phone is encrypted.'
          : 'This preview build does not encrypt its own database.'}
      </T>
    </Screen>
  );
}

function Model() {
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
          <Row title="A key is saved" hint="It is never synced and never shown again.">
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
