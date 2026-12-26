import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { AppState, Image, Pressable } from 'react-native';
import { ViewerClient } from '../../../../packages/cloud-computer/protocol';
import { createLiveView, type Connect } from '../logic/live';
import { useComputers, useServices } from '../services/context';
import { Button, Empty, Notice } from '../ui/controls';
import { RemoteHands } from '../ui/remote-hands';
import { Screen } from '../ui/screen';
import { T } from '../ui/text';
import { useMayWatch } from '../ui/use-may-watch';

const viewer: Connect = (url, token, events, requests) =>
  new ViewerClient(url, token, events, requests);
/** Pixels asked for. Smaller pictures cost less on the way. */
const width = 960;

/** The cloud computer, live. It is shown only to a phone a computer allowed. */
export default function Computer() {
  const { account, cloudRequests } = useServices();
  const may = useMayWatch();
  const here = useComputers().all === 'on';
  const [live] = useState(() =>
    createLiveView({ computer: account.computer, connect: viewer, requests: cloudRequests }),
  );
  const state = useSyncExternalStore(live.subscribe, () => live.state);
  const size = useRef({ width: 1, height: 1 });

  // Also when the phone locks or the app goes behind another one.
  useEffect(() => {
    const left = AppState.addEventListener('change', (next) => {
      if (next !== 'active') live.close();
    });
    return () => {
      left.remove();
      live.close();
    };
  }, [live]);
  useEffect(() => {
    if (may === false) live.close();
  }, [may, live]);

  const { phase, mine, held, picture, ask, note } = state;
  return (
    <Screen back title="Cloud computer">
      {may === false ? (
        <Empty
          art="calm"
          title="Not turned on"
          text="On your computer, open Settings, Account and sync, and turn on Cloud computer next to this phone."
        />
      ) : phase !== 'on' ? (
        <>
          {here ? (
            <T kind="note">
              Your computer is on, so an agent can do this there without using hours.
            </T>
          ) : null}
          <T kind="note">
            Watching starts the computer, which counts toward your hours this month.
          </T>
          <Button
            label={phase === 'opening' ? 'Starting' : 'Watch'}
            disabled={phase === 'opening' || !may}
            onPress={() => void live.open(width)}
          />
        </>
      ) : (
        <>
          <T kind="note" accessibilityLiveRegion="polite">
            {mine
              ? 'You are in control. Agents wait, and do not see what you type into web pages.'
              : held
                ? 'Somebody else is in control.'
                : 'You are watching.'}
          </T>
          <Pressable
            accessibilityRole="imagebutton"
            accessibilityLabel="Screen of the cloud computer"
            accessibilityHint={mine ? 'Touch to click there' : undefined}
            onLayout={({ nativeEvent }) => (size.current = nativeEvent.layout)}
            onPress={({ nativeEvent }) => {
              live.touched();
              if (mine)
                live.tap(
                  nativeEvent.locationX / size.current.width,
                  nativeEvent.locationY / size.current.height,
                );
            }}
            style={{
              width: '100%',
              aspectRatio: picture ? picture.width / picture.height : 16 / 10,
              borderRadius: 12,
              overflow: 'hidden',
            }}
          >
            {picture ? (
              <Image
                source={{ uri: picture.uri }}
                style={{ width: '100%', height: '100%' }}
                fadeDuration={0}
              />
            ) : (
              <T kind="note">Waiting for the first picture.</T>
            )}
          </Pressable>
          <RemoteHands ask={ask} mine={mine} hands={live} />
          <Button
            label={mine ? 'Give back' : 'Take over'}
            disabled={held && !mine}
            onPress={() => (mine ? live.give() : live.take())}
          />
          <Button label="Stop watching" kind="secondary" onPress={() => live.close()} />
          <Button label="Turn off the computer" kind="ghost" onPress={() => void live.turnOff()} />
        </>
      )}
      <Notice text={note} />
    </Screen>
  );
}
