import { useRouter } from 'expo-router';
import { useState } from 'react';
import { Platform, View } from 'react-native';
import { MonthTiles } from '../ui/month-tiles';
import { ApprovalPanel } from '../ui/approval-panel';
import { useMayWatch } from '../ui/use-may-watch';
import { useMeetingBot } from '../ui/use-meeting-bot';
import { usePhone, useServices, useWorkspace } from '../services/context';
import { Button, Card, Line, Notice, Row, SwitchRow } from '../ui/controls';
import { Model } from '../ui/model';
import { PermissionList } from '../ui/permission-list';
import { fromPress, type Origin } from '../ui/origin';
import { PlanBadge, PremiumSheet, usePlan } from '../ui/plan';
import { Screen } from '../ui/screen';
import { SyncPanel } from '../ui/sync-panel';
import { T } from '../ui/text';
import { UsageTiles } from '../ui/usage-tiles';
import { useNow } from '../ui/use-now';
import { useRun } from '../ui/use-run';

export default function Settings() {
  const services = useServices();
  const workspace = useWorkspace();
  const { keys, hideTitles, notifyAnswers, notifyWaiting, followWork } = usePhone();
  const { error, run } = useRun();
  const router = useRouter();
  const mayWatch = useMayWatch();
  const meetingBot = useMeetingBot();
  const plan = usePlan();
  const now = useNow();
  const [offer, setOffer] = useState<{ origin?: Origin | undefined }>();

  return (
    <Screen back title="Settings">
      <T kind="label" accessibilityRole="header">
        Account and sync
      </T>
      <Card>
        <SyncPanel />
      </Card>
      <T kind="label" accessibilityRole="header">
        Approve from this phone
      </T>
      <Card>
        <ApprovalPanel />
      </Card>
      {meetingBot ? (
        <Button label="Join a meeting" kind="secondary" onPress={() => router.push('/meeting')} />
      ) : null}
      {mayWatch ? (
        <Button label="Cloud computer" kind="secondary" onPress={() => router.push('/computer')} />
      ) : null}
      <Card>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
          <T kind="item" style={{ flex: 1 }}>
            Your plan
          </T>
          <View>
            <PlanBadge plan={plan} />
          </View>
        </View>
        {plan === 'basic' ? (
          <Button
            label="See Premium"
            kind="secondary"
            onPress={(event) => fromPress(event, (origin) => setOffer({ origin }))}
          />
        ) : null}
      </Card>
      {offer ? <PremiumSheet origin={offer.origin} onClose={() => setOffer(undefined)} /> : null}
      <MonthTiles />
      <UsageTiles workspace={workspace} now={now} />
      <T kind="label" accessibilityRole="header">
        Model on this phone
      </T>
      <Model />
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
              title="Answers"
              hint="When an agent has answered you"
              value={notifyAnswers}
              onChange={(on) => void run(() => services.setNotify({ notifyAnswers: on }))}
            />
            <Line />
            <SwitchRow
              title="Something waits for you"
              hint="A card or a question that needs your yes"
              value={notifyWaiting}
              onChange={(on) => void run(() => services.setNotify({ notifyWaiting: on }))}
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
      {services.glance.available ? (
        <>
          <T kind="label" accessibilityRole="header">
            Widgets and lock screen
          </T>
          <Card>
            <SwitchRow
              title="Show titles"
              hint="Also decides what reminders show"
              value={!hideTitles}
              onChange={(on) => void run(() => services.setHideTitles(!on))}
            />
            {services.glance.live ? (
              <>
                <Line />
                <SwitchRow
                  title="Follow work on the lock screen"
                  hint="Who is doing what while a team or a longer job runs"
                  value={followWork}
                  onChange={(on) => void run(() => services.setFollowWork(on))}
                />
              </>
            ) : null}
            <Line />
            <Row
              title="Add a widget"
              hint={
                Platform.OS === 'ios'
                  ? 'Hold an empty spot on your Home Screen, tap Edit, then Add Widget, and pick Maxelle. For the lock screen, hold it and tap Customize.'
                  : 'Hold an empty spot on your home screen, tap Widgets and pick Maxelle.'
              }
            />
          </Card>
        </>
      ) : null}
      <Notice text={error} />
      <T kind="label" accessibilityRole="header">
        Permissions
      </T>
      <Card>
        <PermissionList />
      </Card>
      <Button label="Your places" kind="secondary" onPress={() => router.push('/places')} />
      <T kind="small">
        {keys.length ? 'Keys are in the key store of this phone. ' : ''}
        {services.encrypted()
          ? 'Your data on this phone is encrypted.'
          : 'This preview build does not encrypt its own database.'}
      </T>
      <Button
        label="Show the introduction again"
        kind="ghost"
        onPress={() => router.push('/welcome')}
      />
    </Screen>
  );
}
