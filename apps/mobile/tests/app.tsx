import { act, renderRouter, screen } from 'expo-router/testing-library';
import { StyleSheet } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import type { Services } from '../src/services/services';
import { Frame } from '../src/ui/frame';
import Computer from '../src/app/computer';
import Meeting from '../src/app/meeting';
import TabsLayout from '../src/app/(tabs)/_layout';
import Activity from '../src/app/(tabs)/activity';
import Chats from '../src/app/(tabs)/chats';
import Documents from '../src/app/(tabs)/documents';
import Home from '../src/app/(tabs)/index';
import Plan from '../src/app/(tabs)/plan';
import ProjectScreen from '../src/app/project';
import Projects from '../src/app/projects';
import Team from '../src/app/(tabs)/team';
import Add from '../src/app/add';
import AgentForm from '../src/app/agent/[id]';
import AutomationForm from '../src/app/automation';
import Automations from '../src/app/automations';
import Chat from '../src/app/chat/[id]';
import Clash from '../src/app/clash';
import DocumentPage from '../src/app/documents/[id]';
import FilePage from '../src/app/file/[id]';
import Mind from '../src/app/mind';
import Places from '../src/app/places';
import Settings from '../src/app/settings';
import Visits from '../src/app/visits';
import Waiting from '../src/app/waiting';
import Welcome from '../src/app/welcome';

// Taken before any test swaps the clock.
const realTimeout = setTimeout;

const metrics = {
  frame: { x: 0, y: 0, width: 390, height: 844 },
  insets: { top: 47, bottom: 34, left: 0, right: 0 },
};

/** The app with its real screens, on top of a fake phone. */
export async function open(services: Services, path = '/') {
  await services.start();
  const Layout = () => (
    <SafeAreaProvider initialMetrics={metrics}>
      <Frame services={services} ready />
    </SafeAreaProvider>
  );
  await renderRouter(
    {
      _layout: Layout,
      computer: Computer,
      meeting: Meeting,
      '(tabs)/_layout': TabsLayout,
      '(tabs)/index': Home,
      '(tabs)/activity': Activity,
      '(tabs)/chats': Chats,
      '(tabs)/documents': Documents,
      '(tabs)/plan': Plan,
      '(tabs)/team': Team,
      'chat/[id]': Chat,
      'agent/[id]': AgentForm,
      add: Add,
      automation: AutomationForm,
      automations: Automations,
      clash: Clash,
      'documents/[id]': DocumentPage,
      'file/[id]': FilePage,
      mind: Mind,
      places: Places,
      project: ProjectScreen,
      projects: Projects,
      settings: Settings,
      visits: Visits,
      waiting: Waiting,
      welcome: Welcome,
    },
    { initialUrl: path },
  );
  await settle();
}

export const settle = () => act(async () => void (await jest.advanceTimersByTimeAsync(50)));

/** For what waits on real work such as signing: `findByText` only moves the fake clock along. */
export async function appears(text: string): Promise<void> {
  for (let tries = 0; tries < 500 && !screen.queryAllByText(text).length; tries++)
    await act(() => new Promise<void>((done) => realTimeout(done, 20)));
  expect(screen.queryAllByText(text)).not.toHaveLength(0);
}

type Node = NonNullable<ReturnType<typeof screen.getByTestId>>;

/** What a person can press or type into, on the screen in front. */
export function controls(): Node[] {
  const roles = ['button', 'tab', 'checkbox', 'switch'] as const;
  return roles.flatMap((role) => screen.queryAllByRole(role));
}

export function nameOf(node: Node): string {
  const own = node.props.accessibilityLabel ?? node.props['aria-label'];
  if (own) return String(own);
  const text = (entry: unknown): string =>
    typeof entry === 'string' ? entry : (entry as Node).children.map(text).join(' ');
  return text(node).trim();
}

export function heightOf(node: Node): number {
  const style = StyleSheet.flatten(node.props.style) ?? {};
  return Number(style.minHeight ?? style.height ?? 0);
}
