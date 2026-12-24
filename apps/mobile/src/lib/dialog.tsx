/**
 * Branded dialogs: a drop-in for React Native's Alert.alert (same title, message and buttons, same "cancel" and
 * "destructive" styles), drawn in the app's own design instead of the platform's stock dialog. Dialogs queue if
 * one is already open. If the host is not mounted (very early in start-up), the platform dialog is used instead.
 */
import { useEffect, useRef, useState } from 'react';
import { Alert, Animated, BackHandler, Modal, Pressable, StyleSheet, View, type AlertButton } from 'react-native';
import { Text } from '../components/text';
import { colors, elevation, motion, radius, space, type } from './theme';
import { haptic } from './feedback';
import { ease } from '../components/motion';

type Req = { title: string; message?: string; buttons: AlertButton[]; cancelable: boolean; onDismiss?: () => void };
let show: ((r: Req) => void) | null = null;
const queue: Req[] = [];

export const Dialog = {
  alert(title: string, message?: string, buttons?: AlertButton[], options?: { cancelable?: boolean; onDismiss?: () => void }) {
    const req: Req = { title, message, buttons: buttons?.length ? buttons : [{ text: 'OK' }], cancelable: options?.cancelable ?? true, onDismiss: options?.onDismiss };
    if (!show) {
      Alert.alert(title, message, buttons, options);
      return;
    }
    show(req);
  },
};

export function DialogHost() {
  const [cur, setCur] = useState<Req | null>(null);
  const v = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    show = (r) => {
      setCur((c) => {
        if (c) {
          queue.push(r);
          return c;
        }
        return r;
      });
    };
    return () => {
      show = null;
    };
  }, []);
  useEffect(() => {
    if (!cur) return;
    const destructive = cur.buttons.some((b) => b.style === 'destructive');
    if (destructive) haptic.warning();
    v.setValue(0);
    Animated.timing(v, { toValue: 1, duration: motion.quick + 40, easing: ease, useNativeDriver: true }).start();
  }, [cur, v]);

  const close = (b?: AlertButton) => {
    const req = cur;
    Animated.timing(v, { toValue: 0, duration: motion.quick, easing: ease, useNativeDriver: true }).start(() => {
      setCur(queue.shift() ?? null);
      if (b) b.onPress?.();
      else req?.onDismiss?.();
    });
  };
  /** Back button or a tap outside: like the platform, this cancels (the cancel button's action, else onDismiss). */
  const dismiss = () => {
    if (cur?.cancelable) close(cur.buttons.find((b) => b.style === 'cancel'));
  };
  useEffect(() => {
    if (!cur) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      dismiss();
      return true;
    });
    return () => sub.remove();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cur]);

  if (!cur) return null;
  // Cancel first (on the left), the main action last, as people expect on Android.
  const ordered = [...cur.buttons.filter((b) => b.style === 'cancel'), ...cur.buttons.filter((b) => b.style !== 'cancel')];
  const stacked = ordered.length > 2 || ordered.some((b) => (b.text ?? '').length > 14);
  return (
    <Modal visible transparent animationType="none" statusBarTranslucent onRequestClose={dismiss}>
      <Animated.View style={[StyleSheet.absoluteFill, { backgroundColor: colors.scrim, opacity: v }]}>
        <Pressable style={{ flex: 1 }} onPress={dismiss} accessibilityRole="button" accessibilityLabel="Close" />
      </Animated.View>
      <View style={st.center} pointerEvents="box-none">
        <Animated.View
          accessibilityViewIsModal
          accessibilityRole="alert"
          style={[st.card, elevation.float, { opacity: v, transform: [{ scale: v.interpolate({ inputRange: [0, 1], outputRange: [0.94, 1] }) }] }]}
        >
          <Text style={st.title}>{cur.title}</Text>
          {cur.message ? <Text style={st.message}>{cur.message}</Text> : null}
          <View style={[st.actions, stacked && { flexDirection: 'column-reverse', alignItems: 'stretch' }]}>
            {ordered.map((b, i) => {
              const cancel = b.style === 'cancel';
              const destructive = b.style === 'destructive';
              const primary = !cancel && i === ordered.length - 1;
              return (
                <Pressable
                  key={`${b.text}-${i}`}
                  onPress={() => {
                    haptic.tap();
                    close(b);
                  }}
                  accessibilityRole="button"
                  accessibilityLabel={b.text ?? 'OK'}
                  style={({ pressed }) => [
                    st.btn,
                    !stacked && { flex: 1 },
                    primary && { backgroundColor: destructive ? colors.danger : colors.navy },
                    !primary && { backgroundColor: destructive ? colors.dangerSoft : colors.navyMist },
                    pressed && { opacity: 0.85 },
                  ]}
                >
                  <Text style={[st.btnText, { color: primary ? colors.white : destructive ? colors.danger : colors.navy }]} numberOfLines={1}>
                    {b.text ?? 'OK'}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </Animated.View>
      </View>
    </Modal>
  );
}

const st = StyleSheet.create({
  center: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, alignItems: 'center', justifyContent: 'center', padding: space.xl },
  card: { width: '100%', maxWidth: 420, backgroundColor: colors.white, borderRadius: radius.xl, padding: space.xl, gap: space.sm },
  title: { ...type.title2, color: colors.navy },
  message: { ...type.body, color: colors.textMuted },
  actions: { flexDirection: 'row', gap: space.sm, marginTop: space.md },
  btn: { minHeight: 50, borderRadius: radius.md, alignItems: 'center', justifyContent: 'center', paddingHorizontal: space.lg },
  btnText: { ...type.button },
});
