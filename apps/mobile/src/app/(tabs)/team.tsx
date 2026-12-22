import { useRouter } from 'expo-router';
import { Pressable, StyleSheet, View } from 'react-native';
import { useWorkspace } from '../../services/context';
import { doing } from '../../logic/views';
import { Card, Empty, Round } from '../../ui/controls';
import { Portrait } from '../../ui/portrait';
import { Screen } from '../../ui/screen';
import { T } from '../../ui/text';

export default function Team() {
  const workspace = useWorkspace();
  const router = useRouter();
  return (
    <Screen
      tabbed
      title="Your team"
      right={
        <Round
          icon="plus"
          label="New agent"
          solid
          onPress={() => router.push({ pathname: '/agent/[id]', params: { id: 'new' } })}
        />
      }
    >
      {workspace.agents.length ? null : (
        <Empty title="No agents" text="Add one to have someone to talk to." />
      )}
      {workspace.agents.map((agent) => (
        <Card key={agent.id}>
          <View style={styles.art} pointerEvents="none">
            <Portrait agent={agent} size={196} />
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Talk to ${agent.name}. ${agent.role}. ${doing(workspace, agent.id)}`}
            onPress={() =>
              router.push({ pathname: '/chat/[id]', params: { id: 'new', agent: agent.id } })
            }
            style={styles.talk}
          >
            <View>
              <T kind="heading" style={{ fontSize: 25, lineHeight: 30 }}>
                {agent.name}
              </T>
              <T kind="note">{agent.role}</T>
            </View>
            <T kind="label" numberOfLines={2} style={{ color: '#f5f5f5' }}>
              {doing(workspace, agent.id)}
            </T>
          </Pressable>
          <View style={styles.edit}>
            <Round
              icon="edit"
              label={'Change ' + agent.name}
              onPress={() => router.push({ pathname: '/agent/[id]', params: { id: agent.id } })}
            />
          </View>
        </Card>
      ))}
      <T kind="small">Routines run on your computer. They do not show on the phone yet.</T>
    </Screen>
  );
}

const styles = StyleSheet.create({
  art: { position: 'absolute', right: -40, top: -28, width: 196, height: 196 },
  talk: { minHeight: 130, width: '62%', justifyContent: 'space-between', gap: 14 },
  edit: {
    position: 'absolute',
    right: 12,
    bottom: 12,
    backgroundColor: '#1d1d1d',
    borderRadius: 22,
  },
});
