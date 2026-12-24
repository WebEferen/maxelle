import { setProfile } from '@maxelle/core';
import { useEffect, useRef, useState, type ComponentRef, type ReactNode } from 'react';
import {
  AccessibilityInfo,
  ActivityIndicator,
  Pressable,
  StyleSheet,
  useWindowDimensions,
  View,
  type Text,
} from 'react-native';
import type { Provider } from '../../../../packages/sync/auth';
import { planNames, premium, type Plan } from '../../../../packages/sync/plan';
import type { Works } from '../logic/onboarding';
import { useCloud, useServices, useWorkspace } from '../services/context';
import { Button, Field, Notice } from './controls';
import { DotArt } from './dot-art';
import { PixelPortrait } from './pixel-portrait';
import { PlanBadge, PremiumSheet, usePlan } from './plan';
import { SignIn } from './sign-in';
import { EnterCode } from './sync-panel';
import { T } from './text';
import { colors } from './theme';
import { useRun } from './use-run';

/** A screen reader starts each step at its title. */
function Title({ children }: { children: string }) {
  const title = useRef<ComponentRef<typeof Text>>(null);
  useEffect(() => {
    if (title.current) AccessibilityInfo.sendAccessibilityEvent?.(title.current, 'focus');
  }, [children]);
  return (
    <T kind="title" ref={title} style={{ textAlign: 'center' }}>
      {children}
    </T>
  );
}

/** One question: its drawing, title and fields centred together, the answers at the bottom. */
export function Step({
  art,
  title,
  lead,
  children,
  actions,
}: {
  art?: ReactNode;
  title: string;
  lead?: string;
  children?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <>
      <View style={{ flexGrow: 1, justifyContent: 'center', gap: 14 }}>
        {art}
        <Title>{title}</Title>
        {lead ? <T style={{ textAlign: 'center', color: colors.inkSoft }}>{lead}</T> : null}
        {children}
      </View>
      {actions ? <View style={{ gap: 8 }}>{actions}</View> : null}
    </>
  );
}

export function Welcome({ onDone }: { onDone: () => void }) {
  return (
    <Step
      art={<PixelPortrait size={260} />}
      title="Meet Maxelle"
      lead="She leads your own team of AI assistants, and helps you plan your day and get things done."
      actions={<Button label="Get started" onPress={onDone} />}
    />
  );
}

export function AccountStep({ onDone }: { onDone: () => void }) {
  const services = useServices();
  const cloud = useCloud();
  const { error, setError, run } = useRun();
  const [busy, setBusy] = useState(false);
  const [cancelled, setCancelled] = useState(false);
  // Signing in here goes on by itself. Coming back to a finished sign-in does not.
  const arrived = useRef(cloud.state === 'on' && !!cloud.last);
  const synced = cloud.state === 'on' && !!cloud.last && !cloud.error;
  useEffect(() => {
    if (synced && !arrived.current) onDone();
  }, [synced]);

  const signIn = async (provider: Provider) => {
    setBusy(true);
    setCancelled(false);
    await run(async () => {
      await services.cloud.act(provider);
      const after = services.cloud.snapshot();
      setCancelled(after.state === 'off' && !after.error);
    });
    setBusy(false);
  };
  const skip = <Button label="Use only this phone" kind="ghost" onPress={onDone} />;
  const failure = error || cloud.error;

  if (!services.syncAvailable)
    return (
      <Step
        art={<DotArt drawing="link" />}
        title="Your account"
        lead="Signing in is not available on the phone yet. What you add here stays on this phone."
        actions={<Button label="Use only this phone" onPress={onDone} />}
      />
    );
  if (cloud.state === 'code')
    return (
      <Step
        art={<DotArt drawing="code" />}
        title="Enter your sync code"
        lead="On your computer, open Settings, Account and sync, and choose Show code. It is never sent to us."
        actions={skip}
      >
        <EnterCode run={run} fail={setError} />
        <Notice text={failure} />
      </Step>
    );
  if (cloud.state === 'on')
    return (
      <Step
        art={<DotArt drawing="link" />}
        title="You are signed in"
        lead={
          synced
            ? 'Your conversations, tasks and calendar sync with your other devices.'
            : 'Getting your things from your account…'
        }
        actions={
          synced ? (
            <Button label="Continue" onPress={onDone} />
          ) : (
            <>
              {cloud.error ? (
                <Button label="Try again" onPress={() => void run(services.cloud.now)} />
              ) : null}
              <Button label="Continue without waiting" kind="ghost" onPress={onDone} />
            </>
          )
        }
      >
        {!synced && !cloud.error ? (
          <ActivityIndicator color={colors.ink} accessibilityLabel="Syncing" />
        ) : null}
        <Notice text={failure} />
      </Step>
    );
  return (
    <Step
      art={<DotArt drawing="link" />}
      title="Sign in"
      lead="Have your conversations, tasks and calendar on all your devices. They are encrypted on this phone before they leave."
      actions={skip}
    >
      <SignIn
        disabled={busy || cloud.state === 'signing-in'}
        onProvider={(provider) => void signIn(provider)}
        run={run}
      />
      {cloud.state === 'signing-in' ? (
        <T kind="note" style={{ textAlign: 'center' }}>
          Finish signing in in your browser.
        </T>
      ) : null}
      <Notice
        text={
          failure ||
          (cancelled ? 'Signing in was cancelled. Try again, or use only this phone.' : '')
        }
      />
    </Step>
  );
}

export function NameStep({
  value,
  onChange,
  onDone,
}: {
  value: string;
  onChange: (value: string) => void;
  onDone: () => void;
}) {
  const { store } = useServices();
  const { error, run } = useRun();
  const save = () => {
    if (value.trim())
      void run(async () => {
        await store.update((workspace) => setProfile(workspace, { name: value }));
        onDone();
      });
  };
  return (
    <Step
      art={<PixelPortrait size={140} />}
      title="What is your name?"
      lead="This is how your team will address you."
      actions={<Button label="Continue" disabled={!value.trim()} onPress={save} />}
    >
      <Field
        label="Name"
        value={value}
        onChangeText={onChange}
        onSubmitEditing={save}
        returnKeyType="next"
        autoComplete="given-name"
        maxLength={80}
      />
      <Notice text={error} />
    </Step>
  );
}

export function AboutStep({
  value,
  onChange,
  onDone,
}: {
  value: string;
  onChange: (value: string) => void;
  onDone: () => void;
}) {
  const { store } = useServices();
  const { error, run } = useRun();
  return (
    <Step
      art={<PixelPortrait size={140} />}
      title="What do you do?"
      lead="Your team reads this, so it can help with what matters to you."
      actions={
        <>
          <Button
            label="Continue"
            disabled={!value.trim()}
            onPress={() =>
              void run(async () => {
                await store.update((workspace) => setProfile(workspace, { about: value.trim() }));
                onDone();
              })
            }
          />
          <Button label="Skip" kind="ghost" onPress={onDone} />
        </>
      }
    >
      <Field
        label="About you"
        placeholder="For example, I design apps and I am launching a beta"
        value={value}
        onChangeText={onChange}
        multiline
        maxLength={4000}
      />
      <Notice text={error} />
    </Step>
  );
}

export function HowStep({ onDone }: { onDone: () => void }) {
  return (
    <Step
      art={<DotArt drawing="link" />}
      title="How Maxelle thinks"
      lead="When your computer is on, your agents answer through it, with the model you use there. When it is off, they can work on a cloud computer, or on this phone with your own key."
      actions={<Button label="Continue" onPress={onDone} />}
    />
  );
}

export function WhereStep({ onDone }: { onDone: () => void }) {
  const services = useServices();
  const plan = usePlan();
  const [choice, setChoice] = useState<Works | 'cloud'>(() => services.phone.snapshot().works);
  const [offer, setOffer] = useState(false);
  const [looked, setLooked] = useState(false);
  const { error, run } = useRun();
  // With the three choices a shorter phone has no room for a drawing.
  const tall = useWindowDimensions().height >= 800;
  const owned = plan !== 'basic';
  return (
    <Step
      art={tall ? <DotArt drawing="orb" /> : null}
      title="Where agents work"
      actions={
        <Button
          label="Continue"
          onPress={() =>
            void run(async () => {
              await services.setWorks(choice === 'phone' ? 'phone' : 'computer');
              onDone();
            })
          }
        />
      }
    >
      <View accessibilityRole="radiogroup" style={{ gap: 8 }}>
        <Choice
          title="On my computer"
          plan="basic"
          text="Free. Chats are answered here at once, bigger work waits for your computer."
          chosen={choice === 'computer'}
          onPress={() => setChoice('computer')}
        />
        <Choice
          title="On their own cloud computer"
          plan="premium"
          text={
            owned
              ? 'Works while your computer is off.'
              : looked
                ? 'You can turn this on when Premium opens.'
                : `Works while your computer is off. ${premium.price}, not open yet.`
          }
          chosen={choice === 'cloud'}
          onPress={() => (owned ? setChoice('cloud') : setOffer(true))}
        />
        <Choice
          title="Only on this phone"
          plan="basic"
          text="With the plan quota, or with your own key from Settings."
          chosen={choice === 'phone'}
          onPress={() => setChoice('phone')}
        />
      </View>
      <Notice text={error} />
      {offer ? (
        <PremiumSheet
          onClose={() => {
            setOffer(false);
            setLooked(true);
            setChoice('computer');
          }}
        />
      ) : null}
    </Step>
  );
}

function Choice({
  title,
  plan,
  text,
  chosen,
  onPress,
}: {
  title: string;
  plan: Plan;
  text: string;
  chosen: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityState={{ checked: chosen }}
      accessibilityLabel={`${title}, ${planNames[plan]}. ${text}`}
      onPress={onPress}
      style={({ pressed }) => [
        styles.choice,
        chosen && styles.chosen,
        pressed && { opacity: 0.75 },
      ]}
    >
      <View style={[styles.radio, chosen && { borderColor: colors.ink }]}>
        {chosen ? <View style={styles.dot} /> : null}
      </View>
      <View style={{ flex: 1, gap: 4 }}>
        <T kind="item">{title}</T>
        <T kind="small">{text}</T>
        <PlanBadge plan={plan} />
      </View>
    </Pressable>
  );
}

export function NotifyStep({ onDone }: { onDone: () => void }) {
  const services = useServices();
  const { settings } = useWorkspace();
  const { error, run } = useRun();
  const on = settings.notifications;
  return (
    <Step
      art={<DotArt drawing="bell" />}
      title="Get reminders"
      lead="Maxelle can remind you of tasks and events on this phone, even when your computer is off."
      actions={
        !services.remindersAvailable || on ? (
          <Button label="Continue" onPress={onDone} />
        ) : (
          <>
            <Button
              label="Turn on reminders"
              onPress={() =>
                void run(async () => {
                  await services.setReminders(true);
                  onDone();
                })
              }
            />
            <Button label="Not now" kind="ghost" onPress={onDone} />
          </>
        )
      }
    >
      {on || !services.remindersAvailable ? (
        <T kind="note" style={{ textAlign: 'center' }}>
          {on
            ? 'Reminders are on.'
            : 'Reminders work in the phone app. This preview cannot show them.'}
        </T>
      ) : null}
      <Notice text={error} />
    </Step>
  );
}

const styles = StyleSheet.create({
  choice: {
    flexDirection: 'row',
    gap: 12,
    padding: 14,
    borderRadius: 20,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.soft,
  },
  chosen: { borderColor: colors.ink },
  radio: {
    width: 20,
    height: 20,
    marginTop: 1,
    borderRadius: 10,
    borderWidth: 2,
    borderColor: '#9a9a9a',
    alignItems: 'center',
    justifyContent: 'center',
  },
  dot: { width: 10, height: 10, borderRadius: 5, backgroundColor: colors.ink },
});
