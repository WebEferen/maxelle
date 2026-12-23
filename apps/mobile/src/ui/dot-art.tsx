import { useEffect } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withRepeat,
  withSequence,
  withTiming,
} from 'react-native-reanimated';
import Svg, { Circle } from 'react-native-svg';
import { useReducedMotion } from './frame';
import { colors } from './theme';

/**
 * Drawings on a dot grid. `#` is a full dot, `+` a half one, `.` a faint one. The letters a, b and
 * c light up one after another.
 */
const drawings = {
  link: [
    '.......................#############',
    '.......................#...........#',
    '.#######...............#..+++++....#',
    '.#.....#...............#...........#',
    '.#.++..#...............#..+++......#',
    '.#.....#..aa..bb..cc...#...........#',
    '.#.++..#..aa..bb..cc...#..++++.....#',
    '.#.....#...............#...........#',
    '.#.....#...............#############',
    '.#..+..#....................###.....',
    '.#######.................#########..',
  ],
  code: [
    '####.........####',
    '#..............#',
    '#.+++..a.b.+++.#',
    '..+.+.......+.+.',
    '..+++.b.#.c.+++.',
    '.....a.#.a......',
    '....b.c.#.#.b...',
    '.....#.a.c.#....',
    '..+++..#.b...a..',
    '..+.+.c..#.#....',
    '#.+++.a.b..c...#',
    '#..............#',
    '####........####',
  ],
  bell: [
    '...........##...........',
    '.........######.........',
    '....c...##++++##...c....',
    '...c...##++++++##...c...',
    '..c..b.#++++++++#.b..c..',
    '..c.b..#++++++++#..b.c..',
    '..c.b.##++++++++##.b.c..',
    '......#++++++++++#......',
    '.....##############.....',
    '..........a##a..........',
    '...........aa...........',
  ],
  check: [
    '.................##',
    '................###',
    '...............###.',
    '..............###..',
    '##...........###...',
    '###.........###....',
    '.###.......###.....',
    '..###.....###......',
    '...###...###.......',
    '....###.###........',
    '.....#####.........',
    '......###..........',
  ],
};

interface Dot {
  x: number;
  y: number;
  r: number;
  shade: number;
  group: string;
}

const looks: Record<string, [number, number]> = {
  '#': [0.42, 1],
  '+': [0.3, 0.6],
  '.': [0.13, 0.22],
  a: [0.34, 1],
  b: [0.34, 1],
  c: [0.34, 1],
};

function fromRows(rows: readonly string[]): Dot[] {
  const width = Math.max(...rows.map((row) => row.length));
  return rows.flatMap((row, y) =>
    [...row.padEnd(width, ' ')].flatMap((mark, x) => {
      const look = looks[mark];
      return look
        ? [{ x, y, r: look[0], shade: look[1], group: 'abc'.includes(mark) ? mark : '' }]
        : [];
    }),
  );
}

/** A ball lit from the upper left, in the manner of the portraits. */
function orb(size = 17): Dot[] {
  const half = (size - 1) / 2;
  const dots: Dot[] = [];
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const u = (x - half) / half;
      const v = (y - half) / half;
      const out = u * u + v * v;
      if (out > 1.02) continue;
      const lit = Math.min(1, Math.max(0, (-u - v + Math.sqrt(Math.max(0, 1 - out)) * 1.2) / 1.9));
      const turn = (Math.atan2(v, u) + Math.PI) / (2 * Math.PI);
      dots.push({
        x,
        y,
        r: 0.14 + 0.32 * lit,
        shade: 0.25 + 0.75 * lit,
        group: out > 0.75 ? 'abc'[Math.floor(turn * 3) % 3]! : '',
      });
    }
  return dots;
}

export type Drawing = keyof typeof drawings | 'orb';

const cell = 7;

function Layer({ dots, width, height }: { dots: Dot[]; width: number; height: number }) {
  return (
    <Svg width="100%" height="100%" viewBox={`0 0 ${width} ${height}`}>
      {dots.map((dot) => (
        <Circle
          key={`${dot.x}-${dot.y}`}
          cx={dot.x + 0.5}
          cy={dot.y + 0.5}
          r={dot.r}
          fill={colors.ink}
          opacity={dot.shade}
        />
      ))}
    </Svg>
  );
}

/** A group of dots that dims and lights again, a little after the one before it. */
function Pulse({
  order,
  reduced,
  ...layer
}: {
  order: number;
  reduced: boolean;
  dots: Dot[];
  width: number;
  height: number;
}) {
  const light = useSharedValue(1);
  useEffect(() => {
    light.value = reduced
      ? 1
      : withDelay(
          order * 280,
          withRepeat(
            withSequence(
              withTiming(0.2, { duration: 800 }),
              withTiming(1, { duration: 800 }),
              withTiming(1, { duration: 500 }),
            ),
            -1,
          ),
        );
  }, [reduced]);
  const style = useAnimatedStyle(() => ({ opacity: light.value }));
  return (
    <Animated.View style={[StyleSheet.absoluteFill, style]}>
      <Layer {...layer} />
    </Animated.View>
  );
}

export function DotArt({ drawing }: { drawing: Drawing }) {
  const reduced = useReducedMotion();
  const dots = drawing === 'orb' ? orb() : fromRows(drawings[drawing]);
  const width = Math.max(...dots.map((dot) => dot.x)) + 1;
  const height = Math.max(...dots.map((dot) => dot.y)) + 1;
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{ alignSelf: 'center', width: width * cell, height: height * cell }}
    >
      <Layer dots={dots.filter((dot) => !dot.group)} width={width} height={height} />
      {['a', 'b', 'c'].map((group, order) => (
        <Pulse
          key={group}
          order={order}
          reduced={reduced}
          dots={dots.filter((dot) => dot.group === group)}
          width={width}
          height={height}
        />
      ))}
    </View>
  );
}
