/**
 * Motion primitives. All animations use the native driver (transform and opacity only), so they stay at 60 fps
 * while JavaScript is busy with network work, and all respect the phone's reduced-motion setting.
 */
import { useEffect, useRef, type ReactNode } from 'react';
import { Animated, Easing, Pressable, StyleSheet, type PressableProps, type StyleProp, type ViewStyle } from 'react-native';
import { colors, motion, radius } from '../lib/theme';
import { haptic, reduceMotion } from '../lib/feedback';

export const ease = Easing.bezier(0.2, 0.8, 0.2, 1); // quick out, soft landing

/** Content that rises 10dp and fades in. `index` staggers siblings by 55 ms. */
export function FadeIn({ children, index = 0, delay = 0, style, from = 10 }: { children: ReactNode; index?: number; delay?: number; style?: StyleProp<ViewStyle>; from?: number }) {
  const v = useRef(new Animated.Value(reduceMotion() ? 1 : 0)).current;
  useEffect(() => {
    if (reduceMotion()) return;
    Animated.timing(v, { toValue: 1, duration: motion.enter, delay: delay + index * motion.stagger, easing: ease, useNativeDriver: true }).start();
  }, [v, delay, index]);
  return (
    <Animated.View style={[style, { opacity: v, transform: [{ translateY: v.interpolate({ inputRange: [0, 1], outputRange: [from, 0] }) }] }]}>
      {children}
    </Animated.View>
  );
}

type ScaleProps = Omit<PressableProps, 'style'> & { style?: StyleProp<ViewStyle>; children: ReactNode; scaleTo?: number; feedback?: 'tap' | 'select' | 'none'; pressedStyle?: StyleProp<ViewStyle> };
// Layout keys belong on the outer Pressable (so it sizes and places like the view it wraps); the rest is visual.
const LAYOUT = ['alignSelf', 'flex', 'flexGrow', 'flexShrink', 'flexBasis', 'width', 'minWidth', 'maxWidth', 'margin', 'marginTop', 'marginBottom', 'marginLeft', 'marginRight', 'marginHorizontal', 'marginVertical', 'position', 'top', 'left', 'right', 'bottom', 'zIndex'] as const;
function splitLayout(style: StyleProp<ViewStyle>) {
  const flat = (StyleSheet.flatten(style) ?? {}) as Record<string, unknown>;
  const outer: Record<string, unknown> = {};
  const inner: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(flat)) ((LAYOUT as readonly string[]).includes(k) ? outer : inner)[k] = v;
  return { outer: outer as ViewStyle, inner: inner as ViewStyle };
}

/** A Pressable that sinks slightly under the finger and gives a light haptic tick. */
export function PressableScale({ style, children, scaleTo = 0.97, feedback = 'tap', pressedStyle, onPressIn, onPressOut, onPress, disabled, ...rest }: ScaleProps) {
  const s = useRef(new Animated.Value(1)).current;
  const to = (value: number) => Animated.timing(s, { toValue: value, duration: motion.press, easing: ease, useNativeDriver: true }).start();
  const { outer, inner } = splitLayout(style);
  return (
    <Pressable
      {...rest}
      style={outer}
      disabled={disabled}
      onPressIn={(e) => {
        to(scaleTo);
        onPressIn?.(e);
      }}
      onPressOut={(e) => {
        to(1);
        onPressOut?.(e);
      }}
      onPress={(e) => {
        if (feedback === 'tap') haptic.tap();
        else if (feedback === 'select') haptic.select();
        onPress?.(e);
      }}
    >
      {({ pressed }) => <Animated.View style={[inner, outer.width != null || outer.flex != null || outer.alignSelf === 'stretch' ? { width: '100%', flex: outer.flex != null ? 1 : undefined } : null, pressed && pressedStyle, { transform: [{ scale: s }] }]}>{children}</Animated.View>}
    </Pressable>
  );
}

/** A soft placeholder block that breathes while content loads (instead of a lone spinner). */
export function Skeleton({ width = '100%', height = 14, r = radius.sm, style }: { width?: number | `${number}%`; height?: number; r?: number; style?: StyleProp<ViewStyle> }) {
  const v = useRef(new Animated.Value(0.55)).current;
  useEffect(() => {
    if (reduceMotion()) return;
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(v, { toValue: 1, duration: 700, easing: Easing.inOut(Easing.quad), useNativeDriver: true }),
        Animated.timing(v, { toValue: 0.55, duration: 700, easing: Easing.inOut(Easing.quad), useNativeDriver: true }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [v]);
  return <Animated.View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={[{ width, height, borderRadius: r, backgroundColor: colors.hairline, opacity: v }, style]} />;
}

/** A gentle repeating pulse (live indicators). */
export function usePulse(active = true) {
  const v = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (!active || reduceMotion()) return;
    const loop = Animated.loop(Animated.timing(v, { toValue: 1, duration: 1600, easing: Easing.out(Easing.quad), useNativeDriver: true }));
    loop.start();
    return () => loop.stop();
  }, [v, active]);
  return v;
}
