/**
 * Touch feedback. Haptics confirm an action the hand just took (a press, a success, an error); they are never used
 * for decoration. Reduced motion (the phone's accessibility setting) turns entrance animations off.
 */
import { useEffect, useState } from 'react';
import { AccessibilityInfo } from 'react-native';
import * as Haptics from 'expo-haptics';

const safe = (p: Promise<unknown>) => void p.catch(() => undefined);

export const haptic = {
  tap: () => safe(Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light)),
  firm: () => safe(Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium)),
  select: () => safe(Haptics.selectionAsync()),
  success: () => safe(Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)),
  warning: () => safe(Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning)),
  error: () => safe(Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error)),
};

let reduced = false;
void AccessibilityInfo.isReduceMotionEnabled().then((v) => (reduced = v), () => undefined);
AccessibilityInfo.addEventListener('reduceMotionChanged', (v) => (reduced = v));
/** Whether the phone asks for reduced motion (read synchronously by animations as they start). */
export const reduceMotion = () => reduced;

export function useReduceMotion() {
  const [v, setV] = useState(reduced);
  useEffect(() => {
    const sub = AccessibilityInfo.addEventListener('reduceMotionChanged', setV);
    void AccessibilityInfo.isReduceMotionEnabled().then(setV, () => undefined);
    return () => sub.remove();
  }, []);
  return v;
}
