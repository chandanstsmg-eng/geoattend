/**
 * Drop-in replacement for React Native's Text that renders in the brand typeface. Android ignores fontWeight for
 * custom fonts, so the weight a style asks for is mapped to the matching Plus Jakarta Sans file (and an explicit
 * fontFamily is left alone). Every screen imports Text from here instead of from react-native.
 */
import { StyleSheet, Text as RNText, type TextProps, type TextStyle } from 'react-native';
import { colors, family } from '../lib/theme';

const byWeight: Record<string, string> = {
  '100': family.regular,
  '200': family.regular,
  '300': family.regular,
  '400': family.regular,
  normal: family.regular,
  '500': family.medium,
  '600': family.semibold,
  '700': family.bold,
  bold: family.bold,
  '800': family.extrabold,
  '900': family.extrabold,
};

export function fontFor(style: TextStyle | undefined): TextStyle {
  if (!style) return { fontFamily: family.medium };
  if (style.fontFamily) return {};
  const fam = byWeight[String(style.fontWeight ?? '500')] ?? family.medium;
  return { fontFamily: fam, fontWeight: undefined };
}

// React 19: `ref` arrives as an ordinary prop and is passed straight through.
export function Text({ style, ...props }: TextProps) {
  const flat = StyleSheet.flatten(style) as TextStyle | undefined;
  return <RNText maxFontSizeMultiplier={1.6} {...props} style={[base, flat, fontFor(flat)]} />;
}

const base: TextStyle = { color: colors.text };
