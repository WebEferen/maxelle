import { Platform } from 'react-native';

export const colors = {
  background: '#111111',
  ink: '#f5f5f5',
  inkSoft: '#d8d8d8',
  muted: '#b6b6b6',
  dim: '#a3a3a3',
  inverse: '#141414',
  solid: '#ededed',
  raised: '#292929',
  field: '#1b1b1b',
  edge: 'rgba(255, 255, 255, 0.13)',
  line: 'rgba(255, 255, 255, 0.1)',
  soft: 'rgba(255, 255, 255, 0.07)',
} as const;

export const fonts = {
  body: 'Manrope_500Medium',
  strong: 'Manrope_600SemiBold',
  bold: 'Manrope_700Bold',
  display: 'SpaceGrotesk_600SemiBold',
} as const;

/** The smallest thing to press, in points. */
export const target = 44;

/** The system's own caret has a colour the app does not use. */
export const caret = Platform.select({
  android: {
    cursorColor: colors.ink,
    selectionHandleColor: colors.ink,
    selectionColor: 'rgba(255, 255, 255, 0.3)',
  },
  default: { selectionColor: colors.ink },
});
