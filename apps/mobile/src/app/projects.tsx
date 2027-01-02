import { useRouter } from 'expo-router';
import { Pressable, StyleSheet, View } from 'react-native';
import { useWorkspace } from '../services/context';
import { projectRows } from '../logic/projects';
import { Empty, Line } from '../ui/controls';
import { Icon } from '../ui/icon';
import { Screen } from '../ui/screen';
import { T } from '../ui/text';
import { colors } from '../ui/theme';

export default function Projects() {
  const router = useRouter();
  const rows = projectRows(useWorkspace());
  return (
    <Screen back title="Code">
      {rows.length ? (
        <View>
          {rows.map((row, index) => (
            <View key={row.id}>
              {index ? <Line /> : null}
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={[row.name, row.about, row.waiting].filter(Boolean).join(', ')}
                onPress={() => router.push({ pathname: '/project', params: { id: row.id } })}
                style={({ pressed }) => [styles.row, pressed && { opacity: 0.7 }]}
              >
                <View style={{ flex: 1 }}>
                  <T kind="item">{row.name}</T>
                  <T kind="small">{row.about}</T>
                  {row.waiting ? <T kind="small">{row.waiting}</T> : null}
                </View>
                <Icon name="right" size={16} color={colors.dim} />
              </Pressable>
            </View>
          ))}
        </View>
      ) : (
        <Empty title="No projects yet" text="Add one in Code on your computer." />
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 64, paddingVertical: 12 },
});
