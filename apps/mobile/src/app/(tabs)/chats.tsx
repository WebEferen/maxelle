import { listedRooms } from '@maxelle/core';
import { useRouter } from 'expo-router';
import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { usePhone, useServices, useWorkspace } from '../../services/context';
import { chatRows, chatSections, listTime, type ChatRow } from '../../logic/views';
import {
  ChatMenu,
  chatActions,
  GroupMenu,
  groupActions,
  useChatToggle,
  type ChatPage,
  type GroupPage,
} from '../../ui/chat-menu';
import { Button, Empty, Field, Line, Round } from '../../ui/controls';
import { Icon } from '../../ui/icon';
import { fromPress, type Origin } from '../../ui/origin';
import { Face } from '../../ui/portrait';
import { Screen } from '../../ui/screen';
import { T } from '../../ui/text';
import { colors, fonts, target } from '../../ui/theme';
import { useNow } from '../../ui/use-now';

export default function Chats() {
  const workspace = useWorkspace();
  const router = useRouter();
  const now = useNow();
  const [search, setSearch] = useState('');
  const rows = chatRows(workspace, search);
  const listed = listedRooms(workspace).length;
  const toggle = useChatToggle();
  const [menu, setMenu] = useState<{ id: string; page: ChatPage; origin?: Origin | undefined }>();
  const chosen = workspace.rooms.find((room) => room.id === menu?.id);
  const start = () => router.push({ pathname: '/chat/[id]', params: { id: 'new' } });
  const services = useServices();
  const { foldedGroups, chatsByGroup } = usePhone();
  const hasGroups = !!workspace.roomGroups?.length;
  const sections = chatSections(workspace);
  const [groupMenu, setGroupMenu] = useState<{
    id: string;
    page: GroupPage;
    origin?: Origin | undefined;
  }>();
  const named = workspace.roomGroups?.find((group) => group.id === groupMenu?.id);
  const list = (shown: ChatRow[], namesGroup = false) =>
    shown.map((row, index) => {
      const agent = workspace.agents.find((entry) => entry.id === row.agentId);
      const room = workspace.rooms.find((entry) => entry.id === row.id)!;
      const group = workspace.roomGroups?.find((entry) => entry.id === row.groupId)?.name;
      const marks = [room.pinned ? 'Pinned' : '', room.muted ? 'Muted' : ''].filter(Boolean);
      return (
        <View key={row.id}>
          {index ? <Line /> : null}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={[
              row.title,
              namesGroup && group ? group : '',
              ...marks,
              row.unread ? 'unread' : '',
              listTime(row.at, now),
              row.preview,
            ]
              .filter(Boolean)
              .join(', ')}
            onPress={() => router.push({ pathname: '/chat/[id]', params: { id: row.id } })}
            onLongPress={(event) =>
              fromPress(event, (origin) => setMenu({ id: row.id, page: 'menu', origin }))
            }
            accessibilityActions={chatActions(room)}
            onAccessibilityAction={({ nativeEvent: { actionName } }) => {
              if (actionName === 'pin' || actionName === 'mute') void toggle(room, actionName);
              else setMenu({ id: row.id, page: actionName as ChatPage });
            }}
            style={styles.row}
          >
            <Face agent={agent} size={48} />
            <View style={{ flex: 1 }}>
              <T kind="item" style={row.unread ? { fontFamily: fonts.bold } : undefined}>
                {row.title}
              </T>
              <T kind="note" numberOfLines={1}>
                {(namesGroup && group ? group + ' · ' : '') + row.preview}
              </T>
            </View>
            <View style={{ alignItems: 'flex-end', gap: 7 }}>
              <T kind="small">{[...marks, listTime(row.at, now)].join(' · ')}</T>
              {row.unread ? <View style={styles.dot} /> : null}
            </View>
          </Pressable>
        </View>
      );
    });

  return (
    <Screen
      tabbed
      title="Chats"
      right={<Round icon="plus" label="New conversation" solid onPress={start} />}
    >
      {listed ? (
        <Field
          label="Search"
          placeholder="A person, a place, a thing you said"
          value={search}
          onChangeText={setSearch}
          returnKeyType="search"
        />
      ) : (
        <Empty art="chats" title="No conversations yet" text="Say something and your team answers.">
          <Button label="Start a conversation" onPress={start} />
        </Empty>
      )}
      {listed && !rows.length ? <Empty title="Nothing found" text="Try another word." /> : null}
      {hasGroups && !search.trim() ? (
        <View role="radiogroup" accessibilityLabel="Order of conversations" style={styles.orders}>
          {[false, true].map((grouped) => {
            const on = grouped === chatsByGroup;
            return (
              <Pressable
                key={String(grouped)}
                accessibilityRole="radio"
                accessibilityState={{ checked: on }}
                aria-checked={on}
                onPress={() => void services.setChatsByGroup(grouped).catch(() => {})}
                style={({ pressed }) => [styles.order, pressed && { opacity: 0.7 }]}
              >
                <T kind="label" style={{ color: on ? colors.ink : colors.dim }}>
                  {grouped ? 'By group' : 'Newest first'}
                </T>
              </Pressable>
            );
          })}
        </View>
      ) : null}
      {search.trim() || !chatsByGroup || !hasGroups ? (
        <View>{list(rows, true)}</View>
      ) : (
        <View>
          {list(sections.pinned)}
          {sections.groups.map((group) => {
            const open = !foldedGroups.includes(group.id);
            const unread = !open && group.rows.some((row) => row.unread);
            const count = group.rows.length;
            return (
              <View key={group.id}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={[
                    group.name,
                    count === 1 ? '1 chat' : `${count} chats`,
                    unread ? 'unread' : '',
                  ]
                    .filter(Boolean)
                    .join(', ')}
                  accessibilityState={{ expanded: open }}
                  accessibilityActions={groupActions}
                  onAccessibilityAction={({ nativeEvent: { actionName } }) =>
                    setGroupMenu({ id: group.id, page: actionName as GroupPage })
                  }
                  onPress={() => void services.toggleGroup(group.id).catch(() => {})}
                  onLongPress={(event) =>
                    fromPress(event, (origin) =>
                      setGroupMenu({ id: group.id, page: 'menu', origin }),
                    )
                  }
                  style={styles.group}
                >
                  <View style={open ? styles.opened : undefined}>
                    <Icon name="right" size={16} color={colors.dim} />
                  </View>
                  <T kind="label" numberOfLines={1} style={{ flex: 1 }}>
                    {group.name}
                  </T>
                  {unread ? <View testID="unread" style={styles.dot} /> : null}
                  <T kind="small">{count}</T>
                </Pressable>
                {open ? list(group.rows) : null}
              </View>
            );
          })}
          {sections.groups.length && sections.rest.length ? (
            <View style={styles.group}>
              <T kind="label" accessibilityRole="header">
                No group
              </T>
            </View>
          ) : null}
          {list(sections.rest)}
        </View>
      )}
      {named && groupMenu ? (
        <GroupMenu
          group={named}
          start={groupMenu.page}
          origin={groupMenu.origin}
          onClose={() => setGroupMenu(undefined)}
        />
      ) : null}
      {chosen && menu ? (
        <ChatMenu
          room={chosen}
          start={menu.page}
          origin={menu.origin}
          onClose={() => setMenu(undefined)}
        />
      ) : null}
    </Screen>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 13, paddingVertical: 11, minHeight: 70 },
  group: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: target },
  orders: { flexDirection: 'row', gap: 18 },
  order: { minHeight: target, justifyContent: 'center' },
  opened: { transform: [{ rotate: '90deg' }] },
  dot: { width: 9, height: 9, borderRadius: 5, backgroundColor: colors.ink },
});
