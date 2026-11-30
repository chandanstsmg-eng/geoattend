/**
 * Onboarding illustrations, drawn in the brand's own geometry (the pin, the clock face, the tick) rather than stock
 * art, so they read as TimeSync. Flat shapes in navy, Signal Orange and soft tints; each animates once on show.
 */
import { useEffect, useRef } from 'react';
import { Animated, Easing } from 'react-native';
import Svg, { Circle, G, Line, Path, Rect } from 'react-native-svg';
import { colors } from '../lib/theme';
import { reduceMotion } from '../lib/feedback';

const AnimatedCircle = Animated.createAnimatedComponent(Circle);
const AnimatedG = Animated.createAnimatedComponent(G);

function useIntro(delay = 0) {
  const v = useRef(new Animated.Value(reduceMotion() ? 1 : 0)).current;
  useEffect(() => {
    if (reduceMotion()) return;
    Animated.timing(v, { toValue: 1, duration: 1100, delay, easing: Easing.bezier(0.2, 0.8, 0.2, 1), useNativeDriver: false }).start();
  }, [v, delay]);
  return v;
}

/** 1. The right place: a pin inside its workplace circle, rings spreading out like a GPS fix. */
export function PlaceArt({ size = 260 }: { size?: number }) {
  const v = useIntro();
  const r1 = v.interpolate({ inputRange: [0, 1], outputRange: [40, 112] });
  const r2 = v.interpolate({ inputRange: [0, 1], outputRange: [30, 78] });
  return (
    <Svg width={size} height={size} viewBox="0 0 260 260">
      <Circle cx={130} cy={142} r={114} fill="rgba(255,255,255,0.04)" />
      <AnimatedCircle cx={130} cy={142} r={r1} fill="none" stroke="rgba(255,255,255,0.14)" strokeWidth={1.5} strokeDasharray="4 6" />
      <AnimatedCircle cx={130} cy={142} r={r2} fill="rgba(227,108,0,0.10)" stroke={colors.signal} strokeWidth={2} />
      {/* map grid, kept inside the outer circle */}
      <G opacity={0.18} stroke="#FFFFFF" strokeWidth={1}>
        <Line x1={26} y1={180} x2={234} y2={114} />
        <Line x1={44} y1={84} x2={222} y2={198} />
        <Line x1={148} y1={30} x2={112} y2={254} />
      </G>
      {/* the pin with its clock face */}
      <G transform="translate(86 44) scale(1.4)">
        <Path d="M33.75 58.56Q32 61 30.25 58.56L14.95 37.25A21 21 0 1 1 49.05 37.25Z" fill="#FFFFFF" />
        <Circle cx={32} cy={25} r={13} fill={colors.navy} />
        <Path d="M26.37 21.75 32 25 36.75 16.77" fill="none" stroke={colors.signal} strokeWidth={4.6} strokeLinecap="round" strokeLinejoin="round" />
      </G>
      <Circle cx={130} cy={142} r={5} fill={colors.signal} />
    </Svg>
  );
}

/** 2. The right time: a shift dial filling to the hour, with hours and pay summed up beside it. */
export function TimeArt({ size = 260 }: { size?: number }) {
  const v = useIntro();
  const C = 2 * Math.PI * 78;
  const dash = v.interpolate({ inputRange: [0, 1], outputRange: [C, C * 0.32] });
  return (
    <Svg width={size} height={size} viewBox="0 0 260 260">
      <Circle cx={130} cy={130} r={110} fill="rgba(255,255,255,0.04)" />
      <Circle cx={130} cy={130} r={78} fill="none" stroke="rgba(255,255,255,0.12)" strokeWidth={14} />
      <AnimatedCircle cx={130} cy={130} r={78} fill="none" stroke={colors.signal} strokeWidth={14} strokeLinecap="round" strokeDasharray={`${C} ${C}`} strokeDashoffset={dash} transform="rotate(-90 130 130)" />
      <Circle cx={130} cy={130} r={58} fill="#FFFFFF" />
      {Array.from({ length: 12 }).map((_, i) => {
        const a = (i / 12) * Math.PI * 2;
        return <Line key={i} x1={130 + Math.sin(a) * 48} y1={130 - Math.cos(a) * 48} x2={130 + Math.sin(a) * 53} y2={130 - Math.cos(a) * 53} stroke={colors.navy} strokeWidth={i % 3 === 0 ? 3 : 1.5} strokeLinecap="round" opacity={i % 3 === 0 ? 0.9 : 0.35} />;
      })}
      <Path d="M118 124 130 131 140 113" fill="none" stroke={colors.signal} strokeWidth={6} strokeLinecap="round" strokeLinejoin="round" />
      {/* payslip chip */}
      <G transform="translate(176 176)">
        <Rect x={0} y={0} width={64} height={44} rx={10} fill="#FFFFFF" />
        <Rect x={10} y={11} width={30} height={5} rx={2.5} fill={colors.navy} opacity={0.85} />
        <Rect x={10} y={22} width={44} height={4} rx={2} fill={colors.navy} opacity={0.25} />
        <Rect x={10} y={31} width={22} height={4} rx={2} fill={colors.signal} />
      </G>
    </Svg>
  );
}

/** 3. Your privacy: a shield around the pin, location only while the shift is on. */
export function PrivacyArt({ size = 260 }: { size?: number }) {
  const v = useIntro();
  const op = v.interpolate({ inputRange: [0, 0.5, 1], outputRange: [0, 0.6, 1] });
  return (
    <Svg width={size} height={size} viewBox="0 0 260 260">
      <Circle cx={130} cy={132} r={110} fill="rgba(255,255,255,0.04)" />
      <Path d="M130 34 206 62V128C206 176 174 212 130 228 86 212 54 176 54 128V62Z" fill="rgba(255,255,255,0.08)" stroke="rgba(255,255,255,0.30)" strokeWidth={2} />
      <Path d="M130 56 186 77V128C186 164 163 191 130 204 97 191 74 164 74 128V77Z" fill="#FFFFFF" />
      <G transform="translate(102 82) scale(0.9)">
        <Path d="M33.75 58.56Q32 61 30.25 58.56L14.95 37.25A21 21 0 1 1 49.05 37.25Z" fill={colors.navy} />
        <Circle cx={32} cy={25} r={13} fill="#FFFFFF" />
        <Path d="M26.37 21.75 32 25 36.75 16.77" fill="none" stroke={colors.signal} strokeWidth={4.6} strokeLinecap="round" strokeLinejoin="round" />
      </G>
      <AnimatedG opacity={op}>
        <Circle cx={200} cy={70} r={16} fill={colors.signal} />
        <Path d="M193 70 198 75 207 65" fill="none" stroke="#FFFFFF" strokeWidth={3.5} strokeLinecap="round" strokeLinejoin="round" />
      </AnimatedG>
    </Svg>
  );
}
