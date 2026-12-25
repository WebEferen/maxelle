import { agendaForDay, outsideEvents, updateTask, type Task } from '@maxelle/core';
import { useRouter } from 'expo-router';
import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { useServices, useWorkspace } from '../../services/context';
import { dayKey, dayName, shiftDay } from '../../logic/views';
import { Empty, Line, Round } from '../../ui/controls';
import { atPlace, GoThere } from '../../ui/go-there';
import { Icon } from '../../ui/icon';
import { OutsideSheet } from '../../ui/outside-sheet';
import { Screen } from '../../ui/screen';
import { T } from '../../ui/text';
import { colors, fonts, target } from '../../ui/theme';
import { useNow } from '../../ui/use-now';

export default function Plan() {
  const workspace = useWorkspace();
  const { store } = useServices();
  const router = useRouter();
  const today = dayKey(useNow());
  const [day, setDay] = useState(today);

  const monday = shiftDay(day, -((new Date(day + 'T12:00:00').getDay() + 6) % 7));
  const week = Array.from({ length: 7 }, (_, index) => shiftDay(monday, index));
  const agenda = agendaForDay(workspace, day);
  const theirs = outsideEvents(workspace, day);
  const timed = [
    ...agenda.filter((item) => item.kind === 'event' || item.time),
    ...theirs.map((event) => ({
      kind: 'outside' as const,
      id: event.id,
      title: event.title,
      time: event.allDay ? '' : event.start,
      event,
    })),
  ].sort((a, b) => a.time.localeCompare(b.time));
  const [shown, setShown] = useState('');
  const outside = shown ? theirs.find(({ id }) => id === shown) : undefined;
  const open = workspace.tasks.filter(
    (task) => (task.date === day && !task.time) || (!task.date && !task.done),
  );
  const late =
    day === today ? workspace.tasks.filter((t) => !t.done && t.date && t.date < day) : [];
  const active = workspace.automations?.filter((item) => item.enabled).length ?? 0;
  const edit = (kind: 'task' | 'event', id: string) =>
    router.push({ pathname: '/add', params: { kind, id } });

  const check = (task: Task) => (
    <Check
      key={task.id}
      task={task}
      note={[
        task.date && task.date < day ? 'From ' + dayName(task.date, { weekday: 'long' }) : '',
        atPlace(workspace, 'task', task.id).slice(3),
      ]
        .filter(Boolean)
        .join(' · ')}
      onToggle={() => void store.update((next) => updateTask(next, task.id, { done: !task.done }))}
      onOpen={() => edit('task', task.id)}
    />
  );

  return (
    <Screen
      tabbed
      title={day === today ? 'Today' : dayName(day, { weekday: 'long' })}
      right={
        <>
          <Round
            icon="left"
            label="Previous week"
            plain
            onPress={() => setDay(shiftDay(day, -7))}
          />
          <Round icon="right" label="Next week" plain onPress={() => setDay(shiftDay(day, 7))} />
          <Round
            icon="plus"
            label="Add to your plan"
            solid
            onPress={() => router.push({ pathname: '/add', params: { date: day } })}
          />
        </>
      }
    >
      <View accessibilityRole="tablist" style={styles.week}>
        {week.map((key) => {
          const active = key === day;
          return (
            <Pressable
              key={key}
              accessibilityRole="tab"
              accessibilityLabel={dayName(key, { weekday: 'long', month: 'long', day: 'numeric' })}
              accessibilityState={{ selected: active }}
              aria-selected={active}
              onPress={() => setDay(key)}
              style={[styles.day, active && styles.active]}
            >
              <T kind="small" maxFontSizeMultiplier={1.4}>
                {dayName(key, { weekday: 'narrow' })}
              </T>
              <T maxFontSizeMultiplier={1.4} style={{ fontFamily: fonts.display, fontSize: 18 }}>
                {Number(key.slice(8))}
              </T>
              <View style={[styles.today, key !== today && { opacity: 0 }]} />
            </Pressable>
          );
        })}
      </View>
      <Pressable
        accessibilityRole="button"
        accessibilityHint="Things your team does on a schedule"
        onPress={() => router.push('/automations')}
        style={({ pressed }) => [styles.more, pressed && { opacity: 0.7 }]}
      >
        <Icon name="automations" size={20} />
        <View style={{ flex: 1 }}>
          <T kind="item">Automations</T>
          <T kind="small">{active ? `${active} on a schedule` : 'Let an agent do it for you'}</T>
        </View>
        <Icon name="right" size={16} color={colors.dim} />
      </Pressable>
      <Line />
      {!timed.length && !open.length && !late.length ? (
        <Empty
          art="plan"
          title="Nothing planned"
          text="Add a task or an event, or ask your team to."
        />
      ) : null}
      {timed.length ? (
        <View style={{ gap: 6 }}>
          {timed.map((item) => (
            <View key={item.kind + item.id} style={styles.slot}>
              <T kind="label" style={styles.time}>
                {item.time || 'All day'}
              </T>
              {item.kind === 'outside' ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`${item.time || 'All day'}, ${item.title}, ${item.event.calendar}`}
                  accessibilityHint="Shows the details"
                  onPress={() => setShown(item.id)}
                  style={[styles.entry, styles.outside]}
                >
                  <T kind="item">{item.title}</T>
                  <T kind="small">{item.event.calendar}</T>
                </Pressable>
              ) : (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`${item.time}, ${item.title}${item.kind === 'task' && item.record.done ? ', done' : ''}`}
                  accessibilityHint="Opens it for changes"
                  onPress={() => edit(item.kind, item.id)}
                  style={styles.entry}
                >
                  <T
                    kind="item"
                    style={item.kind === 'task' && item.record.done ? styles.done : undefined}
                  >
                    {item.title}
                  </T>
                  <T kind="small">
                    {(item.kind === 'event' ? `Until ${item.record.end}` : 'Task') +
                      atPlace(workspace, item.kind, item.id)}
                  </T>
                </Pressable>
              )}
              {item.kind === 'outside' ? null : <GoThere kind={item.kind} id={item.id} round />}
            </View>
          ))}
        </View>
      ) : null}
      {open.length || late.length ? (
        <View>
          <T kind="label" accessibilityRole="header">
            To do
          </T>
          {[...late, ...open].map((task, index) => (
            <View key={task.id}>
              {index ? <Line /> : null}
              {check(task)}
            </View>
          ))}
        </View>
      ) : null}
      {outside ? <OutsideSheet event={outside} onClose={() => setShown('')} /> : null}
    </Screen>
  );
}

function Check({
  task,
  note,
  onToggle,
  onOpen,
}: {
  task: Task;
  note: string;
  onToggle: () => void;
  onOpen: () => void;
}) {
  return (
    <View style={styles.check}>
      <Pressable
        accessibilityRole="checkbox"
        accessibilityLabel={task.title}
        accessibilityState={{ checked: task.done }}
        aria-checked={task.done}
        onPress={onToggle}
        style={styles.tick}
      >
        <View style={[styles.box, task.done && { backgroundColor: colors.solid }]}>
          {task.done ? <Icon name="check" size={16} color={colors.inverse} /> : null}
        </View>
      </Pressable>
      <Pressable
        accessibilityRole="button"
        accessibilityHint="Opens it for changes"
        onPress={onOpen}
        style={{ flex: 1, minHeight: target, justifyContent: 'center' }}
      >
        <T kind="item" style={task.done ? styles.done : undefined}>
          {task.title}
        </T>
        {note ? <T kind="small">{note}</T> : null}
      </Pressable>
      <GoThere kind="task" id={task.id} round />
    </View>
  );
}

const styles = StyleSheet.create({
  week: { flexDirection: 'row', gap: 2, marginHorizontal: -8 },
  day: {
    flex: 1,
    minHeight: 62,
    paddingVertical: 6,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: 'transparent',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 2,
  },
  active: {
    borderColor: 'rgba(255, 255, 255, 0.25)',
    borderTopColor: 'rgba(255, 255, 255, 0.6)',
    backgroundColor: 'rgba(255, 255, 255, 0.14)',
  },
  today: { width: 5, height: 5, borderRadius: 3, backgroundColor: colors.ink },
  slot: { flexDirection: 'row', gap: 14 },
  time: { minWidth: 46, paddingTop: 13, color: colors.inkSoft },
  entry: {
    flex: 1,
    minHeight: target,
    paddingVertical: 11,
    paddingHorizontal: 15,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.field,
  },
  outside: { borderStyle: 'dashed', backgroundColor: 'transparent' },
  check: { flexDirection: 'row', alignItems: 'center', gap: 4, minHeight: 48 },
  tick: { width: target, height: target, alignItems: 'flex-start', justifyContent: 'center' },
  box: {
    width: 24,
    height: 24,
    borderRadius: 8,
    borderWidth: 2,
    borderColor: '#9a9a9a',
    alignItems: 'center',
    justifyContent: 'center',
  },
  more: { flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 48 },
  done: { textDecorationLine: 'line-through', color: colors.muted },
});
