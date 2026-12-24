/**
 * The shift dial: a ring that fills from shift start to shift end, with the hour marks of a clock face (the brand's
 * own symbol is a clock in a pin). The fill animates to its value; the centre holds whatever matters right now.
 */
import { useEffect, useRef, type ReactNode } from 'react';
import { Animated, View } from 'react-native';
import Svg, { Circle, Line } from 'react-native-svg';
import { colors } from '../lib/theme';
import { ease } from './motion';
import { reduceMotion } from '../lib/feedback';

const AnimatedCircle = Animated.createAnimatedComponent(Circle);

export function ShiftDial({
  progress,
  size = 212,
  stroke = 10,
  color = colors.signal,
  track = 'rgba(255,255,255,0.14)',
  ticks = 'rgba(255,255,255,0.35)',
  children,
  accessibilityLabel,
}: {
  progress: number;
  size?: number;
  stroke?: number;
  color?: string;
  track?: string;
  ticks?: string;
  children?: ReactNode;
  accessibilityLabel?: string;
}) {
  const p = Math.max(0, Math.min(1, progress || 0));
  const r = (size - stroke) / 2 - 6;
  const c = size / 2;
  const C = 2 * Math.PI * r;
  const v = useRef(new Animated.Value(reduceMotion() ? p : 0)).current;
  useEffect(() => {
    if (reduceMotion()) {
      v.setValue(p);
      return;
    }
    Animated.timing(v, { toValue: p, duration: 900, easing: ease, useNativeDriver: false }).start();
  }, [p, v]);
  const offset = v.interpolate({ inputRange: [0, 1], outputRange: [C, 0] });
  return (
    <View style={{ width: size, height: size, alignItems: 'center', justifyContent: 'center' }} accessible={!!accessibilityLabel} accessibilityLabel={accessibilityLabel} accessibilityRole={accessibilityLabel ? 'progressbar' : undefined} accessibilityValue={{ min: 0, max: 100, now: Math.round(p * 100) }}>
      <Svg width={size} height={size} style={{ position: 'absolute' }}>
        {Array.from({ length: 12 }).map((_, i) => {
          const a = (i / 12) * Math.PI * 2;
          const r1 = r - stroke - 4;
          const r2 = r1 - (i % 3 === 0 ? 7 : 4);
          return <Line key={i} x1={c + Math.sin(a) * r1} y1={c - Math.cos(a) * r1} x2={c + Math.sin(a) * r2} y2={c - Math.cos(a) * r2} stroke={ticks} strokeWidth={i % 3 === 0 ? 2 : 1.2} strokeLinecap="round" />;
        })}
        <Circle cx={c} cy={c} r={r} stroke={track} strokeWidth={stroke} fill="none" />
        <AnimatedCircle cx={c} cy={c} r={r} stroke={color} strokeWidth={stroke} fill="none" strokeLinecap="round" strokeDasharray={`${C} ${C}`} strokeDashoffset={offset} transform={`rotate(-90 ${c} ${c})`} />
      </Svg>
      <View style={{ alignItems: 'center', justifyContent: 'center', paddingHorizontal: stroke * 3 }}>{children}</View>
    </View>
  );
}
