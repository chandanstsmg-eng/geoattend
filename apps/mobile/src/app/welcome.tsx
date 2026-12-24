/**
 * First-run welcome: three pages that say what iamin365 does for the person holding the phone, then sign-in.
 * Swipe or tap Next; Skip goes straight to sign-in. Shown once per phone (lib/onboarding.tsx).
 */
import { useEffect, useRef, useState } from 'react';
import { Animated, StyleSheet, View, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ArrowRight } from 'lucide-react-native';
import { Logo } from '../components/brand';
import { PlaceArt, PrivacyArt, TimeArt } from '../components/illustrations';
import { FadeIn } from '../components/motion';
import { Text } from '../components/text';
import { Button } from '../components/ui';
import { haptic } from '../lib/feedback';
import { useOnboarding } from '../lib/onboarding';
import { colors, GUTTER, radius, space, type } from '../lib/theme';

const pages = [
  {
    Art: PlaceArt,
    kicker: 'Check in',
    title: 'At the right place,\nin a single tap',
    body: 'Start your shift and iamin365 confirms you are at work. One photo marks your attendance.',
  },
  {
    Art: TimeArt,
    kicker: 'Your time, your pay',
    title: 'Hours, leave and\npayslips together',
    body: 'See what you have worked this month, ask for leave and open your payslip, all in one place.',
  },
  {
    Art: PrivacyArt,
    kicker: 'Your privacy',
    title: 'Location only while\nyour shift is on',
    body: 'Tracking starts when you start a shift and stops when it ends. You can always see what is shared.',
  },
];

export default function Welcome() {
  const { finish } = useOnboarding();
  const { width } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const ref = useRef<{ scrollTo: (o: { x: number; animated: boolean }) => void } | null>(null);
  const x = useRef(new Animated.Value(0)).current;
  const [page, setPage] = useState(0);
  const last = page === pages.length - 1;

  // The page follows the scroll position itself, so quick double taps on Next can never run the label ahead of the
  // page that is actually on screen.
  useEffect(() => {
    const id = x.addListener(({ value }) => {
      const i = Math.max(0, Math.min(pages.length - 1, Math.round(value / width)));
      setPage((p) => (p === i ? p : i));
    });
    return () => x.removeListener(id);
  }, [x, width]);
  const go = (i: number) => ref.current?.scrollTo({ x: Math.min(i, pages.length - 1) * width, animated: true });
  const done = () => {
    haptic.success();
    finish();
  };

  return (
    <View style={[st.root, { paddingTop: insets.top + space.md, paddingBottom: Math.max(insets.bottom, space.lg) }]}>
      <View style={st.top}>
        <Logo width={148} onDark />
        {!last ? (
          <Text style={st.skip} onPress={done} accessibilityRole="button" accessibilityHint="Goes straight to sign in" suppressHighlighting>
            Skip
          </Text>
        ) : (
          <View />
        )}
      </View>

      <Animated.ScrollView
        ref={ref as never}
        horizontal
        pagingEnabled
        showsHorizontalScrollIndicator={false}
        // JS-driven: the page dots animate their width, which the native driver cannot. Three pages stay smooth.
        onScroll={Animated.event([{ nativeEvent: { contentOffset: { x } } }], { useNativeDriver: false })}
        scrollEventThrottle={16}
        onMomentumScrollEnd={() => haptic.select()}
        style={{ flexGrow: 1 }}
      >
        {pages.map(({ Art, kicker, title, body }, i) => {
          const range = [(i - 1) * width, i * width, (i + 1) * width];
          const artShift = x.interpolate({ inputRange: range, outputRange: [width * 0.25, 0, -width * 0.25], extrapolate: 'clamp' });
          const fade = x.interpolate({ inputRange: range, outputRange: [0, 1, 0], extrapolate: 'clamp' });
          return (
            <View key={kicker} style={[st.page, { width }]} accessible accessibilityLabel={`${kicker}. ${title.replace('\n', ' ')}. ${body}`}>
              <Animated.View style={[st.art, { opacity: fade, transform: [{ translateX: artShift }] }]}>
                {i === page || Math.abs(i - page) === 1 ? <Art size={Math.min(280, width - 80)} /> : null}
              </Animated.View>
              <Animated.View style={{ opacity: fade, gap: space.md, minHeight: 196 }}>
                <Text style={st.kicker}>{kicker.toUpperCase()}</Text>
                <Text style={st.title}>{title}</Text>
                <Text style={st.body}>{body}</Text>
              </Animated.View>
            </View>
          );
        })}
      </Animated.ScrollView>

      <View style={st.footer}>
        <View style={st.dots} accessibilityLabel={`Page ${page + 1} of ${pages.length}`}>
          {pages.map((p, i) => {
            const w = x.interpolate({ inputRange: [(i - 1) * width, i * width, (i + 1) * width], outputRange: [8, 28, 8], extrapolate: 'clamp' });
            const o = x.interpolate({ inputRange: [(i - 1) * width, i * width, (i + 1) * width], outputRange: [0.35, 1, 0.35], extrapolate: 'clamp' });
            return <Animated.View key={p.kicker} style={[st.dot, { width: w, opacity: o }]} />;
          })}
        </View>
        <FadeIn delay={200}>
          <Button title={last ? 'Get started' : 'Next'} icon={last ? undefined : ArrowRight} iconEnd onPress={() => (last ? done() : go(page + 1))} accessibilityHint={last ? 'Opens sign in' : 'Shows the next page'} />
        </FadeIn>
      </View>
    </View>
  );
}

const st = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.navy },
  top: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: GUTTER, minHeight: 48 },
  skip: { ...type.bodyStrong, color: colors.onNavyMuted, padding: space.sm },
  page: { flex: 1, paddingHorizontal: GUTTER + 4, justifyContent: 'center', gap: space.xl },
  art: { alignItems: 'center', justifyContent: 'center', minHeight: 290 },
  kicker: { ...type.overline, color: colors.signal },
  title: { ...type.display, color: colors.white },
  body: { ...type.body, fontSize: 16, lineHeight: 24, color: colors.onNavyMuted },
  footer: { paddingHorizontal: GUTTER, gap: space.xl },
  dots: { flexDirection: 'row', gap: 6, alignItems: 'center' },
  dot: { height: 8, borderRadius: radius.pill, backgroundColor: colors.white },
});
