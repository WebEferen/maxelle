import '../services/crypto-setup';
import { Manrope_500Medium } from '@expo-google-fonts/manrope/500Medium';
import { Manrope_600SemiBold } from '@expo-google-fonts/manrope/600SemiBold';
import { Manrope_700Bold } from '@expo-google-fonts/manrope/700Bold';
import { SpaceGrotesk_600SemiBold } from '@expo-google-fonts/space-grotesk/600SemiBold';
import { useFonts } from 'expo-font';
import * as Notifications from 'expo-notifications';
import { router } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useState } from 'react';
import { AppState, Platform } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { platform } from '../services/platform';
import { createServices } from '../services/services';
import { Frame } from '../ui/frame';

const services = createServices(platform);

/** A push carries only sealed text, so it is opened here to know where a tap leads. */
async function open(data: Record<string, unknown>) {
  const { kind, recordId } =
    typeof data.sealed === 'string'
      ? await services.account
          .readPush(String(data.id), data.sealed)
          .catch(() => ({ kind: '', recordId: '' }))
      : data;
  if (kind === 'waiting') router.navigate('/waiting');
  else if (kind === 'answer') router.navigate(`/chat/${String(recordId)}`);
  else router.navigate('/plan');
}

export default function Layout() {
  const [fonts, fontError] = useFonts({
    Manrope_500Medium,
    Manrope_600SemiBold,
    Manrope_700Bold,
    SpaceGrotesk_600SemiBold,
  });
  const [started, setStarted] = useState(false);

  useEffect(() => {
    void services.start().finally(() => setStarted(true));
    const state = AppState.addEventListener('change', (next) => {
      if (next !== 'active') return;
      services.cloud.returned();
      void services.remind();
    });
    const tapped =
      Platform.OS === 'web'
        ? undefined
        : Notifications.addNotificationResponseReceivedListener(({ notification }) => {
            void open(notification.request.content.data ?? {});
          });
    return () => {
      state.remove();
      tapped?.remove();
    };
  }, []);

  return (
    <SafeAreaProvider>
      <StatusBar style="light" />
      <Frame services={services} ready={started && (fonts || fontError !== null)} />
    </SafeAreaProvider>
  );
}
