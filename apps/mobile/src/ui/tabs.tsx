import type { Tabs } from 'expo-router/tabs';
import { Image, Pressable, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { IconName } from '../../../../packages/design-system/icons';
import { Glass } from './controls';
import { Icon } from './icon';
import { T } from './text';
import { colors } from './theme';

const tabs: Record<string, { label: string; icon?: IconName }> = {
  index: { label: 'Home' },
  activity: { label: 'Activity', icon: 'activity' },
  chats: { label: 'Chats', icon: 'chats' },
  plan: { label: 'Plan', icon: 'calendar' },
  team: { label: 'Team', icon: 'team' },
};

type BarProps = Parameters<NonNullable<React.ComponentProps<typeof Tabs>['tabBar']>>[0];

export function TabBar({ state, emitter, navigateToTab }: BarProps) {
  const insets = useSafeAreaInsets();
  return (
    <View style={[styles.wrap, { paddingBottom: Math.max(insets.bottom, 12) }]}>
      <Glass radius={32}>
        <View style={styles.bar} accessibilityRole="tablist">
          {state.routes.map((route, index) => {
            const tab = tabs[route.name];
            if (!tab) return null;
            const active = state.index === index;
            return (
              <Pressable
                key={route.key}
                accessibilityRole="tab"
                accessibilityLabel={tab.label}
                accessibilityState={{ selected: active }}
                aria-selected={active}
                onPress={() => {
                  const event = emitter.emit({
                    type: 'tabPress',
                    target: route.key,
                    canPreventDefault: true,
                  });
                  if (!active && !event.defaultPrevented) navigateToTab(route.key);
                }}
                style={[styles.tab, active && styles.active]}
              >
                {tab.icon ? (
                  <Icon name={tab.icon} size={21} color={active ? '#ffffff' : '#cfcfcf'} />
                ) : (
                  <Image
                    source={require('../../assets/head.png')}
                    accessible={false}
                    style={{ width: 22, height: 22 }}
                  />
                )}
                <T
                  kind="small"
                  maxFontSizeMultiplier={1.3}
                  numberOfLines={1}
                  style={{ fontSize: 11, lineHeight: 14, color: active ? '#ffffff' : '#cfcfcf' }}
                >
                  {tab.label}
                </T>
              </Pressable>
            );
          })}
        </View>
      </Glass>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { paddingHorizontal: 14, paddingTop: 6, backgroundColor: colors.background },
  bar: { flexDirection: 'row', minHeight: 62, padding: 4 },
  tab: {
    flex: 1,
    minHeight: 52,
    borderRadius: 26,
    borderWidth: 1,
    borderColor: 'transparent',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 3,
  },
  active: {
    borderColor: 'rgba(255, 255, 255, 0.25)',
    borderTopColor: 'rgba(255, 255, 255, 0.6)',
    backgroundColor: 'rgba(255, 255, 255, 0.14)',
  },
});
