// Metro takes images through require(), and the widgets load only where their native part is.
/* eslint-disable @typescript-eslint/no-require-imports */
import { Asset } from 'expo-asset';
import { requireOptionalNativeModule } from 'expo';
import { File } from 'expo-file-system';
import type * as ExpoWidgets from 'expo-widgets';
import type { LiveActivityFactory } from 'expo-widgets';
import { Platform as System } from 'react-native';
import type TodayWidget from '../widgets/today';
import type AskWidget from '../widgets/ask';
import type WorkActivity from '../widgets/work';
import type NextActivity from '../widgets/next';
import type { Glance } from './services';

const pictures = {
  head: require('../../assets/widget/head.png'),
  maxelle: require('../../assets/widget/maxelle.png'),
  mira: require('../../assets/widget/mira.png'),
  niko: require('../../assets/widget/niko.png'),
  'shape-a': require('../../assets/widget/shape-a.png'),
  'shape-b': require('../../assets/widget/shape-b.png'),
  'shape-c': require('../../assets/widget/shape-c.png'),
  'shape-d': require('../../assets/widget/shape-d.png'),
  'shape-e': require('../../assets/widget/shape-e.png'),
  'shape-f': require('../../assets/widget/shape-f.png'),
};

/** Missing in Expo Go, where loading the package would stop the app. */
const native = requireOptionalNativeModule<{ widgetsDirectory: string | null }>('ExpoWidgets');
const ios = System.OS === 'ios';

function load() {
  if (!native) return undefined;
  const today = require('../widgets/today').default as typeof TodayWidget;
  const ask = require('../widgets/ask').default as typeof AskWidget;
  if (!ios) return { today, ask, live: undefined };
  const work = require('../widgets/work').default as typeof WorkActivity;
  const next = require('../widgets/next').default as typeof NextActivity;
  return { today, ask, live: { work, next } };
}
const parts = load();

/** The native side cannot store a missing value. */
const plain = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

type AnyFactory = LiveActivityFactory<object>;
const tokens = new Map<string, string>();
const heard = new Set<string>();
let startToken: string | undefined;
let changed = () => {};
const factories = (): AnyFactory[] =>
  parts?.live ? (Object.values(parts.live) as unknown as AnyFactory[]) : [];
const running = () => factories().flatMap((factory) => factory.getInstances());
const found = (id: string) => running().find((activity) => activity.getId() === id);
function watch() {
  for (const activity of running()) {
    const id = activity.getId();
    if (heard.has(id)) continue;
    heard.add(id);
    activity.addPushTokenListener(({ pushToken }) => {
      tokens.set(id, pushToken);
      changed();
    });
  }
}

export const glance: Glance = {
  available: !!parts,
  live: !!parts?.live,
  canTick: ios,
  async art() {
    const folder = native?.widgetsDirectory;
    if (!folder) return '';
    const base = folder.endsWith('/') ? folder : folder + '/';
    for (const [name, source] of Object.entries(pictures)) {
      const asset = await Asset.fromModule(source).downloadAsync();
      if (asset.localUri)
        await new File(asset.localUri).copy(new File(base + name + '.png'), { overwrite: true });
    }
    return base;
  },
  async ticked() {
    if (!ios || !parts) return [];
    const entries = await parts.today.getTimeline();
    return [...new Set(entries.flatMap(({ props }) => props.ticked ?? []))];
  },
  show(entries, code) {
    if (!parts) return;
    const art = entries[0]!.props.art;
    if (ios)
      parts.today.updateTimeline(entries.map(({ date, props }) => ({ date, props: plain(props) })));
    else parts.today.updateSnapshot(plain(entries[0]!.props));
    parts.ask.updateSnapshot({ art, code });
  },
  activities: {
    start(kind, props, url, staleAt) {
      try {
        const factory = parts?.live?.[kind] as unknown as AnyFactory | undefined;
        const id = factory?.start(plain(props), url, staleAt).getId();
        watch();
        return id;
      } catch {
        // Live Activities are turned off for the app, or the system refuses one more.
        return undefined;
      }
    },
    async update(id, props, staleAt) {
      const activity = found(id);
      if (!activity) return false;
      await activity.update(plain(props), staleAt);
      return true;
    },
    async end(id, props, until) {
      await found(id)?.end(
        until ? { after: until } : 'immediate',
        props ? plain(props) : undefined,
      );
    },
    ids: (kind) =>
      (kind
        ? ((parts?.live?.[kind] as unknown as AnyFactory | undefined)?.getInstances() ?? [])
        : running()
      ).map((activity) => activity.getId()),
  },
  ...(parts?.live
    ? {
        push: {
          sandbox: __DEV__,
          async token(id: string) {
            watch();
            return tokens.get(id) ?? (await found(id)?.getPushToken()) ?? undefined;
          },
          startToken: () => startToken,
          listen(on: () => void) {
            changed = on;
            const { addPushToStartTokenListener } = require('expo-widgets') as typeof ExpoWidgets;
            addPushToStartTokenListener(({ activityPushToStartToken }) => {
              startToken = activityPushToStartToken;
              changed();
            });
            watch();
          },
        },
      }
    : {}),
};
