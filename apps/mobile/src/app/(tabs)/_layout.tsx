import { Redirect } from 'expo-router';
import { Tabs } from 'expo-router/tabs';
import { needsIntro } from '../../logic/onboarding';
import { useWorkspace } from '../../services/context';
import { TabBar } from '../../ui/tabs';

export default function TabsLayout() {
  if (needsIntro(useWorkspace())) return <Redirect href="/welcome" />;
  return (
    <Tabs screenOptions={{ headerShown: false }} tabBar={(props) => <TabBar {...props} />}>
      <Tabs.Screen name="index" />
      <Tabs.Screen name="activity" />
      <Tabs.Screen name="chats" />
      <Tabs.Screen name="documents" />
      <Tabs.Screen name="plan" />
      <Tabs.Screen name="team" />
    </Tabs>
  );
}
