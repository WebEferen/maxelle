import type { ComponentRef, Ref } from 'react';
import { Text, type TextProps, type TextStyle } from 'react-native';
import { colors, fonts } from './theme';

const kinds = {
  hero: { fontFamily: fonts.display, fontSize: 31, lineHeight: 36, letterSpacing: -1 },
  title: { fontFamily: fonts.display, fontSize: 32, lineHeight: 38, letterSpacing: -1 },
  heading: { fontFamily: fonts.display, fontSize: 18, lineHeight: 24, letterSpacing: -0.3 },
  item: { fontFamily: fonts.strong, fontSize: 15, lineHeight: 21 },
  body: { fontFamily: fonts.body, fontSize: 15, lineHeight: 22 },
  note: { fontFamily: fonts.body, fontSize: 14, lineHeight: 20, color: colors.muted },
  small: { fontFamily: fonts.body, fontSize: 13, lineHeight: 18, color: colors.muted },
  label: { fontFamily: fonts.strong, fontSize: 14, lineHeight: 19, color: colors.muted },
} satisfies Record<string, TextStyle>;

export type Kind = keyof typeof kinds;

/** Text follows the size the person chose. Large headings stop growing earlier. */
export function T({
  kind = 'body',
  style,
  ...props
}: TextProps & { kind?: Kind; ref?: Ref<ComponentRef<typeof Text>> }) {
  const big = kind === 'hero' || kind === 'title';
  return (
    <Text
      accessibilityRole={kind === 'title' || kind === 'hero' ? 'header' : undefined}
      maxFontSizeMultiplier={big ? 1.5 : 2}
      {...props}
      style={[{ color: colors.ink }, kinds[kind], style]}
    />
  );
}
