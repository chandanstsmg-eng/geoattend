/**
 * The moment after the native splash: the symbol is already on screen at the same size and place as the splash
 * (so the hand-over is invisible), the wordmark slides in beside it, and the whole layer lifts away. About one
 * second, once per cold start, skipped entirely with reduced motion.
 */
import { useEffect, useRef, useState } from 'react';
import { Animated, Easing, StyleSheet, View } from 'react-native';
import { SvgXml } from 'react-native-svg';
import { colors, motion } from '../lib/theme';
import { reduceMotion } from '../lib/feedback';
import { SYMBOL_WHITE, LOGO_WHITE, LOGO_ASPECT } from './brand-svg';

/** Matches the native splash (app.config.ts: splash-icon.png, imageWidth 160 — the white symbol fills the image). */
export const SPLASH_SYMBOL = 160;

export function BrandIntro({ ready }: { ready: boolean }) {
  const [done, setDone] = useState(reduceMotion());
  const a = useRef(new Animated.Value(0)).current; // 0 → 1: symbol becomes the full logo
  const out = useRef(new Animated.Value(1)).current; // 1 → 0: layer leaves
  useEffect(() => {
    if (!ready || done) return;
    Animated.sequence([
      Animated.timing(a, { toValue: 1, duration: 620, easing: Easing.bezier(0.2, 0.8, 0.2, 1), useNativeDriver: true }),
      Animated.delay(260),
      Animated.timing(out, { toValue: 0, duration: motion.enter, easing: Easing.in(Easing.quad), useNativeDriver: true }),
    ]).start(() => setDone(true));
  }, [ready, done, a, out]);
  if (done) return null;
  const symbolScale = a.interpolate({ inputRange: [0, 1], outputRange: [1, 0.55] });
  const symbolOpacity = a.interpolate({ inputRange: [0, 0.6, 1], outputRange: [1, 0.4, 0] });
  const logoOpacity = a.interpolate({ inputRange: [0, 0.45, 1], outputRange: [0, 0, 1] });
  const logoShift = a.interpolate({ inputRange: [0, 1], outputRange: [14, 0] });
  return (
    <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, st.layer, { opacity: out, transform: [{ scale: out.interpolate({ inputRange: [0, 1], outputRange: [1.04, 1] }) }] }]}>
      <View style={st.center}>
        <Animated.View style={{ position: 'absolute', opacity: symbolOpacity, transform: [{ scale: symbolScale }] }}>
          <SvgXml xml={SYMBOL_WHITE} width={SPLASH_SYMBOL} height={SPLASH_SYMBOL} />
        </Animated.View>
        <Animated.View style={{ opacity: logoOpacity, transform: [{ translateY: logoShift }] }}>
          <SvgXml xml={LOGO_WHITE} width={Math.round(58 * LOGO_ASPECT)} height={58} />
        </Animated.View>
      </View>
    </Animated.View>
  );
}

const st = StyleSheet.create({
  layer: { backgroundColor: colors.navy, zIndex: 10 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
});
