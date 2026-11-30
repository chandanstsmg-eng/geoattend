/**
 * App chrome: the large-title page header and the tab bar. The tab bar floats on its own surface with an animated
 * indicator under the active tab; headers are typographic (a large left-aligned title on the canvas), not bars.
 */
import { useCallback, useEffect, useRef, type ComponentType } from 'react';
import { Animated, Pressable, StyleSheet, View, useWindowDimensions } from 'react-native';
import { useFocusEffect } from 'expo-router';
import type { BottomTabBarProps } from 'expo-router/tabs';
import { setStatusBarStyle } from 'expo-status-bar';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { LucideProps } from 'lucide-react-native';
import { colors, elevation, GUTTER, motion, space, type } from '../lib/theme';
import { haptic } from '../lib/feedback';
import { ease } from './motion';
import { Text } from './text';

/**
 * Sets the status-bar icons for the screen while it is focused: light icons over navy, dark over the canvas. The
 * app draws edge to edge, so the bar itself is transparent and each screen paints the area behind it.
 */
export function useStatusBar(style: 'light' | 'dark') {
  useFocusEffect(
    useCallback(() => {
      setStatusBarStyle(style, true);
    }, [style]),
  );
}

/** Large page title for tab screens. */
export function PageHeader({ title, subtitle }: { title: string; subtitle?: string }) {
  const insets = useSafeAreaInsets();
  useStatusBar('dark'); // light pages: dark status-bar icons
  return (
    <View style={[st.header, { paddingTop: insets.top + space.md }]}>
      <Text style={st.headerTitle} accessibilityRole="header">
        {title}
      </Text>
      {subtitle ? <Text style={st.headerSub}>{subtitle}</Text> : null}
    </View>
  );
}

export type TabIcon = ComponentType<LucideProps>;

/** The tab bar: icons with labels, an indicator pill that glides to the active tab, a haptic tick on change. */
export function TabBar({ state, descriptors, emitter, navigateToTab, icons }: BottomTabBarProps & { icons: Record<string, TabIcon> }) {
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const count = state.routes.length;
  const slot = (width - space.sm * 2) / count;
  const x = useRef(new Animated.Value(state.index * slot)).current;
  useEffect(() => {
    Animated.timing(x, { toValue: state.index * slot, duration: motion.enter, easing: ease, useNativeDriver: true }).start();
  }, [state.index, slot, x]);

  return (
    <View style={[st.bar, elevation.float, { paddingBottom: Math.max(insets.bottom, space.sm) }]}>
      <View style={st.row}>
        <Animated.View style={[st.indicator, { width: slot, transform: [{ translateX: x }] }]} pointerEvents="none">
          <View style={st.indicatorPill} />
        </Animated.View>
        {state.routes.map((route, i) => {
          const { options } = descriptors[route.key];
          const focused = state.index === i;
          const label = (options.title ?? route.name) as string;
          const I = icons[route.name];
          const color = focused ? colors.navy : colors.textFaint;
          const onPress = () => {
            const e = emitter.emit({ type: 'tabPress', target: route.key, canPreventDefault: true });
            if (!focused && !e.defaultPrevented) {
              haptic.select();
              navigateToTab(route.key);
            }
          };
          return (
            <Pressable
              key={route.key}
              onPress={onPress}
              onLongPress={() => emitter.emit({ type: 'tabLongPress', target: route.key })}
              accessibilityRole="tab"
              accessibilityState={{ selected: focused }}
              accessibilityLabel={options.tabBarAccessibilityLabel ?? label}
              style={st.tab}
            >
              {I ? <I size={22} color={color} strokeWidth={focused ? 2.4 : 2} /> : null}
              <Text style={[st.label, { color }]} numberOfLines={1}>
                {label}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

const st = StyleSheet.create({
  header: { backgroundColor: colors.bg, paddingHorizontal: GUTTER, paddingBottom: space.xs },
  headerTitle: { ...type.title1, color: colors.navy },
  headerSub: { ...type.small, color: colors.textMuted, marginTop: 2 },
  bar: { backgroundColor: colors.white, borderTopLeftRadius: 22, borderTopRightRadius: 22, paddingTop: space.sm, paddingHorizontal: space.sm },
  row: { flexDirection: 'row' },
  tab: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 3, minHeight: 54 },
  label: { ...type.caption, fontSize: 11 },
  indicator: { position: 'absolute', top: 0, bottom: 0, alignItems: 'center', justifyContent: 'center' },
  indicatorPill: { width: 64, height: 50, borderRadius: 16, backgroundColor: colors.navySoft },
});
