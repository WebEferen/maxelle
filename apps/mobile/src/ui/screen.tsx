import { LinearGradient } from 'expo-linear-gradient';
import { useRouter } from 'expo-router';
import type { ReactNode } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Round } from './controls';
import { T } from './text';
import { colors } from './theme';

/** A heading, a scrolling body and, when given, something that stays at the bottom. */
export function Screen({
  title,
  back = false,
  right,
  footer,
  tabbed = false,
  children,
}: {
  title?: string;
  back?: boolean;
  right?: ReactNode;
  footer?: ReactNode;
  /** The tab bar below already keeps clear of the home indicator. */
  tabbed?: boolean;
  children: ReactNode;
}) {
  const insets = useSafeAreaInsets();
  const router = useRouter();
  return (
    <KeyboardAvoidingView
      behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
      style={[styles.screen, { paddingTop: insets.top + 8 }]}
    >
      <LinearGradient
        pointerEvents="none"
        colors={['rgba(255, 255, 255, 0.06)', 'rgba(255, 255, 255, 0)']}
        start={{ x: 0.5, y: 0 }}
        end={{ x: 0.5, y: 1 }}
        style={styles.wash}
      />
      {back ? (
        <View style={styles.back}>
          <Round
            icon="left"
            label="Back"
            plain
            onPress={() => (router.canGoBack() ? router.back() : router.replace('/'))}
          />
        </View>
      ) : null}
      {title || right ? (
        <View style={styles.header}>
          {title ? (
            <T kind="title" style={{ flex: 1 }}>
              {title}
            </T>
          ) : (
            <View style={{ flex: 1 }} />
          )}
          {right}
        </View>
      ) : null}
      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={styles.body}
        keyboardShouldPersistTaps="handled"
      >
        {children}
      </ScrollView>
      {footer ? (
        <View style={[styles.footer, { paddingBottom: tabbed ? 10 : insets.bottom + 10 }]}>
          {footer}
        </View>
      ) : null}
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background },
  wash: { position: 'absolute', top: 0, left: 0, right: 0, height: 320 },
  back: { paddingHorizontal: 14, alignItems: 'flex-start' },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 20,
    paddingTop: 4,
    minHeight: 48,
  },
  body: { padding: 20, gap: 14, flexGrow: 1 },
  footer: { paddingHorizontal: 14, paddingTop: 8 },
});
