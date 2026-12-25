import { useRouter } from 'expo-router';
import { useState } from 'react';
import { Linking, Pressable, View } from 'react-native';
import { attachmentLimits, type Picked } from '../logic/attachments';
import { isProvider, planQuota, providers } from '../logic/provider';
import { useCloud, usePhone, useServices, useWorkspace } from '../services/context';
import { Button, Notice, Round } from './controls';
import { MenuRow } from './menu-row';
import { ModelChoice } from './model-choice';
import { pickFiles, pickPhotos, takePhoto } from './pick';
import { Face } from './portrait';
import type { Origin } from './origin';
import { Sheet, useSheet } from './sheet';
import { T } from './text';
import { useRun } from './use-run';

const titles = { menu: 'Add', model: 'Model', agents: 'Mention an agent' } as const;

/** What the round plus button of a message field opens. */
export function AddMenu({
  count,
  onFiles,
  onMention,
  onName,
  onTeam,
  onClose,
  origin,
  start = 'menu',
}: {
  origin?: Origin | undefined;
  /** The page it opens on. */
  start?: 'menu' | 'model';
  /** Files already on the message. */
  count: number;
  onFiles: (found: Picked[]) => void;
  onMention: (name: string) => void;
  /** Starts "#", which lists chats and groups. */
  onName: () => void;
  /** Starts a message that asks for the work of several agents. */
  onTeam: () => void;
  onClose: () => void;
}) {
  const services = useServices();
  const workspace = useWorkspace();
  const { keys } = usePhone();
  const models = useCloud().billing?.models;
  const router = useRouter();
  const { error, run } = useRun();
  const [page, setPage] = useState<keyof typeof titles>(start);
  const [refused, setRefused] = useState(false);
  const { provider, model } = workspace.settings;
  const { ref: sheet, close } = useSheet(onClose);

  const take = (pick: () => Promise<Picked[] | undefined>) =>
    void run(async () => {
      setRefused(false);
      // The sheet stays up while the system picker is over it, or iOS drops the picker.
      const found = await pick();
      if (!found) return setRefused(true);
      if (found.length) {
        onFiles(found);
        close();
      }
    });
  const go = (path: '/add' | '/settings') => {
    onClose();
    router.push(path);
  };

  return (
    <Sheet corner ref={sheet} origin={origin} onClose={onClose}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
        {page === 'menu' ? null : (
          <Round icon="left" label="Back to the menu" plain onPress={() => setPage('menu')} />
        )}
        <T kind="heading" accessibilityRole="header">
          {titles[page]}
        </T>
      </View>
      {page === 'menu' ? (
        <>
          <MenuRow
            icon="image"
            title="Photos"
            onPress={() => take(() => pickPhotos(attachmentLimits.count - count))}
          />
          <MenuRow icon="camera" title="Camera" onPress={() => take(takePhoto)} />
          <MenuRow icon="note" title="Files" onPress={() => take(pickFiles)} />
          <MenuRow
            icon="settings"
            title="Model"
            next
            note={
              provider === planQuota.id && models
                ? planQuota.label
                : isProvider(provider) && keys.includes(provider)
                  ? `${providers[provider].label}, ${model}`
                  : keys.length || models
                    ? 'None chosen'
                    : 'No key on this phone'
            }
            onPress={() => setPage('model')}
          />
          <MenuRow icon="user" title="Mention an agent" next onPress={() => setPage('agents')} />
          <MenuRow
            icon="chats"
            title="Name a chat or group"
            onPress={() => {
              onName();
              close();
            }}
          />
          <MenuRow
            icon="team"
            title="Work as a team"
            note="They split the work and ask each other"
            onPress={() => {
              onTeam();
              close();
            }}
          />
          <MenuRow icon="calendar" title="Add to plan" onPress={() => go('/add')} />
        </>
      ) : page === 'model' ? (
        <ModelChoice
          current={workspace.settings}
          saved={keys}
          onPlan={models ? () => void run(() => services.usePlan()) : undefined}
          onChoose={(id, name) => void run(() => services.useProvider(id, name))}
          onAddKey={() => go('/settings')}
        />
      ) : (
        workspace.agents.map((agent) => (
          <Pressable
            key={agent.id}
            accessibilityRole="button"
            accessibilityLabel={`${agent.name}, ${agent.role}`}
            onPress={() => {
              onMention(agent.name);
              close();
            }}
            style={({ pressed }) => [
              { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 48 },
              pressed && { opacity: 0.6 },
            ]}
          >
            <Face agent={agent} size={34} />
            <View style={{ flex: 1 }}>
              <T kind="item">{agent.name}</T>
              <T kind="small">{agent.role}</T>
            </View>
          </Pressable>
        ))
      )}
      {refused ? (
        <>
          <Notice text="Maxelle may not use the camera. Allow it in the settings of your phone." />
          <Button
            label="Open settings"
            kind="secondary"
            onPress={() => void Linking.openSettings()}
          />
        </>
      ) : null}
      <Notice text={error} />
    </Sheet>
  );
}
