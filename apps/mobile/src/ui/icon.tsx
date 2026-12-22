import { SvgXml } from 'react-native-svg';
import { icon, type IconName } from '../../../../packages/design-system/icons';
import { colors } from './theme';

export function Icon({
  name,
  size = 20,
  color = colors.ink,
}: {
  name: IconName;
  size?: number;
  color?: string;
}) {
  return <SvgXml xml={icon(name)} width={size} height={size} color={color} />;
}
