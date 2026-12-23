import { useRouter } from 'expo-router';
import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { useWorkspace } from '../../services/context';
import { chatRows, listTime } from '../../logic/views';
import { ChatMenu, chatActions, useChatToggle, type ChatPage } from '../../ui/chat-menu';
import { Button, Empty, Field, Line, Round } from '../../ui/controls';
import { fromPress, type Origin } from '../../ui/origin';
import { Face } from '../../ui/portrait';
import { Screen } from '../../ui/screen';
import { T } from '../../ui/text';
import { colors, fonts } from '../../ui/theme';
import { useNow } from '../../ui/use-now';

export default function Chats() {
  const workspace = useWorkspace();
  const router = useRouter();
  const now = useNow();
  const [search, setSearch] = useState('');
  const rows = chatRows(workspace, search);
  const toggle = useChatToggle();
  const [menu, setMenu] = useState<{ id: string; page: ChatPage; origin?: Origin | undefined }>();
  const chosen = workspace.rooms.find((room) => room.id === menu?.id);
  const start = () => router.push({ pathname: '/chat/[id]', params: { id: 'new' } });

  return (
    <Screen
      tabbed
      title="Chats"
      right={<Round icon="plus" label="New conversation" solid onPress={start} />}
    >
      {workspace.rooms.length ? (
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
      {workspace.rooms.length && !rows.length ? (
        <Empty title="Nothing found" text="Try another word." />
      ) : null}
      <View>
        {rows.map((row, index) => {
          const agent = workspace.agents.find((entry) => entry.id === row.agentId);
          const room = workspace.rooms.find((entry) => entry.id === row.id)!;
          const marks = [room.pinned ? 'Pinned' : '', room.muted ? 'Muted' : ''].filter(Boolean);
          return (
            <View key={row.id}>
              {index ? <Line /> : null}
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={[
                  row.title,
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
                    {row.preview}
                  </T>
                </View>
                <View style={{ alignItems: 'flex-end', gap: 7 }}>
                  <T kind="small">{[...marks, listTime(row.at, now)].join(' · ')}</T>
                  {row.unread ? <View style={styles.dot} /> : null}
                </View>
              </Pressable>
            </View>
          );
        })}
      </View>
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
  dot: { width: 9, height: 9, borderRadius: 5, backgroundColor: colors.ink },
});
