import { useCameraPermissions } from 'expo-camera';
import { useState } from 'react';
import { Pressable, StyleSheet, View, type GestureResponderEvent } from 'react-native';
import type { IconName } from '../../../../packages/design-system/icons';
import { cloudWork } from '../../../../packages/sync/plan.js';
import { useCloud, useServices } from '../services/context';
import { Button, Field, Line, Notice, Round, Row, SwitchRow } from './controls';
import { Icon } from './icon';
import { KnowMore } from './know-more';
import { Scanner } from './scanner';
import { fromPress, type Origin } from './origin';
import { Sheet, useSheet } from './sheet';
import { SignIn } from './sign-in';
import { T } from './text';
import { colors, fonts } from './theme';
import { useNow } from './use-now';
import { useRun } from './use-run';

/** Scan the sync code, or type it. */
export function EnterCode({
  run,
  fail,
}: {
  run: (action: () => Promise<unknown>) => Promise<void>;
  fail: (message: string) => void;
}) {
  const services = useServices();
  const [code, setCode] = useState('');
  const [scanning, setScanning] = useState(false);
  const [, allowCamera] = useCameraPermissions();
  return (
    <>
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
            fail('The camera did not start. Type the code instead.');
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
    </>
  );
}

/** Everything about the account, in the state the sync is in. */
export function SyncPanel() {
  const services = useServices();
  const cloud = useCloud();
  const now = useNow();
  const [shown, setShown] = useState('');
  const [erasing, setErasing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [origin, setOrigin] = useState<Origin>();
  const code = useSheet(() => setShown(''));
  const erase = useSheet(() => setErasing(false));
  const remove = useSheet(() => setDeleting(false));
  const { error, setError, run } = useRun();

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
          hint="Optional. Conversations, tasks, calendar, agents, automations, profile and what Maxelle knows are encrypted before they leave a device."
        />
        <SignIn run={run} onProvider={(provider) => void run(() => services.cloud.act(provider))} />
        {problem}
      </>
    );
  if (cloud.state === 'signing-in') return <Row title="Finish signing in in your browser" />;

  const minutes = cloud.last ? Math.floor((now.getTime() - Date.parse(cloud.last)) / 60_000) : 0;
  const on = cloud.state === 'on';
  const about = !on
    ? 'Waiting for your sync code'
    : cloud.syncing
      ? 'Syncing…'
      : !cloud.last
        ? 'Not synced yet'
        : minutes < 1
          ? 'Synced a moment ago'
          : `Synced ${minutes} min ago`;
  const label = cloud.label || 'Signed in';
  return (
    <>
      <View style={styles.person}>
        <View style={styles.letter} aria-hidden>
          <T kind="heading" maxFontSizeMultiplier={1.2}>
            {label[0]?.toUpperCase()}
          </T>
        </View>
        <View style={{ flex: 1 }}>
          <T
            kind="item"
            numberOfLines={1}
            ellipsizeMode="middle"
            adjustsFontSizeToFit
            minimumFontScale={0.8}
          >
            {label}
          </T>
          <T kind="small" accessibilityLiveRegion="polite">
            {about}
          </T>
        </View>
        {on ? (
          <Round
            icon="reload"
            label="Sync now"
            disabled={cloud.syncing}
            onPress={() => void run(services.cloud.now)}
          />
        ) : null}
      </View>
      {problem}
      {on ? (
        <>
          <Line />
          <SwitchRow
            title="Sync API keys"
            hint="Your OpenAI, Gemini and Anthropic keys reach your other devices, encrypted with your sync code."
            value={cloud.keys}
            onChange={(value) => void run(() => services.cloud.act(value ? 'keys-on' : 'keys-off'))}
          />
          {cloud.work && cloud.plan !== 'basic' ? (
            <>
              <Line />
              <SwitchRow
                title={cloudWork.title}
                hint={cloudWork.short}
                value={cloud.work.on}
                onChange={(value) =>
                  void run(() => services.cloud.act(value ? 'work-on' : 'work-off'))
                }
              >
                <KnowMore about="Work in the cloud" icon="cloud" points={cloudWork.points} />
              </SwitchRow>
            </>
          ) : null}
          <Line />
          <Action
            icon="key"
            title="Show sync code"
            hint="A new device asks for it. We never see it."
            onPress={(event) =>
              fromPress(event, (from) => {
                setOrigin(from);
                void run(async () => setShown(await services.account.reveal()));
              })
            }
          />
        </>
      ) : (
        <>
          <T kind="note">
            On your computer, open Settings, Account and sync, and choose Show code. It is never
            sent to us.
          </T>
          <EnterCode run={run} fail={setError} />
        </>
      )}
      <Line />
      <Action
        icon="open"
        title="Sign out"
        hint="Your data stays on this phone."
        onPress={() => void run(() => services.cloud.act('leave'))}
      />
      <Line />
      <Action
        icon="close"
        title="Delete the synced copy"
        hint="Syncing stops on all your devices."
        onPress={(event) =>
          fromPress(event, (from) => {
            setOrigin(from);
            setErasing(true);
          })
        }
      />
      <Line />
      <Action
        icon="close"
        title="Delete account"
        hint="Your account and the synced copy, on all your devices."
        onPress={(event) =>
          fromPress(event, (from) => {
            setOrigin(from);
            setDeleting(true);
          })
        }
      />
      {shown ? (
        <Sheet ref={code.ref} origin={origin} onClose={() => setShown('')}>
          <T kind="heading" accessibilityRole="header">
            Your sync code
          </T>
          <T selectable style={styles.code}>
            {shown}
          </T>
          <T kind="note">
            Keep it in your password manager. Anyone with this code and your sign-in can read your
            data.
          </T>
          <Button label="Done" style={styles.last} onPress={code.close} />
        </Sheet>
      ) : null}
      {erasing ? (
        <Sheet ref={erase.ref} origin={origin} onClose={() => setErasing(false)}>
          <T kind="heading" accessibilityRole="header">
            Delete the synced copy?
          </T>
          <T kind="note">
            The encrypted copy is deleted from our servers and syncing stops on all your devices.
            What is on each device stays there. This cannot be undone.
          </T>
          <Button
            label="Delete the copy"
            style={styles.last}
            onPress={() => {
              setErasing(false);
              void run(() => services.cloud.act('erase'));
            }}
          />
          <Button label="Keep it" kind="secondary" onPress={erase.close} />
        </Sheet>
      ) : null}
      {deleting ? (
        <Sheet ref={remove.ref} origin={origin} onClose={() => setDeleting(false)}>
          <T kind="heading" accessibilityRole="header">
            Delete your account?
          </T>
          <T kind="note">
            Your account and the encrypted copy are deleted from our servers and you are signed out
            on every device. What is on each device stays there. This cannot be undone.
          </T>
          <Button
            label="Delete my account"
            style={styles.last}
            onPress={() => {
              setDeleting(false);
              void run(() => services.cloud.act('delete'));
            }}
          />
          <Button label="Keep it" kind="secondary" onPress={remove.close} />
        </Sheet>
      ) : null}
    </>
  );
}

/** One line to press, with what it does under its name. */
export function Action({
  icon,
  title,
  hint,
  onPress,
}: {
  icon: IconName;
  title: string;
  hint: string;
  onPress: (event: GestureResponderEvent) => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={title}
      accessibilityHint={hint}
      onPress={onPress}
      style={({ pressed }) => [styles.action, pressed && { opacity: 0.7 }]}
    >
      <View style={styles.tile}>
        <Icon name={icon} size={18} />
      </View>
      <View style={{ flex: 1 }}>
        <T kind="item">{title}</T>
        <T kind="small">{hint}</T>
      </View>
      <Icon name="right" size={16} color={colors.dim} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  person: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 52 },
  letter: {
    width: 46,
    height: 46,
    borderRadius: 23,
    borderWidth: 1,
    borderColor: colors.edge,
    backgroundColor: colors.raised,
    alignItems: 'center',
    justifyContent: 'center',
  },
  action: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 52 },
  tile: {
    width: 36,
    height: 36,
    borderRadius: 11,
    backgroundColor: colors.soft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  code: { fontFamily: fonts.strong, fontSize: 18, lineHeight: 28, marginVertical: 8 },
  last: { marginTop: 12 },
});
