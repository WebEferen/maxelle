import { useCameraPermissions } from 'expo-camera';
import { useState } from 'react';
import { useCloud, useServices } from '../services/context';
import { Button, Field, Line, Notice, Row } from './controls';
import { Scanner } from './scanner';
import { T } from './text';
import { fonts } from './theme';
import { useNow } from './use-now';

/** Everything about the account, in the state the sync is in. */
export function SyncPanel() {
  const services = useServices();
  const cloud = useCloud();
  const now = useNow();
  const [code, setCode] = useState('');
  const [shown, setShown] = useState('');
  const [erasing, setErasing] = useState(false);
  const [error, setError] = useState('');
  const [scanning, setScanning] = useState(false);
  const [, allowCamera] = useCameraPermissions();

  const run = async (action: () => Promise<unknown>) => {
    setError('');
    try {
      await action();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'That did not work.');
    }
  };

  if (!services.syncAvailable)
    return (
      <>
        <Row
          title="Syncing is not available on the phone yet"
          hint="What you add here stays on this phone."
        />
        <Button label="Sign in" disabled onPress={() => {}} />
      </>
    );

  const problem = <Notice text={error || cloud.error} />;
  if (cloud.state === 'off')
    return (
      <>
        <Row
          title="Use Maxelle on more than one device"
          hint="Optional. Conversations, tasks, calendar, agents and profile are encrypted on this phone before they leave."
        />
        <Button label="Sign in" onPress={() => void run(() => services.cloud.act('sign-in'))} />
        {problem}
      </>
    );
  if (cloud.state === 'signing-in') return <Row title="Finish signing in in your browser" />;

  const erase = erasing ? (
    <>
      <T kind="note">
        The encrypted copy is deleted from our servers and syncing stops on all your devices. What
        is on each device stays there. This cannot be undone.
      </T>
      <Button label="Keep it" kind="secondary" onPress={() => setErasing(false)} />
      <Button
        label="Delete the copy"
        onPress={() => void run(() => services.cloud.act('erase')).then(() => setErasing(false))}
      />
    </>
  ) : (
    <Button label="Delete the synced copy" kind="ghost" onPress={() => setErasing(true)} />
  );
  const leave = (
    <Button
      label="Sign out"
      kind="ghost"
      onPress={() => {
        setShown('');
        void run(() => services.cloud.act('leave'));
      }}
    />
  );

  if (cloud.state === 'code')
    return (
      <>
        <Row
          title="Enter your sync code"
          hint="On your computer, open Settings, Account and sync, and choose Show code. It is never sent to us."
        />
        <Button
          label="Scan the code"
          onPress={() =>
            void run(async () => {
              if (!(await allowCamera()).granted)
                throw new Error(
                  'Maxelle may not use the camera. Allow it in the settings of your phone, or type the code.',
                );
              setScanning(true);
            })
          }
        />
        {scanning ? (
          <Scanner
            onClose={() => setScanning(false)}
            onError={() => {
              setScanning(false);
              setError('The camera did not start. Type the code instead.');
            }}
            onCode={(scanned) => {
              setScanning(false);
              void run(() => services.cloud.enter(scanned));
            }}
          />
        ) : null}
        <Field
          label="Sync code"
          value={code}
          onChangeText={setCode}
          autoCapitalize="characters"
          autoCorrect={false}
          autoComplete="off"
          maxLength={60}
          style={{ fontFamily: fonts.body }}
        />
        <Button
          label="Continue"
          kind="secondary"
          disabled={!code.trim()}
          onPress={() => void run(() => services.cloud.enter(code).then(() => setCode('')))}
        />
        {problem}
        {leave}
        {erase}
      </>
    );

  const minutes = cloud.last ? Math.floor((now.getTime() - Date.parse(cloud.last)) / 60_000) : 0;
  return (
    <>
      <Row
        title={cloud.label || 'Signed in'}
        hint={
          cloud.syncing
            ? 'Syncing…'
            : !cloud.last
              ? 'Not synced yet.'
              : minutes < 1
                ? 'Synced a moment ago.'
                : `Synced ${minutes} min ago.`
        }
      >
        <Button
          label="Sync now"
          kind="secondary"
          disabled={cloud.syncing}
          onPress={() => void run(services.cloud.now)}
        />
      </Row>
      <Line />
      <Row title="Sync code" hint="A new device asks for it. We never see it.">
        <Button
          label={shown ? 'Hide code' : 'Show code'}
          kind="secondary"
          onPress={() =>
            shown ? setShown('') : void run(async () => setShown(await services.account.reveal()))
          }
        />
      </Row>
      {shown ? (
        <>
          <T selectable style={{ fontFamily: fonts.strong }}>
            {shown}
          </T>
          <T kind="small">
            Keep it in your password manager. Anyone with this code and your sign-in can read your
            data.
          </T>
        </>
      ) : null}
      {problem}
      {leave}
      {erase}
    </>
  );
}
