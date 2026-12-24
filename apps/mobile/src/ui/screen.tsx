import { LinearGradient } from 'expo-linear-gradient';
import { useRouter } from 'expo-router';
import { useState, type ReactNode } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Round } from './controls';
import { useKeyboardOpen, useTabBarSpace } from './floating';
import { T } from './text';
import { colors } from './theme';

/** A heading, a scrolling body and, when given, something that stays at the bottom. */
export function Screen({
  title,
  back = false,
  right,
  footer,
  tabbed = false,
  dense = false,
  fill = false,
  onScroll,
  children,
}: {
  title?: string;
  back?: boolean;
  right?: ReactNode;
  footer?: ReactNode;
  /** The tab bar floats over the bottom of the screen. */
  tabbed?: boolean;
  /** Less air, for a screen that should fit without scrolling. */
  dense?: boolean;
  /** The body takes the whole screen and scrolls itself, as an editor does. */
  fill?: boolean;
  /** How far the body is scrolled, in points. */
  onScroll?: (y: number) => void;
  children: ReactNode;
}) {
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const keyboard = useKeyboardOpen();
  const tabBar = useTabBarSpace();
  const [footerHeight, setFooterHeight] = useState(0);
  // What floats over the bottom, so the content can be scrolled clear of it.
  const under = keyboard ? 0 : tabbed ? tabBar : insets.bottom;
  return (
    <KeyboardAvoidingView
      behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
      role="main"
      style={[styles.screen, { paddingTop: insets.top + 8 }]}
    >
      <LinearGradient
        pointerEvents="none"
        colors={['rgba(255, 255, 255, 0.06)', 'rgba(255, 255, 255, 0)']}
        start={{ x: 0.5, y: 0 }}
        end={{ x: 0.5, y: 1 }}
        style={styles.wash}
      />
      {back || title || right ? (
        <View style={[styles.header, back && styles.pushed]}>
          {back ? (
            <Round
              icon="left"
              label="Back"
              plain
              onPress={() => (router.canGoBack() ? router.back() : router.replace('/'))}
            />
          ) : null}
          {title ? (
            <T
              kind="title"
              numberOfLines={1}
              adjustsFontSizeToFit
              minimumFontScale={0.7}
              maxFontSizeMultiplier={1.25}
              style={{ flex: 1 }}
            >
              {title}
            </T>
          ) : (
            <View style={{ flex: 1 }} />
          )}
          {right}
        </View>
      ) : null}
      {/* Absolute children ignore the padding that makes room for the keyboard, so they need a box. */}
      <View style={{ flex: 1 }}>
        {fill ? (
          <View style={{ flex: 1, paddingBottom: under }}>{children}</View>
        ) : (
          <ScrollView
            style={{ flex: 1 }}
            contentContainerStyle={[
              styles.body,
              dense && styles.dense,
              { paddingBottom: (dense ? 0 : 20) + under + (footer ? footerHeight : 0) },
            ]}
            scrollIndicatorInsets={{ bottom: under + (footer ? footerHeight : 0) }}
            keyboardShouldPersistTaps="handled"
            keyboardDismissMode={Platform.OS === 'ios' ? 'interactive' : 'on-drag'}
            scrollEventThrottle={100}
            onScroll={onScroll && (({ nativeEvent }) => onScroll(nativeEvent.contentOffset.y))}
          >
            {children}
          </ScrollView>
        )}
        {footer ? (
          <View
            pointerEvents="box-none"
            onLayout={({ nativeEvent }) => setFooterHeight(nativeEvent.layout.height)}
            style={[
              styles.footer,
              {
                bottom: keyboard ? 0 : tabbed ? tabBar : insets.bottom,
                paddingBottom: tabbed ? 4 : 10,
              },
              keyboard && { paddingBottom: 8 },
            ]}
          >
            {footer}
          </View>
        ) : null}
      </View>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background },
  wash: { position: 'absolute', top: 0, left: 0, right: 0, height: 320 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 20,
    paddingTop: 4,
    minHeight: 48,
  },
  pushed: { paddingLeft: 8, paddingRight: 14, gap: 4 },
  body: { padding: 20, gap: 14, flexGrow: 1 },
  dense: { paddingTop: 4, gap: 8 },
  footer: { position: 'absolute', left: 0, right: 0, paddingHorizontal: 14, paddingTop: 8 },
});
