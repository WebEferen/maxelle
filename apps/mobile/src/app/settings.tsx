import { useRouter } from 'expo-router';
import { usePhone, useServices, useWorkspace } from '../services/context';
import { Button, Card, Line, Notice, Row, SwitchRow } from '../ui/controls';
import { Model } from '../ui/model';
import { Screen } from '../ui/screen';
import { SyncPanel } from '../ui/sync-panel';
import { T } from '../ui/text';
import { useRun } from '../ui/use-run';

export default function Settings() {
  const services = useServices();
  const workspace = useWorkspace();
  const { keys, hideTitles } = usePhone();
  const { error, run } = useRun();
  const router = useRouter();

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
      <Button
        label="Show the introduction again"
        kind="ghost"
        onPress={() => router.push('/welcome')}
      />
    </Screen>
  );
}
