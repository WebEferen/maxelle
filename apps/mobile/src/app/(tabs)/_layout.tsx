import { Tabs } from 'expo-router/tabs';
import { TabBar } from '../../ui/tabs';

export default function TabsLayout() {
  return (
    <Tabs screenOptions={{ headerShown: false }} tabBar={(props) => <TabBar {...props} />}>
      <Tabs.Screen name="index" />
      <Tabs.Screen name="activity" />
      <Tabs.Screen name="chats" />
      <Tabs.Screen name="plan" />
      <Tabs.Screen name="team" />
    </Tabs>
  );
}
