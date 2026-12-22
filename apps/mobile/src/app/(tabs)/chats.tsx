import { useRouter } from 'expo-router';
import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { useWorkspace } from '../../services/context';
import { chatRows, listTime } from '../../logic/views';
import { Button, Empty, Field, Line, Round } from '../../ui/controls';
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
        <Empty title="No conversations yet" text="Say something and your team answers.">
          <Button label="Start a conversation" onPress={start} />
        </Empty>
      )}
      {workspace.rooms.length && !rows.length ? (
        <Empty title="Nothing found" text="Try another word." />
      ) : null}
      <View>
        {rows.map((row, index) => {
          const agent = workspace.agents.find((entry) => entry.id === row.agentId);
          return (
            <View key={row.id}>
              {index ? <Line /> : null}
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={[
                  row.title,
                  row.unread ? 'unread' : '',
                  listTime(row.at, now),
                  row.preview,
                ]
                  .filter(Boolean)
                  .join(', ')}
                onPress={() => router.push({ pathname: '/chat/[id]', params: { id: row.id } })}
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
                  <T kind="small">{listTime(row.at, now)}</T>
                  {row.unread ? <View style={styles.dot} /> : null}
                </View>
              </Pressable>
            </View>
          );
        })}
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 13, paddingVertical: 11, minHeight: 70 },
  dot: { width: 9, height: 9, borderRadius: 5, backgroundColor: colors.ink },
});
