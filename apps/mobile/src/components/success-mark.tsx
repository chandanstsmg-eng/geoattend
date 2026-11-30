/**
 * The moment something is done: a disc springs in, the tick draws itself, one soft ring spreads out, and the phone
 * gives a success tap. The "waiting" variant (a clock, warning colours, no celebration) is for things the server has
 * but a person still has to approve, so a pending check-in never looks confirmed.
 */
import { useEffect, useRef } from 'react';
import { Animated, Easing, View } from 'react-native';
import Svg, { Circle, Path } from 'react-native-svg';
import { colors } from '../lib/theme';
import { haptic, reduceMotion } from '../lib/feedback';

const AnimatedPath = Animated.createAnimatedComponent(Path);

export function SuccessMark({ size = 96, variant = 'done', color }: { size?: number; variant?: 'done' | 'waiting' | 'stopped'; color?: string }) {
  const pop = useRef(new Animated.Value(reduceMotion() ? 1 : 0)).current;
  const draw = useRef(new Animated.Value(reduceMotion() ? 1 : 0)).current;
  const ring = useRef(new Animated.Value(0)).current;
  const fill = color ?? (variant === 'done' ? colors.success : variant === 'waiting' ? colors.warning : colors.navy);
  useEffect(() => {
    if (variant === 'done') haptic.success();
    if (reduceMotion()) return;
    Animated.sequence([
      Animated.spring(pop, { toValue: 1, friction: 6, tension: 120, useNativeDriver: true }),
      Animated.parallel([
        Animated.timing(draw, { toValue: 1, duration: 360, easing: Easing.out(Easing.cubic), useNativeDriver: false }),
        variant === 'done' ? Animated.timing(ring, { toValue: 1, duration: 900, easing: Easing.out(Easing.quad), useNativeDriver: true }) : Animated.delay(0),
      ]),
    ]).start();
  }, [pop, draw, ring, variant]);
  const LEN = 40;
  const offset = draw.interpolate({ inputRange: [0, 1], outputRange: [LEN, 0] });
  return (
    <View style={{ width: size * 1.5, height: size * 1.5, alignItems: 'center', justifyContent: 'center' }} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      {variant === 'done' ? (
        <Animated.View
          style={{
            position: 'absolute',
            width: size,
            height: size,
            borderRadius: size / 2,
            backgroundColor: fill,
            opacity: ring.interpolate({ inputRange: [0, 1], outputRange: [0.35, 0] }),
            transform: [{ scale: ring.interpolate({ inputRange: [0, 1], outputRange: [1, 1.5] }) }],
          }}
        />
      ) : null}
      <Animated.View style={{ transform: [{ scale: pop }] }}>
        <Svg width={size} height={size} viewBox="0 0 48 48">
          <Circle cx={24} cy={24} r={24} fill={fill} />
          {variant === 'done' ? (
            <AnimatedPath d="M14 24.5 21 31.5 34.5 17" fill="none" stroke="#FFFFFF" strokeWidth={4.2} strokeLinecap="round" strokeLinejoin="round" strokeDasharray={`${LEN} ${LEN}`} strokeDashoffset={offset} />
          ) : variant === 'waiting' ? (
            <>
              <Circle cx={24} cy={24} r={12.5} fill="none" stroke="#FFFFFF" strokeWidth={3.2} />
              <AnimatedPath d="M24 17.5V24l4.5 3" fill="none" stroke="#FFFFFF" strokeWidth={3.2} strokeLinecap="round" strokeLinejoin="round" strokeDasharray={`${LEN} ${LEN}`} strokeDashoffset={offset} />
            </>
          ) : (
            // stopped: the pin with a pause bar, "location is off now"
            <>
              <Path d="M24 12.5c-5.2 0-9.4 4.1-9.4 9.2 0 6.6 8.2 13.4 8.6 13.7.5.4 1.1.4 1.6 0 .4-.3 8.6-7.1 8.6-13.7 0-5.1-4.2-9.2-9.4-9.2Z" fill="#FFFFFF" />
              <AnimatedPath d="M21 18.5v6M27 18.5v6" fill="none" stroke={fill} strokeWidth={3} strokeLinecap="round" strokeDasharray={`${LEN} ${LEN}`} strokeDashoffset={offset} />
            </>
          )}
        </Svg>
      </Animated.View>
    </View>
  );
}
