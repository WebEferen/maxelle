import { useRouter } from 'expo-router';
import { Stack } from 'expo-router/stack';
import { useEffect, useState } from 'react';
import { BackHandler, StyleSheet, View } from 'react-native';
import Animated, { FadeInLeft, FadeInRight } from 'react-native-reanimated';
import {
  finishIntro,
  introSteps,
  missingSteps,
  needsIntro,
  type IntroStep,
} from '../logic/onboarding';
import { useServices, useWorkspace } from '../services/context';
import { Button, Round } from '../ui/controls';
import { DotArt } from '../ui/dot-art';
import { useReducedMotion } from '../ui/frame';
import {
  AboutStep,
  AccountStep,
  HowStep,
  NameStep,
  PermissionsStep,
  Step,
  Welcome,
  WhereStep,
} from '../ui/intro-steps';
import { Screen } from '../ui/screen';
import { T } from '../ui/text';
import { colors } from '../ui/theme';

type Place = 'welcome' | IntroStep | 'done';

export default function Intro() {
  const { store } = useServices();
  const workspace = useWorkspace();
  const router = useRouter();
  const reduced = useReducedMotion();
  const [replay] = useState(() => !needsIntro(store.view.workspace));
  const [asked, setAsked] = useState<readonly IntroStep[]>(introSteps);
  const [at, setAt] = useState<{ place: Place; back: boolean }>({ place: 'welcome', back: false });
  const [name, setName] = useState<string>();
  const [about, setAbout] = useState<string>();
  const { place } = at;
  const number = asked.indexOf(place as IntroStep) + 1;
  const order: Place[] = ['welcome', ...asked, 'done'];

  const forward = (list: Place[] = order) =>
    setAt({ place: list[list.indexOf(place) + 1] ?? 'done', back: false });
  const before = order[order.indexOf(place) - 1];
  const back = () => before && setAt({ place: before, back: true });
  const close = () => (router.canGoBack() ? router.back() : router.replace('/'));

  const leaveAccount = () => {
    const next = replay ? introSteps : missingSteps(store.view.workspace);
    setAsked(next);
    forward(['welcome', ...next, 'done']);
  };

  useEffect(() => {
    const handler = BackHandler.addEventListener('hardwareBackPress', () => {
      if (!before) return false;
      back();
      return true;
    });
    return () => handler.remove();
  }, [before]);

  const finish = async (then?: () => void) => {
    await store.update(finishIntro);
    router.dismissTo('/');
    then?.();
  };

  const entering = at.back ? FadeInLeft : FadeInRight;
  return (
    <Screen key={place}>
      <Stack.Screen options={{ gestureEnabled: place === 'welcome' }} />
      <View style={styles.top}>
        <View style={styles.side}>
          {before ? <Round icon="left" label="Back" plain onPress={back} /> : null}
        </View>
        <View style={styles.progress}>
          {number ? (
            <>
              <T kind="small">{`Step ${number} of ${asked.length}`}</T>
              <View
                style={styles.bars}
                accessibilityElementsHidden
                importantForAccessibility="no-hide-descendants"
              >
                {asked.map((step, index) => (
                  <View key={step} style={[styles.bar, index < number && styles.passed]} />
                ))}
              </View>
            </>
          ) : null}
        </View>
        <View style={styles.side}>
          {replay ? <Round icon="close" label="Close" plain onPress={close} /> : null}
        </View>
      </View>
      <Animated.View style={styles.body} entering={reduced ? undefined : entering.duration(240)}>
        {place === 'welcome' ? (
          <Welcome onDone={() => forward()} />
        ) : place === 'account' ? (
          <AccountStep onDone={leaveAccount} />
        ) : place === 'name' ? (
          <NameStep
            value={name ?? workspace.profile.name}
            onChange={setName}
            onDone={() => forward()}
          />
        ) : place === 'about' ? (
          <AboutStep
            value={about ?? workspace.profile.about}
            onChange={setAbout}
            onDone={() => forward()}
          />
        ) : place === 'how' ? (
          <HowStep onDone={() => forward()} />
        ) : place === 'where' ? (
          <WhereStep onDone={() => forward()} />
        ) : place === 'notify' ? (
          <PermissionsStep onDone={() => forward()} />
        ) : (
          <Step
            art={<DotArt drawing="check" />}
            title={
              workspace.profile.name ? `You are ready, ${workspace.profile.name}` : 'You are ready'
            }
            lead="Where would you like to start?"
            actions={<Button label="Go to Home" kind="ghost" onPress={() => void finish()} />}
          >
            <Button
              label="Write a first message"
              onPress={() =>
                void finish(() => router.push({ pathname: '/chat/[id]', params: { id: 'new' } }))
              }
            />
            <Button
              label="Add something to the plan"
              kind="secondary"
              onPress={() => void finish(() => router.push('/add'))}
            />
            <Button
              label="Meet the team"
              kind="secondary"
              onPress={() => void finish(() => router.navigate('/team'))}
            />
          </Step>
        )}
      </Animated.View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  top: { flexDirection: 'row', alignItems: 'center', minHeight: 44, marginTop: -12 },
  side: { width: 44 },
  progress: { flex: 1, alignItems: 'center', gap: 6 },
  bars: { flexDirection: 'row', gap: 6 },
  bar: { width: 22, height: 4, borderRadius: 2, backgroundColor: colors.line },
  passed: { backgroundColor: colors.ink },
  body: { flexGrow: 1, gap: 14 },
});
