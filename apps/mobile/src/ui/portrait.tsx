import { agentShape, type Agent } from '@maxelle/core';
import { Image, View, type ImageSourcePropType } from 'react-native';
import { T } from './text';

const art: Record<string, ImageSourcePropType> = {
  maxelle: require('../../assets/maxelle.png'),
  mira: require('../../assets/mira.png'),
  niko: require('../../assets/niko.png'),
  'shape-a': require('../../assets/shape-a.png'),
  'shape-b': require('../../assets/shape-b.png'),
  'shape-c': require('../../assets/shape-c.png'),
  'shape-d': require('../../assets/shape-d.png'),
  'shape-e': require('../../assets/shape-e.png'),
  'shape-f': require('../../assets/shape-f.png'),
};

/** Below this the dots of the logo run together, so the plain logo stands there. */
const small = 64;
const head: ImageSourcePropType = require('../../assets/head.png');

/** The pixel portrait of an agent. It decorates: the name next to it says who it is. */
export function Portrait({ agent, size }: { agent?: Pick<Agent, 'id' | 'name'>; size: number }) {
  const source =
    agent?.id === 'maxelle' && size <= small ? head : agent && art[agentShape(agent.id)];
  return source ? (
    <Image
      source={source}
      accessible={false}
      accessibilityElementsHidden
      importantForAccessibility="no"
      style={{ width: size, height: size }}
    />
  ) : (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{ width: size, height: size, alignItems: 'center', justifyContent: 'center' }}
    >
      <T
        kind="title"
        allowFontScaling={false}
        style={{ fontSize: size * 0.42, lineHeight: size * 0.55 }}
      >
        {agent?.name.slice(0, 1).toUpperCase() ?? '?'}
      </T>
    </View>
  );
}

export function Face({ agent, size = 44 }: { agent?: Pick<Agent, 'id' | 'name'>; size?: number }) {
  return (
    <View
      style={{
        width: size,
        height: size,
        borderRadius: size / 2,
        overflow: 'hidden',
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: '#1c1c1c',
        borderWidth: 1,
        borderColor: 'rgba(255, 255, 255, 0.16)',
      }}
    >
      <Portrait agent={agent} size={Math.round(size * 0.92)} />
    </View>
  );
}
