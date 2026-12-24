import { Fragment, useState } from 'react';
import { useCloud, usePhone, useServices, useWorkspace } from '../services/context';
import { planQuota, providers, type ProviderId } from '../logic/provider';
import { Button, Card, Field, Line, Notice } from './controls';
import { fromPress, type Origin } from './origin';
import { Sheet, useSheet } from './sheet';
import { Action } from './sync-panel';
import { T } from './text';
import { useRun } from './use-run';

/** Who answers on this phone. Each provider opens its own panel. */
export function Model() {
  const { settings } = useWorkspace();
  const { keys } = usePhone();
  const services = useServices();
  const models = useCloud().billing?.models;
  const onPlan = settings.provider === planQuota.id;
  const [open, setOpen] = useState<{ id: ProviderId; origin?: Origin | undefined }>();
  return (
    <Card>
      {models || onPlan ? (
        <>
          <Action
            icon={onPlan && models ? 'check' : 'learn'}
            title={onPlan ? planQuota.label : 'Use plan quota'}
            hint={
              !models
                ? 'This account has no plan quota now'
                : onPlan
                  ? 'In use, no key needed'
                  : 'Included in your Maxelle plan, no key needed'
            }
            onPress={() => void services.usePlan()}
          />
          <Line />
        </>
      ) : null}
      {(Object.keys(providers) as ProviderId[]).map((id, index) => {
        const saved = keys.includes(id);
        const used = saved && settings.provider === id;
        return (
          <Fragment key={id}>
            {index ? <Line /> : null}
            <Action
              icon={used ? 'check' : 'key'}
              title={providers[id].label}
              hint={used ? `In use, ${settings.model}` : saved ? 'Key saved' : 'Add your API key'}
              onPress={(event) => fromPress(event, (origin) => setOpen({ id, origin }))}
            />
          </Fragment>
        );
      })}
      {open ? <Provider {...open} onClose={() => setOpen(undefined)} /> : null}
    </Card>
  );
}

function Provider({
  id,
  origin,
  onClose,
}: {
  id: ProviderId;
  origin?: Origin | undefined;
  onClose: () => void;
}) {
  const { ref, close } = useSheet(onClose);
  const services = useServices();
  const { settings } = useWorkspace();
  const saved = usePhone().keys.includes(id);
  const { label, keyHint, defaultModel } = providers[id];
  const used = settings.provider === id;
  const [key, setKey] = useState('');
  const [model, setModel] = useState(used ? settings.model : defaultModel);
  const { error, run } = useRun();
  return (
    <Sheet ref={ref} origin={origin} onClose={onClose}>
      <T kind="heading" accessibilityRole="header">
        {label}
      </T>
      {saved ? (
        <>
          <T kind="note">Your key is in the key store of this phone. It is never shown again.</T>
          <Field
            label="Model"
            value={model}
            onChangeText={setModel}
            autoCapitalize="none"
            autoCorrect={false}
          />
          <Button
            label={used ? 'Save' : `Use ${label}`}
            disabled={!model.trim() || (used && model.trim() === settings.model)}
            style={{ marginTop: 8 }}
            onPress={() => void run(() => services.useProvider(id, model.trim()).then(close))}
          />
          <Button
            label="Remove key"
            kind="ghost"
            onPress={() => void run(() => services.removeKey(id).then(close))}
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
            style={{ marginTop: 8 }}
            onPress={() => void run(() => services.saveKey(id, key).then(close))}
          />
        </>
      )}
      <Notice text={error} />
    </Sheet>
  );
}
